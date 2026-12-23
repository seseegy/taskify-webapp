-- =============================================================================
-- Agen AI — urutan Urungkan untuk snippet lama
-- =============================================================================
-- Snippet yang belum punya baris `snippet_files` menyimpan isinya di snippets.language/code. Saat agen
-- mengubahnya, isinya dijadikan berkas dulu. Mengurungkannya membuang berkas itu, dan trigger cermin lalu
-- mengosongkan snippets.code. Karena itu baris snippet harus dikembalikan paling akhir.
-- Selebihnya sama persis dengan 20261223000200.
-- =============================================================================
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
  -- Snippet TERAKHIR: membuang berkasnya menjalankan trigger cermin, yang mengosongkan kode snippet lama
  -- tanpa baris berkas. Isi lamanya harus ditulis setelah itu.
  for c in
    select f.* from (
      select distinct on (entity_id) entity_type, entity_id, action, before
        from public.agent_changes where call_id = p_call and user_id = p_user
       order by entity_id, id) f
     order by f.entity_type = 'snippet'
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
