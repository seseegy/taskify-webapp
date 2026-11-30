// Tanpa impor apa pun (termasuk alias '@/'): diimpor juga oleh supabase/tests untuk memastikan
// angka & aturan ini SAMA dengan migrasi …_temp_files.sql dan supabase/functions/_shared/tempfiles.ts.

/** 1 GB untuk SEMUA berkas satu akun. */
export const TEMP_QUOTA_BYTES = 1024 ** 3;
/** Pesanan unggah (pending) ikut kuota selama ini; sama dengan temp_files_used_bytes(). */
export const PENDING_HOLD_MS = 2 * 3600_000;

export type ExpiryOption = '1h' | '1d' | '7d' | '30d' | 'never';

export const EXPIRY_CHOICES: { value: ExpiryOption; label: string }[] = [
  { value: '1h', label: '1 jam' },
  { value: '1d', label: '1 hari' },
  { value: '7d', label: '7 hari' },
  { value: '30d', label: '30 hari' },
  { value: 'never', label: 'Tanpa batas' },
];
export const DEFAULT_EXPIRY: ExpiryOption = '7d';

/** Token di path halaman publik `/unduh/<token>`; null bila bukan halaman unduh. */
export function shareTokenFromPath(pathname: string): string | null {
  const m = /^\/unduh\/([A-Za-z0-9_-]{43})\/?$/.exec(pathname);
  return m ? m[1]! : null;
}

/**
 * Nama custom (slug) tautan publik: /unduh/<slug> dan /snippet/<slug>. Sama persis dengan
 * supabase/functions/_shared/tempfiles.ts dan migrasi …_public_slugs.sql.
 */
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const isSlug = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 3 && v.length <= 60 && SLUG_RE.test(v);

export const RESERVED_SLUGS = new Set([
  'unduh',
  'snippet',
  'berkas',
  'bagikan',
  'vault',
  'masuk',
  'login',
  'admin',
  'api',
  'taskify',
  'tasklfy',
  'www',
  'baru',
  'edit',
  'hapus',
  'pengaturan',
  'sandi',
  'jurnal',
  'keuangan',
  'catatan',
  'tugas',
  'kalender',
  'sampah',
  'review',
  'musik',
  'tiktok',
]);

/** Alasan slug ditolak (pesan untuk pengguna), atau null bila formatnya sah. */
export function slugFormatError(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0) return 'Nama tautan wajib diisi';
  if (v.length < 3) return 'Nama tautan minimal 3 karakter';
  if (v.length > 60) return 'Nama tautan maksimal 60 karakter';
  if (!SLUG_RE.test(v))
    return 'Nama tautan hanya boleh huruf kecil, angka, dan tanda hubung di tengah';
  if (RESERVED_SLUGS.has(v)) return 'Nama tautan itu dicadangkan, pilih nama lain';
  return null;
}

/** Slug atau token di path halaman publik `/unduh/<slug|token>`; null bila tidak sah. */
export function shareKeyFromPath(pathname: string): string | null {
  const m = /^\/unduh\/([A-Za-z0-9_-]{1,60})\/?$/.exec(pathname);
  if (!m) return null;
  const v = m[1]!;
  return /^[A-Za-z0-9_-]{43}$/.test(v) || isSlug(v) ? v : null;
}

/** Kunci di path halaman publik snippet `/snippet/<slug|token rahasia>`; null bila tidak sah. */
export function snippetSlugFromPath(pathname: string): string | null {
  const m = /^\/snippet\/([A-Za-z0-9_-]{1,60})\/?$/.exec(pathname);
  if (!m) return null;
  const v = m[1]!;
  return /^[A-Za-z0-9_-]{43}$/.test(v) || isSlug(v) ? v : null;
}

/** Semua path di bawah `/snippet` adalah halaman publik, sama seperti `/unduh`. */
export const isPublicSnippetPath = (pathname: string) => /^\/snippet(\/|$)/.test(pathname);

/**
 * Semua path di bawah `/unduh` adalah halaman publik — termasuk tautan yang terpotong/rusak saat
 * disalin. Penerima tautan tidak boleh mendarat di layar login aplikasi pribadi; mereka cukup
 * melihat "Berkas tidak tersedia".
 */
export const isPublicDownloadPath = (pathname: string) => /^\/unduh(\/|$)/.test(pathname);
