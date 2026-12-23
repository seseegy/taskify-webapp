// Kontrak akses database. Pelaksana: postgres.ts (produksi) & PGlite (tes).

/**
 * Aturan menulis SQL di sini:
 *  - Hasil diambil sebagai satu kolom JSON bernama `r`, supaya tanggal & mikrodetik tidak diubah driver.
 *  - Parameter tanggal/waktu/json ditulis `$1::text::date` dst.: driver mengubah nilainya sendiri bila
 *    tipe parameternya langsung `date`/`timestamptz`/`jsonb`.
 */
export interface Tx {
  /** Setiap baris harus punya kolom `r`. */
  json<T>(sql: string, params?: Param[]): Promise<T[]>;
}
export type Param = string | number | boolean | null;

export interface AgentClaims {
  userId: string;
  tokenId: string;
  callId: string;
  scopes: readonly string[];
}

export interface AgentDb {
  /** Satu transaksi sebagai pemilik token: RLS + policy agen berlaku. */
  asAgent<T>(claims: AgentClaims, run: (tx: Tx) => Promise<T>): Promise<T>;
  /** Satu transaksi sebagai service_role, HANYA untuk tabel & fungsi agent_*. */
  asService<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
}

/** Isi `request.jwt.claims`. aal2 sah: token hanya bisa dibuat dari sesi aal2 (fungsi `agents`). */
export const jwtClaims = (c: AgentClaims) =>
  JSON.stringify({
    sub: c.userId,
    role: 'authenticated',
    aal: 'aal2',
    agent: c.tokenId,
    agent_call: c.callId,
    agent_scopes: c.scopes,
  });
