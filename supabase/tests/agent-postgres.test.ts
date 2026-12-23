/**
 * Regresi celah yang ditemukan di tahap 0 (docs/mcptaskify.md): pustaka `postgres` baru mengirim kueri saat
 * ditunggu, jadi kueri alat bisa berangkat SEBELUM ganti role dan berjalan sebagai pemilik database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
let options: Record<string, unknown> = {};

/** Tiruan yang setia pada sifat itu: terkirim saat `.execute()` atau saat ditunggu, mana yang lebih dulu. */
const lazy = (text: string) => {
  let done = false;
  const send = () => {
    if (!done) sent.push(text);
    done = true;
  };
  return {
    execute() {
      send();
      return this;
    },
    then(resolve: (rows: unknown[]) => void) {
      send();
      resolve([{ r: 1 }]);
    },
  };
};
vi.mock('postgres', () => ({
  default: (_url: string, given: Record<string, unknown>) => {
    options = given;
    const tx = (parts: TemplateStringsArray, ...values: unknown[]) =>
      lazy(parts.join('?') + values.join('|'));
    tx.unsafe = (text: string) => lazy(text);
    return { begin: (body: (t: unknown) => unknown) => body(tx) };
  },
}));

const { connect } = await import('../functions/_shared/agent/postgres.ts');

beforeEach(() => {
  sent.length = 0;
});

describe('koneksi agen', () => {
  it('role bawaan koneksi adalah anon: kueri di luar jalurnya tidak punya hak', () => {
    connect('postgres://x');
    expect(options).toMatchObject({ connection: { role: 'anon' } });
  });

  it('ganti role selalu terkirim sebelum kueri alat', async () => {
    const db = connect('postgres://x');
    await db.asAgent({ userId: 'u', tokenId: 't', callId: 'c', scopes: [] }, (tx) =>
      tx.json('KUERI ALAT'),
    );
    await db.asService((tx) => tx.json('KUERI LAYANAN'));
    expect(sent).toHaveLength(4);
    expect(sent[0]).toMatch(/set_config\('role'.*authenticated/s);
    expect(sent[1]).toBe('KUERI ALAT');
    expect(sent[2]).toMatch(/set_config\('role'.*service_role/s);
    expect(sent[3]).toBe('KUERI LAYANAN');
  });
});
