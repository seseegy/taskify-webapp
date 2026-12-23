/** Teks & aturan tampilan halaman Agen AI. Murni, supaya bisa diuji. */
import {
  normalizeScopes,
  SCOPE_AREAS,
  type Scope,
} from '../../../supabase/functions/_shared/agent/scopes.ts';
import type { Agent, AgentCall } from './agents-api';

export type Access = 'none' | 'read' | 'write';

const has = (scopes: readonly Scope[], scope: string) =>
  (scopes as readonly string[]).includes(scope);

export const accessOf = (scopes: readonly Scope[], area: string): Access =>
  has(scopes, `${area}:write`) ? 'write' : has(scopes, `${area}:read`) ? 'read' : 'none';

/** Menurunkan akses juga mencabut izin membagikan. */
export function withAccess(scopes: readonly Scope[], area: string, access: Access): Scope[] {
  const rest = scopes.filter((s) => !s.startsWith(`${area}:`));
  const keep = access === 'write' && canShare(scopes, area) ? [`${area}:share`] : [];
  return normalizeScopes(access === 'none' ? rest : [...rest, `${area}:${access}`, ...keep]);
}

export const canShare = (scopes: readonly Scope[], area: string) => has(scopes, `${area}:share`);

export const withShare = (scopes: readonly Scope[], area: string, share: boolean): Scope[] =>
  normalizeScopes(
    share ? [...scopes, `${area}:share`] : scopes.filter((s) => s !== `${area}:share`),
  );

export interface Preset {
  key: string;
  label: string;
  detail: string;
  scopes: Scope[];
}
/** Keuangan, Jurnal, dan Kebiasaan sengaja tidak ada di paket mana pun: harus dinyalakan sendiri. */
export const PRESETS: Preset[] = [
  {
    key: 'daily',
    label: 'Asisten harian',
    detail: 'Baca dan tulis tugas serta catatan',
    scopes: normalizeScopes(['tasks:write', 'notes:write']),
  },
  {
    key: 'coding',
    label: 'Agen ngoding',
    detail: 'Asisten harian, ditambah Vault Kode dan Berkas',
    scopes: normalizeScopes(['tasks:write', 'notes:write', 'vault:write', 'files:write']),
  },
  {
    key: 'read',
    label: 'Hanya baca',
    detail: 'Melihat tugas, catatan, Vault Kode, dan Berkas tanpa mengubah',
    scopes: normalizeScopes(['tasks:read', 'notes:read', 'vault:read', 'files:read']),
  },
];

/** "Tugas, Catatan" · "Tugas, Catatan (baca saja)" · "Berkas (bisa membagikan)" */
export function describeScopes(scopes: readonly Scope[]): string {
  const areas = SCOPE_AREAS.map((a) => ({
    label: a.label,
    access: accessOf(scopes, a.key),
    share: canShare(scopes, a.key),
  })).filter((a) => a.access !== 'none');
  if (areas.length === 0) return 'Tanpa izin';
  const readOnly = areas.every((a) => a.access === 'read');
  const names = areas.map((a) => {
    if (a.share) return `${a.label} (bisa membagikan)`;
    return !readOnly && a.access === 'read' ? `${a.label} (baca saja)` : a.label;
  });
  return names.join(', ') + (readOnly ? ' · baca saja' : '');
}

const DAY_MS = 86_400_000;

export type AgentState = 'active' | 'expiring' | 'expired';
export function stateOf(agent: Pick<Agent, 'expires_at'>, now: number): AgentState {
  if (agent.expires_at === null) return 'active';
  const left = Date.parse(agent.expires_at) - now;
  return left <= 0 ? 'expired' : left < 7 * DAY_MS ? 'expiring' : 'active';
}

export function ago(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'baru saja';
  if (minutes < 60) return `${minutes} menit lalu`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} jam lalu`;
  return `${Math.floor(minutes / 1440)} hari lalu`;
}

export function describeExpiry(expiresAt: string | null, now: number): string {
  if (expiresAt === null) return 'Tanpa batas waktu';
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) return 'Sudah berakhir';
  const days = Math.ceil(left / DAY_MS);
  return days === 1 ? 'Berakhir hari ini atau besok' : `Berakhir ${days} hari lagi`;
}

const VERBS: Record<string, string> = {
  create_task: 'membuat tugas',
  update_task: 'mengubah tugas',
  complete_task: 'menyelesaikan tugas',
  reopen_task: 'membuka kembali tugas',
  create_note: 'membuat catatan',
  append_note: 'menambah isi catatan',
  update_note: 'mengubah catatan',
  create_snippet: 'menyimpan snippet',
  update_snippet: 'mengubah snippet',
  create_project: 'membuat project',
  start_version_upload: 'mulai mengunggah versi project',
  finish_version_upload: 'menambah versi project',
  start_file_upload: 'mulai mengunggah berkas',
  finish_file_upload: 'mengunggah berkas',
  update_file: 'mengubah berkas',
  share_file: 'membagikan berkas ke publik',
  add_transaction: 'mencatat transaksi',
  update_transaction: 'mengubah transaksi',
  create_journal_entry: 'menulis jurnal',
  append_journal_entry: 'menambah isi jurnal',
  tick_habit: 'mengisi kebiasaan',
};
/** Alat yang belum dikenal versi webapp ini tetap punya kalimat. */
export const describeCall = (call: Pick<AgentCall, 'tool'>) =>
  VERBS[call.tool] ?? `menjalankan ${call.tool}`;

export type ClientKind = 'claude-code' | 'claude' | 'cursor' | 'other';
export const CLIENTS: { value: ClientKind; label: string }[] = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'claude', label: 'Claude' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'other', label: 'Lainnya' },
];

/** Cara menghubungkan. `code` disalin utuh; `steps` dijalankan manual. */
export function setupFor(
  kind: ClientKind,
  url: string,
  token: string,
): { steps: string[]; code: string } {
  const header = `Authorization: Bearer ${token}`;
  switch (kind) {
    case 'claude-code':
      return {
        steps: ['Jalankan perintah ini di terminal, lalu buka Claude Code.'],
        code: `claude mcp add --transport http taskify "${url}" --header "${header}"`,
      };
    case 'claude':
      return {
        steps: [
          'Buka Claude › Settings › Connectors › Add custom connector.',
          'Isi alamat dari baris pertama di bawah.',
          'Buka bagian Request headers, lalu isi nama dan nilai header dari baris kedua.',
        ],
        code: `${url}\n${header}`,
      };
    case 'cursor':
      return {
        steps: ['Tambahkan ke berkas ~/.cursor/mcp.json, lalu mulai ulang Cursor.'],
        code: JSON.stringify(
          { mcpServers: { taskify: { url, headers: { Authorization: `Bearer ${token}` } } } },
          null,
          2,
        ),
      };
    default:
      return {
        steps: ['Pakai jenis Streamable HTTP dengan alamat dan header ini.'],
        code: `${url}\n${header}`,
      };
  }
}
