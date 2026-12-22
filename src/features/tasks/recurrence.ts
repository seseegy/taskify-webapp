/** Aturan tugas berulang. Intinya dipakai bersama server: supabase/functions/_shared/recurrence.ts. */
import { formatLocalDate, type LocalDate } from '@/lib/date';
import { monthlyDay, parseRule } from '../../../supabase/functions/_shared/recurrence.ts';

export * from '../../../supabase/functions/_shared/recurrence.ts';

export const WEEKDAY_SHORT = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

/** Deskripsi bahasa Indonesia, mis. "Setiap minggu: Sen, Kam". */
export function describeRule(rule: string | null | undefined, anchor?: LocalDate | null): string {
  const s = parseRule(rule);
  if (s.freq === 'none') return 'Tidak berulang';

  const every = (unit: string) =>
    s.interval > 1 ? `Setiap ${s.interval} ${unit}` : `Setiap ${unit}`;
  let text: string;
  switch (s.freq) {
    case 'daily':
      text = every('hari');
      break;
    case 'weekdays':
      text = 'Setiap hari kerja';
      break;
    case 'weekly':
      text = `${every('minggu')}: ${s.byDay.map((d) => WEEKDAY_SHORT[d]).join(', ')}`;
      break;
    case 'monthly': {
      const day = monthlyDay(rule, anchor);
      text = `${every('bulan')} tgl ${day}${Number(day) > 28 ? ' (atau hari terakhir bulan)' : ''}`;
      break;
    }
    case 'yearly':
      text = anchor ? `${every('tahun')}, ${formatLocalDate(anchor, 'd MMM')}` : every('tahun');
      break;
  }
  return s.until ? `${text} · s.d. ${formatLocalDate(s.until, 'd MMM yyyy')}` : text;
}
