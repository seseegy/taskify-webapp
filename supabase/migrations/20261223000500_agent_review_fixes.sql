-- =============================================================================
-- Agen AI — perbaikan hasil review tahap 1–3
-- =============================================================================
--   * agent_undo: ditolak bila tugas buatan agen sudah diisi subtugas, lampiran, label, atau tautan oleh pengguna.
--   * file_update: agen hanya bisa MEMPERPANJANG masa berlaku, dan alamat khusus lama tidak hidup lagi.
--   * agent_tokens: memperpanjang token yang sudah berakhir ikut dihitung dalam batas 10 agen aktif.
--   * habit_counts: spasi khusus (NBSP) memisahkan kata, seperti di APK.
-- Hak akses fungsi yang diganti tidak berubah.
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
    execute format('select updated_at from public.%I where id = $1 and user_id = $2 for update', public.agent_entity_table(c.entity_type))
      into current_at using c.entity_id, p_user;
    if current_at is distinct from c.after_updated_at then return 'conflict'; end if;
  end loop;
  if touched = 0 then return 'not_found'; end if;

  select bool_or(f.action = 'update') into has_update
    from (select distinct on (entity_id) action from public.agent_changes
           where call_id = p_call order by entity_id, id) f;

  -- Tugas yang dibuat panggilan ini bisa sudah diisi pengguna. Menambah subtugas tidak mengubah induknya, jadi
  -- tidak terlihat dari updated_at, padahal ikut hilang (dihapus: cascade; ke Sampah: tersembunyi).
  if exists (
    select 1 from (select distinct on (entity_id) entity_id, action from public.agent_changes
                    where call_id = p_call and entity_type = 'task' order by entity_id, id) t
     where t.action = 'create' and (
       exists (select 1 from public.tasks s where s.parent_id = t.entity_id and (has_update or s.deleted_at is null)
                 and not exists (select 1 from public.agent_changes h where h.call_id = p_call and h.entity_id = s.id))
       or has_update and (
         exists (select 1 from public.attachments x where x.entity_type = 'task' and x.entity_id = t.entity_id)
         or exists (select 1 from public.taggings x where x.entity_type = 'task' and x.entity_id = t.entity_id)
         or exists (select 1 from public.entity_links x where (x.source_type = 'task' and x.source_id = t.entity_id)
                                                           or (x.target_type = 'task' and x.target_id = t.entity_id))))
  ) then return 'conflict'; end if;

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
    tbl := public.agent_entity_table(c.entity_type);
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

  -- Isinya kini persis seperti sebelum panggilan ini, hanya updated_at yang baru. Panggilan agen sebelumnya
  -- yang berakhir di keadaan itu harus tetap bisa diurungkan juga.
  for c in
    select distinct on (entity_id) entity_type, entity_id, action, (before ->> 'updated_at')::timestamptz as before_at
      from public.agent_changes where call_id = p_call and user_id = p_user
     order by entity_id, id
  loop
    if c.action = 'update' then
      execute format('update public.agent_changes h set after_updated_at = t.updated_at from public.%I t
                       where t.id = $1 and h.entity_id = $1 and h.user_id = $2 and h.call_id <> $3 and h.after_updated_at = $4',
                     public.agent_entity_table(c.entity_type)) using c.entity_id, p_user, p_call, c.before_at;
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
  v_expires_at timestamptz;
begin
  select is_public, expires_at into v_public, v_expires_at from public.temp_files where id = p_id and user_id = v_user for update;
  if p_public or (v_public and p_set_expiry and p_public is distinct from false) then
    perform agent_private.require_scope('files:share');
  end if;
  -- Berkas yang kedaluwarsa dihapus permanen, jadi memperpendek masa berlaku sama dengan menghapus.
  if p_set_expiry and p_expires_at is not null and (v_expires_at is null or p_expires_at < v_expires_at) then
    raise exception 'Masa berlaku hanya bisa diperpanjang' using errcode = 'AG003';
  end if;
  -- Alamat khusus yang lama tidak boleh hidup lagi saat dibagikan ulang.
  if p_public and not v_public then
    update public.temp_files set slug = null where id = p_id and user_id = v_user;
  end if;
  perform public.temp_file_update(v_user, p_id, p_name, p_public, p_set_expiry, p_expires_at,
                                  case when p_public and not v_public then p_token end);
