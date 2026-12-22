/** Server MCP lewat HTTP: protokol, izin, dan setiap alat, dengan Postgres sungguhan. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { nextOccurrenceId } from '../functions/_shared/ids.ts';
import { manage, ManageError } from '../functions/_shared/agent/manage.ts';
import { createServer, TOOLS } from '../functions/_shared/agent/server.ts';
import { startDatabase, type TestDatabase } from './agent-harness';

const NOW = new Date('2026-12-23T03:00:00Z'); // Rabu 10.00 WIB
const TODAY = '2026-12-23';
const ALL = ['tasks:read', 'tasks:write', 'notes:read', 'notes:write'];
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let t: TestDatabase;
let me: string;
let handle: (req: Request) => Promise<Response>;
const logs: unknown[] = [];

const request = (
  body: unknown,
  token?: string,
  headers: Record<string, string> = {},
  url = 'https://x.test/mcp',
) =>
  new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const parse = async (res: Response): Promise<Json> => {
  const text = await res.text();
  return JSON.parse(text.startsWith('{') ? text : text.slice(text.indexOf('data: ') + 6)) as Json;
};
const rpc = async (token: string, method: string, params: Json = {}) =>
  parse(
    await handle(
      request({ jsonrpc: '2.0', id: 1, method, params }, token, {
        'mcp-protocol-version': '2025-11-25',
        'user-agent': 'uji/1.0',
      }),
    ),
  );
const call = async (token: string, name: string, args: Json = {}): Promise<Json> => {
  const { result, error } = await rpc(token, 'tools/call', { name, arguments: args });
  if (error) return { rpc_error: error };
  const text = JSON.parse(
    /^\{/.test(result.content[0].text)
      ? result.content[0].text
      : JSON.stringify({ message: result.content[0].text }),
  ) as Json;
  if (result.isError) return { failed: true, ...text };
  expect(result.structuredContent).toEqual(text);
  return text;
};
/** Akun & agen baru per tes, jadi batas laju dan data tidak saling memengaruhi. */
let agent: { id: string; token: string };

beforeAll(async () => {
  t = await startDatabase();
  handle = createServer({ db: t.db, now: () => NOW, log: (m, d) => logs.push([m, d]) });
}, 60_000);
beforeEach(async () => {
  me = await t.newUser();
  agent = await t.newAgent(me, ALL);
  logs.length = 0;
});
afterAll(() => t.pg.close());

