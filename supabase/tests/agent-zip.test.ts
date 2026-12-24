/** Tahap 5: membaca isi zip lewat potongan. Zip-nya dibuat JSZip, lalu sebagian dirusak dengan sengaja. */
import JSZip from 'jszip';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../functions/_shared/agent/server.ts';
import {
  listZip,
  MAX_DIRECTORY_BYTES,
  MAX_FILE_BYTES,
  readZipText,
  type RangeReader,
} from '../functions/_shared/agent/zip.ts';
import { APP, client, fakeStorage, type Handler, type Json } from './agent-client';
import { startDatabase, type TestDatabase } from './agent-harness';

const build = (files: Record<string, string | Uint8Array>, options: Json = {}) => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', ...options });
};
const reader =
  (bytes: Uint8Array): RangeReader =>
  (start, length) => {
    const part = bytes.slice(start, start + length);
    return start >= 0 && part.length === length
      ? Promise.resolve(part)
      : Promise.reject(new Error(`di luar berkas: ${start}+${length}`));
  };
const list = (b: Uint8Array) => listZip(reader(b), b.length);
const text = async (b: Uint8Array, path: string) => {
  const file = (await list(b)).find((x) => x.path === path);
  if (!file) throw new Error('zip rusak: namanya berubah');
  return readZipText(reader(b), b.length, file);
};
/** Ubah angka 32-bit pada setiap entri daftar isi. */
const patch = (b: Uint8Array, at: number, value: number, size: 2 | 4 = 4) => {
  const out = b.slice();
  const d = new DataView(out.buffer);
  for (let i = 0; i < out.length - 4; i++)
    if (d.getUint32(i, true) === 0x02014b50) {
      if (size === 4) d.setUint32(i + at, value, true);
      else d.setUint16(i + at, value, true);
    }
  return out;
};

