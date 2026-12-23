/** Postgres sungguhan (PGlite) + semua migrasi, dengan koneksi yang bawaannya role `anon` seperti produksi. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  jwtClaims,
  type AgentDb,
  type Param,
  type Tx,
} from '../functions/_shared/agent/database.ts';
import { hashToken, newToken, tokenHint } from '../functions/_shared/agent/token.ts';

const DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

export async function startDatabase() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    CREATE TYPE auth.factor_status AS ENUM ('unverified', 'verified');
    CREATE TABLE auth.mfa_factors (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
      status auth.factor_status NOT NULL DEFAULT 'unverified'
    );
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
  `);
  for (const f of readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .toSorted())
    await pg.exec(readFileSync(DIR + f, 'utf8'));

  /** Pemilik database: untuk menyiapkan & memeriksa data. */
  const sql = async <T = Record<string, unknown>>(text: string, params?: unknown[]) =>
    (await pg.query<T>(text, params)).rows;

  const run = <T>(role: string, claims: string, body: (tx: Tx) => Promise<T>): Promise<T> =>
    pg.transaction(async (tx) => {
      await tx.query(
        `select set_config('request.jwt.claims', $1, true), set_config('role', $2, true)`,
        [claims, role],
      );
      return body({
        json: async <R>(text: string, params: Param[] = []) =>
          (await tx.query<{ r: R }>(text, params)).rows.map((row) => row.r),
      });
    });
  const db: AgentDb = {
    asAgent: (claims, body) => run('authenticated', jwtClaims(claims), body),
    asService: (body) => run('service_role', '', body),
  };

  const newUser = async () => {
    const [u] = await sql<{ id: string }>(`insert into auth.users default values returning id`);
    await sql(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [u!.id]);
    return u!.id;
  };
  const newAgent = async (userId: string, scopes: string[], expiresAt: string | null = null) => {
    const token = newToken();
    const id = crypto.randomUUID() as string;
    await sql(
      `insert into public.agent_tokens (id, user_id, name, token_hash, hint, scopes, expires_at)
       values ($1, $2, 'Uji', $3, $4, $5, $6)`,
      [id, userId, await hashToken(token), tokenHint(token), scopes, expiresAt],
    );
    return { id, token };
  };
  return { pg, sql, db, run, newUser, newAgent };
}
export type TestDatabase = Awaited<ReturnType<typeof startDatabase>>;
