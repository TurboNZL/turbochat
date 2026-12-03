//! Accounts: passkeys (WebAuthn), TOTP as a second sign-in method, sessions.
use crate::state::*;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use hmac::{Hmac, Mac};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use webauthn_rs::prelude::*;

type HmacSha1 = Hmac<sha1::Sha1>;

fn client_key(h: &HeaderMap, what: &str) -> String {
    let ip = h.get("cf-connecting-ip").or_else(|| h.get("x-forwarded-for")).and_then(|v| v.to_str().ok()).unwrap_or("local");
    format!("{what}:{}", ip.split(',').next().unwrap_or("").trim())
}

fn session_cookie(st: &AppState, token: &str, max_age: i64) -> HeaderValue {
    let secure = if st.secure_cookie { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("tc_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")).unwrap()
}

fn new_session(st: &AppState, user: i64) -> Result<HeaderValue, ApiError> {
    let tok = id_token(32);
    st.db().execute("INSERT INTO sessions(token_hash,user_id,created_at,last_seen) VALUES(?1,?2,?3,?3)", params![hash(&tok), user, now()])?;
    Ok(session_cookie(st, &tok, SESSION_DAYS * 86400))
}

fn with_cookie(c: HeaderValue, body: Value) -> Response {
    let mut r = Json(body).into_response();
    r.headers_mut().insert(header::SET_COOKIE, c);
    r
}

fn put_pending(st: &AppState, p: Pending) -> String {
    let mut m = st.pending.lock().unwrap_or_else(|e| e.into_inner());
    m.retain(|_, v| match v { Pending::Register { exp, .. } | Pending::Add { exp, .. } | Pending::Login { exp, .. } => *exp > Instant::now() });
    let id = id_token(16);
    m.insert(id.clone(), p);
    id
}
fn take_pending(st: &AppState, id: &str) -> Option<Pending> {
    let p = st.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(id)?;
    let exp = match &p { Pending::Register { exp, .. } | Pending::Add { exp, .. } | Pending::Login { exp, .. } => *exp };
    if exp > Instant::now() { Some(p) } else { None }
}
fn ttl() -> Instant { Instant::now() + Duration::from_secs(300) }

pub fn valid_name(n: &str) -> bool { let n = n.trim(); !n.is_empty() && n.chars().count() <= 32 && !n.chars().any(|c| c.is_control()) }

// ---------- state of the install and of the caller

