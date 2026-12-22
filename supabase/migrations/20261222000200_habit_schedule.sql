-- =============================================================================
-- Taskify — Jadwal kebiasaan
-- =============================================================================
-- weekdays : bit 0 = Senin … bit 6 = Minggu; 127 = setiap hari.
-- per_week : > 0 = cukup sekian hari dalam seminggu, hari mana saja (weekdays diabaikan).
--
-- sync-config.yaml memakai SELECT *, jadi Sync Streams TIDAK perlu di-deploy ulang untuk kolom ini.
-- Baris lama mendapat nilai bawaan; aplikasi menganggap kolom kosong sebagai "setiap hari".
-- =============================================================================
alter table public.habits
  add column weekdays smallint not null default 127 check (weekdays between 1 and 127),
  add column per_week smallint not null default 0 check (per_week between 0 and 7);
