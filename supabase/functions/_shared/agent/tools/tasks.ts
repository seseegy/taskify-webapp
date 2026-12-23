// Alat Tugas. Aturannya sama dengan webapp (src/features/tasks/task-actions.ts) dan APK.
import { z } from 'zod';
import { nextOccurrenceId, nextSubtaskId } from '../../ids.ts';
import { diffLocalDays, isLocalDate, wibToIso } from '../../local-date.ts';
import { nextDueAfterCompletion, retargetRule } from '../../recurrence.ts';
import type { Tx } from '../database.ts';
import { conflict, f, likePattern, newId, notFound, page, slice } from '../fields.ts';
import { defineTool, ToolError, type ToolContext } from '../tool.ts';

const task = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['todo', 'in_progress', 'done', 'cancelled']),
  priority: z.number().describe('0 tanpa, 1 rendah, 2 sedang, 3 tinggi'),
  due_date: z.string().nullable(),
  due_time: z.string().nullable(),
  remind_at: z.string().nullable().describe('YYYY-MM-DD HH:MM WIB'),
  rrule: z.string().nullable().describe('Aturan pengulangan RFC 5545'),
  list: z.object({ id: z.string(), name: z.string() }).nullable(),
  parent_id: z.string().nullable(),
  has_notes: z.boolean(),
  completed_at: z.string().nullable(),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type TaskJson = z.infer<typeof task>;

const FROM =
  'public.tasks t left join public.task_lists l on l.id = t.list_id and l.deleted_at is null';
const JSON_TASK = `jsonb_build_object(
  'id', t.id, 'title', t.title, 'status', t.status, 'priority', t.priority, 'due_date', t.due_date,
  'due_time', to_char(t.due_time, 'HH24:MI'),
  'remind_at', to_char(t.remind_at at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI'), 'rrule', t.rrule,
  'list', case when l.id is null then null else jsonb_build_object('id', l.id, 'name', l.name) end,
  'parent_id', t.parent_id, 'has_notes', coalesce(t.notes, '') <> '', 'completed_at', t.completed_at,
  'in_trash', t.deleted_at is not null, 'updated_at', t.updated_at)`;
const ORDER = 't.due_date nulls last, t.due_time nulls last, t.priority desc, t.position, t.id';

const readTask = async (tx: Tx, id: string) =>
  (
    await tx.json<TaskJson>(`select ${JSON_TASK} as r from ${FROM} where t.id = $1::text::uuid`, [
      id,
    ])
  )[0];

/** Baris mentah, dikunci sampai transaksi selesai. */
interface TaskRow {
  id: string;
  parent_id: string | null;
  series_id: string | null;
  status: string;
  due_date: string | null;
  due_time: string | null;
  remind_at: string | null;
  rrule: string | null;
  same_version: boolean;
}
const lockTask = async (tx: Tx, id: string, updatedAt?: string) =>
  (
    await tx.json<TaskRow>(
      `select to_jsonb(t) || jsonb_build_object('due_time', to_char(t.due_time, 'HH24:MI'),
              'same_version', $2::text is null or t.updated_at = $2::text::timestamptz) as r
         from public.tasks t where t.id = $1::text::uuid and t.deleted_at is null for update`,
      [id, updatedAt ?? null],
    )
  )[0];

interface ListRow {
  id: string;
  name: string;
}
export const allLists = (tx: Tx) =>
  tx.json<ListRow>(`select jsonb_build_object('id', id, 'name', name) as r from public.task_lists
                     where deleted_at is null and not is_archived order by position, name`);

/** Nama (tanpa beda huruf besar) atau id → id daftar. */
async function resolveList(tx: Tx, value: string): Promise<string> {
  const lists = await allLists(tx);
  const wanted = value.trim().toLowerCase();
  const hits = lists.filter((l) => l.id === wanted || l.name.trim().toLowerCase() === wanted);
  if (hits.length === 1) return hits[0]!.id;
  if (hits.length > 1)
    throw new ToolError('ambiguous', `Ada beberapa daftar bernama "${value}". Pakai id-nya.`, {
      options: hits,
    });
  throw new ToolError(
    'not_found',
    `Daftar "${value}" tidak ada. Pilih dari \`options\`, atau kosongkan.`,
    {
      options: lists.map((l) => l.name),
    },
  );
}

