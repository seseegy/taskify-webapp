// =============================================================================
// Edge Function: snippets — tautan snippet Vault ala Gist (/snippet/<kunci>)
// =============================================================================
// Pemilik (Authorization: Bearer <JWT Supabase aal2>), POST JSON:
//   { action: 'getLink', snippetId }                       → { visibility, slug, token }
//   { action: 'setLink', snippetId, visibility, slug? }    → { visibility, slug, token }
//        visibility: 'private' (tautan mati) | 'secret' (token acak) | 'public' (slug)
//   { action: 'checkSlug', slug }                          → { available, suggestion?, error? }
//   { action: 'listRevisions', snippetId }                 → { revisions: [{id, created_at, title, file_count}] }
//   { action: 'restoreRevision', snippetId, revisionId }   → { ok }
//   Aksi lama (klien sebelum gist): setPublic / revokePublic / getPublic tetap dilayani.
//
// Publik (tanpa login):
//   POST { action: 'info', slug }  (atau { key }) → { title, description, created_at,
//        updated_at, visibility, files: [{name, language, code}],
//        revisions: [{created_at, file_count}], revision_count }
//
// Semua tulisan memakai fungsi SQL service_role (migrasi …_snippet_gist.sql); user_id
// diambil dari JWT yang sudah divalidasi, BUKAN dari body. Akun ber-MFA wajib token aal2.
// Isi dibaca dari tabel snippets+snippet_files saat tautan dibuka: perubahan langsung
// terlihat, snippet yang dihapus langsung membuat tautan mati.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { mfaRequirementMet } from '../_shared/mfa.ts';
import {
  isShareToken,
  isSlug,
  isUuid,
  newShareToken,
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

type Visibility = 'private' | 'secret' | 'public';

interface LinkRow {
  visibility: 'secret' | 'public';
  slug: string | null;
  secret_token: string | null;
}

const linkOut = (row: LinkRow | null) => ({
  visibility: (row?.visibility ?? 'private') as Visibility,
  slug: row?.slug ?? null,
  token: row?.secret_token ?? null,
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.action === 'info') return json(await publicInfo(body.key ?? body.slug));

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
      case 'getLink':
        return json(linkOut(await getLinkRow(userId, body.snippetId)));
      case 'setLink':
        return json(await setLink(userId, body));
      case 'listRevisions':
        return json(await listRevisions(userId, body.snippetId));
      case 'restoreRevision':
        return json(await restoreRevision(userId, body));
      // Aksi lama (APK/web sebelum gist) — dipetakan ke visibilitas baru.
      case 'setPublic': {
        const link = await setLink(userId, { ...body, visibility: 'public' });
        return json({ slug: link.slug });
      }
      case 'revokePublic':
        await setLink(userId, { snippetId: body.snippetId, visibility: 'private' });
        return json({ ok: true });
      case 'getPublic': {
        const row = await getLinkRow(userId, body.snippetId);
        return json({ slug: row?.visibility === 'public' ? row.slug : null });
      }
      default:
        throw invalid('Aksi tidak dikenal');
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error('[snippets]', e);
    return json({ error: 'Terjadi kesalahan di server. Coba lagi.' }, 500);
  }
});

async function getLinkRow(userId: string, snippetId: unknown): Promise<LinkRow | null> {
  if (!isUuid(snippetId)) throw invalid('snippetId tidak valid');
  const { data, error } = await admin
    .from('public_snippets')
    .select('visibility, slug, secret_token')
    .eq('user_id', userId)
    .eq('snippet_id', snippetId)
    .maybeSingle();
  if (error) throw error;
  return (data as LinkRow | null) ?? null;
}

async function setLink(userId: string, body: Record<string, unknown>) {
  if (!isUuid(body.snippetId)) throw invalid('snippetId tidak valid');
  const visibility = body.visibility;
  if (visibility !== 'private' && visibility !== 'secret' && visibility !== 'public')
    throw invalid('Visibilitas tidak dikenal');

  let slug: string | null = null;
  let secretToken: string | null = null;
  if (visibility === 'public') {
    const formatError = slugFormatError(body.slug);
    if (formatError) throw new HttpError(400, formatError, TEMPFILE_ERROR.slugInvalid);
    slug = body.slug as string;
  } else if (visibility === 'secret') {
    // Token lama dipertahankan kecuali pemilik meminta buat ulang — tautan yang sudah
    // dibagikan tidak mati hanya karena visibilitas disimpan ulang.
    const current = await getLinkRow(userId, body.snippetId);
    secretToken =
      current?.visibility === 'secret' && current.secret_token && body.regenerate !== true
        ? current.secret_token
        : newShareToken((n) => crypto.getRandomValues(new Uint8Array(n)));
  }

  const { data, error } = await admin.rpc('snippet_link_set', {
    p_user: userId,
    p_snippet: body.snippetId,
    p_visibility: visibility,
    p_slug: slug,
    p_token: secretToken,
  });
  fromDb(error);
  return linkOut((data as LinkRow | null) ?? null);
}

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
  const taken = new Set(
    ((rows ?? []) as { slug: string | null }[]).map((r) => r.slug).filter(Boolean),
  );
  return { available: false, suggestion: suggestSlug(slug as string, (c) => taken.has(c)) };
}

async function listRevisions(userId: string, snippetId: unknown) {
  if (!isUuid(snippetId)) throw invalid('snippetId tidak valid');
  const { data, error } = await admin.rpc('snippet_revisions_list', {
    p_user: userId,
    p_snippet: snippetId,
  });
  if (error) throw error;
  return { revisions: data ?? [] };
}

async function restoreRevision(userId: string, body: Record<string, unknown>) {
  if (!isUuid(body.snippetId)) throw invalid('snippetId tidak valid');
  if (!isUuid(body.revisionId)) throw invalid('revisionId tidak valid');
  const { error } = await admin.rpc('snippet_revision_restore', {
    p_user: userId,
    p_snippet: body.snippetId,
    p_revision: body.revisionId,
  });
  fromDb(error);
  return { ok: true };
}

async function publicInfo(key: unknown) {
  if (!isSlug(key) && !isShareToken(key))
    throw new HttpError(404, 'Snippet tidak ditemukan', TEMPFILE_ERROR.notFound);
  const { data, error } = await admin.rpc('snippet_public_resolve', { p_key: key });
  if (error) throw error;
  const row = ((data ?? []) as Record<string, unknown>[])[0];
  if (!row) throw new HttpError(404, 'Snippet tidak ditemukan', TEMPFILE_ERROR.notFound);
  // Hanya isi snippet: tanpa id, pemilik, atau data Vault lain
  return {
    title: row.title,
    description: row.description,
    created_at: row.created_at,
    updated_at: row.updated_at,
    visibility: row.visibility,
    files: row.files,
    revisions: row.revisions,
    revision_count: Number(row.revision_count ?? 0),
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, ...PRIVATE, 'Content-Type': 'application/json' },
  });
}
