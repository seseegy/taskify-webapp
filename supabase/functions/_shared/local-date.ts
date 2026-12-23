// Tanggal WIB untuk Edge Function & webapp. MURNI (tanpa impor), diuji supabase/tests/agent-shared.test.ts.
// WIB tetap UTC+7 tanpa daylight saving, jadi cukup aritmetika offset.

export type LocalDate = string; // 'YYYY-MM-DD'

const WIB_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

export const todayWib = (now: Date): LocalDate =>
  new Date(now.getTime() + WIB_MS).toISOString().slice(0, 10);

/** Tanggal yang benar-benar ada ('2026-02-30' ditolak). */
export function isLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export const addLocalDays = (value: LocalDate, days: number): LocalDate =>
  new Date(Date.parse(`${value}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export const diffLocalDays = (from: LocalDate, to: LocalDate): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Tanggal + jam WIB → ISO UTC. */
export const wibToIso = (date: LocalDate, time: string): string =>
  new Date(Date.parse(`${date}T${time}:00Z`) - WIB_MS).toISOString();
