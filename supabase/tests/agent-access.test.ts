/** Lapisan database: policy agen, pencatatan perubahan, dan Urungkan. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentClaims } from '../functions/_shared/agent/database.ts';
import { SCOPES } from '../functions/_shared/agent/scopes.ts';
import { startDatabase, type TestDatabase } from './agent-harness';

const ALL: string[] = [...SCOPES];
let t: TestDatabase;
let me: string;
let other: string;
let tokenId: string;

const claims = (scopes: readonly string[], callId: string = crypto.randomUUID()): AgentClaims => ({
  userId: me,
  tokenId,
  callId,
  scopes,
});
const as = <T>(scopes: readonly string[], sql: string, params: string[] = [], callId?: string) =>
  t.db.asAgent(claims(scopes, callId), (tx) => tx.json<T>(sql, params));
const count = async (scopes: readonly string[], table: string) =>
  (await as<number>(scopes, `select to_jsonb(count(*)::int) as r from public.${table}`))[0];
const note = async (user: string, title: string, content = 'isi') =>
  (
    await t.sql<{ id: string }>(
      `insert into public.notes (id, user_id, title, content) values (gen_random_uuid(), $1, $2, $3) returning id`,
      [user, title, content],
    )
  )[0]!.id;
const task = async (user: string, title: string) =>
  (
    await t.sql<{ id: string }>(
      `insert into public.tasks (id, user_id, title) values (gen_random_uuid(), $1, $2) returning id`,
      [user, title],
    )
  )[0]!.id;
/** Panggilan yang sudah tercatat, supaya bisa diurungkan. */
const logCall = (id: string) =>
  t.sql(
    `insert into public.agent_calls (id, user_id, token_id, tool, is_write, duration_ms) values ($1, $2, $3, 'uji', true, 1)`,
    [id, me, tokenId],
  );
const undo = async (call: string, user = me) =>
  (await t.sql<{ r: string }>(`select public.agent_undo($1, $2) as r`, [user, call]))[0]!.r;

beforeAll(async () => {
  t = await startDatabase();
  me = await t.newUser();
  other = await t.newUser();
  tokenId = (await t.newAgent(me, ALL)).id;
}, 60_000);
afterAll(() => t.pg.close());