pub async fn me(State(st): State<S>, MaybeUser(user): MaybeUser) -> R {
    let db = st.db();
    let users: i64 = db.query_row("SELECT count(*) FROM users", [], |r| r.get(0))?;
    let Some(u) = user else { return Ok(Json(json!({ "user": null, "needs_setup": users == 0, "version": env!("CARGO_PKG_VERSION") }))) };
    let (totp, passkeys, receipts): (i64, i64, i64) = db.query_row(
        "SELECT totp_enabled, (SELECT count(*) FROM passkeys WHERE user_id=users.id), read_receipts FROM users WHERE id=?1", [u.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    Ok(Json(json!({ "user": { "id": u.id, "name": u.name, "username": u.username, "owner": u.is_owner, "admin": u.is_admin, "read_receipts": receipts == 1, "totp": totp == 1, "passkeys": passkeys }, "needs_setup": false, "version": env!("CARGO_PKG_VERSION") })))
}

// ---------- registration (the only way to make an account)

#[derive(Deserialize)]
pub struct RegStart { name: String, code: String }

pub async fn register_start(State(st): State<S>, h: HeaderMap, Json(b): Json<RegStart>) -> R {
    if !st.allow(&client_key(&h, "reg"), 10, 60) { return Err(ApiError::busy()); }
    if !valid_name(&b.name) { return Err(ApiError::bad("pick a name up to 32 characters")); }
    let code = b.code.trim().to_lowercase();
    let first = {
        let db = st.db();
        let users: i64 = db.query_row("SELECT count(*) FROM users", [], |r| r.get(0))?;
        if db.query_row("SELECT 1 FROM users WHERE name=?1 COLLATE NOCASE", [b.name.trim()], |_| Ok(())).is_ok() { return Err(ApiError::bad("that name is taken")); }
        if users == 0 {
            let ok = st.setup_code.lock().unwrap_or_else(|e| e.into_inner()).as_deref() == Some(code.as_str());
            if !ok { return Err(ApiError::forbidden("wrong setup code (see the server log)")); }
            true
        } else {
            invite_group(&db, &code)?;
            false
        }
    };
    let uid = Uuid::new_v4();
    let (opts, state) = st.webauthn.start_passkey_registration(uid, b.name.trim(), b.name.trim(), None)?;
    let id = put_pending(&st, Pending::Register { state, uuid: uid, name: b.name.trim().to_string(), invite: if first { None } else { Some(code) }, first, exp: ttl() });
    Ok(Json(json!({ "id": id, "options": opts })))
}

/// The group an invite code opens, if it is still valid and the group has room.
fn invite_group(db: &rusqlite::Connection, code: &str) -> Result<i64, ApiError> {
    let (g, exp, max, uses): (i64, i64, i64, i64) = db
        .query_row("SELECT group_id,expires_at,max_uses,uses FROM invites WHERE code=?1", [code], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|_| ApiError::forbidden("that invite is not valid"))?;
    if exp < now() || (max > 0 && uses >= max) { return Err(ApiError::forbidden("that invite has expired")); }
    let n: i64 = db.query_row("SELECT count(*) FROM members WHERE group_id=?1", [g], |r| r.get(0))?;
    if n >= MAX_GROUP_MEMBERS { return Err(ApiError::forbidden("that group is full")); }
    Ok(g)
}

pub fn join_with_invite(db: &rusqlite::Connection, user: i64, code: &str) -> Result<i64, ApiError> {
    let g = invite_group(db, code)?;
    db.execute("INSERT OR IGNORE INTO members(group_id,user_id) VALUES(?1,?2)", [g, user])?;
    db.execute("UPDATE invites SET uses=uses+1 WHERE code=?1", [code])?;
    Ok(g)
}

#[derive(Deserialize)]
pub struct Finish { id: String, credential: Value }

pub async fn register_finish(State(st): State<S>, Json(b): Json<Finish>) -> Result<Response, ApiError> {
    let Some(Pending::Register { state, uuid, name, invite, first, .. }) = take_pending(&st, &b.id) else { return Err(ApiError::bad("that sign-up expired, start again")) };
    let cred: RegisterPublicKeyCredential = serde_json::from_value(b.credential).map_err(|_| ApiError::bad("bad credential"))?;
    let pk = st.webauthn.finish_passkey_registration(&cred, &state)?;
    let mut joined = None;
    let uid = {
        let mut db = st.db();
        let tx = db.transaction()?;
        let users: i64 = tx.query_row("SELECT count(*) FROM users", [], |r| r.get(0))?;
        if first != (users == 0) { return Err(ApiError::forbidden("the install changed, start again")); }
        tx.execute("INSERT INTO users(name,is_owner,is_admin,created_at,uuid) VALUES(?1,?2,?2,?3,?4)", params![name, first as i64, now(), uuid.to_string()])
            .map_err(|_| ApiError::bad("that name is taken"))?;
        let uid = tx.last_insert_rowid();
        tx.execute("INSERT INTO passkeys(user_id,cred_id,passkey,label,created_at) VALUES(?1,?2,?3,?4,?5)",
            params![uid, pk.cred_id().as_ref(), serde_json::to_string(&pk).unwrap(), "first passkey", now()])?;
        if let Some(code) = invite { joined = Some(join_with_invite(&tx, uid, &code)?); }
        tx.commit()?;
        uid
    };
    if let Some(g) = joined { st.emit_group(g, "group.update", json!({ "group_id": g })); }
    if first { *st.setup_code.lock().unwrap_or_else(|e| e.into_inner()) = None; }
    Ok(with_cookie(new_session(&st, uid)?, json!({ "ok": true })))
}

// ---------- sign in with a passkey (discoverable: no username needed)

pub async fn login_start(State(st): State<S>, h: HeaderMap) -> R {
    if !st.allow(&client_key(&h, "login"), 30, 60) { return Err(ApiError::busy()); }
    let (opts, state) = st.webauthn.start_discoverable_authentication()?;
    let id = put_pending(&st, Pending::Login { state, exp: ttl() });
    Ok(Json(json!({ "id": id, "options": opts })))
}

pub async fn login_finish(State(st): State<S>, h: HeaderMap, Json(b): Json<Finish>) -> Result<Response, ApiError> {
    if !st.allow(&client_key(&h, "login"), 30, 60) { return Err(ApiError::busy()); }
    let Some(Pending::Login { state, .. }) = take_pending(&st, &b.id) else { return Err(ApiError::bad("that sign-in expired, try again")) };
    let cred: PublicKeyCredential = serde_json::from_value(b.credential).map_err(|_| ApiError::bad("bad credential"))?;
    let (uuid, cred_id) = st.webauthn.identify_discoverable_authentication(&cred)?;
    let (uid, row, pk_json): (i64, i64, String) = {
        let db = st.db();
        db.query_row(
            "SELECT u.id, p.id, p.passkey FROM passkeys p JOIN users u ON u.id=p.user_id WHERE u.uuid=?1 AND p.cred_id=?2",
            params![uuid.to_string(), cred_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|_| ApiError::forbidden("unknown passkey"))?
    };
    let mut pk: Passkey = serde_json::from_str(&pk_json).map_err(|_| ApiError::bad("stored passkey is unreadable"))?;
    let res = st.webauthn.finish_discoverable_authentication(&cred, state, &[DiscoverableKey::from(&pk)])?;
    if pk.update_credential(&res) == Some(true) {
        st.db().execute("UPDATE passkeys SET passkey=?1 WHERE id=?2", params![serde_json::to_string(&pk).unwrap(), row])?;
    }
    Ok(with_cookie(new_session(&st, uid)?, json!({ "ok": true })))
}

pub async fn logout(State(st): State<S>, parts: HeaderMap) -> Response {
    if let Some(tok) = parts.get(header::COOKIE).and_then(|v| v.to_str().ok()).and_then(|c| c.split(';').filter_map(|p| p.trim().split_once('=')).find(|(k, _)| *k == "tc_session").map(|(_, v)| v.to_string())) {
        let _ = st.db().execute("DELETE FROM sessions WHERE token_hash=?1", [hash(&tok)]);
    }
    with_cookie(session_cookie(&st, "", 0), json!({ "ok": true }))
}

// ---------- more passkeys on an existing account

pub async fn passkey_add_start(State(st): State<S>, u: User) -> R {
    let (uuid, existing): (String, Vec<Vec<u8>>) = {
        let db = st.db();
        let uuid = db.query_row("SELECT uuid FROM users WHERE id=?1", [u.id], |r| r.get(0))?;
        let mut q = db.prepare("SELECT cred_id FROM passkeys WHERE user_id=?1")?;
        let ids = q.query_map([u.id], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
        (uuid, ids)
    };
    let (opts, state) = st.webauthn.start_passkey_registration(
        Uuid::parse_str(&uuid).map_err(|_| ApiError::bad("bad account"))?, &u.name, &u.name,
        Some(existing.into_iter().map(CredentialID::from).collect()))?;
    let id = put_pending(&st, Pending::Add { state, user: u.id, exp: ttl() });
    Ok(Json(json!({ "id": id, "options": opts })))
}

pub async fn passkey_add_finish(State(st): State<S>, u: User, Json(b): Json<Finish>) -> R {
    let Some(Pending::Add { state, user, .. }) = take_pending(&st, &b.id) else { return Err(ApiError::bad("expired, try again")) };
    if user != u.id { return Err(ApiError::forbidden("not yours")); }
    let cred: RegisterPublicKeyCredential = serde_json::from_value(b.credential).map_err(|_| ApiError::bad("bad credential"))?;
    let pk = st.webauthn.finish_passkey_registration(&cred, &state)?;
    st.db().execute("INSERT INTO passkeys(user_id,cred_id,passkey,label,created_at) VALUES(?1,?2,?3,?4,?5)",
        params![u.id, pk.cred_id().as_ref(), serde_json::to_string(&pk).unwrap(), "passkey", now()])?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn passkeys(State(st): State<S>, u: User) -> R {
    let db = st.db();
    let mut q = db.prepare("SELECT id,label,created_at FROM passkeys WHERE user_id=?1 ORDER BY id")?;
    let rows = q.query_map([u.id], |r| Ok(json!({ "id": r.get::<_, i64>(0)?, "label": r.get::<_, String>(1)?, "created_at": r.get::<_, i64>(2)? })))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!(rows)))
}

pub async fn passkey_delete(State(st): State<S>, u: User, axum::extract::Path(id): axum::extract::Path<i64>) -> R {
    let db = st.db();
    let n: i64 = db.query_row("SELECT count(*) FROM passkeys WHERE user_id=?1", [u.id], |r| r.get(0))?;
    if n <= 1 { return Err(ApiError::bad("keep at least one passkey")); }
    db.execute("DELETE FROM passkeys WHERE id=?1 AND user_id=?2", [id, u.id])?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- TOTP (opt-in, adds a username + code sign-in)

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub fn base32(data: &[u8]) -> String {
    let (mut out, mut buf, mut bits) = (String::new(), 0u32, 0);
    for &b in data {
        buf = (buf << 8) | b as u32; bits += 8;
        while bits >= 5 { out.push(B32[((buf >> (bits - 5)) & 31) as usize] as char); bits -= 5; }
    }
    if bits > 0 { out.push(B32[((buf << (5 - bits)) & 31) as usize] as char); }
    out
}
pub fn unbase32(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut buf, mut bits) = (Vec::new(), 0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = B32.iter().position(|x| *x == c.to_ascii_uppercase())? as u32;
        buf = (buf << 5) | v; bits += 5;
        if bits >= 8 { out.push((buf >> (bits - 8)) as u8); bits -= 8; }
    }
    Some(out)
}
pub fn totp_at(secret: &[u8], step: i64) -> String {
    let mut m = HmacSha1::new_from_slice(secret).unwrap();
    m.update(&(step as u64).to_be_bytes());
    let d = m.finalize().into_bytes();
    let o = (d[19] & 15) as usize;
    let n = u32::from_be_bytes([d[o] & 0x7f, d[o + 1], d[o + 2], d[o + 3]]) % 1_000_000;
    format!("{n:06}")
}
/// The matching time step within one step either side of now, if the code is right.
pub fn totp_check(secret: &[u8], code: &str, at: i64) -> Option<i64> {
    let step = at / 30;
    (step - 1..=step + 1).find(|s| totp_at(secret, *s) == code.trim())
}

#[derive(Deserialize)]
pub struct TotpStart { username: String }

pub async fn totp_start(State(st): State<S>, u: User, Json(b): Json<TotpStart>) -> R {
    let name = b.username.trim().to_lowercase();
    if name.len() < 3 || name.len() > 24 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') { return Err(ApiError::bad("username: 3 to 24 letters, digits or _")); }
    let secret = base32(&hex(&id_token(20)));
    let db = st.db();
    db.execute("UPDATE users SET username=?1, totp_secret=?2, totp_enabled=0 WHERE id=?3", params![name, secret, u.id]).map_err(|_| ApiError::bad("that username is taken"))?;
    Ok(Json(json!({ "secret": secret, "uri": format!("otpauth://totp/turbochat:{name}?secret={secret}&issuer=turbochat") })))
}
fn hex(s: &str) -> Vec<u8> { (0..s.len() / 2).map(|i| u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).unwrap()).collect() }

#[derive(Deserialize)]
pub struct Code { code: String }

pub async fn totp_finish(State(st): State<S>, u: User, Json(b): Json<Code>) -> R {
    if !st.allow(&format!("totpf:{}", u.id), 10, 300) { return Err(ApiError::busy()); }
    let db = st.db();
    let secret: Option<String> = db.query_row("SELECT totp_secret FROM users WHERE id=?1", [u.id], |r| r.get(0))?;
    let key = secret.and_then(|s| unbase32(&s)).ok_or_else(|| ApiError::bad("start TOTP setup first"))?;
    let step = totp_check(&key, &b.code, now()).ok_or_else(|| ApiError::bad("that code is not right"))?;
    db.execute("UPDATE users SET totp_enabled=1, totp_last=?1 WHERE id=?2", params![step, u.id])?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn totp_disable(State(st): State<S>, u: User) -> R {
    st.db().execute("UPDATE users SET totp_enabled=0, totp_secret=NULL WHERE id=?1", [u.id])?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct TotpLogin { username: String, code: String }

pub async fn totp_login(State(st): State<S>, h: HeaderMap, Json(b): Json<TotpLogin>) -> Result<Response, ApiError> {
    let name = b.username.trim().to_lowercase();
    if !st.allow(&client_key(&h, "totp"), 10, 300) || !st.allow(&format!("totpu:{name}"), 5, 300) { return Err(ApiError::busy()); }
    let bad = || ApiError(StatusCode::UNAUTHORIZED, "wrong username or code".into());
    let row: Option<(i64, String, i64)> = st.db().query_row(
        "SELECT id,totp_secret,totp_last FROM users WHERE username=?1 AND totp_enabled=1", [&name], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    let (uid, secret, last) = row.ok_or_else(bad)?;
    let step = totp_check(&unbase32(&secret).ok_or_else(bad)?, &b.code, now()).ok_or_else(bad)?;
    if step <= last { return Err(bad()); } // a code works once
    st.db().execute("UPDATE users SET totp_last=?1 WHERE id=?2", [step, uid])?;
    Ok(with_cookie(new_session(&st, uid)?, json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn totp_matches_rfc6238_vector() {
        // RFC 6238 SHA-1 test vector: secret "12345678901234567890", T=59 -> 94287082 (last 6 digits 287082)
        assert_eq!(totp_at(b"12345678901234567890", 59 / 30), "287082");
        assert_eq!(totp_check(b"12345678901234567890", "287082", 59), Some(1));
        assert_eq!(totp_check(b"12345678901234567890", "000000", 59), None);
    }
    #[test]
    fn base32_roundtrip() {
        assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
        assert_eq!(unbase32("MZXW6YTBOI").unwrap(), b"foobar");
    }
}
