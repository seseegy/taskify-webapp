// Alat Vault Kode: snippet, project, dan versi zip. Konfigurasi terenkripsi tidak pernah tersedia.
import { z } from 'zod';
import { storageKey } from '../../ids.ts';
import { LANGUAGES, languageFromPath } from '../../languages.ts';
import { generatedFolder, isSecretPath } from '../../zip-paths.ts';
import type { Tx } from '../database.ts';
import {
  conflict,
  f,
  likePattern,
  MAX_TEXT,
  newId,
  notFound,
  page,
  slice,
  UPLOAD_URL_HINT,
  uploadCommand,
} from '../fields.ts';
import { defineTool, ToolError, type ToolContext } from '../tool.ts';
import { listZip, readZipText } from '../zip.ts';

// ------------------------------------------------------------------ snippet
const MAX_FILES = 20;
const MAX_CODE = 262_144;

const fileInfo = z.object({
  id: z.string(),
  name: z.string(),
  language: z.string(),
  length: z.number().describe('Jumlah karakter'),
});
type FileInfo = z.infer<typeof fileInfo>;
const snippet = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  is_favorite: z.boolean(),
  files: z.array(fileInfo),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type SnippetJson = z.infer<typeof snippet>;

/**
 * Snippet lama bisa belum punya baris berkas; isinya masih di snippets.language/code. Aplikasi menampilkannya
 * sebagai satu berkas bernama `snippet.<ekstensi>`, begitu juga di sini. Id-nya meminjam id snippet.
 */
const LEGACY_NAME = `'snippet.' || case s.language ${LANGUAGES.filter((l) => l.ext[0])
  .map((l) => `when '${l.value}' then '${l.ext[0]}'`)
  .join(' ')} else 'txt' end`;
const JSON_SNIPPET = `jsonb_build_object('id', s.id, 'title', s.title, 'description', s.description, 'is_favorite', s.is_favorite,
  'files', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'language', x.language,
                                                         'length', char_length(x.code)) order by x.position, x.created_at, x.id)
                       from public.snippet_files x where x.snippet_id = s.id and x.deleted_at is null),
                    case when s.code <> '' then jsonb_build_array(jsonb_build_object('id', s.id, 'name', ${LEGACY_NAME},
                      'language', s.language, 'length', char_length(s.code))) else '[]'::jsonb end),
  'in_trash', s.deleted_at is not null, 'updated_at', s.updated_at)`;

const readSnippet = async (tx: Tx, id: string) =>
  (
    await tx.json<SnippetJson>(
      `select ${JSON_SNIPPET} as r from public.snippets s where s.id = $1::text::uuid`,
      [id],
    )
  )[0];

const title = z.string().trim().min(1).max(200);
const description = z.string().trim().max(2000);
const fileName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (v) => !/[\p{Cc}/\\]/u.test(v),
    'Nama berkas tidak boleh memuat garis miring atau karakter kendali.',
  );
const LANGUAGE_VALUES = LANGUAGES.map((l) => l.value);
const inputFile = z.object({
  name: fileName.describe('Nama dengan ekstensi, mis. deploy.sh'),
  code: z.string().max(MAX_CODE),
  language: z
    .string()
    .refine(
      (v) => LANGUAGE_VALUES.includes(v),
      `Bahasa harus salah satu dari: ${LANGUAGE_VALUES.join(', ')}.`,
    )
    .optional()
    .describe('Bawaan: tetap untuk berkas yang sudah ada, ditebak dari ekstensi untuk yang baru'),
});
type InputFile = z.infer<typeof inputFile>;

const uniqueNames = (files: { name: string }[]) =>
  new Set(files.map((x) => x.name)).size === files.length;

/** Simpan sekaligus: trigger revisi & cermin menilai keadaan akhir, bukan setiap berkas. */
const putFiles = (
  tx: Tx,
  snippetId: string,
  files: (InputFile & { id: string; position: number })[],
) =>
  tx.json(
    `insert into public.snippet_files (id, snippet_id, name, language, code, position)
     select x.id, $1::text::uuid, x.name, x.language, x.code, x.position
       from jsonb_to_recordset($2::text::jsonb) as x(id uuid, name text, language text, code text, position float8)
     on conflict (id) do update set language = excluded.language, code = excluded.code
     returning to_jsonb(true) as r`,
    [
      snippetId,
      JSON.stringify(
        files.map((x) => ({ ...x, language: x.language ?? languageFromPath(x.name) })),
      ),
    ],
  );

