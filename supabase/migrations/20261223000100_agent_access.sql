-- =============================================================================
-- Akses agen AI (MCP) — token, izin, aktivitas, dan bahan "Urungkan"
-- =============================================================================
-- Rancangan lengkap: docs/mcptaskify.md.
--
-- Edge Function `mcp` menjalankan setiap alat sebagai role `authenticated` dengan klaim:
--   sub, role, aal = 'aal2', agent = <id token>, agent_call = <id panggilan>, agent_scopes = [...]
-- Klaim `agent` HANYA diisi server di dalam transaksinya sendiri; sesi pengguna biasa tidak punya.
--   * tanpa klaim itu  → semua policy di bawah bernilai true: webapp & APK tidak berubah;
--   * dengan klaim itu → tertutup untuk SEMUA tabel, kecuali yang izinnya dibuka di sini.
-- Izin juga diperiksa di server; lapisan ini menjaga bila sebuah alat salah ditulis.
-- =============================================================================

create or replace function public.not_agent()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'agent', '') = ''
$$;

create or replace function public.agent_can(p_scope text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() -> 'agent_scopes', '[]'::jsonb) ? p_scope
$$;

revoke all on function public.not_agent() from public, anon;
revoke all on function public.agent_can(text) from public, anon;
grant execute on function public.not_agent() to authenticated, service_role;
grant execute on function public.agent_can(text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Tabel (tidak disinkron PowerSync, tidak bisa disentuh lewat Data API)
-- -----------------------------------------------------------------------------
create table public.agent_tokens (
  id           uuid primary key,
  user_id      uuid not null references auth.users (id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 60),
  -- SHA-256 dari token 256-bit acak. Token aslinya tidak pernah disimpan.
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  hint         text not null check (char_length(hint) = 4),
  scopes       text[] not null check (cardinality(scopes) between 1 and 20),
  expires_at   timestamptz,
  last_used_at timestamptz,
  last_client  text check (last_client is null or char_length(last_client) <= 80),
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz
);
create index agent_tokens_user_id_idx on public.agent_tokens (user_id);

-- Aktivitas: TANPA argumen, judul, atau isi.
create table public.agent_calls (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  token_id    uuid not null references public.agent_tokens (id) on delete cascade,
  tool        text not null check (char_length(tool) between 1 and 60),
  is_write    boolean not null,
  entity_type text,
  entity_id   uuid,
  error_code  text,
  duration_ms integer not null,
  undone_at   timestamptz,
  created_at  timestamptz not null default now()
);
create index agent_calls_user_idx on public.agent_calls (user_id, created_at desc);
create index agent_calls_token_idx on public.agent_calls (token_id, created_at desc);

-- Isi sebelum diubah agen (7 hari). Diisi trigger, jadi alat tidak bisa lupa mencatat.
create table public.agent_changes (
  id               bigint generated always as identity primary key,
  user_id          uuid not null references auth.users (id) on delete cascade,
  token_id         uuid not null references public.agent_tokens (id) on delete cascade,
  call_id          uuid not null,
  entity_type      text not null check (entity_type in ('task', 'note')),
  entity_id        uuid not null,
  action           text not null check (action in ('create', 'update')),
  before           jsonb,
  after_updated_at timestamptz not null,
  created_at       timestamptz not null default now(),
  check ((action = 'update') = (before is not null))
);
create index agent_changes_call_idx on public.agent_changes (call_id);
create index agent_changes_entity_idx on public.agent_changes (entity_id);
create index agent_changes_user_id_idx on public.agent_changes (user_id);
create index agent_changes_token_id_idx on public.agent_changes (token_id);

create table public.agent_rate (
  token_id     uuid not null references public.agent_tokens (id) on delete cascade,
  bucket       text not null,
  window_start timestamptz not null,
  hits         integer not null,
  primary key (token_id, bucket, window_start)
);

do $$
declare
  t text;
begin
  foreach t in array array['agent_tokens', 'agent_calls', 'agent_changes', 'agent_rate'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end;
$$;

-- -----------------------------------------------------------------------------
-- Policy agen: tertutup untuk semua tabel yang ada
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('create policy agent_select on public.%I as restrictive for select to authenticated
                      using ((select public.not_agent()))', t);
    execute format('create policy agent_insert on public.%I as restrictive for insert to authenticated
                      with check ((select public.not_agent()))', t);
    execute format('create policy agent_update on public.%I as restrictive for update to authenticated
                      using ((select public.not_agent()))', t);
    execute format('create policy agent_delete on public.%I as restrictive for delete to authenticated
                      using ((select public.not_agent()))', t);
  end loop;
end;
$$;

-- Tugas. Hapus tetap tertutup.
alter policy agent_select on public.tasks
  using ((select public.not_agent() or public.agent_can('tasks:read')));
alter policy agent_insert on public.tasks
  with check ((select public.not_agent() or public.agent_can('tasks:write')));
alter policy agent_update on public.tasks
  using ((select public.not_agent() or public.agent_can('tasks:write')));
alter policy agent_select on public.task_lists
  using ((select public.not_agent() or public.agent_can('tasks:read')));

-- Catatan. Yang terkunci tidak terlihat sama sekali, termasuk judulnya (judul = teks biasa).
alter policy agent_select on public.notes
  using ((select public.not_agent()) or (enc is null and (select public.agent_can('notes:read'))));
alter policy agent_insert on public.notes
  with check ((select public.not_agent()) or (enc is null and (select public.agent_can('notes:write'))));
alter policy agent_update on public.notes
  using ((select public.not_agent()) or (enc is null and (select public.agent_can('notes:write'))));

-- -----------------------------------------------------------------------------
-- Catat perubahan agen
-- -----------------------------------------------------------------------------
create or replace function public.agent_record_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.agent_changes
    (user_id, token_id, call_id, entity_type, entity_id, action, before, after_updated_at)
  values
    (new.user_id, (auth.jwt() ->> 'agent')::uuid, (auth.jwt() ->> 'agent_call')::uuid, tg_argv[0], new.id,
     case tg_op when 'INSERT' then 'create' else 'update' end,
     case tg_op when 'UPDATE' then to_jsonb(old) end,
     new.updated_at);
  return null;
end;
$$;

-- Salinan lama tidak boleh bertahan setelah catatannya dikunci atau dihapus permanen.
create or replace function public.agent_forget_entity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.agent_changes where entity_id = old.id;
  return null;
end;
$$;

revoke all on function public.agent_record_change() from public, anon, authenticated;
revoke all on function public.agent_forget_entity() from public, anon, authenticated;

create trigger agent_record_change after insert or update on public.tasks
  for each row when (not public.not_agent()) execute function public.agent_record_change('task');
create trigger agent_record_change after insert or update on public.notes
  for each row when (not public.not_agent()) execute function public.agent_record_change('note');

create trigger agent_forget_locked after update of enc on public.notes
  for each row when (new.enc is not null) execute function public.agent_forget_entity();
create trigger agent_forget_deleted after delete on public.notes
  for each row execute function public.agent_forget_entity();
create trigger agent_forget_deleted after delete on public.tasks
  for each row execute function public.agent_forget_entity();

-- -----------------------------------------------------------------------------
-- Fungsi server (hanya service_role)
-- -----------------------------------------------------------------------------

/* Token aktif → pemilik & izinnya. Kosong untuk semua sebab gagal (salah, dicabut, kedaluwarsa). */
create or replace function public.agent_authenticate(p_hash text, p_client text)
returns table (token_id uuid, user_id uuid, scopes text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.agent_tokens;
begin
  select * into t from public.agent_tokens a
   where a.token_hash = p_hash and a.revoked_at is null and (a.expires_at is null or a.expires_at > now());
  if not found then return; end if;
  -- Paling sering sekali per menit: cukup untuk "dipakai 5 menit lalu", tanpa menulis di setiap panggilan.
  if t.last_used_at is null or t.last_used_at < now() - interval '1 minute' then
    update public.agent_tokens a
       set last_used_at = now(), last_client = coalesce(left(nullif(p_client, ''), 80), a.last_client)
     where a.id = t.id;
  end if;
  return query select t.id, t.user_id, t.scopes;
end;
$$;

/* Ambil satu jatah. Mengembalikan 0 bila masih ada, atau detik sampai jendela berikutnya. */
create or replace function public.agent_take(p_token uuid, p_bucket text, p_limit integer, p_seconds integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  start timestamptz := to_timestamp(floor(extract(epoch from now()) / p_seconds) * p_seconds);
  n integer;
begin
  insert into public.agent_rate as r (token_id, bucket, window_start, hits)
  values (p_token, p_bucket, start, 1)
  on conflict (token_id, bucket, window_start) do update set hits = r.hits + 1
  returning r.hits into n;
  if n <= p_limit then return 0; end if;
  return greatest(1, ceil(extract(epoch from start + make_interval(secs => p_seconds) - now()))::integer);
end;
$$;

/* Buat token; maksimal 10 yang aktif per akun, dihitung di bawah satu kunci. */
create or replace function public.agent_token_create(
  p_user uuid, p_id uuid, p_name text, p_hash text, p_hint text, p_scopes text[], p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('agent_tokens:' || p_user::text, 0));
  if (select count(*) from public.agent_tokens
       where user_id = p_user and revoked_at is null and (expires_at is null or expires_at > now())) >= 10 then
    raise exception 'Sudah 10 agen aktif' using errcode = 'AG001';
  end if;
  insert into public.agent_tokens (id, user_id, name, token_hash, hint, scopes, expires_at)
  values (p_id, p_user, p_name, p_hash, p_hint, p_scopes, p_expires_at);
end;
$$;

/*
 * Urungkan satu panggilan agen, seluruhnya atau tidak sama sekali. Hanya bila SEMUA baris yang
 * disentuhnya belum berubah lagi (updated_at masih sama); kalau tidak, perubahan pengguna tertimpa.
 *   update → isi lama dikembalikan.
 *   create → ke Sampah. Kecuali panggilan yang juga mengubah baris lain (menyelesaikan tugas berulang):
 *            kejadian berikutnya dihapus permanen, karena id-nya tetap; sisa di Sampah akan membuat
 *            seri itu tidak pernah berlanjut lagi. Sama dengan "Urungkan" di webapp.
 * Hasil: 'ok' | 'conflict' | 'not_found'.
 */
create or replace function public.agent_undo(p_user uuid, p_call uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c record;
  tbl text;
  cols text;
  current_at timestamptz;
  has_update boolean;
  touched integer := 0;
begin
  perform 1 from public.agent_calls
    where id = p_call and user_id = p_user and undone_at is null for update;
  if not found then return 'not_found'; end if;

  -- Semua diperiksa dulu, sebelum ada yang diubah.
  for c in
    select distinct on (entity_id) entity_type, entity_id, after_updated_at
      from public.agent_changes where call_id = p_call and user_id = p_user
     order by entity_id, id desc
  loop
    touched := touched + 1;
    tbl := case c.entity_type when 'task' then 'tasks' else 'notes' end;
    execute format('select updated_at from public.%I where id = $1 and user_id = $2 for update', tbl)
      into current_at using c.entity_id, p_user;
    if current_at is distinct from c.after_updated_at then return 'conflict'; end if;
  end loop;
  if touched = 0 then return 'not_found'; end if;

  select bool_or(action = 'update') into has_update from public.agent_changes where call_id = p_call;

  -- Perubahan PERTAMA per baris memuat keadaan sebelum panggilan ini.
  for c in
    select distinct on (entity_id) entity_type, entity_id, action, before
      from public.agent_changes where call_id = p_call and user_id = p_user
     order by entity_id, id
  loop
    tbl := case c.entity_type when 'task' then 'tasks' else 'notes' end;
    if c.action = 'update' then
      select string_agg(format('%1$I = b.%1$I', attname), ', ') into cols
        from pg_catalog.pg_attribute
       where attrelid = format('public.%I', tbl)::regclass and attnum > 0 and not attisdropped
         and attname not in ('id', 'user_id', 'created_at', 'updated_at');
      execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) b
                       where t.id = $2', tbl, cols) using c.before, c.entity_id;
    elsif has_update then
      execute format('delete from public.%I where id = $1', tbl) using c.entity_id;
    else
      execute format('update public.%I set deleted_at = now() where id = $1', tbl) using c.entity_id;
    end if;
  end loop;

  update public.agent_calls set undone_at = now() where id = p_call;
  delete from public.agent_changes where call_id = p_call;
  return 'ok';
exception
  -- Daftar atau tugas induknya sudah tidak ada.
  when foreign_key_violation then return 'conflict';
end;
$$;

create or replace function public.agent_cleanup()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.agent_changes where created_at < now() - interval '7 days';
  delete from public.agent_calls where created_at < now() - interval '30 days';
  delete from public.agent_rate where window_start < now() - interval '2 days';
  delete from public.agent_tokens where revoked_at < now() - interval '30 days';
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'agent_authenticate(text, text)', 'agent_take(uuid, text, integer, integer)',
    'agent_token_create(uuid, uuid, text, text, text, text[], timestamptz)',
    'agent_undo(uuid, uuid)', 'agent_cleanup()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end;
$$;

-- Pembersihan harian. pg_cron tidak ada di lingkungan tes.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('agent-cleanup', '23 20 * * *', 'select public.agent_cleanup()');
  end if;
end;
$$;