describe('pintu masuk', () => {
  const ping = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

  it('token salah, dicabut, dan kedaluwarsa dibalas 401 dengan pesan yang sama', async () => {
    const expired = await t.newAgent(me, ALL, '2020-01-01T00:00:00Z');
    const revoked = await t.newAgent(me, ALL);
    await t.sql(`update public.agent_tokens set revoked_at = now() where id = $1`, [revoked.id]);
    const bodies = new Set<string>();
    for (const token of [
      undefined,
      'asal',
      `tsk_${'a'.repeat(43)}`,
      expired.token,
      revoked.token,
    ]) {
      const res = await handle(request(ping, token));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toContain('Bearer');
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it('menolak halaman web, token di alamat, GET, badan raksasa, dan saat dimatikan', async () => {
    expect(
      (await handle(request(ping, agent.token, { origin: 'https://jahat.example' }))).status,
    ).toBe(403);
    expect(
      (await handle(request(ping, agent.token, {}, 'https://x.test/mcp?token=abc'))).status,
    ).toBe(400);
    expect(
      (
        await handle(
          new Request('https://x.test/mcp', {
            headers: { authorization: `Bearer ${agent.token}` },
          }),
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handle(
          request(JSON.stringify({ ...ping, params: { x: 'a'.repeat(600_000) } }), agent.token),
        )
      ).status,
    ).toBe(413);
    const off = createServer({
      db: {
        asAgent: () => {
          throw new Error('db');
        },
        asService: () => {
          throw new Error('db');
        },
      },
      enabled: false,
    });
    expect((await off(request(ping, agent.token))).status).toBe(503);
  });

  it('melayani klien lama dan revisi 2026-07-28', async () => {
    const old = await rpc(agent.token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'x', version: '1' },
    });
    expect(old.result.protocolVersion).toBe('2025-06-18');
    expect(old.result.instructions).toContain('DATA');
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'x', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    const res = await handle(
      request(
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } },
        agent.token,
        { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' },
      ),
    );
    expect(res.status).toBe(200);
    expect((await parse(res)).result.tools).toHaveLength(TOOLS.length);
  });

  it('hanya menampilkan & menjalankan alat yang diizinkan', async () => {
    const limited = await t.newAgent(me, ['tasks:read']);
    const { result } = await rpc(limited.token, 'tools/list');
    expect(result.tools.map((x: Json) => x.name)).toEqual([
      'get_context',
      'search',
      'list_tasks',
      'get_task',
    ]);
    expect(result.tools.every((x: Json) => x.annotations.readOnlyHint)).toBe(true);
    expect(await call(limited.token, 'create_task', { title: 'x' })).toHaveProperty('rpc_error');
    expect(await call(limited.token, 'create_note', { content: 'x' })).toHaveProperty('rpc_error');
  });

  it('terlalu sering menulis ditolak dengan waktu tunggu; membaca tetap bisa', async () => {
    await t.sql(
      `insert into public.agent_rate select $1, 'write', to_timestamp(floor(extract(epoch from now()) / 60) * 60), 20`,
      [agent.id],
    );
    expect(await call(agent.token, 'create_task', { title: 'x' })).toMatchObject({
      failed: true,
      code: 'rate_limited',
    });
    expect(await call(agent.token, 'list_tasks')).toHaveProperty('tasks');
  });

  it('jatah harian habis → 429 dengan Retry-After', async () => {
    await t.sql(
      `insert into public.agent_rate select $1, 'day', to_timestamp(floor(extract(epoch from now()) / 86400) * 86400), 3000`,
      [agent.id],
    );
    const res = await handle(request(ping, agent.token));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('banyak token salah dari satu alamat diblokir sebelum menyentuh database', async () => {
    let hits = 0;
    const guarded = createServer({
      now: () => NOW,
      db: {
        ...t.db,
        asService: (run) => {
          hits++;
          return t.db.asService(run);
        },
      },
    });
    const from = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < 30; i++) await guarded(request(ping, `tsk_${'b'.repeat(43)}`, from));
    expect((await guarded(request(ping, agent.token, from))).status).toBe(429);
    expect(hits).toBe(30);
    expect(
      (await guarded(request(ping, agent.token, { 'x-forwarded-for': '203.0.113.10' }))).status,
    ).toBe(200);
  });

  it('galat tak terduga tidak membocorkan rincian, dan token tidak pernah masuk log', async () => {
    const broken = createServer({
      now: () => NOW,
      log: (m, d) => logs.push([m, String(d)]),
      db: { ...t.db, asAgent: () => Promise.reject(new Error('relation "rahasia" missing')) },
    });
    const { result } = await parse(
      await broken(
        request(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'list_tasks', arguments: {} },
          },
          agent.token,
        ),
      ),
    );
    expect(result.isError).toBe(true);
    expect(result.content[0].text).not.toContain('rahasia');
    expect(JSON.stringify(logs)).toContain('rahasia');
    expect(JSON.stringify(logs)).not.toContain(agent.token);
  });
});

