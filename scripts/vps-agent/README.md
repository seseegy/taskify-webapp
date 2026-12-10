# taskify-vps — agent metrik VPS

Satu script bash, dijalankan timer. Mengirim satu sampel metrik ke Taskify lewat
Edge Function `vps-ingest`. Tidak ada daemon, tidak membuka port, tidak butuh
root (kecuali untuk memasang timer).

## Yang dikirim

| Field                      | Sumber          | Catatan                                             |
| -------------------------- | --------------- | --------------------------------------------------- |
| `cpu_pct`                  | `/proc/stat`    | selisih dua pembacaan, `guest` tidak dihitung ganda |
| `load1`                    | `/proc/loadavg` |                                                     |
| `uptime_s`                 | `/proc/uptime`  |                                                     |
| `mem_total`, `mem_used`    | `/proc/meminfo` | `MemTotal`, `MemTotal − MemAvailable`               |
| `disk[]`                   | `df -B1 -P`     | filesystem nyata + `/`, maksimal 8 mount            |
| `net_rx_bps`, `net_tx_bps` | `/proc/net/dev` | **byte**/detik, `lo` dilewati                       |

Tidak ada nama proses, isi file, nama pengguna, atau apa pun dari disk yang
dibaca — hanya angka agregat.

## Pasang

Dari layar "Tambah host" di aplikasi, salin perintahnya. Bentuknya:

```bash
sudo ./install.sh \
  --url https://<proyek>.supabase.co/functions/v1/vps-ingest \
  --token <token> \
  --pubkey 'ecdsa-sha2-nistp256 AAAA…'
```

`--pubkey` opsional; kalau diberikan, kunci publik Taskify langsung ditambahkan
ke `~/.ssh/authorized_keys` pengguna pemilik `sudo` (bukan root). Jadi satu
perintah memasang metrik **dan** akses terminal.

Pilihan lain:

```bash
--user <nama>       # pengguna yang kuncinya didaftarkan (default: $SUDO_USER)
--interval <detik>  # default 60
```

## Uji manual

```bash
sudo sh -c 'set -a; . /etc/taskify-vps.env; set +a; /usr/local/bin/taskify-vps --print'
```

`--print` mencetak JSON tanpa mengirim. Kalau angkanya masuk akal, kirim sekali:

```bash
sudo sh -c 'set -a; . /etc/taskify-vps.env; set +a; /usr/local/bin/taskify-vps'
echo $?   # 0 = diterima
```

Log: `journalctl -u taskify-vps -n 20`.

## Kalau bermasalah

- **`curl: (22) 401`** — token salah atau host sudah dihapus di aplikasi. Buat
  token baru di layar host (rotasi), lalu perbarui `/etc/taskify-vps.env`.
- **`curl: (22) 400`** — payload ditolak. Biasanya jam VPS meleset lebih dari
  24 jam; periksa `timedatectl`.
- **Angka CPU selalu 0** — pembacaan pertama setelah boot memang tanpa
  pembanding; jalankan dua kali.
- **`df` memotong nama device panjang** — `df -P` membungkus baris untuk nama
  sangat panjang; mount tersebut akan terlewat, bukan salah angka.

## Cabut

```bash
sudo systemctl disable --now taskify-vps.timer
sudo rm -f /etc/systemd/system/taskify-vps.{service,timer} /etc/taskify-vps.env /usr/local/bin/taskify-vps
sudo rm -rf /var/lib/taskify-vps
```

Lalu hapus baris `taskify` di `~/.ssh/authorized_keys`, dan hapus host di aplikasi.
