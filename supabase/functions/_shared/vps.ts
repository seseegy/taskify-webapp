// =============================================================================
// Aturan VPS yang murni (tanpa Deno) — bisa diuji Vitest: supabase/tests/vps.test.ts
// =============================================================================
// Yang tinggal di sini hanya hal yang tidak butuh database: bentuk token, validasi
// masukan, dan penyusunan perintah pasang. Edge Function `vps-hosts` memakai ini,
// jadi aturan yang sama tidak ditulis dua kali (dan tidak diuji dua kali).
// =============================================================================

export const MAX_HOSTS = 10;
export const MAX_KEYS_PER_HOST = 5;
export const TOKEN_BYTES = 32;

export const INTERVAL_MIN = 30;
export const INTERVAL_MAX = 3600;
export const ALERT_MIN = 50;
export const ALERT_MAX = 100;
export const OFFLINE_MIN = 120;
export const OFFLINE_MAX = 86400;

/** Galat masukan yang aman ditampilkan ke pengguna (pesan sudah bahasa Indonesia). */
export class ValidationError extends Error {
  // Ditulis eksplisit, bukan parameter property: repo ini memakai `erasableSyntaxOnly`
  // (TypeScript 6) supaya berkas bisa dijalankan tanpa transformasi.
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

export interface AlertConfig {
  cpuPct: number;
  memPct: number;
  diskPct: number;
  offlineS: number;
}

export interface SshConfig {
  host: string;
  port: number;
  user: string;
  /**
   * Fingerprint SHA256 kunci host (base64), hasil TOFU. Hanya dikirim setelah koneksi
   * pertama berhasil; perubahan nilai ini berarti kunci host berubah dan klien harus
   * memblokir, bukan menerima diam-diam.
   */
  hostKey?: string | null;
}

export interface HostPatch {
  name?: string;
  intervalS?: number;
  alerts?: AlertConfig;
  /** `null` menghapus detail SSH; `undefined` tidak mengubah. */
  ssh?: SshConfig | null;
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** 32 byte acak → base64url 43 karakter, tanpa padding. */
export function randomToken(
  bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)),
): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64URL[a >> 2];
    out += B64URL[((a & 0x03) << 4) | ((b ?? 0) >> 4)];
    if (b === undefined) break;
    out += B64URL[((b & 0x0f) << 2) | ((c ?? 0) >> 6)];
    if (c === undefined) break;
    out += B64URL[c & 0x3f];
  }
  return out;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isPubkey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 2048 &&
    /^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) [A-Za-z0-9+/]+={0,2}( [\w@.:-]{1,64})?$/.test(value)
  );
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

const wholeNumber = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Number.isInteger(value) ? value : null;
};

function checked(field: string, value: unknown, min: number, max: number, label: string): number {
  const n = wholeNumber(value);
  if (n === null) throw new ValidationError(field, `${label} harus bilangan bulat.`);
  if (n < min || n > max) throw new ValidationError(field, `${label} harus ${min}–${max}.`);
  return n;
}

function parseAlerts(value: unknown): AlertConfig {
  if (value === undefined || value === null) {
    return { cpuPct: 90, memPct: 90, diskPct: 90, offlineS: 300 };
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('alerts', 'Ambang peringatan tidak sah.');
  }
  const a = value as Record<string, unknown>;
  return {
    cpuPct: checked('alerts.cpuPct', a.cpuPct, ALERT_MIN, ALERT_MAX, 'Ambang CPU'),
    memPct: checked('alerts.memPct', a.memPct, ALERT_MIN, ALERT_MAX, 'Ambang memori'),
    diskPct: checked('alerts.diskPct', a.diskPct, ALERT_MIN, ALERT_MAX, 'Ambang disk'),
    offlineS: checked('alerts.offlineS', a.offlineS, OFFLINE_MIN, OFFLINE_MAX, 'Ambang offline'),
  };
}

