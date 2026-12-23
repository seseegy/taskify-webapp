-- =============================================================================
-- Agen AI tahap 3 — Keuangan, Jurnal, Kebiasaan
-- =============================================================================
-- Lanjutan 20261223000100/200/300; rancangan: docs/mcptaskify.md.
--
--   * Transaksi yang boleh ditulis agen hanya pemasukan/pengeluaran biasa. Transfer, hutang, dan hasil
--     transaksi berulang punya pasangan di tempat lain yang tidak bisa dijaga dari sini.
--   * Dompet, kategori, dan anggaran hanya dibaca. Hutang & transaksi berulang tetap tertutup.
--   * Jurnal terkunci tidak terlihat sama sekali, sama seperti catatan.
--   * Kebiasaan: agen hanya menulis isian 'manual', dan mendapat HITUNGAN per hari dari jurnal, tugas, catatan,
--     dan transaksi tanpa pernah melihat isinya (agent_private.habit_counts).
-- =============================================================================

alter policy agent_select on public.wallets
  using ((select public.not_agent() or public.agent_can('finance:read')));
alter policy agent_select on public.categories
  using ((select public.not_agent() or public.agent_can('finance:read')));
alter policy agent_select on public.budgets
  using ((select public.not_agent() or public.agent_can('finance:read')));

alter policy agent_select on public.transactions
  using ((select public.not_agent() or public.agent_can('finance:read')));
alter policy agent_insert on public.transactions
  with check ((select public.not_agent())
         or (kind <> 'transfer' and debt_id is null and recurring_id is null and task_id is null
             and (select public.agent_can('finance:write'))));
alter policy agent_update on public.transactions
  using ((select public.not_agent())
         or (kind <> 'transfer' and debt_id is null and recurring_id is null
             and (select public.agent_can('finance:write'))));

alter policy agent_select on public.journal_entries
  using ((select public.not_agent()) or (enc is null and (select public.agent_can('journal:read'))));
alter policy agent_insert on public.journal_entries
  with check ((select public.not_agent()) or (enc is null and (select public.agent_can('journal:write'))));
alter policy agent_update on public.journal_entries
  using ((select public.not_agent()) or (enc is null and (select public.agent_can('journal:write'))));

alter policy agent_select on public.habits
  using ((select public.not_agent() or public.agent_can('habits:read')));
alter policy agent_select on public.habit_days
  using ((select public.not_agent() or public.agent_can('habits:read')));
alter policy agent_insert on public.habit_days
  with check ((select public.not_agent()) or (device = 'manual' and (select public.agent_can('habits:write'))));
alter policy agent_update on public.habit_days
  using ((select public.not_agent()) or (device = 'manual' and (select public.agent_can('habits:write'))));

-- -----------------------------------------------------------------------------
-- Catat perubahan & lupakan saat dikunci atau dihapus permanen
-- -----------------------------------------------------------------------------
alter table public.agent_changes drop constraint agent_changes_entity_type_check;
alter table public.agent_changes add constraint agent_changes_entity_type_check
  check (entity_type in ('task', 'note', 'snippet', 'snippet_file', 'project', 'transaction', 'journal', 'habit_day'));

do $$
declare
  e record;
begin
  for e in select * from (values ('transactions', 'transaction'), ('journal_entries', 'journal'), ('habit_days', 'habit_day')) v(tbl, kind) loop
    execute format('create trigger agent_record_change after insert or update on public.%I
                      for each row when (not public.not_agent()) execute function public.agent_record_change(%L)', e.tbl, e.kind);
    execute format('create trigger agent_forget_deleted after delete on public.%I
                      for each row execute function public.agent_forget_entity()', e.tbl);
  end loop;
end;
$$;
create trigger agent_forget_locked after update of enc on public.journal_entries
  for each row when (new.enc is not null) execute function public.agent_forget_entity();

-- -----------------------------------------------------------------------------
-- Urungkan: seperti 20261223000300, ditambah jenis baru dan bisa mundur beberapa langkah berturut-turut
-- -----------------------------------------------------------------------------
create or replace function public.agent_entity_table(p_type text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_type
    when 'task' then 'tasks' when 'note' then 'notes' when 'snippet' then 'snippets'
    when 'snippet_file' then 'snippet_files' when 'project' then 'code_projects'
    when 'transaction' then 'transactions' when 'journal' then 'journal_entries'
    when 'habit_day' then 'habit_days' end
$$;
revoke all on function public.agent_entity_table(text) from public, anon, authenticated;
grant execute on function public.agent_entity_table(text) to service_role;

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

-- -----------------------------------------------------------------------------
-- Hitungan kebiasaan dari data tersinkron: jumlah per hari, TANPA isi. Aturannya sama dengan
-- HabitRepository.watchContent di APK.
--   days  = {hari: jumlah} sejak p_from · since = hari pertama akun punya data itu
--   blind = hari yang sebagian isinya terkunci, jadi jumlah katanya tidak lengkap
-- -----------------------------------------------------------------------------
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
           case when enc is null then (select count(*)::int from regexp_split_to_table(content, '\s+') w where w ~ '[[:alnum:]]') else 0 end,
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
revoke all on function agent_private.habit_counts(date) from public, anon;
grant execute on function agent_private.habit_counts(date) to authenticated;
