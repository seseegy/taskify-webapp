// Alat Keuangan. Rumusnya sama dengan webapp (src/features/finance/finance-queries.ts) dan APK:
//   * saldo = saldo awal + pemasukan − pengeluaran − transfer keluar + transfer masuk (hutang ikut);
//   * statistik MENGABAIKAN transfer dan transaksi hutang/piutang.
import { z } from 'zod';
import { addLocalDays, type LocalDate } from '../../local-date.ts';
import type { Tx } from '../database.ts';
import { conflict, f, likePattern, newId, notFound, page } from '../fields.ts';
import { defineTool, ToolError } from '../tool.ts';

const MAX_AMOUNT = 1_000_000_000_000;

const named = z.object({ id: z.string(), name: z.string() });
const transaction = z.object({
  id: z.string(),
  kind: z.enum(['income', 'expense', 'transfer']),
  amount: z.number().describe('Rupiah'),
  title: z.string().nullable(),
  note: z.string().nullable(),
  date: z.string(),
  time: z.string().nullable(),
  category: named.nullable(),
  wallet: named.nullable(),
  to_wallet: named.nullable().describe('Hanya untuk transfer'),
  is_debt: z.boolean().describe('Bagian dari hutang/piutang; tidak dihitung di ringkasan'),
  in_trash: z.boolean(),
  updated_at: z.string(),
});
type TransactionJson = z.infer<typeof transaction>;

const FROM = `public.transactions t left join public.categories c on c.id = t.category_id
  left join public.wallets w on w.id = t.wallet_id left join public.wallets tw on tw.id = t.to_wallet_id`;
const ref = (a: string) =>
  `case when ${a}.id is null then null else jsonb_build_object('id', ${a}.id, 'name', ${a}.name) end`;
const JSON_TX = `jsonb_build_object('id', t.id, 'kind', t.kind, 'amount', t.amount, 'title', t.title, 'note', t.note,
  'date', t.occurred_on, 'time', to_char(t.occurred_time, 'HH24:MI'), 'category', ${ref('c')}, 'wallet', ${ref('w')},
  'to_wallet', ${ref('tw')}, 'is_debt', t.debt_id is not null, 'in_trash', t.deleted_at is not null, 'updated_at', t.updated_at)`;

const readTx = async (tx: Tx, id: string) =>
  (
    await tx.json<TransactionJson>(
      `select ${JSON_TX} as r from ${FROM} where t.id = $1::text::uuid`,
      [id],
    )
  )[0];

const wallet = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  balance: z.number(),
  is_archived: z.boolean(),
});
type WalletJson = z.infer<typeof wallet>;
const allWallets = (tx: Tx) =>
  tx.json<WalletJson>(`select jsonb_build_object('id', w.id, 'name', w.name, 'type', w.type, 'is_archived', w.is_archived,
      'balance', w.initial_balance + coalesce((select sum(case
          when t.kind = 'income' and t.wallet_id = w.id then t.amount
          when t.kind in ('expense', 'transfer') and t.wallet_id = w.id then -t.amount
          when t.kind = 'transfer' and t.to_wallet_id = w.id then t.amount else 0 end)
        from public.transactions t where t.deleted_at is null and (t.wallet_id = w.id or t.to_wallet_id = w.id)), 0)) as r
    from public.wallets w where w.deleted_at is null order by w.is_archived, w.position, w.created_at, w.id`);

const category = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(['income', 'expense']),
});
type CategoryJson = z.infer<typeof category>;
const allCategories = (tx: Tx) =>
  tx.json<CategoryJson>(`select jsonb_build_object('id', id, 'name', name, 'kind', kind) as r from public.categories
    where deleted_at is null and not is_archived order by kind desc, position, name, id`);

/** Nama (tanpa beda huruf besar) atau id. */
function choose<T extends { id: string; name: string }>(
  items: T[],
  value: string,
  what: string,
): T {
  const wanted = value.trim().toLowerCase();
  const hits = items.filter((x) => x.id === wanted || x.name.trim().toLowerCase() === wanted);
  if (hits.length === 1) return hits[0]!;
  const options = (hits.length > 1 ? hits : items).map(({ id, name }) => ({ id, name }));
  if (hits.length > 1)
    throw new ToolError('ambiguous', `Ada beberapa ${what} bernama "${value}". Pakai id-nya.`, {
      options,
    });
  throw new ToolError('not_found', `${what} "${value}" tidak ada. Pilih dari \`options\`.`, {
    options,
  });
}

