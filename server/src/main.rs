mod config;
mod db;
mod setup;

use axum::{routing::get, Json, Router};
use config::Config;
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

const VERSION: &str = env!("CARGO_PKG_VERSION");

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "version": VERSION }))
}

fn app(web: Option<std::path::PathBuf>) -> Router {
    let api = Router::new().route("/health", get(health));
    let mut r = Router::new().nest("/api", api);
    if let Some(dir) = web {
        // static client with a fallback to index.html
        r = r.fallback_service(ServeDir::new(&dir).fallback(ServeFile::new(dir.join("index.html"))));
    }
    r
}

#[tokio::main]
async fn main() {
    let arg = std::env::args().nth(1).unwrap_or_else(|| "run".into());
    match arg.as_str() {
        "setup" => {
            if let Err(e) = setup::run() { eprintln!("setup failed: {e}"); std::process::exit(1); }
        }
        "run" => {
            let cfg = Config::load().unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let _db = db::open(&cfg.data_dir).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let addr = format!("{}:{}", cfg.host, cfg.port);
            let l = tokio::net::TcpListener::bind(&addr).await
                .unwrap_or_else(|e| { eprintln!("cannot listen on {addr}: {e} (is the port taken? set TURBOCHAT_PORT)"); std::process::exit(1) });
            eprintln!("turbochat-server {VERSION} listening on {addr}, data in {}", cfg.data_dir.display());
            axum::serve(l, app(cfg.web_dir)).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; }).await.unwrap();
        }
        "--version" | "-V" => println!("{VERSION}"),
        _ => { eprintln!("usage: turbochat-server [run|setup|--version]"); std::process::exit(2); }
    }
}
