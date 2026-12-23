// Potongan skema & pembantu yang dipakai beberapa alat.
import { z } from 'zod';
import { deterministicUuid } from '../ids.ts';
import { isLocalDate } from '../local-date.ts';
import { ToolError } from './tool.ts';

/** Kira-kira 10 ribu token: muat di batas hasil alat semua klien yang diperiksa. */
export const MAX_TEXT = 40_000;
const MAX_LIST = 50;

const date = z
  .string()
  .refine(isLocalDate, 'Tanggal harus YYYY-MM-DD dan benar-benar ada, mis. 2026-12-24.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Jam harus HH:MM 24 jam, mis. 09:00.');

export const f = {
  id: z.uuid().describe('Id dari hasil alat lain'),
  date,
  time,
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIST)
    .default(25)
    .describe(`Jumlah maksimal (bawaan 25, maks ${MAX_LIST})`),
  cursor: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional()
    .describe('Isi dengan next_cursor dari hasil sebelumnya'),
  updatedAt: z
    .string()
    .min(10)
    .max(40)
    .refine((v) => !Number.isNaN(Date.parse(v)), 'updated_at tidak valid.')
    .describe(
      'updated_at persis seperti yang terakhir dibaca; mencegah menimpa perubahan orang lain',
    ),
  requestId: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Kunci bebas agar percobaan ulang tidak membuat item dobel'),
};

/** Halaman hasil: kueri mengambil satu baris lebih untuk tahu masih ada lanjutannya. */
export function page<T>(rows: T[], limit: number, cursor: string | undefined) {
  const offset = Number(cursor ?? 0);
  return {
    items: rows.slice(0, limit),
    next_cursor: rows.length > limit ? String(offset + limit) : null,
  };
}

/** Potongan teks menurut KARAKTER, supaya emoji tidak terbelah. */
export function slice(text: string, offset = 0) {
  const chars = Array.from(text);
  const end = offset + MAX_TEXT;
  return {
    text: chars.slice(offset, end).join(''),
    total: chars.length,
    next_offset: end < chars.length ? end : null,
  };
}

/** Pola ILIKE: karakter khusus dari pengguna dianggap teks biasa. */
export const likePattern = (query: string) => `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`;

/** Id baru; dengan request_id selalu sama untuk token & jenis yang sama. */
export const newId = (tokenId: string, kind: string, requestId?: string) =>
  requestId
    ? deterministicUuid(`taskify:agent:${tokenId}:${kind}:${requestId}`)
    : Promise.resolve(crypto.randomUUID() as string);

export const notFound = (what: string) =>
  new ToolError('not_found', `${what} tidak ditemukan, sudah dihapus, atau terkunci.`);

export const conflict = (current: unknown) =>
  new ToolError(
    'conflict',
    'Item ini sudah berubah sejak kamu membacanya. Periksa isi terbaru di `current`, lalu ulangi dengan updated_at yang baru.',
    { current },
  );

/**
 * Siap ditempel agen yang punya terminal. `curl -T` mengirim ukuran berkas. Ukuran dan If-None-Match ikut
 * ditandatangani di URL: perintah yang sama tidak bisa menimpa berkas yang sudah sampai.
 */
export const uploadCommand = (url: string) =>
  `curl -fsS -H "If-None-Match: *" -T "<path berkas>" "${url}"`;
export const UPLOAD_URL_HINT =
  'PUT dengan header If-None-Match: * dan ukuran yang sama persis; hanya bisa sekali';