const listSnippets = defineTool({
  name: 'list_snippets',
  title: 'Daftar snippet',
  description:
    'Daftar snippet kode di Vault: favorit dulu, lalu yang terakhir diubah. Buka isinya dengan get_snippet.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Saring menurut judul, deskripsi, nama berkas, atau isi kode'),
    language: z.string().max(40).optional(),
    limit: f.limit,
    cursor: f.cursor,
  }),
  output: z.object({
    today: z.string(),
    snippets: z.array(snippet),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today }, a) {
    const rows = await tx.json<SnippetJson>(
      `select ${JSON_SNIPPET} as r from public.snippets s
        where s.deleted_at is null
          and ($1::text is null or s.title ilike $1::text or s.description ilike $1::text or s.code ilike $1::text
               or exists (select 1 from public.snippet_files q where q.snippet_id = s.id and q.deleted_at is null
                           and (q.name ilike $1::text or q.code ilike $1::text)))
          and ($2::text is null or s.language = $2::text or exists (select 1 from public.snippet_files q
                where q.snippet_id = s.id and q.deleted_at is null and q.language = $2::text))
        order by s.is_favorite desc, s.updated_at desc, s.id limit $3::int offset $4::int`,
      [
        a.query?.trim() ? likePattern(a.query) : null,
        a.language ?? null,
        a.limit + 1,
        Number(a.cursor ?? 0),
      ],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, snippets: items, next_cursor } };
  },
});

const getSnippet = defineTool({
  name: 'get_snippet',
  title: 'Buka snippet',
  description:
    'Satu snippet dengan kodenya. Bila totalnya terlalu panjang, `code` bernilai null: minta satu per satu dengan `file`, lalu lanjutkan dengan offset = next_offset.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({
    id: f.id,
    file: z.string().max(120).optional().describe('Nama berkas, untuk mengambil satu berkas saja'),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.object({
    today: z.string(),
    snippet,
    code: z.array(
      z.object({
        name: z.string(),
        code: z.string().nullable(),
        next_offset: z.number().nullable(),
      }),
    ),
  }),
  async run({ tx, today }, a) {
    const found = await readSnippet(tx, a.id);
    if (!found || found.in_trash) throw notFound('Snippet');
    const wanted = a.file === undefined ? found.files : [pickFile(found.files, a.file)];
    const tooLong = a.file === undefined && wanted.reduce((n, x) => n + x.length, 0) > MAX_TEXT;
    const code: { name: string; code: string | null; next_offset: number | null }[] = [];
    if (tooLong) for (const x of wanted) code.push({ name: x.name, code: null, next_offset: 0 });
    else {
      const bodies = await tx.json<{ id: string; code: string }>(
        `select jsonb_build_object('id', id, 'code', code) as r from public.snippet_files
          where snippet_id = $1::text::uuid and deleted_at is null and ($2::text is null or id = $2::text::uuid)
         union all
         select jsonb_build_object('id', id, 'code', code) from public.snippets where id = $1::text::uuid`,
        [a.id, a.file === undefined ? null : wanted[0]!.id],
      );
      for (const x of wanted) {
        const part = slice(
          bodies.find((b) => b.id === x.id)?.code ?? '',
          a.file === undefined ? 0 : a.offset,
        );
        code.push({ name: x.name, code: part.text, next_offset: part.next_offset });
      }
    }
    return { data: { today, snippet: found, code } };
  },
});

/** Bahasa yang dipilih pengguna tidak ditebak ulang hanya karena kodenya diubah. */
const keepLanguage = (x: InputFile, old: FileInfo) => ({
  ...x,
  id: old.id,
  language: x.language ?? old.language,
  position: 0,
});

/** Nama berkas di dalam satu snippet boleh sama (dibuat di aplikasi), jadi bisa ambigu. */
function pickFile(files: FileInfo[], name: string): FileInfo {
  const hits = files.filter((x) => x.name === name);
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1)
    throw new ToolError(
      'ambiguous',
      `Ada beberapa berkas bernama "${name}". Minta pengguna mengganti salah satu namanya.`,
    );
  throw new ToolError('not_found', `Berkas "${name}" tidak ada di snippet ini.`, {
    options: files.map((x) => x.name),
  });
}

