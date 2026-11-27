// =============================================================================
// Edge Function: snippets — tautan publik snippet Vault (/snippet/<slug>)
// =============================================================================
// Pemilik (Authorization: Bearer <JWT Supabase aal2>), POST JSON:
//   { action: 'checkSlug', slug }              → { available, suggestion?, error? }
//   { action: 'setPublic', snippetId, slug }   → { slug }  (pasang/ganti tautan publik)
//   { action: 'revokePublic', snippetId }      → { ok }    (tautan mati seketika)
//   { action: 'getPublic', snippetId }         → { slug: string | null }
//
// Publik (tanpa login):
//   POST { action: 'info', slug }              → { title, language, code, description, updated_at }
//
// Semua tulisan memakai fungsi SQL service_role (lihat migrasi …_public_slugs.sql); user_id
// diambil dari JWT yang sudah divalidasi, BUKAN dari body. Akun ber-MFA wajib token aal2.
// Isi dibaca dari tabel snippets saat tautan dibuka: perubahan kode langsung terlihat,
// snippet yang dihapus langsung membuat tautan mati.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { mfaRequirementMet } from '../_shared/mfa.ts';
import {
  isSlug,
  isUuid,
  slugFormatError,
  suggestSlug,
  TEMPFILE_ERROR,
  TEMPFILE_ERROR_STATUS,
} from '../_shared/tempfiles.ts';

const env = (k: string) => Deno.env.get(k) ?? '';

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const PRIVATE = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
const invalid = (msg: string) => new HttpError(400, msg, TEMPFILE_ERROR.invalid);

function fromDb(error: { code?: string; message?: string } | null): never | void {
  if (!error) return;
  const status = error.code ? TEMPFILE_ERROR_STATUS[error.code] : undefined;
  if (status) throw new HttpError(status, error.message ?? 'Ditolak', error.code);
  throw error;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.action === 'info') return json(await publicInfo(body.slug));

    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Unauthorized' }, 401);
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return json({ error: 'Unauthorized' }, 401);
    if (!mfaRequirementMet(data.user, token))
      return json({ error: 'Verifikasi dua langkah diperlukan' }, 403);
    const userId = data.user.id;

    switch (body.action) {
      case 'checkSlug':
        return json(await checkSlug(body.slug));
      case 'setPublic':
        return json(await setPublic(userId, body));
      case 'revokePublic':
        return json(await revokePublic(userId, body.snippetId));
      case 'getPublic':
        return json(await getPublic(userId, body.snippetId));
      default:
        throw invalid('Aksi tidak dikenal');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error('[snippets]', e);
    return json({ error: 'Terjadi kesalahan di server. Coba lagi.' }, 500);
  }
});

async function checkSlug(slug: unknown) {
  const formatError = slugFormatError(slug);
  if (formatError) return { available: false, error: formatError };
  const { data, error } = await admin.rpc('public_slug_available', {
    p_kind: 'snippet',
    p_slug: slug,
  });
  if (error) throw error;
  if (data === true) return { available: true };
  const { data: rows, error: e2 } = await admin.from('public_snippets').select('slug');
  if (e2) throw e2;
  const taken = new Set(((rows ?? []) as { slug: string }[]).map((r) => r.slug));
  return { available: false, suggestion: suggestSlug(slug as string, (c) => taken.has(c)) };
}

async function setPublic(userId: string, body: Record<string, unknown>) {
  if (!isUuid(body.snippetId)) throw invalid('snippetId tidak valid');
  const formatError = slugFormatError(body.slug);
  if (formatError) throw new HttpError(400, formatError, TEMPFILE_ERROR.slugInvalid);
  const { data, error } = await admin.rpc('snippet_public_set', {
    p_user: userId,
    p_snippet: body.snippetId,
    p_slug: body.slug,
  });
  fromDb(error);
  return { slug: (data as { slug: string }).slug };
}

async function revokePublic(userId: string, snippetId: unknown) {
  if (!isUuid(snippetId)) throw invalid('snippetId tidak valid');
  const { error } = await admin.rpc('snippet_public_revoke', {
    p_user: userId,
    p_snippet: snippetId,
  });
  if (error) throw error;
  return { ok: true };
}

async function getPublic(userId: string, snippetId: unknown) {
  if (!isUuid(snippetId)) throw invalid('snippetId tidak valid');
  const { data, error } = await admin
    .from('public_snippets')
    .select('slug')
    .eq('user_id', userId)
    .eq('snippet_id', snippetId)
    .maybeSingle();
  if (error) throw error;
  return { slug: (data as { slug: string } | null)?.slug ?? null };
}

async function publicInfo(slug: unknown) {
  if (!isSlug(slug))
    throw new HttpError(404, 'Snippet tidak ditemukan', TEMPFILE_ERROR.notFound);
  const { data, error } = await admin.rpc('snippet_public_resolve', { p_slug: slug });
  if (error) throw error;
  const row = ((data ?? []) as Record<string, unknown>[])[0];
  if (!row) throw new HttpError(404, 'Snippet tidak ditemukan', TEMPFILE_ERROR.notFound);
  // Hanya isi snippet: tanpa id, pemilik, atau data Vault lain
  return {
    title: row.title,
    language: row.language,
    code: row.code,
    description: row.description,
    updated_at: row.updated_at,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, ...PRIVATE, 'Content-Type': 'application/json' },
  });
}
