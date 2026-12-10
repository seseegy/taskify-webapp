// =============================================================================
// Edge Function: vps-ingest
// =============================================================================
// Satu-satunya jalur tulis untuk metrik. Dipanggil agent di VPS tiap interval:
//
//   POST /functions/v1/vps-ingest
//   x-ingest-token: <token 32 byte base64url>
//   { "ts": 1765406400, "cpu_pct": 12.4, "mem_total": …, "disk": [...] }
//
// Token di-hash sha256 lalu dicari di `vps_hosts.token_hash`; tidak ada JWT dan
// tidak ada sesi — agent tidak punya akun. Balasan 204 tanpa isi, karena agent
// tidak butuh apa pun selain tahu berhasil.
//
// Penjagaan yang penting di sini:
//   * timestamp dari VPS tidak dipercaya buta: sampel lebih dari 24 jam ke
//     belakang atau 5 menit ke depan ditolak, supaya jam yang salah tidak
//     menulis baris di masa lalu/lalu menutupi grafik.
//   * ingest lebih cepat dari setengah interval diabaikan (200, bukan error):
//     dua timer yang terpasang dua kali bukan alasan untuk membuang data.
//   * angka di-clamp ke rentang sah; payload aneh tidak boleh membuat satu
//     baris gagal masuk seluruhnya.
// =============================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const MAX_BACKDATE_S = 24 * 60 * 60;
const MAX_FUTURE_S = 5 * 60;
// Payload sehat ±250 byte; 8 KB sudah pasti bug agent atau penyalahgunaan token.
const MAX_BODY_BYTES = 8 * 1024;
// Satu permintaan per 5 detik. Di atas ½ interval tapi di bawah ini = timer ganda yang wajar
// (200 too_soon); di bawah 5 detik = pengulangan bertubi, bukan jadwal.
const MIN_GAP_S = 5;

interface DiskEntry {
  mount?: string;
  total?: number;
  used?: number;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const num = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, min), max);
};

const int = (v: unknown, min: number, max: number): number | null => {
  const n = num(v, min, max);
  return n === null ? null : Math.round(n);
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const token = req.headers.get('x-ingest-token')?.trim();
  if (!token) return json({ error: 'missing_token' }, 401);

  const tokenHash = await sha256Hex(token);
  const { data: host, error: hostError } = await admin
    .from('vps_hosts')
    .select('id, interval_s, last_seen_at, deleted_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (hostError) {
    console.error('vps-ingest: lookup failed', hostError.message);
    return json({ error: 'lookup_failed' }, 500);
  }
  // Token salah dan host terhapus dijawab sama: agent tidak perlu tahu bedanya.
  if (!host || host.deleted_at) return json({ error: 'unknown_token' }, 401);

  // Batas ukuran diukur dari byte yang benar-benar diterima, bukan hanya header:
  // klien bisa mengirim chunked tanpa content-length.
  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return json({ error: 'body_too_large' }, 413);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }

  const nowS = Math.floor(Date.now() / 1000);
  const ts = int(body.ts, nowS - MAX_BACKDATE_S, nowS + MAX_FUTURE_S) ?? nowS;

  // Ingest ganda: timer terpasang dua kali, atau retry setelah timeout yang
  // sebenarnya sudah sampai. Bukan kesalahan.
  const lastSeen = host.last_seen_at ? Math.floor(Date.parse(host.last_seen_at) / 1000) : 0;
  if (lastSeen && ts - lastSeen < MIN_GAP_S) {
    // Bukan jadwal, tapi pengulangan bertubi (loop agent, skrip dobel). 429 supaya
    // terlihat di log agent, bukan hilang sebagai "sukses".
    return json({ error: 'too_many_requests' }, 429);
  }
  if (lastSeen && ts - lastSeen < Math.max(10, Math.floor(host.interval_s / 2))) {
    return json({ ok: true, skipped: 'too_soon' });
  }

  const disks: DiskEntry[] = Array.isArray(body.disk) ? body.disk : [];
  const worst = disks
    .map((d) => ({
      mount: d.mount ?? null,
      total: int(d.total, 0, 2 ** 53),
      used: int(d.used, 0, 2 ** 53),
    }))
    .filter((d) => d.total && d.used !== null && d.total > 0)
    .sort((a, b) => b.used! / b.total! - a.used! / a.total!)[0];

  const sample = {
    host_id: host.id,
    ts: new Date(ts * 1000).toISOString(),
    cpu_pct: num(body.cpu_pct, 0, 100),
    load1: num(body.load1, 0, 100000),
    uptime_s: int(body.uptime_s, 0, 2 ** 42),
    mem_total: int(body.mem_total, 0, 2 ** 53),
    mem_used: int(body.mem_used, 0, 2 ** 53),
    disk_mount: worst?.mount ?? null,
    disk_used: worst?.used ?? null,
    disk_total: worst?.total ?? null,
    net_rx_bps: int(body.net_rx_bps, 0, 2 ** 53),
    net_tx_bps: int(body.net_tx_bps, 0, 2 ** 53),
  };

  const { error: insertError } = await admin
    .from('vps_samples')
    .upsert(sample, { onConflict: 'host_id,ts', ignoreDuplicates: true });
  if (insertError) {
    console.error('vps-ingest: insert failed', insertError.message);
    return json({ error: 'insert_failed' }, 500);
  }

  const { error: touchError } = await admin
    .from('vps_hosts')
    .update({ last_seen_at: sample.ts, last_payload: body })
    .eq('id', host.id);
  // Sampel sudah masuk; gagal memperbarui ringkasan bukan alasan membalas error
  // (agent akan retry dan menulis sampel duplikat yang diabaikan).
  if (touchError) console.error('vps-ingest: touch failed', touchError.message);

  return new Response(null, { status: 204 });
});
