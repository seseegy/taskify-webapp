#!/usr/bin/env bash
# =============================================================================
# install.sh — pasang agent metrik + daftarkan kunci SSH Taskify di VPS ini
# =============================================================================
# Dijalankan sekali, sebagai root:
#
#   sudo ./install.sh --url <ingest-url> [--token <token>] [--pubkey <ssh-ed25519 …>]
#
# Tanpa --token, token ditanyakan lewat prompt tersembunyi supaya tidak tertinggal
# di ~/.bash_history.
#
# Yang dilakukan:
#   1. menaruh taskify-vps di /usr/local/bin
#   2. menulis /etc/taskify-vps.env (0600) — token hanya di sini
#   3. memasang timer systemd (fallback: mencetak baris cron)
#   4. menambahkan kunci publik Taskify ke authorized_keys pengguna target
#
# Aman dijalankan ulang: semua langkah idempoten.
# =============================================================================
set -euo pipefail

URL='' TOKEN='' PUBKEY='' TARGET_USER='' INTERVAL=60

usage() { sed -n '2,18p' "$0"; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --url) URL="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --pubkey) PUBKEY="${2:-}"; shift 2 ;;
    --user) TARGET_USER="${2:-}"; shift 2 ;;
    --interval) INTERVAL="${2:-}"; shift 2 ;;
    -h|--help) usage 0 ;;
    *) echo "argumen tidak dikenal: $1" >&2; usage 2 ;;
  esac
done

[ "$(id -u)" = 0 ] || { echo "jalankan sebagai root (sudo)" >&2; exit 1; }
[ -n "$URL" ] || { echo "--url wajib" >&2; exit 2; }
if [ -z "$TOKEN" ]; then
  # Baca dari terminal, bukan stdin: installer bisa dijalankan lewat pipe.
  [ -r /dev/tty ] || { echo "tidak ada terminal; berikan --token" >&2; exit 2; }
  printf 'Tempel token dari aplikasi Taskify: ' >/dev/tty
  IFS= read -rs TOKEN </dev/tty
  printf '\n' >/dev/tty
  TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]')
fi
[ -n "$TOKEN" ] || { echo "token kosong" >&2; exit 2; }
# Pengguna yang kuncinya didaftarkan: default pemilik sudo, bukan root.
TARGET_USER="${TARGET_USER:-${SUDO_USER:-root}}"
id "$TARGET_USER" >/dev/null 2>&1 || { echo "pengguna $TARGET_USER tidak ada" >&2; exit 1; }

here=$(cd -- "$(dirname -- "$0")" && pwd)

install -m 0755 "$here/taskify-vps.sh" /usr/local/bin/taskify-vps
install -d -m 0700 /var/lib/taskify-vps

umask 077
cat > /etc/taskify-vps.env <<EOF
TASKIFY_INGEST_URL=$URL
TASKIFY_INGEST_TOKEN=$TOKEN
EOF
chmod 600 /etc/taskify-vps.env

if [ -n "$PUBKEY" ]; then
  home=$(getent passwd "$TARGET_USER" | cut -d: -f6)
  install -d -m 0700 -o "$TARGET_USER" -g "$TARGET_USER" "$home/.ssh"
  touch "$home/.ssh/authorized_keys"
  if grep -qF "$PUBKEY" "$home/.ssh/authorized_keys"; then
    echo "kunci SSH sudah terdaftar untuk $TARGET_USER"
  else
    printf '%s taskify\n' "$PUBKEY" >> "$home/.ssh/authorized_keys"
    echo "kunci SSH didaftarkan untuk $TARGET_USER"
  fi
  chown "$TARGET_USER:$TARGET_USER" "$home/.ssh/authorized_keys"
  chmod 600 "$home/.ssh/authorized_keys"
fi

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  cat > /etc/systemd/system/taskify-vps.service <<'EOF'
[Unit]
Description=Taskify VPS metrics sample
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/taskify-vps.env
ExecStart=/usr/local/bin/taskify-vps
EOF
  cat > /etc/systemd/system/taskify-vps.timer <<EOF
[Unit]
Description=Send a Taskify VPS metrics sample every ${INTERVAL}s

[Timer]
OnBootSec=30s
OnUnitActiveSec=${INTERVAL}s
AccuracySec=5s
Unit=taskify-vps.service

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now taskify-vps.timer >/dev/null
  echo "timer systemd aktif (${INTERVAL}s)"
else
  echo "systemd tidak tersedia. Tambahkan baris cron ini:"
  echo "  * * * * * set -a; . /etc/taskify-vps.env; set +a; /usr/local/bin/taskify-vps"
fi

echo
echo "Uji sekali sekarang:"
echo "  set -a; . /etc/taskify-vps.env; set +a; /usr/local/bin/taskify-vps --print"
