// Penilaian kebiasaan untuk Edge Function `mcp`. MURNI (tanpa impor npm/Deno).
//
// Salinan perilaku HabitMath di APK (core/domain/…/habits/Habits.kt). Webapp belum menghitung kebiasaan, jadi
// pembandingnya kasus acak yang dihasilkan kode Kotlin aslinya: supabase/tests/fixtures/habits-golden.json.
// Ubah keduanya bersamaan, lalu buat ulang berkas itu.
import { addLocalDays, type LocalDate } from './local-date.ts';

export type Unit = 'count' | 'minutes' | 'words';
export interface Metric {
  label: string;
  unit: Unit;
  /** `usage` = angka dikirim HP; `content` = dihitung dari data tersinkron; `manual` = dicentang sendiri. */
  source: 'usage' | 'content' | 'manual';
}
export const METRICS: Record<string, Metric> = {
  journal: { label: 'Menulis jurnal', unit: 'count', source: 'content' },
  tasks: { label: 'Tugas selesai', unit: 'count', source: 'content' },
  notes: { label: 'Membuat catatan', unit: 'count', source: 'content' },
  words: { label: 'Panjang jurnal', unit: 'words', source: 'content' },
  spending: { label: 'Transaksi belanja', unit: 'count', source: 'content' },
  mention: { label: 'Disebut di tulisan', unit: 'count', source: 'content' },
  learn: { label: 'Belajar & fokus', unit: 'minutes', source: 'usage' },
  social: { label: 'Media sosial', unit: 'minutes', source: 'usage' },
  doomscroll: { label: 'Doomscrolling', unit: 'count', source: 'usage' },
  games: { label: 'Main game', unit: 'minutes', source: 'usage' },
  video: { label: 'Nonton video', unit: 'minutes', source: 'usage' },
  screen: { label: 'Waktu layar', unit: 'minutes', source: 'usage' },
  unlocks: { label: 'Buka kunci HP', unit: 'count', source: 'usage' },
  night: { label: 'HP larut malam', unit: 'minutes', source: 'usage' },
  sleep: { label: 'Tidur (perkiraan)', unit: 'minutes', source: 'usage' },
  manual: { label: 'Dicentang sendiri', unit: 'count', source: 'manual' },
};

export const MANUAL = 'manual';
const RESTORED = 'restored:';
const HISTORY_DAYS = 366;
export const HISTORY_START_OFFSET = -(HISTORY_DAYS - 1);
const HALF_LIFE = 14;

export interface HabitRule {
  metric: string;
  goal: 'min' | 'max';
  target: number;
  created_day: LocalDate;
  /** Bit 0 Senin … bit 6 Minggu. */
  weekdays: number;
  /** > 0 = cukup sekian hari seminggu; `weekdays` diabaikan. */
  per_week: number;
}
export type Entry = [day: LocalDate, device: string, value: number];

/** met/missed sudah pasti; pending = hari ini belum bisa dinilai; unknown = tanpa data; rest = tidak dijadwalkan. */
export type Status = 'met' | 'missed' | 'pending' | 'unknown' | 'rest';
export interface HabitDay {
  day: LocalDate;
  value: number | null;
  status: Status;
  manual: boolean;
}
export interface Progress {
  days: HabitDay[];
  streak: number;
  best: number;
  rate30: number | null;
  strength: number | null;
  weekDone: number;
}

/** Pengganti Map.groupBy, yang belum ada di target TypeScript webapp. */
export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const weekdayOf = (day: LocalDate) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
const mondayOf = (day: LocalDate) => addLocalDays(day, -weekdayOf(day));
const meets = (h: HabitRule, value: number) =>
  h.goal === 'min' ? value >= h.target : value <= h.target;
const isJudged = (s: Status) => s === 'met' || s === 'missed';

function statusOf(h: HabitRule, day: LocalDate, value: number | null, isToday: boolean): Status {
  const weekly = h.per_week > 0;
  if (!weekly && ((h.weekdays >> weekdayOf(day)) & 1) !== 1)
    return value !== null && h.goal === 'min' && meets(h, value) ? 'met' : 'rest';
  if (value === null) return 'unknown';
  if (weekly && !isToday && !meets(h, value)) return 'rest';
  if (!isToday) return meets(h, value) ? 'met' : 'missed';
  if (h.goal === 'min') return meets(h, value) ? 'met' : 'pending';
  // Batas maksimal baru pasti tercapai setelah harinya lewat; terlewati sudah pasti gagal.
  return meets(h, value) ? 'pending' : 'missed';
}

