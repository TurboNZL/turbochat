//! Uploads, authorised serving (with Range support for video), stickers and cleanup of unreferenced files.
use crate::chat::OPEN_WINDOW;
use crate::state::*;
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::json;
use std::path::PathBuf;
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;

pub fn media_path(root: &std::path::Path, id: &str, ext: &str) -> PathBuf { root.join("media").join(&id[..2]).join(format!("{id}.{ext}")) }

fn ext_for(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/jpeg" => "jpg", "image/png" => "png", "image/webp" => "webp", "image/gif" => "gif",
        "video/mp4" => "mp4", "video/webm" => "webm", "video/quicktime" => "mov",
        _ => return None,
    })
}

#[derive(Deserialize)]
pub struct Up { kind: String }

pub async fn upload(State(st): State<S>, u: User, Query(q): Query<Up>, req: Request) -> R {
    if !st.allow(&format!("up:{}", u.id), 60, 60) { return Err(ApiError::busy()); }
    let mime = req.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_lowercase();
    let (ext, max): (&str, u64) = match q.kind.as_str() {
        "image" => (ext_for(&mime).filter(|_| mime.starts_with("image/")).ok_or_else(|| ApiError::bad("unsupported image type"))?, 20 << 20),
        "sticker" => (ext_for(&mime).filter(|_| mime.starts_with("image/")).ok_or_else(|| ApiError::bad("unsupported sticker type"))?, 6 << 20),
        "video" => (ext_for(&mime).filter(|_| mime.starts_with("video/")).ok_or_else(|| ApiError::bad("unsupported video type"))?, 80 << 20),
        "file" => ("bin", 80 << 20),
        _ => return Err(ApiError::bad("unknown kind")),
    };
    let id = id_token(16);
    let path = media_path(&st.cfg.data_dir, &id, ext);
    tokio::fs::create_dir_all(path.parent().unwrap()).await.map_err(|e| { eprintln!("media dir: {e}"); ApiError(StatusCode::INTERNAL_SERVER_ERROR, "cannot store file".into()) })?;
    let mut f = tokio::fs::File::create(&path).await.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "cannot store file".into()))?;
    let (mut size, mut body) = (0u64, req.into_body().into_data_stream());
    use futures_util::StreamExt;
    while let Some(chunk) = body.next().await {
        let chunk = match chunk { Ok(c) => c, Err(_) => { let _ = tokio::fs::remove_file(&path).await; return Err(ApiError::bad("upload interrupted")); } };
        size += chunk.len() as u64;
        if size > max { drop(f); let _ = tokio::fs::remove_file(&path).await; return Err(ApiError(StatusCode::PAYLOAD_TOO_LARGE, "file too large".into())); }
        f.write_all(&chunk).await.map_err(|_| ApiError(StatusCode::INTERNAL_SERVER_ERROR, "cannot store file".into()))?;
    }
    f.flush().await.ok();
    if size == 0 { let _ = tokio::fs::remove_file(&path).await; return Err(ApiError::bad("empty upload")); }
    st.db().execute("INSERT INTO media(id,owner_id,kind,mime,ext,size,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)", params![id, u.id, q.kind, mime, ext, size as i64, now()])?;
    Ok(Json(json!({ "id": id })))
}

pub async fn serve(State(st): State<S>, u: User, Path(id): Path<String>, req: Request) -> Result<Response, ApiError> {
    if id.len() != 32 || !id.chars().all(|c| c.is_ascii_hexdigit()) { return Err(ApiError::missing()); }
    let (kind, ext): (String, String) = {
        let db = st.db();
        let m: (String, String, i64, String) = db.query_row("SELECT kind,ext,owner_id,mime FROM media WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(|_| ApiError::missing())?;
        if m.2 != u.id && !may_view(&db, u.id, &id) { return Err(ApiError::missing()); }
        (m.0, m.1)
    };
    let path = media_path(&st.cfg.data_dir, &id, &ext);
    let mut res = ServeFile::new(path).oneshot(req).await.map_err(|_| ApiError::missing())?.into_response();
    let h = res.headers_mut();
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox"));
    let sensitive = kind != "sticker" && kind != "image" && kind != "video";
    if sensitive { h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment")); }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=86400"));
    if res.status() == StatusCode::NOT_FOUND { return Err(ApiError::missing()); }
    Ok(res)
}

