-- =============================================================================
-- Nama custom (slug) untuk tautan publik: Berkas publik & snippet publik
-- =============================================================================
-- Tautan Berkas publik selama ini memakai token acak 43 karakter. Sekarang pemilik boleh
-- memberi nama custom: /unduh/<slug>. Token lama TETAP berlaku (slug adalah alias tambahan),
-- jadi tautan yang sudah dibagikan tidak rusak.
--
-- Snippet Vault mendapat tautan publik /snippet/<slug> lewat tabel public_snippets:
-- satu snippet punya paling banyak satu tautan publik; menghapus barisnya = mencabut tautan.
-- Isi snippet dibaca server dari tabel snippets saat tautan dibuka, jadi perubahan kode
-- langsung terlihat dan snippet yang dihapus langsung membuat tautan mati.
--
-- Slug unik per jenis tautan (slug Berkas dan slug snippet boleh sama karena jalurnya beda).
-- Format ditegakkan di sini (huruf kecil, angka, tanda hubung; 3–60 karakter); daftar kata
-- cadangan ditegakkan Edge Function. Semua tulisan lewat fungsi service_role di bawah,
-- sama seperti temp_files: klien tidak menulis tabel-tabel ini langsung.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Berkas publik: kolom slug
-- -----------------------------------------------------------------------------
alter table public.temp_files
  add column slug text check (
    slug is null
    or (char_length(slug) between 3 and 60 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
  );

-- Unik di antara berkas yang masih hidup; berkas terhapus/kedaluwarsa yang sudah dibersihkan
-- barisnya membebaskan slug-nya.
create unique index temp_files_slug_key
  on public.temp_files (slug)
  where slug is not null and deleted_at is null;

-- -----------------------------------------------------------------------------
-- Snippet publik
-- -----------------------------------------------------------------------------
create table public.public_snippets (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  snippet_id uuid not null unique references public.snippets (id) on delete cascade,
  slug       text not null unique check (
               char_length(slug) between 3 and 60 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
             ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index public_snippets_user_id_idx on public.public_snippets (user_id);

create trigger set_updated_at before update on public.public_snippets
  for each row execute function public.set_updated_at();

alter table public.public_snippets enable row level security;
alter table public.public_snippets force row level security;
revoke all on public.public_snippets from anon, authenticated;
grant select on public.public_snippets to authenticated;

create policy "owner_select" on public.public_snippets for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "mfa_aal2" on public.public_snippets as restrictive for all to authenticated
  using ((select public.mfa_satisfied()))
  with check ((select public.mfa_satisfied()));

-- -----------------------------------------------------------------------------
-- Ketersediaan slug (dipakai Edge Function sebelum menyimpan; unik tetap ditegakkan indeks)
-- -----------------------------------------------------------------------------
create or replace function public.public_slug_available(p_kind text, p_slug text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case p_kind
    when 'tempfile' then not exists (
      select 1 from public.temp_files f where f.slug = p_slug and f.deleted_at is null
    )
    when 'snippet' then not exists (
      select 1 from public.public_snippets s where s.slug = p_slug
    )
    else false
  end;
$$;

-- -----------------------------------------------------------------------------
-- Berkas publik: pasang/ganti slug (null = lepas slug, token tetap berlaku)
-- -----------------------------------------------------------------------------
create or replace function public.temp_file_set_slug(p_user uuid, p_id uuid, p_slug text)
returns public.temp_files
language plpgsql
security definer
set search_path = ''
as $$
declare
  f public.temp_files;
begin
  select * into f from public.temp_files
   where id = p_id and user_id = p_user and deleted_at is null for update;
  if not found then
    raise exception 'Berkas tidak ditemukan' using errcode = 'TF002';
  end if;
  if f.expires_at is not null and f.expires_at <= now() then
    raise exception 'Berkas sudah kedaluwarsa' using errcode = 'TF003';
  end if;
  if p_slug is not null then
    if char_length(p_slug) not between 3 and 60 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
      raise exception 'Nama tautan tidak valid' using errcode = 'TF007';
    end if;
    if exists (
      select 1 from public.temp_files o
       where o.slug = p_slug and o.deleted_at is null and o.id <> p_id
    ) then
      raise exception 'Nama tautan sudah dipakai' using errcode = 'TF006';
    end if;
  end if;
  update public.temp_files set slug = p_slug where id = p_id returning * into f;
  return f;
end;
$$;

-- -----------------------------------------------------------------------------
-- Berkas publik: resolusi token ATAU slug (token didahulukan bila cocok pola token)
-- -----------------------------------------------------------------------------
create or replace function public.temp_file_resolve(p_token text, p_count boolean default false)
returns table (
  id uuid, file_name text, mime_type text, size_bytes bigint, storage_key text,
  expires_at timestamptz, created_at timestamptz, etag text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_token is null then
    return;
  end if;
  select f.id into v_id
    from public.temp_files f
   where f.status = 'ready' and f.is_public
     and f.deleted_at is null and (f.expires_at is null or f.expires_at > now())
     and (f.share_token = p_token or f.slug = p_token)
   order by (f.share_token = p_token) desc
   limit 1;
  if v_id is null then
    return;
  end if;
  if p_count then
    return query
      with hit as (
        update public.temp_files f
           set download_count = f.download_count + 1, last_download_at = now()
         where f.id = v_id
        returning f.id, f.file_name, f.mime_type, f.size_bytes, f.storage_key, f.expires_at, f.created_at, f.etag
      )
      select * from hit;
  else
    return query
      select f.id, f.file_name, f.mime_type, f.size_bytes, f.storage_key, f.expires_at, f.created_at, f.etag
        from public.temp_files f
       where f.id = v_id;
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Snippet publik: pasang/ganti slug, cabut, dan baca publik
-- -----------------------------------------------------------------------------
create or replace function public.snippet_public_set(p_user uuid, p_snippet uuid, p_slug text)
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
  if char_length(p_slug) not between 3 and 60 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Nama tautan tidak valid' using errcode = 'TF007';
  end if;
  if exists (
    select 1 from public.public_snippets o where o.slug = p_slug and o.snippet_id <> p_snippet
  ) then
    raise exception 'Nama tautan sudah dipakai' using errcode = 'TF006';
  end if;
  insert into public.public_snippets (id, user_id, snippet_id, slug)
  values (gen_random_uuid(), p_user, p_snippet, p_slug)
  on conflict (snippet_id) do update set slug = excluded.slug
  returning * into r;
  return r;
end;
$$;

create or replace function public.snippet_public_revoke(p_user uuid, p_snippet uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  with d as (
    delete from public.public_snippets where user_id = p_user and snippet_id = p_snippet
    returning 1
  )
  select exists (select 1 from d);
$$;

-- Yang boleh dibaca publik: hanya isi snippet yang tautannya masih ada dan snippet-nya hidup.
create or replace function public.snippet_public_resolve(p_slug text)
returns table (
  title text, language text, code text, description text, updated_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.title, s.language, s.code, s.description, s.updated_at
    from public.public_snippets p
    join public.snippets s on s.id = p.snippet_id
   where p.slug = p_slug and s.deleted_at is null;
$$;

-- Semua fungsi di atas hanya untuk Edge Function (service_role).
do $$
declare
  fn text;
begin
  foreach fn in array array[
    'public.public_slug_available(text, text)',
    'public.temp_file_set_slug(uuid, uuid, text)',
    'public.snippet_public_set(uuid, uuid, text)',
    'public.snippet_public_revoke(uuid, uuid)',
    'public.snippet_public_resolve(text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$$;