const createSnippet = defineTool({
  name: 'create_snippet',
  title: 'Simpan snippet',
  description:
    'Simpan snippet baru di Vault, berisi satu atau beberapa berkas. Jangan menyimpan kata sandi atau kunci API.',
  scope: 'vault:write',
  write: true,
  idempotent: false,
  entity: 'snippet',
  input: z.object({
    title,
    description: description.optional(),
    files: z
      .array(inputFile)
      .min(1)
      .max(MAX_FILES)
      .refine(uniqueNames, 'Nama berkas harus berbeda-beda.'),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), snippet, already_existed: z.boolean() }),
  async run({ tx, today, tokenId }, a) {
    const id = await newId(tokenId, 'snippet', a.request_id);
    const first = a.files[0]!;
    const made = await tx.json<boolean>(
      `insert into public.snippets (id, title, description, language, code)
       values ($1::text::uuid, $2::text, nullif($3::text, ''), $4::text, $5::text)
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [
        id,
        a.title,
        a.description ?? null,
        first.language ?? languageFromPath(first.name),
        first.code,
      ],
    );
    if (made.length > 0)
      await putFiles(
        tx,
        id,
        a.files.map((x, position) => ({ ...x, id: crypto.randomUUID() as string, position })),
      );
    const saved = await readSnippet(tx, id);
    if (!saved) throw notFound('Snippet');
    return { data: { today, snippet: saved, already_existed: made.length === 0 }, entityId: id };
  },
});

const updateSnippet = defineTool({
  name: 'update_snippet',
  title: 'Ubah snippet',
  description:
    'Ubah judul, deskripsi, atau berkas. `files` mengganti SELURUH isi berkas dengan nama yang sama dan menambah yang belum ada; berkas lain tidak tersentuh. `remove_files` membuang berkas menurut nama. Snippet yang tautannya sedang aktif tidak bisa diubah.',
  scope: 'vault:write',
  write: true,
  idempotent: true,
  entity: 'snippet',
  input: z.object({
    id: f.id,
    updated_at: f.updatedAt,
    title: title.optional(),
    description: description.nullable().optional(),
    files: z
      .array(inputFile)
      .max(MAX_FILES)
      .refine(uniqueNames, 'Nama berkas harus berbeda-beda.')
      .optional(),
    remove_files: z.array(z.string().max(120)).max(MAX_FILES).optional(),
  }),
  output: z.object({ today: z.string(), snippet }),
  async run({ tx, today }, a) {
    const [same] = await tx.json<boolean>(
      `select to_jsonb(updated_at = $2::text::timestamptz) as r from public.snippets
        where id = $1::text::uuid and deleted_at is null for update`,
      [a.id, a.updated_at],
    );
    let current = await readSnippet(tx, a.id);
    if (same === undefined || !current) throw notFound('Snippet');
    if (!same) throw conflict(current);
    if (current.files[0]?.id === a.id && (a.files || a.remove_files)) {
      // Snippet lama: jadikan isinya berkas dulu. Tanpa ini berkas baru menimpa kode lamanya (trigger cermin).
      await tx.json(
        `insert into public.snippet_files (id, snippet_id, name, language, code, position)
         select $2::text::uuid, id, $3::text, language, code, 0 from public.snippets where id = $1::text::uuid
         returning to_jsonb(true) as r`,
        [a.id, crypto.randomUUID(), current.files[0].name],
      );
      current = (await readSnippet(tx, a.id))!;
    }

    const existing = current.files;
    const removed = [...new Set(a.remove_files ?? [])].map((n) => pickFile(existing, n));
    const writes = a.files ?? [];
    if (writes.some((x) => removed.some((r) => r.name === x.name)))
      throw new ToolError('invalid_input', 'Satu berkas tidak bisa diisi dan dibuang sekaligus.');
    const positions = await tx.json<number>(
      `select to_jsonb(coalesce(max(position), -1)) as r from public.snippet_files where snippet_id = $1::text::uuid`,
      [a.id],
    );
    let next = (positions[0] ?? -1) + 1;
    const files = writes.map((x) =>
      existing.some((c) => c.name === x.name)
        ? keepLanguage(x, pickFile(existing, x.name))
        : { ...x, id: crypto.randomUUID() as string, position: next++ },
    );
    const total =
      existing.length -
      removed.length +
      files.filter((x) => !existing.some((c) => c.id === x.id)).length;
    if (total < 1 || total > MAX_FILES)
      throw new ToolError('invalid_input', `Snippet harus punya 1 sampai ${MAX_FILES} berkas.`);

    if (a.title !== undefined || a.description !== undefined)
      await tx.json(
        `update public.snippets set title = coalesce($2::text, title),
                description = case when $3::text::boolean then nullif($4::text, '') else description end
          where id = $1::text::uuid returning to_jsonb(true) as r`,
        [a.id, a.title ?? null, String(a.description !== undefined), a.description ?? null],
      );
    if (files.length > 0) await putFiles(tx, a.id, files);
    if (removed.length > 0)
      await tx.json(
        `update public.snippet_files set deleted_at = now()
          where snippet_id = $1::text::uuid and id in (select (jsonb_array_elements_text($2::text::jsonb))::uuid)
          returning to_jsonb(true) as r`,
        [a.id, JSON.stringify(removed.map((x) => x.id))],
      );
    return { data: { today, snippet: await readSnippet(tx, a.id) }, entityId: a.id };
  },
});

// ------------------------------------------------------------------ project
const MAX_ZIP = 100 * 1024 * 1024;
const UPLOAD_TTL = 15 * 60;
const DOWNLOAD_TTL = 10 * 60;

const version = z.object({
  id: z.string(),
  label: z.string().nullable(),
  file_name: z.string(),
  size_bytes: z.number(),
  note: z.string().nullable(),
  created_at: z.string(),
});
type VersionJson = z.infer<typeof version>;
const project = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  repo_url: z.string().nullable(),
  is_favorite: z.boolean(),
  version_count: z.number(),
  latest_version: version.nullable(),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type ProjectJson = z.infer<typeof project>;

const JSON_VERSION = `jsonb_build_object('id', a.id, 'label', a.version_label, 'file_name', a.file_name,
  'size_bytes', a.size_bytes, 'note', a.note, 'created_at', a.created_at)`;
const OF_PROJECT = `a.entity_type = 'code_project' and a.entity_id = p.id and a.deleted_at is null and a.status = 'uploaded'`;
const JSON_PROJECT = `jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'repo_url', p.repo_url,
  'is_favorite', p.is_favorite, 'version_count', (select count(*) from public.attachments a where ${OF_PROJECT}),
  'latest_version', (select ${JSON_VERSION} from public.attachments a where ${OF_PROJECT} order by a.created_at desc, a.id limit 1),
  'in_trash', p.deleted_at is not null, 'updated_at', p.updated_at)`;

const readProject = async (tx: Tx, id: string) =>
  (
    await tx.json<ProjectJson>(
      `select ${JSON_PROJECT} as r from public.code_projects p where p.id = $1::text::uuid`,
      [id],
    )
  )[0];
const readVersion = async (tx: Tx, id: string) =>
  (
    await tx.json<VersionJson & { storage_key: string; project_id: string }>(
      `select ${JSON_VERSION} || jsonb_build_object('storage_key', a.storage_key, 'project_id', a.entity_id) as r
         from public.attachments a where a.id = $1::text::uuid and a.deleted_at is null and a.status = 'uploaded'
          and exists (select 1 from public.code_projects p where p.id = a.entity_id and p.deleted_at is null)`,
      [id],
    )
  )[0];
/** Bentuk yang boleh dilihat agen: tanpa kunci penyimpanan. */
const publicVersion = ({
  id,
  label,
  file_name,
  size_bytes,
  note,
  created_at,
}: VersionJson): VersionJson => ({
  id,
  label,
  file_name,
  size_bytes,
  note,
  created_at,
});

/** Nama (tanpa beda huruf besar) atau id. */
async function resolveProject(tx: Tx, value: string): Promise<{ id: string; name: string }> {
  const wanted = value.trim().toLowerCase();
  const hits = await tx.json<{ id: string; name: string }>(
    `select jsonb_build_object('id', id, 'name', name) as r from public.code_projects
      where deleted_at is null and (id::text = $1::text or lower(btrim(name)) = $1::text) limit 5`,
    [wanted],
  );
  if (hits.length === 1) return hits[0]!;
  if (hits.length > 1)
    throw new ToolError('ambiguous', `Ada beberapa project bernama "${value}". Pakai id-nya.`, {
      options: hits,
    });
  throw new ToolError(
    'not_found',
    `Project "${value}" tidak ada. Lihat list_projects, atau buat dengan create_project.`,
  );
}
const projectRef = z.string().min(1).max(120).describe('Nama atau id project');

const zipName = z
  .string()
  .trim()
  .max(200)
  .refine(
    (v) => /^[^/\\\p{Cc}]+\.zip$/iu.test(v) && !v.includes('..'),
    'Nama harus berakhiran .zip, tanpa garis miring atau dua titik beruntun.',
  );

const listProjects = defineTool({
  name: 'list_projects',
  title: 'Daftar project',
  description: 'Daftar project di Vault beserta versi terbarunya.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({ query: z.string().max(200).optional(), limit: f.limit, cursor: f.cursor }),
  output: z.object({
    today: z.string(),
    projects: z.array(project),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today }, a) {
    const rows = await tx.json<ProjectJson>(
      `select ${JSON_PROJECT} as r from public.code_projects p
        where p.deleted_at is null and ($1::text is null or p.name ilike $1::text or p.description ilike $1::text)
        order by p.is_favorite desc, p.updated_at desc, p.id limit $2::int offset $3::int`,
      [a.query?.trim() ? likePattern(a.query) : null, a.limit + 1, Number(a.cursor ?? 0)],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, projects: items, next_cursor } };
  },
});

const getProject = defineTool({
  name: 'get_project',
  title: 'Buka project',
  description: 'Satu project dengan riwayat versinya, terbaru dulu.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({ project: projectRef, limit: f.limit, cursor: f.cursor }),
  output: z.object({
    today: z.string(),
    project,
    versions: z.array(version),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today }, a) {
    const { id } = await resolveProject(tx, a.project);
    const rows = await tx.json<VersionJson>(
      `select ${JSON_VERSION} as r from public.attachments a join public.code_projects p on p.id = $1::text::uuid
        where ${OF_PROJECT} order by a.created_at desc, a.id limit $2::int offset $3::int`,
      [id, a.limit + 1, Number(a.cursor ?? 0)],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, project: await readProject(tx, id), versions: items, next_cursor } };
  },
});

const createProject = defineTool({
  name: 'create_project',
  title: 'Buat project',
  description:
    'Buat project kosong di Vault. Isinya ditambahkan sebagai versi zip dengan start_version_upload.',
  scope: 'vault:write',
  write: true,
  idempotent: false,
  entity: 'project',
  input: z.object({
    name: z.string().trim().min(1).max(120),
    description: description.optional(),
    repo_url: z
      .url({ protocol: /^https?$/ })
      .max(500)
      .optional(),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), project, already_existed: z.boolean() }),
  async run({ tx, today, now, tokenId }, a) {
    const id = await newId(tokenId, 'project', a.request_id);
    const made = await tx.json<boolean>(
      `insert into public.code_projects (id, name, description, repo_url, position)
       values ($1::text::uuid, $2::text, nullif($3::text, ''), $4::text, $5::text::float8)
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [id, a.name, a.description ?? null, a.repo_url ?? null, String(now.getTime())],
    );
    const saved = await readProject(tx, id);
    if (!saved) throw notFound('Project');
    return { data: { today, project: saved, already_existed: made.length === 0 }, entityId: id };
  },
});

