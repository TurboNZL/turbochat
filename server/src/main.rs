mod admin;
mod auth;
mod chat;
mod cloudflare;
mod config;
mod db;
mod gifs;
mod media;
mod push;
mod setup;
mod state;
mod ws;

use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::Response,
    routing::{delete, get, patch, post},
    Json, Router,
};
use config::Config;
use serde_json::{json, Value};
use state::*;
use std::{collections::HashMap, sync::{Arc, Mutex}};
use tower_http::services::{ServeDir, ServeFile};
use webauthn_rs::prelude::*;

const VERSION: &str = env!("CARGO_PKG_VERSION");

async fn health(State(st): State<S>) -> Json<Value> {
    Json(json!({ "ok": true, "version": VERSION, "mode": if st.cfg.proxy_secret.is_some() { "cloudflare" } else { "lan" } }))
}

/// In Cloudflare mode only the Pages Function knows the secret, so a direct hit on the tunnel hostname gets nothing.
async fn require_origin(State(secret): State<Arc<String>>, req: Request, next: Next) -> Result<Response, StatusCode> {
    let got = req.headers().get("x-turbochat-origin").map(|v| v.as_bytes()).unwrap_or(b"");
    let want = secret.as_bytes();
    let ok = got.len() == want.len() && got.iter().zip(want).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0; // constant time
    if ok { Ok(next.run(req).await) } else { Err(StatusCode::NOT_FOUND) }
}

/// Browsers say where a request came from; refuse state-changing requests that came from another site.
async fn same_site_only(req: Request, next: Next) -> Result<Response, StatusCode> {
    let safe = matches!(req.method().as_str(), "GET" | "HEAD" | "OPTIONS");
    if !safe {
        if let Some(v) = req.headers().get("sec-fetch-site").and_then(|v| v.to_str().ok()) {
            if !matches!(v, "same-origin" | "same-site" | "none") { return Err(StatusCode::FORBIDDEN); }
        }
    }
    Ok(next.run(req).await)
}

