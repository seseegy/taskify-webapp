-- =============================================================================
-- Vault Kode ala Gist: snippet multi-berkas + visibilitas Privat/Rahasia/Publik
-- + riwayat revisi
-- =============================================================================
-- Snippet yang semula satu berkas (kolom language+code di tabel snippets) menjadi
-- multi-berkas lewat tabel tersinkron `snippet_files`. Kolom lama TIDAK dibuang:
-- trigger cermin menjaga snippets.language/code tetap sama dengan berkas pertama,
-- sehingga klien lama dan pencarian lama tetap bekerja selama masa transisi.
--
-- Visibilitas tautan (/snippet/<kunci>) memakai tabel public_snippets yang sudah ada:
--   privat  → tidak ada baris (tautan tidak ada)
--   rahasia → baris visibility='secret' + secret_token acak 43 karakter (256 bit);
--             hanya yang punya tautan yang bisa membaca, tidak terdaftar di mana pun
--   publik  → baris visibility='public' + slug custom seperti sebelumnya
-- Token rahasia disimpan apa adanya di tabel server-only ini (pola yang sama dengan
-- temp_files.share_token) agar pemilik bisa menyalin tautannya lagi kapan pun.
--
-- Riwayat revisi dicatat server: setiap perubahan judul/deskripsi/berkas yang benar-benar
-- mengubah isi menghasilkan satu snapshot di `snippet_revisions` (maks. 50 per snippet).
-- Tabel ini server-only (tidak disinkron); pemilik membaca & memulihkannya lewat
-- Edge Function `snippets`. Snapshot tidak memuat atribusi siapa pun — Vault ini
-- satu pemilik, tidak ada user lain.
-- =============================================================================

