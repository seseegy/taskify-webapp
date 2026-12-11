# Rancangan: Server (metrik VPS + terminal SSH)

Rancangan lengkap UI, UX, backend, desain visual, tata letak, dan animasi untuk modul
**Server** di Taskify: memantau VPS dan membuka terminal SSH ke VPS itu dari dalam aplikasi.

Modul ini menyentuh dua repo:

| Repo                       | Isi                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `seseegy/taskify-webapp`   | migrasi SQL, Edge Function `vps-ingest` + `vps-hosts`, agent `taskify-vps`            |
| `Rosyidputrar/taskify-apk` | `:core:domain`, `:core:data`, `:core:ssh`, `:feature:vps`, widget, worker, notifikasi |

**Status:** P0 (skema + agent) dan P1 (`vps-hosts`, `vps_series`, ambang, jadwal prune,
domain + tes) **sudah ditulis dan diuji** di worktree `feat/vps-monitor` (belum dipush):
894 tes webapp hijau termasuk 101 tes migrasi di PGlite, 18 tes `:core:domain:vps` hijau.

P2 (data layer + daftar/tambah host) ada di branch APK `feat/vps-ui-mock`: `:core:data:vps`
(Postgrest, DataStore, repository), tiga ViewModel, rute + Koin, 7 tes repository, dan golden
layar daftar/form/langkah-token. Modul Server kini muncul di Ruang.

Mock UI (8 tangkapan layar, data palsu) ada di branch `feat/vps-ui-mock` repo APK
(commit `b70584d`) — dipakai meninjau desain sebelum backend disambungkan.

> Dokumen ini sengaja memuat keputusan **beserta alasannya**. Kalau alasannya tidak kamu
> setujui, bagian lain ikut berubah; itu lebih murah daripada menemukannya di tengah kode.

---

## Daftar isi

