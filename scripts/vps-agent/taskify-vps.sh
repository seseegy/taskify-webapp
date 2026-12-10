#!/usr/bin/env bash
# =============================================================================
# taskify-vps — agent metrik untuk Taskify
# =============================================================================
# Mengirim SATU sampel metrik ke Edge Function `vps-ingest`, lalu keluar.
# Dijalankan timer systemd tiap `interval` detik. Tidak ada daemon, tidak ada
# port yang dibuka, tidak butuh root: semua angka dibaca dari /proc dan df.
#
# Konfigurasi (environment, biasanya /etc/taskify-vps.env):
#   TASKIFY_INGEST_URL          https://<proyek>.supabase.co/functions/v1/vps-ingest
#   TASKIFY_INGEST_TOKEN        token 32 byte base64url dari aplikasi
#   TASKIFY_VPS_STATE           direktori state (default /var/lib/taskify-vps)
#   TASKIFY_VPS_SAMPLE_SECONDS  jendela pengukuran saat pertama kali (default 2)
#
# Pemakaian:
#   taskify-vps --print   cetak JSON saja, tanpa mengirim (untuk memeriksa)
# =============================================================================
set -euo pipefail

STATE_DIR="${TASKIFY_VPS_STATE:-/var/lib/taskify-vps}"
ENDPOINT="${TASKIFY_INGEST_URL:-}"
TOKEN="${TASKIFY_INGEST_TOKEN:-}"
WINDOW="${TASKIFY_VPS_SAMPLE_SECONDS:-2}"
PRINT_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --print) PRINT_ONLY=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "argumen tidak dikenal: $arg" >&2; exit 2 ;;
  esac
done

# --- pembacaan /proc ---------------------------------------------------------
# total = user..steal (guest TIDAK dijumlahkan: ia sudah termasuk di `user`),
# idle  = idle + iowait. Persentase dihitung dari selisih dua pembacaan, bukan
# dari angka kumulatif — /proc/stat menghitung sejak boot.
cpu_counters() {
  awk '/^cpu /{ t = 0; for (i = 2; i <= 9; i++) t += $i; print t, $5 + $6; exit }' /proc/stat
}

# lo dilewati: lalu lintas loopback bukan lalu lintas VPS.
net_counters() {
  awk -F'[: ]+' 'NR > 2 && $2 != "lo" { rx += $3; tx += $11 } END { print rx + 0, tx + 0 }' /proc/net/dev
}

mem_pair() {
  # "\n" wajib: `read` gagal di EOF tanpa baris baru, dan `set -e` akan
  # menghentikan script hanya karena /proc/meminfo tidak diakhiri newline.
  awk '/^MemTotal:/{ t = $2 } /^MemAvailable:/{ a = $2 } END { printf "%d %d\n", t * 1024, (t - a) * 1024 }' /proc/meminfo
}

# Mount yang dilaporkan: filesystem nyata saja, dan "/" selalu ikut (di
# container rootfs-nya `overlay`, bukan /dev/*). Maksimal 8 entri: rincian
# selebihnya tidak menambah informasi di layar.
disk_json() {
  df -B1 -P 2>/dev/null | awk 'NR > 1 {
    mount = $6
    if (mount ~ /^\/(proc|sys|dev|run)(\/|$)/) next
    if ($1 !~ /^\/dev\// && mount != "/") next
    if ($2 + 0 <= 0) next
    gsub(/%/, "", $5)
    gsub(/\\/, "\\\\", mount)
    gsub(/"/, "\\\"", mount)
    if (n++) printf ","
    printf "{\"mount\":\"%s\",\"total\":%.0f,\"used\":%.0f}", mount, $2, $3
    if (n >= 8) exit
  }'
}

prev_ts='' prev_total='' prev_idle='' prev_rx='' prev_tx=''
if [ -r "$STATE_DIR/state" ]; then
  read -r prev_ts prev_total prev_idle prev_rx prev_tx < "$STATE_DIR/state" || true
else
  # Kunjungan pertama (atau state hilang): ukur dua kali, jendela pendek.
  prev_ts=$(date +%s)
  read -r prev_total prev_idle < <(cpu_counters)
  read -r prev_rx prev_tx < <(net_counters)
  sleep "$WINDOW"
fi

now=$(date +%s)
read -r total idle < <(cpu_counters)
read -r rx tx < <(net_counters)

elapsed=$(( now - ${prev_ts:-$now} ))
[ "$elapsed" -ge 1 ] || elapsed=1

cpu_pct=$(awk -v t="$total" -v i="$idle" -v pt="${prev_total:-0}" -v pi="${prev_idle:-0}" 'BEGIN {
  d = t - pt; di = i - pi
  if (d <= 0) { print "null" } else { printf "%.1f", 100 * (1 - di / d) }
}')
load1=$(awk '{ printf "%.2f", $1 }' /proc/loadavg)
uptime_s=$(awk '{ printf "%d", $1 }' /proc/uptime)
read -r mem_total mem_used < <(mem_pair)
rx_bps=$(( (rx - ${prev_rx:-0}) / elapsed ))
tx_bps=$(( (tx - ${prev_tx:-0}) / elapsed ))
[ "$rx_bps" -ge 0 ] || rx_bps=0
[ "$tx_bps" -ge 0 ] || tx_bps=0

json=$(printf '{"ts":%s,"cpu_pct":%s,"load1":%s,"uptime_s":%s,"mem_total":%s,"mem_used":%s,"disk":[%s],"net_rx_bps":%s,"net_tx_bps":%s}' \
  "$now" "$cpu_pct" "$load1" "$uptime_s" "$mem_total" "$mem_used" "$(disk_json)" "$rx_bps" "$tx_bps")

# State ditulis setelah pengukuran, sebelum kirim: kalau curl gagal, jendela
# berikutnya tetap relatif terhadap pembacaan ini (bukan selisih dua jam).
mkdir -p "$STATE_DIR" 2>/dev/null || { STATE_DIR="${TMPDIR:-/tmp}/taskify-vps"; mkdir -p "$STATE_DIR"; }
printf '%s %s %s %s %s\n' "$now" "$total" "$idle" "$rx" "$tx" > "$STATE_DIR/state.tmp"
mv "$STATE_DIR/state.tmp" "$STATE_DIR/state"

if [ "$PRINT_ONLY" = 1 ]; then
  printf '%s\n' "$json"
  exit 0
fi

if [ -z "$ENDPOINT" ] || [ -z "$TOKEN" ]; then
  echo "TASKIFY_INGEST_URL dan TASKIFY_INGEST_TOKEN wajib diisi" >&2
  exit 1
fi

# --fail-with-body: 4xx/5xx harus terlihat di log, bukan jadi "sukses" kosong.
curl --silent --show-error --fail-with-body --max-time 15 \
  --retry 2 --retry-delay 5 --retry-connrefused \
  -X POST "$ENDPOINT" \
  -H 'content-type: application/json' \
  -H "x-ingest-token: $TOKEN" \
  --data-binary "$json" >/dev/null
