/** Tahap 3: Keuangan, Jurnal, dan Kebiasaan lewat server MCP, dengan Postgres sungguhan. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { manage } from '../functions/_shared/agent/manage.ts';
import { createServer } from '../functions/_shared/agent/server.ts';
import { APP, client, fakeStorage, type Handler, type Json } from './agent-client';
import { startDatabase, type TestDatabase } from './agent-harness';

const NOW = new Date('2026-12-23T03:00:00Z'); // Rabu 10.00 WIB
const TODAY = '2026-12-23';
const ALL = [
  'finance:read',
  'finance:write',
  'journal:read',
  'journal:write',
  'habits:read',
  'habits:write',
];

let t: TestDatabase;
let me: string;
let token: string;
let handle: Handler;
const { rpc, call } = client(() => handle);

beforeAll(async () => {
  t = await startDatabase();
  handle = createServer({
    db: t.db,
    storage: fakeStorage().storage,
    appOrigin: APP,
    now: () => NOW,
    log: (...x) => console.error(...x),
  });
}, 60_000);
beforeEach(async () => {
  me = await t.newUser();
  token = (await t.newAgent(me, ALL)).token;
});
afterAll(() => t.pg.close());

const newId = () => crypto.randomUUID() as string;
const undoLast = async () => {
  const { calls } = (await manage(t.db, me, { action: 'activity' })) as Json;
  return manage(t.db, me, { action: 'undo', callId: calls.find((c: Json) => c.can_undo).id });
};
const agentClaims = (scopes: string[]) => ({
  userId: me,
  tokenId: newId(),
  callId: newId(),
  scopes,
});
const direct = <T>(scopes: string[], sql: string, params: string[] = []) =>
  t.db.asAgent(agentClaims(scopes), (tx) => tx.json<T>(sql, params));

describe('Keuangan', () => {
  let cash: string;
  let bank: string;
  let old: string;
  let food: string;
  let salary: string;
  const tx = (v: Json) =>
    t.sql(
      `insert into public.transactions (id, user_id, kind, amount, wallet_id, to_wallet_id, category_id, occurred_on, title, debt_id, deleted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        v.id ?? newId(),
        me,
        v.kind,
        v.amount,
        v.wallet ?? cash,
        v.to ?? null,
        v.category ?? null,
        v.on ?? TODAY,
        v.title ?? null,
        v.debt ?? null,
        v.deleted ?? null,
      ],
    );
  beforeEach(async () => {
    await t.sql(`delete from public.wallets where user_id = $1`, [me]);
    await t.sql(`delete from public.categories where user_id = $1`, [me]);
    [cash, bank, old, food, salary] = [newId(), newId(), newId(), newId(), newId()];
    await t.sql(
      `insert into public.wallets (id, user_id, name, initial_balance, position, is_archived) values
         ($1, $4, 'Tunai', 100000, 0, false), ($2, $4, 'Bank', 0, 1, false), ($3, $4, 'Lama', 5000, 2, true)`,
      [cash, bank, old, me],
    );
    await t.sql(
      `insert into public.categories (id, user_id, name, kind) values ($1, $3, 'Makan', 'expense'), ($2, $3, 'Gaji', 'income')`,
      [food, salary, me],
    );
  });

  it('ringkasan sama dengan halaman Keuangan: tanpa transfer, hutang, dan yang dihapus', async () => {
    const debt = newId();
    await t.sql(
      `insert into public.debts (id, user_id, direction, counterparty, amount) values ($1, $2, 'lent', 'Budi', 7000)`,
      [debt, me],
    );
    await tx({ kind: 'income', amount: 500_000, wallet: bank, category: salary, on: '2026-12-01' });
    await tx({ kind: 'expense', amount: 20_000, category: food });
    await tx({ kind: 'expense', amount: 5_000, category: food, on: '2026-12-31' });
    await tx({ kind: 'expense', amount: 1_000 });
    await tx({ kind: 'transfer', amount: 50_000, wallet: bank, to: cash });
    await tx({ kind: 'expense', amount: 7_000, debt });
    await tx({ kind: 'expense', amount: 99_999, category: food, deleted: '2026-12-02T00:00:00Z' });
    await tx({ kind: 'expense', amount: 300, category: food, on: '2026-11-30' });
    await t.sql(
      `insert into public.budgets (id, user_id, category_id, amount, start_month, end_month, alert_pct) values
         (gen_random_uuid(), $1, null, 26000, '2026-01-01', null, 80), (gen_random_uuid(), $1, $2, 30000, '2026-12-01', null, 80),
         (gen_random_uuid(), $1, $2, 1, '2026-01-01', '2026-11-01', 80)`,
      [me, food],
    );
    const s = await call(token, 'finance_summary');
    expect(s).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
      income: 500_000,
      expense: 26_000,
      net: 474_000,
      transaction_count: 4,
      expense_by_category: [
        { name: 'Makan', total: 25_000, count: 2 },
        { name: 'Tanpa kategori', total: 1_000, count: 1 },
      ],
      income_by_category: [{ name: 'Gaji', total: 500_000, count: 1 }],
      budgets: [
        { name: 'Total pengeluaran', spent: 26_000, percent: 100, status: 'over' },
        { name: 'Makan', spent: 25_000, percent: 83, status: 'warn' },
      ],
    });
    // Tunai: 100000 − 20000 − 5000 − 1000 + 50000 − 7000 (hutang ikut) − 300; dompet arsip tetap masuk total
    expect(s.wallets.map((w: Json) => [w.name, w.balance])).toEqual([
      ['Tunai', 116_700],
      ['Bank', 450_000],
      ['Lama', 5_000],
    ]);
    expect(s.total_balance).toBe(571_700);
    expect(
      await call(token, 'finance_summary', { from: '2026-11-30', to: '2026-11-30' }),
    ).toMatchObject({ expense: 300, income: 0 });
    expect(
      await call(token, 'finance_summary', { from: '2026-12-02', to: '2026-12-01' }),
    ).toMatchObject({ code: 'invalid_input' });
  });

  it('catat, ubah, dan urungkan', async () => {
    const { transaction: a } = await call(token, 'add_transaction', {
      kind: 'expense',
      amount: 25_000,
      title: 'Makan siang',
      category: 'makan',
      request_id: 'x',
    });
    expect(a).toMatchObject({
      amount: 25_000,
      date: TODAY,
      time: null,
      wallet: { name: 'Tunai' },
      category: { name: 'Makan' },
      is_debt: false,
    });
    expect(
      (await call(token, 'add_transaction', { kind: 'expense', amount: 25_000, request_id: 'x' }))
        .already_existed,
    ).toBe(true);
    const b = await call(token, 'update_transaction', {
      id: a.id,
      updated_at: a.updated_at,
      amount: 30_000,
      wallet: 'Bank',
      time: '12:30',
    });
    expect(b.transaction).toMatchObject({
      amount: 30_000,
      wallet: { name: 'Bank' },
      time: '12:30',
      title: 'Makan siang',
      category: { name: 'Makan' },
    });
    expect(
      await call(token, 'update_transaction', { id: a.id, updated_at: a.updated_at, amount: 1 }),
    ).toMatchObject({ code: 'conflict', current: { amount: 30_000 } });
    // Ganti jenis: kategori lama tidak cocok lagi
    expect(
      (
        await call(token, 'update_transaction', {
          id: a.id,
          updated_at: b.transaction.updated_at,
          kind: 'income',
        })
      ).transaction,
    ).toMatchObject({ kind: 'income', category: null });
    await undoLast();
    expect((await call(token, 'list_transactions')).transactions).toMatchObject([
      { kind: 'expense', amount: 30_000, category: { name: 'Makan' } },
    ]);
    expect(((await manage(t.db, me, { action: 'activity' })) as Json).calls[0].title).toBe(
      'Makan siang Rp30.000',
    );
  });

  it('nama, jenis, dan nominal yang salah dijelaskan', async () => {
    const add = (v: Json) => call(token, 'add_transaction', { kind: 'expense', amount: 1, ...v });
    expect(await add({ category: 'Gaji' })).toMatchObject({
      code: 'not_found',
      options: [{ name: 'Makan' }],
    });
    expect(await add({ wallet: 'Lama' })).toMatchObject({ code: 'not_found' }); // diarsipkan
    for (const bad of [
      { amount: 0 },
      { amount: 1.5 },
      { amount: -5 },
      { kind: 'transfer' },
      { date: '2026-13-01' },
    ])
      expect(await add(bad), JSON.stringify(bad)).toHaveProperty('failed');
    expect(await t.sql(`select 1 from public.transactions where user_id = $1`, [me])).toEqual([]);
    await t.sql(`delete from public.wallets where user_id = $1`, [me]);
    expect(await add({})).toMatchObject({
      code: 'invalid_input',
      message: expect.stringContaining('dompet'),
    });
  });

  it('transfer & hutang terbaca tetapi tidak bisa ditulis, di server maupun di database', async () => {
    const id = newId();
    await tx({ id, kind: 'transfer', amount: 10, wallet: bank, to: cash, title: 'Pindah' });
    const [row] = (await call(token, 'list_transactions', { kind: 'transfer', wallet: 'Tunai' }))
      .transactions;
    expect(row).toMatchObject({ kind: 'transfer', to_wallet: { name: 'Tunai' } });
    expect(
      await call(token, 'update_transaction', { id, updated_at: row.updated_at, amount: 5 }),
    ).toMatchObject({ code: 'invalid_input' });
    expect(
      await direct(
        ALL,
        `update public.transactions set amount = 5 where id = $1::text::uuid returning to_jsonb(1) as r`,
        [id],
      ),
    ).toEqual([]);
    await expect(
      direct(
        ALL,
        `insert into public.transactions (id, kind, amount, wallet_id, to_wallet_id, occurred_on) values (gen_random_uuid(), 'transfer', 1, $1::text::uuid, $2::text::uuid, now()) returning to_jsonb(1) as r`,
        [cash, bank],
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await direct(ALL, `update public.wallets set initial_balance = 9 returning to_jsonb(1) as r`),
    ).toEqual([]);
    expect(await direct(ALL, `select to_jsonb(1) as r from public.debts`)).toEqual([]);
  });
});

describe('Jurnal', () => {
  it('tulis, tambah, baca, cari, urungkan; tidak ada alat untuk menimpa', async () => {
    const { entry } = await call(token, 'create_journal_entry', { content: 'Pagi cerah', mood: 4 });
    expect(entry).toMatchObject({ entry_date: TODAY, mood: 4, title: null });
    await call(token, 'append_journal_entry', { id: entry.id, content: 'Sore hujan' });
    expect(await call(token, 'get_journal_entry', { id: entry.id })).toMatchObject({
      content: 'Pagi cerah\n\nSore hujan',
    });
    expect((await call(token, 'search', { query: 'hujan' })).results).toMatchObject([
      { type: 'journal', title: TODAY },
    ]);
    await undoLast();
    expect((await call(token, 'get_journal_entry', { id: entry.id })).content).toBe('Pagi cerah');
    expect(await call(token, 'create_journal_entry', { content: 'x', mood: 6 })).toHaveProperty(
      'failed',
    );
    const names = (await rpc(token, 'tools/list')).result.tools.map(
      (x: Json) => x.name,
    ) as string[];
    expect(names.filter((n) => n.includes('journal'))).toEqual([
      'list_journal',
      'get_journal_entry',
      'create_journal_entry',
      'append_journal_entry',
    ]);
  });

  it('entri terkunci tidak terlihat, dan salinan lamanya dibuang saat dikunci', async () => {
    const { entry } = await call(token, 'create_journal_entry', {
      title: 'Privat',
      content: 'rahasia',
    });
    await call(token, 'append_journal_entry', { id: entry.id, content: 'lagi' });
    await t.sql(`alter table public.journal_entries disable trigger vault_enc_guard`);
    await t.sql(
      `update public.journal_entries set enc = 'k.x', content = '', mood = null where id = $1`,
      [entry.id],
    );
    await t.sql(`alter table public.journal_entries enable trigger vault_enc_guard`);
    expect(
      await t.sql(`select 1 from public.agent_changes where entity_id = $1`, [entry.id]),
    ).toEqual([]);
    expect((await call(token, 'list_journal')).entries).toEqual([]);
    expect(await call(token, 'get_journal_entry', { id: entry.id })).toMatchObject({
      code: 'not_found',
    });
    expect(await call(token, 'append_journal_entry', { id: entry.id, content: 'x' })).toMatchObject(
      { code: 'not_found' },
    );
  });
});

describe('Kebiasaan', () => {
  let position = 0;
  const habit = async (metric: string, v: Json = {}) => {
    const id = newId();
    await t.sql(
      `insert into public.habits (id, user_id, name, metric, goal, target, keywords, created_at, weekdays, per_week, position) values ($1, $2, $3, $4, $5, $6, $7, '2026-12-01T00:00:00Z', $8, $9, $10)`,
      [
        id,
        me,
        v.name ?? metric,
        metric,
        v.goal ?? 'min',
        v.target ?? 1,
        v.keywords ?? '',
        v.weekdays ?? 127,
        v.per_week ?? 0,
        position++,
      ],
    );
    return id;
  };
  const journal = (day: string, content: string, v: Json = {}) =>
    t.sql(
      `insert into public.journal_entries (id, user_id, entry_date, title, content) values (gen_random_uuid(), $1, $2, $3, $4)`,
      [me, day, v.title ?? null, content],
    );
  const list = async (who = token) => (await call(who, 'list_habits')).habits as Json[];
  const values = (h: Json) => h.recent.slice(-3).map((d: Json) => d.value);

  it('hitungan otomatis mengikuti aturan APK, dengan hari WIB', async () => {
    await habit('journal');
    await habit('words', { target: 3 });
    await habit('tasks', { target: 1 });
    await habit('notes');
    await habit('spending', { goal: 'max', target: 1 });
    // Contoh hitungan kata dari HabitMath.countWords
    await journal('2026-12-21', '- [ ] satu\n# dua');
    await journal('2026-12-22', 'a  b\tc\n\nd');
    await journal(TODAY, '😀 ok');
    // 23.30 WIB tanggal 22 = 16.30 UTC tanggal 22; 00.30 WIB tanggal 23 = 17.30 UTC tanggal 22
    for (const at of ['2026-12-22T16:30:00Z', '2026-12-22T17:30:00Z'])
      await t.sql(
        `insert into public.tasks (id, user_id, title, status, completed_at) values (gen_random_uuid(), $1, 'x', 'done', $2)`,
        [me, at],
      );
    await t.sql(
      `insert into public.notes (id, user_id, content, created_at) values (gen_random_uuid(), $1, 'x', '2026-12-21T18:00:00Z')`,
      [me],
    );
    const wallet = (
      await t.sql<{ id: string }>(`select id from public.wallets where user_id = $1 limit 1`, [me])
    )[0]!.id;
    for (let i = 0; i < 2; i++)
      await t.sql(
        `insert into public.transactions (id, user_id, kind, amount, wallet_id, occurred_on) values (gen_random_uuid(), $1, 'expense', 1, $2, '2026-12-22')`,
        [me, wallet],
      );
    const [j, w, k, n, s] = await list();
    expect(values(j!)).toEqual([1, 1, 1]);
    expect(j).toMatchObject({
      streak: 3,
      today: { status: 'met' },
      source: 'Menulis jurnal',
      can_tick: false,
    });
    expect(values(w!)).toEqual([2, 4, 1]);
    expect(w!.recent.slice(-3).map((d: Json) => d.status)).toEqual(['missed', 'met', 'pending']);
    expect(values(k!)).toEqual([null, 1, 1]); // sebelum tugas pertama = tanpa data, bukan gagal
    expect(values(n!)).toEqual([null, 1, 0]);
    expect(s!.recent.slice(-2).map((d: Json) => d.status)).toEqual(['missed', 'pending']);
  });

  it('kata kunci dicocokkan utuh, sama dengan HabitMath.mentions', async () => {
    const cases: [string, string, boolean][] = [
      ['Lari pagi', 'lari', true],
      ['pelarian', 'lari', false],
      ['LARI!', 'lari', true],
      ['habis lari pagi.', 'lari pagi', true],
      ['a_lari', 'lari', true],
      ['lari2', 'lari', false],
      ['c++ asik', 'c++', true],
      ['100% selesai', '100%', true],
      ['a.b', 'a*b', false],
    ];
    for (const [text, keywords, expected] of cases) {
      await t.sql(`delete from public.journal_entries where user_id = $1`, [me]);
      await t.sql(`delete from public.habits where user_id = $1`, [me]);
      await habit('mention', { keywords: `zzz,  ${keywords}` });
      await journal(TODAY, text);
      expect((await list())[0]!.today.value, `${text} ~ ${keywords}`).toBe(expected ? 1 : 0);
    }
  });

  it('jurnal terkunci: hari itu tanpa data untuk jumlah kata, dan tidak ada isi yang keluar', async () => {
    await habit('words', { target: 3 });
    await journal('2026-12-20', 'satu dua tiga');
    await t.sql(`alter table public.journal_entries disable trigger vault_enc_guard`);
    await t.sql(
      `insert into public.journal_entries (id, user_id, entry_date, title, content, enc) values (gen_random_uuid(), $1, '2026-12-22', 'Judul rahasia', '', 'k.x')`,
      [me],
    );
    await t.sql(`alter table public.journal_entries enable trigger vault_enc_guard`);
    const only = (await t.newAgent(me, ['habits:read'])).token;
    const [h] = await list(only);
    expect(h!.recent.slice(-4).map((d: Json) => d.status)).toEqual([
      'met',
      'missed',
      'unknown',
      'pending',
    ]);
    const raw = await direct<Json>(
      ['habits:read'],
      `select r from agent_private.habit_counts('2026-01-01')`,
    );
    expect(raw).toHaveLength(1);
    expect(JSON.stringify([raw, h])).not.toMatch(/rahasia|satu dua/);
    // Izin Kebiasaan saja tidak membuka sumbernya
    expect(
      await direct(['habits:read'], `select to_jsonb(1) as r from public.journal_entries`),
    ).toEqual([]);
    await expect(
      direct(['finance:read'], `select r from agent_private.habit_counts('2026-01-01')`),
    ).rejects.toThrow(/habits:read/);
  });

  it('centang manual: bawaan sesuai target, memperbarui baris yang sama, dan bisa diurungkan', async () => {
    const id = await habit('manual', { name: 'Baca', target: 2 });
    const first = await call(token, 'tick_habit', { habit: 'baca' });
    expect(first).toMatchObject({
      day: { day: TODAY, value: 2, status: 'met' },
      habit: { streak: 1, can_tick: true },
    });
    await call(token, 'tick_habit', { habit: 'Baca', value: 1 });
    const rows = () =>
      t.sql(
        `select value, device, deleted_at is null as alive from public.habit_days where habit_id = $1`,
        [id],
      );
    expect(await rows()).toEqual([{ value: 1, device: 'manual', alive: true }]);
    await undoLast();
    expect(await rows()).toEqual([{ value: 2, device: 'manual', alive: true }]);
    await undoLast();
    expect(await rows()).toEqual([{ value: 2, device: 'manual', alive: false }]); // seperti belum pernah dicentang
    expect((await list())[0]!.today).toMatchObject({ value: 0, status: 'pending' });
    expect((await call(token, 'tick_habit', { habit: id, day: '2026-12-20' })).day).toEqual({
      day: '2026-12-20',
      value: 2,
      status: 'met',
    });
  });

  it('kebiasaan otomatis, hari depan, dan batas maksimal tanpa angka ditolak', async () => {
    await habit('social', { name: 'Sosmed', goal: 'max', target: 60 });
    const max = await habit('manual', { name: 'Kopi', goal: 'max', target: 2 });
    expect(await call(token, 'tick_habit', { habit: 'Sosmed', value: 0 })).toMatchObject({
      code: 'invalid_input',
    });
    expect(await call(token, 'tick_habit', { habit: 'Kopi' })).toMatchObject({
      code: 'invalid_input',
    });
    expect((await call(token, 'tick_habit', { habit: 'Kopi', value: 3 })).day.status).toBe(
      'missed',
    );
    for (const day of ['2026-12-24', '2026-01-01'])
      expect(await call(token, 'tick_habit', { habit: 'Kopi', value: 1, day })).toMatchObject({
        code: 'invalid_input',
      });
    expect(await call(token, 'tick_habit', { habit: 'Lari' })).toMatchObject({
      code: 'not_found',
      options: [{ name: 'Sosmed' }, { name: 'Kopi' }],
    });
    // Angka dari HP tidak bisa dipalsukan agen
    await expect(
      direct(
        ALL,
        `insert into public.habit_days (id, habit_id, day, device, value) values (gen_random_uuid(), $1::text::uuid, now(), 'hp-a', 1) returning to_jsonb(1) as r`,
        [max],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('jadwal dijelaskan dan sumber yang belum dikenal dilewati', async () => {
    await habit('manual', { name: 'A', weekdays: 0b0000101 });
    await habit('manual', { name: 'B', per_week: 3 });
    await habit('sumber_baru', { name: 'C' });
    expect((await list()).map((h) => [h.name, h.schedule])).toEqual([
      ['A', 'Senin, Rabu'],
      ['B', '3 hari per minggu, hari apa saja'],
    ]);
  });
});
