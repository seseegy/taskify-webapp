# Panduan Setup Taskify

Ikuti berurutan. Total ±30 menit. Semua layanan memakai **free tier**.

| Layanan            | Untuk apa                                                 |
| ------------------ | --------------------------------------------------------- |
| Supabase           | Auth (login), Postgres (sumber kebenaran data)            |
| PowerSync Cloud    | Sinkronisasi Postgres ↔ SQLite di browser (offline-first) |
| Cloudflare Workers | Hosting web app (static assets)                           |
| Cloudflare R2      | File zip/struk (tahap 6, belum perlu sekarang)            |

---

## 1. Prasyarat lokal

- Node.js 22+ (`.nvmrc`), pnpm 11+ (`corepack enable`)
- `pnpm install`

## 2. Supabase

### 2.1 Buat project

1. [supabase.com/dashboard](https://supabase.com/dashboard) → **New project**.
2. Region: **Southeast Asia (Singapore)** (paling dekat ke Indonesia).
3. Simpan **database password** di password manager.

### 2.2 Matikan pendaftaran publik

**Authentication → Sign In / Providers** → matikan **Allow new users to sign up**.
Taskify hanya untuk 1 akun; akunmu dibuat manual di langkah 2.5.

### 2.3 Jalankan migrasi

Pilih salah satu:

**A. Supabase CLI (disarankan)**

```bash
npx supabase login
npx supabase link --project-ref <project-ref>   # project-ref ada di URL dashboard
pnpm db:push
```

**B. Manual** — buka **SQL Editor**, jalankan isi file di `supabase/migrations/` **berurutan** (nama file = urutan).

Migrasi membuat: 21 tabel tersinkron (plus 2 tabel khusus server untuk pengingat), RLS + grant, publication `powersync`, dan trigger data awal.

### 2.4 Role replikasi untuk PowerSync

Ada dua kemungkinan, tergantung cara instance PowerSync dibuat:

**A. Integrasi Supabase (umum).** Supabase sudah membuat sendiri role bernama `powersync_<hash>`.
Jangan buat role baru. Lewati ke langkah 2.5, lalu pastikan role itu bisa membaca tabel yang
dibuat migrasi (lihat **2.4b**).

**B. Manual.** Di **SQL Editor** (ganti password dengan hasil `openssl rand -base64 32`):

```sql
create role powersync_role with replication bypassrls login password 'GANTI_DENGAN_PASSWORD_ACAK';
```

> Jangan pernah menghubungkan PowerSync sebagai user `postgres`.

### 2.4b Beri hak baca (WAJIB, juga setiap kali ada tabel baru)

`grant ... on all tables` hanya berlaku untuk tabel yang **sudah ada** saat dijalankan. Setiap
migrasi yang menambah tabel (mis. `pw_keys` & `pw_items` dari modul Sandi) harus diikuti perintah
ini, kalau tidak Validate di PowerSync gagal dengan `permission denied for table …` dan
`This table could not be found in the source schema`.

Perintah di bawah mencari nama role-nya otomatis, jadi cocok untuk opsi A maupun B:

```sql
do $$
declare r text;
begin
  for r in select rolname from pg_roles where rolname like 'powersync%' loop
    execute format('grant select on all tables in schema public to %I', r);
    -- supaya tabel baru buatan migrasi berikutnya otomatis bisa dibaca
    execute format(
      'alter default privileges for role postgres in schema public grant select on tables to %I', r);
  end loop;
end $$;
```

Periksa hasilnya (tabel yang dicek harus muncul dengan grantee `powersync…`):

```sql
select table_name, grantee from information_schema.role_table_grants
where table_name in ('tasks', 'pw_keys') and privilege_type = 'SELECT'
order by table_name, grantee;
```

### 2.5 Buat akunmu

**Authentication → Users → Add user → Create new user**: isi email & password, centang **Auto Confirm User**.

Trigger otomatis membuat pengaturan, dompet **Tunai** & **Bank**, dan 13 kategori default.
Cek di **Table Editor → wallets**. Jika kosong (akun dibuat sebelum migrasi), jalankan:

```sql
select public.seed_user_defaults('<uuid-user>');
```

Saat pertama kali login, aplikasi **mewajibkan** pendaftaran aplikasi authenticator (verifikasi dua langkah). Lihat §13.

### 2.6 Catat kredensial

**Project Settings → API Keys**: salin **Project URL** dan **Publishable key** (`sb_publishable_…`).

## 3. PowerSync Cloud

1. [dashboard.powersync.com](https://dashboard.powersync.com) → buat project → **Create instance** (region terdekat).
2. **Database connection**: ambil detail dari Supabase **Connect → Direct connection**.
   - Host `db.<project-ref>.supabase.co`, port `5432`, database `postgres`
   - Username: role dari langkah 2.4 (`powersync_<hash>` atau `powersync_role`), beserta passwordnya
   - SSL mode: `verify-full`
   - Klik **Test connection** → **Save**.
3. **Client Auth**: centang **Use Supabase Auth**, biarkan JWT secret kosong (project Supabase baru memakai signing key asimetris). **Save and Deploy**.
   - Project lama dengan _Legacy JWT secret_: isi secret dari Supabase → Project Settings → JWT.
4. **Sync Streams**: tempel isi [`powersync/sync-config.yaml`](../powersync/sync-config.yaml) → **Validate** → **Deploy**.
5. Salin **Instance URL** (`https://<id>.powersync.journeyapps.com`).

## 4. Jalankan lokal

```bash
cp .env.example .env.local   # lalu isi 3 variabel
pnpm dev                     # http://localhost:5173
```

Login → status di sidebar berubah dari _Menghubungkan…_ → _Menyinkron…_ → **Tersinkron**.
Halaman Keuangan/Beranda memakai dompet hasil seed, jadi saldo `Rp 0` berarti sync berhasil.

## 5. Deploy ke Cloudflare Workers

1. Push repo ke GitHub.
2. Cloudflare dashboard → **Workers & Pages → Create → Workers → Connect to Git** → pilih `taskify-webapp`.
3. Build configuration:
   - Build command: `pnpm build`
   - Deploy command: `npx wrangler deploy`
   - Root directory: `/`
   - Environment variables: semua variabel `VITE_*` yang kamu pakai dari `.env.local` (3 wajib + yang opsional), plus `NODE_VERSION=22`
4. Setelah deploy, tambahkan URL `https://<nama>.<subdomain>.workers.dev` ke:
   - Supabase **Authentication → URL Configuration** (Site URL & Redirect URLs)
   - **CORS policy** bucket `taskify-files` (§8.2) — tanpa ini upload Vault gagal di produksi

Konfigurasi deploy ada di [`wrangler.jsonc`](../wrangler.jsonc): isi `dist/` disajikan sebagai
static assets, dan `not_found_handling: "single-page-application"` membuat rute `/tugas`,
`/keuangan`, dan lainnya tetap bekerja saat dibuka langsung (ditangani react-router di klien).

> `pnpm-workspace.yaml` memuat `allowBuilds` untuk `esbuild` & `workerd` — pnpm 11 memblokir
> build script dependensi secara default, dan wrangler membutuhkan keduanya. Tanpa itu, deploy
> gagal dengan `ERR_PNPM_IGNORED_BUILDS`.

### Header keamanan

[`public/_headers`](../public/_headers) ikut ter-deploy dan memasang CSP, `X-Frame-Options`,
`Referrer-Policy`, dan `Permissions-Policy`. Setelah deploy pertama, buka DevTools → Console dan
pastikan tidak ada pesan _"Refused to …"_ dari CSP.

CSP memuat hash SHA-256 dari skrip inline anti-kedip tema di `index.html`. **Kalau skrip itu
diubah, hash harus dihitung ulang** (gejalanya ringan: tema berkedip sekali saat dibuka):

```bash
pnpm build
node -e "const fs=require('fs'),c=require('crypto');const s=/<script>([\s\S]*?)<\/script>/.exec(fs.readFileSync('dist/index.html','utf8'))[1];console.log('sha256-'+c.createHash('sha256').update(s).digest('base64'))"
```

Tempel hasilnya ke `script-src` di `public/_headers`.

## 6. Install di HP Android

Buka URL aplikasi di **Chrome** → menu ⋮ → **Install app** / **Tambahkan ke layar utama**.
Lalu di Taskify: **Pengaturan → Penyimpanan persisten → Aktifkan** dan, jika mau, **Aktifkan PIN**.

## 7. Pengingat (notifikasi Web Push)

Alur: **pg_cron** (tiap menit) → Edge Function **`send-reminders`** → Web Push ke perangkatmu.

### 7.1 Jalankan migrasi baru

`pnpm db:push`, atau jalankan `supabase/migrations/20261006000100_reminders.sql` di SQL Editor.

> **Memperbarui instalasi yang sudah berjalan** (migrasi `20261008000100_reminder_retry.sql`, pengingat dicoba ulang jika push gagal): deploy fungsi **dulu** (`pnpm fn:deploy`), baru `pnpm db:push`. Fungsi baru aman di atas skema lama; kebalikannya mengirim ulang pengingat karena fungsi lama tidak menandai terkirim. Urutan ini hanya dijaga dokumentasi (tidak ada CI yang menerapkan migrasi), jadi jangan dibalik. Migrasi `20261008000200_attachments_received_at.sql` (pembersihan lampiran memakai waktu server) tidak bergantung pada urutan; fungsi `files` juga perlu di-deploy ulang (`pnpm fn:deploy:files`) untuk penelusuran bucket berhalaman.

### 7.2 Buat kunci VAPID

```bash
pnpm vapid:generate
```

Output-nya berisi 3 hal:

1. `VITE_VAPID_PUBLIC_KEY=…` → tambahkan ke `.env.local` **dan** ke environment variables Cloudflare Workers. Ini kunci publik, aman.
2. Perintah `supabase secrets set VAPID_KEYS_JSON=…`, `CRON_SECRET=…`, dan `VAPID_SUBJECT=…` → ini **rahasia**, jangan di-commit.
3. Nilai `CRON_SECRET` juga dipakai lagi di langkah 7.4.

### 7.3 Deploy Edge Function

```bash
npx supabase login
npx supabase link --project-ref <project-ref>
# jalankan 3 perintah "secrets set" dari langkah 7.2
pnpm fn:deploy        # = supabase functions deploy send-reminders --no-verify-jwt
```

Kalau Docker tidak terpasang, tambahkan `--use-api`.
**Tanpa CLI:** di Dashboard buka **Edge Functions → Deploy a new function → Via Editor**, beri nama `send-reminders`, lalu tempel isi `supabase/functions/send-reminders/index.ts`. Setelah itu matikan **Verify JWT** di pengaturan fungsi, dan isi 3 secret di **Edge Functions → Secrets**.

### 7.4 Jadwalkan cron

Buka `supabase/sql/schedule-reminders.sql`, ganti `<project-ref>` dan `<CRON_SECRET…>`, lalu jalankan di **SQL Editor**.

### 7.5 Aktifkan di perangkat

1. Pakai versi yang sudah di-deploy (atau `pnpm build && pnpm preview`). Service worker **tidak aktif** di `pnpm dev`.
2. Di Android: **install** Taskify dulu dari Chrome (lihat langkah 6).
3. Buka **Pengaturan → Notifikasi pengingat → Aktifkan notifikasi**, lalu tekan **Kirim notifikasi uji**.
4. Buat tugas dengan jam dan pengingat "Saat jatuh tempo" sekitar 2 menit dari sekarang, lalu tunggu notifikasinya.

Cek kalau tidak muncul:

```sql
select * from cron.job_run_details order by start_time desc limit 5;          -- cron jalan?
select status_code, content from net._http_response order by id desc limit 5; -- respons fungsi
```

Log fungsi ada di **Edge Functions → send-reminders → Logs**.

> Kuota: cron tiap menit ≈ 43 ribu panggilan/bulan, masih jauh di bawah batas free tier (500 ribu). Pengingat yang terlambat lebih dari 24 jam (misalnya karena project ter-pause) tidak dikirim. Jika push gagal sesaat, pengingat dicoba lagi tiap 3 menit (maks. 5 kali).

## 8. Vault & lampiran (Cloudflare R2)

Isi file (zip project, foto struk, gambar jurnal) disimpan di R2. Metadata di tabel `attachments`. Browser **tidak pernah** memegang key R2: Edge Function `files` membuat presigned URL berumur 10–15 menit.

### 8.1 Buat bucket

Cloudflare Dashboard → **R2 Object Storage** → **Create bucket**, beri nama mis. `taskify-files`, location _Automatic_. Biarkan **tidak publik**.

### 8.2 Atur CORS bucket

Bucket → **Settings → CORS policy → Add/Edit**, lalu tempel (ganti domain Pages-mu):

```json
[
  {
    "AllowedOrigins": [
      "http://localhost:5173",
      "http://localhost:4173",
      "https://<nama>.<subdomain>.workers.dev"
    ],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["content-type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

### 8.3 Buat API token R2

R2 → **Manage R2 API Tokens → Create API token**:

- Permission: **Object Read & Write**
- Specify bucket: hanya `taskify-files`

Catat **Access Key ID**, **Secret Access Key**, dan **Account ID** (ada di halaman R2 / URL dashboard).

### 8.4 Secret & deploy Edge Function

```bash
npx supabase secrets set R2_ACCOUNT_ID='<account-id>' R2_BUCKET='taskify-files' \
  R2_ACCESS_KEY_ID='<access-key-id>' R2_SECRET_ACCESS_KEY='<secret-access-key>'
pnpm fn:deploy:files     # = supabase functions deploy files --no-verify-jwt
```

`CRON_SECRET` dipakai bersama fungsi pengingat (§7), jadi tidak perlu dibuat lagi.
**Tanpa CLI:** buat fungsi `files` via Dashboard (tempel `supabase/functions/files/index.ts`), matikan **Verify JWT**, lalu isi 4 secret di atas.

### 8.5 Migrasi & jadwal pembersihan

1. Jalankan `supabase/migrations/20261007000100_attachments_cleanup.sql` (atau `pnpm db:push`).
2. Jalankan `supabase/sql/schedule-attachment-cleanup.sql` di SQL Editor. File ini memakai secret Vault dari §7.4.

Pembersihan harian menghapus objek R2 untuk lampiran yang:

- dihapus,
- gagal terunggah lebih dari 2 hari,
- induknya sudah di Sampah lebih dari 30 hari,

serta objek yatim yang tidak punya baris.

### 8.6 Coba

Vault → **Project** → buat project → tarik file zip. Isi zip dicek dulu (`.env`, `node_modules`, `.git`, hasil build, file duplikat). Setelah terunggah, **Lihat isi** menampilkan pohon folder & isi file. Di Keuangan, buka transaksi → **Foto struk**.

> Kuota gratis R2: 10 GB penyimpanan, unduhan (egress) gratis. Pemakaian tampil di halaman Vault.

## 9. Backup & keep-alive (GitHub Actions)

Dua workflow di `.github/workflows/`:

| Workflow        | Jadwal                         | Fungsi                                                                                     |
| --------------- | ------------------------------ | ------------------------------------------------------------------------------------------ |
| `keepalive.yml` | tiap 2 hari, 01:17 UTC         | Query ringan ke Postgres supaya project free tier tidak di-pause                           |
| `backup.yml`    | Senin 02:00 WIB (Minggu 19:00) | `pg_dump` skema `public` + data `auth.users`, enkripsi, unggah ke R2 (`scripts/backup.sh`) |

Backup **tidak** menyertakan isi file R2 (zip, foto). Itu sudah tersimpan di R2 sendiri. Yang di-backup adalah semua data aplikasi, termasuk metadata lampiran.

### 9.1 Bucket & token khusus backup

Pisahkan dari bucket aplikasi, supaya token aplikasi yang bocor tidak bisa menghapus backup, dan sebaliknya.

1. R2 → **Create bucket** → mis. `taskify-backups` (tidak publik, CORS tidak perlu).
2. **Manage R2 API Tokens → Create API token** → _Object Read & Write_, hanya bucket `taskify-backups`. Catat Access Key ID & Secret.

### 9.2 Connection string database

Supabase Dashboard → **Connect** → **Session pooler** (IPv4; runner GitHub tidak mendukung IPv6, jadi koneksi _Direct_ tidak bisa). Bentuknya:

```
postgresql://postgres.<ref>:<password-db>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

Pakai port **5432** (session), bukan 6543 (transaction), karena `pg_dump` butuh mode session.

### 9.3 Passphrase enkripsi

Backup berisi jurnal & data keuangan, jadi passphrase **wajib**: workflow gagal (tanpa men-dump apa pun) bila secret ini kosong. Buat yang kuat, lalu simpan di password manager. Tanpa passphrase ini, backup tidak bisa dibuka.

```bash
openssl rand -base64 32
```

### 9.4 Isi GitHub secrets

Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret                        | Isi                                    |
| ----------------------------- | -------------------------------------- |
| `SUPABASE_DB_URL`             | connection string §9.2                 |
| `R2_ACCOUNT_ID`               | Account ID Cloudflare (sama dengan §8) |
| `R2_BACKUP_BUCKET`            | `taskify-backups`                      |
| `R2_BACKUP_ACCESS_KEY_ID`     | Access Key ID token §9.1               |
| `R2_BACKUP_SECRET_ACCESS_KEY` | Secret Access Key token §9.1           |
| `BACKUP_PASSPHRASE`           | passphrase §9.3                        |

Lalu **Actions → Backup database → Run workflow** sekali untuk mencoba, dan cek ada file `backups/taskify-<waktu>.tar.gz.enc` di bucket. Lakukan hal yang sama untuk **Keep-alive Supabase**. Hanya 12 arsip terbaru yang disimpan (±3 bulan).

> GitHub menonaktifkan workflow terjadwal di repo yang tidak ada commit selama 60 hari. Kamu akan dapat email peringatan; cukup klik **Enable workflow** di tab Actions.

### 9.5 Restore

Unduh arsip dari R2, lalu:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in taskify-XXXX.tar.gz.enc -out backup.tar.gz
tar -xzf backup.tar.gz          # → public.dump, auth_users.dump, manifest.txt
```

Ke **project Supabase baru** (atau yang sudah dikosongkan):

1. Jalankan semua migrasi (§2.3). Ini membuat tabel, RLS, grant, dan publication PowerSync.
2. Ubah dump jadi SQL berisi data saja, lalu muat dengan trigger dimatikan (supaya trigger seed user baru tidak membuat kategori dobel):

   ```bash
   pg_restore --data-only --no-owner -f auth.sql auth_users.dump
   pg_restore --data-only --no-owner -f public.sql public.dump
   psql "$SUPABASE_DB_URL" --single-transaction -v ON_ERROR_STOP=1 \
     -c 'SET session_replication_role = replica' -f auth.sql -f public.sql
   ```

3. Ulangi §2.4 (role PowerSync), §7.4 & §8.5 (jadwal cron & secret Vault), lalu arahkan PowerSync & `.env` ke project baru.

Pakai `pg_restore`/`psql` versi 17 (sama dengan versi saat backup, lihat `manifest.txt`).

### 9.6 Ekspor manual

Selain backup otomatis, **Pengaturan → Data, tag & Sampah → Ekspor semua data (JSON)** mengunduh semua tabel dari database lokal perangkat. Ini juga bekerja offline.

---

## 10. Sandi (password manager)

Tidak butuh layanan baru, tetapi **dua langkah deploy wajib** supaya sinkron antar-perangkat jalan:

1. `pnpm db:push`: menerapkan migrasi `20261009000100_sandi.sql` (tabel `pw_keys` dan `pw_items`, RLS, publication).
2. **PowerSync Dashboard → Sync Streams**: tempel ulang isi [`powersync/sync-config.yaml`](../powersync/sync-config.yaml) → **Validate** → **Deploy**. Perubahan file ini **tidak** ikut otomatis; tanpa langkah ini tabel Sandi tidak tersinkron ke perangkat lain.

Lalu buka **Sandi** di aplikasi: wizard 3 langkah meminta master password dan menampilkan kunci pemulihan **sekali**. Simpan kunci itu di tempat terpisah (dicetak atau di pengelola sandi lain). Brankas pertama harus dibuat saat online dan setelah sinkron pertama selesai.

> **Penting:** lupa master password **dan** kunci pemulihan berarti data tidak bisa dipulihkan siapa pun, termasuk Anda dan pemilik Supabase. Backup mingguan (§9) hanya berisi data terenkripsi, jadi tidak membantu bila keduanya hilang.

## 11. Pemutar musik (opsional)

Pemutar musik memakai Worker terpisah, [`seseegy/music-taskify`](https://github.com/seseegy/music-taskify).
Deploy Worker-nya ada di repo itu (`docs/DEPLOY.md`); yang perlu dilakukan **di sini** hanya satu baris:

```bash
# .env.local — dan environment variables Cloudflare Workers (§5)
VITE_MUSIC_API_URL=https://music-taskify.<subdomain>.workers.dev
```

Tanpa garis miring di akhir. Ini **opsional**, seperti `VITE_VAPID_PUBLIC_KEY`: kalau dikosongkan,
aplikasi tetap boot normal dan seluruh pintu masuk musik disembunyikan — tidak ada tombol yang
menggantung dan tidak ada permintaan yang dikirim.

Ini hanya URL, **bukan rahasia.** Autentikasinya memakai JWT sesi Supabase pengguna yang sudah ada,
jadi tidak ada token yang perlu dibundel ke browser. Di sisi Worker, `sub` pengguna harus terdaftar
di `ALLOWED_USER_IDS` — login saja tidak cukup. Rancangan lengkapnya ada di
[`RANCANGAN-MUSIK.md`](RANCANGAN-MUSIK.md).

Dua hal yang perlu diketahui sebelum menyalahkan kode pemutarnya:

- **Audio tidak bisa digeser posisinya.** CDN konverter tidak melayani `Range`, jadi hanya
  putar/jeda/pindah lagu. Bukan fitur yang belum dibuat.
- **Lagu pertama butuh 12–28 detik.** Lagu berikutnya terasa seketika karena disiapkan di latar
  belakang selagi yang sekarang berbunyi.

Dan `media-src` di [`public/_headers`](../public/_headers) sudah mengizinkan host audionya. Kalau
pemutar terasa "jalan tapi bisu", periksa direktif itu lebih dulu — CSP memblokir audio **tanpa**
pesan error yang jelas di UI.

## 12. Konfigurasi berversi (Vault)

Berkas `.env`/JSON berversi di Vault. Isinya dienkripsi dengan kunci brankas **Sandi**, jadi
brankas Sandi harus sudah dibuat (§10). Tidak butuh layanan baru, tetapi **dua langkah deploy
wajib**:

1. `pnpm db:push`: menerapkan migrasi `20261011000100_config_files.sql` (tabel `config_files` dan
   `config_versions`, RLS, publication, hak baca role PowerSync).
2. **PowerSync Dashboard → Sync Streams**: tempel ulang isi
   [`powersync/sync-config.yaml`](../powersync/sync-config.yaml) → **Validate** → **Deploy**.

Bila Validate gagal dengan `permission denied for table config_…`, jalankan blok hak baca di §2.4b.

## 13. Verifikasi dua langkah (MFA)

Login ke Taskify wajib memakai **password + kode 6 digit** dari aplikasi authenticator (TOTP: Google Authenticator, Aegis, 2FAS, 1Password, dll.). Tujuannya: password yang bocor saja tidak cukup untuk membuka jurnal, keuangan, dan brankas.

Penegakannya ada di 4 tempat, karena satu saja bisa dilewati:

| Lapisan        | Tempat                                                 | Yang dicegah                                        |
| -------------- | ------------------------------------------------------ | --------------------------------------------------- |
| Aplikasi       | `src/features/auth/mfa.ts`, `MfaScreen.tsx`            | Membuka database lokal/sync sebelum kode dimasukkan |
| Postgres (RLS) | migrasi `20261017000100_mfa_enforce.sql` (`mfa_aal2`)  | Memanggil Data API langsung dengan password saja    |
| PowerSync      | `powersync/sync-config.yaml` (`auth.parameter('aal')`) | Menarik data lewat sync (PowerSync tidak lewat RLS) |
| Edge Function  | `supabase/functions/_shared/mfa.ts`                    | Mengunduh/mengunggah lampiran dengan password saja  |

### 13.1 Mengaktifkan (instalasi yang sudah berjalan)

Urutan ini aman: sebelum authenticator terdaftar, migrasi & Edge Function tidak mengubah apa pun.

1. **Supabase Dashboard → Authentication → Multi-Factor**: pastikan **App Authenticator (TOTP)** aktif (bawaan aktif dan gratis).
2. Deploy aplikasi versi baru (§5).
3. `pnpm db:push` (migrasi `…_mfa_enforce.sql`).
4. `pnpm fn:deploy`, `pnpm fn:deploy:files`, `pnpm fn:deploy:tempfiles`, dan `pnpm fn:deploy:snippets`.
5. Buka aplikasi → layar **Aktifkan verifikasi dua langkah** → pindai QR → masukkan kode. Setelah ini **semua sesi di perangkat lain otomatis keluar**; login lagi di sana dengan password + kode. Perubahan offline yang belum terunggah di perangkat itu tetap terkirim setelah login ulang dengan akun yang sama.
6. **Pengaturan → Verifikasi dua langkah → Tambah authenticator cadangan** (perangkat lain atau password manager). Sangat disarankan, lihat §13.2.
7. Terakhir, deploy `powersync/sync-config.yaml` ke PowerSync (Dashboard → Sync Streams → tempel → Deploy). Token tanpa kode (aal1) kini mendapat data kosong lewat sync.

> Pemutar musik (Worker `music-taskify`, repo terpisah) juga menerima JWT Supabase. Worker itu belum memeriksa `aal`; tambahkan pemeriksaan yang sama di sana bila ingin konsisten (dampaknya kecil: hanya pencarian lagu).

### 13.2 HP dengan authenticator hilang

Supabase tidak menyediakan kode cadangan untuk TOTP. Pilihan:

- **Authenticator cadangan** (§13.1 langkah 6): di layar kode, pilih authenticator itu.
- **Tanpa cadangan**: sebagai pemilik project, hapus faktor MFA akunmu di **SQL Editor**, lalu login dan daftarkan authenticator baru:

  ```sql
  delete from auth.mfa_factors
   where user_id = (select id from auth.users where email = 'kamu@email.com');
  ```

  Siapa pun yang punya akses ke Dashboard Supabase-mu bisa melakukan ini, jadi lindungi akun Supabase (dan GitHub) itu sendiri dengan MFA.

### 13.3 Catatan

- **Ingat perangkat ini selama 30 hari** (centang di layar kode, bawaan aktif): aplikasi dibuka tanpa kode di perangkat itu selama 30 hari, lalu kode diminta sekali lagi. Tanpa centang, kode diminta setiap aplikasi dibuka. Status & tombol **Lupakan perangkat ini** ada di Pengaturan → Verifikasi dua langkah; Keluar juga melupakannya.
- "Ingat perangkat" **tidak** berlaku untuk login baru dengan password (setelah Keluar, sesi berakhir, atau "Lupa PIN"): server selalu mewajibkan kode di situ. Kalau tidak, password saja kembali cukup di perangkat itu.
- Sesi yang sudah terverifikasi tetap bisa membuka aplikasi **offline**. Konfirmasi ulang perangkat (setelah 30 hari / tanpa centang) bisa dilewati saat offline karena server sudah menerima sesi itu; ini kunci di aplikasi, setara PIN. Login baru tetap butuh internet + kode.
- "Lupa PIN" memeriksa password ke server; sesi baru itu diminta kode authenticator lagi.
- Authenticator terakhir tidak bisa dihapus dari aplikasi (MFA wajib).

## 14. Pengunduh TikTok (opsional)

Bagikan video/foto dari aplikasi TikTok → **Taskify** → tombol **Unduh video / Unduh N foto /
Audio** → file masuk folder Download HP. Servernya Worker terpisah, repo privat
[`seseegy/ttdl-taskify`](https://github.com/seseegy/ttdl-taskify) (deploy & kontrak API di
README-nya). Yang perlu dilakukan **di sini** hanya satu baris:

```bash
# .env.local — dan environment variables Cloudflare Workers (§5)
VITE_TIKTOK_API_URL=https://ttdl-taskify.<subdomain>.workers.dev
```

Tanpa garis miring di akhir. **Opsional**: kosong = kartu TikTok di `/bagikan` dan item palet
"Unduh video TikTok" disembunyikan. Bukan rahasia — Worker hanya melayani origin yang terdaftar
di `ALLOWED_ORIGINS` di `wrangler.jsonc` repo itu, jadi **alamat Taskify (dan
`http://localhost:5173` untuk dev) harus ada di sana**, kalau tidak setiap permintaan ditolak 403.

Pintu masuknya:

- **HP:** di TikTok, Bagikan → Taskify. Halaman `/bagikan` mendeteksi link TikTok dan langsung
  menampilkan pratinjau + tombol unduh. Opsi simpan teks ke Tugas/Jurnal tetap ada di bawahnya.
- **Desktop:** Ctrl/⌘ K → tempel link (item **Unduh dari TikTok** muncul paling atas), atau pilih
  **Unduh video TikTok** lalu tempel di panelnya.

File diunduh lewat `fetch` lalu disimpan sebagai Blob (bukan membuka link Worker), jadi progres
tampil di tombol dan link yang kedaluwarsa (10 menit) diperbarui otomatis. Tidak ada yang disimpan
ke database maupun R2. CSP tidak perlu diubah: `connect-src https:` sudah mencakup Worker, dan
cover ditampilkan sebagai `blob:`.

## 15. Aplikasi Android (TWA)

Taskify bisa dibungkus jadi APK/AAB sebagai **Trusted Web Activity** (TWA): aplikasi Android yang
membuka Taskify di **Chrome** layar penuh, tanpa bilah alamat. Karena mesinnya Chrome sungguhan
(bukan WebView), semua fitur PWA tetap jalan: notifikasi pengingat, Bagikan → Taskify (termasuk dari
TikTok), unduhan, pilih file/kamera, kontrol musik di layar kunci, dan mode offline. Isi aplikasi
tetap web yang sudah di-deploy (§5), jadi update Taskify **tidak** perlu membuat APK baru.

Konfigurasinya `android/twa-manifest.json` (format [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap)).
Proyek Android-nya **tidak** disimpan di git — dibuat ulang dari file itu.

### 15.1 Sekali saja: alat & kunci

```bash
npm i -g @bubblewrap/cli@1.27.0
bubblewrap doctor            # menawarkan mengunduh JDK 17 & Android SDK bila belum ada

cd android
keytool -genkeypair -v -keystore android.keystore -alias android \
  -keyalg RSA -keysize 2048 -validity 10000
```

> **`android/android.keystore` adalah identitas aplikasi.** Hilang = tidak bisa merilis update
> untuk aplikasi yang sudah terpasang / di Play Store. Simpan cadangannya (beserta password-nya) di
> luar repo; file ini sudah di-ignore git.

`packageId` (`com.seseegy.taskify`) juga **permanen** setelah rilis pertama di Play Store — ubah di
`twa-manifest.json` sekarang bila ingin nama lain.

### 15.2 Build

```bash
cd android
bubblewrap update --skipVersionUpgrade   # buat/perbarui proyek Android dari twa-manifest.json
bubblewrap build                          # → app-release-signed.apk & app-release-bundle.aab
```

Untuk rilis berikutnya cukup `bubblewrap update` (menaikkan `appVersionCode`) lalu `bubblewrap build`.

### 15.3 Digital Asset Links (WAJIB)

Chrome hanya menyembunyikan bilah alamat bila domain Taskify mengakui kunci APK-nya, lewat
`/.well-known/assetlinks.json`. `bubblewrap build` **tidak** membuat file itu; buat dari sidik jari
kunci di §15.1:

```bash
cd android
keytool -list -v -keystore android.keystore -alias android | grep SHA256
# keluaran: "SHA256: AB:CD:…" — salin bagian AB:CD:… saja (32 pasang heksadesimal)
bubblewrap fingerprint add <SHA256 di atas> --name=apk \
  --output=../public/.well-known/assetlinks.json
```

Perintah itu juga mencatat sidik jarinya di `twa-manifest.json` (`fingerprints`). Commit keduanya —
bukan rahasia, hanya nama paket + sidik jari publik — lalu deploy Taskify (§5). Cek setelah deploy
(harus JSON, bukan halaman HTML):

```bash
curl https://taskify-webapp.rosdiyttaa.workers.dev/.well-known/assetlinks.json
```

**Rilis lewat Play Store:** Play App Signing menandatangani ulang aplikasi dengan kunci Google. Ambil
sidik jari SHA-256-nya di Play Console → _Test and release → App integrity_, lalu tambahkan juga
(file dibuat ulang berisi kedua sidik jari):

```bash
cd android
bubblewrap fingerprint add <SHA-256 dari Play Console> --name=play \
  --output=../public/.well-known/assetlinks.json
```

### 15.4 Pasang & catatan

- Pasang langsung: `adb install android/app-release-signed.apk` (atau kirim file APK ke HP).
- Kalau Taskify sudah pernah di-_install_ sebagai PWA dari Chrome, hapus dulu ikon PWA-nya supaya
  tidak ada dua "Taskify" di launcher dan di menu Bagikan.
- Android 13+: izin notifikasi diminta saat Pengaturan → Notifikasi diaktifkan, seperti di Chrome.
- Worker TikTok (§14) tidak perlu diubah: origin aplikasi tetap alamat web Taskify.
- `twa-manifest.json` dan `assetlinks.json` ditulis ulang oleh Bubblewrap dengan formatnya sendiri,
  jadi keduanya dikecualikan dari Prettier (`.prettierignore`). Jangan diformat manual.
- Warna divider bilah navigasi sengaja sama dengan warna bilah navigasi, bukan transparan:
  Bubblewrap membuang kanal alfa (`#00000000` menjadi `#000000`, garis hitam).
- Tanpa Chrome di HP, aplikasi jatuh ke Custom Tab browser lain (`fallbackType: customtabs`) —
  notifikasi dan Bagikan → Taskify bisa tidak tersedia di sana.
- `shareTarget` di `twa-manifest.json` sengaja hanya berisi **tipe MIME**. Daftar `accept` di manifest
  web memuat ekstensi (`.zip`, `.md`, …) yang tidak sah sebagai `android:mimeType` — jangan menimpanya
  dengan `bubblewrap merge` tanpa membersihkan ekstensi itu.
- Mengganti domain Taskify = ubah `host`, semua URL di `twa-manifest.json`, lalu build ulang & salin
  `assetlinks.json` ke domain baru.

## 16. Berkas publik (tempfile) & penjaga kunci brankas

Dua migrasi baru: `20261101000100_vault_key_guard.sql` (rotasi kunci Sandi yang atomik) dan
`20261101000200_temp_files.sql` (Berkas publik).

### 16.1 Urutan deploy (penting)

1. **Migrasi**: `pnpm db:push`. Lalu jalankan ulang blok hak baca PowerSync §2.4b (tabel baru
   `temp_files`), kecuali `alter default privileges` di sana sudah pernah dijalankan.
2. **Sync Streams**: deploy ulang `powersync/sync-config.yaml` di PowerSync Dashboard (ada query
   `temp_files` baru). Ini TIDAK otomatis.
3. **Edge Function**: `pnpm fn:deploy:tempfiles`, atau tanpa terminal: GitHub → **Actions** →
   **Deploy Edge Function** → **Run workflow** → `tempfiles` (sekali isi secret GitHub
   `SUPABASE_ACCESS_TOKEN` & `SUPABASE_PROJECT_REF`; lihat `.github/workflows/deploy-functions.yml`).
   Secret R2 & `CRON_SECRET` sama dengan fungsi `files` (§8.4), jadi tidak perlu diatur lagi.
4. **Aplikasi**: deploy Cloudflare (§5), lalu buka aplikasi di setiap perangkat dan terima
   pembaruan. Selama masih ada perangkat dengan versi lama:
   - Ganti master password HANYA dari versi baru. Dari versi lama, server menetralkan permintaannya
     (kunci tidak berubah); perangkat itu kembali ke kunci lama setelah sinkron.
   - Setelah kunci pertama kali diganti dari versi baru (atau versi lama mencoba menggantinya),
     simpanan sandi dari versi lama ditolak server dan dibuang dari antrean (di versi lama tidak ada
     pesan khusus; perbarui aplikasinya). Sandi yang disimpan versi baru tampil "tidak bisa dibuka"
     di versi lama sampai diperbarui.
5. **Jadwal pembersihan**: jalankan `supabase/sql/schedule-tempfile-cleanup.sql` sekali di SQL
   Editor (memakai secret Vault yang sama dengan §7.4).

CORS bucket R2 (§8.2) tidak perlu diubah: unggahan memakai PUT + `content-type` yang sama dengan
lampiran, dan unduhan publik adalah navigasi biasa (bukan fetch), jadi tidak butuh CORS.

### 16.2 Coba

1. Buka **Berkas** (sidebar / Menu di HP), pilih masa berlaku, unggah berkas kecil.
2. Salin tautan, buka di jendela penyamaran (tanpa login): halaman `/unduh/…` menampilkan nama &
   ukuran; **Unduh** mengunduh berkasnya, dan hitungan unduhan bertambah.
3. Matikan tautan publik / buat tautan baru / hapus: tautan lama langsung menampilkan "Berkas tidak
   tersedia".

```sql
-- Pemakaian per akun & yang menunggu dibersihkan
select user_id, count(*), pg_size_pretty(sum(size_bytes)) from temp_files
 where deleted_at is null group by user_id;
select * from temp_files_to_purge(50);
```

> Kuota 1 GB per akun ditegakkan di server (termasuk unggahan yang sedang berjalan). R2 gratis
> sampai 10 GB penyimpanan dan unduhan (egress) gratis.

## 17. Tautan snippet (Vault) — Edge Function `snippets`

Migrasi `20261130000100_snippet_gist.sql` (snippet multi-berkas, visibilitas Privat/Rahasia/Publik,
riwayat revisi) memakai Edge Function **`snippets`** untuk membuat/mencabut tautan, daftar revisi,
memulihkan revisi, dan halaman publik `/snippet/<kunci>` — di webapp maupun APK. Tanpa fungsi ini
semua itu gagal (404) walau snippet tetap tersimpan.

1. **Migrasi**: `pnpm db:push` (lalu blok hak baca PowerSync §2.4b untuk tabel `snippet_files`,
   kecuali `alter default privileges` sudah pernah dijalankan).
2. **Sync Streams**: deploy ulang `powersync/sync-config.yaml` (query `snippet_files`).
3. **Edge Function**: `pnpm fn:deploy:snippets`, atau GitHub → **Actions** → **Deploy Edge
   Function** → `snippets` (opsi `semua` juga menyertakannya). Tidak butuh secret tambahan; fungsi
   memeriksa JWT aal2 sendiri, jadi Verify JWT harus mati (`--no-verify-jwt`, sama dengan
   `supabase/config.toml`).

## 18. Kebiasaan (tabel `habits` & `habit_days`)

Pelacak kebiasaan ada di APK; webapp baru menyinkronkan dan mengekspornya.

1. **Migrasi** `20261222000100_habits.sql` & `20261222000200_habit_schedule.sql`: `pnpm db:push`. Hak baca PowerSync ikut diberikan.
2. **Sync Streams**: deploy ulang `powersync/sync-config.yaml` di PowerSync Dashboard. Ini TIDAK
   otomatis, dan harus dilakukan **sebelum** fitur dipakai: tanpa query `habits` & `habit_days`,
   kebiasaan yang baru dibuat menghilang dari HP setelah terunggah (datanya tetap ada di server dan
   muncul lagi setelah langkah ini).

## 19. Agen AI (MCP) — Edge Function `mcp` & `agents`

Rancangan, izin, dan alasan keamanannya: [mcptaskify.md](mcptaskify.md).

1. **Migrasi** `20261223000100_agent_access.sql` `20261223000200_agent_vault_files.sql`, dan
   `20261223000300_agent_undo_order.sql` (`pnpm db:push`). Hanya menambah; webapp dan APK lama tidak
   terpengaruh. Pembersihan harian dijadwalkan sendiri bila `pg_cron` aktif.
2. **Edge Function**: `pnpm fn:deploy:agents`. Memakai `SUPABASE_DB_URL` bawaan
   dan secret `R2_*` yang sama dengan §8. Bila alamat webapp bukan `tasklfy.my.id`, isi secret `APP_ORIGIN`.
3. **Webapp**: bila databasemu bukan di Seoul, ganti `DATABASE_REGION` di `src/features/agents/agents-api.ts`.
   Wilayah yang salah membuat setiap perintah agen jauh lebih lambat.
4. Buat token di **Pengaturan → Agen AI**, lalu ikuti petunjuk di layarnya.

**Mematikan semua akses agen seketika:** isi secret `MCP_ENABLED=false`. Untuk mencabut semua token:
`update public.agent_tokens set revoked_at = now() where revoked_at is null;`

**Tabel baru** di skema `public` wajib punya policy `agent_select`, `agent_insert`, `agent_update`, dan
`agent_delete` seperti di migrasi itu; tes menolak tabel yang terlewat.

## Troubleshooting

| Gejala                                         | Penyebab & solusi                                                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layar "Konfigurasi belum lengkap"              | `.env.local` belum diisi / server dev belum di-restart                                                                                                                                         |
| Pintu masuk musik tidak ada di palette         | `VITE_MUSIC_API_URL` kosong (§11), atau server dev belum di-restart                                                                                                                            |
| Aplikasi Android menampilkan bilah alamat      | `/.well-known/assetlinks.json` belum ter-deploy atau sidik jarinya tidak cocok dengan kunci APK / Play App Signing (§15.3)                                                                     |
| TikTok: "menolak alamat aplikasi ini"          | Origin Taskify belum ada di `ALLOWED_ORIGINS` Worker ttdl-taskify (§14), lalu `pnpm deploy` di repo itu                                                                                        |
| Kartu TikTok tidak muncul di `/bagikan`        | `VITE_TIKTOK_API_URL` kosong (§14), atau teks yang dibagikan tidak berisi link video/foto TikTok                                                                                               |
| Musik "jalan tapi bisu"                        | `media-src` di `public/_headers` — periksa Console untuk pesan _"Refused to load media"_                                                                                                       |
| Sandi tidak muncul di perangkat lain           | `sync-config.yaml` belum di-deploy ulang di PowerSync Dashboard (§10), atau migrasi `…_sandi.sql` belum diterapkan                                                                             |
| Konfigurasi tidak muncul di perangkat lain     | `sync-config.yaml` belum di-deploy ulang (§12), atau migrasi `…_config_files.sql` belum diterapkan                                                                                             |
| Status macet di _Menyinkron…_                  | Sync Streams belum di-deploy, atau publication `powersync` tidak ada (cek migrasi 3)                                                                                                           |
| Error `PSYNC_S2101` di console                 | Client Auth PowerSync belum dicentang _Use Supabase Auth_                                                                                                                                      |
| Error `PSYNC_S2105` (aud)                      | Tambahkan audience `authenticated` di Client Auth                                                                                                                                              |
| Upload gagal `42501 permission denied`         | Migrasi 2 (grant) belum dijalankan                                                                                                                                                             |
| Pengaturan menampilkan "Ditolak server"        | Perubahan melanggar constraint; data tersimpan di tabel lokal `upload_errors`                                                                                                                  |
| Login "Tidak bisa terhubung"                   | Login pertama butuh internet; setelah itu aplikasi jalan offline                                                                                                                               |
| Notifikasi "Belum tersedia"                    | Sedang di `pnpm dev`; service worker hanya aktif di build/deploy                                                                                                                               |
| Notifikasi uji "Edge Function gagal"           | Fungsi belum di-deploy, atau Verify JWT masih menyala                                                                                                                                          |
| Upload gagal "periksa koneksi atau CORS"       | CORS bucket R2 belum diatur / domain belum masuk `AllowedOrigins` (§8.2)                                                                                                                       |
| "Edge Function gagal" saat upload              | Fungsi `files` belum di-deploy, Verify JWT masih menyala, atau secret R2 salah                                                                                                                 |
| Uji berhasil tapi pengingat tidak datang       | Cron belum dijadwalkan (7.4), atau `CRON_SECRET` di Vault berbeda dengan secret fungsi                                                                                                         |
| Backup gagal "Network is unreachable"          | `SUPABASE_DB_URL` memakai koneksi Direct (IPv6); ganti ke Session pooler (§9.2)                                                                                                                |
| Backup gagal "server version mismatch"         | Versi Postgres Supabase lebih baru dari 17; naikkan image `postgres:` di `backup.yml`                                                                                                          |
| "Bagikan" tidak menampilkan Taskify            | Share Target hanya untuk PWA yang ter-install via Chrome Android (§6)                                                                                                                          |
| "MFA TOTP dimatikan di server"                 | Aktifkan App Authenticator di Dashboard → Authentication → Multi-Factor (§13.1)                                                                                                                |
| Data kosong di perangkat lama setelah §13      | Aplikasi versi lama (sesi tanpa kode) + sync-config baru; muat ulang/perbarui aplikasi lalu login dengan kode                                                                                  |
| Upload/lampiran "Verifikasi dua langkah…"      | Sesi belum aal2 — keluar lalu masuk lagi dengan kode authenticator                                                                                                                             |
| Berkas: "Edge Function gagal" / 404            | Fungsi `tempfiles` belum di-deploy (§16.1) atau Verify JWT masih menyala                                                                                                                       |
| Berkas tidak muncul di daftar / perangkat lain | `sync-config.yaml` belum di-deploy ulang (§16.1), atau hak baca PowerSync untuk `temp_files` belum diberikan (§2.4b)                                                                           |
| Ganti master password "ditolak server"         | Lihat pesannya: kunci sudah diganti di perangkat lain (23V01) atau sinkron belum lengkap / data baru saja diubah di perangkat lain (23V02). Tidak ada yang berubah; tunggu sinkron lalu ulangi |
| Banner "perubahan brankas … ditolak"           | Perangkat ini menyimpan sandi dengan kunci lama (offline saat master password diganti). Data server utuh; ulangi perubahannya                                                                  |

## Perawatan rutin

- **Supabase free tier di-pause setelah 7 hari tanpa aktivitas.** Workflow keep-alive (§9) mencegahnya. Cek tab Actions sesekali; workflow yang gagal mengirim email.
- **Uji restore** sesekali (mis. tiap 3 bulan) ke project percobaan. Backup yang belum pernah di-restore belum terbukti.
- Menambah tabel tersinkron: buat migrasi baru (tabel + RLS + `alter publication powersync add table`), tambahkan query di `sync-config.yaml`, tambahkan tabel Drizzle di `src/db/schema.ts`.
