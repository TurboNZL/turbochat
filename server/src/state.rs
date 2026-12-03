//! Shared state, errors, the signed-in-user extractor and small helpers.
use crate::config::Config;
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::Instant,
};
use tokio::sync::broadcast;
use webauthn_rs::prelude::*;

pub const MAX_GROUP_MEMBERS: i64 = 10;
pub const SESSION_DAYS: i64 = 90;

/// An event fanned out to connected sockets. Exactly one audience field is set.
#[derive(Clone, Debug)]
pub struct Event {
    pub channel: Option<i64>,
    pub group: Option<i64>,
    pub user: Option<i64>,
    pub json: String,
}

pub enum Pending {
    Register { state: PasskeyRegistration, uuid: Uuid, name: String, invite: Option<String>, first: bool, exp: Instant },
    Add { state: PasskeyRegistration, user: i64, exp: Instant },
    Login { state: DiscoverableAuthentication, exp: Instant },
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub cfg: Config,
    pub webauthn: Webauthn,
    pub secure_cookie: bool,
    pub pending: Mutex<HashMap<String, Pending>>,
    pub events: broadcast::Sender<Event>,
    pub limits: Mutex<HashMap<String, (Instant, u32)>>,
    pub setup_code: Mutex<Option<String>>,
    pub vapid: p256::SecretKey,
    pub online: Mutex<HashMap<i64, u32>>,
}
pub type S = Arc<AppState>;

impl AppState {
    pub fn db(&self) -> MutexGuard<'_, Connection> { self.db.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn is_online(&self, user: i64) -> bool { self.online.lock().unwrap_or_else(|e| e.into_inner()).get(&user).copied().unwrap_or(0) > 0 }
    pub fn emit(&self, ev: Event) { let _ = self.events.send(ev); }
    pub fn emit_channel(&self, channel: i64, kind: &str, data: Value) {
        self.emit(Event { channel: Some(channel), group: None, user: None, json: json!({"type": kind, "data": data}).to_string() });
    }
    pub fn emit_group(&self, group: i64, kind: &str, data: Value) {
        self.emit(Event { channel: None, group: Some(group), user: None, json: json!({"type": kind, "data": data}).to_string() });
    }
    pub fn emit_user(&self, user: i64, kind: &str, data: Value) {
        self.emit(Event { channel: None, group: None, user: Some(user), json: json!({"type": kind, "data": data}).to_string() });
    }
    /// Fixed-window counter: at most `max` hits per `secs` for a key. Returns false when over.
    pub fn allow(&self, key: &str, max: u32, secs: u64) -> bool {
        let mut m = self.limits.lock().unwrap_or_else(|e| e.into_inner());
        if m.len() > 5000 { m.retain(|_, (t, _)| t.elapsed().as_secs() < 600); }
        let e = m.entry(key.to_string()).or_insert((Instant::now(), 0));
        if e.0.elapsed().as_secs() >= secs { *e = (Instant::now(), 0); }
        e.1 += 1;
        e.1 <= max
    }
}

pub fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }

pub fn hash(token: &str) -> Vec<u8> { Sha256::digest(token.as_bytes()).to_vec() }

pub fn id_token(bytes: usize) -> String {
    use std::io::Read;
    let mut b = vec![0u8; bytes];
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).expect("no randomness");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[derive(Debug)]
pub struct ApiError(pub StatusCode, pub String);
pub type R<T = Value> = Result<Json<T>, ApiError>;

impl ApiError {
    pub fn bad(m: impl Into<String>) -> Self { ApiError(StatusCode::BAD_REQUEST, m.into()) }
    pub fn denied() -> Self { ApiError(StatusCode::UNAUTHORIZED, "sign in required".into()) }
    pub fn forbidden(m: impl Into<String>) -> Self { ApiError(StatusCode::FORBIDDEN, m.into()) }
    pub fn missing() -> Self { ApiError(StatusCode::NOT_FOUND, "not found".into()) }
    pub fn busy() -> Self { ApiError(StatusCode::TOO_MANY_REQUESTS, "too many attempts, wait a minute".into()) }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response { (self.0, Json(json!({ "error": self.1 }))).into_response() }
}
impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("database error: {e}");
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, "database error".into())
    }
}
impl From<WebauthnError> for ApiError {
    fn from(e: WebauthnError) -> Self { eprintln!("webauthn: {e}"); ApiError::bad("passkey check failed") }
}

#[derive(Clone, Debug)]
pub struct User { pub id: i64, pub name: String, pub username: Option<String>, pub is_owner: bool, pub is_admin: bool }

pub fn cookie_value(parts: &Parts, name: &str) -> Option<String> {
    let raw = parts.headers.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';').filter_map(|p| p.trim().split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
}

impl FromRequestParts<S> for User {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, st: &S) -> Result<Self, ApiError> {
        let tok = cookie_value(parts, "tc_session").ok_or_else(ApiError::denied)?;
        let h = hash(&tok);
        let db = st.db();
        let (u, seen): (User, i64) = db.query_row(
            "SELECT u.id,u.name,u.username,u.is_owner,u.is_admin,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
             WHERE s.token_hash=?1 AND s.last_seen > ?2",
            rusqlite::params![h, now() - SESSION_DAYS * 86400],
            |r| Ok((User { id: r.get(0)?, name: r.get(1)?, username: r.get(2)?, is_owner: r.get::<_, i64>(3)? == 1, is_admin: r.get::<_, i64>(4)? == 1 }, r.get(5)?)),
        ).map_err(|_| ApiError::denied())?;
        if now() - seen > 3600 { let _ = db.execute("UPDATE sessions SET last_seen=?1 WHERE token_hash=?2", rusqlite::params![now(), h]); }
        Ok(u)
    }
}

/// Is the user a member of the group that owns this channel? Returns the group id.
pub fn channel_group(db: &Connection, user: i64, channel: i64) -> Result<i64, ApiError> {
    db.query_row(
        "SELECT c.group_id FROM channels c JOIN members m ON m.group_id=c.group_id AND m.user_id=?1 WHERE c.id=?2",
        [user, channel], |r| r.get(0),
    ).map_err(|_| ApiError::missing())
}
pub fn is_member(db: &Connection, user: i64, group: i64) -> bool {
    db.query_row("SELECT 1 FROM members WHERE group_id=?1 AND user_id=?2", [group, user], |_| Ok(())).is_ok()
}

/// The signed-in user if there is one (for endpoints that also answer anonymous callers).
pub struct MaybeUser(pub Option<User>);
impl FromRequestParts<S> for MaybeUser {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(parts: &mut Parts, st: &S) -> Result<Self, Self::Rejection> {
        Ok(MaybeUser(User::from_request_parts(parts, st).await.ok()))
    }
}
