-- =============================================================================
-- VPS: metrik + kredensial SSH untuk terminal
-- =============================================================================
-- Dua hal yang disimpan di sini, dan satu yang SENGAJA tidak:
--
--   vps_hosts      satu baris per VPS: nama, token ingest (hanya hash-nya),
--                  interval, metrik terakhir, dan detail koneksi SSH.
--   vps_samples    deret waktu metrik. 60 detik/host ≈ 10 ribu baris per 7 hari.
--   vps_ssh_keys   kunci PUBLIK per perangkat, supaya perangkat lain tahu kunci
--                  mana yang sudah terdaftar di VPS itu.
--
-- Yang tidak disimpan: kunci privat dan kata sandi SSH. Keduanya hanya ada di
-- perangkat, dienkripsi kunci Keystore. Alasannya bukan sekadar "rahasia tidak
-- boleh di server": kunci privat yang tersinkron berarti satu kebocoran akun
-- Taskify = seluruh VPS pengguna. Konsekuensinya jujur: perangkat baru harus
-- mendaftarkan kuncinya lagi (satu perintah, dari layar host itu).
--
-- Tabel ini SERVER-ONLY (tidak ikut PowerSync): klien hanya boleh SELECT.
-- Semua tulisan lewat Edge Function dengan service_role, karena:
--   * token ingest harus dibuat dan di-hash di server — plaintext-nya hanya
--     boleh muncul sekali, di respons pembuatan;
--   * `last_seen_at`/`last_payload` diisi agent, bukan perangkat;
--   * metrik tidak boleh bisa disuntikkan klien (RLS select-only menutup itu).
-- =============================================================================

create table public.vps_hosts (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 60),

  -- Token ingest: 32 byte acak base64url, disimpan sebagai sha256 hex.
  -- Token acak 256-bit tidak perlu bcrypt — tidak ada tebakan yang mungkin,
  -- dan hash cepat membuat setiap ingest tidak menambah beban CPU server.
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  interval_s    integer not null default 60 check (interval_s between 30 and 3600),

  -- Ambang peringatan disimpan di server, bukan di perangkat: dua perangkat tidak
  -- boleh memberi notifikasi berbeda untuk host yang sama, dan webapp nanti membaca
  -- angka yang sama. 50-100 % untuk CPU/memori/disk; offline 2 menit - 1 hari.
  alert_cpu_pct   smallint not null default 90 check (alert_cpu_pct between 50 and 100),
  alert_mem_pct   smallint not null default 90 check (alert_mem_pct between 50 and 100),
  alert_disk_pct  smallint not null default 90 check (alert_disk_pct between 50 and 100),
  alert_offline_s integer  not null default 300 check (alert_offline_s between 120 and 86400),

  last_seen_at  timestamptz,
  -- Payload mentah terakhir: rincian yang tidak masuk deret waktu (per-mount,
  -- suhu, versi kernel) dibaca dari sini, bukan dari tabel sampel.
  last_payload  jsonb,

  -- SSH untuk terminal. `ssh_host_key` = fingerprint SHA256 base64 kunci host,
  -- diisi setelah koneksi pertama (TOFU) dan dipakai untuk menolak perubahan.
  ssh_host      text check (ssh_host is null or char_length(ssh_host) between 1 and 255),
  ssh_port      integer check (ssh_port is null or ssh_port between 1 and 65535),
  ssh_user      text check (ssh_user is null or char_length(ssh_user) between 1 and 64),
  -- Fingerprint SHA256 (base64) kunci host SSH, diisi setelah koneksi pertama (TOFU).
  -- Disimpan di server supaya semua perangkat menolak perubahan kunci yang sama, bukan
  -- hanya perangkat yang kebetulan menyambung pertama.
  ssh_host_key  text check (ssh_host_key is null or ssh_host_key ~ '^[A-Za-z0-9+/]{43}=?$'),

  created_at    timestamptz not null default now(),
  deleted_at    timestamptz
);
create index vps_hosts_user_idx on public.vps_hosts (user_id) where deleted_at is null;

create table public.vps_samples (
  host_id       uuid not null references public.vps_hosts (id) on delete cascade,
  ts            timestamptz not null,
  cpu_pct       real check (cpu_pct is null or (cpu_pct >= 0 and cpu_pct <= 100)),
  load1         real check (load1 is null or load1 >= 0),
  uptime_s      bigint check (uptime_s is null or uptime_s >= 0),
  mem_total     bigint check (mem_total is null or mem_total >= 0),
  mem_used      bigint check (mem_used is null or mem_used >= 0),
  -- Disk = mount TERBURUK saat itu (yang paling penuh). Rincian per-mount ada
  -- di last_payload; menaruhnya di sini akan melipatgandakan baris tanpa
  -- menambah apa pun pada grafik.
  disk_mount    text,
  disk_used     bigint check (disk_used is null or disk_used >= 0),
  disk_total    bigint check (disk_total is null or disk_total >= 0),
  net_rx_bps    bigint check (net_rx_bps is null or net_rx_bps >= 0),
  net_tx_bps    bigint check (net_tx_bps is null or net_tx_bps >= 0),
  primary key (host_id, ts)
);
-- Pembersih menyapu berdasarkan waktu; PK sudah melayani grafik per host.
create index vps_samples_ts_idx on public.vps_samples (ts);

