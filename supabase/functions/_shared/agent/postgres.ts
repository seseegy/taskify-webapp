// Akses database produksi untuk fungsi `mcp` & `agents`.
import postgres from 'postgres';
import { jwtClaims, type AgentDb, type Param, type Tx } from './database.ts';

const STATEMENT_TIMEOUT = '8s';

/**
 * Role bawaan koneksi = `anon`, yang tidak punya hak ke tabel mana pun. Kueri yang lupa atau terlambat
 * berganti role DITOLAK (42501), bukan berjalan sebagai pemilik database yang melewati RLS.
 * Dibuktikan perlu di uji coba tahap 0 (docs/mcptaskify.md).
 */
export function connect(url: string): AgentDb {
  const sql = postgres(url, {
    max: 3,
    prepare: false,
    fetch_types: false,
    idle_timeout: 20,
    connect_timeout: 10,
    connection: { role: 'anon' },
  });

  const run = <T>(role: string, claims: string, body: (tx: Tx) => Promise<T>) =>
    sql.begin(async (tx) => {
      const ready = tx`select set_config('request.jwt.claims', ${claims}, true),
        set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true), set_config('role', ${role}, true)`;
      // WAJIB: kueri pustaka ini baru terkirim saat ditunggu. Tanpa ini kueri body() berangkat lebih dulu.
      ready.execute();
      const wrapped: Tx = {
        json: async <R>(text: string, params: Param[] = []) =>
          (await tx.unsafe(text, params)).map((row) => (row as unknown as { r: R }).r),
      };
      const [, out] = await Promise.all([ready, body(wrapped)]);
      return out;
    }) as Promise<T>;

  return {
    asAgent: (claims, body) => run('authenticated', jwtClaims(claims), body),
    asService: (body) => run('service_role', '', body),
  };
}
