// Alat Kebiasaan. Angkanya dihitung dengan aturan yang sama dengan APK (../../habits.ts).
import { z } from 'zod';
import {
  groupBy,
  habitProgress,
  HISTORY_START_OFFSET,
  MANUAL,
  METRICS,
  type Entry,
  type HabitRule,
} from '../../habits.ts';
import { addLocalDays, todayWib } from '../../local-date.ts';
import type { Tx } from '../database.ts';
import { f } from '../fields.ts';
import { defineTool, ToolError, type ToolContext } from '../tool.ts';

const RECENT_DAYS = 14;
const NIGHT_END_HOUR = 4;
/** Mengisi hari lama masih wajar; lebih jauh dari ini hampir pasti salah tanggal. */
const MAX_BACKFILL_DAYS = 60;
const DAY_NAMES = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];

const STATUS =
  'met = tercapai; missed = tidak tercapai; pending = hari ini, belum bisa dinilai; unknown = tanpa data (BUKAN gagal); rest = tidak dijadwalkan';
const day = z.object({
  day: z.string(),
  value: z.number().nullable(),
  status: z.enum(['met', 'missed', 'pending', 'unknown', 'rest']).describe(STATUS),
});
const habit = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string(),
  unit: z.enum(['count', 'minutes', 'words']),
  goal: z.enum(['at_least', 'at_most']),
  target: z.number(),
  schedule: z.string(),
  can_tick: z.boolean().describe('true = dicentang sendiri, bisa diisi dengan tick_habit'),
  today: day,
  recent: z.array(day).describe(`${RECENT_DAYS} hari terakhir, terlama dulu`),
  streak: z
    .number()
    .describe('Hari berturut-turut, atau minggu bila jadwalnya sekian kali seminggu'),
  best_streak: z.number(),
  success_rate: z
    .number()
    .nullable()
    .describe(
      'Persen tercapai 30 hari terakhir, atau 5 minggu terakhir bila jadwalnya sekian kali seminggu',
    ),
  strength: z.number().nullable().describe('0–100, seberapa mapan kebiasaannya'),
  done_this_week: z.number(),
});
type HabitJson = z.infer<typeof habit>;

type HabitRow = HabitRule & { id: string; name: string };

const allHabits = async (tx: Tx) =>
  (
    await tx.json<HabitRow>(
      `select jsonb_build_object('id', id, 'name', name, 'metric', metric, 'goal', goal, 'target', target,
                'created_day', (created_at at time zone 'Asia/Jakarta')::date, 'weekdays', weekdays, 'per_week', per_week) as r
         from public.habits where deleted_at is null order by position, created_at, id`,
    )
  ).filter((h) => h.metric in METRICS); // sumber dari versi aplikasi yang lebih baru: lewati, jangan ditebak

const scheduleText = (h: HabitRule) => {
  if (h.per_week > 0) return `${h.per_week} hari per minggu, hari apa saja`;
  if (h.weekdays === 127) return 'Setiap hari';
  return DAY_NAMES.filter((_, i) => ((h.weekdays >> i) & 1) === 1).join(', ');
};

/** Ringkasan tiap kebiasaan, plus seluruh harinya untuk mencari satu hari tertentu. */
async function assess(
  ctx: ToolContext,
  habits: HabitRow[],
): Promise<{ summary: HabitJson; days: z.infer<typeof day>[] }[]> {
  const { tx, today } = ctx;
  // Malam baru selesai jam 04.00, sama dengan HabitMath.today di APK.
  const nightDay = todayWib(new Date(ctx.now.getTime() - NIGHT_END_HOUR * 3_600_000));
  const from = addLocalDays(nightDay, HISTORY_START_OFFSET);
  // Baris kembar (dua HP offline) → yang terbaru.
  const entries = await tx.json<{ habit_id: string; day: string; device: string; value: number }>(
    `select to_jsonb(e) as r from (select distinct on (habit_id, day, device) habit_id, day, device, value from public.habit_days
      where deleted_at is null and day >= $1::text::date order by habit_id, day, device, updated_at desc, id desc) e`,
    [from],
  );
  // Menghitung isi membaca seluruh riwayat: lewati bila tidak ada yang membutuhkannya.
  const counts = !habits.some((h) => METRICS[h.metric]!.source === 'content')
    ? []
    : await tx.json<{
        habit_id: string;
        since: string;
        days: Record<string, number>;
        blind: string[];
      }>(`select r from agent_private.habit_counts($1::text::date)`, [from]);
  const byHabit = groupBy(entries, (e) => e.habit_id);
  return habits.map((h) => {
    const count = counts.find((c) => c.habit_id === h.id);
    const p = habitProgress(
      h,
      h.metric === 'night' ? nightDay : today,
      (byHabit.get(h.id) ?? []).map((e): Entry => [e.day, e.device, e.value]),
      count?.days ?? {},
      count?.since ?? null,
      new Set(count?.blind),
    );
    const days = p.days.map(({ day, value, status }) => ({ day, value, status }));
    const recent = days.slice(-RECENT_DAYS);
    const metric = METRICS[h.metric]!;
    const summary: HabitJson = {
      id: h.id,
      name: h.name,
      source: metric.label,
      unit: metric.unit,
      goal: h.goal === 'min' ? 'at_least' : 'at_most',
      target: h.target,
      schedule: scheduleText(h),
      can_tick: metric.source === 'manual',
      today: recent.at(-1)!,
      recent,
      streak: p.streak,
      best_streak: p.best,
      success_rate: p.rate30,
      strength: p.strength,
      done_this_week: p.weekDone,
    };
    return { summary, days };
  });
}