-- -------------------------------------------------------------------------------
-- Nama berkas bawaan dari judul + bahasa (dipakai backfill & cadangan resolusi)
-- -------------------------------------------------------------------------------
create or replace function public.snippet_file_name(p_title text, p_language text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(nullif(left(trim(both '-' from regexp_replace(lower(coalesce(p_title, '')), '[^a-z0-9]+', '-', 'g')), 60), ''), 'snippet')
    || '.' || case p_language
      when 'bash' then 'sh' when 'javascript' then 'js' when 'typescript' then 'ts'
      when 'jsx' then 'jsx' when 'tsx' then 'tsx' when 'python' then 'py'
      when 'go' then 'go' when 'rust' then 'rs' when 'java' then 'java'
      when 'kotlin' then 'kt' when 'php' then 'php' when 'ruby' then 'rb'
      when 'csharp' then 'cs' when 'c' then 'c' when 'cpp' then 'cpp'
      when 'swift' then 'swift' when 'dart' then 'dart' when 'sql' then 'sql'
      when 'json' then 'json' when 'yaml' then 'yml' when 'toml' then 'toml'
      when 'ini' then 'ini' when 'markdown' then 'md' when 'markup' then 'html'
      when 'css' then 'css' when 'scss' then 'scss' when 'docker' then 'dockerfile'
      when 'nginx' then 'conf' when 'graphql' then 'graphql' when 'powershell' then 'ps1'
      else 'txt'
    end;
$$;
revoke all on function public.snippet_file_name(text, text) from public, anon, authenticated;

-- -------------------------------------------------------------------------------
-- Berkas snippet (tersinkron)
-- -------------------------------------------------------------------------------
create table public.snippet_files (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  snippet_id uuid not null references public.snippets (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  language   text not null default 'plaintext' check (char_length(language) between 1 and 40),
  code       text not null default '' check (char_length(code) <= 262144),
  position   double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index snippet_files_user_id_idx on public.snippet_files (user_id);
create index snippet_files_snippet_idx on public.snippet_files (snippet_id, position);

-- Berkas harus menempel ke snippet milik user yang sama (pola config_check_owner).
create or replace function public.snippet_files_check_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.snippets s where s.id = new.snippet_id and s.user_id = new.user_id
  ) then
    raise exception 'snippet_files.snippet_id harus snippet milik user yang sama'
      using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke all on function public.snippet_files_check_owner() from public, anon, authenticated;

create trigger snippet_files_owner before insert or update of snippet_id, user_id
  on public.snippet_files for each row execute function public.snippet_files_check_owner();

-- Cermin berkas pertama ke kolom lama snippets.language/code.
create or replace function public.snippet_files_mirror()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_snippet uuid := coalesce(new.snippet_id, old.snippet_id);
  v_lang text;
  v_code text;
begin
  select f.language, f.code into v_lang, v_code
    from public.snippet_files f
   where f.snippet_id = v_snippet and f.deleted_at is null
   order by f.position, f.created_at, f.id
   limit 1;
  update public.snippets
     set language = coalesce(v_lang, 'plaintext'), code = coalesce(v_code, '')
   where id = v_snippet;
  return null;
end;
$$;
revoke all on function public.snippet_files_mirror() from public, anon, authenticated;

create trigger snippet_files_mirror after insert or update or delete
  on public.snippet_files for each row execute function public.snippet_files_mirror();

-- -------------------------------------------------------------------------------
-- Riwayat revisi (server-only)
-- -------------------------------------------------------------------------------
create table public.snippet_revisions (
  id           uuid primary key,
  -- Urutan revisi yang pasti (created_at bisa sama dalam satu transaksi)
  seq          bigint generated always as identity,
  user_id      uuid not null references auth.users (id) on delete cascade,
  snippet_id   uuid not null references public.snippets (id) on delete cascade,
  snapshot     jsonb not null,
  content_hash text not null,
  created_at   timestamptz not null default now()
);
create index snippet_revisions_snippet_idx on public.snippet_revisions (snippet_id, created_at desc);

alter table public.snippet_revisions enable row level security;
alter table public.snippet_revisions force row level security;
revoke all on public.snippet_revisions from anon, authenticated;

create or replace function public.snippet_snapshot_revision(p_snippet uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.snippets;
  v_snapshot jsonb;
  v_hash text;
begin
  select * into s from public.snippets where id = p_snippet;
  if not found or s.deleted_at is not null then
    return;
  end if;
  v_snapshot := jsonb_build_object(
    'title', s.title,
    'description', s.description,
    'files', coalesce((
      select jsonb_agg(
               jsonb_build_object('name', f.name, 'language', f.language, 'code', f.code, 'position', f.position)
               order by f.position, f.created_at, f.id)
        from public.snippet_files f
       where f.snippet_id = p_snippet and f.deleted_at is null
    ), '[]'::jsonb)
  );
  v_hash := md5(v_snapshot::text);
  -- Isi sama dengan revisi terakhir (mis. favorit diganti, atau cermin berkas) → bukan revisi baru.
  if (select r.content_hash from public.snippet_revisions r
       where r.snippet_id = p_snippet order by r.seq desc limit 1) = v_hash then
    return;
  end if;
  insert into public.snippet_revisions (id, user_id, snippet_id, snapshot, content_hash)
  values (gen_random_uuid(), s.user_id, p_snippet, v_snapshot, v_hash);
  -- Simpan 50 revisi terakhir saja.
  delete from public.snippet_revisions r
   where r.snippet_id = p_snippet
     and r.id not in (
       select r2.id from public.snippet_revisions r2
        where r2.snippet_id = p_snippet
        order by r2.seq desc limit 50
     );
end;
$$;
revoke all on function public.snippet_snapshot_revision(uuid) from public, anon, authenticated;

create or replace function public.snippet_revision_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'snippet_files' then
    perform public.snippet_snapshot_revision(coalesce(new.snippet_id, old.snippet_id));
  else
    perform public.snippet_snapshot_revision(new.id);
  end if;
  return null;
end;
$$;
revoke all on function public.snippet_revision_trigger() from public, anon, authenticated;

create trigger snippets_revision after insert or update of title, description, deleted_at
  on public.snippets for each row execute function public.snippet_revision_trigger();
create trigger snippet_files_revision after insert or update or delete
  on public.snippet_files for each row execute function public.snippet_revision_trigger();

-- -------------------------------------------------------------------------------
-- Visibilitas: public_snippets mendapat mode rahasia (token) di samping publik (slug)
-- -------------------------------------------------------------------------------
alter table public.public_snippets
  add column visibility text not null default 'public' check (visibility in ('public', 'secret')),
  add column secret_token text check (secret_token is null or secret_token ~ '^[A-Za-z0-9_-]{43}$');
alter table public.public_snippets alter column slug drop not null;
alter table public.public_snippets drop constraint public_snippets_slug_key;
create unique index public_snippets_slug_key on public.public_snippets (slug) where slug is not null;
create unique index public_snippets_secret_token_key on public.public_snippets (secret_token) where secret_token is not null;
alter table public.public_snippets add constraint public_snippets_visibility_shape check (
  (visibility = 'public' and slug is not null and secret_token is null)
  or (visibility = 'secret' and slug is null and secret_token is not null)
);

-- Pasang/ganti visibilitas. 'private' menghapus baris (tautan mati) dan mengembalikan null.
create or replace function public.snippet_link_set(
  p_user uuid, p_snippet uuid, p_visibility text, p_slug text, p_token text
)
returns public.public_snippets
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.public_snippets;
begin
  if not exists (
    select 1 from public.snippets s
     where s.id = p_snippet and s.user_id = p_user and s.deleted_at is null
  ) then
    raise exception 'Snippet tidak ditemukan' using errcode = 'TF002';
  end if;
  if p_visibility = 'private' then
    delete from public.public_snippets where user_id = p_user and snippet_id = p_snippet;
    return null;
  elsif p_visibility = 'public' then
    if p_slug is null or char_length(p_slug) not between 3 and 60 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
      raise exception 'Nama tautan tidak valid' using errcode = 'TF007';
    end if;
    if exists (
      select 1 from public.public_snippets o where o.slug = p_slug and o.snippet_id <> p_snippet
    ) then
      raise exception 'Nama tautan sudah dipakai' using errcode = 'TF006';
    end if;
    insert into public.public_snippets (id, user_id, snippet_id, slug, visibility, secret_token)
    values (gen_random_uuid(), p_user, p_snippet, p_slug, 'public', null)
    on conflict (snippet_id) do update
      set slug = excluded.slug, visibility = 'public', secret_token = null
    returning * into r;
    return r;
  elsif p_visibility = 'secret' then
    if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' then
      raise exception 'Token tautan tidak valid' using errcode = 'TF007';
    end if;
    insert into public.public_snippets (id, user_id, snippet_id, slug, visibility, secret_token)
    values (gen_random_uuid(), p_user, p_snippet, null, 'secret', p_token)
    on conflict (snippet_id) do update
      set slug = null, visibility = 'secret', secret_token = excluded.secret_token
    returning * into r;
    return r;
  end if;
  raise exception 'Visibilitas tidak dikenal' using errcode = 'TF007';
end;
$$;

-- Baca publik: kunci bisa slug (publik) atau token (rahasia). Hanya isi snippet —
-- tanpa id, pemilik, atau data Vault lain. Berkas kosong (data lama sebelum backfill
-- di lingkungan uji) jatuh ke kolom lama sebagai satu berkas.
drop function public.snippet_public_resolve(text);
create or replace function public.snippet_public_resolve(p_key text)
returns table (
  title text, description text, created_at timestamptz, updated_at timestamptz,
  visibility text, files jsonb, revisions jsonb, revision_count bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.title,
    s.description,
    s.created_at,
    s.updated_at,
    p.visibility,
    coalesce((
      select jsonb_agg(
               jsonb_build_object('name', f.name, 'language', f.language, 'code', f.code)
               order by f.position, f.created_at, f.id)
        from public.snippet_files f
       where f.snippet_id = s.id and f.deleted_at is null
    ), jsonb_build_array(jsonb_build_object(
      'name', public.snippet_file_name(s.title, s.language),
      'language', s.language,
      'code', s.code
    ))),
    coalesce((
      select jsonb_agg(x order by seq desc)
        from (
          select jsonb_build_object(
                   'created_at', r.created_at,
                   'file_count', jsonb_array_length(r.snapshot -> 'files')
                 ) as x, r.seq
            from public.snippet_revisions r
           where r.snippet_id = s.id
           order by r.seq desc
           limit 20
        ) sub
    ), '[]'::jsonb),
    (select count(*) from public.snippet_revisions r where r.snippet_id = s.id)
  from public.public_snippets p
  join public.snippets s on s.id = p.snippet_id
 where s.deleted_at is null
   and ((p.visibility = 'public' and p.slug = p_key)
     or (p.visibility = 'secret' and p.secret_token = p_key));
$$;

-- Daftar revisi untuk pemilik (lewat Edge Function).
create or replace function public.snippet_revisions_list(p_user uuid, p_snippet uuid)
returns table (id uuid, created_at timestamptz, title text, file_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.created_at, r.snapshot ->> 'title', jsonb_array_length(r.snapshot -> 'files')
    from public.snippet_revisions r
    join public.snippets s on s.id = r.snippet_id
   where r.snippet_id = p_snippet and s.user_id = p_user
   order by r.seq desc
   limit 50;
$$;

-- Pulihkan snapshot: judul/deskripsi diganti, berkas hidup lama di-soft-delete,
-- berkas snapshot masuk sebagai baris baru (tersinkron seperti suntingan biasa).
create or replace function public.snippet_revision_restore(p_user uuid, p_snippet uuid, p_revision uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_snapshot jsonb;
begin
  select r.snapshot into v_snapshot
    from public.snippet_revisions r
    join public.snippets s on s.id = r.snippet_id
   where r.id = p_revision and r.snippet_id = p_snippet and s.user_id = p_user and s.deleted_at is null;
  if v_snapshot is null then
    raise exception 'Revisi tidak ditemukan' using errcode = 'TF002';
  end if;
  update public.snippets
     set title = left(coalesce(v_snapshot ->> 'title', title), 200),
         description = v_snapshot ->> 'description'
   where id = p_snippet;
  update public.snippet_files set deleted_at = now()
   where snippet_id = p_snippet and deleted_at is null;
  insert into public.snippet_files (id, user_id, snippet_id, name, language, code, position)
  select gen_random_uuid(), p_user, p_snippet,
         left(coalesce(f ->> 'name', 'snippet.txt'), 120),
         left(coalesce(f ->> 'language', 'plaintext'), 40),
         coalesce(f ->> 'code', ''),
         coalesce((f ->> 'position')::double precision, 0)
    from jsonb_array_elements(coalesce(v_snapshot -> 'files', '[]'::jsonb)) f;
  return true;
end;
$$;

-- Fungsi lama yang digantikan snippet_link_set.
drop function public.snippet_public_set(uuid, uuid, text);

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.snippet_link_set(uuid, uuid, text, text, text)',
    'public.snippet_public_resolve(text)',
    'public.snippet_revisions_list(uuid, uuid)',
    'public.snippet_revision_restore(uuid, uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;

-- -------------------------------------------------------------------------------
-- updated_at, RLS, grant, publication untuk snippet_files (pola config_files)
-- -------------------------------------------------------------------------------
create trigger set_updated_at before update on public.snippet_files
  for each row execute function public.set_updated_at();

alter table public.snippet_files enable row level security;
alter table public.snippet_files force row level security;
revoke all on public.snippet_files from anon;
grant select, insert, update, delete on public.snippet_files to authenticated;

create policy "owner_select" on public.snippet_files for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "owner_insert" on public.snippet_files for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "owner_update" on public.snippet_files for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "owner_delete" on public.snippet_files for delete to authenticated
  using ((select auth.uid()) = user_id);
create policy "mfa_aal2" on public.snippet_files as restrictive for all to authenticated
  using ((select public.mfa_satisfied()))
  with check ((select public.mfa_satisfied()));

alter table public.snippet_files replica identity full;
alter publication powersync add table public.snippet_files;

do $$
declare
  r text;
begin
  for r in select rolname from pg_roles where rolname like 'powersync%' loop
    execute format('grant select on public.snippet_files to %I', r);
  end loop;
end;
$$;

-- -------------------------------------------------------------------------------
-- Backfill: setiap snippet lama menjadi snippet satu berkas (revisi awal ikut tercatat)
-- -------------------------------------------------------------------------------
insert into public.snippet_files (id, user_id, snippet_id, name, language, code, position, created_at, updated_at)
select gen_random_uuid(), s.user_id, s.id,
       public.snippet_file_name(s.title, s.language), s.language, s.code, 0,
       s.created_at, s.updated_at
  from public.snippets s
 where not exists (select 1 from public.snippet_files f where f.snippet_id = s.id);
