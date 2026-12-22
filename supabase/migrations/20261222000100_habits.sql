-- =============================================================================
-- Taskify — Pelacak kebiasaan
-- =============================================================================
-- `habits`     : kebiasaan + targetnya.
-- `habit_days` : hasil per hari yang TIDAK bisa dihitung dari data tersinkron lain:
--                * pemakaian HP (sosmed, game, belajar, fokus, …) → satu baris per perangkat,
--                  `device` = sidik acak perangkat;
--                * isian / koreksi manual → `device` = 'manual' (mengalahkan hasil otomatis).
--
-- PRIVASI: nama aplikasi, jam buka, dan daftar sesi TETAP di HP. Yang sampai ke sini hanya satu
-- angka per kebiasaan per hari. Kebiasaan yang bersumber dari jurnal/tugas/catatan dihitung di
-- aplikasi dari tabel yang sudah tersinkron, jadi tidak punya baris di `habit_days`.
--
-- Tidak ada UNIQUE (habit_id, day, device): dua perangkat offline bisa menulis baris yang sama
-- (aturan "hindari UNIQUE di data yang bisa diedit"); aplikasi memakai id turunan yang tetap dan
-- mengambil baris terbaru bila tetap ada yang kembar.
--
-- Setelah migrasi: deploy ulang powersync/sync-config.yaml (docs/SETUP.md §18) SEBELUM memakai
-- fitur ini, kalau tidak baris baru hilang lagi dari perangkat setelah terunggah.
-- =============================================================================

create table public.habits (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 80),
  -- Sumber angka (mis. 'journal', 'social', 'manual'). Tidak dibatasi daftar supaya aplikasi baru
  -- bisa menambah sumber tanpa migrasi; aplikasi lama mengabaikan yang tidak dikenalnya.
  metric     text not null check (char_length(metric) between 1 and 40),
  -- 'min' = capai paling sedikit target; 'max' = jangan lewati target.
  goal       text not null check (goal in ('min', 'max')),
  target     integer not null check (target between 0 and 100000),
  -- Kata kunci dipisah koma untuk sumber 'mention'.
  keywords   text not null default '' check (char_length(keywords) <= 300),
  notify     boolean not null default true,
  position   double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index habits_user_id_idx on public.habits (user_id);

create table public.habit_days (
  id         uuid primary key,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  habit_id   uuid not null references public.habits (id) on delete cascade,
  day        date not null,
  device     text not null check (char_length(device) between 1 and 40),
  value      integer not null check (value between 0 and 100000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index habit_days_user_id_idx on public.habit_days (user_id);
create index habit_days_habit_day_idx on public.habit_days (habit_id, day);

create constraint trigger habit_days_ref_owner
  after insert or update of habit_id, user_id on public.habit_days
  for each row execute function public.check_ref_owner('habit_id', 'habits');

-- updated_at, RLS, grant, publication (pola yang sama dengan tabel lain)
do $$
declare
  t text;
  r text;
begin
  foreach t in array array['habits', 'habit_days'] loop
    execute format(
      'create trigger set_updated_at before update on public.%I
         for each row execute function public.set_updated_at()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format(
      'create policy "owner_select" on public.%I for select to authenticated
         using ((select auth.uid()) = user_id)', t);
    execute format(
      'create policy "owner_insert" on public.%I for insert to authenticated
         with check ((select auth.uid()) = user_id)', t);
    execute format(
      'create policy "owner_update" on public.%I for update to authenticated
         using ((select auth.uid()) = user_id)
         with check ((select auth.uid()) = user_id)', t);
    execute format(
      'create policy "owner_delete" on public.%I for delete to authenticated
         using ((select auth.uid()) = user_id)', t);
    -- Migrasi mfa_enforce hanya mengenai tabel yang SUDAH ada saat itu
    execute format(
      'create policy "mfa_aal2" on public.%I as restrictive for all to authenticated
         using ((select public.mfa_satisfied()))
         with check ((select public.mfa_satisfied()))', t);
    execute format('alter table public.%I replica identity full', t);
    execute format('alter publication powersync add table public.%I', t);
    for r in select rolname from pg_roles where rolname like 'powersync%' loop
      execute format('grant select on public.%I to %I', t, r);
    end loop;
  end loop;
end;
$$;