const listHabits = defineTool({
  name: 'list_habits',
  title: 'Daftar kebiasaan',
  description:
    'Kebiasaan dengan target, jadwal, dan pencapaiannya. Pemakaian HP (media sosial, waktu layar, dan sejenisnya) dikirim HP kira-kira tiap jam, jadi angka hari ini bisa tertinggal. "HP larut malam" berganti hari jam 04.00.',
  scope: 'habits:read',
  write: false,
  idempotent: true,
  input: z.object({}),
  output: z.object({ today: z.string(), habits: z.array(habit) }),
  async run(ctx) {
    return {
      data: {
        today: ctx.today,
        habits: (await assess(ctx, await allHabits(ctx.tx))).map((h) => h.summary),
      },
    };
  },
});

const tickHabit = defineTool({
  name: 'tick_habit',
  title: 'Centang kebiasaan',
  description:
    'Isi kebiasaan yang dicentang sendiri (can_tick = true) untuk satu hari. Hanya bila pengguna mengatakan sudah atau belum melakukannya. Kebiasaan lain dihitung otomatis dan tidak bisa diisi.',
  scope: 'habits:write',
  write: true,
  idempotent: true,
  entity: 'habit',
  input: z.object({
    habit: z.string().min(1).max(100).describe('Nama atau id kebiasaan'),
    day: f.date.optional().describe('Bawaan: hari ini'),
    value: z
      .number()
      .int()
      .min(0)
      .max(1440)
      .optional()
      .describe('Berapa kali pada hari itu. Bawaan: sesuai target; 0 = tidak dilakukan'),
  }),
  output: z.object({ today: z.string(), habit, day }),
  async run(ctx, a) {
    const { tx, today } = ctx;
    const habits = await allHabits(tx);
    const wanted = a.habit.trim().toLowerCase();
    const hits = habits.filter((h) => h.id === wanted || h.name.trim().toLowerCase() === wanted);
    if (hits.length !== 1)
      throw new ToolError(
        hits.length > 1 ? 'ambiguous' : 'not_found',
        hits.length > 1
          ? `Ada beberapa kebiasaan bernama "${a.habit}". Pakai id-nya.`
          : `Kebiasaan "${a.habit}" tidak ada.`,
        { options: (hits.length > 1 ? hits : habits).map(({ id, name }) => ({ id, name })) },
      );
    const target = hits[0]!;
    if (METRICS[target.metric]!.source !== 'manual')
      throw new ToolError(
        'invalid_input',
        `"${target.name}" dihitung otomatis dari ${METRICS[target.metric]!.label.toLowerCase()}, jadi tidak bisa dicentang.`,
      );
    if (a.value === undefined && target.goal === 'max')
      throw new ToolError(
        'invalid_input',
        'Kebiasaan ini punya batas maksimal. Sebutkan `value`, yaitu berapa kali dilakukan.',
      );
    const at = a.day ?? today;
    if (at > today) throw new ToolError('invalid_input', 'Hari yang belum tiba tidak bisa diisi.');
    if (at < addLocalDays(today, -MAX_BACKFILL_DAYS))
      throw new ToolError('invalid_input', `Paling jauh ${MAX_BACKFILL_DAYS} hari ke belakang.`);

    const value = String(a.value ?? target.target);
    // Dua HP yang offline bisa membuat baris kembar; yang dipakai aplikasi adalah yang terbaru. Hanya baris itu
    // yang diubah, supaya Urungkan mengembalikan angka yang tadinya tampil.
    const [winner] = await tx.json<string>(
      `select to_jsonb(id) as r from public.habit_days
        where habit_id = $1::text::uuid and day = $2::text::date and device = '${MANUAL}'
        order by (deleted_at is null) desc, updated_at desc, id desc limit 1`,
      [target.id, at],
    );
    if (winner)
      await tx.json(
        `update public.habit_days set value = $2::text::int, deleted_at = null
          where id = $1::text::uuid and (value <> $2::text::int or deleted_at is not null) returning to_jsonb(true) as r`,
        [winner, value],
      );
    else
      await tx.json(
        `insert into public.habit_days (id, habit_id, day, device, value)
         values ($1::text::uuid, $2::text::uuid, $3::text::date, '${MANUAL}', $4::text::int) returning to_jsonb(true) as r`,
        [crypto.randomUUID(), target.id, at, value],
      );
    const [saved] = await assess(ctx, [target]);
    return {
      data: { today, habit: saved!.summary, day: saved!.days.find((d) => d.day === at)! },
      entityId: target.id,
    };
  },
});

export const habitTools = [listHabits, tickHabit];