- [1. Ringkasan keputusan](#1-ringkasan-keputusan)
- [2. Ruang lingkup](#2-ruang-lingkup)
- [3. Backend](#3-backend)
- [4. Lapisan Android](#4-lapisan-android)
- [5. UI/UX](#5-uiux)
- [6. Desain visual](#6-desain-visual)
- [7. Tata letak & responsif](#7-tata-letak--responsif)
- [8. Animasi](#8-animasi)
- [9. Terminal](#9-terminal)
- [10. Berkas (SFTP)](#10-berkas-sftp)
- [11. Notifikasi & alarm](#11-notifikasi--alarm)
- [12. Rencana kerja](#12-rencana-kerja)
- [13. Pengujian](#13-pengujian)
- [14. Risiko](#14-risiko)
- [15. Yang perlu kamu putuskan](#15-yang-perlu-kamu-putuskan)

---

## 1. Ringkasan keputusan

| #   | Keputusan                                                                     | Alasan singkat                                                                                                         |
| --- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | **Metrik: push dari VPS → Supabase** (bukan HP menarik dari agent)            | Nol kredensial VPS di HP, riwayat penuh, widget instan, webapp bisa ikut membaca                                       |
| 2   | **Terminal: SSH langsung dari HP**                                            | Satu-satunya cara "melakukan sesuatu" tanpa memasang apa pun lagi di VPS                                               |
| 3   | **Tabel metrik server-only**, klien hanya `SELECT`; tulis lewat Edge Function | Token ingest tidak boleh dibuat/diubah klien; metrik tidak boleh disuntikkan                                           |
| 4   | **Grafik digambar sendiri dengan `Canvas`**                                   | Vico disebut di `docs/PLAN.md` tapi **tidak ada** di build; satu library baru tidak sebanding dengan ~300 baris `Path` |
| 5   | **Cache di DataStore, bukan PowerSync**                                       | Deret waktu 120 titik tidak butuh query; menghindari tabel lokal + sync rule baru                                      |
| 6   | **SSH: `mwiede/jsch` + kunci ECDSA P-256**                                    | Fork aktif, Android-friendly; ECDSA jalan di JCE tanpa BouncyCastle 8 MB                                               |
| 7   | **Emulator: xterm.js 6 (MIT) di WebView**                                     | Termux GPLv3 menularkan lisensi; ConnectBot `vt320` terlalu tua (tanpa truecolor)                                      |
| 8   | **Kunci privat tidak pernah ke server**                                       | Satu kebocoran akun = seluruh VPS pengguna. Konsekuensi: perangkat baru mendaftar kunci lagi                           |
| 9   | **Host key: TOFU + pin**, fingerprint ditampilkan                             | Sama seperti prinsip ServerBox; perubahan kunci = blokir, bukan terima diam-diam                                       |
| 10  | **Terminal selalu bertema gelap**                                             | 16 warna ANSI mengasumsikan latar gelap; membaliknya menghasilkan kuning/putih tak terbaca                             |
| 11  | **Foreground service tipe `specialUse`**                                      | `dataSync` kena batas 6 jam/24 jam di Android 15+; sesi SSH bukan sinkronisasi data                                    |
| 12  | **Sesi bertahan pakai `tmux`** (opsional, default aktif)                      | Reconnect memulihkan proses yang sedang berjalan, bukan shell baru                                                     |
| 13  | **Alarm dievaluasi di klien, bukan di server**                                | Tidak ada jalur push dari server ke APK di v1; notifikasi muncul saat worker (±15 menit)                               |
| 14  | **Berkas lewat SFTP di kanal SSH yang sama**, bukan lewat Supabase            | Nol backend baru; batas body Edge Function 8 KB; berkas tidak boleh singgah di server kita                             |
| 15  | **Berkas masuk v1.5, bukan v1**                                               | v1 harus terpakai dulu; SFTP menambah kemampuan _menulis_ ke VPS yang butuh pagar sendiri                              |

---

## 2. Ruang lingkup

### 2.1 Masuk v1

- Daftar host: status online/offline, CPU/memori/disk terakhir, sparkline.
- Detail host: ringkasan + grafik 1 j / 6 j / 24 j / 7 h, rincian disk per-mount.
- Tambah host: satu layar, satu perintah untuk disalin, menunggu data pertama.
- Rotasi token, ubah nama/interval/ambang, hapus host.
- Terminal SSH: kunci per perangkat, host-key pinning, keyboard tambahan, resize, reconnect,
  foreground service, `tmux` auto-attach.
- Widget layar utama (4×2, bisa diperkecil 2×2).
- Notifikasi ambang: CPU/memori/disk > 90 %, offline > 3× interval.
- Mode offline: data terakhir + umur data, bukan layar error.

### 2.2 v1.5 — berkas & kontrol ringan

Dikerjakan **setelah** v1 benar-benar dipakai di HP, bukan sebelumnya. Semuanya memakai kanal SSH
yang sudah ada, jadi tidak ada backend baru dan tidak ada tabel baru.

- **Berkas (SFTP)**: telusuri, unduh, unggah, ganti nama, hapus, izin, pratinjau teks/gambar —
  rinciannya di bagian 10.
- **systemd services**: daftar unit, status, `start`/`stop`/`restart`, 200 baris log terakhir.
  Membaca `systemctl` lewat shell yang sama, bukan API baru.
- **Proses**: snapshot `ps` diurutkan CPU/RAM, ketuk untuk detail. Bukan monitor realtime.
- **Snippet**: perintah tersimpan per host, dengan konfirmasi untuk yang mengandung
  `rm|dd|mkfs|shutdown`.

Alasan memisahkan v1.5 dari v1: v1 harus selesai dan terpakai dulu. Menambah empat layar sebelum
satu pun berjalan di HP adalah cara paling pasti membuat modul ini tidak pernah selesai.

### 2.3 v2 (setelah v1.5 terpakai)

- Riwayat perintah per host (bukan hanya snippet tersimpan).
- Beberapa sesi/tab terminal.
- Riwayat alert lintas perangkat (`vps_alerts` + Web Push, paritas webapp).
- Grafik 30 hari (butuh agregasi harian, bukan sampel 60 detik).
- Halaman Server di **webapp** (tabel yang sama, tanpa backend baru).
- Arsip & pratinjau media di layar Berkas (bagian 10.6).

### 2.4 Tidak dikerjakan

- Port forwarding, X11.
- Manajemen Docker/container, reboot/shutdown dari UI (bisa, tapi berbahaya dan butuh
  konfirmasi khusus — bukan v1).
- Monitor realtime 1 detik. Interval minimum 30 detik, dan itu pun boros.
- Multi-user berbagi host. Satu host milik satu akun.
- Editor kode / root explorer di layar Berkas (lihat batas jujur di bagian 10.6).

### 2.5 Prinsip yang tidak dilanggar

1. **Tidak ada rahasia VPS yang tersinkron.** Token ingest hanya hash di server; kunci privat
   SSH hanya di perangkat, terenkripsi Keystore.
2. **Klien tidak menulis tabel metrik.** RLS `select` saja.
3. **Angka yang tidak terbaca tidak ditampilkan sebagai nol.** Kosong = kosong, dengan alasan.
4. **Offline bukan error.** Tampilkan data terakhir + umurnya.
5. **Tidak ada `usesCleartextTraffic="true"`.** Semua jalur memakai HTTPS/TLS.
6. **Tindakan destruktif menampilkan sasaran lengkap.** Hapus berkas menyebut path penuh, `stop`
   service menyebut nama unit — bukan nama pendek yang ambigu.

---

## 3. Backend

### 3.1 Alur data

```
  VPS                                    Supabase                        HP
┌──────────────┐   POST /vps-ingest   ┌──────────────┐   SELECT      ┌──────────────┐
│ timer systemd│ ───────────────────► │ vps_samples  │ ◄──────────── │ VpsRepository│
│ taskify-vps  │   x-ingest-token     │ vps_hosts    │   RPC         │  + cache     │
└──────────────┘                      │ vps_ssh_keys │               └──────┬───────┘
                                      └──────────────┘                      │
                                                                      WorkManager
                                                                             │
                                                                      ┌──────▼───────┐
                                                                      │ widget + notif│
                                                                      └──────────────┘
       HP ──── SSH (port 22/alternate, TLS tidak terlibat) ────► VPS
```

Dua jalur yang **tidak** saling bergantung: kalau SSH diblokir jaringan kantor, metrik tetap
jalan; kalau agent mati, terminal tetap bisa dipakai.

### 3.2 Skema (P0 + P1, sudah ada)

`supabase/migrations/20261210000100_vps_monitor.sql`

| Tabel          | Isi                                                                                | Catatan                                                             |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `vps_hosts`    | nama, `token_hash`, `interval_s`, `last_seen_at`, `last_payload` jsonb, detail SSH | `deleted_at` untuk soft delete                                      |
| `vps_samples`  | satu baris per interval: CPU, load, uptime, memori, disk terburuk, jaringan        | PK `(host_id, ts)` — ingest ganda aman                              |
| `vps_ssh_keys` | kunci **publik** per perangkat                                                     | untuk memberi tahu perangkat lain "kunci mana yang sudah terdaftar" |

Empat kolom ambang, ditambahkan di P1 ke migrasi yang sama (masih satu migrasi, belum dipush):

```sql
alter table public.vps_hosts
  add column alert_cpu_pct   smallint not null default 90 check (alert_cpu_pct between 50 and 100),
  add column alert_mem_pct   smallint not null default 90 check (alert_mem_pct between 50 and 100),
  add column alert_disk_pct  smallint not null default 90 check (alert_disk_pct between 50 and 100),
  add column alert_offline_s integer  not null default 300 check (alert_offline_s between 120 and 86400);
```

Ambang disimpan di server supaya dua perangkat tidak memberi notifikasi berbeda untuk host yang
sama, dan supaya nanti webapp membaca angka yang sama.

**Kenapa `disk` hanya satu baris per sampel:** grafik butuh satu angka; rincian per-mount ada di
`last_payload`. Menyimpan 8 mount × 10.080 baris/host/minggu hanya menambah 80 ribu baris tanpa
mengubah grafik.

### 3.3 Kenapa server-only, bukan PowerSync

Tabel lain di Taskify disinkronkan lewat PowerSync karena **data itu milik pengguna dan harus
tersedia offline di semua perangkat**. Sampel metrik berbeda:

- 10.080 baris/host/minggu × 5 host = 50 ribu baris yang harus diunduh ulang di setiap perangkat,
  setiap kali app dibuka. PowerSync akan melakukannya — dan itu boros baterai/kuota.
- Yang dibutuhkan HP hanya 120 titik terakhir per rentang. Itu pekerjaan **agregasi**, bukan
  replikasi.
- Menulis lewat PowerSync berarti klien bisa mengarang metrik. RLS `select`-only menutup itu.

Konsekuensinya jujur: data metrik **tidak** otomatis ada saat offline pertama kali. Karena itu
ada cache lokal (bagian 4.3).

### 3.4 `POST /functions/v1/vps-ingest` (sudah ada)

```http
POST /functions/v1/vps-ingest
content-type: application/json
x-ingest-token: <43 karakter base64url>

{ "ts": 1765406400, "cpu_pct": 12.4, "load1": 0.42, "uptime_s": 981234,
  "mem_total": 2147483648, "mem_used": 943718400,
  "disk": [{"mount": "/", "total": 53687091200, "used": 21474836480}],
  "net_rx_bps": 123456, "net_tx_bps": 7890 }
```

| Balasan                    | Arti                        | Yang dilakukan agent            |
| -------------------------- | --------------------------- | ------------------------------- |
| `204`                      | masuk                       | selesai                         |
| `200 {skipped:"too_soon"}` | lebih cepat dari ½ interval | selesai (bukan error)           |
| `400`                      | JSON/timestamp tidak sah    | perbaiki jam VPS                |
| `401`                      | token salah / host dihapus  | berhenti, tampilkan di log      |
| `413`                      | body > 8 KB                 | bug agent                       |
| `429`                      | > 1 permintaan/5 detik      | selesai; timer ganda            |
| `500`                      | DB gagal                    | retry (agent sudah `--retry 2`) |

Penjagaan yang sudah terpasang: hash token, clamp angka, tolak timestamp > 24 jam ke belakang
atau > 5 menit ke depan, abaikan duplikat, `upsert ... ignoreDuplicates`.

Batas 8 KB (413) dan `429` sudah terpasang di P1. Ukuran diukur dari byte yang benar-benar
diterima (bukan hanya `content-length`, yang bisa dihilangkan dengan chunked), dan 429 hanya
untuk jeda < 5 detik — jeda 5 detik sampai ½ interval tetap `200 too_soon` supaya timer ganda
tidak dianggap kesalahan.

### 3.5 Edge Function `vps-hosts` (P1, sudah ada)

Satu endpoint, `POST`, wajib JWT pengguna **aal2** (MFA). Body `{ "action": ... }`.

| Action         | Body                                         | Balasan                                                   |
| -------------- | -------------------------------------------- | --------------------------------------------------------- |
| `create`       | `{name, intervalS, alerts?}`                 | `{host, token, installCommand}` — **token hanya di sini** |
| `rotate`       | `{hostId}`                                   | `{token, installCommand}`                                 |
| `update`       | `{hostId, name?, intervalS?, alerts?, ssh?}` | `{host}`                                                  |
| `delete`       | `{hostId}`                                   | `{ok:true}` — soft delete, token langsung mati            |
| `register-key` | `{hostId, deviceId, pubkey}`                 | `{ok:true}`                                               |

Aturan:

- Maksimum **10 host** per akun (dicek di server, bukan hanya UI).
- `token` = 32 byte acak → base64url (43 karakter); yang disimpan hanya `sha256` hex.
- `installCommand` dibangun dari template + `PUBLIC_AGENT_BASE_URL` (secret fungsi). Kalau
  variabel tidak diset, UI menampilkan instruksi manual — jangan pernah mengarang URL.
- `delete` mengisi `deleted_at`; `token_hash` diganti nilai acak supaya token lama tidak bisa
  dipakai walau barisnya masih ada.
- Semua akses memakai `service_role` setelah JWT diverifikasi; `user_id` **tidak** diambil dari
  body (selalu dari JWT).

Contoh balasan `create`:

```json
{
  "host": { "id": "…", "name": "VPS Jakarta", "intervalS": 60 },
  "token": "9tK…43 karakter…",
  "installCommand": "curl -fsSLO https://…/v1/taskify-vps.sh\ncurl -fsSLO https://…/v1/install.sh\nsudo bash install.sh --url https://…/vps-ingest --pubkey 'ecdsa-…'"
}
```

Perhatikan: **token tidak ada di perintah**. Installer menanyakannya lewat prompt (bagian 3.8),
supaya token tidak tertinggal di `~/.bash_history` VPS.

### 3.6 RPC `vps_series` — downsampling di server (P1, sudah ada)

7 hari × 60 detik = 10.080 baris. Mengirimnya ke HP lalu menggambar 120 titik adalah pemborosan
yang bisa dihindari dengan satu fungsi SQL.

```sql
create or replace function public.vps_series(
  p_host uuid, p_from timestamptz, p_to timestamptz, p_buckets int default 96
) returns table (
  bucket timestamptz, cpu_pct real, mem_used bigint, mem_total bigint,
  disk_used bigint, disk_total bigint, net_rx_bps bigint, net_tx_bps bigint, n int
)
language sql stable security invoker set search_path = ''
as $$
  with b as (
    select least(greatest(coalesce(p_buckets, 96), 12), 240) as buckets,
           greatest(p_to - p_from, interval '1 minute') as span
  ), s as (
    select make_interval(secs => greatest(60, extract(epoch from span) / buckets)) as step from b
  )
  select date_bin(s.step, x.ts, p_from),
         avg(x.cpu_pct)::real, avg(x.mem_used)::bigint, max(x.mem_total)::bigint,
         avg(x.disk_used)::bigint, max(x.disk_total)::bigint,
         avg(x.net_rx_bps)::bigint, avg(x.net_tx_bps)::bigint, count(*)::int
    from public.vps_samples x, s
   where x.host_id = p_host and x.ts >= p_from and x.ts < p_to
   group by 1 order by 1;
$$;
grant execute on function public.vps_series(uuid, timestamptz, timestamptz, int) to authenticated;
```

`security invoker` membuat RLS tetap berlaku — tidak perlu mengulang cek pemilik. `date_bin`
tersedia di Postgres 14+ dan sudah saya uji di PGlite (PG 18) di mesin ini: bucketing 5 menit
menghasilkan tiga ember terpisah dengan rata-rata benar.

Jumlah bucket per rentang:

| Rentang | Bucket | Resolusi |
| ------- | ------ | -------- |
| 1 jam   | 60     | 1 menit  |
| 6 jam   | 72     | 5 menit  |
| 24 jam  | 96     | 15 menit |
| 7 hari  | 84     | 2 jam    |

### 3.7 Retensi & biaya

`vps_prune(days default 7)` sudah ada; penjadwalannya ada di `supabase/sql/schedule-vps-prune.sql`
(pola sama dengan `schedule-reminders.sql`, tapi tanpa Vault karena hanya memanggil fungsi SQL):

```
10 3 * * *   select public.vps_prune(7);
```

| Pos                      | Perkiraan (5 host, 60 detik)       |
| ------------------------ | ---------------------------------- |
| Baris sampel             | 50.400                             |
| Ukuran tabel             | ± 4 MB                             |
| Invocation Edge Function | 216.000/bulan (free tier: 500.000) |
| Trafik keluar            | ± 3 MB/bulan per perangkat         |

Catatan: `pg_cron` **tidak tersedia** di PGlite, jadi penjadwalan tidak bisa diuji lokal — yang
diuji hanya fungsinya. Itu sama dengan pengingat yang sudah berjalan.

### 3.8 Agent (P0, sudah ada — tiga perubahan)

`scripts/vps-agent/taskify-vps.sh` (parser `/proc`, tanpa jq/Python) dan `install.sh`
(systemd timer + daftar pubkey). Perubahan sebelum PR:

1. **`install.sh` menanyakan token** bila `--token` tidak diberikan (`read -rs`). Perintah yang
   disalin aplikasi tidak memuat token.
2. **`--pubkey` menerima beberapa kunci** (satu per perangkat) dan menolak baris yang bukan
   format kunci publik.
3. **Versi dipin**: URL unduhan memakai tag (`/v1/`), bukan `main`, supaya script yang dijalankan
   root tidak berubah di belakang layar.

Yang dikirim hanya angka agregat — tidak ada nama proses, nama pengguna, atau isi berkas.

### 3.9 Keamanan backend

| Ancaman                     | Mitigasi                                                                       |
| --------------------------- | ------------------------------------------------------------------------------ |
| Token ingest bocor          | 256-bit, hanya hash di DB, bisa dirotasi; rotasi langsung mematikan token lama |
| Klien mengarang metrik      | RLS `select` saja; tulis hanya lewat `service_role` di Edge Function           |
| Token ditebak               | 32 byte acak; rate limit 5 detik/token                                         |
| Payload raksasa             | batas 8 KB + clamp setiap angka                                                |
| Jam VPS salah               | jendela −24 jam / +5 menit                                                     |
| Host dihapus masih mengirim | `deleted_at` + `token_hash` diganti                                            |
| JWT tanpa MFA               | Edge Function menolak `aal != aal2`                                            |

Yang **tidak** dilakukan: pinning sertifikat Supabase. Rotasi sertifikat akan mematikan aplikasi
tanpa jalur pemulihan, dan Supabase sudah TLS + HSTS. Pinning hanya dipakai untuk **host key SSH**
(bagian 9.3), di mana perubahan kunci memang harus memblokir.

---

## 4. Lapisan Android

### 4.1 Modul

```
core/domain/vps/     model + aturan murni (JVM, tanpa Android)     ~450 baris + 500 tes
core/data/vps/       VpsApi (Postgrest), VpsCache (DataStore), VpsRepository
core/ssh/            keygen, penyimpanan kunci, known hosts, sesi JSch   (android library)
feature/vps/         layar, viewmodel, komponen grafik, terminal WebView
app/widget/          VpsWidget + VpsWidgetReceiver + vps_widget_info.xml
app/work/            VpsSyncWorker
```

Tidak ada `:core:vps` terpisah: yang ada hanya domain (murni), data (Android), dan SSH
(Android). Memecah lebih jauh hanya menambah `build.gradle.kts` tanpa manfaat.

### 4.2 Domain (murni, diuji JVM)

```kotlin
data class VpsHost(
    val id: String, val name: String, val intervalS: Int,
    val lastSeenAt: Instant?, val alerts: VpsAlertConfig,
    val ssh: SshTarget?, val deletedAt: Instant?,
)
data class VpsSample(
    val ts: Instant, val cpuPct: Double?, val load1: Double?, val uptimeS: Long?,
    val memUsed: Long?, val memTotal: Long?,
    val diskMount: String?, val diskUsed: Long?, val diskTotal: Long?,
    val netRxBps: Long?, val netTxBps: Long?,
)
enum class VpsRange(val label: String, val seconds: Long, val buckets: Int) {
    Hour("1 j", 3_600, 60), SixHours("6 j", 21_600, 72),
    Day("24 j", 86_400, 96), Week("7 h", 604_800, 84),
}
```

Aturan yang tinggal di sini (semua bisa diuji tanpa perangkat):

| Fungsi                                     | Perilaku                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `VpsHealth.of(host, now)`                  | `Online` ≤ 1,5× interval; `Stale` ≤ 3×; `Offline` > 3× (minimum 5 menit)    |
| `VpsAlerts.evaluate(series, config, last)` | api ketika ≥ ambang; **padam** ketika < ambang − 5 (histeresis, anti-kedip) |
| `VpsAlerts.cooldown`                       | satu notifikasi per jenis per host per 30 menit                             |
| `VpsSeries.merge(cache, live)`             | buang duplikat `ts`, urut naik, potong 240 titik                            |
| `VpsFormat.bytes/rate/duration`            | `1,8 GB`, `1,6 KB/dtk`, `12 hari` (koma desimal Indonesia)                  |
| `VpsFormat.percent`                        | satu desimal, `12,4 %`; `null` → `—`, **bukan** `0 %`                       |

### 4.3 Cache & repository

```kotlin
interface VpsRemote {                       // implementasi: Postgrest
    suspend fun hosts(): List<VpsHost>
    suspend fun series(hostId: String, range: VpsRange): List<VpsSample>
    suspend fun latest(hostId: String): VpsSample?
}
interface VpsCacheStore {                   // implementasi: DataStore
    fun hosts(): Flow<List<VpsHost>>
    fun series(hostId: String): Flow<Map<VpsRange, CachedSeries>>
    suspend fun putHosts(list: List<VpsHost>)
    suspend fun putSeries(hostId: String, range: VpsRange, points: List<VpsSample>)
    suspend fun clear()
}
```

`VpsRepository` menyatukan keduanya dan mengekspos state yang **selalu bisa digambar**:

```kotlin
data class HostsState(val hosts: List<VpsHost>, val fromCache: Boolean, val error: String?)
data class DetailState(
    val host: VpsHost?, val range: VpsRange, val points: List<VpsSample>,
    val savedAt: Instant?, val loading: Boolean, val error: String?,
)
```

- Buka layar → tampilkan cache **segera** (0 ms), lalu fetch di latar; kalau berhasil, cache
  diperbarui dan UI berganti tanpa kedip (data diganti, bukan layar di-reset).
- Gagal + ada cache → tetap tampil, `error` jadi banner tipis, bukan layar penuh.
- Gagal + tidak ada cache → layar error dengan tombol coba lagi.
- `LogoutCleanup` memanggil `VpsCache.clear()` dan menghapus kunci SSH perangkat.

Implementasi P2: dua blob JSON di `DataStore` (satu untuk host, satu untuk peta
`hostId → rentang → {titik, savedAt}`). Satu transaksi per tulisan, jadi aplikasi yang dibunuh
di tengah tulis tidak meninggalkan deret setengah jadi.

**Kenapa DataStore, bukan SQLite lokal:** satu host satu rentang = 120 titik × ±40 byte ≈ 5 KB;
8 host × 4 rentang ≈ 160 KB. Tidak ada query yang dibutuhkan, hanya "ambil semua lalu gambar".
DataStore memberi tulis atomik dan Flow. Kalau nanti butuh menelusuri 7 hari mentah, baru pindah
ke tabel SQLite — dan itu keputusan terpisah.

### 4.4 WorkManager

`VpsSyncWorker` (periodik, 15 menit, `NetworkType.CONNECTED`, backoff eksponensial):

1. `hosts()` + `latest()` untuk setiap host → tulis cache.
2. Evaluasi `VpsAlerts` → notifikasi (bagian 11).
3. `VpsWidget.refresh()`.

15 menit adalah **minimum** WorkManager, dan Doze bisa menundanya lebih lama. Karena itu UI
menuliskan "diperiksa tiap ±15 menit" di layar detail — bukan menjanjikan realtime.

### 4.5 Koin & rute

```kotlin
val vpsFeatureModule = module {
    viewModel { VpsListViewModel(get()) }
    viewModel { params -> VpsDetailViewModel(params.get(), get()) }
    viewModel { VpsAddViewModel(get()) }
    viewModel { params -> TerminalViewModel(params.get(), get(), get()) }
    viewModel { params -> ServerFilesViewModel(params.get(), get(), get()) }   // v1.5
}
```

Rute baru (`Routes.kt`, type-safe):

```kotlin
@Serializable data object ServerRoute
@Serializable data class ServerHostRoute(val hostId: String, val range: String? = null)
@Serializable data class ServerAddRoute(val hostId: String? = null)   // hostId != null = ubah
@Serializable data class TerminalRoute(val hostId: String)
@Serializable data class ServerFilesRoute(val hostId: String, val path: String? = null)   // v1.5
```

Deep link: `taskify://server/{id}`, `taskify://server/{id}/terminal`, dan
`taskify://server/{id}/files` (dipakai widget dan notifikasi). `TaskifyModule.route()` menambah `TaskifyModule.Server -> ServerRoute`.

---

## 5. UI/UX

### 5.1 Information architecture

```
Ruang ──► Server ──► Daftar host ──► Detail host ──► Terminal
                          │                │
                          │                ├──► Berkas (SFTP)          [v1.5]
                          │                └──► Periksa di terminal (df -h / free -h)
                          └──► Tambah / Ubah host

Widget ──► Detail host          Notifikasi ──► Detail host
```

Pintu masuk:

| Pintu                    | Isi                                              | Alasan                                             |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------- |
| **Ruang**                | kartu modul "Server" (indeks 12, setelah Berkas) | konsisten dengan modul lain                        |
| **Widget**               | host paling perlu perhatian                      | satu ketuk ke masalah, bukan ke daftar             |
| **Notifikasi**           | host + metrik yang melewati ambang               | konteks langsung                                   |
| **Terminal dari metrik** | teks "Periksa di terminal" di kartu disk/memori  | menjembatani "melihat" → "melakukan"               |
| **Deep link**            | `taskify://server/...`                           | dipakai widget/notifikasi tanpa membuka app manual |

Modul **tidak** disematkan ke Dok secara default. Kalau pengguna menyematkannya, perilakunya
sama dengan modul lain (`AppPreferences.pinnedModule`).

### 5.2 Daftar layar

| Layar                | Isi                                                       | Aksi utama                                   |
| -------------------- | --------------------------------------------------------- | -------------------------------------------- |
| Daftar Server        | kartu host + sparkline + status                           | buka detail, tambah, long-press → ubah/hapus |
| Detail Host          | chip status, tombol terminal, 4 kartu metrik, grafik      | ganti rentang, terminal, segarkan            |
| Tambah/Ubah Host     | form + perintah pasang + status menunggu                  | salin perintah, simpan, rotasi token         |
| Terminal             | viewport + baris tombol tambahan                          | ketik, salin/tempel, sambung ulang           |
| Berkas (SFTP) `v1.5` | breadcrumb, daftar berkas, baris status, antrean transfer | buka, unduh, unggah, hapus, pilih banyak     |

### 5.3 Daftar Server

```
┌────────────────────────────────────────────────┐
│  SERVER                                  [+]   │  ModuleHeader, 16dp inset
│  Server                                        │  serif 22sp
│  3 host · 1 perlu perhatian                    │  12sp, onSurfaceVariant
├────────────────────────────────────────────────┤
│ ╭────────────────────────────────────────────╮ │  radius 22dp, padding 14dp
│ │ ● vps-jakarta                  12 dtk lalu │ │  dot 8dp + 14sp
│ │   CPU 12%   MEM 48%   DSK 39%              │ │  12sp, angka serif
│ │   ╭──────────────────────────────────────╮ │ │
│ │   │  sparkline CPU 60 titik, 40dp        │ │ │  area + garis
│ │   ╰──────────────────────────────────────╯ │ │
│ ╰────────────────────────────────────────────╯ │
│ ╭────────────────────────────────────────────╮ │
│ │ ○ vps-frankfurt               ⚠ 2 j lalu   │ │  offline: border 1dp + dot abu
│ │   Offline · terakhir 14.02                 │ │  tanpa sparkline
│ ╰────────────────────────────────────────────╯ │
└────────────────────────────────────────────────┘
```

| Elemen           | Ukuran / gaya                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Padding layar    | 16dp kiri-kanan, 10dp antar kartu                                                        |
| Header           | `ModuleHeader`; aksi `+` = `FilledTonalIconButton`, 40dp, warna aksen modul              |
| Nama host        | `titleMedium` 16sp sans semibold, 1 baris + elipsis                                      |
| Status           | dot 8dp + label `labelSmall` (12sp); online = aksen sukses, offline = `onSurfaceVariant` |
| Angka            | serif 13sp semibold, `tnum` bila tersedia; `—` untuk null                                |
| Sparkline        | tinggi 40dp, lebar penuh, tanpa grid, titik terakhir 3dp                                 |
| Kartu offline    | `surfaceContainer` + border 1dp `outlineVariant`; sparkline diganti teks                 |
| Long-press kartu | `ModalBottomSheet`: Ubah · Rotasi token · Hapus                                          |

Alasan sparkline di daftar: membedakan "CPU 90 % karena memang sibuk" dari "CPU 90 % karena baru
melonjak 10 detik lalu" — angka tunggal tidak bisa.

### 5.4 Detail Host

```
┌────────────────────────────────────────────────┐
│ ←  vps-jakarta                    ●  ⟳   ⋮    │  bar 56dp
│    Online · data 12 detik lalu                 │  labelSmall
│ ╭────────────────────────────────────────────╮ │
│ │  ⌨  Buka terminal                       →  │ │  52dp, tonal, aksen
│ ╰────────────────────────────────────────────╯ │
│  [ 1 j ] [ 6 j ] [ 24 j ] [ 7 h ]              │  segmented, 40dp
│ ╭─ CPU ────────────────────────────── 90% ───╮ │  ambang = garis putus
│ │  12,4 %                          ▲ 2,1     │ │  34sp serif
│ │  ╭──────────────────────────────────────╮  │ │
│ │  │░░░░▒▒▒▒▓▓▓▓████▓▓▒▒░░░░░░░░░░░░░░░░░░│  │ │  96dp, area
│ │  ╰──────────────────────────────────────╯  │ │
│ │  13.02            13.32            14.02   │ │  10sp, 3 label
│ ╰────────────────────────────────────────────╯ │
│ ╭─ Memori ───────────────────────────────────╮ │
│ │  1,8 / 3,9 GB                        46 %  │ │
│ │  ████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░   │ │  6dp, radius 3dp
│ ╰────────────────────────────────────────────╯ │
│ ╭─ Disk ─────────────────────────────────────╮ │
│ │  /          24,9 / 63,3 GB          39 %   │ │
│ │  ████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░   │ │
│ │  /var       41,2 / 50,0 GB          82 % ⚠ │ │
│ │  ██████████████████████████████████░░░░░   │ │
│ │                    Periksa di terminal →   │ │  teks 13sp
│ ╰────────────────────────────────────────────╯ │
│ ╭─ Jaringan ─────────────────────────────────╮ │
│ │  ↓ 1,6 KB/dtk        ↑ 8,0 KB/dtk          │ │
│ │  ╭──────────────────────────────────────╮  │ │  dua seri
│ ╰────────────────────────────────────────────╯ │
│  Load 0,25 · Uptime 12 hari · interval 60 dtk  │  labelSmall
└────────────────────────────────────────────────┘
```

| Bagian            | Tinggi  | Catatan                                      |
| ----------------- | ------- | -------------------------------------------- |
| Tombol terminal   | 52dp    | **selalu terlihat**, bukan di menu ⋮         |
| Segmented rentang | 40dp    | 4 pilihan; state disimpan per host           |
| Kartu CPU         | ± 190dp | hero: angka 34sp `TaskifyTextStyles.numeric` |
| Kartu memori/disk | dinamis | baris disk mengikuti jumlah mount (maks 8)   |
| Kartu jaringan    | ± 150dp | rx = aksen, tx = 60 % aksen                  |
| Footer            | 20dp    | load, uptime, interval                       |

Perilaku penting:

- **Angka besar ikut grafik**, bukan sebaliknya: menyentuh grafik memindahkan crosshair dan
  angka hero menampilkan nilai pada titik itu; lepas jari → kembali ke nilai terakhir.
- **Garis ambang** (putus-putus, 1dp, warna peringatan) hanya muncul pada metrik yang punya
  ambang (CPU, memori, disk).
- **Celah data tidak diinterpolasi**: kalau agent mati 20 menit, garis terputus; menyambungnya
  akan berbohong.
- **Disk per-mount** dari `last_payload`; mount terburuk diurutkan pertama dan yang > ambang
  diberi ikon peringatan.
- **Pull-to-refresh** di seluruh layar, tapi fetch otomatis saat layar dibuka dibatasi 30 detik
  (mencegah spam saat bolak-balik).
- **"Pantau langsung"** (opsional, default mati): toggle di overflow yang menyegarkan tiap
  interval host selama layar terlihat. Dinyalakan manual supaya baterai tidak dikorbankan diam-diam.

### 5.5 Tambah / Ubah Host

```
┌────────────────────────────────────────────────┐
│ ←  Tambah server                               │
│                                                │
│  Nama                                          │  labelSmall kapital
│  ╭──────────────────────────────────────────╮  │
│  │ VPS Jakarta                              │  │  48dp, radius 16dp
│  ╰──────────────────────────────────────────╯  │
│  Kirim metrik setiap                           │
│  [30 dtk] [1 mnt] [2 mnt] [5 mnt]              │
│                                                │
│  ▸ Ambang peringatan                    90 %   │  collapsed secara default
│                                                │
│  ┌──────────────────────────────────────────┐  │
│  │ 1 · Salin, periksa, jalankan             │  │
│  │ curl -fsSLO …/taskify-vps.sh             │  │  mono 13sp, bisa digulir
│  │ curl -fsSLO …/install.sh                 │  │
│  │ sudo bash install.sh --url …             │  │
│  │                                [ Salin ] │  │
│  └──────────────────────────────────────────┘  │
│  ⚠ Token ditampilkan sekali dan tidak bisa     │  card peringatan
│    dilihat lagi. Simpan sebelum menutup.       │
│  ⊙  Menunggu data pertama · 0:42               │  indikator + timer
└────────────────────────────────────────────────┘
```

Alur:

1. **Buat host** (Edge Function `create`) → dapat `id` + `token` + perintah.
2. Token ditampilkan di kartu terpisah dengan tombol **Salin token**; pengguna menempelkannya
   saat installer bertanya (`Token: `). Ada checkbox "Saya sudah menyimpan token" sebelum
   tombol Selesai aktif — mencegah kehilangan token karena menekan Back.
3. Aplikasi memantau `last_seen_at` tiap 5 detik, maksimum 2 menit. Berhasil → centang hijau +
   tombol **Buka server**. Gagal → daftar periksa: URL, token, jam VPS, `journalctl -u taskify-vps`.
4. Langkah opsional **Terminal**: tampilkan kunci publik perangkat ini + perintah
   `install.sh --pubkey '…'` (atau baris `authorized_keys` bila agent sudah terpasang).

Ubah host: layar yang sama tanpa langkah token. Rotasi token: dialog konfirmasi yang menyebut
konsekuensinya ("agent berhenti sampai token baru dipasang"), lalu token baru ditampilkan sekali.

Penghapusan: dialog dengan konsekuensi eksplisit ("riwayat 7 hari ikut hilang; agent akan
ditolak 401"). Tidak perlu mengetik nama host — itu ritual yang tidak menambah keamanan di sini.

### 5.6 Matriks state

| Layar    | Memuat                               | Kosong                                | Offline + cache                     | Gagal tanpa cache                            |
| -------- | ------------------------------------ | ------------------------------------- | ----------------------------------- | -------------------------------------------- |
| Daftar   | `ListSkeleton` 3 kartu               | `EmptyState` + "Tambah server"        | daftar + banner "Data 14.02"        | `EmptyState` galat + "Coba lagi"             |
| Detail   | kerangka kartu (bukan spinner penuh) | "Belum ada sampel" + perintah periksa | grafik diredupkan 45 % + label umur | kartu galat, tombol terminal **tetap aktif** |
| Terminal | "Menyambung…" + dot berdenyut        | —                                     | banner "Terputus · mencoba 2/5"     | pesan + "Ubah host"                          |

Aturan: **terminal tidak pernah bergantung pada metrik**. Kalau API metrik mati, tombol terminal
tetap berfungsi.

### 5.7 Aksesibilitas

- Setiap angka punya `contentDescription` lengkap: "CPU 12,4 persen, naik 2,1 poin".
- Grafik: `semantics { contentDescription = ringkasan }` + aksi kustom "Baca titik sebelumnya /
  berikutnya" (crosshair bisa digerakkan TalkBack, bukan hanya sentuh).
- Target sentuh ≥ 48dp; baris tombol tambahan terminal 44dp tinggi, 48dp lebar minimum.
- Kontras teks ≥ 4,5:1; angka besar ≥ 3:1 (diukur, bukan dikira).
- `fontScale` 200 %: kartu metrik boleh memanjang, tidak boleh memotong angka; grafik tetap
  tinggi tetap (bukan teks).
- Getaran hanya pada perubahan titik grafik dan konfirmasi hapus; bisa dimatikan di Pengaturan
  (`AppPreferences.haptics` sudah ada).

### 5.8 Nada teks

| Konteks          | Teks                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| Kosong           | "Belum ada server. Tambahkan VPS pertamamu — satu perintah, selesai."   |
| Offline          | "Terakhir mengirim 14 menit lalu." (bukan "Koneksi gagal")              |
| Menunggu         | "Menunggu data pertama…" + timer                                        |
| Token            | "Token hanya ditampilkan sekali. Kalau hilang, rotasi."                 |
| Host key berubah | "Kunci host berubah. Koneksi dihentikan sampai kamu memverifikasinya."  |
| Hapus            | "Hapus vps-jakarta? Riwayat 7 hari ikut hilang dan agent akan ditolak." |

Tidak ada seru, tidak ada "Oops!". Kalimat pendek, kata kerja konkret.

---

## 6. Desain visual

### 6.1 Warna modul baru

Satu entri baru di `TaskifyModule`:

```kotlin
Server(
    "Server", "Metrik VPS & terminal",
    Icons.Outlined.Dns,
    light = Color(0xFF3E4C59),   // kontras ±8:1 di kertas
    dark  = Color(0xFFB6C8D6),   // kontras ±10:1 di tinta
),
```

Alasan: hijau fosfor adalah warna terminal yang ikonik, **tapi hijau sudah milik Keuangan**.
Aksen modul dibuat netral (grafit kebiruan) supaya tidak bersaing; hijau ANSI hanya muncul di
dalam sesi terminal, di mana konteksnya jelas.

Status memakai token semantik baru (nilai sama dengan aksen modul yang sudah ada, supaya tidak
menambah warna):

| Token                  | Terang    | Gelap     | Dipakai                             |
| ---------------------- | --------- | --------- | ----------------------------------- |
| `TaskifyStatus.ok`     | `#2A603C` | `#8FD4A4` | online, metrik normal               |
| `TaskifyStatus.warn`   | `#8C4A00` | `#FFB86B` | ≥ 80 % ambang, data basi            |
| `TaskifyStatus.danger` | `#8B2635` | `#F2A0AA` | ≥ ambang, offline, host key berubah |

Grafik: satu warna aksen per metrik + gradien vertikal 22 % → 0 %. Kalau nilai melewati ambang,
garis dan isian berganti ke `danger` (bukan menambah legenda).

### 6.2 Tipografi per elemen

| Elemen                  | Gaya                              | Ukuran              |
| ----------------------- | --------------------------------- | ------------------- |
| Judul modul             | `headlineSmall` serif medium      | 24sp                |
| Nama host di detail     | `titleLarge` serif                | 22sp                |
| Nama host di kartu      | `titleMedium` sans semibold       | 16sp                |
| Angka hero              | `TaskifyTextStyles.numeric` serif | 34sp                |
| Angka kartu             | serif semibold baru `metric`      | 20sp                |
| Label metrik            | `labelSmall` kapital, 0,06em      | 11sp                |
| Isi/penjelasan          | `bodyMedium`                      | 14sp                |
| Timestamp               | `labelSmall`                      | 11sp                |
| Perintah di kartu salin | `TaskifyTextStyles.code` mono     | 13sp                |
| Terminal                | JetBrains Mono                    | 13sp (10–20, pinch) |

`TaskifyTextStyles` mendapat satu entri:

```kotlin
val metric = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.SemiBold,
                       fontSize = 20.sp, lineHeight = 26.sp, letterSpacing = (-0.01).em)
```

Catatan jujur: Fraunces tidak punya `tnum`, jadi angka yang berubah bisa sedikit bergeser
lebarnya. Karena itu angka hero **tidak** dihitung ulang tiap frame (bagian 8.4).

### 6.3 Bentuk, jarak, elevasi

| Token             | Nilai                | Dipakai                                                        |
| ----------------- | -------------------- | -------------------------------------------------------------- |
| `shapes.large`    | 22dp                 | kartu metrik, kartu host                                       |
| `shapes.medium`   | 16dp                 | field, blok perintah                                           |
| `shapes.small`    | 10dp                 | chip, segmented, tombol tambahan                               |
| Padding kartu     | 14dp                 | sama dengan `NotesWidget`                                      |
| Jarak antar kartu | 10dp                 | sama dengan grid Catatan                                       |
| Jarak antar seksi | 20dp                 |                                                                |
| Elevasi           | 0                    | kertas: kartu dibedakan oleh `surfaceContainer` + border tipis |
| Border            | 1dp `outlineVariant` | hanya pada kartu offline/perhatian                             |

### 6.4 Ikon

| Keperluan             | Ikon                           |
| --------------------- | ------------------------------ |
| Modul                 | `Icons.Outlined.Dns`           |
| Terminal              | `Icons.Outlined.Terminal`      |
| Status online/offline | titik 8dp (bukan ikon)         |
| Peringatan            | `Icons.Outlined.WarningAmber`  |
| Salin                 | `Icons.Outlined.ContentCopy`   |
| Rotasi token          | `Icons.Outlined.Autorenew`     |
| Hapus                 | `Icons.Outlined.DeleteOutline` |
| Segarkan              | `Icons.Outlined.Refresh`       |
| Jaringan              | `Icons.Outlined.SwapVert`      |

Ikon aksi 24dp; ikon inline dalam teks 18dp; `contentDescription` selalu ada (kecuali dekoratif).

### 6.5 Spesifikasi grafik

| Aspek           | Nilai                                                      |
| --------------- | ---------------------------------------------------------- |
| Tinggi (detail) | 96dp; sparkline daftar 40dp; widget tanpa grafik di v1     |
| Garis           | 1,6dp, `StrokeCap.Round`, `StrokeJoin.Round`               |
| Isian           | gradien vertikal aksen 22 % → 0 %                          |
| Grid            | 3 garis horizontal, `onSurface` 8 %, 1dp                   |
| Label waktu     | 3 titik (awal/tengah/akhir), 10sp, `onSurfaceVariant`      |
| Titik terakhir  | lingkaran 3dp + halo 8dp 20 % (hanya rentang 1 j)          |
| Crosshair       | garis 1dp 45 %, bubble nilai + waktu, radius 10dp          |
| Celah data      | `Path` terputus (bukan garis lurus)                        |
| Ambang          | garis putus 1dp (`PathEffect.dashPathEffect`) warna `warn` |
| Kosong          | garis putus abu + "Belum cukup data" 12sp                  |
| Animasi         | reveal kiri→kanan 650 ms (bagian 8)                        |

Implementasi: `drawWithCache` + `Path` yang di-`remember` berdasarkan `(points, size)`, tanpa
alokasi di dalam `draw`. Tidak ada library grafik.

### 6.6 Widget

`app/src/main/res/xml/vps_widget_info.xml` mengikuti `notes_widget_info.xml`:

```xml
minWidth="250dp" minHeight="110dp" minResizeWidth="180dp" minResizeHeight="80dp"
targetCellWidth="4" targetCellHeight="2" resizeMode="horizontal|vertical"
updatePeriodMillis="1800000"
```

```
┌──────────────────────────────────┐
│ Server        vps-jakarta     ●  │  18sp bold + 12sp
│ 2 mnt lalu                       │
│ CPU  ███░░░░░░░░░░░░░░░░░░  12%  │  11sp label + bar 4dp
│ MEM  ████████░░░░░░░░░░░░░  48%  │
│ DSK  ██████░░░░░░░░░░░░░░░  39%  │
└──────────────────────────────────┘
```

- Radius 20dp, padding 14dp, `GlanceTheme.colors.widgetBackground` — sama dengan widget lain.
- Host yang ditampilkan: yang punya peringatan; kalau semua normal, host yang paling lama tidak
  diperbarui; kalau tidak ada host, state kosong.
- `LocalSize` < 200dp → hanya CPU + status.
- PIN aktif → "3 server · buka Taskify" (nama host bisa mengungkap infrastruktur).
- Ketuk → `taskify://server/{id}`.
- **Widget tidak menyentuh jaringan.** Ia membaca cache yang ditulis worker.
- Bar memakai `androidx.glance.appwidget.progressindicator.LinearProgressIndicator` (Glance 1.1+);
  kalau versi 1.2.0 berbeda, fallback dua `Box`.

### 6.7 Tema non-handcrafted

`ModuleColors.accent` menurunkan aksen dari `ThemeEngine.moduleAccent`, jadi modul baru otomatis
ikut tema pengguna tanpa kode tambahan. Yang perlu diperiksa manual: kontras `danger` pada latar
tint modul (dihitung saat implementasi, bukan diasumsikan).

---

## 7. Tata letak & responsif

### 7.1 Ponsel

- Edge-to-edge; konten memakai `contentPadding` dari shell (dok bawah 96dp).
- Terminal **menyembunyikan dok** dan memakai seluruh tinggi; status bar tetap terlihat.
- Layar detail: satu kolom, `LazyColumn`, kartu bisa digulir; tombol terminal ikut tergulir
  (bukan `bottomBar`) supaya tidak menutupi grafik di layar pendek.

### 7.2 Tablet / lanskap

- Daftar–detail dua panel: daftar 360dp + detail sisa lebar; garis pemisah 1dp, tanpa elevasi.
- Di lanskap ponsel, detail tetap satu kolom; kartu CPU dan memori bersebelahan (grid 2 kolom)
  karena tinggi lebih mahal daripada lebar.
- Terminal selalu layar penuh, termasuk di tablet: satu-satunya tempat di mana lebar tambahan
  benar-benar dipakai teks.

### 7.3 Insets & IME

| Area           | Perlakuan                                                                 |
| -------------- | ------------------------------------------------------------------------- |
| Status bar     | `statusBarsPadding` di header; terminal `WindowInsets.safeDrawing`        |
| Navigation bar | padding bawah pada daftar/detail; terminal: `safeDrawing` horizontal saja |
| IME            | `imePadding` pada baris tombol tambahan supaya tidak tertutup             |
| Keyboard fisik | `Ctrl/⌘ K` tetap Spotlight; di terminal semua kunci diteruskan ke sesi    |

### 7.4 Terminal di lanskap

- Bar atas menyusut menjadi 40dp, nama host tetap.
- Baris tombol tambahan tetap di bawah (di atas IME).
- Font minimum 11sp agar ≥ 80 kolom terlihat; `addon-fit` menghitung ulang `cols/rows` dan
  mengirim `setPtySize`.

---

## 8. Animasi

Semua memakai `TaskifyMotion` yang sudah ada — tidak ada durasi baru yang dikarang per layar.

### 8.1 Tabel gerak

| Interaksi                   | Spesifikasi                                          | Alasan                                             |
| --------------------------- | ---------------------------------------------------- | -------------------------------------------------- |
| Daftar → detail             | `screenOffset` spring(0,95 / 420) + `screenFloat`    | push hierarkis, sama dengan modul lain             |
| Detail → terminal           | `fadeThroughIn(0.98f)` / `fadeThroughOut(0.98f)`     | pergantian mode, bukan halaman baru                |
| Ganti rentang               | `AnimatedContent` fade 160 ms + grafik reveal 320 ms | data berubah, posisi layar tidak                   |
| Grafik pertama muncul       | clip kiri→kanan, 650 ms `LinearOutSlowInEasing`      | memperlihatkan arah waktu                          |
| Angka hero berubah          | fade + geser 8dp, 200 ms                             | angka tidak "menghitung" (lebar Fraunces bergeser) |
| Bar memori/disk             | `animateFloatAsState` spring(1 / 380)                | perubahan halus, tidak memantul                    |
| Dot "online"                | alpha 0,55 ↔ 1, 2,4 s, hanya saat layar terlihat     | tanda hidup, bukan distraksi                       |
| Dot "menyambung" (terminal) | alpha 0,3 ↔ 1, 900 ms                                | membedakan dari "online"                           |
| Badge modul (ada alert)     | scale 0,6 → 1, spring(0,9 / 500)                     | muncul sekali, tidak berulang                      |
| Snackbar "Token disalin"    | Material default                                     | konsisten                                          |
| Kursor terminal             | blink 1,2 s (xterm)                                  | bawaan terminal                                    |
| Widget                      | tidak ada animasi                                    | sistem yang mengatur                               |

### 8.2 Yang **tidak** dianimasikan

- Grafik tidak "mengalir" terus-menerus; setelah reveal, gambar statis.
- Tidak ada animasi saat data diperbarui diam-diam (cache → live): isi berganti, tanpa fade
  seluruh layar. Kedipan pada pembaruan latar terasa seperti bug.
- Tidak ada parallax, tidak ada shimmer pada angka (hanya skeleton saat benar-benar kosong).
- Dot status berhenti berdenyut saat aplikasi di latar belakang.

### 8.3 Reduce motion

Bila `LocalMotionDurationScale` ≈ 0 (pengaturan "hapus animasi" Android) atau battery saver:

- reveal grafik → langsung penuh;
- fade-through → potong (langsung ganti);
- denyut dot → statis;
- kursor terminal → tidak berkedip (xterm `cursorBlink: false`).

### 8.4 Kenapa angka tidak "rolling"

`TaskifyTextStyles.numeric` memakai Fraunces (proporsional). Animasi nilai per frame membuat
lebar teks berubah dan seluruh baris bergetar. Fade + geser 8dp memberi kesan "nilai baru" tanpa
getaran. Kalau nanti Fraunces versi variabel mendukung `tnum`, animasi angka bisa ditinjau ulang.

---

## 9. Terminal

### 9.1 Pilihan pustaka

| Bagian   | Kandidat               | Lisensi    | Keputusan                                                                        |
| -------- | ---------------------- | ---------- | -------------------------------------------------------------------------------- |
| SSH      | `mwiede/jsch`          | BSD-3      | **dipakai** — fork aktif, Android-friendly, `keyboard-interactive`, `setPtySize` |
| SSH      | `sshj`                 | Apache-2.0 | ditolak: bug parsing Ed25519 di Android masih terbuka (issue #1032)              |
| SSH      | Apache MINA SSHD       | Apache-2.0 | cadangan: lebih besar, NIO di Android belum terbukti                             |
| Emulator | **xterm.js 6**         | MIT        | **dipakai** — VT lengkap, truecolor, 6.0.0 rilis terbaru                         |
| Emulator | Termux `terminal-view` | **GPLv3**  | ditolak: menularkan lisensi ke seluruh Taskify                                   |
| Emulator | ConnectBot `vt320`     | Apache-2.0 | cadangan: tanpa truecolor, tidak dirawat                                         |
| Emulator | tulis sendiri          | —          | ditolak: bug CSI tidak ada habisnya                                              |

Kode ServerBox **tidak** disalin (AGPL-3.0). Yang diambil hanya pola: host key di-pin,
`WidgetStore` menyimpan token terenkripsi, dan pemisahan "jaringan di worker, widget hanya baca".

### 9.2 Kunci

- Dibuat di perangkat saat pertama kali dibutuhkan: **ECDSA P-256** (`ecdsa-sha2-nistp256`).
  OpenSSH menerimanya; JCE Android mendukungnya tanpa BouncyCastle.
- Format privat: OpenSSH (`-----BEGIN OPENSSH PRIVATE KEY-----`) dienkripsi AES-GCM dengan kunci
  Keystore — pola yang sama dengan `EncryptedSessionManager`, file di `filesDir/ssh/`.
- Kunci **publik** dikirim ke `vps_ssh_keys` (per `device_id`), supaya perangkat lain bisa
  menampilkan "perangkat ini belum terdaftar" + perintah pendaftaran.
- Kunci privat **tidak** ikut backup cloud (`data_extraction_rules.xml` sudah mengecualikan
  preferensi perangkat; direktori kunci ditambahkan).
- Rotasi kunci: buat baru, tampilkan perintah `authorized_keys` baru, hapus baris lama manual.
  Tidak ada tombol "hapus semua kunci" yang menghapus akses tanpa peringatan.

### 9.3 Host key & TOFU

1. Koneksi pertama: JSch mengembalikan fingerprint SHA256 (base64). Dialog menampilkan
   `SHA256:…` + tombol **Percayai dan sambung** / **Batal**.
2. Fingerprint disimpan di `vps_hosts.ssh_host_key` (server) dan cache lokal.
3. Koneksi berikutnya: `StrictHostKeyChecking=yes` dengan `HostKeyRepository` kustom.
   Fingerprint berbeda → **koneksi ditolak**, dialog merah, instruksi memverifikasi lewat
   konsol VPS (bukan tombol "tetap sambung").
4. Mengganti kunci host di server (reinstall OS) → pengguna harus menghapus pin lewat
   "Ubah host → Lupakan kunci host" dengan konfirmasi teks.

### 9.4 Sesi & foreground service

```
TerminalActivity/Composable ──► TerminalSession (holder + ring buffer 256 KB)
                                      │
                                SshSession (JSch)
                                      │
                             TerminalService (FGS specialUse)
```

- Service start saat sesi tersambung, stop saat terputus/keluar.
- Notifikasi: "Terminal · vps-jakarta", isi "Sesi aktif 00:12", aksi **Putuskan**.
- Tipe `specialUse` + `<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
android:value="ssh_terminal"/>`. Alasan: `dataSync` dibatasi 6 jam/24 jam di Android 15+ dan
  sesi SSH bukan transfer data. Catatan: kalau Taskify suatu hari masuk Play Store, deklarasi
  `specialUse` harus dijustifikasi saat review.
- `FLAG_KEEP_SCREEN_ON` selama sesi terlihat (bisa dimatikan di pengaturan terminal).
- Wake lock parsial **tidak** dipakai di v1. Kalau tes nyata menunjukkan koneksi mati saat layar
  mati, baru ditambahkan — dengan notifikasi yang menjelaskan.
- Rotasi layar: WebView dibuat ulang, buffer 256 KB diputar ulang (`term.reset()` lalu `write`),
  sehingga isi tidak hilang.
- Reconnect otomatis: 1 s, 2 s, 4 s, 8 s, 15 s (maks 5 percobaan), banner dengan hitungan.
  Setelah 5 gagal → tombol **Sambung ulang** manual.

### 9.5 Emulator xterm.js

- Aset lokal di `assets/xterm/` (`xterm.js`, `addon-fit.js`, `addon-web-links.js`), dimuat lewat
  `WebViewAssetLoader` — **tanpa jaringan**, tanpa CDN.
- Jembatan:

| Arah        | Mekanisme                                                                                |
| ----------- | ---------------------------------------------------------------------------------------- |
| SSH → layar | byte → base64 → `@JavascriptInterface write(b64)` → `atob` → `Uint8Array` → `term.write` |
| Layar → SSH | `term.onData` → `@JavascriptInterface input(String)` → `toByteArray(UTF_8)`              |
| Ukuran      | `addon-fit` → `@JavascriptInterface resize(cols, rows)` → `setPtySize`                   |
| Salin       | `onSelectionChange` → tombol "Salin" muncul di bar atas                                  |
| Tempel      | `term.paste()` (bracketed paste bila shell mendukung)                                    |

Base64 dipakai supaya karakter UTF-8 multi-byte tidak terpotong di tengah — kesalahan klasik
terminal buatan sendiri.

- Scrollback 5.000 baris; `fontFamily: 'JetBrains Mono'` (aset yang sudah ada), 13sp, pinch 10–20.
- Tema gelap tetap (bagian 1): latar `#151712`, teks `#EDE7DA`, 16 warna ANSI ditentukan manual
  agar kontras ≥ 4,5:1 di latar itu.
- Baris tombol tambahan (yang tidak ada di keyboard Android): `ESC TAB CTRL ALT ← ↓ ↑ → ^C ^D | ~`.
  `CTRL` dan `ALT` bersifat _sticky_: menyala sampai tombol berikutnya ditekan.
- Tempel multi-baris → dialog konfirmasi ("Tempel 14 baris?") sebelum dikirim. Ini bukan
  kenarsisan: satu tempel yang salah bisa menghapus berkas.
- Tautan di output (`addon-web-links`) dibuka lewat `CustomTabs` setelah konfirmasi, bukan
  langsung dieksekusi.

### 9.6 Perintah cepat kontekstual

Chip kecil di atas keyboard (bisa disembunyikan):

| Chip                 | Perintah      | Dari mana                               |
| -------------------- | ------------- | --------------------------------------- |
| `df -h`              | cek disk      | kartu Disk                              |
| `free -h`            | cek memori    | kartu Memori                            |
| `uptime`             | beban         | footer detail                           |
| `systemctl --failed` | layanan gagal | overflow detail                         |
| `docker ps`          | kontainer     | overflow detail (hanya jika ada Docker) |

Semua perintah **read-only**, dikirim ke sesi (tidak dijalankan otomatis tanpa terminal terlihat).
Dari kartu Disk, tombol "Periksa di terminal" membuka terminal host yang sama lalu menjalankan
`df -h` — satu transisi, bukan dua.

### 9.7 Autentikasi

| Metode                       | v1  | Catatan                                                       |
| ---------------------------- | --- | ------------------------------------------------------------- |
| Kunci publik                 | ✅  | default; satu-satunya yang disarankan                         |
| Kata sandi                   | ⚠️  | didukung, **tidak disimpan**; diminta tiap sesi               |
| `keyboard-interactive` (2FA) | ✅  | tantangan ditampilkan sebagai field; mendukung beberapa ronde |
| Agen SSH (`ssh-agent`)       | ❌  | tidak ada di Android tanpa aplikasi lain                      |
| `ssh-rsa` (SHA-1)            | ❌  | dinonaktifkan; server modern sudah memakai `rsa-sha2-*`       |

### 9.8 Batas yang jujur

- Latar belakang: sesi bertahan lewat FGS, tapi OEM agresif (Xiaomi/Huawei) tetap bisa membunuh
  aplikasi. Notifikasi FGS adalah pengingat bahwa sesi aktif.
- Bukan terminal grafis: tidak ada tmux control mode, tidak ada Sixel.
- Keyboard fisik: sebagian kombinasi (mis. `Ctrl+Shift+`) bergantung pada IME; baris tombol
  tambahan menutup celah yang paling sering.

---

## 10. Berkas (SFTP)

### 10.1 Kanal yang sama, bukan backend baru

Terminal dan berkas sama-sama berbicara SSH ke VPS. Karena itu:

| Keputusan                                                       | Alasan                                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| SFTP lewat `ChannelSftp` milik `mwiede/jsch` yang sudah dipakai | Nol dependensi baru; kunci, host-key pin, dan `Proxy`/jump host yang sama ikut terpakai                     |
| Transfer **langsung HP → VPS**                                  | Edge Function punya batas body 8 KB; menaruh berkas user di Postgres/Storage salah secara biaya dan privasi |
| Tidak ada tabel baru di Supabase                                | Daftar berkas tidak disinkronkan; yang sudah ada hanya `vps_hosts`                                          |
| Kanal terpisah dari terminal                                    | SFTP bisa jalan sambil shell aktif; satu `SSHClient` boleh membuka dua kanal                                |

Konsekuensi jujur: berkas hanya bisa diakses **saat HP tersambung ke VPS**. Tidak ada "folder yang
selalu ada" seperti Google Drive, dan tidak ada isi berkas tersimpan di HP kecuali yang kamu unduh.

### 10.2 Layar

Rute `ServerFilesRoute(hostId, path: String? = null)`, masuk dari ⋮ di detail host.
Deep link `taskify://server/{id}/files`.

| Bagian       | Isi                                                                                            |
| ------------ | ---------------------------------------------------------------------------------------------- |
| Bar atas     | panah kembali, nama host, ⋮ (folder baru, tampilkan tersembunyi, segarkan)                     |
| Breadcrumb   | `/` › `var` › `log` — ketuk untuk melompat; path panjang bisa digeser                          |
| Daftar       | folder dulu, lalu berkas; ikon per tipe; nama (satu baris, elipsis tengah), ukuran, waktu ubah |
| Baris status | `12 item · 3 dipilih · 4,2 GB` atau progres transfer aktif                                     |
| FAB          | unggah lewat SAF `OpenDocument`, bukan penjelajah penyimpanan sendiri                          |

Aksi per item (menu ⋮ di baris, atau long-press):

| Aksi                     | Catatan                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| Buka                     | folder → masuk; berkas → pratinjau                                                         |
| Pratinjau                | gambar ≤ 8 MB; teks/log 200 KB pertama (mono, bisa cari); selain itu "Unduh untuk membuka" |
| Unduh                    | SAF `CreateDocument`; nama dan folder tujuan dipilih pengguna                              |
| Unggah                   | satu atau banyak berkas, ditulis ke path yang sedang dibuka                                |
| Ganti nama / folder baru | `/` dan NUL ditolak; `..` dinormalkan                                                      |
| Hapus                    | dialog menyebut path lengkap dan jumlah item; tidak ada undo                               |
| Izin                     | oktet (`0644`), hanya bila user SSH punya hak                                              |
| Properti                 | path, ukuran, waktu, izin, pemilik, target symlink                                         |

Multi-select: unduh, hapus, atau salin path. Tidak ada "pindah" di v1.5 — ganti nama + salin dua
langkah lebih jujur daripada operasi yang bisa berhenti di tengah.

### 10.3 Transfer

| Hal       | Keputusan                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| Service   | FGS tipe **`dataSync`** — ini memang sinkronisasi data, dan batas 6 jam/24 jam Android 15 tidak relevan untuk transfer |
| Antrean   | satu antrean, maksimal 2 transfer paralel; sisanya menunggu                                                            |
| Progres   | per berkas + total; notifikasi ringkas `2 dari 5 · 41 %`, bisa batal                                                   |
| Resume    | `get`/`put` dengan offset; koneksi putus → 3× backoff, lalu ditandai gagal dan bisa diulang                            |
| Konflik   | tujuan sudah ada → timpa / ganti nama / lewati, diingat untuk sisa antrean                                             |
| Streaming | langsung ke `contentResolver.openOutputStream`; berkas tidak pernah ditampung di memori                                |
| Batas     | tidak ada batas ukuran buatan; yang membatasi kuota VPS dan waktu                                                      |

### 10.4 Kasus tepi yang wajib benar

1. **Symlink** — ditandai, targetnya ditampilkan; hapus menghapus tautannya, bukan isinya.
2. **Path traversal** — `..` dinormalkan sebelum dikirim; menolak path di luar `~` kecuali user
   memang `root`.
3. **Nama non-UTF8** — ditampilkan dengan pengganti (`�`) tapi tetap bisa diunduh/dihapus lewat
   byte aslinya.
4. **Berkas > 2 GB** — `Long` di semua tempat; tidak ada `Int` untuk ukuran.
5. **`EACCES`/`EROFS`** — pesan manusiawi ("Izin ditolak: /etc bukan milik user ini"), bukan kode.
6. **Direktori 50 ribu berkas** — halaman pertama 200 item + "muat lagi"; jangan menunggu semua.
7. **VPS tanpa SFTP subsystem** — sebagian image mematikan `Subsystem sftp`; deteksi dan beri
   pesan, jangan menampilkan folder kosong.
8. **Beda jam server** — waktu ubah ditampilkan di WIB; beri penanda "server 3 j lebih lambat"
   bila selisih > 2 menit.

### 10.5 Pagar

Menulis berkas ke VPS adalah kemampuan paling berbahaya di modul ini — lebih berbahaya daripada
terminal, karena satu ketukan bisa menimpa `sshd_config` tanpa jejak yang terlihat.

- **Tidak ada aksi destruktif tanpa path lengkap terlihat.** Dialog hapus menampilkan
  `/var/log/nginx/access.log`, bukan `access.log`.
- **Tidak ada "jalankan sebagai root".** Yang bisa dilakukan adalah yang diizinkan user SSH-nya.
- **Tidak ada hapus rekursif di v1.5.** Folder harus dikosongkan dulu; ini menyelamatkan satu
  kesalahan ketuk.
- **Tidak ada daftar berkas di Supabase**, dan path tidak boleh masuk log (`Log.d` dilarang).
- **`.ssh`, `authorized_keys`, `*.pem`** diberi penanda di pratinjau ("kunci privat — hati-hati
  saat membagikan tangkapan layar").
- **Host key tetap dipin.** SFTP tidak punya jalur sendiri untuk melewati verifikasi.

### 10.6 Batas yang jujur

Bukan editor kode, bukan manajer arsip, bukan root explorer. Tidak ada ekstrak/kompresi, pemutar
media, mount, atau berbagi tautan — semuanya ada di ServerBox dan semuanya menambah permukaan uji.
Yang ada: menelusuri, memindahkan berkas, dan mengintip isinya.

### 10.7 Ukuran pekerjaan

| Bagian                                                                              | Perkiraan                                  |
| ----------------------------------------------------------------------------------- | ------------------------------------------ |
| `:core:ssh` + `ChannelSftp`: daftar, unduh, unggah, hapus, ganti nama, mkdir, chmod | 3–4 hari                                   |
| Layar + state + multi-select + breadcrumb + pratinjau                               | 3–4 hari                                   |
| FGS transfer + antrean + resume + notifikasi progres                                | 2–3 hari                                   |
| Kasus tepi 10.4 + tes + golden                                                      | 2 hari                                     |
| **Total**                                                                           | **± 10–13 hari**, satu PR `feat/vps-files` |

Ditunda ke v2: arsip (zip/tar), pratinjau media, edit teks di tempat, pencarian isi berkas,
bookmark, dan transfer antar dua host.

---

## 11. Notifikasi & alarm

### 11.1 Ambang

| Alarm         | Aturan                                               | Contoh                       |
| ------------- | ---------------------------------------------------- | ---------------------------- |
| CPU tinggi    | rata-rata 3 sampel terakhir ≥ `alert_cpu_pct`        | "CPU 94 % selama 3 menit"    |
| Memori tinggi | sampel terakhir ≥ `alert_mem_pct`                    | "Memori 3,6 / 3,9 GB (92 %)" |
| Disk penuh    | mount terburuk ≥ `alert_disk_pct`                    | "/var 47,1 / 50 GB (94 %)"   |
| Offline       | tidak ada sampel > `alert_offline_s` (default 5 mnt) | "vps-jakarta diam 14 menit"  |

Anti-spam:

- Histeresis: padam saat nilai < ambang − 5.
- Cooldown 30 menit per (host, jenis).
- Jam tenang 22.00–07.00: semua alarm `warn` ditahan, `danger` tetap dikirim (disk 98 % bukan
  hal yang bisa menunggu pagi).
- Satu notifikasi per host per siklus worker; beberapa alarm digabung ("CPU dan disk tinggi").

### 11.2 Saluran

`CHANNEL_VPS = "vps_alerts"`, `IMPORTANCE_DEFAULT`, dibuat di `ContextNotifier` yang sudah ada.
Notifikasi:

```
vps-jakarta · CPU 94 %
Selama 3 menit terakhir · ketuk untuk melihat
[Lihat]  [Bisukan 1 jam]
```

`Bisukan 1 jam` menulis `mutedUntil` di cache lokal (tidak mengubah ambang server). Setelah 1 jam,
alarm kembali aktif dengan sendirinya.

### 11.3 Yang tidak dijanjikan

Worker berjalan tiap ±15 menit dan bisa tertunda Doze. Notifikasi **bukan** pengganti alerting
server (Uptime Kuma/Prometheus). Ini ditulis di layar detail ("diperiksa tiap ±15 menit") supaya
tidak ada harapan palsu.

---

## 12. Rencana kerja

Urutan dipilih supaya bagian paling berisiko (terminal) terbukti lebih awal, dan supaya setiap
fase menghasilkan sesuatu yang bisa dipakai.

| Fase       | Isi                                                                                            | Selesai kalau                                                                                                                                            | Repo         |
| ---------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **P0** ✅  | skema, `vps-ingest`, agent, README                                                             | `curl` dari mesin nyata → baris di Postgres; RLS diuji PGlite                                                                                            | webapp       |
| **P1** ✅  | `vps-hosts` + kolom ambang + `vps_series` + `schedule-vps-prune.sql`; `:core:domain:vps` + tes | `:core:domain:test` hijau (18 tes); 101 tes migrasi PGlite hijau; `create → token → ingest → series` teruji di SQL                                       | webapp + apk |
| **P2** ✅  | `:core:data:vps` (api, cache, repo) + daftar & tambah host                                     | tambah host nyata dari app; daftar bertahan setelah app dimatikan; 7 tes repository + golden daftar/form/token                                           | apk          |
| **P3a** ✅ | keygen + Keystore, pin host key, sesi shell, xterm.js di WebView                               | 7 tes kunci hijau; terminal tersambung di perangkat **belum diuji** — lihat `flaky.md` §5                                                                | apk          |
| **P3b** ✅ | FGS `specialUse`, auto-`tmux`, reconnect otomatis                                              | service hidup saat layar mati & aksi Putuskan; `tmux -A` memulihkan sesi; reconnect 3× — **belum diuji perangkat**                                       | apk          |
| **P3c** ✅ | Layar akses SSH: alamat/pengguna/port + kunci publik perangkat                                 | tersimpan lewat `vps-hosts` update, cache disegarkan, 14 tes validasi/VM + golden; registrasi Koin `SshKeyStore` diperbaiki                              | apk          |
| **P4** ✅  | Detail + grafik + disk/jaringan + state offline                                                | crosshair geser/ketuk (8 tes + golden), banner cache, satu ember tergambar, rentang 1j–7h berpindah, menu ⋮ berfungsi — **gestur belum diuji perangkat** | apk          |
| **P5**     | WorkManager + widget + notifikasi ambang                                                       | widget ter-refresh tanpa membuka app; notifikasi muncul saat CPU dipaksa 100 %                                                                           | apk          |
| **P6**     | Berkas (SFTP) `v1.5`: `ChannelSftp`, layar, antrean transfer, FGS `dataSync`                   | unduh 1 GB lalu matikan layar → progres benar; resume setelah jaringan putus; hapus menampilkan path penuh                                               | apk          |
| **P7**     | polish: a11y, golden screenshot, animasi, dokumentasi, CI                                      | `:app:compileDebugKotlin` + CI hijau; TalkBack membaca semua angka                                                                                       | apk          |

Perkiraan kasar: ± 6.500 baris Kotlin (± 1.500 di antaranya layar Berkas) + 900 baris SQL/TS,
7 PR. Bukan janji tanggal.

Urutan PR:

1. webapp: `feat/vps-backend` (migrasi + dua fungsi + agent + jadwal prune).
2. apk: `feat/vps-domain` (domain + data + tes).
3. apk: `feat/vps-terminal` (ssh + terminal; paling berisiko, paling awal).
4. apk: `feat/vps-ui` (daftar/detail/grafik).
5. apk: `feat/vps-automation` (worker/widget/notifikasi).
6. apk: `feat/vps-polish`.
7. apk: `feat/vps-files` (SFTP + layar berkas). Boleh menyusul setelah v1 dipakai beberapa minggu.

Dokumen ini ikut di PR webapp pertama (`docs/RANCANGAN-VPS.md`), lalu ditautkan dari PR APK.

---

## 13. Pengujian

### 13.1 Yang diuji lokal (murah)

| Lapisan           | Alat                             | Isi                                                                                             |
| ----------------- | -------------------------------- | ----------------------------------------------------------------------------------------------- |
| `core:domain:vps` | JUnit                            | health, histeresis alert, cooldown, merge cache, format angka, bucketing                        |
| `core:data:vps`   | fake `VpsRemote`/`VpsCacheStore` | urutan cache→live, error tidak menghapus cache, logout membersihkan                             |
| `core:ssh`        | JUnit + fake socket              | format kunci, fingerprint, tolak host key berubah, prompt keyboard-interactive                  |
| SQL               | PGlite (`supabase/tests`)        | DDL, RLS (pemilik lihat, orang lain 0, tulis ditolak), `vps_series` deterministik, `vps_prune`  |
| Agent             | bash                             | `--print` dijalankan nyata (sudah); `install.sh` di container `debian:stable` bila memungkinkan |
| UI                | Compose + Robolectric            | state matrix, golden terang/gelap                                                               |
| `core:ssh` SFTP   | JUnit + `ChannelSftp` palsu      | normalisasi path, tolak `..`, offset resume, nama non-UTF8, tanpa path di log                   |
| Berkas UI         | Compose + Robolectric            | kosong, memuat, galat izin, 50 ribu item, pilih banyak                                          |

### 13.2 Yang **tidak** dijalankan lokal

`:app:test` penuh dan `./gradlew test` — mesin 3 GB/2 core menggantung (pengalaman sebelumnya).
Lokal hanya `:core:domain:test` dan `:app:compileDebugKotlin` dengan
`-Xmx1200..1400m`, lalu `./gradlew --stop`. Sisanya CI.

### 13.3 Yang hanya bisa diuji di perangkat nyata

- xterm.js + IME OEM (Samsung, Xiaomi, Gboard) — keyboard, emoji, copy/paste.
- FGS bertahan saat layar mati dan aplikasi di latar 30 menit.
- Rotasi layar saat sesi aktif (buffer diputar ulang).
- Worker 15 menit saat Doze.
- Widget setelah reboot.
- Host key mismatch (ubah fingerprint di server).
- Token rotasi: agent lama harus 401.
- Berkas: unduh 1 GB, matikan layar 10 menit — progres benar, resume tidak mengulang dari nol.
- Berkas: VPS dengan `Subsystem sftp` dimatikan → pesan jelas, bukan folder kosong.

### 13.4 Daftar periksa manual (ringkas)

```
[ ] Tambah host → salin perintah → jalankan → "data pertama" muncul < 2 menit
[ ] Matikan agent → daftar menampilkan "Offline" tanpa kehilangan data
[ ] Nyalakan lagi → status kembali tanpa restart app
[ ] Rotasi token → agent 401 → perbarui env → jalan lagi
[ ] Terminal: login kunci, `htop`, resize lanskap, Ctrl+C lewat baris tombol
[ ] Terminal: cabut jaringan → banner reconnect → sambung → tmux masih ada
[ ] Host key: ganti kunci server → dialog blokir
[ ] Widget: ubah CPU → worker → widget berubah tanpa buka app
[ ] Notifikasi: `stress --cpu 4` → alarm CPU
[ ] PIN aktif → widget menyembunyikan nama host
[ ] Berkas: buka `/var/log`, unduh `syslog`, unggah ke `~`, hapus (path lengkap tampil dulu)
[ ] Berkas: cabut jaringan di tengah unduhan → lanjutkan tanpa mulai dari nol
[ ] Font 200 % & TalkBack
```

---

## 14. Risiko

| Risiko                                         | Kemungkinan | Dampak | Mitigasi                                                                                |
| ---------------------------------------------- | ----------- | ------ | --------------------------------------------------------------------------------------- |
| xterm.js + IME OEM bermasalah                  | Sedang      | Tinggi | baris tombol tambahan; uji di 3 OEM; cadangan `vt320`                                   |
| JSch ECDSA ditolak server lama                 | Rendah      | Sedang | tampilkan opsi `rsa-sha2-256` 3072-bit; jangan `ssh-rsa` SHA-1                          |
| FGS `specialUse` ditolak Play (jika publikasi) | Sedang      | Sedang | Taskify dipasang via APK; kalau ke Play, siapkan justifikasi atau turun ke `dataSync`   |
| Doze menunda worker berjam-jam                 | Tinggi      | Sedang | tulis "±15 menit"; jangan janjikan realtime; v2 Web Push                                |
| Token tertinggal di riwayat shell              | Sedang      | Tinggi | installer menanyakan token (tidak di command); env 0600                                 |
| Sesi mati saat layar mati di OEM agresif       | Sedang      | Sedang | FGS + notifikasi; wake lock menyusul bila terbukti perlu                                |
| Grafik "terlihat kosong" padahal data ada      | Rendah      | Sedang | uji bucketing dengan data tidak rata; `n` per bucket bisa ditampilkan di tooltip        |
| Data 7 hari membengkak                         | Rendah      | Rendah | `vps_prune` harian; batas 10 host; 60 detik minimum                                     |
| Klien menimpa berkas sistem VPS                | Sedang      | Tinggi | path lengkap di dialog; tanpa hapus rekursif; tanpa root otomatis; host key tetap dipin |
| Transfer putus di tengah berkas besar          | Tinggi      | Sedang | resume offset + 3× backoff; ditandai gagal dan bisa diulang manual                      |
| Nama berkas non-UTF8 bikin galat               | Sedang      | Rendah | byte asli disimpan, tampilan pakai pengganti; uji di `core:ssh`                         |
| AGPL ServerBox tanpa sengaja tersalin          | Rendah      | Tinggi | hanya pola; tidak ada file/comments dari repo itu; reviewer wajib cek                   |

---

## 15. Yang perlu kamu putuskan

Saya sudah memilih default untuk semuanya; bagian ini supaya kamu bisa membantah **sebelum**
kodenya ditulis.

| #   | Pertanyaan                                          | Default saya              | Kenapa                                                          |
| --- | --------------------------------------------------- | ------------------------- | --------------------------------------------------------------- |
| 1   | Nama modul: **"Server"** atau "VPS"?                | **Server**                | Mencakup VPS, dedikasi, homelab; "VPS" terlalu sempit           |
| 2   | Terminal selalu gelap, atau ikut tema?              | **Selalu gelap**          | 16 warna ANSI tidak terbaca di latar terang                     |
| 3   | Auto-`tmux` saat menyambung?                        | **Aktif**, bisa dimatikan | Reconnect memulihkan pekerjaan, bukan shell kosong              |
| 4   | Token lewat prompt installer, bukan di perintah?    | **Ya**                    | Tidak tertinggal di `~/.bash_history`                           |
| 5   | FGS `specialUse` (bukan `dataSync`)?                | **Ya**                    | Tidak kena batas 6 jam Android 15                               |
| 6   | Notifikasi hanya saat worker jalan (±15 menit)?     | **Ya, v1**                | Tanpa FCM tidak ada jalur push; jangan menjanjikan realtime     |
| 7   | Berkas (SFTP) masuk v1.5, bukan v1?                 | **Ya**                    | v1 harus terpakai dulu; SFTP menambah kemampuan menulis ke VPS  |
| 8   | Transfer pakai FGS `dataSync` (bukan `specialUse`)? | **Ya**                    | Ini memang sinkronisasi data; jenis FGS harus sesuai peruntukan |
| 9   | Hapus rekursif ada di v1.5?                         | **Tidak**                 | Satu ketukan salah bisa menghapus direktori sistem              |
| 10  | Pratinjau teks dibatasi 200 KB?                     | **Ya**                    | Cukup untuk log; mencegah HP menarik `syslog` 4 GB              |

Kalau kesepuluh default ini kamu setujui, yang saya kerjakan berikutnya adalah **P1**: `vps-hosts`,
`vps_series`, kolom ambang, jadwal prune, lalu `:core:domain:vps` + tesnya — belum menyentuh UI,
supaya kontraknya terkunci dulu.