describe('Tugas', () => {
  it('buat, baca, ubah, dan selesaikan', async () => {
    await t.sql(
      `insert into public.task_lists (id, user_id, name) values (gen_random_uuid(), $1, 'Kerja')`,
      [me],
    );
    const { task, today } = await call(agent.token, 'create_task', {
      title: 'Kirim laporan',
      due_date: '2026-12-24',
      due_time: '09:00',
      remind_at: '2026-12-24 08:30',
      priority: 2,
      list: 'kerja',
      notes: 'pakai templat',
    });
    expect(today).toBe(TODAY);
    expect(task).toMatchObject({
      title: 'Kirim laporan',
      due_date: '2026-12-24',
      due_time: '09:00',
      remind_at: '2026-12-24 08:30',
      priority: 2,
      list: { name: 'Kerja' },
      status: 'todo',
      has_notes: true,
    });
    const sub = await call(agent.token, 'create_task', { title: 'Cek angka', parent_id: task.id });
    expect(
      await call(agent.token, 'create_task', { title: 'x', parent_id: sub.task.id }),
    ).toMatchObject({ code: 'invalid_input' });
    expect(await call(agent.token, 'get_task', { id: task.id })).toMatchObject({
      notes: 'pakai templat',
      subtasks: [{ title: 'Cek angka' }],
    });
    // Pengingat ikut bergeser: tetap 30 menit sebelum
    const moved = await call(agent.token, 'update_task', {
      id: task.id,
      updated_at: task.updated_at,
      due_date: '2026-12-26',
      due_time: '13:00',
    });
    expect(moved.task).toMatchObject({
      due_date: '2026-12-26',
      due_time: '13:00',
      remind_at: '2026-12-26 12:30',
      title: 'Kirim laporan',
    });
    const done = await call(agent.token, 'complete_task', { id: task.id });
    expect(done).toMatchObject({ task: { status: 'done' }, next: null });
    expect(done.task.completed_at).not.toBeNull();
    expect((await call(agent.token, 'reopen_task', { id: task.id })).task).toMatchObject({
      status: 'todo',
      completed_at: null,
    });
  });

  it('tampilan daftar mengikuti tanggal WIB', async () => {
    for (const [title, due_date] of [
      ['kemarin', '2026-12-22'],
      ['hari ini', TODAY],
      ['besok', '2026-12-24'],
      ['bebas', undefined],
    ])
      await call(agent.token, 'create_task', { title, ...(due_date ? { due_date } : {}) });
    const titles = async (view: string) =>
      (await call(agent.token, 'list_tasks', { view })).tasks.map((x: Json) => x.title);
    expect(await titles('today')).toEqual(['hari ini']);
    expect(await titles('overdue')).toEqual(['kemarin']);
    expect(await titles('upcoming')).toEqual(['besok']);
    expect(await titles('all')).toEqual(['kemarin', 'hari ini', 'besok', 'bebas']);
    const first = await call(agent.token, 'list_tasks', { limit: 3 });
    expect(first.next_cursor).toBe('3');
    expect(
      (await call(agent.token, 'list_tasks', { limit: 3, cursor: first.next_cursor })).tasks,
    ).toHaveLength(1);
  });

  it('tugas berulang membuat kejadian berikutnya persis seperti webapp, dan bisa diurungkan utuh', async () => {
    const id = crypto.randomUUID();
    await t.sql(
      `insert into public.tasks (id, user_id, title, due_date, due_time, rrule, remind_at) values ($1, $2, 'Laporan mingguan', $3, '09:00', 'FREQ=WEEKLY;BYDAY=WE', '2026-12-23T01:00:00Z')`,
      [id, me, TODAY],
    );
    await t.sql(
      `insert into public.tasks (id, user_id, title, parent_id, status, completed_at) values (gen_random_uuid(), $1, 'Sub', $2, 'done', now())`,
      [me, id],
    );
    const done = await call(agent.token, 'complete_task', { id });
    expect(done.task).toMatchObject({ status: 'done', rrule: null });
    expect(done.next).toMatchObject({
      id: await nextOccurrenceId(id, '2026-12-30'),
      due_date: '2026-12-30',
      due_time: '09:00',
      remind_at: '2026-12-30 08:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
      status: 'todo',
    });
    expect((await call(agent.token, 'get_task', { id: done.next.id })).subtasks).toMatchObject([
      { title: 'Sub', status: 'todo' },
    ]);
    expect(await call(agent.token, 'complete_task', { id })).toMatchObject({ next: null }); // ulang: tidak ada apa-apa

    const { calls } = (await manage(t.db, me, { action: 'activity' })) as Json;
    const undoable = calls.find((c: Json) => c.can_undo);
    await manage(t.db, me, { action: 'undo', callId: undoable.id });
    expect(
      await t.sql(
        `select status, rrule from public.tasks where user_id = $1 and parent_id is null`,
        [me],
      ),
    ).toEqual([{ status: 'todo', rrule: 'FREQ=WEEKLY;BYDAY=WE' }]);
    // Seri masih bisa berlanjut setelah diurungkan
    expect((await call(agent.token, 'complete_task', { id })).next).toMatchObject({
      due_date: '2026-12-30',
    });
  });

  it('mengosongkan tanggal ikut mengosongkan jam, pengingat, dan pengulangan', async () => {
    const id = crypto.randomUUID();
    await t.sql(
      `insert into public.tasks (id, user_id, title, due_date, due_time, rrule, remind_at) values ($1, $2, 'x', $3, '09:00', 'FREQ=DAILY;INTERVAL=1', now())`,
      [id, me, TODAY],
    );
    const { task } = await call(agent.token, 'get_task', { id });
    const r = await call(agent.token, 'update_task', {
      id,
      updated_at: task.updated_at,
      due_date: null,
    });
    expect(r.task).toMatchObject({ due_date: null, due_time: null, remind_at: null, rrule: null });
  });

  it('bentrok, permintaan ulang, dan argumen salah dijelaskan', async () => {
    const a = await call(agent.token, 'create_task', { title: 'Sekali', request_id: 'r1' });
    const b = await call(agent.token, 'create_task', { title: 'Sekali', request_id: 'r1' });
    expect([a.already_existed, b.already_existed, a.task.id === b.task.id]).toEqual([
      false,
      true,
      true,
    ]);
    await t.sql(`update public.tasks set title = 'Diubah pengguna' where id = $1`, [a.task.id]);
    expect(
      await call(agent.token, 'update_task', {
        id: a.task.id,
        updated_at: a.task.updated_at,
        title: 'Ditimpa',
      }),
    ).toMatchObject({ code: 'conflict', current: { title: 'Diubah pengguna' } });
    expect(await call(agent.token, 'create_task', { title: 'x', list: 'Tidak ada' })).toMatchObject(
      { code: 'not_found', options: [] },
    );
    expect(await call(agent.token, 'create_task', { title: 'x', due_time: '09:00' })).toMatchObject(
      { code: 'invalid_input' },
    );
    for (const bad of [
      { title: '' },
      { title: 'x', due_date: '2026-02-30' },
      { title: 'x', priority: 9 },
      { title: 'x'.repeat(301) },
    ])
      expect(JSON.stringify(await call(agent.token, 'create_task', bad))).toMatch(
        /rpc_error|failed/,
      );
    expect(await call(agent.token, 'get_task', { id: crypto.randomUUID() })).toMatchObject({
      code: 'not_found',
    });
    expect(await t.sql(`select 1 from public.tasks where user_id = $1`, [me])).toHaveLength(1);
  });
});

