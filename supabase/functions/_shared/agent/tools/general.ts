// Alat umum: keadaan saat ini dan pencarian lintas bagian.
import { z } from 'zod';
import { f, likePattern } from '../fields.ts';
import { defineTool } from '../tool.ts';
import { allLists } from './tasks.ts';

const getContext = defineTool({
  name: 'get_context',
  title: 'Keadaan Taskify',
  description:
    'Tanggal hari ini, zona waktu, izin yang diberikan, dan daftar tugas yang ada. Panggil di awal bila butuh tanggal atau nama daftar.',
  scope: null,
  write: false,
  idempotent: true,
  input: z.object({}),
  output: z.object({
    today: z.string(),
    timezone: z.string(),
    permissions: z.array(z.string()),
    task_lists: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
  async run({ tx, today, scopes }) {
    const lists = scopes.includes('tasks:read') ? await allLists(tx) : [];
    return {
      data: {
        today,
        timezone: 'Asia/Jakarta (WIB, UTC+7)',
        permissions: [...scopes],
        task_lists: lists,
      },
    };
  },
});

const hit = z.object({
  type: z.enum(['task', 'note']),
  id: z.string(),
  title: z.string(),
  excerpt: z.string(),
  updated_at: z.string(),
});

const excerpt = (column: string) =>
  `regexp_replace(substr(${column}, greatest(1, position(lower($2::text) in lower(${column})) - 60), 200), '\\s+', ' ', 'g')`;

const search = defineTool({
  name: 'search',
  title: 'Cari',
  description:
    'Cari kata di judul dan isi semua bagian yang diizinkan. Buka hasilnya dengan get_task atau get_note.',
  scope: null,
  write: false,
  idempotent: true,
  input: z.object({ query: z.string().trim().min(2).max(200), limit: f.limit }),
  output: z.object({ today: z.string(), results: z.array(hit) }),
  async run({ tx, today, scopes }, a) {
    const sources: string[] = [];
    if (scopes.includes('tasks:read'))
      sources.push(`select 'task' as type, id, title, ${excerpt("coalesce(notes, '')")} as excerpt, updated_at
        from public.tasks where deleted_at is null and (title ilike $1::text or notes ilike $1::text)`);
    if (scopes.includes('notes:read'))
      sources.push(`select 'note' as type, id, coalesce(nullif(title, ''), 'Tanpa judul') as title,
        ${excerpt('content')} as excerpt, updated_at
        from public.notes where deleted_at is null and (title ilike $1::text or content ilike $1::text)`);
    const rows = sources.length
      ? await tx.json(
          `select to_jsonb(s) as r from (${sources.join(' union all ')}) s
            order by (s.title ilike $1::text) desc, s.updated_at desc, s.id limit $3::int`,
          [likePattern(a.query), a.query, a.limit],
        )
      : [];
    return { data: { today, results: rows } };
  },
});

export const generalTools = [getContext, search];
