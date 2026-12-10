-- =============================================================================
-- Jadwalkan pembersihan sampel VPS (jalankan MANUAL di SQL Editor, sekali)
-- =============================================================================
-- Bukan migrasi: pg_cron hanya ada di project Supabase, tidak di PGlite/CI.
-- Tanpa ini, `vps_samples` tumbuh terus dan kuota tabel habis dalam ~6 minggu
-- pada 5 host / 60 detik (10.080 baris per host per minggu).
--
-- Retensi 7 hari = angka yang sama dengan yang dijanjikan UI ("grafik 7 hari").
-- =============================================================================

create extension if not exists pg_cron;

-- 03:10 UTC = 10:10 WIB: di luar jam sibuk, dan tidak bertabrakan dengan
-- pembersih lampiran/tempfile yang berjalan lebih awal.
select cron.schedule(
  'taskify-vps-prune',
  '10 3 * * *',
  $$ select public.vps_prune(7); $$
);

-- ---------------------------------------------------------------------------
-- Cek & perawatan
-- ---------------------------------------------------------------------------
-- Riwayat:      select * from cron.job_run_details where jobname = 'taskify-vps-prune'
--               order by start_time desc limit 10;
-- Sisa baris:   select count(*), pg_size_pretty(pg_total_relation_size('public.vps_samples'))
--               from public.vps_samples;
-- Ubah retensi: select cron.unschedule('taskify-vps-prune');
--               -- lalu jalankan ulang schedule di atas dengan angka lain.
-- Hentikan:     select cron.unschedule('taskify-vps-prune');