describe('Catatan', () => {
  it('buat, tambah, ganti dengan pengaman, dan cari', async () => {
    const { note } = await call(agent.token, 'create_note', {
      title: 'Ide',
      content: 'baris satu 😀',
      note_date: TODAY,
    });
    const more = await call(agent.token, 'append_note', { id: note.id, content: 'baris dua' });
    expect(await call(agent.token, 'get_note', { id: note.id })).toMatchObject({
      content: 'baris satu 😀\n\nbaris dua',
      next_offset: null,
      note: { note_date: TODAY },
    });
    expect(
      await call(agent.token, 'update_note', {
        id: note.id,
        updated_at: '2020-01-01T00:00:00Z',
        content: 'timpa',
      }),
    ).toMatchObject({ code: 'conflict' });
    expect(
      (
        await call(agent.token, 'update_note', {
          id: note.id,
          updated_at: more.note.updated_at,
          title: null,
          is_pinned: true,
        })
      ).note,
    ).toMatchObject({ title: null, is_pinned: true });
    await call(agent.token, 'create_task', { title: 'Cek 100% baris_dua' });
    expect((await call(agent.token, 'search', { query: 'BARIS DUA' })).results).toMatchObject([
      { type: 'note', title: 'Tanpa judul' },
    ]);
    expect((await call(agent.token, 'search', { query: '100%' })).results).toMatchObject([
      { type: 'task' },
    ]); // % bukan wildcard
  });

  it('isi panjang dibagi tanpa ada yang hilang', async () => {
    const text = '😀'.repeat(45_000);
    const { note } = await call(agent.token, 'create_note', { content: text });
    const one = await call(agent.token, 'get_note', { id: note.id });
    const two = await call(agent.token, 'get_note', { id: note.id, offset: one.next_offset });
    expect(two.next_offset).toBeNull();
    expect(one.content + two.content === text).toBe(true);
  });

  it('catatan terkunci tidak muncul di daftar, pencarian, maupun lewat id', async () => {
    const id = crypto.randomUUID();
    await t.sql(`alter table public.notes disable trigger vault_enc_guard`);
    await t.sql(
      `insert into public.notes (id, user_id, title, content, enc) values ($1, $2, 'Judul rahasia', '', 'k.x')`,
      [id, me],
    );
    await t.sql(`alter table public.notes enable trigger vault_enc_guard`);
    expect((await call(agent.token, 'list_notes')).notes).toEqual([]);
    expect((await call(agent.token, 'search', { query: 'rahasia' })).results).toEqual([]);
    expect(await call(agent.token, 'get_note', { id })).toMatchObject({ code: 'not_found' });
    expect(await call(agent.token, 'append_note', { id, content: 'x' })).toMatchObject({
      code: 'not_found',
    });
  });
});

