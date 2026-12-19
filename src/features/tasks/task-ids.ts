import { deterministicUuid } from '@/features/finance/recurring';
import type { LocalDate } from '@/lib/date';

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