const monthStart = (day: LocalDate) => `${day.slice(0, 7)}-01`;
const monthEnd = (day: LocalDate) =>
  addLocalDays(monthStart(addLocalDays(monthStart(day), 31)), -1);
const checkRange = (from: string, to: string) => {
  if (from > to)
    throw new ToolError('invalid_input', '`from` harus sebelum atau sama dengan `to`.');
};

const slice = z.object({ name: z.string(), total: z.number(), count: z.number() });

const financeSummary = defineTool({
  name: 'finance_summary',
  title: 'Ringkasan keuangan',
  description:
    'Pemasukan, pengeluaran, dan rinciannya per kategori dalam rentang tanggal (bawaan: bulan ini), saldo tiap dompet saat ini, dan anggaran di bulan `to`. Transfer serta hutang/piutang tidak dihitung sebagai pemasukan atau pengeluaran. Semua dalam Rupiah.',
  scope: 'finance:read',
  write: false,
  idempotent: true,
  input: z.object({ from: f.date.optional(), to: f.date.optional() }),
  output: z.object({
    today: z.string(),
    from: z.string(),
    to: z.string(),
    income: z.number(),
    expense: z.number(),
    net: z.number(),
    transaction_count: z.number(),
    expense_by_category: z.array(slice),
    income_by_category: z.array(slice),
    total_balance: z.number(),
    wallets: z.array(wallet),
    budgets: z.array(
      z.object({
        name: z.string(),
        amount: z.number(),
        spent: z.number(),
        percent: z.number(),
        status: z.enum(['ok', 'warn', 'over']),
      }),
    ),
  }),
  async run({ tx, today }, a) {
    const to = a.to ?? monthEnd(a.from ?? today);
    const from = a.from ?? monthStart(to);
    checkRange(from, to);
    const COUNTED = `t.deleted_at is null and t.debt_id is null and t.kind <> 'transfer'`;
    const slices = await tx.json<{ kind: string; name: string; total: number; count: number }>(
      `select jsonb_build_object('kind', t.kind, 'name', coalesce(c.name, 'Tanpa kategori'), 'total', sum(t.amount), 'count', count(*)) as r
         from public.transactions t left join public.categories c on c.id = t.category_id
        where ${COUNTED} and t.occurred_on between $1::text::date and $2::text::date
        group by t.kind, t.category_id, c.name order by sum(t.amount) desc, c.name`,
      [from, to],
    );
    const budgets = await tx.json<{
      name: string;
      amount: number;
      spent: number;
      alert_pct: number;
    }>(
      `select jsonb_build_object('name', coalesce(c.name, 'Total pengeluaran'), 'amount', b.amount, 'alert_pct', b.alert_pct,
                'spent', coalesce((select sum(t.amount) from public.transactions t
                   where ${COUNTED} and t.kind = 'expense' and t.occurred_on between $1::text::date and $2::text::date
                     and (b.category_id is null or t.category_id = b.category_id)), 0)) as r
         from public.budgets b left join public.categories c on c.id = b.category_id
        where b.deleted_at is null and b.start_month <= $1::text::date and (b.end_month is null or b.end_month >= $1::text::date)
        order by b.category_id is not null, c.position, c.name`,
      [monthStart(to), monthEnd(to)],
    );
    const wallets = await allWallets(tx);
    const of = (kind: string) =>
      slices
        .filter((s) => s.kind === kind)
        .map(({ name, total, count }) => ({ name, total, count }));
    const sum = (rows: { total: number }[]) => rows.reduce((n, r) => n + r.total, 0);
    const income = of('income');
    const expense = of('expense');
    return {
      data: {
        today,
        from,
        to,
        income: sum(income),
        expense: sum(expense),
        net: sum(income) - sum(expense),
        transaction_count: slices.reduce((n, s) => n + s.count, 0),
        expense_by_category: expense,
        income_by_category: income,
        total_balance: wallets.reduce((n, w) => n + w.balance, 0),
        wallets,
        budgets: budgets.map((b) => {
          const pct = (b.spent / b.amount) * 100;
          return {
            name: b.name,
            amount: b.amount,
            spent: b.spent,
            percent: Math.round(pct),
            status: pct >= 100 ? 'over' : pct >= b.alert_pct ? 'warn' : 'ok',
          };
        }),
      },
    };
  },
});