/** Koreksi manual mengalahkan segalanya; pemakaian dijumlah antar perangkat. */
function valueOf(h: HabitRule, day: LocalDate, entries: Entry[], content: number | undefined) {
  const manual = entries.find((e) => e[1] === MANUAL);
  if (manual) return { value: manual[2], manual: true };
  const source = METRICS[h.metric]?.source;
  if (source === 'usage') {
    const own = entries.filter((e) => !e[1].startsWith(RESTORED));
    const used = own.length > 0 ? own : entries;
    return { value: used.length > 0 ? used.reduce((n, e) => n + e[2], 0) : null, manual: false };
  }
  if (source === 'manual') return { value: day < h.created_day ? null : 0, manual: false };
  return { value: content ?? 0, manual: false };
}

/** Status per minggu Senin–Minggu untuk jadwal "sekian kali seminggu"; yang terakhir = minggu berjalan. */
function weeksOf(h: HabitRule, days: HabitDay[]): Status[] {
  const groups = groupBy(days, (d) => mondayOf(d.day));
  const weeks = [...groups.keys()].toSorted().map((k) => groups.get(k)!);
  return weeks.map((week, i) => {
    if (week.filter((d) => d.status === 'met').length >= h.per_week) return 'met';
    if (i === weeks.length - 1) return 'pending';
    if (week.length < 7 || week.some((d) => d.status === 'unknown')) return 'unknown';
    return 'missed';
  });
}

/** Pembulatan ke bawah seperti pembagian bilangan bulat di Kotlin. */
const percent = (part: number, all: number) => Math.floor((part * 100) / all);

function strengthOf(weekly: boolean, statuses: Status[]): number | null {
  const judged = statuses.filter(isJudged);
  if (judged.length === 0) return null;
  const halfLife = weekly ? HALF_LIFE / 3 : HALF_LIFE;
  const keep = 0.5 ** (1 / halfLife);
  let score = 0;
  for (const s of judged) score = score * keep + (s === 'met' ? 1 - keep : 0);
  const warmUp = Math.min(1, judged.length / halfLife);
  const gathered = 1 - keep ** judged.length;
  return Math.min(100, Math.max(0, Math.round((score / gathered) * warmUp * 100)));
}

/**
 * @param content hari → jumlah dari data tersinkron. @param since hari pertama akun punya data itu; sebelumnya
 * "tanpa data", bukan gagal. @param blind hari yang isinya terkunci: hanya dinilai bila tetap tercapai.
 */
export function habitProgress(
  h: HabitRule,
  today: LocalDate,
  entries: Entry[],
  content: Record<string, number>,
  since: LocalDate | null,
  blind: ReadonlySet<string>,
): Progress {
  const weekly = h.per_week > 0;
  const byDay = groupBy(entries, (e) => e[0]);
  const fromContent = METRICS[h.metric]?.source === 'content';
  const days: HabitDay[] = [];
  for (let back = HISTORY_DAYS - 1; back >= 0; back--) {
    const day = addLocalDays(today, -back);
    const { value: raw, manual } = valueOf(h, day, byDay.get(day) ?? [], content[day]);
    const before = fromContent && !manual && (since === null || day < since) && day !== today;
    const unread = !manual && blind.has(day) && raw !== null && !meets(h, raw);
    const value = before || unread ? null : raw;
    days.push({ day, value, status: statusOf(h, day, value, day === today), manual });
  }
  const monday = mondayOf(today);
  const weekDone = days.slice(-7).filter((d) => d.day >= monday && d.status === 'met').length;
  const last = days.at(-1)!;
  // Jatah minggu ini sudah terpenuhi: sisa minggunya bebas, bukan "belum tercapai".
  if (weekly && weekDone >= h.per_week && last.status === 'pending')
    days[days.length - 1] = { ...last, status: 'rest' };

  const statuses = weekly ? weeksOf(h, days) : days.map((d) => d.status);
  const runs = [0];
  for (const s of statuses) {
    if (s === 'met') runs[runs.length - 1]! += 1;
    else if (s === 'missed') runs.push(0);
  }
  const recent = (weekly ? statuses.slice(-5) : statuses.slice(-30)).filter(isJudged);
  return {
    days,
    streak: runs.at(-1)!,
    best: Math.max(...runs),
    rate30:
      recent.length === 0 ? null : percent(recent.filter((s) => s === 'met').length, recent.length),
    strength: strengthOf(weekly, statuses),
    weekDone,
  };
}