const REMIND = z.string().refine((v) => {
  const m = /^(\d{4}-\d{2}-\d{2}) ([01]\d|2[0-3]):[0-5]\d$/.exec(v);
  return m !== null && isLocalDate(m[1]!);
}, 'remind_at harus YYYY-MM-DD HH:MM (WIB).');
const remindIso = (v: string) => wibToIso(v.slice(0, 10), v.slice(11));

const title = z.string().trim().min(1).max(300);
const notes = z.string().max(100_000);
const priority = z.number().int().min(0).max(3).describe('0 tanpa, 1 rendah, 2 sedang, 3 tinggi');

const listTasks = defineTool({
  name: 'list_tasks',
  title: 'Daftar tugas',
  description:
    'Daftar tugas (tanpa subtugas). today = jatuh tempo hari ini termasuk yang sudah selesai; upcoming = setelah hari ini; overdue = terlambat; all = semua yang belum selesai; done = yang sudah selesai, terbaru dulu.',
  scope: 'tasks:read',
  write: false,
  idempotent: true,
  input: z.object({
    view: z.enum(['today', 'upcoming', 'overdue', 'all', 'done']).default('all'),
    list: z.string().max(100).optional().describe('Nama atau id daftar'),
    query: z.string().max(200).optional().describe('Saring menurut judul atau catatan'),
    limit: f.limit,
    cursor: f.cursor,
  }),
  output: z.object({ today: z.string(), tasks: z.array(task), next_cursor: z.string().nullable() }),
  async run({ tx, today }, a) {
    const where = {
      today: `t.due_date = $1::text::date and t.status <> 'cancelled'`,
      upcoming: `t.due_date > $1::text::date and t.status in ('todo', 'in_progress')`,
      overdue: `t.due_date < $1::text::date and t.status in ('todo', 'in_progress')`,
      all: `$1::text is not null and t.status in ('todo', 'in_progress')`,
      done: `$1::text is not null and t.status = 'done'`,
    }[a.view];
    const order = {
      today: `(t.status = 'done'), ${ORDER}`,
      upcoming: ORDER,
      overdue: ORDER,
      all: ORDER,
      done: 't.completed_at desc, t.id',
    }[a.view];
    const list = a.list ? await resolveList(tx, a.list) : null;
    const rows = await tx.json<TaskJson>(
      `select ${JSON_TASK} as r from ${FROM}
        where t.deleted_at is null and t.parent_id is null and ${where}
          and ($2::text is null or t.list_id = $2::text::uuid)
          and ($3::text is null or t.title ilike $3::text or t.notes ilike $3::text)
        order by ${order} limit $4::int offset $5::int`,
      [
        today,
        list,
        a.query?.trim() ? likePattern(a.query) : null,
        a.limit + 1,
        Number(a.cursor ?? 0),
      ],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, tasks: items, next_cursor } };
  },
});

const getTask = defineTool({
  name: 'get_task',
  title: 'Buka tugas',
  description: 'Satu tugas lengkap dengan catatan dan subtugasnya.',
  scope: 'tasks:read',
  write: false,
  idempotent: true,
  input: z.object({ id: f.id }),
  output: z.object({
    today: z.string(),
    task,
    notes: z.string(),
    notes_truncated: z.boolean(),
    subtasks: z.array(task),
  }),
  async run({ tx, today }, { id }) {
    const found = await readTask(tx, id);
    if (!found || found.in_trash) throw notFound('Tugas');
    const [text] = await tx.json<string>(
      `select to_jsonb(coalesce(notes, '')) as r from public.tasks where id = $1::text::uuid`,
      [id],
    );
    const subtasks = await tx.json<TaskJson>(
      `select ${JSON_TASK} as r from ${FROM} where t.parent_id = $1::text::uuid and t.deleted_at is null
        order by t.position, t.id limit 200`,
      [id],
    );
    const part = slice(text ?? '');
    return {
      data: {
        today,
        task: found,
        notes: part.text,
        notes_truncated: part.next_offset !== null,
        subtasks,
      },
    };
  },
});

