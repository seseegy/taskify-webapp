// Alat Catatan. Catatan terkunci tidak terlihat sama sekali (policy agent_* di database).
import { z } from 'zod';
import type { Tx } from '../database.ts';
import { conflict, f, likePattern, newId, notFound, page, slice } from '../fields.ts';
import { defineTool } from '../tool.ts';

const note = z.object({
  id: z.string(),
  title: z.string().nullable(),
  note_date: z.string().nullable().describe('Tanggal catatan, atau null untuk catatan bebas'),
  is_pinned: z.boolean(),
  excerpt: z.string(),
  length: z.number().describe('Jumlah karakter isi'),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type NoteJson = z.infer<typeof note>;

const JSON_NOTE = `jsonb_build_object('id', n.id, 'title', n.title, 'note_date', n.note_date, 'is_pinned', n.is_pinned,
  'excerpt', left(regexp_replace(n.content, '\\s+', ' ', 'g'), 200), 'length', char_length(n.content),
  'in_trash', n.deleted_at is not null, 'updated_at', n.updated_at)`;

const readNote = async (tx: Tx, id: string) =>
  (
    await tx.json<NoteJson>(
      `select ${JSON_NOTE} as r from public.notes n where n.id = $1::text::uuid`,
      [id],
    )
  )[0];

const title = z.string().trim().max(200);
const content = z.string().max(100_000);

const listNotes = defineTool({
  name: 'list_notes',
  title: 'Daftar catatan',
  description:
    'Daftar catatan: yang disematkan dulu, lalu yang terakhir diubah. Isi hanya potongan; pakai get_note untuk isi penuh. Catatan yang dikunci pengguna tidak ditampilkan.',
  scope: 'notes:read',
  write: false,
  idempotent: true,
  input: z.object({
    query: z.string().max(200).optional().describe('Saring menurut judul atau isi'),
    from: f.date.optional().describe('Tanggal catatan paling awal'),
    to: f.date.optional().describe('Tanggal catatan paling akhir'),
    limit: f.limit,
    cursor: f.cursor,
  }),
  output: z.object({ today: z.string(), notes: z.array(note), next_cursor: z.string().nullable() }),
  async run({ tx, today }, a) {
    const rows = await tx.json<NoteJson>(
      `select ${JSON_NOTE} as r from public.notes n
        where n.deleted_at is null
          and ($1::text is null or n.title ilike $1::text or n.content ilike $1::text)
          and ($2::text is null or n.note_date >= $2::text::date)
          and ($3::text is null or n.note_date <= $3::text::date)
        order by n.is_pinned desc, n.updated_at desc, n.id limit $4::int offset $5::int`,
      [
        a.query?.trim() ? likePattern(a.query) : null,
        a.from ?? null,
        a.to ?? null,
        a.limit + 1,
        Number(a.cursor ?? 0),
      ],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, notes: items, next_cursor } };
  },
});

const getNote = defineTool({
  name: 'get_note',
  title: 'Buka catatan',
  description:
    'Isi lengkap satu catatan (Markdown). Isi yang panjang dibagi: ulangi dengan offset = next_offset sampai null.',
  scope: 'notes:read',
  write: false,
  idempotent: true,
  input: z.object({ id: f.id, offset: z.number().int().min(0).default(0) }),
  output: z.object({
    today: z.string(),
    note,
    content: z.string(),
    next_offset: z.number().nullable(),
  }),
  async run({ tx, today }, { id, offset }) {
    const found = await readNote(tx, id);
    if (!found || found.in_trash) throw notFound('Catatan');
    const [text] = await tx.json<string>(
      `select to_jsonb(content) as r from public.notes where id = $1::text::uuid`,
      [id],
    );
    const part = slice(text ?? '', offset);
    return { data: { today, note: found, content: part.text, next_offset: part.next_offset } };
  },
});

const createNote = defineTool({
  name: 'create_note',
  title: 'Buat catatan',
  description: 'Buat catatan baru dalam Markdown.',
  scope: 'notes:write',
  write: true,
  idempotent: false,
  entity: 'note',
  input: z.object({
    title: title.optional(),
    content: content.min(1).describe('Isi dalam Markdown'),
    note_date: f.date.optional().describe('Tempelkan ke tanggal ini; kosong = catatan bebas'),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), note, already_existed: z.boolean() }),
  async run({ tx, today, tokenId }, a) {
    const id = await newId(tokenId, 'note', a.request_id);
    const made = await tx.json<boolean>(
      `insert into public.notes (id, title, content, note_date)
       values ($1::text::uuid, nullif($2::text, ''), $3::text, $4::text::date)
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [id, a.title ?? null, a.content, a.note_date ?? null],
    );
    const saved = await readNote(tx, id);
    if (!saved) throw notFound('Catatan');
    return { data: { today, note: saved, already_existed: made.length === 0 }, entityId: id };
  },
});

const appendNote = defineTool({
  name: 'append_note',
  title: 'Tambah isi catatan',
  description:
    'Tambahkan teks di akhir catatan tanpa mengubah isi yang sudah ada. Pilih ini daripada update_note bila hanya menambah.',
  scope: 'notes:write',
  write: true,
  idempotent: false,
  entity: 'note',
  input: z.object({
    id: f.id,
    content: content.min(1).describe('Teks yang ditambahkan, dalam Markdown'),
  }),
  output: z.object({ today: z.string(), note }),
  async run({ tx, today }, a) {
    const done = await tx.json<boolean>(
      `update public.notes set content = case when content = '' then $2::text else rtrim(content, E'\\n') || E'\\n\\n' || $2::text end
        where id = $1::text::uuid and deleted_at is null returning to_jsonb(true) as r`,
      [a.id, a.content],
    );
    if (done.length === 0) throw notFound('Catatan');
    return { data: { today, note: await readNote(tx, a.id) }, entityId: a.id };
  },
});

const updateNote = defineTool({
  name: 'update_note',
  title: 'Ubah catatan',
  description:
    'Ubah judul, tanggal, sematan, atau GANTI SELURUH isi. Baca dulu isi lengkapnya dengan get_note; bagian yang tidak kamu tulis ulang akan hilang.',
  scope: 'notes:write',
  write: true,
  idempotent: true,
  entity: 'note',
  input: z.object({
    id: f.id,
    updated_at: f.updatedAt,
    title: title.nullable().optional(),
    content: content.optional().describe('Isi baru yang lengkap'),
    note_date: f.date.nullable().optional(),
    is_pinned: z.boolean().optional(),
  }),
  output: z.object({ today: z.string(), note }),
  async run({ tx, today }, a) {
    const [same] = await tx.json<boolean>(
      `select to_jsonb(updated_at = $2::text::timestamptz) as r from public.notes
        where id = $1::text::uuid and deleted_at is null for update`,
      [a.id, a.updated_at],
    );
    if (same === undefined) throw notFound('Catatan');
    if (!same) throw conflict(await readNote(tx, a.id));
    const set: [string, string, string | null][] = [];
    if (a.title !== undefined) set.push(['title', 'text', a.title || null]);
    if (a.content !== undefined) set.push(['content', 'text', a.content]);
    if (a.note_date !== undefined) set.push(['note_date', 'date', a.note_date]);
    if (a.is_pinned !== undefined) set.push(['is_pinned', 'boolean', String(a.is_pinned)]);
    if (set.length > 0)
      await tx.json(
        `update public.notes set ${set.map(([c, t], i) => `${c} = $${i + 2}::text::${t}`).join(', ')}
          where id = $1::text::uuid returning to_jsonb(true) as r`,
        [a.id, ...set.map(([, , v]) => v)],
      );
    return { data: { today, note: await readNote(tx, a.id) }, entityId: a.id };
  },
});

export const noteTools = [listNotes, getNote, createNote, appendNote, updateNote];
