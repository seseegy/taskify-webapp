-- =============================================================================
-- Agen AI tahap 2 — Vault (snippet, project, versi zip) & Berkas sementara
-- =============================================================================
-- Lanjutan 20261223000100_agent_access.sql; rancangan: docs/mcptaskify.md.
--
-- Berbagi ke publik adalah izin tersendiri (files:share), dan dijaga di tiga tempat:
--   * berkas yang dipesan agen SELALU privat (bawaan temp_files adalah publik);
--   * mengubah berkas menjadi publik, atau mengubah masa berlaku berkas publik, butuh files:share;
--   * snippet yang punya tautan aktif tidak bisa diubah agen: isinya langsung terbaca pemegang tautan.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Policy: buka tabel Vault & Berkas sesuai izin. Hapus tetap tertutup.
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['snippets', 'snippet_files', 'code_projects'] loop
    execute format('alter policy agent_select on public.%I
                      using ((select public.not_agent() or public.agent_can(''vault:read'')))', t);
    execute format('alter policy agent_insert on public.%I
                      with check ((select public.not_agent() or public.agent_can(''vault:write'')))', t);
    execute format('alter policy agent_update on public.%I
                      using ((select public.not_agent() or public.agent_can(''vault:write'')))', t);
  end loop;
end;
$$;

-- Lampiran: HANYA versi project. Lampiran tugas, jurnal, dan transaksi tetap tertutup. Versi yang sudah
-- ada tidak bisa diubah (policy agent_update tetap not_agent()), dan hanya dicatat setelah isinya sampai.
alter policy agent_select on public.attachments
  using ((select public.not_agent())
         or (entity_type = 'code_project' and (select public.agent_can('vault:read'))));
alter policy agent_insert on public.attachments
  with check ((select public.not_agent())
         or (entity_type = 'code_project' and status = 'uploaded' and (select public.agent_can('vault:write'))));

-- Berkas sementara: baca langsung; tulis hanya lewat fungsi agent_private di bawah.
alter policy agent_select on public.temp_files
  using ((select public.not_agent() or public.agent_can('files:read')));

-- -----------------------------------------------------------------------------
-- Snippet bertautan tidak boleh diubah agen
-- -----------------------------------------------------------------------------
create or replace function public.agent_guard_linked_snippet()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.public_snippets p
              where p.snippet_id = (case tg_table_name when 'snippets' then to_jsonb(new) ->> 'id'
                                                       else to_jsonb(new) ->> 'snippet_id' end)::uuid) then
    raise exception 'Snippet ini punya tautan aktif' using errcode = 'AG002';
  end if;
  return new;
end;
$$;
revoke all on function public.agent_guard_linked_snippet() from public, anon, authenticated;

create trigger agent_guard_linked before update on public.snippets
  for each row when (not public.not_agent()) execute function public.agent_guard_linked_snippet();
create trigger agent_guard_linked before insert or update on public.snippet_files
  for each row when (not public.not_agent()) execute function public.agent_guard_linked_snippet();

-- -----------------------------------------------------------------------------
-- Catat perubahan & lupakan saat dihapus permanen
-- -----------------------------------------------------------------------------
alter table public.agent_changes drop constraint agent_changes_entity_type_check;
alter table public.agent_changes add constraint agent_changes_entity_type_check
  check (entity_type in ('task', 'note', 'snippet', 'snippet_file', 'project'));

create trigger agent_record_change after insert or update on public.snippets
  for each row when (not public.not_agent()) execute function public.agent_record_change('snippet');
create trigger agent_record_change after insert or update on public.snippet_files
  for each row when (not public.not_agent()) execute function public.agent_record_change('snippet_file');
create trigger agent_record_change after insert or update on public.code_projects
  for each row when (not public.not_agent()) execute function public.agent_record_change('project');

create trigger agent_forget_deleted after delete on public.snippets
  for each row execute function public.agent_forget_entity();
create trigger agent_forget_deleted after delete on public.snippet_files
  for each row execute function public.agent_forget_entity();
create trigger agent_forget_deleted after delete on public.code_projects
  for each row execute function public.agent_forget_entity();

-- -----------------------------------------------------------------------------
-- Urungkan: kini mencakup Vault. Aturannya sama dengan sebelumnya, dengan dua tambahan:
--   * "panggilan yang juga mengubah baris lain" dinilai dari perubahan PERTAMA tiap baris. Membuat snippet
--     ikut mengubah barisnya sendiri (cermin berkas pertama), dan itu bukan perubahan atas data lama;
--   * snippet baru: hanya snippet-nya yang ke Sampah. Bila berkasnya ikut, memulihkannya dari Sampah
--     menghasilkan snippet kosong.
-- -----------------------------------------------------------------------------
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
  tables constant jsonb := '{"task": "tasks", "note": "notes", "snippet": "snippets",
                             "snippet_file": "snippet_files", "project": "code_projects"}';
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
    execute format('select updated_at from public.%I where id = $1 and user_id = $2 for update', tables ->> c.entity_type)
      into current_at using c.entity_id, p_user;
    if current_at is distinct from c.after_updated_at then return 'conflict'; end if;
  end loop;
  if touched = 0 then return 'not_found'; end if;

  select bool_or(f.action = 'update') into has_update
    from (select distinct on (entity_id) action from public.agent_changes
           where call_id = p_call order by entity_id, id) f;

  -- Perubahan PERTAMA per baris memuat keadaan sebelum panggilan ini.
  for c in
    select distinct on (entity_id) entity_type, entity_id, action, before
      from public.agent_changes where call_id = p_call and user_id = p_user
     order by entity_id, id
  loop
    tbl := tables ->> c.entity_type;
    if c.action = 'update' then
      select string_agg(format('%1$I = b.%1$I', attname), ', ') into cols
        from pg_catalog.pg_attribute
       where attrelid = format('public.%I', tbl)::regclass and attnum > 0 and not attisdropped
         and attname not in ('id', 'user_id', 'created_at', 'updated_at');
      execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I, $1) b
                       where t.id = $2', tbl, cols) using c.before, c.entity_id;
    elsif has_update then
      execute format('delete from public.%I where id = $1', tbl) using c.entity_id;
    elsif c.entity_type <> 'snippet_file' then
      execute format('update public.%I set deleted_at = now() where id = $1', tbl) using c.entity_id;
    end if;
  end loop;

  update public.agent_calls set undone_at = now() where id = p_call;
  delete from public.agent_changes where call_id = p_call;
  return 'ok';