fn build_state(cfg: Config, conn: rusqlite::Connection) -> Result<S, String> {
    let public = cfg.public_url.clone().unwrap_or_else(|| format!("http://localhost:{}", cfg.port));
    let origin = Url::parse(&public).map_err(|e| format!("public_url is not a valid address: {e}"))?;
    let rp_id = origin.host_str().ok_or("public_url has no host")?.to_string();
    let webauthn = WebauthnBuilder::new(&rp_id, &origin).map_err(|e| format!("passkey setup: {e}"))?.rp_name("turbochat").build().map_err(|e| format!("passkey setup: {e}"))?;
    let (tx, _) = tokio::sync::broadcast::channel(256);
    let users: i64 = conn.query_row("SELECT count(*) FROM users", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    let st = Arc::new(AppState {
        db: Mutex::new(conn), secure_cookie: origin.scheme() == "https", webauthn, pending: Mutex::new(HashMap::new()),
        events: tx, limits: Mutex::new(HashMap::new()), setup_code: Mutex::new(None), vapid: push::load_or_create_key(&cfg.data_dir), online: Mutex::new(HashMap::new()), cfg,
    });
    if users == 0 {
        let code = id_token(4);
        let _ = config::write_private(&st.cfg.data_dir.join("setup-code"), &code, 0o600);
        eprintln!("No accounts yet. Open {public} and create the first account with the setup code: {code}");
        *st.setup_code.lock().unwrap() = Some(code);
    }
    Ok(st)
}

pub fn router(st: S) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route("/me", get(auth::me))
        .route("/auth/register/start", post(auth::register_start))
        .route("/auth/register/finish", post(auth::register_finish))
        .route("/auth/login/start", post(auth::login_start))
        .route("/auth/login/finish", post(auth::login_finish))
        .route("/auth/totp", post(auth::totp_login))
        .route("/auth/logout", post(auth::logout))
        .route("/me/passkeys", get(auth::passkeys))
        .route("/me/passkeys/start", post(auth::passkey_add_start))
        .route("/me/passkeys/finish", post(auth::passkey_add_finish))
        .route("/me/passkeys/{id}", delete(auth::passkey_delete))
        .route("/me/totp/start", post(auth::totp_start))
        .route("/me/totp/finish", post(auth::totp_finish))
        .route("/me/totp/disable", post(auth::totp_disable))
        .route("/groups", get(chat::groups).post(chat::group_create))
        .route("/groups/{id}", delete(chat::group_delete))
        .route("/groups/{id}/leave", post(chat::group_leave))
        .route("/groups/{id}/channels", post(chat::channel_create))
        .route("/groups/{id}/invites", post(chat::invite_create))
        .route("/invites/join", post(chat::invite_join))
        .route("/channels/{id}", patch(chat::channel_rename).delete(chat::channel_delete))
        .route("/channels/{id}/messages", get(chat::messages).post(chat::message_create))
        .route("/channels/{id}/clear", post(chat::channel_clear))
        .route("/channels/{id}/export", get(chat::export))
        .route("/messages/{id}", patch(chat::message_edit).delete(chat::message_delete))
        .route("/messages/{id}/open", post(chat::message_open))
        .route("/search", get(chat::search))
        .route("/stickers", get(media::stickers).post(media::sticker_add))
        .route("/stickers/from-message", post(media::sticker_from_message))
        .route("/stickers/{id}", delete(media::sticker_delete))
        .route("/media", post(media::upload).layer(DefaultBodyLimit::max(90 << 20)))
        .route("/media/{id}", get(media::serve))
        .route("/me/settings", patch(admin::my_settings))
        .route("/admin/users", get(admin::users))
        .route("/admin/users/{id}", delete(admin::delete_user))
        .route("/admin/users/{id}/admin", post(admin::set_admin))
        .route("/channels/{id}/reads", get(chat::reads))
        .route("/gifs/status", get(gifs::status))
        .route("/gifs/search", get(gifs::search))
        .route("/gifs/import", post(gifs::import))
        .route("/admin/gif-key", axum::routing::put(gifs::set_key))
        .route("/push/key", get(push::public_key))
        .route("/push/subscribe", post(push::subscribe).delete(push::unsubscribe))
        .route("/ws", get(ws::handler))
        .layer(DefaultBodyLimit::max(256 << 10))
        .with_state(st.clone());
    let mut r = Router::new().nest("/api", api);
    if let Some(dir) = st.cfg.web_dir.clone() {
        r = r.fallback_service(ServeDir::new(&dir).fallback(ServeFile::new(dir.join("index.html"))));
    }
    r = r.layer(middleware::from_fn(same_site_only));
    match st.cfg.proxy_secret.clone() {
        Some(s) => r.layer(middleware::from_fn_with_state(Arc::new(s), require_origin)),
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
            let die = |e: String| -> ! { eprintln!("{e}"); std::process::exit(1) };
            let cfg = Config::load().unwrap_or_else(|e| die(e));
            let conn = db::open(&cfg.data_dir).unwrap_or_else(|e| die(e));
            let addr = format!("{}:{}", cfg.host, cfg.port);
            let mode = if cfg.proxy_secret.is_some() { "cloudflare" } else { "lan" };
            let dir = cfg.data_dir.clone();
            let st = build_state(cfg, conn).unwrap_or_else(|e| die(e));
            let l = tokio::net::TcpListener::bind(&addr).await
                .unwrap_or_else(|e| die(format!("cannot listen on {addr}: {e} (is the port taken? set TURBOCHAT_PORT)")));
            eprintln!("turbochat-server {VERSION} listening on {addr}, data in {}, mode {mode}", dir.display());
            tokio::spawn(chat::sweeper(st.clone()));
            axum::serve(l, router(st)).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; }).await.unwrap();
        }
        "admin" => {
            let args: Vec<String> = std::env::args().skip(2).collect();
            if let Err(e) = admin::cli(&args) { eprintln!("{e}"); std::process::exit(1); }
        }
        "--version" | "-V" => println!("{VERSION}"),
        _ => { eprintln!("usage: turbochat-server [run|setup|admin <name>|--version]"); std::process::exit(2); }
    }
}
