/** Tahap 2: Vault & Berkas sementara lewat server MCP, dengan Postgres sungguhan dan penyimpanan tiruan. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LANGUAGES } from '../functions/_shared/languages.ts';
import { manage } from '../functions/_shared/agent/manage.ts';
import { createServer } from '../functions/_shared/agent/server.ts';
import { storageKey } from '../functions/_shared/ids.ts';
import { APP, client, fakeStorage, type Handler, type Json } from './agent-client';
import { startDatabase, type TestDatabase } from './agent-harness';

let t: TestDatabase;
let me: string;
let handle: Handler;
let store: ReturnType<typeof fakeStorage>;
let token: string;
const { rpc, call } = client(() => handle);
const NOW = () => new Date();
const CODING = ['vault:read', 'vault:write', 'files:read', 'files:write'];

beforeAll(async () => {
  t = await startDatabase();
}, 60_000);
beforeEach(async () => {
  store = fakeStorage();
  handle = createServer({
    db: t.db,
    storage: store.storage,
    appOrigin: APP,
    now: NOW,
    log: (...x) => console.error(...x),
  });
  me = await t.newUser();
  token = (await t.newAgent(me, CODING)).token;
});
afterAll(() => t.pg.close());

const activity = async () =>
  ((await manage(t.db, me, { action: 'activity' })) as Json).calls as Json[];
const undoLast = async () => {
  const last = (await activity()).find((c) => c.can_undo)!;
  return manage(t.db, me, { action: 'undo', callId: last.id });
};

describe('Snippet', () => {
  const make = (
    files = [
      { name: 'deploy.sh', code: 'echo satu' },
      { name: 'app.ts', code: 'let a = 1' },
    ],
  ) => call(token, 'create_snippet', { title: 'Deploy', description: 'Skrip rilis', files });

  it('buat, baca, cari, dan ubah satu berkas tanpa menyentuh yang lain', async () => {
    const { snippet } = await make();
    expect(snippet).toMatchObject({
      title: 'Deploy',
      files: [
        { name: 'deploy.sh', language: 'bash' },
        { name: 'app.ts', language: 'typescript' },
      ],
    });
    // Cermin untuk klien lama ikut benar
    expect(
      await t.sql(`select language, code from public.snippets where id = $1`, [snippet.id]),
    ).toEqual([{ language: 'bash', code: 'echo satu' }]);
    const changed = await call(token, 'update_snippet', {
      id: snippet.id,
      updated_at: snippet.updated_at,
      files: [
        { name: 'app.ts', code: 'let a = 2' },
        { name: 'baru.py', code: 'pass' },
      ],
    });
    expect(changed.snippet.files.map((x: Json) => x.name)).toEqual([
      'deploy.sh',
      'app.ts',
      'baru.py',
    ]);
    const read = await call(token, 'get_snippet', { id: snippet.id });
    expect(read.code.map((x: Json) => x.code)).toEqual(['echo satu', 'let a = 2', 'pass']);
    const less = await call(token, 'update_snippet', {
      id: snippet.id,
      updated_at: read.snippet.updated_at,
      title: 'Rilis',
      remove_files: ['baru.py'],
    });
    expect(less.snippet).toMatchObject({
      title: 'Rilis',
      description: 'Skrip rilis',
      files: [{ name: 'deploy.sh' }, { name: 'app.ts' }],
    });
    expect((await call(token, 'search', { query: 'let a' })).results).toMatchObject([
      { type: 'snippet', title: 'Rilis', excerpt: 'app.ts: let a = 2' },
    ]);
    expect((await call(token, 'list_snippets', { language: 'typescript' })).snippets).toHaveLength(
      1,
    );
    expect((await call(token, 'list_snippets', { language: 'python' })).snippets).toHaveLength(0); // sudah dibuang
  });

  it('satu panggilan menghasilkan satu revisi isi, bukan satu per berkas', async () => {
    const { snippet } = await make();
    const n = async () =>
      (
        await t.sql(
          `select 1 from public.snippet_revisions where snippet_id = $1 and jsonb_array_length(snapshot -> 'files') > 0`,
          [snippet.id],
        )
      ).length;
    expect(await n()).toBe(1);
  });

  it('Urungkan: perubahan dikembalikan utuh, dan snippet baru ke Sampah dengan isi yang tetap bisa dipulihkan', async () => {
    const { snippet } = await make();
    await call(token, 'update_snippet', {
      id: snippet.id,
      updated_at: snippet.updated_at,
      title: 'X',
      files: [
        { name: 'app.ts', code: 'rusak' },
        { name: 'z.txt', code: 'z' },
      ],
      remove_files: ['deploy.sh'],
    });
    await undoLast();
    const back = await call(token, 'get_snippet', { id: snippet.id });
    expect(back.snippet).toMatchObject({
      title: 'Deploy',
      files: [{ name: 'deploy.sh' }, { name: 'app.ts' }],
    });
    expect(back.code.map((x: Json) => x.code)).toEqual(['echo satu', 'let a = 1']);

    const second = (
      await call(token, 'create_snippet', {
        title: 'Kedua',
        files: [{ name: 'a.txt', code: 'isi' }],
      })
    ).snippet;
    await undoLast();
    expect(await call(token, 'get_snippet', { id: second.id })).toMatchObject({
      code: 'not_found',
    });
    await t.sql(`update public.snippets set deleted_at = null where id = $1`, [second.id]); // Pulihkan dari Sampah
    expect((await call(token, 'get_snippet', { id: second.id })).code).toMatchObject([
      { code: 'isi' },
    ]);
  });

  it('snippet bertautan aktif tidak bisa diubah: isinya langsung terbaca publik', async () => {
    const { snippet } = await make();
    await t.sql(`select public.snippet_link_set($1, $2, 'public', 'rilis-ku', null)`, [
      me,
      snippet.id,
    ]);
    for (const change of [
      { title: 'Bocor' },
      { files: [{ name: 'app.ts', code: 'rahasia' }] },
      { files: [{ name: 'baru.txt', code: 'rahasia' }] },
      { remove_files: ['app.ts'] },
    ])
      expect(
        await call(token, 'update_snippet', {
          id: snippet.id,
          updated_at: snippet.updated_at,
          ...change,
        }),
      ).toMatchObject({ code: 'invalid_input', message: expect.stringContaining('tautan') });
    expect((await call(token, 'get_snippet', { id: snippet.id })).code).toMatchObject([
      { code: 'echo satu' },
      { code: 'let a = 1' },
    ]);
    // Pengguna sendiri tetap bisa
    const jwt = JSON.stringify({ sub: me, role: 'authenticated', aal: 'aal2' });
    expect(
      await t.run('authenticated', jwt, (tx) =>
        tx.json(
          `update public.snippets set title = 'Oleh pemilik' where id = $1::text::uuid returning to_jsonb(title) as r`,
          [snippet.id],
        ),
      ),
    ).toEqual(['Oleh pemilik']);
  });

  it('snippet lama tanpa baris berkas: terlihat, bisa diubah tanpa kehilangan kode, dan bisa diurungkan', async () => {
    // Id terkecil & terbesar: urutan Urungkan tidak boleh bergantung pada urutan id.
    for (const id of [
      '00000000-0000-4000-8000-0000000000a1',
      'ffffffff-ffff-4fff-8fff-ffffffffff01',
    ]) {
      await t.sql(
        `insert into public.snippets (id, user_id, title, language, code) values ($1, $2, 'Lama', 'python', 'print(1)')`,
        [id, me],
      );
      const read = await call(token, 'get_snippet', { id });
      expect(read).toMatchObject({
        snippet: { files: [{ name: 'snippet.py', language: 'python', length: 8 }] },
        code: [{ name: 'snippet.py', code: 'print(1)' }],
      });
      expect((await call(token, 'search', { query: 'print(1)' })).results).toHaveLength(1);
      const added = await call(token, 'update_snippet', {
        id,
        updated_at: read.snippet.updated_at,
        files: [{ name: 'dua.txt', code: 'dua' }],
      });
      expect(added.snippet.files.map((x: Json) => x.name)).toEqual(['snippet.py', 'dua.txt']);
      expect((await call(token, 'get_snippet', { id })).code.map((x: Json) => x.code)).toEqual([
        'print(1)',
        'dua',
      ]);
      await undoLast();
      expect(await t.sql(`select language, code from public.snippets where id = $1`, [id])).toEqual(
        [{ language: 'python', code: 'print(1)' }],
      );
      await t.sql(`delete from public.snippets where id = $1`, [id]);
    }
  });

  it('isi panjang diminta per berkas, tanpa kehilangan', async () => {
    const big = 'x'.repeat(45_000);
    const { snippet } = await make([
      { name: 'besar.txt', code: big },
      { name: 'kecil.txt', code: 'k' },
    ]);
    expect((await call(token, 'get_snippet', { id: snippet.id })).code).toMatchObject([
      { code: null },
      { code: null },
    ]);
    const one = (await call(token, 'get_snippet', { id: snippet.id, file: 'besar.txt' })).code[0];
    const two = (
      await call(token, 'get_snippet', {
        id: snippet.id,
        file: 'besar.txt',
        offset: one.next_offset,
      })
    ).code[0];
    expect(one.code + two.code === big && two.next_offset === null).toBe(true);
  });

  it('masukan salah ditolak dan tidak menyisakan apa pun', async () => {
    const { snippet } = await make();
    const edit = (x: Json) =>
      call(token, 'update_snippet', { id: snippet.id, updated_at: snippet.updated_at, ...x });
    expect(await edit({ updated_at: '2020-01-01T00:00:00Z', title: 'x' })).toMatchObject({
      code: 'conflict',
    });
    expect(await edit({ remove_files: ['deploy.sh', 'app.ts'] })).toMatchObject({
      code: 'invalid_input',
    });
    expect(await edit({ remove_files: ['tidak-ada'] })).toMatchObject({
      code: 'not_found',
      options: ['deploy.sh', 'app.ts'],
    });
    expect(
      await edit({ files: [{ name: 'app.ts', code: 'x' }], remove_files: ['app.ts'] }),
    ).toMatchObject({ code: 'invalid_input' });
    expect(
      await edit({ files: Array.from({ length: 19 }, (_, i) => ({ name: `${i}.txt`, code: '' })) }),
    ).toMatchObject({ code: 'invalid_input' });
    for (const files of [
      [],
      [{ name: '../x', code: '' }],
      [
        { name: 'a', code: '' },
        { name: 'a', code: '' },
      ],
      [{ name: 'a', code: '', language: 'klingon' }],
    ])
      expect(await call(token, 'create_snippet', { title: 'x', files })).toHaveProperty('failed');
    expect((await call(token, 'get_snippet', { id: snippet.id })).snippet.updated_at).toBe(
      snippet.updated_at,
    );
    expect(await t.sql(`select 1 from public.snippets where user_id = $1`, [me])).toHaveLength(1);
  });

  it('setiap bahasa yang ditawarkan muat di aturan database', () => {
    expect(LANGUAGES.every((l) => l.value.length >= 1 && l.value.length <= 40)).toBe(true);
  });
});

describe('Project', () => {
  const upload = async (args: Json = {}) => {
    const started = await call(token, 'start_version_upload', {
      project: 'Taskify',
      file_name: 'rilis.zip',
      size_bytes: 1234,
    });
    const finish = (extra: Json = {}) =>
      call(token, 'finish_version_upload', {
        project: 'taskify',
        version_id: started.version_id,
        file_name: 'rilis.zip',
        label: 'v1.2.0',
        ...args,
        ...extra,
      });
    const key = storageKey(me, started.version_id, 'rilis.zip');
    return { started, finish, key };
  };

  it('versi baru baru tercatat setelah zip benar-benar sampai', async () => {
    await call(token, 'create_project', { name: 'Taskify', repo_url: 'https://github.com/x/y' });
    const { started, finish, key } = await upload();
    expect(store.signed).toEqual([{ method: 'PUT', key, size: 1234, ttl: 900 }]);
    expect(started.upload_command).toContain(started.upload_url);
    expect(await finish()).toMatchObject({ code: 'not_uploaded' });
    expect(await t.sql(`select 1 from public.attachments where user_id = $1`, [me])).toEqual([]); // tidak ada entri rusak
    store.objects.set(key, { size: 1234, etag: '"e"' });
    const done = await finish({ note: 'Perbaikan' });
    expect(done.version).toEqual({
      id: started.version_id,
      label: 'v1.2.0',
      file_name: 'rilis.zip',
      size_bytes: 1234,
      note: 'Perbaikan',
      created_at: expect.any(String),
    });
    expect((await finish()).version.id).toBe(started.version_id); // ulang: tidak dobel
    const { project, versions } = await call(token, 'get_project', { project: 'TASKIFY' });
    expect(project).toMatchObject({ version_count: 1, latest_version: { label: 'v1.2.0' } });
    expect(versions).toHaveLength(1);
    const link = await call(token, 'get_version_download', { version_id: started.version_id });
    expect(link.download_url).toContain(key);
    expect(JSON.stringify([done, versions, link.version])).not.toContain('storage_key');
    expect(
      await t.sql(
        `select status, mime_type, entity_type from public.attachments where user_id = $1`,
        [me],
      ),
    ).toEqual([{ status: 'uploaded', mime_type: 'application/zip', entity_type: 'code_project' }]);
  });

  it('nama berkas berbahaya dan ukuran berlebih ditolak', async () => {
    await call(token, 'create_project', { name: 'Taskify' });
    for (const bad of [
      { file_name: 'a/b.zip' },
      { file_name: '..zip' },
      { file_name: 'a..zip' },
      { file_name: 'a.exe' },
      { file_name: 'a\n.zip' },
      { size_bytes: 104_857_601 },
      { size_bytes: 0 },
    ])
      expect(
        await call(token, 'start_version_upload', {
          project: 'Taskify',
          file_name: 'a.zip',
          size_bytes: 1,
          ...bad,
        }),
        JSON.stringify(bad),
      ).toHaveProperty('failed');
    expect(store.signed).toEqual([]);
    expect(
      await call(token, 'start_version_upload', {
        project: 'Lain',
        file_name: 'a.zip',
        size_bytes: 1,
      }),
    ).toMatchObject({ code: 'not_found' });
    for (const repo_url of ['javascript:alert(1)', 'bukan-url'])
      expect(await call(token, 'create_project', { name: 'x', repo_url })).toHaveProperty('failed');
  });

  it('lampiran di luar project tidak terlihat, dan versi yang ada tidak bisa diubah', async () => {
    const { project } = await call(token, 'create_project', { name: 'Taskify' });
    const add = async (type: string, entity: string) => {
      const id = crypto.randomUUID() as string;
      await t.sql(
        `insert into public.attachments (id, user_id, entity_type, entity_id, storage_key, file_name, size_bytes, status) values ($1::uuid, $2::uuid, $3, $4, $2::text || '/' || $1::text || '/x', 'x', 1, 'uploaded')`,
        [id, me, type, entity],
      );
      return id;
    };
    const receipt = await add('transaction', crypto.randomUUID());
    const mine = await add('code_project', project.id);
    expect(await call(token, 'get_version_download', { version_id: receipt })).toMatchObject({
      code: 'not_found',
    });
    const claims = {
      userId: me,
      tokenId: crypto.randomUUID() as string,
      callId: crypto.randomUUID() as string,
      scopes: CODING,
    };
    const as = (sql: string, p: string[]) => t.db.asAgent(claims, (tx) => tx.json(sql, p));
    expect(await as(`select to_jsonb(id) as r from public.attachments`, [])).toEqual([mine]);
    expect(
      await as(
        `update public.attachments set file_name = 'y' where id = $1::text::uuid returning to_jsonb(1) as r`,
        [mine],
      ),
    ).toEqual([]);
    await expect(
      as(
        `insert into public.attachments (id, entity_type, entity_id, storage_key, file_name, size_bytes, status) values ($1::text::uuid, 'transaction', $1::text::uuid, $2::text || '/' || $1::text || '/x', 'x', 1, 'uploaded') returning to_jsonb(1) as r`,
        [crypto.randomUUID(), me],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('nama project ganda dijelaskan', async () => {
    await call(token, 'create_project', { name: 'Sama' });
    await call(token, 'create_project', { name: 'sama' });
    expect(await call(token, 'get_project', { project: 'Sama' })).toMatchObject({
      code: 'ambiguous',
      options: [{}, {}],
    });
  });
});

describe('Berkas sementara', () => {
  const upload = async (who = token, args: Json = {}) => {
    const started = await call(who, 'start_file_upload', {
      name: 'hasil.apk',
      size_bytes: 10,
      ...args,
    });
    store.objects.set(`temp/${started.file_id}`, { size: 10, etag: '"e"' });
    return (await call(who, 'finish_file_upload', { file_id: started.file_id })).file;
  };

  it('yang diunggah agen privat, berlaku 1 hari, dan tidak bisa dibuka lewat tautan publik', async () => {
    const started = await call(token, 'start_file_upload', { name: 'a/b\n.apk', size_bytes: 10 });
    expect(await call(token, 'finish_file_upload', { file_id: started.file_id })).toMatchObject({
      code: 'not_uploaded',
    });
    store.objects.set(`temp/${started.file_id}`, { size: 9, etag: null });
    expect(await call(token, 'finish_file_upload', { file_id: started.file_id })).toMatchObject({
      code: 'invalid_input',
    });
    const file = await upload();
    expect(file).toMatchObject({
      name: 'hasil.apk',
      ready: true,
      is_public: false,
      public_url: null,
    });
    const hours = (Date.parse(file.expires_at) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
    const [{ share_token }] = (await t.sql<{ share_token: string }>(
      `select share_token from public.temp_files where id = $1`,
      [file.id],
    )) as [{ share_token: string }];
    expect(await t.sql(`select * from public.temp_file_resolve($1, false)`, [share_token])).toEqual(
      [],
    );
    expect(JSON.stringify(await call(token, 'list_files'))).not.toContain(share_token);
    expect((await call(token, 'get_file_link', { file_id: file.id })).download_url).toContain(
      `temp/${file.id}`,
    );
  });

  it('membagikan butuh izin tersendiri, di server maupun di database', async () => {
    const file = await upload();
    expect((await rpc(token, 'tools/list')).result.tools.map((x: Json) => x.name)).not.toContain(
      'share_file',
    );
    expect(await call(token, 'share_file', { file_id: file.id })).toHaveProperty('rpc_error');
    const claims = {
      userId: me,
      tokenId: crypto.randomUUID() as string,
      callId: crypto.randomUUID() as string,
      scopes: CODING,
    };
    const direct = (sql: string) => t.db.asAgent(claims, (tx) => tx.json(sql, [file.id]));
    await expect(
      direct(
        `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, null, true, false, null, null)`,
      ),
    ).rejects.toThrow(/files:share/);
    await expect(
      direct(
        `update public.temp_files set is_public = true where id = $1::text::uuid returning to_jsonb(1) as r`,
      ),
    ).rejects.toThrow(/permission denied/);

    const sharer = (await t.newAgent(me, ['files:share'])).token;
    const before = (
      await t.sql<{ s: string }>(`select share_token as s from public.temp_files where id = $1`, [
        file.id,
      ])
    )[0]!.s;
    const shared = (await call(sharer, 'share_file', { file_id: file.id })).file;
    expect(shared.public_url).toMatch(/^https:\/\/taskify\.test\/unduh\/[A-Za-z0-9_-]{43}$/);
    expect(shared.public_url).not.toContain(before); // tautan lama tidak ikut hidup
    expect((await call(sharer, 'share_file', { file_id: file.id })).file.public_url).toBe(
      shared.public_url,
    );
    // Tanpa izin berbagi: boleh menutup, tidak boleh memperpanjang yang publik
    expect(await call(token, 'update_file', { file_id: file.id, expires: 'never' })).toMatchObject({
      code: 'invalid_input',
    });
    await expect(
      direct(
        `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, null, null, true, null, null)`,
      ),
    ).rejects.toThrow(/files:share/);
    expect(
      (
        await call(token, 'update_file', {
          file_id: file.id,
          make_private: true,
          expires: '7d',
          name: 'baru.apk',
        })
      ).file,
    ).toMatchObject({ is_public: false, public_url: null, name: 'baru.apk' });
  });

  it('kuota akun berlaku, dan kedaluwarsa tidak bisa dihidupkan', async () => {
    await upload(token, { size_bytes: 10 });
    expect(
      await call(token, 'start_file_upload', { name: 'x', size_bytes: 1024 ** 3 }),
    ).toMatchObject({ code: 'quota_full' });
    const { files, used_bytes, quota_bytes } = await call(token, 'list_files');
    expect([files.length, used_bytes, quota_bytes]).toEqual([1, 10, 1024 ** 3]);
    await t.sql(
      `update public.temp_files set expires_at = now() - interval '1 minute' where user_id = $1`,
      [me],
    );
    expect(await call(token, 'update_file', { file_id: files[0].id, expires: '7d' })).toMatchObject(
      { code: 'not_found' },
    );
    expect((await call(token, 'list_files')).files).toEqual([]);
  });

  it('fungsi agent_private menolak sesi pengguna biasa, dan berkas orang lain tidak terjangkau', async () => {
    const file = await upload();
    const jwt = JSON.stringify({ sub: me, role: 'authenticated', aal: 'aal2' });
    await expect(
      t.run('authenticated', jwt, (tx) =>
        tx.json(
          `select to_jsonb(true) as r from agent_private.file_update($1::text::uuid, null, true, false, null, null)`,
          [file.id],
        ),
      ),
    ).rejects.toThrow(/Butuh izin/);
    await expect(
      t.run('anon', '', (tx) =>
        tx.json(
          `select to_jsonb(true) as r from agent_private.file_complete($1::text::uuid, null)`,
          [file.id],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    const other = (await t.newAgent(await t.newUser(), ['files:share', 'vault:write'])).token;
    for (const [tool, args] of [
      ['get_file_link', {}],
      ['share_file', {}],
      ['update_file', { name: 'x' }],
      ['finish_file_upload', {}],
    ] as const)
      expect(await call(other, tool, { file_id: file.id, ...args })).toMatchObject({
        code: 'not_found',
      });
  });

  it('jatah unggah terpisah dari menulis', async () => {
    const [{ id }] = (await t.sql<{ id: string }>(
      `select id from public.agent_tokens where user_id = $1`,
      [me],
    )) as [{ id: string }];
    await t.sql(
      `insert into public.agent_rate select $1, 'upload', to_timestamp(floor(extract(epoch from now()) / 3600) * 3600), 20`,
      [id],
    );
    expect(await call(token, 'start_file_upload', { name: 'x', size_bytes: 1 })).toMatchObject({
      code: 'rate_limited',
    });
    expect(await call(token, 'create_project', { name: 'Masih bisa' })).toHaveProperty('project');
  });
});

it('aktivitas menyebut nama item Vault & Berkas', async () => {
  await call(token, 'create_snippet', { title: 'Potongan', files: [{ name: 'a.txt', code: 'a' }] });
  await call(token, 'create_project', { name: 'Proyek' });
  await call(token, 'start_file_upload', { name: 'berkas.bin', size_bytes: 1 });
  expect((await activity()).map((c) => [c.tool, c.title, c.can_undo])).toEqual([
    ['start_file_upload', 'berkas.bin', false],
    ['create_project', 'Proyek', true],
    ['create_snippet', 'Potongan', true],
  ]);
});
