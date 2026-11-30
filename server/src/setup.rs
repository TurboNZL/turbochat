use crate::config::{config_path, random_secret, write_private, Config, DEFAULT_PORT};
use std::io::{BufRead, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

fn ask(prompt: &str, default: &str) -> String {
    print!("{prompt} [{default}]: ");
    std::io::stdout().flush().ok();
    // read from the terminal even when the script was piped from curl
    let mut line = String::new();
    match std::fs::File::open("/dev/tty") {
        Ok(f) => { std::io::BufReader::new(f).read_line(&mut line).ok(); }
        Err(_) => { std::io::stdin().read_line(&mut line).ok(); }
    }
    let t = line.trim();
    if t.is_empty() { default.into() } else { t.into() }
}

fn dev(p: &Path) -> Option<u64> {
    let mut probe = p.to_path_buf();
    while !probe.exists() { if !probe.pop() { return None; } }
    std::fs::metadata(probe).ok().map(|m| m.dev())
}

/// Interactive configuration: where the data lives, and how the server is reached.
/// `lan_only` (the `--lan` flag) skips the Cloudflare questions.
pub fn run(lan_only: bool) -> Result<(), String> {
    println!("turbochat setup\n");
    println!("All data (database, media, logs, backups) is kept in ONE folder.");
    println!("Pick a folder on your external drive, not the SD card.\n");
    let mut data: PathBuf = ask("Data folder", "/mnt/data/turbochat").into();
    if !data.is_absolute() { return Err("the data folder must be a full path".into()); }
    if dev(&data) == dev(Path::new("/")) {
        println!("\nWARNING: that folder is on the same disk as the operating system (the SD card on a Pi).");
        if !ask("Use it anyway? (y/N)", "N").to_lowercase().starts_with('y') {
            data = ask("Data folder", "/mnt/data/turbochat").into();
        }
    }
    let port: u16 = ask("Port", &DEFAULT_PORT.to_string()).parse().map_err(|_| "port must be a number")?;
    std::fs::create_dir_all(&data).map_err(|e| format!("cannot create {}: {e}", data.display()))?;

    let path = config_path();
    let existing = std::fs::read_to_string(&path).ok().and_then(|s| toml::from_str::<Config>(&s).ok());
    let mut cfg = Config { data_dir: data.clone(), port, host: "127.0.0.1".into(), web_dir: None, proxy_secret: None };

    println!("\nHow will people reach this server?");
    println!("  cloudflare  through a Cloudflare Tunnel and a Pages site (reachable from anywhere)");
    println!("  lan         only on your home network (no Cloudflare, no account needed)");
    let mode = if lan_only { "lan".to_string() } else { ask("Mode (cloudflare/lan)", "lan") };
    let dir = path.parent().unwrap_or(Path::new("/etc/turbochat")).to_path_buf();
    std::fs::create_dir_all(&dir).ok();
    let tunnel_file = dir.join("tunnel-token");

    if mode.to_lowercase().starts_with('c') {
        println!("\nCloudflare steps (dashboard > Zero Trust > Networks > Tunnels):");
        println!("  1. Create a tunnel, copy its token.");
        println!("  2. Add a public hostname for it (for example origin.example.org) with service http://localhost:{port}");
        let token = ask("Paste the tunnel token (blank to skip and add it later)", "");
        let origin = ask("Public hostname of the tunnel", "origin.example.org");
        if !token.is_empty() {
            write_private(&tunnel_file, &token, 0o600).map_err(|e| format!("cannot save token: {e}"))?;
        }
        let secret = match existing.and_then(|c| c.proxy_secret) {
            Some(s) => s,
            None => random_secret().map_err(|e| format!("no randomness: {e}"))?,
        };
        cfg.proxy_secret = Some(secret.clone());
        println!("\nIn Cloudflare Pages (your project > Settings > Variables and Secrets) set:");
        println!("  ORIGIN_URL     = https://{origin}");
        println!("  ORIGIN_SECRET  = {secret}   (add it as a Secret)");
        println!("The Pages project root is the `web` folder of this repository; it already contains the /api proxy function.");
        println!("The server answers 404 to anything without that secret, so the tunnel hostname is useless on its own.");
    } else {
        cfg.host = "0.0.0.0".into();
        let _ = std::fs::remove_file(&tunnel_file);
        println!("\nLAN mode: serving the client and API on 0.0.0.0:{port}. Do not forward this port from your router.");
    }

    cfg.save(&path).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    println!("\nSaved {}.\nData folder: {}\nPort: {port}", path.display(), data.display());
    Ok(())
}