const startVersionUpload = defineTool({
  name: 'start_version_upload',
  title: 'Mulai unggah versi',
  description:
    'Langkah 1 dari 3 untuk menambah versi zip ke project. Kirim berkasnya dengan `upload_command`, lalu panggil finish_version_upload dengan version_id dan file_name yang sama. Versi baru tercatat setelah langkah terakhir.',
  scope: 'vault:write',
  write: true,
  bucket: 'upload',
  idempotent: false,
  input: z.object({
    project: projectRef,
    file_name: zipName,
    size_bytes: z
      .number()
      .int()
      .min(1)
      .max(MAX_ZIP)
      .describe('Ukuran persis dalam byte; maksimal 100 MB'),
  }),
  output: z.object({
    today: z.string(),
    version_id: z.string(),
    upload_url: z.string().describe(UPLOAD_URL_HINT),
    upload_command: z.string(),
    expires_in_seconds: z.number(),
  }),
  async run({ tx, storage, today, userId }, a) {
    await resolveProject(tx, a.project);
    const id = crypto.randomUUID() as string;
    const url = await storage.signPut(
      storageKey(userId, id, a.file_name),
      a.size_bytes,
      UPLOAD_TTL,
    );
    return {
      data: {
        today,
        version_id: id,
        upload_url: url,
        upload_command: uploadCommand(url),
        expires_in_seconds: UPLOAD_TTL,
      },
    };
  },
});

