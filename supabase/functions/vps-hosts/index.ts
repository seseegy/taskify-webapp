// =============================================================================
// Edge Function: vps-hosts — kelola host VPS (bukan metrik)
// =============================================================================
// Pemilik (Authorization: Bearer <JWT Supabase aal2>), POST JSON { action, ... }:
//
//   create       { name, intervalS?, alerts?, ssh?, pubkey?, deviceId? }
//                → { host, token, installCommand }   ← token hanya muncul di sini
//   rotate       { hostId }                        → { token, installCommand }
//   update       { hostId, name?, intervalS?, alerts?, ssh? }  → { host }
//   delete       { hostId }                        → { ok: true }   (soft delete)
//   register-key { hostId, deviceId, pubkey }      → { ok: true }
//
// Yang TIDAK bisa dilakukan dari sini: membaca deret waktu. Klien membaca
// `vps_hosts` lewat Postgrest (RLS select-only) dan `vps_series` untuk grafik.
// Endpoint ini hanya jalur tulis, karena token ingest harus dibuat dan di-hash
// di server — plaintext-nya tidak boleh pernah tersimpan.
//
// Semua query menyaring `user_id` dari JWT, bukan dari body. Akun ber-MFA wajib
// token aal2, sama seperti fungsi lain (aturan RLS tidak berlaku untuk
// service_role, jadi harus diperiksa di sini).
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';
import { mfaRequirementMet } from '../_shared/mfa.ts';
import {
  MAX_HOSTS,
  MAX_KEYS_PER_HOST,
  ValidationError,
  buildInstallCommand,
  isPubkey,
  isUuid,
  parseHostInput,
  randomToken,
  sha256Hex,
} from '../_shared/vps.ts';

const env = (k: string) => Deno.env.get(k) ?? '';

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'content-type': 'application/json', 'Cache-Control': 'no-store' },
  });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const INGEST_URL = `${env('SUPABASE_URL').replace(/\/+$/, '')}/functions/v1/vps-ingest`;

const COLUMNS =
  'id,name,interval_s,alert_cpu_pct,alert_mem_pct,alert_disk_pct,alert_offline_s,' +
  'last_seen_at,ssh_host,ssh_port,ssh_user,ssh_host_key,created_at,deleted_at';

interface HostRow {
  id: string;
  name: string;
  interval_s: number;
  alert_cpu_pct: number;
  alert_mem_pct: number;
  alert_disk_pct: number;
  alert_offline_s: number;
  last_seen_at: string | null;
  ssh_host: string | null;
  ssh_port: number | null;
  ssh_user: string | null;
  ssh_host_key: string | null;
  created_at: string;
  deleted_at: string | null;
}

/** Baris DB → bentuk yang dipakai aplikasi (camelCase, tanpa kolom internal). */
const toHost = (row: HostRow) => ({
  id: row.id,
  name: row.name,
  intervalS: row.interval_s,
  alerts: {
    cpuPct: row.alert_cpu_pct,
    memPct: row.alert_mem_pct,
    diskPct: row.alert_disk_pct,
    offlineS: row.alert_offline_s,
  },
  ssh: row.ssh_host
    ? {
        host: row.ssh_host,
        port: row.ssh_port ?? 22,
        user: row.ssh_user ?? '',
        hostKey: row.ssh_host_key,
      }
    : null,
  lastSeenAt: row.last_seen_at,
  createdAt: row.created_at,
  deletedAt: row.deleted_at,
});