exception
  -- Daftar atau induknya sudah tidak ada.
  when foreign_key_violation then return 'conflict';
end;
$$;

-- -----------------------------------------------------------------------------
-- Berkas sementara untuk agen. Skema tersendiri yang TIDAK diekspos Data API; hanya bekerja untuk sesi
-- agen, dan pemiliknya selalu auth.uid(). Kuota & kunci tetap di fungsi temp_file_* yang ada.
-- -----------------------------------------------------------------------------
create schema if not exists agent_private;
revoke all on schema agent_private from public, anon;
grant usage on schema agent_private to authenticated;

create or replace function agent_private.require_scope(p_scope text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if public.not_agent() or not public.agent_can(p_scope) then
    raise exception 'Butuh izin %', p_scope using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

create or replace function agent_private.file_reserve(
  p_id uuid, p_name text, p_mime text, p_size bigint, p_expires_at timestamptz, p_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := agent_private.require_scope('files:write');
begin
  perform public.temp_file_reserve(v_user, p_id, p_name, p_mime, p_size, p_expires_at, p_token);
  update public.temp_files set is_public = false where id = p_id;
end;
$$;

create or replace function agent_private.file_complete(p_id uuid, p_etag text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.temp_file_complete(agent_private.require_scope('files:write'), p_id, p_etag);
end;
$$;

/* p_public: null = tetap. Token tautan diganti saat menjadi publik, supaya tautan lama tidak ikut hidup lagi. */
create or replace function agent_private.file_update(
  p_id uuid, p_name text, p_public boolean, p_set_expiry boolean, p_expires_at timestamptz, p_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := agent_private.require_scope('files:write');
  v_public boolean;
begin
  select is_public into v_public from public.temp_files where id = p_id and user_id = v_user for update;
  if p_public or (v_public and p_set_expiry and p_public is distinct from false) then
    perform agent_private.require_scope('files:share');
  end if;
  perform public.temp_file_update(v_user, p_id, p_name, p_public, p_set_expiry, p_expires_at,
                                  case when p_public and not v_public then p_token end);
end;
$$;

revoke all on all functions in schema agent_private from public, anon;
grant execute on all functions in schema agent_private to authenticated;
