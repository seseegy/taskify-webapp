-- =============================================================================
-- Lampiran: `storage_key` wajib berada di bawah prefix pemilik baris
-- =============================================================================
-- Kedua klien membuat key `<user_id>/<attachment_id>/<nama>` (webapp src/lib/files.ts,
-- APK core/domain files/Files.kt), dan Edge Function `files` hanya menandatangani key di bawah
-- `<uid>/`. Tetapi kolomnya sendiri tidak dibatasi: user terautentikasi bisa meng-INSERT baris
-- miliknya dengan `storage_key` milik user LAIN. Cron `files` (cleanup) lalu menghapus objek R2
-- dari key itu (baris yatim/kedaluwarsa) → berkas korban hilang permanen.
--
-- Perbaikan:
--   1. CHECK: segmen 1 = user_id, segmen 2 = id baris. Ditambahkan NOT VALID agar baris lama
--      yang mungkin melanggar tidak menggagalkan migrasi; baris baru/ubahan tetap diperiksa.
--      Validasi dicoba di akhir — gagal = ada baris lama yang perlu diperiksa manual (NOTICE).
--   2. attachments_to_purge: key yang tidak berprefix pemilik dikembalikan sebagai NULL →
--      cleanup hanya menghapus BARIS-nya, tidak pernah menyentuh objek R2 orang lain.
--   3. attachment_keys: hanya key berprefix pemilik yang dianggap "dikenal", supaya baris palsu
--      tidak bisa melindungi objek yatim dari pembersihan.
-- =============================================================================

alter table public.attachments
  drop constraint if exists attachments_storage_key_owner;
alter table public.attachments
  add constraint attachments_storage_key_owner check (
    split_part(storage_key, '/', 1) = user_id::text
    and split_part(storage_key, '/', 2) = id::text
  ) not valid;

create or replace function public.attachments_to_purge(p_limit integer default 500)
returns table (id uuid, storage_key text)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id,
         case
           when split_part(a.storage_key, '/', 1) = a.user_id::text
            and split_part(a.storage_key, '/', 2) = a.id::text
           then a.storage_key
         end
    from public.attachments a
   where (a.deleted_at is not null and a.deleted_at < now() - interval '1 hour')
      or (a.status <> 'uploaded' and a.received_at < now() - interval '2 days')
      or (a.entity_type = 'task' and not exists (
            select 1 from public.tasks e where e.id = a.entity_id
             and (e.deleted_at is null or e.deleted_at > now() - interval '30 days')))
      or (a.entity_type = 'journal_entry' and not exists (
            select 1 from public.journal_entries e where e.id = a.entity_id
             and (e.deleted_at is null or e.deleted_at > now() - interval '30 days')))
      or (a.entity_type = 'transaction' and not exists (
            select 1 from public.transactions e where e.id = a.entity_id
             and (e.deleted_at is null or e.deleted_at > now() - interval '30 days')))
      or (a.entity_type = 'snippet' and not exists (
            select 1 from public.snippets e where e.id = a.entity_id
             and (e.deleted_at is null or e.deleted_at > now() - interval '30 days')))
      or (a.entity_type = 'code_project' and not exists (
            select 1 from public.code_projects e where e.id = a.entity_id
             and (e.deleted_at is null or e.deleted_at > now() - interval '30 days')))
   limit p_limit;
$$;

create or replace function public.attachment_keys(p_keys text[])
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select storage_key
    from public.attachments
   where storage_key = any (p_keys)
     and split_part(storage_key, '/', 1) = user_id::text
     and split_part(storage_key, '/', 2) = id::text;
$$;

revoke execute on function public.attachments_to_purge(integer) from public, anon, authenticated;
revoke execute on function public.attachment_keys(text[]) from public, anon, authenticated;
grant execute on function public.attachments_to_purge(integer) to service_role;
grant execute on function public.attachment_keys(text[]) to service_role;

do $$
begin
  alter table public.attachments validate constraint attachments_storage_key_owner;
exception when check_violation then
  raise notice 'attachments_storage_key_owner: ada baris lama dengan storage_key di luar prefix pemiliknya. '
    'Periksa: select id, user_id, storage_key from public.attachments '
    'where split_part(storage_key, ''/'', 1) <> user_id::text or split_part(storage_key, ''/'', 2) <> id::text;';
end;
$$;