/// A non-owner may fetch media referenced by a visible message in one of their groups; view-once items only in the window after opening.
fn may_view(db: &Connection, user: i64, media: &str) -> bool {
    let mut q = match db.prepare(
        "SELECT m.id,m.view_once,m.author_id FROM messages m JOIN channels c ON c.id=m.channel_id JOIN members mem ON mem.group_id=c.group_id AND mem.user_id=?1
         WHERE m.media_id=?2 AND m.expired=0") { Ok(q) => q, Err(_) => return false };
    let rows: Vec<(i64, i64, i64)> = q.query_map(params![user, media], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map(|i| i.flatten().collect()).unwrap_or_default();
    rows.into_iter().any(|(mid, vo, _)| {
        vo == 0 || db.query_row("SELECT 1 FROM views WHERE message_id=?1 AND user_id=?2 AND opened_at>?3", params![mid, user, now() - OPEN_WINDOW], |_| Ok(())).is_ok()
    })
}

/// Deletes the files (and rows) of media that no message or sticker refers to any more.
pub fn gc_media(st: &AppState, ids: Vec<String>) {
    let db = st.db();
    for id in ids {
        let used: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE media_id=?1) OR EXISTS(SELECT 1 FROM stickers WHERE media_id=?1)", [&id], |r| r.get(0)).unwrap_or(true);
        if used { continue; }
        if let Ok(ext) = db.query_row::<String, _, _>("SELECT ext FROM media WHERE id=?1", [&id], |r| r.get(0)) {
            let _ = std::fs::remove_file(media_path(&st.cfg.data_dir, &id, &ext));
            let _ = db.execute("DELETE FROM media WHERE id=?1", [&id]);
        }
    }
}

// ---------- stickers: images you upload once and send often

pub async fn stickers(State(st): State<S>, u: User) -> R {
    let db = st.db();
    let mut q = db.prepare("SELECT id,name,media_id FROM stickers WHERE user_id=?1 ORDER BY id DESC")?;
    let rows = q.query_map([u.id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?, "media_id": r.get::<_, String>(2)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub struct NewSticker { media_id: String, name: Option<String> }

pub async fn sticker_add(State(st): State<S>, u: User, Json(b): Json<NewSticker>) -> R {
    let db = st.db();
    let kind: String = db.query_row("SELECT kind FROM media WHERE id=?1 AND owner_id=?2", params![b.media_id, u.id], |r| r.get(0)).map_err(|_| ApiError::bad("unknown upload"))?;
    if kind != "sticker" { return Err(ApiError::bad("upload it as a sticker")); }
    let n: i64 = db.query_row("SELECT count(*) FROM stickers WHERE user_id=?1", [u.id], |r| r.get(0))?;
    if n >= 200 { return Err(ApiError::bad("200 stickers is the limit")); }
    let name: String = b.name.unwrap_or_default().chars().filter(|c| !c.is_control()).take(40).collect();
    db.execute("INSERT INTO stickers(user_id,media_id,name) VALUES(?1,?2,?3)", params![u.id, b.media_id, name])?;
    Ok(Json(json!({"id": db.last_insert_rowid()})))
}

#[derive(Deserialize)]
pub struct FromMessage { message_id: i64 }

/// Adds the picture (or GIF) of a message you can see to your own stickers, without copying the file.
pub async fn sticker_from_message(State(st): State<S>, u: User, Json(b): Json<FromMessage>) -> R {
    let db = st.db();
    let (ch, kind, media, vo, expired): (i64, String, Option<String>, i64, i64) = db.query_row(
        "SELECT channel_id,kind,media_id,view_once,expired FROM messages WHERE id=?1", [b.message_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).map_err(|_| ApiError::missing())?;
    channel_group(&db, u.id, ch)?;
    let media = media.ok_or_else(|| ApiError::bad("nothing to save"))?;
    if (kind != "image" && kind != "sticker") || vo == 1 || expired == 1 { return Err(ApiError::bad("only pictures and GIFs that are not view-once can be saved")); }
    if db.query_row("SELECT 1 FROM stickers WHERE user_id=?1 AND media_id=?2", params![u.id, media], |_| Ok(())).is_ok() { return Ok(Json(json!({"ok": true, "already": true}))); }
    let n: i64 = db.query_row("SELECT count(*) FROM stickers WHERE user_id=?1", [u.id], |r| r.get(0))?;
    if n >= 200 { return Err(ApiError::bad("200 stickers is the limit")); }
    db.execute("INSERT INTO stickers(user_id,media_id,name) VALUES(?1,?2,'')", params![u.id, media])?;
    Ok(Json(json!({"ok": true})))
}

pub async fn sticker_delete(State(st): State<S>, u: User, Path(id): Path<i64>) -> R {
    let media: Option<String> = {
        let db = st.db();
        let m = db.query_row("SELECT media_id FROM stickers WHERE id=?1 AND user_id=?2", [id, u.id], |r| r.get(0)).ok();
        db.execute("DELETE FROM stickers WHERE id=?1 AND user_id=?2", [id, u.id])?;
        m
    };
    gc_media(&st, media.into_iter().collect());
    Ok(Json(json!({"ok": true})))
}

#[allow(dead_code)]
fn _unused(_: Body) {}
