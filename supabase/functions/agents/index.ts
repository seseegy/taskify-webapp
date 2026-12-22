// =============================================================================
// Edge Function: agents — kelola token agen dari webapp & APK
// =============================================================================
// Pemilik (Authorization: Bearer <JWT Supabase aal2>), POST JSON { action, … }:
//   list | create {name, scopes, expiresInDays} | update {id, name, scopes} | extend {id, expiresInDays}
//   rotate {id} | revoke {id} | activity {id?, before?, all?} | undo {callId}
//
// aal2 WAJIB tanpa pengecualian: token agen bekerja sebagai sesi aal2, jadi tidak boleh bisa dibuat dari
// sesi yang lebih lemah. Token agen (tsk_…) tidak diterima di sini.
// Token asli hanya dikembalikan sekali, oleh `create` dan `rotate`.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { manage, ManageError } from '../_shared/agent/manage.ts';
import { connect } from '../_shared/agent/postgres.ts';
import { tokenAal } from '../_shared/mfa.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const db = connect(env('SUPABASE_DB_URL'));

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Unauthorized' }, 401);
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return json({ error: 'Unauthorized' }, 401);
    if (tokenAal(token) !== 'aal2')
      return json({ error: 'Verifikasi dua langkah diperlukan', code: 'mfa_required' }, 403);
    const body = await req.json().catch(() => ({}));
    return json(await manage(db, data.user.id, body ?? {}));
  } catch (e) {
    if (e instanceof ManageError) return json({ error: e.message, code: e.code }, e.status);
    console.error('[agents]', e);
    return json({ error: 'Terjadi kesalahan di server.' }, 500);
  }
});