const finishVersionUpload = defineTool({
  name: 'finish_version_upload',
  title: 'Selesaikan unggah versi',
  description:
    'Langkah terakhir: periksa zip yang sudah dikirim dan catat sebagai versi baru. Versi lama tidak tertimpa.',
  scope: 'vault:write',
  write: true,
  idempotent: true,
  entity: 'version',
  input: z.object({
    project: projectRef,
    version_id: f.id,
    file_name: zipName.describe('Sama persis seperti di start_version_upload'),
    label: z.string().trim().max(60).optional().describe('Mis. v1.2.0'),
    note: z.string().trim().max(2000).optional().describe('Apa yang berubah'),
  }),
  output: z.object({
    today: z.string(),
    project: z.object({ id: z.string(), name: z.string() }),
    version,
  }),
  async run({ tx, storage, today, userId }, a) {
    const target = await resolveProject(tx, a.project);
    const done = await readVersion(tx, a.version_id);
    if (done?.project_id === target.id)
      return { data: { today, project: target, version: publicVersion(done) }, entityId: done.id };
    const key = storageKey(userId, a.version_id, a.file_name);
    const object = await storage.head(key);
    if (!object)
      throw new ToolError(
        'not_uploaded',
        'Berkasnya belum sampai. Jalankan upload_command dulu, dan pastikan file_name sama seperti saat memulai.',
      );
    if (object.size < 1 || object.size > MAX_ZIP)
      throw new ToolError('invalid_input', 'Ukuran berkas harus 1 byte sampai 100 MB.');
    await tx.json(
      `insert into public.attachments (id, entity_type, entity_id, storage_key, file_name, mime_type, size_bytes,
                                       version_label, note, status, uploaded_at)
       values ($1::text::uuid, 'code_project', $2::text::uuid, $3::text, $4::text, 'application/zip', $5::text::bigint,
               nullif($6::text, ''), nullif($7::text, ''), 'uploaded', now())
       returning to_jsonb(true) as r`,
      [
        a.version_id,
        target.id,
        key,
        a.file_name,
        String(object.size),
        a.label ?? null,
        a.note ?? null,
      ],
    );
    const saved = await readVersion(tx, a.version_id);
    if (!saved) throw notFound('Versi');
    return {
      data: { today, project: target, version: publicVersion(saved) },
      entityId: a.version_id,
    };
  },
});

