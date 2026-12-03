//! Groups, channels, invites, messages, search, export, and the background sweeper.
use crate::media::gc_media;
use crate::state::*;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderValue},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, params_from_iter, types::Value as Sql, Connection, Row};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

const MAX_BODY: usize = 4000;
pub const OPEN_WINDOW: i64 = 300; // seconds a view-once item stays fetchable after it is opened

fn name_ok(n: &str, max: usize) -> Result<String, ApiError> {
    let n = n.trim();
    if n.is_empty() || n.chars().count() > max || n.chars().any(|c| c.is_control()) { return Err(ApiError::bad(format!("name must be 1 to {max} characters"))); }
    Ok(n.to_string())
}

// ---------- groups and channels

pub async fn groups(State(st): State<S>, u: User) -> R {
    let db = st.db();
    let mut q = db.prepare("SELECT g.id,g.name,g.owner_id FROM groups g JOIN members m ON m.group_id=g.id WHERE m.user_id=?1 ORDER BY g.id")?;
    let gs = q.query_map([u.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<i64>>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
    let mut out = vec![];
    for (id, name, owner) in gs {
        let mut mq = db.prepare("SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.user_id WHERE m.group_id=?1 ORDER BY u.name")?;
        let members = mq.query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
        let mut cq = db.prepare("SELECT id,name FROM channels WHERE group_id=?1 ORDER BY id")?;
        let channels = cq.query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
        out.push(json!({"id": id, "name": name, "owner_id": owner, "members": members, "channels": channels}));
    }
    Ok(Json(json!(out)))
}

#[derive(Deserialize)]
pub struct Named { name: String }

pub async fn group_create(State(st): State<S>, u: User, Json(b): Json<Named>) -> R {
    let name = name_ok(&b.name, 40)?;
    if !st.allow(&format!("grp:{}", u.id), 10, 3600) { return Err(ApiError::busy()); }
    let mut db = st.db();
    let tx = db.transaction()?;
    tx.execute("INSERT INTO groups(name,created_at,owner_id) VALUES(?1,?2,?3)", params![name, now(), u.id])?;
    let g = tx.last_insert_rowid();
    tx.execute("INSERT INTO members(group_id,user_id) VALUES(?1,?2)", [g, u.id])?;
    tx.execute("INSERT INTO channels(group_id,name,created_at) VALUES(?1,'general',?2)", params![g, now()])?;
    tx.commit()?;
    Ok(Json(json!({"id": g})))
}

fn owner_of(db: &Connection, group: i64, user: i64) -> Result<(), ApiError> {
    let o: Option<i64> = db.query_row("SELECT owner_id FROM groups WHERE id=?1", [group], |r| r.get(0)).map_err(|_| ApiError::missing())?;
    if o == Some(user) { Ok(()) } else { Err(ApiError::forbidden("only the group's creator can do that")) }
}

pub async fn group_delete(State(st): State<S>, u: User, Path(g): Path<i64>) -> R {
    let ids = {
        let db = st.db();
        owner_of(&db, g, u.id)?;
        let ids = media_in(&db, "SELECT m.media_id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1 AND m.media_id IS NOT NULL", g)?;
        db.execute("DELETE FROM hidden WHERE message_id IN (SELECT m.id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1)", [g])?;
        db.execute("DELETE FROM views WHERE message_id IN (SELECT m.id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1)", [g])?;
        st.emit_group(g, "group.gone", json!({"group_id": g}));
        db.execute("DELETE FROM groups WHERE id=?1", [g])?;
        ids
    };
    gc_media(&st, ids);
    Ok(Json(json!({"ok": true})))
}

fn media_in(db: &Connection, sql: &str, id: i64) -> Result<Vec<String>, ApiError> {
    let mut q = db.prepare(sql)?;
    let rows = q.query_map([id], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub async fn group_leave(State(st): State<S>, u: User, Path(g): Path<i64>) -> R {
    let db = st.db();
    if !is_member(&db, u.id, g) { return Err(ApiError::missing()); }
    if owner_of(&db, g, u.id).is_ok() { return Err(ApiError::bad("the creator can delete the group but not leave it")); }
    db.execute("DELETE FROM members WHERE group_id=?1 AND user_id=?2", [g, u.id])?;
    st.emit_group(g, "group.update", json!({"group_id": g}));
    st.emit_user(u.id, "group.gone", json!({"group_id": g}));
    Ok(Json(json!({"ok": true})))
}

pub async fn channel_create(State(st): State<S>, u: User, Path(g): Path<i64>, Json(b): Json<Named>) -> R {
    let name = name_ok(&b.name, 40)?.to_lowercase().replace(' ', "-");
    let db = st.db();
    if !is_member(&db, u.id, g) { return Err(ApiError::missing()); }
    let n: i64 = db.query_row("SELECT count(*) FROM channels WHERE group_id=?1", [g], |r| r.get(0))?;
    if n >= 50 { return Err(ApiError::bad("a group can have 50 channels")); }
    db.execute("INSERT INTO channels(group_id,name,created_at) VALUES(?1,?2,?3)", params![g, name, now()])?;
    let id = db.last_insert_rowid();
    st.emit_group(g, "group.update", json!({"group_id": g}));
    Ok(Json(json!({"id": id})))
}

pub async fn channel_rename(State(st): State<S>, u: User, Path(c): Path<i64>, Json(b): Json<Named>) -> R {
    let name = name_ok(&b.name, 40)?.to_lowercase().replace(' ', "-");
    let db = st.db();
    let g = channel_group(&db, u.id, c)?;
    db.execute("UPDATE channels SET name=?1 WHERE id=?2", params![name, c])?;
    st.emit_group(g, "group.update", json!({"group_id": g}));
    Ok(Json(json!({"ok": true})))
}

pub async fn channel_delete(State(st): State<S>, u: User, Path(c): Path<i64>) -> R {
    let ids = {
        let db = st.db();
        let g = channel_group(&db, u.id, c)?;
        owner_of(&db, g, u.id)?;
        let n: i64 = db.query_row("SELECT count(*) FROM channels WHERE group_id=?1", [g], |r| r.get(0))?;
        if n <= 1 { return Err(ApiError::bad("a group needs at least one channel")); }
        let ids = media_in(&db, "SELECT media_id FROM messages WHERE channel_id=?1 AND media_id IS NOT NULL", c)?;
        db.execute("DELETE FROM hidden WHERE message_id IN (SELECT id FROM messages WHERE channel_id=?1)", [c])?;
        db.execute("DELETE FROM views WHERE message_id IN (SELECT id FROM messages WHERE channel_id=?1)", [c])?;
        db.execute("DELETE FROM channels WHERE id=?1", [c])?;
        st.emit_group(g, "group.update", json!({"group_id": g}));
        ids
    };
    gc_media(&st, ids);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct InviteReq { hours: Option<i64>, max_uses: Option<i64> }

pub async fn invite_create(State(st): State<S>, u: User, Path(g): Path<i64>, Json(b): Json<InviteReq>) -> R {
    let db = st.db();
    if !is_member(&db, u.id, g) { return Err(ApiError::missing()); }
    let code = id_token(8);
    let hours = b.hours.unwrap_or(72).clamp(1, 24 * 30);
    db.execute("INSERT INTO invites(code,group_id,created_by,expires_at,max_uses) VALUES(?1,?2,?3,?4,?5)", params![code, g, u.id, now() + hours * 3600, b.max_uses.unwrap_or(1).clamp(0, 100)])?;
    Ok(Json(json!({"code": code})))
}

#[derive(Deserialize)]
pub struct Code { code: String }

pub async fn invite_join(State(st): State<S>, u: User, Json(b): Json<Code>) -> R {
    let g = { let db = st.db(); crate::auth::join_with_invite(&db, u.id, &b.code.trim().to_lowercase())? };
    st.emit_group(g, "group.update", json!({"group_id": g}));
    Ok(Json(json!({"group_id": g})))
}

// ---------- messages

const MSG_COLS: &str = "m.id,m.channel_id,m.author_id,u.name,m.body,m.kind,m.media_id,m.view_once,m.reply_to,m.expires_at,m.created_at,m.edited_at,m.expired,
  EXISTS(SELECT 1 FROM views v WHERE v.message_id=m.id AND v.user_id=?1)";

fn msg_json(r: &Row) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?, "channel_id": r.get::<_, i64>(1)?, "author_id": r.get::<_, i64>(2)?, "author": r.get::<_, String>(3)?,
        "body": r.get::<_, String>(4)?, "kind": r.get::<_, String>(5)?, "media_id": r.get::<_, Option<String>>(6)?,
        "view_once": r.get::<_, i64>(7)? == 1, "reply_to": r.get::<_, Option<i64>>(8)?, "expires_at": r.get::<_, Option<i64>>(9)?,
        "created_at": r.get::<_, i64>(10)?, "edited_at": r.get::<_, Option<i64>>(11)?, "expired": r.get::<_, i64>(12)? == 1,
        "viewed": r.get::<_, i64>(13)? == 1,
    }))
}

fn one_message(db: &Connection, me: i64, id: i64) -> Result<Value, ApiError> {
    Ok(db.query_row(&format!("SELECT {MSG_COLS} FROM messages m JOIN users u ON u.id=m.author_id WHERE m.id=?2"), [me, id], msg_json)?)
}

#[derive(Deserialize)]
pub struct Page { before: Option<i64>, limit: Option<i64> }

pub async fn messages(State(st): State<S>, u: User, Path(c): Path<i64>, Query(p): Query<Page>) -> R {
    let db = st.db();
    channel_group(&db, u.id, c)?;
    let mut q = db.prepare(&format!(
        "SELECT {MSG_COLS} FROM messages m JOIN users u ON u.id=m.author_id
         WHERE m.channel_id=?2 AND m.id<?3 AND NOT EXISTS(SELECT 1 FROM hidden h WHERE h.message_id=m.id AND h.user_id=?1)
         ORDER BY m.id DESC LIMIT ?4"))?;
    let mut rows = q.query_map(params![u.id, c, p.before.unwrap_or(i64::MAX), p.limit.unwrap_or(50).clamp(1, 200)], msg_json)?.collect::<Result<Vec<_>, _>>()?;
    rows.reverse();
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub struct NewMessage { body: Option<String>, reply_to: Option<i64>, media_id: Option<String>, kind: Option<String>, mode: Option<String>, seconds: Option<i64> }

pub async fn message_create(State(st): State<S>, u: User, Path(c): Path<i64>, Json(b): Json<NewMessage>) -> R {
    if !st.allow(&format!("msg:{}", u.id), 90, 60) { return Err(ApiError::busy()); }
    let body = b.body.unwrap_or_default().trim().to_string();
    if body.chars().count() > MAX_BODY { return Err(ApiError::bad("message too long")); }
    let kind = b.kind.unwrap_or_else(|| if b.media_id.is_some() { "image".into() } else { "text".into() });
    if !["text", "image", "video", "file", "sticker"].contains(&kind.as_str()) { return Err(ApiError::bad("unknown message kind")); }
    if kind == "text" && body.is_empty() { return Err(ApiError::bad("empty message")); }
    let (mut view_once, mut expires) = (0, None);
    match b.mode.as_deref().unwrap_or("saved") {
        "saved" => {}
        "view_once" => { if kind != "image" && kind != "video" { return Err(ApiError::bad("only photos and videos can be view-once")); } view_once = 1; }
        "timed" => expires = Some(now() + b.seconds.unwrap_or(86400).clamp(5, 7 * 86400)),
        _ => return Err(ApiError::bad("unknown mode")),
    }
    let db = st.db();
    channel_group(&db, u.id, c)?;
    if kind == "text" && b.media_id.is_some() { return Err(ApiError::bad("text messages have no media")); }
    if kind != "text" {
        let mid = b.media_id.as_deref().ok_or_else(|| ApiError::bad("media required"))?;
        let (owner, mkind): (i64, String) = db.query_row("SELECT owner_id,kind FROM media WHERE id=?1", [mid], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|_| ApiError::bad("unknown upload"))?;
        let sticker_ok = kind == "sticker" && db.query_row("SELECT 1 FROM stickers WHERE user_id=?1 AND media_id=?2", params![u.id, mid], |_| Ok(())).is_ok();
        if owner != u.id && !sticker_ok { return Err(ApiError::forbidden("that upload is not yours")); }
        if mkind != kind && !(kind == "sticker" && (mkind == "sticker" || mkind == "image") && sticker_ok) { return Err(ApiError::bad("upload type does not match")); }
    }
    if let Some(r) = b.reply_to {
        let ok: bool = db.query_row("SELECT 1 FROM messages WHERE id=?1 AND channel_id=?2", [r, c], |_| Ok(())).is_ok();
        if !ok { return Err(ApiError::bad("reply target not found")); }
    }
    db.execute("INSERT INTO messages(channel_id,author_id,body,reply_to,expires_at,created_at,kind,media_id,view_once) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![c, u.id, body, b.reply_to, expires, now(), kind, b.media_id, view_once])?;
    let id = db.last_insert_rowid();
    let m = one_message(&db, 0, id)?;
    mark_read(&st, &db, u.id, c, id);
    let cname: String = db.query_row("SELECT name FROM channels WHERE id=?1", [c], |r| r.get(0)).unwrap_or_default();
    drop(db);
    st.emit_channel(c, "message.new", m.clone());
    let text: String = if kind == "text" { body.chars().take(140).collect() } else {
        let what = match kind.as_str() { "image" => "photo", k => k };
        if body.is_empty() { format!("[{what}]") } else { format!("[{what}] {}", body.chars().take(120).collect::<String>()) }
    };
    crate::push::notify(st.clone(), u.id, crate::push::Note { title: format!("{} · {cname}", u.name), body: text, channel: c });
    Ok(Json(m))
}

#[derive(Deserialize)]
pub struct Edit { body: String }

pub async fn message_edit(State(st): State<S>, u: User, Path(id): Path<i64>, Json(b): Json<Edit>) -> R {
    let body = b.body.trim().to_string();
    if body.is_empty() || body.chars().count() > MAX_BODY { return Err(ApiError::bad("bad message")); }
    let db = st.db();
    let (author, kind, ch): (i64, String, i64) = db.query_row("SELECT author_id,kind,channel_id FROM messages WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(|_| ApiError::missing())?;
    channel_group(&db, u.id, ch)?;
    if author != u.id { return Err(ApiError::forbidden("you can only edit your own messages")); }
    if kind != "text" { return Err(ApiError::bad("only text can be edited")); }
    db.execute("UPDATE messages SET body=?1, edited_at=?2 WHERE id=?3", params![body, now(), id])?;
    let m = one_message(&db, 0, id)?;
    drop(db);
    st.emit_channel(ch, "message.edit", m.clone());
    Ok(Json(m))
}

#[derive(Deserialize)]
pub struct Scope { scope: Option<String> }

/// `scope=everyone` removes your own message for all; `scope=me` (the default) hides any message from you only.
pub async fn message_delete(State(st): State<S>, u: User, Path(id): Path<i64>, Query(s): Query<Scope>) -> R {
    let mut ids = vec![];
    let ch;
    {
        let db = st.db();
        let (author, c, media): (i64, i64, Option<String>) = db.query_row("SELECT author_id,channel_id,media_id FROM messages WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(|_| ApiError::missing())?;
        channel_group(&db, u.id, c)?;
        ch = c;
        if s.scope.as_deref() == Some("everyone") {
            if author != u.id { return Err(ApiError::forbidden("you can only delete your own messages for everyone")); }
            db.execute("DELETE FROM hidden WHERE message_id=?1", [id])?;
            db.execute("DELETE FROM views WHERE message_id=?1", [id])?;
            db.execute("DELETE FROM messages WHERE id=?1", [id])?;
            ids.extend(media);
            st.emit_channel(c, "message.delete", json!({"id": id, "channel_id": c}));
        } else {
            db.execute("INSERT OR IGNORE INTO hidden(user_id,message_id) VALUES(?1,?2)", [u.id, id])?;
            st.emit_user(u.id, "message.delete", json!({"id": id, "channel_id": c}));
        }
    }
    let _ = ch;
    gc_media(&st, ids);
    Ok(Json(json!({"ok": true})))
}

pub async fn channel_clear(State(st): State<S>, u: User, Path(c): Path<i64>) -> R {
    let db = st.db();
    channel_group(&db, u.id, c)?;
    db.execute("INSERT OR IGNORE INTO hidden(user_id,message_id) SELECT ?1,id FROM messages WHERE channel_id=?2", [u.id, c])?;
    st.emit_user(u.id, "channel.cleared", json!({"channel_id": c}));
    Ok(Json(json!({"ok": true})))
}

/// Marks a view-once item as opened by this user and starts its short fetch window.
pub async fn message_open(State(st): State<S>, u: User, Path(id): Path<i64>) -> R {
    let db = st.db();
    let (author, c, vo, expired): (i64, i64, i64, i64) = db.query_row("SELECT author_id,channel_id,view_once,expired FROM messages WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(|_| ApiError::missing())?;
    channel_group(&db, u.id, c)?;
    if vo != 1 || author == u.id { return Err(ApiError::bad("nothing to open")); }
    if expired == 1 { return Err(ApiError(axum::http::StatusCode::GONE, "already gone".into())); }
    let added = db.execute("INSERT OR IGNORE INTO views(message_id,user_id,opened_at) VALUES(?1,?2,?3)", params![id, u.id, now()])?;
    if added == 0 { return Err(ApiError(axum::http::StatusCode::CONFLICT, "you already opened this".into())); }
    mark_read(&st, &db, u.id, c, id);
    drop(db);
    st.emit_user(u.id, "message.viewed", json!({"id": id, "channel_id": c}));
    Ok(Json(json!({"seconds": OPEN_WINDOW})))
}

// ---------- read receipts (opt-in, and only moved by acting: sending a message or opening a view-once item)

/// Moves this user's read marker in the channel up to `upto`, and tells the other people who also opted in.
fn mark_read(st: &AppState, db: &Connection, user: i64, channel: i64, upto: i64) {
    let on: i64 = db.query_row("SELECT read_receipts FROM users WHERE id=?1", [user], |r| r.get(0)).unwrap_or(0);
    if on != 1 { return; }
    let _ = db.execute("INSERT INTO channel_reads(user_id,channel_id,message_id) VALUES(?1,?2,?3)
        ON CONFLICT(user_id,channel_id) DO UPDATE SET message_id=max(message_id,excluded.message_id)", params![user, channel, upto]);
    let cur: i64 = db.query_row("SELECT message_id FROM channel_reads WHERE user_id=?1 AND channel_id=?2", [user, channel], |r| r.get(0)).unwrap_or(upto);
    let name: String = db.query_row("SELECT name FROM users WHERE id=?1", [user], |r| r.get(0)).unwrap_or_default();
    let peers: Vec<i64> = db.prepare("SELECT u.id FROM channels c JOIN members m ON m.group_id=c.group_id JOIN users u ON u.id=m.user_id WHERE c.id=?1 AND u.read_receipts=1")
        .and_then(|mut q| q.query_map([channel], |r| r.get(0))?.collect()).unwrap_or_default();
    for p in peers { st.emit_user(p, "read.update", json!({"channel_id": channel, "user_id": user, "name": name, "message_id": cur})); }
}

/// Where each opted-in member has read up to. Empty for someone who has not opted in themselves.
pub async fn reads(State(st): State<S>, u: User, Path(c): Path<i64>) -> R {
    let db = st.db();
    channel_group(&db, u.id, c)?;
    let on: i64 = db.query_row("SELECT read_receipts FROM users WHERE id=?1", [u.id], |r| r.get(0))?;
    if on != 1 { return Ok(Json(json!([]))); }
    let mut q = db.prepare("SELECT r.user_id,u.name,r.message_id FROM channel_reads r JOIN users u ON u.id=r.user_id WHERE r.channel_id=?1 AND u.read_receipts=1")?;
    let rows = q.query_map([c], |r| Ok(json!({"user_id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "message_id": r.get::<_, i64>(2)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!(rows)))
}

// ---------- export

#[derive(Deserialize)]
pub struct Fmt { format: Option<String> }

pub async fn export(State(st): State<S>, u: User, Path(c): Path<i64>, Query(f): Query<Fmt>) -> Result<Response, ApiError> {
    let (name, rows) = {
        let db = st.db();
        channel_group(&db, u.id, c)?;
        let name: String = db.query_row("SELECT name FROM channels WHERE id=?1", [c], |r| r.get(0))?;
        let mut q = db.prepare(&format!("SELECT {MSG_COLS} FROM messages m JOIN users u ON u.id=m.author_id
            WHERE m.channel_id=?2 AND m.expired=0 AND NOT EXISTS(SELECT 1 FROM hidden h WHERE h.message_id=m.id AND h.user_id=?1) ORDER BY m.id"))?;
        let rows = q.query_map(params![u.id, c], msg_json)?.collect::<Result<Vec<_>, _>>()?;
        (name, rows)
    };
    let safe: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let (ctype, ext, body) = if f.format.as_deref() == Some("json") {
        ("application/json", "json", serde_json::to_string_pretty(&rows).unwrap())
    } else {
        let mut s = String::new();
        for m in &rows {
            let t = m["created_at"].as_i64().unwrap_or(0);
            let what = match m["kind"].as_str().unwrap_or("text") { "text" => m["body"].as_str().unwrap_or("").to_string(), k => format!("[{k}] {}", m["body"].as_str().unwrap_or("")) };
            s.push_str(&format!("[{}] {}: {}\n", fmt_time(t), m["author"].as_str().unwrap_or("?"), what.trim_end()));
        }
        ("text/plain; charset=utf-8", "txt", s)
    };
    let mut r = body.into_response();
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(ctype));
    r.headers_mut().insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("attachment; filename=\"{safe}.{ext}\"")).unwrap());
    Ok(r)
}

pub fn fmt_time(t: i64) -> String {
    let (days, rem) = (t.div_euclid(86400), t.rem_euclid(86400));
    let (y, m, d) = civil(days);
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}", rem / 3600, rem % 3600 / 60)
}
fn civil(z: i64) -> (i64, i64, i64) {
    let z = z + 719468; let era = z.div_euclid(146097); let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1; let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}
pub fn days_from_date(s: &str) -> Option<i64> {
    let p: Vec<i64> = s.split('-').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    if p.len() != 3 || !(1..=12).contains(&p[1]) || !(1..=31).contains(&p[2]) { return None; }
    let (y, m, d) = (p[0], p[1], p[2]);
    let y = if m <= 2 { y - 1 } else { y }; let era = y.div_euclid(400); let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1; let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

// ---------- search

#[derive(Default, Debug, PartialEq)]
pub struct Query_ { pub terms: Vec<String>, pub from: Option<String>, pub channel: Option<String>, pub has: Option<String>, pub before: Option<i64>, pub after: Option<i64> }

/// `from:name in:channel has:image|video|sticker|file before:2026-11-30 after:2026-01-01 "exact phrase" words`
pub fn parse_query(q: &str) -> Query_ {
    let mut out = Query_::default();
    let mut toks = vec![]; let (mut cur, mut quoted) = (String::new(), false);
    for ch in q.chars() {
        match ch {
            '"' => { quoted = !quoted; cur.push('"'); }
            c if c.is_whitespace() && !quoted => { if !cur.is_empty() { toks.push(std::mem::take(&mut cur)); } }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() { toks.push(cur); }
    for t in toks {
        let lower = t.to_lowercase();
        if let Some(v) = lower.strip_prefix("from:") { out.from = Some(v.trim_matches('"').trim_start_matches('@').to_string()); }
        else if let Some(v) = lower.strip_prefix("in:") { out.channel = Some(v.trim_matches('"').trim_start_matches('#').to_string()); }
        else if let Some(v) = lower.strip_prefix("has:") { out.has = Some(v.trim_matches('"').to_string()); }
        else if let Some(v) = lower.strip_prefix("before:") { out.before = days_from_date(v).map(|d| d * 86400); }
        else if let Some(v) = lower.strip_prefix("after:") { out.after = days_from_date(v).map(|d| (d + 1) * 86400); }
        else { out.terms.push(t); }
    }
    out
}

/// Builds a safe FTS5 expression: every term is quoted (so operators typed by the user are plain text), the last word matches as a prefix.
pub fn fts_expr(terms: &[String]) -> Option<String> {
    let mut parts = vec![];
    for (i, t) in terms.iter().enumerate() {
        let phrase = t.starts_with('"');
        let clean: String = t.trim_matches('"').replace('"', " ");
        let clean = clean.trim();
        if clean.is_empty() { continue; }
        let star = if !phrase && i == terms.len() - 1 { "*" } else { "" };
        parts.push(format!("\"{clean}\"{star}"));
    }
    if parts.is_empty() { None } else { Some(parts.join(" ")) }
}

#[derive(Deserialize)]
pub struct Search { q: String, group: Option<i64> }

pub async fn search(State(st): State<S>, u: User, Query(s): Query<Search>) -> R {
    if !st.allow(&format!("search:{}", u.id), 60, 60) { return Err(ApiError::busy()); }
    let p = parse_query(&s.q);
    let mut sql = format!("SELECT {MSG_COLS}, c.name, g.name, g.id, {} FROM messages m
        JOIN users u ON u.id=m.author_id JOIN channels c ON c.id=m.channel_id JOIN groups g ON g.id=c.group_id
        JOIN members mem ON mem.group_id=g.id AND mem.user_id=?1 ", "{SNIP}");
    let mut args: Vec<Sql> = vec![Sql::Integer(u.id)];
    let snip = match fts_expr(&p.terms) {
        Some(e) => { sql = sql.replace(" FROM messages m", " FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid"); args.push(Sql::Text(e)); "snippet(messages_fts,0,'[',']','…',14)" }
        None => "m.body",
    };
    sql = sql.replace("{SNIP}", snip);
    sql.push_str("WHERE m.expired=0 AND NOT EXISTS(SELECT 1 FROM hidden h WHERE h.message_id=m.id AND h.user_id=?1) ");
    if args.len() > 1 { sql.push_str("AND messages_fts MATCH ?2 "); }
    let mut push = |cond: &str, v: Sql, sql: &mut String| { args.push(v); sql.push_str(&format!("AND {} ", cond.replace('?', &format!("?{}", args.len())))); };
    if let Some(f) = &p.from { push("(lower(u.name)=? OR u.username=?)", Sql::Text(f.clone()), &mut sql); }
    if let Some(c) = &p.channel { push("c.name=?", Sql::Text(c.clone()), &mut sql); }
    if let Some(h) = &p.has { push("m.kind=?", Sql::Text(match h.as_str() { "photo" => "image".into(), o => o.to_string() }), &mut sql); }
    if let Some(b) = p.before { push("m.created_at<?", Sql::Integer(b), &mut sql); }
    if let Some(a) = p.after { push("m.created_at>=?", Sql::Integer(a), &mut sql); }
    if let Some(g) = s.group { push("g.id=?", Sql::Integer(g), &mut sql); }
    sql.push_str("ORDER BY m.id DESC LIMIT 50");
    let db = st.db();
    let mut q = db.prepare(&sql)?;
    let rows = q.query_map(params_from_iter(args.iter()), |r| {
        let mut m = msg_json(r)?;
        m["channel"] = json!(r.get::<_, String>(14)?); m["group"] = json!(r.get::<_, String>(15)?); m["group_id"] = json!(r.get::<_, i64>(16)?);
        m["snippet"] = json!(r.get::<_, String>(17)?);
        Ok(m)
    }).map_err(|e| { eprintln!("search: {e}"); ApiError::bad("bad search") })?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!(rows)))
}

// ---------- background work

pub async fn sweeper(st: S) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(30));
    loop {
        tick.tick().await;
        let mut gone: Vec<String> = vec![];
        {
            let db = st.db();
            // timed messages
            let due: Vec<(i64, i64, Option<String>)> = db.prepare("SELECT id,channel_id,media_id FROM messages WHERE expires_at IS NOT NULL AND expires_at<=?1")
                .and_then(|mut q| q.query_map([now()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect()).unwrap_or_default();
            for (id, c, media) in due {
                let _ = db.execute("DELETE FROM hidden WHERE message_id=?1", [id]);
                let _ = db.execute("DELETE FROM views WHERE message_id=?1", [id]);
                let _ = db.execute("DELETE FROM messages WHERE id=?1", [id]);
                gone.extend(media);
                st.emit_channel(c, "message.delete", json!({"id": id, "channel_id": c}));
            }
            // view-once items every other member has opened and whose window has passed
            let done: Vec<(i64, i64, Option<String>)> = db.prepare(
                "SELECT m.id,m.channel_id,m.media_id FROM messages m JOIN channels c ON c.id=m.channel_id
                 WHERE m.view_once=1 AND m.expired=0 AND m.media_id IS NOT NULL
                   AND (SELECT count(*) FROM members mm WHERE mm.group_id=c.group_id AND mm.user_id<>m.author_id) > 0
                   AND (SELECT count(*) FROM members mm WHERE mm.group_id=c.group_id AND mm.user_id<>m.author_id
                        AND NOT EXISTS(SELECT 1 FROM views v WHERE v.message_id=m.id AND v.user_id=mm.user_id AND v.opened_at<=?1)) = 0")
                .and_then(|mut q| q.query_map([now() - OPEN_WINDOW], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect()).unwrap_or_default();
            for (id, c, media) in done {
                let _ = db.execute("UPDATE messages SET expired=1, media_id=NULL WHERE id=?1", [id]);
                gone.extend(media);
                st.emit_channel(c, "message.expire", json!({"id": id, "channel_id": c}));
            }
            let _ = db.execute("DELETE FROM sessions WHERE last_seen < ?1", [now() - SESSION_DAYS * 86400]);
            let _ = db.execute("DELETE FROM invites WHERE expires_at < ?1", [now() - 86400]);
            // uploads that were never sent
            let stale: Vec<String> = db.prepare("SELECT id FROM media WHERE created_at<?1 AND NOT EXISTS(SELECT 1 FROM messages WHERE media_id=media.id) AND NOT EXISTS(SELECT 1 FROM stickers WHERE media_id=media.id)")
                .and_then(|mut q| q.query_map([now() - 3600], |r| r.get(0))?.collect()).unwrap_or_default();
            gone.extend(stale);
        }
        gc_media(&st, gone);
    }
}

#[allow(dead_code)]
type Unused = HashMap<(), ()>;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_filters_and_terms() {
        let q = parse_query("from:@Alice in:#cats has:photo before:2026-11-30 after:2026-01-01 \"cat food\" tuna");
        assert_eq!(q.from.as_deref(), Some("alice"));
        assert_eq!(q.channel.as_deref(), Some("cats"));
        assert_eq!(q.has.as_deref(), Some("photo"));
        assert_eq!(q.before, Some(days_from_date("2026-11-30").unwrap() * 86400));
        assert_eq!(q.terms, vec!["\"cat food\"", "tuna"]);
    }
    #[test]
    fn fts_quotes_everything() {
        assert_eq!(fts_expr(&["tuna".into(), "OR".into()]).unwrap(), "\"tuna\" \"OR\"*");
        assert_eq!(fts_expr(&["\"a b\"".into()]).unwrap(), "\"a b\"");
        assert_eq!(fts_expr(&["x\"y".into()]).unwrap(), "\"x y\"*");
        assert_eq!(fts_expr(&[]), None);
    }
    #[test]
    fn dates_roundtrip() {
        assert_eq!(fmt_time(days_from_date("2026-11-30").unwrap() * 86400 + 3661), "2026-11-30 01:01");
    }
}