const listTransactions = defineTool({
  name: 'list_transactions',
  title: 'Daftar transaksi',
  description:
    'Transaksi dalam rentang tanggal (bawaan: 30 hari terakhir), terbaru dulu. Termasuk transfer dan hutang.',
  scope: 'finance:read',
  write: false,
  idempotent: true,
  input: z.object({
    from: f.date.optional(),
    to: f.date.optional(),
    kind: z.enum(['income', 'expense', 'transfer']).optional(),
    wallet: z.string().max(100).optional().describe('Nama atau id dompet'),
    category: z.string().max(100).optional().describe('Nama atau id kategori'),
    query: z.string().max(200).optional().describe('Kata di judul, catatan, atau kategori'),
    limit: f.limit,
    cursor: f.cursor,
  }),
  output: z.object({
    today: z.string(),
    from: z.string(),
    to: z.string(),
    transactions: z.array(transaction),
    next_cursor: z.string().nullable(),
  }),
  async run({ tx, today }, a) {
    const to = a.to ?? (a.from && a.from > today ? a.from : today);
    const from = a.from ?? addLocalDays(to, -29);
    checkRange(from, to);
    const walletId = a.wallet ? choose(await allWallets(tx), a.wallet, 'dompet').id : null;
    const categoryId = a.category
      ? choose(await allCategories(tx), a.category, 'kategori').id
      : null;
    const rows = await tx.json<TransactionJson>(
      `select ${JSON_TX} as r from ${FROM}
        where t.deleted_at is null and t.occurred_on between $1::text::date and $2::text::date
          and ($3::text is null or t.kind = $3::text)
          and ($4::text is null or t.wallet_id = $4::text::uuid or t.to_wallet_id = $4::text::uuid)
          and ($5::text is null or t.category_id = $5::text::uuid)
          and ($6::text is null or t.title ilike $6::text or t.note ilike $6::text or c.name ilike $6::text)
        order by t.occurred_on desc, t.occurred_time desc nulls first, t.created_at desc, t.id
        limit $7::int offset $8::int`,
      [
        from,
        to,
        a.kind ?? null,
        walletId,
        categoryId,
        a.query?.trim() ? likePattern(a.query) : null,
        a.limit + 1,
        Number(a.cursor ?? 0),
      ],
    );
    const { items, next_cursor } = page(rows, a.limit, a.cursor);
    return { data: { today, from, to, transactions: items, next_cursor } };
  },
});

const listWallets = defineTool({
  name: 'list_wallets',
  title: 'Dompet dan kategori',
  description: 'Dompet dengan saldonya, dan kategori yang bisa dipakai saat mencatat transaksi.',
  scope: 'finance:read',
  write: false,
  idempotent: true,
  input: z.object({}),
  output: z.object({ today: z.string(), wallets: z.array(wallet), categories: z.array(category) }),
  async run({ tx, today }) {
    return { data: { today, wallets: await allWallets(tx), categories: await allCategories(tx) } };
  },
});

const amount = z
  .number()
  .int()
  .min(1)
  .max(MAX_AMOUNT)
  .describe('Rupiah, bilangan bulat, mis. 25000');
const kind = z.enum(['income', 'expense']);
const title = z.string().trim().max(120);
const note = z.string().trim().max(5000);

const addTransaction = defineTool({
  name: 'add_transaction',
  title: 'Catat transaksi',
  description:
    'Catat satu pemasukan atau pengeluaran. Bila dompet tidak disebut, dipakai dompet pertama; sebutkan dompetnya ke pengguna. Transfer dan hutang dicatat pengguna sendiri di Taskify.',
  scope: 'finance:write',
  write: true,
  idempotent: false,
  entity: 'transaction',
  input: z.object({
    kind,
    amount,
    title: title.optional().describe('Singkat, mis. "Makan siang"'),
    category: z.string().max(100).optional().describe('Nama atau id kategori yang jenisnya sama'),
    wallet: z.string().max(100).optional().describe('Nama atau id dompet'),
    date: f.date.optional().describe('Bawaan: hari ini'),
    time: f.time.optional(),
    note: note.optional(),
    request_id: f.requestId,
  }),
  output: z.object({ today: z.string(), transaction, already_existed: z.boolean() }),
  async run({ tx, today, tokenId }, a) {
    const wallets = (await allWallets(tx)).filter((w) => !w.is_archived);
    if (wallets.length === 0)
      throw new ToolError(
        'invalid_input',
        'Pengguna belum punya dompet aktif. Minta pengguna membuatnya di Keuangan.',
      );
    const target = a.wallet ? choose(wallets, a.wallet, 'dompet') : wallets[0]!;
    const group = a.category
      ? choose(
          (await allCategories(tx)).filter((c) => c.kind === a.kind),
          a.category,
          'kategori',
        )
      : null;
    const id = await newId(tokenId, 'transaction', a.request_id);
    const made = await tx.json<boolean>(
      `insert into public.transactions (id, kind, amount, wallet_id, category_id, occurred_on, occurred_time, title, note)
       values ($1::text::uuid, $2::text, $3::text::bigint, $4::text::uuid, $5::text::uuid, $6::text::date, $7::text::time,
               nullif($8::text, ''), nullif($9::text, ''))
       on conflict (id) do nothing returning to_jsonb(true) as r`,
      [
        id,
        a.kind,
        String(a.amount),
        target.id,
        group?.id ?? null,
        a.date ?? today,
        a.time ?? null,
        a.title ?? null,
        a.note ?? null,
      ],
    );
    const saved = await readTx(tx, id);
    if (!saved) throw notFound('Transaksi');
    return {
      data: { today, transaction: saved, already_existed: made.length === 0 },
      entityId: id,
    };
  },
});