async function hostById(userId: string, hostId: unknown): Promise<HostRow> {
  if (!isUuid(hostId)) throw new HttpError(400, 'hostId tidak sah.', 'invalid_host');
  const { data, error } = await admin
    .from('vps_hosts')
    .select(COLUMNS)
    .eq('id', hostId)
    .eq('user_id', userId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new HttpError(500, 'Gagal membaca server.');
  if (!data) throw new HttpError(404, 'Server tidak ditemukan.');
  return data as HostRow;
}

async function create(userId: string, body: Record<string, unknown>) {
  const patch = parseHostInput(body, false);

  const { count, error: countError } = await admin
    .from('vps_hosts')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('deleted_at', null);
  if (countError) throw new HttpError(500, 'Gagal menghitung server.');
  if ((count ?? 0) >= MAX_HOSTS) {
    throw new HttpError(409, `Maksimal ${MAX_HOSTS} server per akun.`, 'host_limit');
  }

  // Kunci publik opsional: kalau ada, langsung didaftarkan supaya perintahnya
  // sekali tempel. Perangkat yang dibuat belakangan memakai `register-key`.
  const pubkey = isPubkey(body.pubkey) ? body.pubkey : null;
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.slice(0, 64) : null;
  if (body.pubkey !== undefined && !pubkey) {
    throw new HttpError(400, 'Kunci publik tidak sah.', 'invalid_pubkey');
  }
  if (pubkey && !deviceId) {
    throw new HttpError(400, 'deviceId wajib saat mendaftarkan kunci.', 'invalid_device');
  }

  const token = randomToken();
  const { data, error } = await admin
    .from('vps_hosts')
    .insert({
      user_id: userId,
      name: patch.name,
      interval_s: patch.intervalS,
      alert_cpu_pct: patch.alerts!.cpuPct,
      alert_mem_pct: patch.alerts!.memPct,
      alert_disk_pct: patch.alerts!.diskPct,
      alert_offline_s: patch.alerts!.offlineS,
      ssh_host: patch.ssh?.host ?? null,
      ssh_port: patch.ssh?.port ?? null,
      ssh_user: patch.ssh?.user ?? null,
      token_hash: await sha256Hex(token),
    })
    .select(COLUMNS)
    .single();
  if (error) throw new HttpError(500, 'Gagal menyimpan server.');

  if (pubkey && deviceId) {
    const { error: keyError } = await admin
      .from('vps_ssh_keys')
      .insert({ host_id: data.id, device_id: deviceId, pubkey });
    // Host sudah jadi; kunci gagal terdaftar tidak boleh membatalkan pembuatan —
    // perangkat bisa memanggil register-key lagi.
    if (keyError) console.error('vps-hosts: insert key failed', keyError.message);
  }

  return {
    host: toHost(data as HostRow),
    token,
    installCommand: buildInstallCommand(env('PUBLIC_AGENT_BASE_URL') || null, INGEST_URL, pubkey),
  };
}

async function rotate(userId: string, body: Record<string, unknown>) {
  const host = await hostById(userId, body.hostId);
  const token = randomToken();
  const { error } = await admin
    .from('vps_hosts')
    .update({ token_hash: await sha256Hex(token) })
    .eq('id', host.id)
    .eq('user_id', userId);
  if (error) throw new HttpError(500, 'Gagal merotasi token.');
  return {
    token,
    installCommand: buildInstallCommand(env('PUBLIC_AGENT_BASE_URL') || null, INGEST_URL),
  };
}

async function update(userId: string, body: Record<string, unknown>) {
  const host = await hostById(userId, body.hostId);
  const patch = parseHostInput(body, true);

  const db: Record<string, unknown> = {};
  if (patch.name !== undefined) db.name = patch.name;
  if (patch.intervalS !== undefined) db.interval_s = patch.intervalS;
  if (patch.alerts) {
    db.alert_cpu_pct = patch.alerts.cpuPct;
    db.alert_mem_pct = patch.alerts.memPct;
    db.alert_disk_pct = patch.alerts.diskPct;
    db.alert_offline_s = patch.alerts.offlineS;
  }
  // `ssh: null` menghapus detail koneksi; `undefined` membiarkannya. `ssh.hostKey`
  // adalah fingerprint TOFU: klien mengirimnya sekali setelah koneksi pertama berhasil.
  if (patch.ssh !== undefined) {
    db.ssh_host = patch.ssh?.host ?? null;
    db.ssh_port = patch.ssh?.port ?? null;
    db.ssh_user = patch.ssh?.user ?? null;
    db.ssh_host_key = patch.ssh?.hostKey ?? null;
  }
  if (Object.keys(db).length === 0) return { host: toHost(host) };

  const { data, error } = await admin
    .from('vps_hosts')
    .update(db)
    .eq('id', host.id)
    .eq('user_id', userId)
    .select(COLUMNS)
    .single();
  if (error) throw new HttpError(500, 'Gagal memperbarui server.');
  return { host: toHost(data as HostRow) };
}

async function remove(userId: string, body: Record<string, unknown>) {
  const host = await hostById(userId, body.hostId);
  // Soft delete + token_hash diganti nilai acak: token lama mati seketika walau
  // barisnya masih ada (agent yang belum tahu akan menerima 401, bukan menulis).
  const { error } = await admin
    .from('vps_hosts')
    .update({ deleted_at: new Date().toISOString(), token_hash: await sha256Hex(randomToken()) })
    .eq('id', host.id)
    .eq('user_id', userId);
  if (error) throw new HttpError(500, 'Gagal menghapus server.');
  // Kunci publik tidak berguna lagi setelah host dihapus; jangan biarkan menumpuk.
  await admin.from('vps_ssh_keys').delete().eq('host_id', host.id);
  return { ok: true };
}

async function registerKey(userId: string, body: Record<string, unknown>) {
  const host = await hostById(userId, body.hostId);
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (deviceId.length < 1 || deviceId.length > 64) {
    throw new HttpError(400, 'deviceId harus 1–64 karakter.', 'invalid_device');
  }
  if (!isPubkey(body.pubkey)) throw new HttpError(400, 'Kunci publik tidak sah.', 'invalid_pubkey');

  const { count, error: countError } = await admin
    .from('vps_ssh_keys')
    .select('device_id', { count: 'exact', head: true })
    .eq('host_id', host.id);
  if (countError) throw new HttpError(500, 'Gagal membaca kunci.');

  const { data: existing } = await admin
    .from('vps_ssh_keys')
    .select('device_id')
    .eq('host_id', host.id)
    .eq('device_id', deviceId)
    .maybeSingle();
  // Mendaftar ulang perangkat yang sama (kunci dibuat ulang) tidak dihitung sebagai kunci baru.
  if (!existing && (count ?? 0) >= MAX_KEYS_PER_HOST) {
    throw new HttpError(409, `Maksimal ${MAX_KEYS_PER_HOST} perangkat per server.`, 'key_limit');
  }

  const { error } = await admin.from('vps_ssh_keys').upsert(
    { host_id: host.id, device_id: deviceId, pubkey: body.pubkey },
    {
      onConflict: 'host_id,device_id',
    },
  );
  if (error) throw new HttpError(500, 'Gagal menyimpan kunci.');
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    if (req.method !== 'POST') return json({ error: 'Metode tidak didukung.' }, 405);

    const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'Unauthorized' }, 401);
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return json({ error: 'Unauthorized' }, 401);
    if (!mfaRequirementMet(data.user, token)) {
      return json({ error: 'Verifikasi dua langkah diperlukan' }, 403);
    }
    const userId = data.user.id;

    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new HttpError(400, 'Isi permintaan tidak sah.', 'invalid_body');

    switch (body.action) {
      case 'create':
        return json(await create(userId, body));
      case 'rotate':
        return json(await rotate(userId, body));
      case 'update':
        return json(await update(userId, body));
      case 'delete':
        return json(await remove(userId, body));
      case 'register-key':
        return json(await registerKey(userId, body));
      default:
        throw new HttpError(400, 'Aksi tidak dikenal.', 'unknown_action');
    }
  } catch (e) {
    if (e instanceof ValidationError) return json({ error: e.message, field: e.field }, 400);
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status);
    console.error('[vps-hosts]', e);
    return json({ error: 'Terjadi kesalahan di server. Coba lagi.' }, 500);
  }
});
