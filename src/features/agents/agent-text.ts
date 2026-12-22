/** Teks & aturan tampilan halaman Agen AI. Murni, supaya bisa diuji. */
import {
  normalizeScopes,
  SCOPE_AREAS,
  type Scope,
} from '../../../supabase/functions/_shared/agent/scopes.ts';
import type { Agent, AgentCall } from './agents-api';

export type Access = 'none' | 'read' | 'write';

export const accessOf = (scopes: readonly Scope[], area: string): Access =>
  scopes.includes(`${area}:write` as Scope)
    ? 'write'
    : scopes.includes(`${area}:read` as Scope)
      ? 'read'
      : 'none';

export function withAccess(scopes: readonly Scope[], area: string, access: Access): Scope[] {
  const rest = scopes.filter((s) => !s.startsWith(`${area}:`));
  return normalizeScopes(access === 'none' ? rest : [...rest, `${area}:${access}`]);
}

export interface Preset {
  key: string;
  label: string;
  detail: string;
  scopes: Scope[];
}
export const PRESETS: Preset[] = [
  {
    key: 'daily',
    label: 'Asisten harian',
    detail: 'Baca dan tulis tugas serta catatan',
    scopes: normalizeScopes(['tasks:write', 'notes:write']),
  },
  {
    key: 'read',
    label: 'Hanya baca',
    detail: 'Bisa melihat, tidak bisa mengubah apa pun',
    scopes: normalizeScopes(['tasks:read', 'notes:read']),
  },
];

/** "Tugas dan Catatan" · "Tugas; Catatan (baca saja)" */
export function describeScopes(scopes: readonly Scope[]): string {
  const areas = SCOPE_AREAS.map((a) => ({
    label: a.label,
    access: accessOf(scopes, a.key),
  })).filter((a) => a.access !== 'none');
  if (areas.length === 0) return 'Tanpa izin';
  const readOnly = areas.every((a) => a.access === 'read');
  const names = areas.map((a) =>
    !readOnly && a.access === 'read' ? `${a.label} (baca saja)` : a.label,
  );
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