const updateTransaction = defineTool({
  name: 'update_transaction',
  title: 'Ubah transaksi',
  description:
    'Ubah sebagian isi satu pemasukan atau pengeluaran; yang tidak disebut tetap, null mengosongkan. Transfer, hutang, dan hasil transaksi berulang hanya bisa diubah pengguna.',
  scope: 'finance:write',
  write: true,
  idempotent: true,
  entity: 'transaction',
  input: z.object({
    id: f.id,
    updated_at: f.updatedAt,
    kind: kind
      .optional()
      .describe('Mengganti jenis mengosongkan kategori, kecuali kategori baru disebut'),
    amount: amount.optional(),
    title: title.nullable().optional(),
    category: z.string().max(100).nullable().optional(),
    wallet: z.string().max(100).optional(),
    date: f.date.optional(),
    time: f.time.nullable().optional(),
    note: note.nullable().optional(),
  }),
  output: z.object({ today: z.string(), transaction }),
  async run({ tx, today }, a) {
    const [row] = await tx.json<{ kind: string; plain: boolean; same: boolean }>(
      `select jsonb_build_object('kind', kind, 'plain', kind <> 'transfer' and debt_id is null and recurring_id is null,
                'same', updated_at = $2::text::timestamptz) as r
         from public.transactions where id = $1::text::uuid and deleted_at is null`,
      [a.id, a.updated_at],
    );
    if (!row) throw notFound('Transaksi');
    if (!row.plain)
      throw new ToolError(
        'invalid_input',
        'Transfer, hutang, dan hasil transaksi berulang hanya bisa diubah pengguna di Taskify.',
      );
    if (!row.same) throw conflict(await readTx(tx, a.id));

    const newKind = a.kind ?? row.kind;
    const set: [string, string, string | null][] = [];
    if (a.kind !== undefined && a.kind !== row.kind) {
      set.push(['kind', 'text', a.kind]);
      if (a.category === undefined) set.push(['category_id', 'uuid', null]);
    }
    if (a.amount !== undefined) set.push(['amount', 'bigint', String(a.amount)]);
    if (a.title !== undefined) set.push(['title', 'text', a.title || null]);
    if (a.note !== undefined) set.push(['note', 'text', a.note || null]);
    if (a.date !== undefined) set.push(['occurred_on', 'date', a.date]);
    if (a.time !== undefined) set.push(['occurred_time', 'time', a.time]);
    if (a.wallet !== undefined)
      set.push([
        'wallet_id',
        'uuid',
        choose(
          (await allWallets(tx)).filter((w) => !w.is_archived),
          a.wallet,
          'dompet',
        ).id,
      ]);
    if (a.category !== undefined)
      set.push([
        'category_id',
        'uuid',
        a.category === null
          ? null
          : choose(
              (await allCategories(tx)).filter((c) => c.kind === newKind),
              a.category,
              'kategori',
            ).id,
      ]);
    if (set.length > 0) {
      // updated_at diperiksa lagi di sini: pembacaan di atas tidak mengunci barisnya.
      const done = await tx.json(
        `update public.transactions set ${set.map(([c, t], i) => `${c} = $${i + 3}::text::${t}`).join(', ')}
          where id = $1::text::uuid and updated_at = $2::text::timestamptz returning to_jsonb(true) as r`,
        [a.id, a.updated_at, ...set.map(([, , v]) => v)],
      );
      if (done.length === 0) throw conflict(await readTx(tx, a.id));
    }
    return { data: { today, transaction: await readTx(tx, a.id) }, entityId: a.id };
  },
});

export const financeTools = [
  financeSummary,
  listTransactions,
  listWallets,
  addTransaction,
  updateTransaction,
];
