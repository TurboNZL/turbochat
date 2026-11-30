use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_PORT: u16 = 47904;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub data_dir: PathBuf,
    pub port: u16,
    pub host: String,
    pub web_dir: Option<PathBuf>,
    /// Set in Cloudflare mode: every request must carry this in `x-turbochat-origin`.
    #[serde(default)]
    pub proxy_secret: Option<String>,
    /// The address people open, for example https://chat.example.org. Passkeys are bound to it. Needs https (or http://localhost).
    #[serde(default)]
    pub public_url: Option<String>,
}

/// Everything the server writes lives under `data_dir`. The only file kept
/// elsewhere is the pointer to it (`/etc/turbochat/config.toml`, or the path
/// in `TURBOCHAT_CONFIG`), which is written once at setup.
pub fn config_path() -> PathBuf {
    std::env::var_os("TURBOCHAT_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/etc/turbochat/config.toml"))
}

impl Config {
    pub fn load() -> Result<Config, String> {
        let mut c = match std::fs::read_to_string(config_path()) {
            Ok(s) => toml::from_str::<Config>(&s).map_err(|e| format!("bad config: {e}"))?,
            Err(_) => Config {
                data_dir: std::env::var_os("TURBOCHAT_DATA")
                    .map(PathBuf::from)
                    .ok_or("no config found: run `turbochat-server setup`")?,
                port: DEFAULT_PORT,
                host: "127.0.0.1".into(),
                web_dir: None,
                proxy_secret: None,
                public_url: None,
            },
        };
        // environment overrides, same convention as the other servers
        if let Some(d) = std::env::var_os("TURBOCHAT_DATA") { c.data_dir = d.into(); }
        if let Ok(p) = std::env::var("TURBOCHAT_PORT") {
            c.port = p.parse().map_err(|_| "TURBOCHAT_PORT is not a number")?;
        }
        if let Ok(h) = std::env::var("TURBOCHAT_HOST") { c.host = h; }
        if let Ok(u) = std::env::var("TURBOCHAT_PUBLIC_URL") { c.public_url = Some(u); }
        if let Some(w) = std::env::var_os("TURBOCHAT_WEB") { c.web_dir = Some(w.into()); }
        Ok(c)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(p) = path.parent() { std::fs::create_dir_all(p)?; }
        write_private(path, &toml::to_string_pretty(self).unwrap(), 0o640)
    }
}

/// Writes a file with the given mode from the first byte (no window where it is world-readable).
pub fn write_private(path: &Path, text: &str, mode: u32) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(mode).open(path)?;
    f.write_all(text.as_bytes())
}

/// 256 random bits as hex, from the kernel.
pub fn random_secret() -> std::io::Result<String> {
    use std::io::Read;
    let mut b = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut b)?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}