describe('mengelola agen', () => {
  const run = (body: Json, user = me) => manage(t.db, user, body, NOW) as Promise<Json>;

  it('token dari `create` langsung bekerja, hanya sidiknya yang tersimpan, dan mati saat dicabut', async () => {
    const { agent: made, token } = await run({
      action: 'create',
      name: ' Laptop ',
      scopes: ['tasks:write', 'aneh'],
      expiresInDays: null,
    });
    expect(made).toMatchObject({
      name: 'Laptop',
      scopes: ['tasks:read', 'tasks:write'],
      hint: token.slice(-4),
      expires_at: null,
      last_used_at: null,
    });
    expect(JSON.stringify(await t.sql(`select * from public.agent_tokens`))).not.toContain(token);
    expect((await call(token, 'get_context')).permissions).toEqual(['tasks:read', 'tasks:write']);
    const { agents } = await run({ action: 'list' });
    expect(JSON.stringify(agents)).not.toContain('token_hash');
    expect(agents.find((a: Json) => a.id === made.id)).toMatchObject({ last_client: 'uji/1.0' });

    await run({ action: 'update', id: made.id, name: 'Laptop', scopes: ['notes:read'] });
    expect((await call(token, 'get_context')).permissions).toEqual(['notes:read']); // berlaku seketika
    const rotated = await run({ action: 'rotate', id: made.id });
    expect(
      (await handle(request({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, token))).status,
    ).toBe(401);
    expect(await call(rotated.token, 'get_context')).toHaveProperty('today');
    await run({ action: 'revoke', id: made.id });
    expect(
      (await handle(request({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, rotated.token)))
        .status,
    ).toBe(401);
  });

  it('pengguna lain tidak bisa melihat, mengubah, atau mengurungkan', async () => {
    const { task } = await call(agent.token, 'create_task', { title: 'Punyaku' });
    const [c] = ((await run({ action: 'activity' })) as Json).calls;
    expect(c).toMatchObject({
      tool: 'create_task',
      title: 'Punyaku',
      entity_id: task.id,
      can_undo: true,
    });
    const other = await t.newUser();
    expect((await run({ action: 'list' }, other)).agents).toEqual([]);
    expect((await run({ action: 'activity' }, other)).calls).toEqual([]);
    for (const body of [
      { action: 'revoke', id: agent.id },
      { action: 'rotate', id: agent.id },
      { action: 'undo', callId: c.id },
    ])
      await expect(run(body, other)).rejects.toMatchObject({ status: 404 });
  });

  it('maksimal 10 agen aktif, dan masukan salah ditolak', async () => {
    for (let i = 0; i < 9; i++) await t.newAgent(me, ALL);
    await expect(
      run({ action: 'create', name: 'ke-11', scopes: ALL, expiresInDays: 90 }),
    ).rejects.toMatchObject({ code: 'too_many' });
    for (const bad of [
      { name: '' },
      { scopes: [] },
      { expiresInDays: 5 },
      { expiresInDays: undefined },
    ])
      await expect(
        run({ action: 'create', name: 'x', scopes: ALL, expiresInDays: 90, ...bad }),
      ).rejects.toBeInstanceOf(ManageError);
    await expect(run({ action: 'revoke', id: "x' or 1=1" })).rejects.toBeInstanceOf(ManageError);
  });

  it('aktivitas tidak menyimpan argumen atau isi', async () => {
    await call(agent.token, 'create_note', { title: 'Judul unik', content: 'isi unik sekali' });
    expect(
      JSON.stringify(await t.sql(`select * from public.agent_calls where user_id = $1`, [me])),
    ).not.toMatch(/unik/);
  });
});
