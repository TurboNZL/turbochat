use crate::config::{config_path, Config, DEFAULT_PORT};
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

/// Interactive configuration of the storage location.
pub fn run() -> Result<(), String> {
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
    let cfg = Config { data_dir: data.clone(), port, host: "127.0.0.1".into(), web_dir: None };
    std::fs::create_dir_all(&data).map_err(|e| format!("cannot create {}: {e}", data.display()))?;
    let path = config_path();
    cfg.save(&path).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    println!("\nSaved {}.\nData folder: {}\nPort: {port} (listens on 127.0.0.1; point your tunnel at it)", path.display(), data.display());
    Ok(())
}