describe('pembaca zip', () => {
  it('daftar dan isi, terkompresi maupun tidak, dengan nama non-ASCII', async () => {
    const files = {
      'app/src/a.ts': 'const a = 1;\n'.repeat(500),
      'app/catatan é 😀.md': 'halo é 😀',
      'app/kosong.txt': '',
    };
    for (const compression of ['DEFLATE', 'STORE']) {
      const b = await build(files, { compression, streamFiles: compression === 'STORE' });
      expect((await list(b)).map((x) => [x.path, x.size])).toEqual([
        ['app/catatan é 😀.md', 12],
        ['app/kosong.txt', 0],
        ['app/src/a.ts', 6500],
      ]);
      for (const [path, content] of Object.entries(files))
        expect(await text(b, path), `${compression} ${path}`).toBe(content);
    }
  });
  it('komentar, awalan, dan tanda tangan palsu di komentar', async () => {
    const plain = await build({ 'a.txt': 'isi' });
    const commented = await build({ 'a.txt': 'isi' }, { comment: 'PK\x05\x06' + 'x'.repeat(40) });
    const prefixed = new Uint8Array([...new TextEncoder().encode('#!/bin/sh\n'), ...plain]);
    for (const b of [commented, prefixed]) expect(await text(b, 'a.txt')).toBe('isi');
    await expect(list(new Uint8Array())).rejects.toThrow(/rusak/);
    await expect(list(new TextEncoder().encode('bukan zip'.repeat(50)))).rejects.toThrow(/rusak/);
    expect(await list(await build({}))).toEqual([]);
  });
  it('zip bom: yang jujur ditolak dari ukurannya, yang berbohong dihentikan saat mengembang', async () => {
    const bomb = await build({ 'nol.txt': 'a'.repeat(30 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(100_000);
    await expect(text(bomb, 'nol.txt')).rejects.toThrow(/2 MB/);
    await expect(text(patch(bomb, 24, 10), 'nol.txt')).rejects.toThrow(/rusak/);
  });
  it('angka yang dirusak tidak membuatnya membaca di luar berkas', async () => {
    const b = await build({ 'a.txt': 'isi berkas yang cukup panjang untuk dikompresi' });
    await expect(text(patch(b, 42, 0xfffffff0), 'a.txt')).rejects.toThrow(/rusak/); // letak
    await expect(text(patch(b, 20, b.length * 2), 'a.txt')).rejects.toThrow(/rusak/); // panjang terkompresi
    await expect(text(patch(b, 24, 3), 'a.txt')).rejects.toThrow(/rusak/); // ukuran asli
    await expect(list(patch(b, 28, 0xffff, 2))).rejects.toThrow(/rusak/); // panjang nama
    // Potong atau acak di mana pun: selalu galat yang dijelaskan atau hasil yang sah, tidak pernah galat lain
    for (let i = 0; i < b.length; i++) {
      const c = b.slice();
      c[i]! ^= 0xff;
      for (const v of [c, b.slice(0, i)])
        await text(v, 'a.txt').catch((e: Error) => {
          expect(e.name + e.message).toMatch(
            /rusak|sandi|kompresi|2 MB|UTF-8|ZIP64|terlalu banyak/,
          );
        });
    }
  });
  it('terkunci, biner, dan daftar isi raksasa', async () => {
    const b = await build({
      'a.txt': 'isi',
      'gambar.png': new Uint8Array([137, 80, 78, 71, 0, 1]),
      'latin.txt': new Uint8Array([0x63, 0xe9]),
    });
    await expect(text(patch(b, 8, 1, 2), 'a.txt')).rejects.toThrow(/sandi/);
    await expect(text(patch(b, 10, 99, 2), 'a.txt')).rejects.toThrow(/kompresi/);
    for (const p of ['gambar.png', 'latin.txt']) await expect(text(b, p)).rejects.toThrow(/UTF-8/);
    const end = b.slice();
    new DataView(end.buffer).setUint32(end.length - 10, MAX_DIRECTORY_BYTES + 1, true);
    await expect(list(end)).rejects.toThrow(/terlalu banyak/);
    expect(MAX_FILE_BYTES).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe('alat MCP', () => {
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
      log: (...x) => console.error(...x),
    });
  }, 60_000);
  beforeEach(async () => {
    me = await t.newUser();
    token = (await t.newAgent(me, ['vault:read'])).token;
    store.reads.length = 0;
  });
  afterAll(() => t.pg.close());

  const add = async (bytes: Uint8Array, owner = me) => {
    const [p, v] = [crypto.randomUUID(), crypto.randomUUID()] as string[];
    const key = `${owner}/${v}/a.zip`;
    await t.sql(`insert into public.code_projects (id, user_id, name) values ($1, $2, 'P')`, [
      p,
      owner,
    ]);
    await t.sql(
      `insert into public.attachments (id, user_id, entity_type, entity_id, storage_key, file_name, mime_type, size_bytes, status) values ($1, $2, 'code_project', $3, $4, 'a.zip', 'application/zip', $5, 'uploaded')`,
      [v, owner, p, key, bytes.length],
    );
    store.contents.set(key, bytes);
    return { v: v!, p: p! };
  };

  it('daftar menyembunyikan folder yang bisa dibuat ulang, dan bisa disaring', async () => {
    const { v } = await add(
      await build({
        'app/src/a.ts': 'x',
        'app/src/b.sql': 'yy',
        'app/.env': 'KUNCI=1',
        'app/.env.example': '',
        'app/node_modules/m/i.js': 'z',
        'app/node_modules/m/j.js': 'z',
      }),
    );
    const all = await call(token, 'list_version_files', { version_id: v });
    expect(all.files).toEqual([
      { path: 'app/.env', size_bytes: 7, is_secret: true },
      { path: 'app/.env.example', size_bytes: 0, is_secret: false },
      { path: 'app/src/a.ts', size_bytes: 1, is_secret: false },
      { path: 'app/src/b.sql', size_bytes: 2, is_secret: false },
    ]);
    expect(all).toMatchObject({
      total_files: 6,
      matching_files: 4,
      hidden_folders: [{ path: 'app/node_modules', files: 2 }],
    });
    expect(JSON.stringify(all)).not.toContain(me); // kunci penyimpanan tidak bocor
    expect(
      (await call(token, 'list_version_files', { version_id: v, query: '.SQL' })).files,
    ).toHaveLength(1);
    expect(
      (await call(token, 'list_version_files', { version_id: v, include_generated: true })).files,
    ).toHaveLength(6);
    const first = await call(token, 'list_version_files', { version_id: v, limit: 3 });
    const rest = await call(token, 'list_version_files', {
      version_id: v,
      limit: 3,
      cursor: first.next_cursor,
    });
    expect([...first.files, ...rest.files]).toEqual(all.files);
    expect(rest.next_cursor).toBeNull();
  });
  it('membaca satu berkas, berlanjut dengan offset, dan menyarankan path yang mirip', async () => {
    const long = 'baris é\n'.repeat(8000);
    const { v } = await add(await build({ 'app/README.md': long, 'app/.env': 'KUNCI=rahasia' }));
    let out = '';
    for (let offset: number | null = 0; offset !== null;) {
      const r: Json = await call(token, 'read_version_file', {
        version_id: v,
        path: 'app/README.md',
        offset,
      });
      out += r.content;
      offset = r.next_offset;
      expect(r.language).toBe('markdown');
    }
    expect(out).toBe(long);
    expect(
      await call(token, 'read_version_file', { version_id: v, path: 'readme.md' }),
    ).toMatchObject({ code: 'not_found', options: ['app/README.md'] });
    const secret = await call(token, 'read_version_file', { version_id: v, path: 'app/.env' });
    expect(secret).toMatchObject({ code: 'invalid_input' });
    expect(JSON.stringify(secret)).not.toContain('rahasia');
  });
  it('zip besar tidak dimuat seluruhnya', async () => {
    const noise = new Uint8Array(20 * 1024 * 1024);
    for (let i = 0; i < noise.length; i += 65_536)
      crypto.getRandomValues(noise.subarray(i, i + 65_536));
    const { v } = await add(
      await build({ 'besar.bin': noise, 'kecil.txt': 'halo' }, { compression: 'STORE' }),
    );
    expect(
      (await call(token, 'read_version_file', { version_id: v, path: 'kecil.txt' })).content,
    ).toBe('halo');
    expect(store.reads.reduce((a, b) => a + b, 0)).toBeLessThan(80_000);
  });
  it('milik orang lain, di Sampah, atau tanpa izin Vault: tidak terbuka', async () => {
    const zip = await build({ 'a.txt': 'x' });
    const other = await add(zip, await t.newUser());
    const mine = await add(zip);
    await t.sql(`update public.code_projects set deleted_at = now() where id = $1`, [mine.p]);
    for (const { v } of [other, mine])
      for (const [tool, extra] of [
        ['list_version_files', {}],
        ['read_version_file', { path: 'a.txt' }],
      ] as const)
        expect(await call(token, tool, { version_id: v, ...extra }), tool).toMatchObject({
          code: 'not_found',
        });
    expect(store.reads).toEqual([]);
    const noVault = (await t.newAgent(me, ['tasks:read'])).token;
    expect(await call(noVault, 'list_version_files', { version_id: other.v })).toHaveProperty(
      'rpc_error',
    );
  });
});
