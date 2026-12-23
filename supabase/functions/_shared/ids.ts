// Id deterministik, dipakai BERSAMA webapp dan Edge Function `mcp`. MURNI (tanpa impor Deno/npm).
import type { LocalDate } from './local-date.ts';

/** UUID deterministik (format v8) dari string — via SHA-256. */
export async function deterministicUuid(input: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)),
  );
  const b = hash.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80; // versi 8
  b[8] = (b[8]! & 0x3f) | 0x80; // varian RFC 4122
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * ID kejadian berikutnya dari tugas berulang: deterministik dari (seri, tanggal jatuh tempo),
 * supaya dua perangkat yang menyelesaikan kejadian yang sama saat offline membuat baris yang
 * sama. Harus identik dengan APK (core/domain TaskIds) — ubah keduanya bersamaan.
 */
export const nextOccurrenceId = (seriesId: string, dueDate: LocalDate): Promise<string> =>
  deterministicUuid(`taskify:task-next:${seriesId}:${dueDate}`);

/** ID salinan subtask untuk kejadian berikutnya (asal: subtask kejadian yang diselesaikan). */
export const nextSubtaskId = (nextId: string, sourceSubtaskId: string): Promise<string> =>
  deterministicUuid(`taskify:task-next-sub:${nextId}:${sourceSubtaskId}`);

/** "<user>/<lampiran>/<nama aman>" — format yang divalidasi Edge Function. */
export function storageKey(userId: string, attachmentId: string, fileName: string) {
  // Ganti pemisah path & karakter kontrol; nama tidak boleh diawali titik
  const cleaned = [...fileName]
    .map((c) => (c === '/' || c === '\\' || c.charCodeAt(0) < 32 ? '_' : c))
    .join('')
    .replace(/^\.+/, '_');
  const safe = cleaned.slice(-200) || 'file';
  return `${userId}/${attachmentId}/${safe}`;
}
