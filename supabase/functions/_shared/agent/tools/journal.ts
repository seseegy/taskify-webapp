// Alat Jurnal. Tidak ada alat untuk menimpa: agen hanya bisa menulis entri baru atau menambah di akhir.
import { z } from 'zod';
import type { Tx } from '../database.ts';
import { f, likePattern, newId, notFound, page, slice } from '../fields.ts';
import { defineTool } from '../tool.ts';

const MOOD = 'Mood 1 sangat buruk, 2 buruk, 3 biasa, 4 baik, 5 sangat baik';
const entry = z.object({
  id: z.string(),
  entry_date: z.string(),
  title: z.string().nullable(),
  mood: z.number().nullable().describe(MOOD),
  is_pinned: z.boolean(),
  excerpt: z.string(),
  length: z.number(),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type EntryJson = z.infer<typeof entry>;

const JSON_ENTRY = `jsonb_build_object('id', j.id, 'entry_date', j.entry_date, 'title', j.title, 'mood', j.mood,
  'is_pinned', j.is_pinned, 'excerpt', left(regexp_replace(j.content, '\\s+', ' ', 'g'), 200), 'length', char_length(j.content),
  'in_trash', j.deleted_at is not null, 'updated_at', j.updated_at)`;
const readEntry = async (tx: Tx, id: string) =>
  (
    await tx.json<EntryJson>(
      `select ${JSON_ENTRY} as r from public.journal_entries j where j.id = $1::text::uuid`,
      [id],
    )
  )[0];

const content = z.string().min(1).max(100_000);

const listJournal = defineTool({
  name: 'list_journal',
  title: 'Daftar jurnal',
  description:
    'Entri jurnal beserta mood, terbaru dulu. Isi hanya potongan; pakai get_journal_entry untuk isi penuh. Entri yang dikunci pengguna tidak ditampilkan, jadi jangan menyimpulkan suatu hari kosong.',
  scope: 'journal:read',
  write: false,
  idempotent: true,
  input: z.object({
    from: f.date.optional(),
    to: f.date.optional(),
    query: z.string().max(200).optional().describe('Kata di judul atau isi'),
    limit: f.limit,
    cursor: f.cursor,
  }),
  output: z.object({
    today: z.string(),
    entries: z.array(entry),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today }, a) {
    const rows = await tx.json<EntryJson>(
      `select ${JSON_ENTRY} as r from public.journal_entries j
        where j.deleted_at is null
          and ($1::text is null or j.entry_date >= $1::text::date)
          and ($2::text is null or j.entry_date <= $2::text::date)
          and ($3::text is null or j.title ilike $3::text or j.content ilike $3::text)
        order by j.entry_date desc, j.created_at desc, j.id limit $4::int offset $5::int`,
      [
        a.from ?? null,
        a.to ?? null,
        a.query?.trim() ? likePattern(a.query) : null,
        a.limit + 1,
        Number(a.cursor ?? 0),
      ],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, entries: items, next_cursor } };
  },
});

const getEntry = defineTool({
  name: 'get_journal_entry',
  title: 'Buka jurnal',
  description:
    'Isi lengkap satu entri jurnal. Isi yang panjang dibagi: ulangi dengan offset = next_offset sampai null.',
  scope: 'journal:read',
  write: false,
  idempotent: true,
  input: z.object({ id: f.id, offset: z.number().int().min(0).default(0) }),
  output: z.object({
    today: z.string(),
    entry,
    content: z.string(),
    next_offset: z.number().nullable(),
  }),
  async run({ tx, today }, { id, offset }) {
    const found = await readEntry(tx, id);
    if (!found || found.in_trash) throw notFound('Entri jurnal');
    const [text] = await tx.json<string>(
      `select to_jsonb(content) as r from public.journal_entries where id = $1::text::uuid`,
      [id],
    );
    const part = slice(text ?? '', offset);
    return { data: { today, entry: found, content: part.text, next_offset: part.next_offset } };
  },
});

const createEntry = defineTool({
  name: 'create_journal_entry',
  title: 'Tulis jurnal',
  description:
    'Tulis entri jurnal baru. Satu hari boleh punya beberapa entri. Tulis sesuai ucapan pengguna; jangan mengarang perasaan atau mood.',
  scope: 'journal:write',
  write: true,
  idempotent: false,
  entity: 'journal',
  input: z.object({
    content: content.describe('Isi dalam Markdown'),
    title: z.string().trim().max(200).optional(),
    entry_date: f.date.optional().describe('Bawaan: hari ini'),
    mood: z
      .number()
      .int()
      .min(1)
      .max(5)
      .optional()
      .describe(`${MOOD}. Hanya bila pengguna menyebutnya`),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), entry, already_existed: z.boolean() }),
  async run({ tx, today, tokenId }, a) {
    const id = await newId(tokenId, 'journal', a.request_id);
    const made = await tx.json<boolean>(
      `insert into public.journal_entries (id, entry_date, title, content, mood)
       values ($1::text::uuid, $2::text::date, nullif($3::text, ''), $4::text, $5::text::smallint)
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [
        id,
        a.entry_date ?? today,
        a.title ?? null,
        a.content,
        a.mood === undefined ? null : String(a.mood),
      ],
    );
    const saved = await readEntry(tx, id);
    if (!saved) throw notFound('Entri jurnal');
    return { data: { today, entry: saved, already_existed: made.length === 0 }, entityId: id };
  },
});

const appendEntry = defineTool({
  name: 'append_journal_entry',
  title: 'Tambah isi jurnal',
  description: 'Tambahkan teks di akhir entri jurnal tanpa mengubah isi yang sudah ada.',
  scope: 'journal:write',
  write: true,
  idempotent: false,
  entity: 'journal',
  input: z.object({ id: f.id, content: content.describe('Teks yang ditambahkan, dalam Markdown') }),
  output: z.object({ today: z.string(), entry }),
  async run({ tx, today }, a) {
    const done = await tx.json<boolean>(
      `update public.journal_entries
          set content = case when content = '' then $2::text else rtrim(content, E'\\n') || E'\\n\\n' || $2::text end
        where id = $1::text::uuid and deleted_at is null returning to_jsonb(true) as r`,
      [a.id, a.content],
    );
    if (done.length === 0) throw notFound('Entri jurnal');
    return { data: { today, entry: await readEntry(tx, a.id) }, entityId: a.id };
  },
});

export const journalTools = [listJournal, getEntry, createEntry, appendEntry];
