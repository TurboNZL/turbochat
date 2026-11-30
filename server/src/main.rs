mod cloudflare;
mod config;
mod db;
mod setup;

use axum::{extract::{Request, State}, http::StatusCode, middleware::{self, Next}, response::Response, routing::get, Json, Router};
use config::Config;
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};

const VERSION: &str = env!("CARGO_PKG_VERSION");

async fn health(State(mode): State<&'static str>) -> Json<Value> {
    Json(json!({ "ok": true, "version": VERSION, "mode": mode }))
}

/// In Cloudflare mode only the Pages Function knows the secret, so a direct hit on the tunnel hostname gets nothing.
async fn require_origin(State(secret): State<std::sync::Arc<String>>, req: Request, next: Next) -> Result<Response, StatusCode> {
    let got = req.headers().get("x-turbochat-origin").map(|v| v.as_bytes()).unwrap_or(b"");
    let want = secret.as_bytes();
    // constant-time comparison
    let ok = got.len() == want.len() && got.iter().zip(want).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0;
    if ok { Ok(next.run(req).await) } else { Err(StatusCode::NOT_FOUND) }
}

fn app(web: Option<std::path::PathBuf>, secret: Option<String>) -> Router {
    let mode = if secret.is_some() { "cloudflare" } else { "lan" };
    let api = Router::new().route("/health", get(health)).with_state(mode);
    let mut r = Router::new().nest("/api", api);
    if let Some(dir) = web {
        // static client with a fallback to index.html
        r = r.fallback_service(ServeDir::new(&dir).fallback(ServeFile::new(dir.join("index.html"))));
    }
    match secret {
        Some(s) => r.layer(middleware::from_fn_with_state(std::sync::Arc::new(s), require_origin)),
        None => r,
    }
}

#[tokio::main]
async fn main() {
    let arg = std::env::args().nth(1).unwrap_or_else(|| "run".into());
    match arg.as_str() {
        "setup" => {
            let lan = std::env::args().any(|a| a == "--lan");
            if let Err(e) = setup::run(lan) { eprintln!("setup failed: {e}"); std::process::exit(1); }
        }
        "run" => {
            let cfg = Config::load().unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let _db = db::open(&cfg.data_dir).unwrap_or_else(|e| { eprintln!("{e}"); std::process::exit(1) });
            let addr = format!("{}:{}", cfg.host, cfg.port);
            let l = tokio::net::TcpListener::bind(&addr).await
                .unwrap_or_else(|e| { eprintln!("cannot listen on {addr}: {e} (is the port taken? set TURBOCHAT_PORT)"); std::process::exit(1) });
            eprintln!("turbochat-server {VERSION} listening on {addr}, data in {}, mode {}", cfg.data_dir.display(),
                if cfg.proxy_secret.is_some() { "cloudflare" } else { "lan" });
            axum::serve(l, app(cfg.web_dir, cfg.proxy_secret.clone())).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; }).await.unwrap();
        }
        "--version" | "-V" => println!("{VERSION}"),
        _ => { eprintln!("usage: turbochat-server [run|setup|--version]"); std::process::exit(2); }
    }
}
