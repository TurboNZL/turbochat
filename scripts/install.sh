#!/usr/bin/env bash
# Install the turbochat server on a Raspberry Pi / Debian machine.
#
#   curl -fsSL https://raw.githubusercontent.com/TurboNZL/turbochat/main/scripts/install.sh | sudo bash
#
# It asks where to keep the data (put it on the external drive), then installs a systemd service.
# Safe to run again: it updates the program and keeps your data and settings.
set -euo pipefail

REPO="TurboNZL/turbochat"; USER_NAME="turbochat"; APP_DIR="/opt/turbochat"; BIN="/usr/local/bin/turbochat-server"
say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die()  { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: put sudo before bash in the command"
[ "$(uname -s)" = Linux ] || die "Linux only"
command -v apt-get >/dev/null || die "needs apt (Debian, Raspberry Pi OS, Ubuntu)"
case "$(uname -m)" in aarch64|arm64) ASSET="turbochat-server-aarch64" ;; x86_64) ASSET="turbochat-server-x86_64" ;; *) ASSET="" ;; esac

say "1/4 Packages"
DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null
DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates git >/dev/null

say "2/4 Downloading the program"
mkdir -p "$APP_DIR"
if [ -d "$APP_DIR/src/.git" ]; then git -C "$APP_DIR/src" fetch -q --depth 1 origin main && git -C "$APP_DIR/src" reset -q --hard FETCH_HEAD
else git clone -q --depth 1 "https://github.com/$REPO.git" "$APP_DIR/src"; fi
rm -rf "$APP_DIR/web"; cp -r "$APP_DIR/src/web" "$APP_DIR/web"
if [ -n "$ASSET" ] && curl -fsSL "https://github.com/$REPO/releases/latest/download/$ASSET" -o "$BIN.new"; then
  chmod 755 "$BIN.new"; mv "$BIN.new" "$BIN"; echo "    downloaded a release build"
else
  rm -f "$BIN.new"; echo "    no release build available, building from source (a few minutes)"
  DEBIAN_FRONTEND=noninteractive apt-get install -y build-essential >/dev/null
  command -v cargo >/dev/null || { curl -fsSL https://sh.rustup.rs | RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo sh -s -- -y --profile minimal >/dev/null; }
  export PATH="/opt/cargo/bin:$PATH" RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
  (cd "$APP_DIR/src" && cargo build --release -p turbochat-server)
  install -m 755 "$APP_DIR/src/target/release/turbochat-server" "$BIN"
fi

say "3/4 Choose where the data lives"
id "$USER_NAME" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$USER_NAME"
if [ -f /etc/turbochat/config.toml ] && ! { : </dev/tty; } 2>/dev/null; then echo "    keeping existing settings"
else
  "$BIN" setup   # asks on the terminal even though this script came through a pipe
fi
DATA_DIR="$(sed -n 's/^data_dir *= *"\(.*\)"/\1/p' /etc/turbochat/config.toml)"
[ -n "$DATA_DIR" ] || die "setup did not save a data folder"
mkdir -p "$DATA_DIR"; chown -R "$USER_NAME:$USER_NAME" "$DATA_DIR"
sed -i '/^web_dir/d' /etc/turbochat/config.toml; echo "web_dir = \"$APP_DIR/web\"" >> /etc/turbochat/config.toml

say "4/4 Service"
cat > /etc/systemd/system/turbochat.service <<UNIT
[Unit]
Description=turbochat server
After=network-online.target
Wants=network-online.target
RequiresMountsFor=$DATA_DIR

[Service]
User=$USER_NAME
ExecStart=$BIN run
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable turbochat >/dev/null; systemctl restart turbochat
PORT="$(sed -n 's/^port *= *\([0-9]*\)/\1/p' /etc/turbochat/config.toml)"
for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && ok=1 && break; sleep 1; done
[ "${ok:-0}" = 1 ] || die "did not start: journalctl -u turbochat -n 50"
printf '\n\033[1m\033[32mDone.\033[0m Running on 127.0.0.1:%s, data in %s\n    Point your Cloudflare tunnel at http://localhost:%s\n    Logs: journalctl -u turbochat -f\n' "$PORT" "$DATA_DIR" "$PORT"
