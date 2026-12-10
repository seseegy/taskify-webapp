-- Jadwal pembersihan sampel VPS. Dibuat sebagai migrasi (bukan SQL Editor manual) supaya
-- ikut tercatat: `supabase db push` berlaku untuk project mana pun tanpa langkah manual.
-- pg_cron tersedia di Supabase; `cron.schedule` idempoten per jobname.
create extension if not exists pg_cron;

select cron.schedule(
  'taskify-vps-prune',
  '10 3 * * *',
  $$ select public.vps_prune(7); $$
);