const getVersionDownload = defineTool({
  name: 'get_version_download',
  title: 'Unduh versi',
  description: 'Tautan unduh zip satu versi, berlaku 10 menit. Jangan ditulis ke tempat lain.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({ version_id: f.id }),
  output: z.object({
    today: z.string(),
    version,
    download_url: z.string(),
    expires_in_seconds: z.number(),
  }),
  async run({ tx, storage, today }, { version_id }) {
    const found = await readVersion(tx, version_id);
    if (!found) throw notFound('Versi');
    const url = await storage.signGet(found.storage_key, found.file_name, DOWNLOAD_TTL);
    return {
      data: {
        today,
        version: publicVersion(found),
        download_url: url,
        expires_in_seconds: DOWNLOAD_TTL,
      },
    };
  },
});

// ------------------------------------------------------------------ isi zip
const LIST_DEFAULT = 200;
const LIST_MAX = 500;

/** Versi beserta pembaca potongannya. Zip tidak pernah dimuat seluruhnya. */
async function openVersion({ tx, storage }: Pick<ToolContext, 'tx' | 'storage'>, id: string) {
  const found = await readVersion(tx, id);
  if (!found) throw notFound('Versi');
  const read = (start: number, length: number) => storage.read(found.storage_key, start, length);
  return { found, read, files: await listZip(read, found.size_bytes) };
}

