use crate::cloudflare;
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
    let existing = std::fs::read_to_string(config_path()).ok().and_then(|s| toml::from_str::<Config>(&s).ok());
    println!("All data (database, media, logs, backups) is kept in ONE folder.");
    println!("Pick a folder on your external drive, not the SD card.\n");
    let default_data = existing.as_ref().map(|c| c.data_dir.display().to_string()).unwrap_or_else(|| "/mnt/data/turbochat".into());
    let mut data: PathBuf = ask("Data folder", &default_data).into();
    if !data.is_absolute() { return Err("the data folder must be a full path".into()); }
    if dev(&data) == dev(Path::new("/")) {
        println!("\nWARNING: that folder is on the same disk as the operating system (the SD card on a Pi).");
        if !ask("Use it anyway? (y/N)", "N").to_lowercase().starts_with('y') {
            data = ask("Data folder", &default_data).into();
        }
    }
    let port: u16 = ask("Port", &existing.as_ref().map(|c| c.port).unwrap_or(DEFAULT_PORT).to_string()).parse().map_err(|_| "port must be a number")?;
    std::fs::create_dir_all(&data).map_err(|e| format!("cannot create {}: {e}", data.display()))?;

    let path = config_path();
    let mut cfg = Config { data_dir: data.clone(), port, host: "127.0.0.1".into(), web_dir: None, proxy_secret: None, public_url: None };

    println!("\nHow will people reach this server?");
    println!("  cloudflare  through a Cloudflare Tunnel and a Pages site (reachable from anywhere)");
    println!("  lan         only on your home network (no Cloudflare, no account needed)");
    // running setup again keeps the current mode unless you change it
    let current = if existing.as_ref().and_then(|c| c.proxy_secret.as_ref()).is_some() { "cloudflare" } else { "lan" };
    let mode = if lan_only { "lan".to_string() } else { ask("Mode (cloudflare/lan)", current) };
    let dir = path.parent().unwrap_or(Path::new("/etc/turbochat")).to_path_buf();
    std::fs::create_dir_all(&dir).ok();
    let tunnel_file = dir.join("tunnel-token");

    if mode.to_lowercase().starts_with('c') {
        let secret = match existing.as_ref().and_then(|c| c.proxy_secret.clone()) {
            Some(s) => s,
            None => random_secret().map_err(|e| format!("no randomness: {e}"))?,
        };
        cfg.proxy_secret = Some(secret.clone());
        println!("\nThe setup can do the Cloudflare side for you with an API token. It is used for this run only and never saved.");
        println!("Cloudflare's guide to making one: https://developers.cloudflare.com/fundamentals/api/get-started/create-token/");
        println!("In short: dashboard > Manage Account > API Tokens (or My Profile > API Tokens) > Create Token > Create Custom Token.");
        println!("Menu names change from time to time; look for the words, not the position. Give it these permissions, all at Edit level:");
        println!("    Account | Cloudflare Tunnel | Edit");
        println!("    Account | Access: Apps and Policies | Edit");
        println!("    Account | Access: Service Tokens | Edit");
        println!("    Account | Cloudflare Pages | Edit");
        println!("    Zone    | DNS | Edit");
        println!("    Zone    | Zone | Read");
        println!("Resources: your account, and your domain's zone. Setup checks the token before it changes anything and says what is missing.");
        let api = ask("API token (blank to do the Cloudflare steps by hand)", "");
        let prev_host = existing.as_ref().and_then(|c| c.public_url.as_deref()).and_then(|u| u.strip_prefix("https://")).unwrap_or("chat.example.org").trim_end_matches('/').to_string();
        let app_host = ask("Address people will open", &prev_host);
        let mut labels = app_host.splitn(2, '.');
        let (a, b) = (labels.next().unwrap_or("chat"), labels.next().unwrap_or("example.org"));
        let origin_host = ask("Hidden hostname for the tunnel", &format!("{a}-origin.{b}"));
        if !api.is_empty() {
            println!("\nConfiguring Cloudflare:");
            let web_dir = PathBuf::from(std::env::var("TURBOCHAT_WEB_SRC").unwrap_or_else(|_| "/opt/turbochat/web".into()));
            cfg.public_url = Some(format!("https://{app_host}"));
            let p = cloudflare::provision(&cloudflare::Cf::new(&api), &app_host, &origin_host, port, &secret, &web_dir)?;
            write_private(&tunnel_file, &p.tunnel_token, 0o600).map_err(|e| format!("cannot save tunnel token: {e}"))?;
            println!("\nCloudflare is set up. Open https://{app_host} once the site has finished deploying.");
            println!("Keep this for native clients later (it is shown only now); the web client already has it:");
            println!("  Access client id:     {}", p.access_id);
            println!("  Access client secret: {}", p.access_secret);
            println!("Service tokens last one year; run setup again to rotate it.");
        } else {
            cfg.public_url = Some(format!("https://{app_host}"));
            println!("\nBy hand, following Cloudflare's own guides. Names in the dashboard move around, so look for the words.\n");
            println!("1. The tunnel. Guide: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/");
            println!("   Zero Trust > Networks > Tunnels (or Connectors > Cloudflare Tunnels) > Create a tunnel > Cloudflared. Name it after this machine.");
            println!("   The page shows an install command ending in a long token: copy only that token (after `cloudflared service install`).");
            println!("   Then add a published application / public hostname: hostname {origin_host}, service type HTTP, URL localhost:{port}.");
            let token = ask("Paste the tunnel token (blank to add it later)", "");
            if !token.is_empty() { write_private(&tunnel_file, &token, 0o600).map_err(|e| format!("cannot save token: {e}"))?; }
            println!("\n2. The website on Cloudflare Pages. Guide: https://developers.cloudflare.com/pages/get-started/direct-upload/");
            println!("   Workers & Pages > Create > Pages > Upload assets > name the project (for example turbochat-{}).", app_host.split('.').next().unwrap_or("app"));
            println!("   The site has a Functions folder (the /api proxy), which Cloudflare deploys with Wrangler, not drag and drop. From the `web` folder of this repository:");
            println!("     npx wrangler pages deploy public --project-name <the project name> --branch main");
            println!("   Project > Settings > Variables and secrets, for Production:");
            println!("     ORIGIN_URL     = https://{origin_host}");
            println!("     ORIGIN_SECRET  = {secret}   (type: Secret)");
            println!("   Project > Custom domains > add {app_host}.");
            println!("\n3. Optional lock in front of the tunnel hostname: the engine guide docs/CLOUDFLARE.md (service token + Service Auth policy).");
            println!("   Without it the server still refuses every request that lacks ORIGIN_SECRET, so the tunnel hostname is useless on its own.");
        }
        println!("The server answers 404 to anything without the secret header, so the tunnel hostname is useless on its own.");
    } else {
        cfg.host = "0.0.0.0".into();
        let _ = std::fs::remove_file(&tunnel_file);
        println!("\nPasskeys, the camera and installing the app need a secure address (https), and a plain http://<ip> address on your network does not count.");
        println!("Enter the https address people will use (for example from a reverse proxy), or leave it to use http://localhost:{port} on this machine only.");
        let u = ask("Address", &format!("http://localhost:{port}"));
        cfg.public_url = Some(u);
        println!("\nLAN mode: serving the client and API on 0.0.0.0:{port}. Do not forward this port from your router.");
    }

    cfg.save(&path).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    println!("\nSaved {}.\nData folder: {}\nPort: {port}", path.display(), data.display());
    Ok(())
}
