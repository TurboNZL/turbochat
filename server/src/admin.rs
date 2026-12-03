//! Admin panel API (list, promote, delete accounts), the `admin` command line, and per-user settings.
use crate::media::gc_media;
use crate::state::*;
use axum::extract::{Path, State};
use axum::Json;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::json;

fn need_admin(u: &User) -> Result<(), ApiError> {
    if u.is_admin { Ok(()) } else { Err(ApiError::forbidden("admins only")) }
}

pub async fn users(State(st): State<S>, u: User) -> R {
    need_admin(&u)?;
    let db = st.db();
    let mut q = db.prepare(
        "SELECT id,name,username,is_admin,created_at,
           (SELECT count(*) FROM members m WHERE m.user_id=users.id),
           (SELECT count(*) FROM messages g WHERE g.author_id=users.id),
           (SELECT max(last_seen) FROM sessions s WHERE s.user_id=users.id)
         FROM users ORDER BY id")?;
    let rows = q.query_map([], |r| Ok(json!({
        "id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "username": r.get::<_, Option<String>>(2)?, "admin": r.get::<_, i64>(3)? == 1,
        "created_at": r.get::<_, i64>(4)?, "groups": r.get::<_, i64>(5)?, "messages": r.get::<_, i64>(6)?, "last_seen": r.get::<_, Option<i64>>(7)?,
    })))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub struct AdminFlag { admin: bool }

fn admin_count(db: &Connection) -> i64 { db.query_row("SELECT count(*) FROM users WHERE is_admin=1", [], |r| r.get(0)).unwrap_or(0) }

pub async fn set_admin(State(st): State<S>, u: User, Path(id): Path<i64>, Json(b): Json<AdminFlag>) -> R {
    need_admin(&u)?;
    let db = st.db();
    if !b.admin && id == u.id && admin_count(&db) <= 1 { return Err(ApiError::bad("there must be at least one admin")); }
    let n = db.execute("UPDATE users SET is_admin=?1 WHERE id=?2", params![b.admin as i64, id])?;
    if n == 0 { return Err(ApiError::missing()); }
    Ok(Json(json!({"ok": true})))
}

/// Removes an account and everything it owns: its messages, uploads and stickers go; groups it created pass to the
/// longest-standing other member, or are deleted when nobody else is in them.
pub async fn delete_user(State(st): State<S>, u: User, Path(id): Path<i64>) -> R {
    need_admin(&u)?;
    if id == u.id { return Err(ApiError::bad("you cannot delete your own account here")); }
    let mut media: Vec<String> = vec![];
    {
        let mut db = st.db();
        let target_admin: bool = db.query_row("SELECT is_admin FROM users WHERE id=?1", [id], |r| r.get::<_, i64>(0)).map_err(|_| ApiError::missing())? == 1;
        if target_admin && admin_count(&db) <= 1 { return Err(ApiError::bad("there must be at least one admin")); }
        let tx = db.transaction()?;
        let groups: Vec<i64> = tx.prepare("SELECT group_id FROM members WHERE user_id=?1")?.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let owned: Vec<i64> = tx.prepare("SELECT id FROM groups WHERE owner_id=?1")?.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        let mut gone_groups = vec![];
        for g in &owned {
            let heir: Option<i64> = tx.query_row("SELECT user_id FROM members WHERE group_id=?1 AND user_id<>?2 ORDER BY rowid LIMIT 1", [g, &id], |r| r.get(0)).ok();
            match heir {
                Some(h) => { tx.execute("UPDATE groups SET owner_id=?1 WHERE id=?2", [h, *g])?; }
                None => {
                    media.extend(tx.prepare("SELECT m.media_id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1 AND m.media_id IS NOT NULL")?.query_map([g], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?);
                    tx.execute("DELETE FROM hidden WHERE message_id IN (SELECT m.id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1)", [g])?;
                    tx.execute("DELETE FROM views WHERE message_id IN (SELECT m.id FROM messages m JOIN channels c ON c.id=m.channel_id WHERE c.group_id=?1)", [g])?;
                    tx.execute("DELETE FROM groups WHERE id=?1", [g])?;
                    gone_groups.push(*g);
                }
            }
        }
        // their messages, wherever they posted
        let msgs: Vec<(i64, i64)> = tx.prepare("SELECT id,channel_id FROM messages WHERE author_id=?1")?.query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        media.extend(tx.prepare("SELECT media_id FROM messages WHERE author_id=?1 AND media_id IS NOT NULL")?.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?);
        media.extend(tx.prepare("SELECT media_id FROM stickers WHERE user_id=?1")?.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?);
        tx.execute("DELETE FROM hidden WHERE message_id IN (SELECT id FROM messages WHERE author_id=?1)", [id])?;
        tx.execute("DELETE FROM views WHERE message_id IN (SELECT id FROM messages WHERE author_id=?1)", [id])?;
        tx.execute("UPDATE messages SET reply_to=NULL WHERE reply_to IN (SELECT id FROM messages WHERE author_id=?1)", [id])?;
        tx.execute("DELETE FROM messages WHERE author_id=?1", [id])?;
        tx.execute("DELETE FROM views WHERE user_id=?1", [id])?;
        tx.execute("DELETE FROM hidden WHERE user_id=?1", [id])?;
        tx.execute("DELETE FROM invites WHERE created_by=?1", [id])?;
        tx.execute("DELETE FROM media WHERE owner_id=?1 AND id NOT IN (SELECT media_id FROM messages WHERE media_id IS NOT NULL)", [id])?;
        tx.execute("DELETE FROM users WHERE id=?1", [id])?; // sessions, passkeys, stickers, push, memberships, reads cascade
        tx.commit()?;
        for (mid, c) in msgs { st.emit_channel(c, "message.delete", json!({"id": mid, "channel_id": c})); }
        for g in groups { if gone_groups.contains(&g) { st.emit_group(g, "group.gone", json!({"group_id": g})); } else { st.emit_group(g, "group.update", json!({"group_id": g})); } }
    }
    media.sort(); media.dedup();
    gc_media(&st, media);
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct Settings { read_receipts: Option<bool> }

pub async fn my_settings(State(st): State<S>, u: User, Json(b): Json<Settings>) -> R {
    let db = st.db();
    if let Some(v) = b.read_receipts {
        db.execute("UPDATE users SET read_receipts=?1 WHERE id=?2", params![v as i64, u.id])?;
        if !v { db.execute("DELETE FROM channel_reads WHERE user_id=?1", [u.id])?; }
        let gs: Vec<i64> = db.prepare("SELECT group_id FROM members WHERE user_id=?1")?.query_map([u.id], |r| r.get(0))?.collect::<Result<_, _>>()?;
        drop(db);
        for g in gs { st.emit_group(g, "group.update", json!({"group_id": g})); }
    }
    Ok(Json(json!({"ok": true})))
}

/// `turbochat-server admin <name> [--remove]`: grant or remove admin by display name or username.
pub fn cli(args: &[String]) -> Result<(), String> {
    let name = args.iter().find(|a| !a.starts_with("--")).ok_or("usage: turbochat-server admin <name> [--remove]")?;
    let remove = args.iter().any(|a| a == "--remove");
    let cfg = crate::config::Config::load()?;
    let db = crate::db::open(&cfg.data_dir)?;
    let n = db.execute("UPDATE users SET is_admin=?1 WHERE lower(name)=lower(?2) OR username=lower(?2)", params![!remove as i64, name]).map_err(|e| e.to_string())?;
    if n == 0 {
        let all: Vec<String> = db.prepare("SELECT name FROM users ORDER BY id").and_then(|mut q| q.query_map([], |r| r.get(0))?.collect()).unwrap_or_default();
        return Err(format!("no account named '{name}'. Accounts: {}", all.join(", ")));
    }
    println!("{name} is {} an admin", if remove { "no longer" } else { "now" });
    Ok(())
}