describe('policy agen', () => {
  it('SETIAP tabel public punya empat policy agen restrictive (tabel baru tidak boleh terlewat)', async () => {
    const bad = await t.sql(
      `select c.relname, count(p.polname)::int as n from pg_class c
         left join pg_policy p on p.polrelid = c.oid and not p.polpermissive
              and p.polname in ('agent_select', 'agent_insert', 'agent_update', 'agent_delete')
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
          and c.relname not in ('agent_tokens', 'agent_calls', 'agent_changes', 'agent_rate')
        group by 1 having count(p.polname) <> 4`,
    );
    expect(bad).toEqual([]);
  });

  it('dengan SEMUA izin pun, hanya tabel ini yang terbaca, dan hanya ini yang bisa ditulis', async () => {
    const open = async (policy: string, column: string) =>
      (
        await t.sql<{ t: string }>(
          `select c.relname as t from pg_policy p join pg_class c on c.oid = p.polrelid
            where p.polname = $1 and pg_get_expr(p.${column}, p.polrelid) like '%agent_can%' order by 1`,
          [policy],
        )
      ).map((r) => r.t);
    expect(await open('agent_select', 'polqual')).toEqual([
      'attachments',
      'budgets',
      'categories',
      'code_projects',
      'habit_days',
      'habits',
      'journal_entries',
      'notes',
      'snippet_files',
      'snippets',
      'task_lists',
      'tasks',
      'temp_files',
      'transactions',
      'wallets',
    ]);
    const writable = [
      'code_projects',
      'habit_days',
      'journal_entries',
      'notes',
      'snippet_files',
      'snippets',
      'tasks',
      'transactions',
    ];
    expect(await open('agent_update', 'polqual')).toEqual(writable);
    expect(await open('agent_insert', 'polwithcheck')).toEqual(['attachments', ...writable]);
    expect(await open('agent_delete', 'polqual')).toEqual([]);
    // Dicoba sungguhan: tabel tertutup kosong walau akun baru sudah punya pengaturan bawaan.
    expect(await count(ALL, 'user_settings')).toBe(0);
    expect(await count(ALL, 'wallets')).toBe(2);
    expect(await count(['tasks:read', 'notes:read'], 'wallets')).toBe(0);
  });

  it('tiap izin hanya membuka bagiannya', async () => {
    await task(me, 'a');
    expect(await count(['tasks:read'], 'tasks')).toBeGreaterThan(0);
    expect(await count(['tasks:read'], 'notes')).toBe(0);
    expect(await count(['notes:read'], 'tasks')).toBe(0);
    expect(await count([], 'tasks')).toBe(0);
  });

  it('izin baca tidak bisa menulis', async () => {
    const id = await task(me, 'tetap');
    await expect(
      as(
        ['tasks:read'],
        `insert into public.tasks (id, title) values (gen_random_uuid(), 'x') returning to_jsonb(true) as r`,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await as(
        ['tasks:read'],
        `update public.tasks set title = 'x' where id = $1::text::uuid returning to_jsonb(true) as r`,
        [id],
      ),
    ).toEqual([]);
  });

  it('hapus selalu ditolak', async () => {
    const id = await task(me, 'jangan dihapus');
    expect(
      await as(
        ALL,
        `delete from public.tasks where id = $1::text::uuid returning to_jsonb(true) as r`,
        [id],
      ),
    ).toEqual([]);
    expect(await t.sql(`select 1 from public.tasks where id = $1`, [id])).toHaveLength(1);
  });

  it('data pengguna lain tidak terlihat, tidak bisa ditulis atas namanya', async () => {
    const id = await task(other, 'milik orang');
    expect(
      await as(ALL, `select to_jsonb(id) as r from public.tasks where id = $1::text::uuid`, [id]),
    ).toEqual([]);
    await expect(
      as(
        ALL,
        `insert into public.tasks (id, title, user_id) values (gen_random_uuid(), 'x', $1::text::uuid) returning to_jsonb(true) as r`,
        [other],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('catatan terkunci tidak terlihat sama sekali dan tidak bisa dikunci agen', async () => {
    const id = await note(me, 'Rahasia');
    await t.sql(`alter table public.notes disable trigger vault_enc_guard`);
    await t.sql(`update public.notes set enc = 'k.x', content = '' where id = $1`, [id]);
    expect(
      await as(ALL, `select to_jsonb(title) as r from public.notes where id = $1::text::uuid`, [
        id,
      ]),
    ).toEqual([]);
    const plain = await note(me, 'biasa');
    await expect(
      as(
        ALL,
        `update public.notes set enc = 'k.x', content = '' where id = $1::text::uuid returning to_jsonb(true) as r`,
        [plain],
      ),
    ).rejects.toThrow(/row-level security/);
    await t.sql(`alter table public.notes enable trigger vault_enc_guard`);
  });

  it('pengguna biasa tidak berubah: melihat semuanya, bisa menghapus, tidak tercatat', async () => {
    const id = await note(me, 'milikku');
    const jwt = JSON.stringify({ sub: me, role: 'authenticated', aal: 'aal2' });
    const got = await t.run('authenticated', jwt, async (tx) => {
      await tx.json(
        `update public.notes set title = 'baru' where id = $1::text::uuid returning to_jsonb(true) as r`,
        [id],
      );
      return [
        (await tx.json(`select to_jsonb(count(*)::int) as r from public.wallets`))[0],
        (
          await tx.json(
            `delete from public.notes where id = $1::text::uuid returning to_jsonb(title) as r`,
            [id],
          )
        )[0],
      ];
    });
    expect(got).toEqual([2, 'baru']);
    expect(await t.sql(`select 1 from public.agent_changes where entity_id = $1`, [id])).toEqual(
      [],
    );
  });

  it('koneksi tanpa ganti role (anon) dan pengguna biasa ditolak dari tabel & fungsi agen', async () => {
    for (const role of ['anon', 'authenticated'])
      for (const q of [
        `select to_jsonb(1) as r from public.agent_tokens`,
        `select to_jsonb(public.agent_undo(gen_random_uuid(), gen_random_uuid())) as r`,
        `select to_jsonb(a) as r from public.agent_authenticate('x', 'y') a`,
      ])
        await expect(
          t.run(role, '', (tx) => tx.json(q)),
          `${role}: ${q}`,
        ).rejects.toThrow(/permission denied/);
    await expect(
      t.run('anon', '', (tx) => tx.json(`select to_jsonb(1) as r from public.tasks`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('Urungkan', () => {
  it('perubahan dikembalikan utuh, lalu tidak bisa diurungkan dua kali', async () => {
    const id = await note(me, 'Asli', 'isi asli');
    const call = crypto.randomUUID();
    await as(
      ALL,
      `update public.notes set title = 'Ditimpa', content = '' where id = $1::text::uuid returning to_jsonb(true) as r`,
      [id],
      call,
    );
    await logCall(call);
    expect(await undo(call, other)).toBe('not_found');
    expect(await undo(call)).toBe('ok');
    expect(await t.sql(`select title, content from public.notes where id = $1`, [id])).toEqual([
      { title: 'Asli', content: 'isi asli' },
    ]);
    expect(await undo(call)).toBe('not_found');
  });

  it('ditolak bila pengguna sudah mengubahnya lagi', async () => {
    const id = await note(me, 'Asli');
    const call = crypto.randomUUID();
    await as(
      ALL,
      `update public.notes set title = 'Agen' where id = $1::text::uuid returning to_jsonb(true) as r`,
      [id],
      call,
    );
    await logCall(call);
    await t.sql(`update public.notes set title = 'Pengguna' where id = $1`, [id]);
    expect(await undo(call)).toBe('conflict');
    expect(await t.sql(`select title from public.notes where id = $1`, [id])).toEqual([
      { title: 'Pengguna' },
    ]);
  });

  it('yang dibuat agen pindah ke Sampah', async () => {
    const id = crypto.randomUUID();
    const call = crypto.randomUUID();
    await as(
      ALL,
      `insert into public.tasks (id, title) values ($1::text::uuid, 'baru') returning to_jsonb(true) as r`,
      [id],
      call,
    );
    await logCall(call);
    expect(await undo(call)).toBe('ok');
    expect(
      (
        await t.sql<{ d: Date | null }>(`select deleted_at as d from public.tasks where id = $1`, [
          id,
        ])
      )[0]!.d,
    ).not.toBeNull();
  });

  it('mengunci atau menghapus catatan membuang salinan isi lamanya', async () => {
    const id = await note(me, 'Akan dikunci', 'teks privat');
    await as(
      ALL,
      `update public.notes set content = 'x' where id = $1::text::uuid returning to_jsonb(true) as r`,
      [id],
    );
    const copies = () => t.sql(`select 1 from public.agent_changes where entity_id = $1`, [id]);
    expect(await copies()).toHaveLength(1);
    await t.sql(`alter table public.notes disable trigger vault_enc_guard`);
    await t.sql(`update public.notes set enc = 'k.x', content = '' where id = $1`, [id]);
    await t.sql(`alter table public.notes enable trigger vault_enc_guard`);
    expect(await copies()).toEqual([]);
    const gone = await note(me, 'Akan dihapus');
    await as(
      ALL,
      `update public.notes set content = 'x' where id = $1::text::uuid returning to_jsonb(true) as r`,
      [gone],
    );
    await t.sql(`delete from public.notes where id = $1`, [gone]);
    expect(await t.sql(`select 1 from public.agent_changes where entity_id = $1`, [gone])).toEqual(
      [],
    );
  });
});

describe('batas & pembersihan', () => {
  it('jatah habis mengembalikan detik tunggu, terpisah per jenis', async () => {
    const take = async (bucket: string) =>
      (
        await t.sql<{ r: number }>(`select public.agent_take($1, $2, 2, 3600) as r`, [
          tokenId,
          bucket,
        ])
      )[0]!.r;
    expect([await take('a'), await take('a')]).toEqual([0, 0]);
    expect(await take('a')).toBeGreaterThan(0);
    expect(await take('b')).toBe(0);
  });

  it('data lama dibuang sesuai janji: isi 7 hari, aktivitas 30 hari', async () => {
    const age = async (table: string, days: number) =>
      t.sql(`update public.${table} set created_at = now() - make_interval(days => $1)`, [days]);
    await as(
      ALL,
      `insert into public.notes (id, content) values (gen_random_uuid(), 'x') returning to_jsonb(true) as r`,
    );
    await logCall(crypto.randomUUID());
    await age('agent_changes', 6);
    await age('agent_calls', 29);
    await t.sql(`select public.agent_cleanup()`);
    const n = async (table: string) => (await t.sql(`select 1 from public.${table}`)).length;
    expect(await n('agent_changes')).toBeGreaterThan(0);
    expect(await n('agent_calls')).toBeGreaterThan(0);
    await age('agent_changes', 8);
    await age('agent_calls', 31);
    await t.sql(`select public.agent_cleanup()`);
    expect([await n('agent_changes'), await n('agent_calls')]).toEqual([0, 0]);
  });
});