end;
$$;

create or replace function public.agent_token_revive()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('agent_tokens:' || new.user_id::text, 0));
  if (select count(*) from public.agent_tokens
       where user_id = new.user_id and id <> new.id and revoked_at is null
         and (expires_at is null or expires_at > now())) >= 10 then
    raise exception 'Sudah 10 agen aktif' using errcode = 'AG001';
  end if;
  return new;
end;
$$;
revoke all on function public.agent_token_revive() from public, anon, authenticated;
create trigger agent_token_revive before update of expires_at on public.agent_tokens
  for each row when (new.revoked_at is null and old.expires_at <= now()
                     and (new.expires_at is null or new.expires_at > now()))
  execute function public.agent_token_revive();

create or replace function agent_private.habit_counts(p_from date)
returns table (r jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := agent_private.require_scope('habits:read');
begin
  return query
  with h as (
    select id, metric, keywords from public.habits
     where user_id = v_user and deleted_at is null
       and metric in ('journal', 'tasks', 'notes', 'spending', 'words', 'mention')
  ),
  events(metric, day, n, locked) as (
    select 'journal', entry_date, 1, false from public.journal_entries where user_id = v_user and deleted_at is null
    union all
    select 'words', entry_date,
           case when enc is null then (select count(*)::int from regexp_split_to_table(content, '[\s\u00a0\u2007\u202f]+') w where w ~ '[[:alnum:]]') else 0 end,
           enc is not null
      from public.journal_entries where user_id = v_user and deleted_at is null
    union all
    select 'tasks', (completed_at at time zone 'Asia/Jakarta')::date, 1, false from public.tasks
     where user_id = v_user and deleted_at is null and parent_id is null and status = 'done' and completed_at is not null
    union all
    select 'notes', (created_at at time zone 'Asia/Jakarta')::date, 1, false from public.notes where user_id = v_user and deleted_at is null
    union all
    select 'spending', occurred_on, 1, false from public.transactions where user_id = v_user and deleted_at is null and kind = 'expense'
  ),
  texts(day, body) as (
    select entry_date, lower(coalesce(title, '') || chr(10) || content) from public.journal_entries where user_id = v_user and deleted_at is null
    union all
    select (completed_at at time zone 'Asia/Jakarta')::date, lower(title || chr(10) || coalesce(notes, '')) from public.tasks
     where user_id = v_user and deleted_at is null and status = 'done' and completed_at is not null
    union all
    select coalesce(note_date, (created_at at time zone 'Asia/Jakarta')::date), lower(coalesce(title, '') || chr(10) || content)
      from public.notes where user_id = v_user and deleted_at is null
  ),
  -- Kata utuh: "lari" tidak cocok dengan "pelarian".
  patterns as (
    select h.id, '(^|[^[:alnum:]])(' || string_agg(regexp_replace(k.word, '([][\\^$.|?*+(){}-])', '\\\1', 'g'), '|') || ')($|[^[:alnum:]])' as pattern
      from h cross join lateral (
        -- Seperti di APK: tanpa kembar, 20 kata kunci pertama.
        select w.word from (
          select regexp_replace(btrim(lower(x), E' \t\r\n'), '\s+', ' ', 'g') as word, ord
            from regexp_split_to_table(h.keywords, '[,\n]') with ordinality as s(x, ord)) w
         where w.word <> '' group by w.word order by min(w.ord) limit 20) k
     where h.metric = 'mention'
     group by h.id
  ),
  counted(id, day, n, locked) as (
    select h.id, e.day, sum(e.n)::int, bool_or(e.locked) from h join events e on e.metric = h.metric group by h.id, e.day
    union all
    select p.id, t.day, (count(*) filter (where t.body ~ p.pattern))::int, false from patterns p cross join texts t group by p.id, t.day
  )
  select jsonb_build_object(
    'habit_id', c.id,
    'since', min(c.day),
    'days', coalesce(jsonb_object_agg(c.day, c.n) filter (where c.day >= p_from and c.n > 0), '{}'::jsonb),
    'blind', coalesce(jsonb_agg(c.day) filter (where c.day >= p_from and c.locked), '[]'::jsonb))
    from counted c group by c.id;
end;
$$;
