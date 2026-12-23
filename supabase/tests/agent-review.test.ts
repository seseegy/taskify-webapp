/** Regresi dari review tahap 1–3. Setiap tes gagal pada kode sebelum 20261223000500. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { manage } from '../functions/_shared/agent/manage.ts';
import { SCOPES } from '../functions/_shared/agent/scopes.ts';
import { createServer } from '../functions/_shared/agent/server.ts';
import { APP, client, fakeStorage, type Handler, type Json } from './agent-client';
import { startDatabase, type TestDatabase } from './agent-harness';

let now = new Date('2026-12-23T03:00:00Z');
const TODAY = '2026-12-23';
let t: TestDatabase;
let me: string;
let token: string;
let handle: Handler;
const store = fakeStorage();
const { call } = client(() => handle);

beforeAll(async () => {
  t = await startDatabase();
  handle = createServer({
    db: t.db,
    storage: store.storage,
    appOrigin: APP,
    now: () => now,
    log: (...x) => console.error(...x),
  });
}, 60_000);
beforeEach(async () => {
  now = new Date('2026-12-23T03:00:00Z');
  me = await t.newUser();
  token = (await t.newAgent(me, [...SCOPES])).token;
});
afterAll(() => t.pg.close());

const id = () => crypto.randomUUID() as string;
const undoLast = async () => {
  const { calls } = (await manage(t.db, me, { action: 'activity' })) as Json;
  return manage(t.db, me, { action: 'undo', callId: calls.find((c: Json) => c.can_undo).id });
};
const subtask = (parent: string, title = 'Punya pengguna') =>
  t.sql(
    `insert into public.tasks (id, user_id, title, parent_id) values (gen_random_uuid(), $1, $2, $3)`,
    [me, title, parent],
  );

describe('Urungkan tidak pernah membuang tambahan pengguna', () => {
  const recurring = async () => {
    const { task } = await call(token, 'create_task', { title: 'Siram', due_date: TODAY });
    await t.sql(`update public.tasks set rrule = 'FREQ=DAILY' where id = $1`, [task.id]);
    return (await call(token, 'complete_task', { id: task.id })).next as Json;
  };
  it('kejadian berikutnya yang sudah diberi subtugas atau label tidak dihapus', async () => {
    const next = await recurring();
    await subtask(next.id);
    await expect(undoLast()).rejects.toThrow(/tidak bisa diurungkan/);
    expect(
      await t.sql(`select 1 from public.tasks where title = 'Punya pengguna' and user_id = $1`, [
        me,
      ]),
    ).toHaveLength(1);
    await t.sql(`delete from public.tasks where title = 'Punya pengguna' and user_id = $1`, [me]);
    const tag = id();
    await t.sql(`insert into public.tags (id, user_id, name) values ($1, $2, 'rumah')`, [tag, me]);
    await t.sql(
      `insert into public.taggings (id, user_id, tag_id, entity_type, entity_id) values (gen_random_uuid(), $1, $2, 'task', $3)`,
      [me, tag, next.id],
    );
    await expect(undoLast()).rejects.toThrow(/tidak bisa diurungkan/);
    await t.sql(`delete from public.taggings where user_id = $1`, [me]);
    await undoLast();
    expect(await t.sql(`select 1 from public.tasks where id = $1`, [next.id])).toEqual([]);
  });
  it('tugas baru yang sudah diberi subtugas tidak masuk Sampah sendirian', async () => {
    const { task } = await call(token, 'create_task', { title: 'Belanja' });
    await subtask(task.id);
    await expect(undoLast()).rejects.toThrow(/tidak bisa diurungkan/);
    expect(await t.sql(`select deleted_at from public.tasks where id = $1`, [task.id])).toEqual([
      { deleted_at: null },
    ]);
  });
});

it('tugas yang dibatalkan tidak diselesaikan, dan serinya tidak hidup lagi', async () => {
  const { task } = await call(token, 'create_task', { title: 'Langganan', due_date: TODAY });
  await t.sql(`update public.tasks set rrule = 'FREQ=DAILY', status = 'cancelled' where id = $1`, [
    task.id,
  ]);
  expect(await call(token, 'complete_task', { id: task.id })).toMatchObject({
    code: 'invalid_input',
  });
  expect(await t.sql(`select status from public.tasks where user_id = $1`, [me])).toEqual([
    { status: 'cancelled' },
  ]);
});

it('kumpulan perintah dalam satu permintaan: hanya yang pertama dijalankan', async () => {
  const body = Array.from({ length: 5 }, (_, i) => ({
    jsonrpc: '2.0',
    id: i,
    method: 'tools/call',
    params: { name: 'create_task', arguments: { title: `T${i}` } },
  }));
  const res = await handle(
    new Request('https://x.test/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(body),
    }),
  );
  await res.text();
  expect(
    (await t.sql(`select 1 from public.tasks where user_id = $1`, [me])).length,
  ).toBeLessThanOrEqual(1);
  expect(
    (await t.sql(`select 1 from public.agent_calls where user_id = $1`, [me])).length,
  ).toBeLessThanOrEqual(1);
});

it('memperpanjang token yang sudah berakhir ikut batas 10 agen', async () => {
  const old = await t.newAgent(me, ['tasks:read']);
  const [row] = await t.sql<{ id: string }>(
    `select id from public.agent_tokens where user_id = $1 order by created_at desc, id limit 1`,
    [me],
  );
  const target = (old as Json).tokenId ?? (old as Json).id ?? row!.id;
  await t.sql(
    `update public.agent_tokens set expires_at = now() - interval '1 day' where id = $1`,
    [target],
  );
  for (let i = 0; i < 9; i++) await t.newAgent(me, ['tasks:read']);
  await expect(
    manage(t.db, me, { action: 'extend', id: target, expiresInDays: 30 }),
  ).rejects.toThrow(/10 agen/);
  await t.sql(
    `update public.agent_tokens set revoked_at = now() where user_id = $1 and id = (select id from public.agent_tokens where user_id = $1 and id <> $2 limit 1)`,
    [me, target],
  );
  await manage(t.db, me, { action: 'extend', id: target, expiresInDays: 30 });
});

describe('Berkas', () => {
  const file = async (expires: string | null) => {
    const f = id();
    await t.sql(
      `insert into public.temp_files (id, user_id, storage_key, file_name, mime_type, size_bytes, status, is_public, share_token, expires_at, etag)
       values ($1::text::uuid, $2, 'temp/' || $1::text, 'a.txt', 'text/plain', 3, 'ready', false, $3, $4, 'asli')`,
      [f, me, `${f}${f}`.slice(0, 43), expires],
    );
    return f;
  };
  it('masa berlaku hanya bisa diperpanjang, di server maupun di database', async () => {
    const forever = await file(null);
    const soon = await file(new Date(Date.now() + 2 * 86_400_000).toISOString());
    now = new Date();
    for (const f of [forever, soon])
      expect(await call(token, 'update_file', { file_id: f, expires: '1h' })).toMatchObject({
        code: 'invalid_input',
      });
    expect(await call(token, 'update_file', { file_id: forever, name: 'b.txt' })).toMatchObject({
      file: { name: 'b.txt', expires_at: null },
    });
    expect(
      (await call(token, 'update_file', { file_id: soon, expires: '7d' })).file.expires_at,
    ).toBeTruthy();
    const claims = { userId: me, tokenId: id(), callId: id(), scopes: [...SCOPES] };
    await expect(
      t.db.asAgent(claims, (tx) =>
        tx.json(
          `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, null, null, true, now() + interval '1 hour', null)`,
          [forever],
        ),
      ),
    ).rejects.toThrow(/diperpanjang/);
  });
  it('alamat khusus lama tidak hidup lagi saat dibagikan ulang', async () => {
    const f = await file(null);
    await t.sql(`update public.temp_files set slug = 'laporan-lama' where id = $1`, [f]);
    const { file: shared } = await call(token, 'share_file', { file_id: f });
    expect(shared.public_url).not.toContain('laporan-lama');
    expect(await t.sql(`select slug from public.temp_files where id = $1`, [f])).toEqual([
      { slug: null },
    ]);
  });
  it('isi yang hilang atau berubah tidak diberi tautan', async () => {
    expect(await call(token, 'get_file_link', { file_id: await file(null) })).toMatchObject({
      code: 'not_found',
    });
  });
  it('perintah unggah tidak bisa menimpa', async () => {
    const { upload_command } = await call(token, 'start_file_upload', { name: 'a', size_bytes: 1 });
    expect(upload_command).toContain('If-None-Match: *');
  });
});

describe('Vault', () => {
  it('bahasa pilihan pengguna tetap saat hanya kodenya yang diubah', async () => {
    const { snippet: s } = await call(token, 'create_snippet', {
      title: 'CI',
      files: [{ name: 'Jenkinsfile', code: 'a', language: 'java' }],
    });
    const { snippet: b } = await call(token, 'update_snippet', {
      id: s.id,
      updated_at: s.updated_at,
      files: [
        { name: 'Jenkinsfile', code: 'b' },
        { name: 'x.py', code: 'c' },
      ],
    });
    expect(b.files.map((x: Json) => x.language)).toEqual(['java', 'python']);
  });
  it('versi project yang ada di Sampah tidak bisa diunduh', async () => {
    const [p, v] = [id(), id()];
    await t.sql(`insert into public.code_projects (id, user_id, name) values ($1, $2, 'P')`, [
      p,
      me,
    ]);
    await t.sql(
      `insert into public.attachments (id, user_id, entity_type, entity_id, storage_key, file_name, mime_type, size_bytes, status) values ($1, $2, 'code_project', $3, $4, 'a.zip', 'application/zip', 1, 'uploaded')`,
      [v, me, p, `${me}/${v}/a.zip`],
    );
    expect(await call(token, 'get_version_download', { version_id: v })).toHaveProperty(
      'download_url',
    );
    await t.sql(`update public.code_projects set deleted_at = now() where id = $1`, [p]);
    expect(await call(token, 'get_version_download', { version_id: v })).toMatchObject({
      code: 'not_found',
    });
  });
});

describe('Kebiasaan', () => {
  const habit = async (metric: string, goal: string, target: number) => {
    const h = id();
    await t.sql(
      `insert into public.habits (id, user_id, name, metric, goal, target, created_at) values ($1, $2, $3, $3, $4, $5, '2026-12-01')`,
      [h, me, metric, goal, target],
    );
    return h;
  };
  const day = (
    h: string,
    d: string,
    value: number,
    device = 'hp-a',
    key = id(),
    at = '2026-12-22T00:00:00Z',
  ) =>
    t.sql(
      `insert into public.habit_days (id, user_id, habit_id, day, device, value, updated_at) values ($1, $2, $3, $4, $5, $6, $7)`,
      [key, me, h, d, device, value, at],
    );

  it('malam berganti hari jam 04.00', async () => {
    const h = await habit('night', 'max', 15);
    await day(h, '2026-12-21', 0);
    await day(h, '2026-12-22', 0);
    now = new Date('2026-12-22T18:00:00Z'); // 01.00 WIB tanggal 23
    expect((await call(token, 'list_habits')).habits[0]).toMatchObject({
      today: { day: '2026-12-22', status: 'pending' },
      streak: 1,
    });
    now = new Date('2026-12-22T21:00:00Z'); // 04.00 WIB
    expect((await call(token, 'list_habits')).habits[0]).toMatchObject({
      today: { day: '2026-12-23' },
      streak: 2,
    });
  });
  it('baris kembar: urungkan mengembalikan angka yang tadinya tampil', async () => {
    const h = await habit('manual', 'min', 1);
    await day(
      h,
      TODAY,
      1,
      'manual',
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
      '2026-12-23T00:00:00Z',
    );
    await day(
      h,
      TODAY,
      3,
      'manual',
      '00000000-0000-4000-8000-000000000001',
      '2026-12-23T01:00:00Z',
    );
    const shown = async () => (await call(token, 'list_habits')).habits[0].today.value;
    expect(await shown()).toBe(3);
    await call(token, 'tick_habit', { habit: h, value: 5 });
    expect(await shown()).toBe(5);
    await undoLast();
    expect(await shown()).toBe(3);
  });
  it('spasi khusus memisahkan kata', async () => {
    await habit('words', 'min', 1);
    await t.sql(
      `insert into public.journal_entries (id, user_id, entry_date, content) values (gen_random_uuid(), $1, $2, $3)`,
      [me, TODAY, 'satu\u00a0dua\u202ftiga\u3000empat'],
    );
    expect((await call(token, 'list_habits')).habits[0].today.value).toBe(4);
  });
});