/** Hostname atau IP; sengaja konservatif — yang aneh ditolak, bukan "diperbaiki". */
export function parseSsh(value: unknown): SshConfig | null {
  if (value === null) return null;
  if (value === undefined) throw new ValidationError('ssh', 'Detail SSH tidak sah.');
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('ssh', 'Detail SSH tidak sah.');
  }
  const s = value as Record<string, unknown>;
  const host = typeof s.host === 'string' ? s.host.trim() : '';
  if (!/^[A-Za-z0-9._:-]{1,255}$/.test(host)) {
    throw new ValidationError(
      'ssh.host',
      'Alamat host hanya boleh huruf, angka, titik, titik dua, dan strip.',
    );
  }
  const user = typeof s.user === 'string' ? s.user.trim() : '';
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(user)) {
    throw new ValidationError('ssh.user', 'Nama pengguna SSH tidak sah.');
  }
  const port = wholeNumber(s.port ?? 22);
  if (port === null || port < 1 || port > 65535) {
    throw new ValidationError('ssh.port', 'Port harus 1–65535.');
  }
  // Fingerprint SHA256 base64 = 43 karakter + '='. Ditolak kalau bentuknya lain, supaya
  // nilai sampah tidak pernah tersimpan sebagai "pin" dan mengunci pengguna sendiri.
  const rawKey = s.hostKey;
  let hostKey: string | null = null;
  if (rawKey !== undefined && rawKey !== null) {
    if (typeof rawKey !== 'string' || !/^[A-Za-z0-9+/]{43}=?$/.test(rawKey.trim())) {
      throw new ValidationError('ssh.hostKey', 'Fingerprint kunci host tidak sah.');
    }
    hostKey = rawKey.trim();
  }
  return { host, port, user, hostKey };
}

/** `partial = true` untuk `update`: hanya bidang yang dikirim yang divalidasi. */
export function parseHostInput(body: Record<string, unknown>, partial: boolean): HostPatch {
  const patch: HostPatch = {};

  if (body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1 || name.length > 60) {
      throw new ValidationError('name', 'Nama server harus 1–60 karakter.');
    }
    patch.name = name;
  } else if (!partial) {
    throw new ValidationError('name', 'Nama server wajib diisi.');
  }

  if (body.intervalS !== undefined) {
    patch.intervalS = checked('intervalS', body.intervalS, INTERVAL_MIN, INTERVAL_MAX, 'Interval');
  } else if (!partial) {
    patch.intervalS = 60;
  }

  if (body.alerts !== undefined || !partial) patch.alerts = parseAlerts(body.alerts);
  if (body.ssh !== undefined) patch.ssh = parseSsh(body.ssh);

  return patch;
}

/**
 * Perintah pasang tiga baris, tanpa token: installer menanyakannya lewat prompt
 * (lihat `scripts/vps-agent/install.sh`), supaya token tidak tertinggal di
 * `~/.bash_history` VPS yang diakses lewat SSH orang lain.
 *
 * `baseUrl = null` berarti secret `PUBLIC_AGENT_BASE_URL` belum diset: kembalikan
 * `null` supaya aplikasi menampilkan instruksi manual — URL tidak boleh dikarang.
 */
export function buildInstallCommand(
  baseUrl: string | null,
  ingestUrl: string,
  pubkey?: string | null,
): string | null {
  const base = baseUrl?.trim().replace(/\/+$/, '');
  if (!base) return null;
  // Skrip diunduh dari `base`, tetapi sampel dikirim ke Edge Function `vps-ingest` —
  // dua host yang berbeda. Menurunkan URL ingest dari `base` membuat agent
  // mengirim ke CDN/raw GitHub dan tidak pernah sampai.
  const lines = [
    `curl -fsSLO ${base}/taskify-vps.sh`,
    `curl -fsSLO ${base}/install.sh`,
    `sudo bash install.sh --url ${ingestUrl}`,
  ];
  // Kunci publik boleh lebih dari satu (satu per perangkat) dan tidak dirahasiakan.
  if (pubkey) lines[2] += ` --pubkey '${pubkey}'`;
  return lines.join('\n');
}
