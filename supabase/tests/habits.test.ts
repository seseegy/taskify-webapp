/**
 * Angka kebiasaan di server harus sama dengan APK. Kasusnya acak dan hasilnya dihitung HabitMath.progress (Kotlin),
 * lalu disimpan di fixtures/habits-golden.json.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { habitProgress, METRICS, type Entry, type HabitRule } from '../functions/_shared/habits.ts';

interface Golden {
  habit: HabitRule;
  today: string;
  entries: Entry[];
  content: Record<string, number>;
  since: string | null;
  blind: string[];
  expect: {
    streak: number;
    best: number;
    rate30: number | null;
    strength: number | null;
    weekDone: number;
    days: [number | null, string, boolean][];
  };
}
const cases = JSON.parse(
  readFileSync(new URL('./fixtures/habits-golden.json', import.meta.url), 'utf8'),
) as Golden[];

describe('kebiasaan: sama dengan APK', () => {
  it('kasusnya mencakup semua jenis sumber, tujuan, dan jadwal', () => {
    const kinds = new Set(
      cases.map(
        (c) => `${METRICS[c.habit.metric]!.source}-${c.habit.goal}-${c.habit.per_week > 0}`,
      ),
    );
    expect(kinds.size).toBeGreaterThanOrEqual(10);
  });
  it.each(cases.map((c, i) => [i, c.habit.metric, c] as const))(
    'kasus %i (%s)',
    (_i, _metric, c) => {
      const p = habitProgress(c.habit, c.today, c.entries, c.content, c.since, new Set(c.blind));
      const { days, ...totals } = p;
      expect({
        ...totals,
        days: days.slice(-c.expect.days.length).map((d) => [d.value, d.status, d.manual]),
      }).toEqual(c.expect);
    },
  );
});
