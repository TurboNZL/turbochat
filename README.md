# turbochat

A small self-hosted group messenger: Rust server, SQLite with full-text search, installable web client.

## Install the server (Raspberry Pi / Debian)
```bash
curl -fsSL https://raw.githubusercontent.com/TurboNZL/turbochat/main/scripts/install.sh | sudo bash
```
The installer asks where to keep your data (use the external drive) and sets up a systemd service listening on `127.0.0.1:47904`. Port numbers must be unique per machine; change it in `/etc/turbochat/config.toml` or with `TURBOCHAT_PORT`.

## Develop
```bash
cargo test
TURBOCHAT_DATA=/tmp/tc TURBOCHAT_WEB=$PWD/web cargo run -p turbochat-server
```

## License
MIT