const listVersionFiles = defineTool({
  name: 'list_version_files',
  title: 'Isi zip versi',
  description:
    'Daftar berkas di dalam zip satu versi, tanpa mengunduhnya. Folder yang bisa dibuat ulang (node_modules, .git, hasil build) disembunyikan dan disebut di `hidden_folders`, kecuali include_generated.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({
    version_id: f.id,
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Hanya path yang memuat teks ini, mis. "src/" atau ".sql"'),
    include_generated: z.boolean().default(false),
    limit: z.number().int().min(1).max(LIST_MAX).default(LIST_DEFAULT),
    cursor: f.cursor,
  }),
  output: z.object({
    today: z.string(),
    version,
    files: z.array(
      z.object({
        path: z.string(),
        size_bytes: z.number(),
        is_secret: z
          .boolean()
          .describe('Lazim memuat kredensial; isinya tidak bisa dibaca lewat alat ini'),
      }),
    ),
    matching_files: z.number(),
    total_files: z.number(),
    total_bytes: z.number().describe('Ukuran setelah diekstrak'),
    hidden_folders: z
      .array(z.object({ path: z.string(), files: z.number() }))
      .describe('Paling banyak 20'),
    next_cursor: z.string().nullable(),
  }),
  async run(ctx, a) {
    const { found, files } = await openVersion(ctx, a.version_id);
    const hidden = new Map<string, number>();
    const shown = files.filter(({ path }) => {
      const folder = a.include_generated ? null : generatedFolder(path);
      if (folder !== null) hidden.set(folder, (hidden.get(folder) ?? 0) + 1);
      return folder === null;
    });
    const wanted = a.query?.trim().toLowerCase() ?? '';
    const matches = shown.filter((x) => x.path.toLowerCase().includes(wanted));
    const offset = Number(a.cursor ?? 0);
    const { items, next_cursor } = page(
      matches.slice(offset, offset + a.limit + 1),
      a.limit,
      a.cursor,
    );
    return {
      data: {
        today: ctx.today,
        version: publicVersion(found),
        files: items.map((x) => ({
          path: x.path,
          size_bytes: x.size,
          is_secret: isSecretPath(x.path),
        })),
        matching_files: matches.length,
        total_files: files.length,
        total_bytes: files.reduce((n, x) => n + x.size, 0),
        hidden_folders: [...hidden]
          .sort((x, y) => y[1] - x[1])
          .slice(0, 20)
          .map(([path, n]) => ({ path, files: n })),
        next_cursor,
      },
    };
  },
});

const readVersionFile = defineTool({
  name: 'read_version_file',
  title: 'Baca berkas di zip',
  description:
    'Isi satu berkas teks di dalam zip satu versi, maksimal 2 MB. Isi yang panjang dibagi: ulangi dengan offset = next_offset sampai null. Berkas kredensial seperti .env tidak bisa dibaca.',
  scope: 'vault:read',
  write: false,
  idempotent: true,
  input: z.object({
    version_id: f.id,
    path: z.string().min(1).max(1000).describe('Persis seperti di list_version_files'),
    offset: z.number().int().min(0).default(0),
  }),
  output: z.object({
    today: z.string(),
    path: z.string(),
    size_bytes: z.number(),
    language: z.string(),
    content: z.string(),
    next_offset: z.number().nullable(),
  }),
  async run(ctx, a) {
    const { found, read, files } = await openVersion(ctx, a.version_id);
    const file = files.find((x) => x.path === a.path);
    if (!file) {
      // Zip sering punya satu folder pembungkus, jadi path yang disebut pengguna kurang awalannya.
      const tail = `/${a.path.split('/').pop()!.toLowerCase()}`;
      const options = files
        .filter(
          (x) => `/${x.path.toLowerCase()}`.endsWith(tail) && generatedFolder(x.path) === null,
        )
        .slice(0, 10)
        .map((x) => x.path);
      throw new ToolError(
        'not_found',
        'Berkas itu tidak ada di zip ini. Lihat `options` atau list_version_files.',
        { options },
      );
    }
    if (isSecretPath(file.path))
      throw new ToolError(
        'invalid_input',
        'Berkas ini lazim memuat kredensial, jadi isinya tidak dikirim. Minta pengguna membukanya sendiri di Taskify.',
      );
    const part = slice(await readZipText(read, found.size_bytes, file), a.offset);
    return {
      data: {
        today: ctx.today,
        path: file.path,
        size_bytes: file.size,
        language: languageFromPath(file.path),
        content: part.text,
        next_offset: part.next_offset,
      },
    };
  },
});

export const vaultTools = [
  listSnippets,
  getSnippet,
  createSnippet,
  updateSnippet,
  listProjects,
  getProject,
  createProject,
  startVersionUpload,
  finishVersionUpload,
  getVersionDownload,
  listVersionFiles,
  readVersionFile,
];