const createTask = defineTool({
  name: 'create_task',
  title: 'Buat tugas',
  description: 'Buat tugas atau subtugas (isi parent_id). Tanggal dan jam dalam WIB.',
  scope: 'tasks:write',
  write: true,
  idempotent: false,
  entity: 'task',
  input: z.object({
    title: title.describe('Judul singkat dan jelas'),
    notes: notes.optional().describe('Catatan dalam Markdown'),
    due_date: f.date.optional(),
    due_time: f.time.optional().describe('Butuh due_date'),
    remind_at: REMIND.optional().describe('Waktu pengingat, YYYY-MM-DD HH:MM WIB'),
    priority: priority.default(0),
    list: z.string().max(100).optional().describe('Nama atau id daftar yang sudah ada'),
    parent_id: f.id.optional().describe('Id tugas induk, untuk membuat subtugas'),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), task, already_existed: z.boolean() }),
  async run({ tx, today, now, tokenId }, a) {
    if (a.due_time && !a.due_date) throw new ToolError('invalid_input', 'due_time butuh due_date.');
    if (a.remind_at && !a.due_date)
      throw new ToolError('invalid_input', 'remind_at butuh due_date.');
    if (a.parent_id) {
      const parent = await readTask(tx, a.parent_id);
      if (!parent || parent.in_trash) throw notFound('Tugas induk');
      if (parent.parent_id)
        throw new ToolError('invalid_input', 'Subtugas tidak bisa punya subtugas lagi.');
    }
    const list = a.list ? await resolveList(tx, a.list) : null;
    const id = await newId(tokenId, 'task', a.request_id);
    const made = await tx.json<boolean>(
      `insert into public.tasks (id, title, notes, due_date, due_time, remind_at, priority, list_id, parent_id, position)
       values ($1::text::uuid, $2::text, $3::text, $4::text::date, $5::text::time, $6::text::timestamptz, $7::int,
               $8::text::uuid, $9::text::uuid, $10::text::float8)
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [
        id,
        a.title,
        a.notes ?? null,
        a.due_date ?? null,
        a.due_time ?? null,
        a.remind_at ? remindIso(a.remind_at) : null,
        a.priority,
        list,
        a.parent_id ?? null,
        String(now.getTime()),
      ],
    );
    const saved = await readTask(tx, id);
    if (!saved) throw notFound('Tugas');
    return { data: { today, task: saved, already_existed: made.length === 0 }, entityId: id };
  },
});

/** Pengingat ikut bergeser bersama tenggat, supaya "10 menit sebelum" tetap 10 menit sebelum. */
function shiftReminder(row: TaskRow, date: string, time: string | null): string | null {
  if (!row.remind_at || !row.due_date) return row.remind_at;
  const minutes = (t: string | null) =>
    t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0;
  const sameKind = (row.due_time === null) === (time === null);
  const delta =
    diffLocalDays(row.due_date, date) * 1440 +
    (sameKind ? minutes(time) - minutes(row.due_time) : 0);
  return new Date(Date.parse(row.remind_at) + delta * 60_000).toISOString();
}

const updateTask = defineTool({
  name: 'update_task',
  title: 'Ubah tugas',
  description:
    'Ubah sebagian isi tugas; yang tidak disebut tetap. null mengosongkan. Mengosongkan due_date juga menghapus jam, pengingat, dan pengulangan. Untuk menyelesaikan pakai complete_task.',
  scope: 'tasks:write',
  write: true,
  idempotent: true,
  entity: 'task',
  input: z.object({
    id: f.id,
    updated_at: f.updatedAt,
    title: title.optional(),
    notes: notes.nullable().optional(),
    due_date: f.date.nullable().optional(),
    due_time: f.time.nullable().optional(),
    remind_at: REMIND.nullable()
      .optional()
      .describe('YYYY-MM-DD HH:MM WIB. Bila tidak disebut, ikut bergeser bersama tenggat'),
    priority: priority.optional(),
    list: z
      .string()
      .max(100)
      .nullable()
      .optional()
      .describe('Nama atau id daftar; null = tanpa daftar'),
    in_progress: z.boolean().optional().describe('true = sedang dikerjakan, false = belum dimulai'),
  }),
  output: z.object({ today: z.string(), task }),
  async run({ tx, today }, a) {
    const row = await lockTask(tx, a.id, a.updated_at);
    if (!row) throw notFound('Tugas');
    if (!row.same_version) throw conflict(await readTask(tx, a.id));

    const set: [string, string, string | number | null][] = [];
    if (a.title !== undefined) set.push(['title', 'text', a.title]);
    if (a.notes !== undefined) set.push(['notes', 'text', a.notes]);
    if (a.priority !== undefined) set.push(['priority', 'int', a.priority]);
    if (a.list !== undefined)
      set.push(['list_id', 'uuid', a.list === null ? null : await resolveList(tx, a.list)]);
    if (a.in_progress !== undefined) {
      if (row.status !== 'todo' && row.status !== 'in_progress')
        throw new ToolError(
          'invalid_input',
          'Tugas ini sudah selesai atau dibatalkan. Buka dulu dengan reopen_task.',
        );
      set.push(['status', 'text', a.in_progress ? 'in_progress' : 'todo']);
    }

    const date = a.due_date === undefined ? row.due_date : a.due_date;
    if (date === null) {
      if (a.due_time || a.remind_at)
        throw new ToolError(
          'invalid_input',
          'Tugas tanpa due_date tidak bisa punya jam atau pengingat.',
        );
      if (row.due_date !== null)
        set.push(
          ['due_date', 'date', null],
          ['due_time', 'time', null],
          ['remind_at', 'timestamptz', null],
          ['rrule', 'text', null],
        );
    } else {
      const time = a.due_time === undefined ? row.due_time : a.due_time;
      if (date !== row.due_date) {
        set.push(['due_date', 'date', date]);
        if (row.rrule) set.push(['rrule', 'text', retargetRule(row.rrule, date)]);
      }
      if (time !== row.due_time) set.push(['due_time', 'time', time]);
      if (a.remind_at !== undefined)
        set.push([
          'remind_at',
          'timestamptz',
          a.remind_at === null ? null : remindIso(a.remind_at),
        ]);
      else if (row.remind_at && (date !== row.due_date || time !== row.due_time))
        set.push(['remind_at', 'timestamptz', shiftReminder(row, date, time)]);
    }
    if (set.length > 0)
      await tx.json(
        `update public.tasks set ${set.map(([c, t], i) => `${c} = $${i + 2}::text::${t}`).join(', ')}
          where id = $1::text::uuid returning to_jsonb(true) as r`,
        [a.id, ...set.map(([, , v]) => (v === null ? null : String(v)))],
      );
    return { data: { today, task: await readTask(tx, a.id) }, entityId: a.id };
  },
});

/**
 * Selesaikan tugas berulang (model bergulir): baris ini menjadi riwayat, baris baru dengan id
 * DETERMINISTIK menjadi kejadian berikutnya. Sama persis dengan completeRecurring di webapp & APK.
 */
async function completeRecurring(ctx: ToolContext, row: TaskRow): Promise<string | null> {
  const { tx, today } = ctx;
  const seriesId = row.series_id ?? row.id;
  const next = nextDueAfterCompletion(row.rrule!, row.due_date!, today);
  await tx.json(
    `update public.tasks set status = 'done', completed_at = now(), rrule = null, series_id = $2::text::uuid
      where id = $1::text::uuid returning to_jsonb(true) as r`,
    [row.id, seriesId],
  );
  if (!next) return null;
  const nextId = await nextOccurrenceId(seriesId, next);
  const remind = row.remind_at
    ? new Date(
        Date.parse(row.remind_at) + diffLocalDays(row.due_date!, next) * 86_400_000,
      ).toISOString()
    : null;
  const made = await tx.json<boolean>(
    `insert into public.tasks (id, title, notes, list_id, parent_id, priority, due_time, position, due_date, remind_at, rrule, series_id)
     select $2::text::uuid, title, notes, list_id, parent_id, priority, due_time, position, $3::text::date,
            $4::text::timestamptz, $5::text, $6::text::uuid
       from public.tasks where id = $1::text::uuid
     on conflict (id) do nothing returning to_jsonb(true) as r`,
    [row.id, nextId, next, remind, row.rrule, seriesId],
  );
  if (made.length === 0) return nextId; // sudah dibuat perangkat lain
  const subs = await tx.json<string>(
    `select to_jsonb(id) as r from public.tasks where parent_id = $1::text::uuid and deleted_at is null`,
    [row.id],
  );
  for (const sub of subs)
    await tx.json(
      `insert into public.tasks (id, title, notes, list_id, parent_id, priority, due_time, position)
       select $2::text::uuid, title, notes, list_id, $3::text::uuid, priority, null, position
         from public.tasks where id = $1::text::uuid
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [sub, await nextSubtaskId(nextId, sub), nextId],
    );
  return nextId;
}

const completeTask = defineTool({
  name: 'complete_task',
  title: 'Selesaikan tugas',
  description:
    'Tandai selesai. Tugas berulang otomatis membuat kejadian berikutnya, yang dikembalikan di `next`.',
  scope: 'tasks:write',
  write: true,
  idempotent: true,
  entity: 'task',
  input: z.object({ id: f.id }),
  output: z.object({ today: z.string(), task, next: task.nullable() }),
  async run(ctx, { id }) {
    const { tx, today } = ctx;
    const row = await lockTask(tx, id);
    if (!row) throw notFound('Tugas');
    if (row.status === 'cancelled')
      throw new ToolError(
        'invalid_input',
        'Tugas ini dibatalkan. Bila pengguna memang mengerjakannya, panggil reopen_task dulu.',
      );
    let nextId: string | null = null;
    if (row.status !== 'done') {
      if (row.rrule && row.due_date && !row.parent_id) nextId = await completeRecurring(ctx, row);
      else
        await tx.json(
          `update public.tasks set status = 'done', completed_at = now() where id = $1::text::uuid returning to_jsonb(true) as r`,
          [id],
        );
    }
    return {
      data: {
        today,
        task: await readTask(tx, id),
        next: nextId ? ((await readTask(tx, nextId)) ?? null) : null,
      },
      entityId: id,
    };
  },
});

const reopenTask = defineTool({
  name: 'reopen_task',
  title: 'Buka kembali tugas',
  description:
    'Kembalikan tugas yang selesai atau dibatalkan menjadi belum selesai. Pada tugas berulang, kejadian berikutnya yang sudah dibuat tetap ada.',
  scope: 'tasks:write',
  write: true,
  idempotent: true,
  entity: 'task',
  input: z.object({ id: f.id }),
  output: z.object({ today: z.string(), task }),
  async run({ tx, today }, { id }) {
    const row = await lockTask(tx, id);
    if (!row) throw notFound('Tugas');
    if (row.status === 'done' || row.status === 'cancelled')
      await tx.json(
        `update public.tasks set status = 'todo', completed_at = null where id = $1::text::uuid returning to_jsonb(true) as r`,
        [id],
      );
    return { data: { today, task: await readTask(tx, id) }, entityId: id };
  },
});

export const taskTools = [listTasks, getTask, createTask, updateTask, completeTask, reopenTask];