create table public.vps_ssh_keys (
  host_id       uuid not null references public.vps_hosts (id) on delete cascade,
  -- `DevicePrefs` perangkat; bukan rahasia, hanya pembeda antar perangkat.
  device_id     text not null check (char_length(device_id) between 1 and 64),
  pubkey        text not null check (pubkey ~ '^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa) AAAA'),
  added_at      timestamptz not null default now(),
  primary key (host_id, device_id)
);

-- -----------------------------------------------------------------------------
-- RLS: pemilik boleh membaca, tidak ada yang boleh menulis dari klien.
-- -----------------------------------------------------------------------------
alter table public.vps_hosts enable row level security;
alter table public.vps_hosts force row level security;
revoke all on public.vps_hosts from anon;
grant select on public.vps_hosts to authenticated;
create policy "owner_select" on public.vps_hosts for select to authenticated
  using ((select auth.uid()) = user_id);
-- Akun ber-MFA wajib aal2 untuk tabel ini juga. Aturan yang sama dengan migrasi
-- 20261017000100_mfa_enforce.sql, hanya saja tabel ini dibuat setelahnya sehingga
-- tidak ikut loop di sana. `service_role` melewati RLS, jadi agent tetap bisa menulis.
create policy "mfa_aal2" on public.vps_hosts as restrictive for all to authenticated
  using ((select public.mfa_satisfied()))
  with check ((select public.mfa_satisfied()));

alter table public.vps_samples enable row level security;
alter table public.vps_samples force row level security;
revoke all on public.vps_samples from anon;
grant select on public.vps_samples to authenticated;
-- Subquery ikut RLS `vps_hosts`, jadi ini aman tanpa mengulang cek user_id.
create policy "owner_select" on public.vps_samples for select to authenticated
  using (exists (
    select 1 from public.vps_hosts h
     where h.id = vps_samples.host_id and h.user_id = (select auth.uid())
  ));
create policy "mfa_aal2" on public.vps_samples as restrictive for all to authenticated
  using ((select public.mfa_satisfied()))
  with check ((select public.mfa_satisfied()));

alter table public.vps_ssh_keys enable row level security;
alter table public.vps_ssh_keys force row level security;
revoke all on public.vps_ssh_keys from anon;
grant select on public.vps_ssh_keys to authenticated;
create policy "owner_select" on public.vps_ssh_keys for select to authenticated
  using (exists (
    select 1 from public.vps_hosts h
     where h.id = vps_ssh_keys.host_id and h.user_id = (select auth.uid())
  ));
create policy "mfa_aal2" on public.vps_ssh_keys as restrictive for all to authenticated
  using ((select public.mfa_satisfied()))
  with check ((select public.mfa_satisfied()));

-- -----------------------------------------------------------------------------
-- Retensi. Dipanggil pembersih terjadwal (cron harian), bukan trigger:
-- DELETE massal di dalam transaksi ingest akan memperlambat agent.
-- -----------------------------------------------------------------------------
create or replace function public.vps_prune(p_days integer default 7)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed bigint;
begin
  delete from public.vps_samples
   where ts < now() - make_interval(days => greatest(coalesce(p_days, 7), 1));
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.vps_prune(integer) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Deret waktu untuk grafik: downsampling di server.
-- -----------------------------------------------------------------------------
-- 7 hari x 60 detik = 10.080 baris. Mengirim semuanya ke HP untuk digambar sebagai
-- 84-240 titik adalah pemborosan kuota dan CPU perangkat, jadi yang dikirim hanya
-- rata-rata per ember. `date_bin` (PG 14+) memotong waktu relatif ke `p_from`,
-- sehingga ember pertama selalu mulai tepat di awal jendela yang diminta.
--
-- security invoker: RLS `vps_samples` tetap berlaku, jadi fungsi ini tidak perlu
-- (dan tidak boleh) mengulang pemeriksaan pemilik. Klien hanya bisa membaca
-- host-nya sendiri lewat policy yang sudah ada.
create or replace function public.vps_series(
  p_host uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_buckets integer default 96
)
returns table (
  bucket      timestamptz,
  cpu_pct     real,
  mem_used    bigint,
  mem_total   bigint,
  disk_used   bigint,
  disk_total  bigint,
  net_rx_bps  bigint,
  net_tx_bps  bigint,
  n           integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with b as (
    select least(greatest(coalesce(p_buckets, 96), 12), 240) as buckets,
           greatest(p_to - p_from, interval '1 minute') as span
  ), s as (
    select make_interval(secs => greatest(60, extract(epoch from span) / buckets)) as step
      from b
  )
  select date_bin(s.step, x.ts, p_from) as bucket,
         avg(x.cpu_pct)::real,
         avg(x.mem_used)::bigint,
         max(x.mem_total)::bigint,
         avg(x.disk_used)::bigint,
         max(x.disk_total)::bigint,
         avg(x.net_rx_bps)::bigint,
         avg(x.net_tx_bps)::bigint,
         count(*)::integer
    from public.vps_samples x, s
   where x.host_id = p_host
     and x.ts >= p_from
     and x.ts < p_to
   group by 1
   order by 1;
$$;

revoke all on function public.vps_series(uuid, timestamptz, timestamptz, integer)
  from public, anon;
grant execute on function public.vps_series(uuid, timestamptz, timestamptz, integer)
  to authenticated;
