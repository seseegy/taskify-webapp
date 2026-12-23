// Alat Berkas sementara. Yang diunggah agen selalu privat; membagikan butuh izin files:share.
import { z } from 'zod';
import {
  DOWNLOAD_TTL_SECONDS,
  EXPIRY_OPTIONS,
  expiresAtFor,
  newShareToken,
  sanitizeFileName,
  sanitizeMime,
  TEMP_QUOTA_BYTES,
  uploadTtlFor,
} from '../../tempfiles.ts';
import type { Tx } from '../database.ts';
import { f, notFound, page, UPLOAD_URL_HINT, uploadCommand } from '../fields.ts';
import { defineTool, ToolError } from '../tool.ts';

const file = z.object({
  id: z.string(),
  name: z.string(),
  mime_type: z.string(),
  size_bytes: z.number(),
  ready: z.boolean().describe('false = unggahannya belum selesai'),
  is_public: z.boolean(),
  public_url: z.string().nullable(),
  expires_at: z.string().nullable(),
  download_count: z.number(),
  created_at: z.string(),
});
type FileJson = z.infer<typeof file>;

const ALIVE = `f.deleted_at is null and (f.expires_at is null or f.expires_at > now())`;
const jsonFile = `jsonb_build_object('id', f.id, 'name', f.file_name, 'mime_type', f.mime_type, 'size_bytes', f.size_bytes,
  'ready', f.status = 'ready', 'is_public', f.is_public, 'expires_at', f.expires_at, 'download_count', f.download_count,
  'created_at', f.created_at,
  'public_url', case when f.is_public and f.status = 'ready' then $1::text || '/unduh/' || coalesce(f.slug, f.share_token) end)`;

interface Raw extends FileJson {
  storage_key: string;
  etag: string | null;
}
const readFile = async (tx: Tx, origin: string, id: string) =>
  (
    await tx.json<Raw>(
      `select ${jsonFile} || jsonb_build_object('storage_key', f.storage_key, 'etag', f.etag) as r
         from public.temp_files f where f.id = $2::text::uuid and ${ALIVE}`,
      [origin, id],
    )
  )[0];
/** Tanpa kunci penyimpanan & etag. */
const publicFile = ({ storage_key: _key, etag: _etag, ...rest }: Raw): FileJson => rest;

const shareToken = () => newShareToken((n) => crypto.getRandomValues(new Uint8Array(n)));
const expiry = z.enum(EXPIRY_OPTIONS).describe('Masa berlaku dihitung dari sekarang');

