use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const DEFAULT_PORT: u16 = 47904;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Config {
    pub data_dir: PathBuf,
    pub port: u16,
    pub host: String,
    pub web_dir: Option<PathBuf>,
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
            },
        };
        // environment overrides, same convention as the other servers
        if let Some(d) = std::env::var_os("TURBOCHAT_DATA") { c.data_dir = d.into(); }
        if let Ok(p) = std::env::var("TURBOCHAT_PORT") {
            c.port = p.parse().map_err(|_| "TURBOCHAT_PORT is not a number")?;
        }
        if let Ok(h) = std::env::var("TURBOCHAT_HOST") { c.host = h; }
        if let Some(w) = std::env::var_os("TURBOCHAT_WEB") { c.web_dir = Some(w.into()); }
        Ok(c)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(p) = path.parent() { std::fs::create_dir_all(p)?; }
        std::fs::write(path, toml::to_string_pretty(self).unwrap())
    }
}
