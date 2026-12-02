#!/usr/bin/env bash
# Install the turbochat server on a Raspberry Pi / Debian machine.
#
#   curl -fsSL https://raw.githubusercontent.com/TurboNZL/turbochat/main/scripts/install.sh | sudo bash
#
# Later, to update to the newest release without any questions:  sudo turbochat-update
#
# It asks where to keep the data (put it on the external drive), then installs a systemd service.
# Safe to run again: it updates the program and keeps your data and settings.
set -euo pipefail

LAN=0; UPDATE=0; for a in "$@"; do [ "$a" = "--lan" ] && LAN=1; [ "$a" = "--update" ] && UPDATE=1; done   # sudo bash -s -- --lan  skips Cloudflare
REPO="TurboNZL/turbochat"; USER_NAME="turbochat"; APP_DIR="/opt/turbochat"; BIN="/usr/local/bin/turbochat-server"
say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die()  { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root: put sudo before bash in the command"
[ "$(uname -s)" = Linux ] || die "Linux only"
command -v apt-get >/dev/null || die "needs apt (Debian, Raspberry Pi OS, Ubuntu)"
case "$(uname -m)" in aarch64|arm64) ASSET="turbochat-server-aarch64" ;; x86_64) ASSET="turbochat-server-x86_64" ;; *) ASSET="" ;; esac

say "1/4 Packages"
DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null
DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates git openssl >/dev/null

say "2/4 Downloading the program"
mkdir -p "$APP_DIR"
if [ -d "$APP_DIR/src/.git" ]; then git -C "$APP_DIR/src" fetch -q --depth 1 origin main && git -C "$APP_DIR/src" reset -q --hard FETCH_HEAD
else git clone -q --depth 1 "https://github.com/$REPO.git" "$APP_DIR/src"; fi
rm -rf "$APP_DIR/web"; cp -r "$APP_DIR/src/web" "$APP_DIR/web"
if [ -n "$ASSET" ] && curl -fsSL "https://github.com/$REPO/releases/latest/download/$ASSET" -o "$BIN.new"; then
  chmod 755 "$BIN.new"; mv "$BIN.new" "$BIN"; echo "    downloaded a release build"
else
  rm -f "$BIN.new"; echo "    no release build available, building from source (a few minutes)"
  DEBIAN_FRONTEND=noninteractive apt-get install -y build-essential pkg-config libssl-dev >/dev/null
  command -v cargo >/dev/null || { curl -fsSL https://sh.rustup.rs | RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo sh -s -- -y --profile minimal >/dev/null; }
  export PATH="/opt/cargo/bin:$PATH" RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
  (cd "$APP_DIR/src" && cargo build --release -p turbochat-server)
  install -m 755 "$APP_DIR/src/target/release/turbochat-server" "$BIN"
fi

say "3/4 Choose where the data lives"
id "$USER_NAME" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$USER_NAME"
if [ -f /etc/turbochat/config.toml ] && { [ "$UPDATE" = 1 ] || ! { : </dev/tty; } 2>/dev/null; }; then echo "    keeping existing settings"
else
  if [ "$LAN" = 1 ]; then "$BIN" setup --lan; else "$BIN" setup; fi   # asks on the terminal even though this script came through a pipe
fi
DATA_DIR="$(sed -n 's/^data_dir *= *"\(.*\)"/\1/p' /etc/turbochat/config.toml)"
[ -n "$DATA_DIR" ] || die "setup did not save a data folder"
mkdir -p "$DATA_DIR"; chown -R "$USER_NAME:$USER_NAME" "$DATA_DIR"
sed -i '/^web_dir/d' /etc/turbochat/config.toml
# the Pi serves the client itself only on the LAN; in Cloudflare mode Pages serves it
grep -q '^proxy_secret' /etc/turbochat/config.toml || echo "web_dir = \"$APP_DIR/web/public\"" >> /etc/turbochat/config.toml
chown root:"$USER_NAME" /etc/turbochat/config.toml; chmod 640 /etc/turbochat/config.toml
SECRET="$(sed -n 's/^proxy_secret *= *"\(.*\)"/\1/p' /etc/turbochat/config.toml)"

if [ -n "$SECRET" ] && [ -s /etc/turbochat/tunnel-token ]; then
  say "Cloudflare Tunnel"
  # The program is installed if missing, but any tunnel service this machine already runs (the standard `cloudflared` service, other
  # apps' tunnels) is never stopped, replaced or edited. This app's tunnel gets its own service, `turbochat-tunnel`.
  if ! command -v cloudflared >/dev/null; then
    case "$(uname -m)" in aarch64|arm64) CF=arm64 ;; *) CF=amd64 ;; esac
    curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CF.deb" -o /tmp/cloudflared.deb
    dpkg -i /tmp/cloudflared.deb >/dev/null; rm -f /tmp/cloudflared.deb
  fi
  if systemctl list-unit-files cloudflared.service 2>/dev/null | grep -q cloudflared; then echo "    found an existing cloudflared service: leaving it exactly as it is"; fi
  ( umask 077; printf 'TUNNEL_TOKEN=%s\n' "$(cat /etc/turbochat/tunnel-token)" > /etc/turbochat/tunnel.env )
  chmod 600 /etc/turbochat/tunnel.env
  cat > /etc/systemd/system/turbochat-tunnel.service <<UNIT
[Unit]
Description=turbochat Cloudflare tunnel
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/turbochat/tunnel.env
ExecStart=$(command -v cloudflared) --no-autoupdate tunnel run
Restart=always
RestartSec=5
DynamicUser=yes

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload; systemctl enable turbochat-tunnel >/dev/null; systemctl restart turbochat-tunnel
  echo "    tunnel service installed as turbochat-tunnel"
elif [ -n "$SECRET" ]; then echo "    Cloudflare mode without a tunnel token: install the tunnel later with: a service of its own that runs: cloudflared tunnel run --token <token>"; fi

say "4/4 Service"
printf '#!/bin/sh\nexec sh -c '"'"'curl -fsSL https://raw.githubusercontent.com/%s/main/scripts/install.sh | bash -s -- --update'"'"'\n' "$REPO" > /usr/local/bin/turbochat-update; chmod 755 /usr/local/bin/turbochat-update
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
for _ in $(seq 1 30); do curl -fsS ${SECRET:+-H "x-turbochat-origin: $SECRET"} "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && ok=1 && break; sleep 1; done
[ "${ok:-0}" = 1 ] || die "did not start: journalctl -u turbochat -n 50"
printf '\n\033[1m\033[32mDone.\033[0m Data in %s, port %s\n    Logs: journalctl -u turbochat -f\n' "$DATA_DIR" "$PORT"
[ -s "$DATA_DIR/setup-code" ] && printf '\n    First account: open the address and use the setup code  \033[1m%s\033[0m\n' "$(cat "$DATA_DIR/setup-code")"
if [ -n "$SECRET" ]; then echo "    Cloudflare mode: finish by deploying the web folder to Pages with the ORIGIN_URL and ORIGIN_SECRET shown above"
else for ip in $(hostname -I); do case "$ip" in *:*) ;; *) echo "    Open http://$ip:$PORT on your network" ;; esac; done; fi
