// =============================================================================
// Edge Function: mcp — agen AI membaca & mengisi Taskify (Model Context Protocol)
// =============================================================================
// Authorization: Bearer tsk_… (dibuat di Pengaturan → Agen AI). Bukan JWT Supabase, jadi verify_jwt = false.
// Seluruh logikanya di ../_shared/agent/ supaya bisa diuji (supabase/tests/agent-*.test.ts).
// Rancangan & alasan: docs/mcptaskify.md.
//
// Secret: R2_* (lihat ../_shared/r2.ts). Opsional: MCP_ENABLED=false mematikan semua akses agen seketika;
// APP_ORIGIN = alamat webapp untuk tautan publik.
// =============================================================================
import { connect } from '../_shared/agent/postgres.ts';
import { r2Storage } from '../_shared/agent/r2-storage.ts';
import { createServer } from '../_shared/agent/server.ts';

Deno.serve(
  createServer({
    db: connect(Deno.env.get('SUPABASE_DB_URL')!),
    storage: r2Storage,
    appOrigin: Deno.env.get('APP_ORIGIN') ?? 'https://tasklfy.my.id',
    enabled: Deno.env.get('MCP_ENABLED') !== 'false',
  }),
);