const listFiles = defineTool({
  name: 'list_files',
  title: 'Daftar berkas',
  description: 'Berkas sementara yang masih berlaku, terbaru dulu, beserta sisa kuota.',
  scope: 'files:read',
  write: false,
  idempotent: true,
  input: z.object({ limit: f.limit, cursor: f.cursor }),
  output: z.object({
    today: z.string(),
    files: z.array(file),
    used_bytes: z.number(),
    quota_bytes: z.number(),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today, appOrigin }, a) {
    const rows = await tx.json<FileJson>(
      `select ${jsonFile} as r from public.temp_files f where ${ALIVE}
        order by f.created_at desc, f.id limit $2::int offset $3::int`,
      [appOrigin, a.limit + 1, Number(a.cursor ?? 0)],
    );
    // Sama dengan temp_files_used_bytes: pesanan yang ditinggalkan berhenti dihitung setelah 2 jam.
    const [used] = await tx.json<number>(
      `select to_jsonb(coalesce(sum(f.size_bytes), 0)::bigint) as r from public.temp_files f
        where ${ALIVE} and (f.status = 'ready' or f.created_at > now() - interval '2 hours')`,
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return {
      data: {
        today,
        files: items,
        used_bytes: used ?? 0,
        quota_bytes: TEMP_QUOTA_BYTES,
        next_cursor,
      },
    };
  },
});

const startFileUpload = defineTool({
  name: 'start_file_upload',
  title: 'Mulai unggah berkas',
  description:
    'Langkah 1 dari 3 untuk mengunggah berkas sementara. Kirim berkasnya dengan `upload_command`, lalu panggil finish_file_upload. Berkasnya privat: hanya pengguna yang bisa membukanya.',
  scope: 'files:write',
  write: true,
  bucket: 'upload',
  idempotent: false,
  entity: 'file',
  input: z.object({
    name: z.string().trim().min(1).max(255),
    size_bytes: z
      .number()
      .int()
      .min(1)
      .max(TEMP_QUOTA_BYTES)
      .describe('Ukuran persis dalam byte; maksimal 1 GB'),
    mime_type: z.string().max(200).optional(),
    expires: expiry.default('1d'),
  }),
  output: z.object({
    today: z.string(),
    file_id: z.string(),
    upload_url: z.string().describe(UPLOAD_URL_HINT),
    upload_command: z.string(),
    expires_in_seconds: z.number(),
  }),
  async run({ tx, storage, today, now }, a) {
    const id = crypto.randomUUID() as string;
    await tx.json(
      `select to_jsonb(true) as r from agent_private.file_reserve($1::text::uuid, $2::text, $3::text, $4::text::bigint,
         $5::text::timestamptz, $6::text)`,
      [
        id,
        sanitizeFileName(a.name),
        sanitizeMime(a.mime_type),
        String(a.size_bytes),
        expiresAtFor(a.expires, now.getTime()),
        shareToken(),
      ],
    );
    const ttl = uploadTtlFor(a.size_bytes);
    const url = await storage.signPut(`temp/${id}`, a.size_bytes, ttl);
    return {
      data: {
        today,
        file_id: id,
        upload_url: url,
        upload_command: uploadCommand(url),
        expires_in_seconds: ttl,
      },
      entityId: id,
    };
  },
});

const finishFileUpload = defineTool({
  name: 'finish_file_upload',
  title: 'Selesaikan unggah berkas',
  description: 'Langkah terakhir: periksa berkas yang sudah dikirim dan tandai siap diunduh.',
  scope: 'files:write',
  write: true,
  idempotent: true,
  entity: 'file',
  input: z.object({ file_id: f.id }),
  output: z.object({ today: z.string(), file }),
  async run({ tx, storage, today, appOrigin }, { file_id }) {
    const row = await readFile(tx, appOrigin, file_id);
    if (!row) throw notFound('Berkas');
    if (!row.ready) {
      const object = await storage.head(row.storage_key);
      if (!object)
        throw new ToolError(
          'not_uploaded',
          'Berkasnya belum sampai. Jalankan upload_command dulu.',
        );
      if (object.size !== row.size_bytes)
        throw new ToolError(
          'invalid_input',
          'Ukuran berkas yang sampai tidak sesuai. Mulai unggahan baru.',
        );
      await tx.json(
        `select to_jsonb(true) as r from agent_private.file_complete($1::text::uuid, $2::text)`,
        [file_id, object.etag],
      );
    }
    const saved = await readFile(tx, appOrigin, file_id);
    if (!saved) throw notFound('Berkas');
    return { data: { today, file: publicFile(saved) }, entityId: file_id };
  },
});

const getFileLink = defineTool({
  name: 'get_file_link',
  title: 'Tautan unduh berkas',
  description:
    'Tautan unduh berkas, berlaku 5 menit. Ini bukan tautan untuk dibagikan; untuk itu pakai share_file.',
  scope: 'files:read',
  write: false,
  idempotent: true,
  input: z.object({ file_id: f.id }),
  output: z.object({
    today: z.string(),
    file,
    download_url: z.string(),
    expires_in_seconds: z.number(),
  }),
  async run({ tx, storage, today, appOrigin }, { file_id }) {
    const row = await readFile(tx, appOrigin, file_id);
    if (!row) throw notFound('Berkas');
    if (!row.ready) throw new ToolError('not_uploaded', 'Unggahan berkas ini belum selesai.');
    // Seperti unduhan di webapp: isi yang berubah setelah diunggah tidak diberikan.
    const object = await storage.head(row.storage_key);
    if (!object || (row.etag && object.etag !== row.etag))
      throw new ToolError(
        'not_found',
        'Isi berkas ini hilang atau berubah setelah diunggah. Minta pengguna mengunggah ulang.',
      );
    const url = await storage.signGet(row.storage_key, row.name, DOWNLOAD_TTL_SECONDS);
    return {
      data: {
        today,
        file: publicFile(row),
        download_url: url,
        expires_in_seconds: DOWNLOAD_TTL_SECONDS,
      },
    };
  },
});

const updateFile = defineTool({
  name: 'update_file',
  title: 'Ubah berkas',
  description:
    'Ganti nama, perpanjang masa berlaku (tidak bisa diperpendek), atau jadikan privat (tautan publiknya langsung mati). Masa berlaku berkas publik hanya bisa diubah dengan izin membagikan.',
  scope: 'files:write',
  write: true,
  idempotent: true,
  entity: 'file',
  input: z.object({
    file_id: f.id,
    name: z.string().trim().min(1).max(255).optional(),
    expires: expiry.optional(),
    make_private: z.literal(true).optional(),
  }),
  output: z.object({ today: z.string(), file }),
  async run({ tx, today, now, appOrigin, scopes }, a) {
    const row = await readFile(tx, appOrigin, a.file_id);
    if (!row) throw notFound('Berkas');
    if (row.is_public && a.expires && !a.make_private && !scopes.includes('files:share'))
      throw new ToolError(
        'invalid_input',
        'Berkas ini publik, jadi masa berlakunya hanya bisa diubah dengan izin membagikan berkas.',
      );
    const expiresAt = a.expires ? expiresAtFor(a.expires, now.getTime()) : null;
    if (
      expiresAt &&
      (row.expires_at === null || Date.parse(expiresAt) < Date.parse(row.expires_at))
    )
      throw new ToolError(
        'invalid_input',
        'Masa berlaku hanya bisa diperpanjang, karena berkas yang kedaluwarsa terhapus permanen. Untuk memperpendek, minta pengguna mengubahnya di Taskify.',
        { expires_at: row.expires_at },
      );
    await tx.json(
      `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, $2::text, $3::text::boolean,
         $4::text::boolean, $5::text::timestamptz, null)`,
      [
        a.file_id,
        a.name === undefined ? null : sanitizeFileName(a.name),
        a.make_private ? 'false' : null,
        String(a.expires !== undefined),
        expiresAt,
      ],
    );
    return {
      data: { today, file: publicFile((await readFile(tx, appOrigin, a.file_id))!) },
      entityId: a.file_id,
    };
  },
});

const shareFile = defineTool({
  name: 'share_file',
  title: 'Bagikan berkas ke publik',
  description:
    'Buka berkas untuk SIAPA PUN yang punya tautannya, tanpa login. Hanya bila pengguna memintanya dengan jelas untuk berkas ini.',
  scope: 'files:share',
  write: true,
  idempotent: true,
  entity: 'file',
  input: z.object({ file_id: f.id }),
  output: z.object({ today: z.string(), file }),
  async run({ tx, today, appOrigin }, { file_id }) {
    const row = await readFile(tx, appOrigin, file_id);
    if (!row) throw notFound('Berkas');
    if (!row.ready) throw new ToolError('not_uploaded', 'Unggahan berkas ini belum selesai.');
    if (!row.is_public)
      await tx.json(
        `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, null, true, false, null, $2::text)`,
        [file_id, shareToken()],
      );
    return {
      data: { today, file: publicFile((await readFile(tx, appOrigin, file_id))!) },
      entityId: file_id,
    };
  },
});

export const fileTools = [
  listFiles,
  startFileUpload,
  finishFileUpload,
  getFileLink,
  updateFile,
  shareFile,
];
