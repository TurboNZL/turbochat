//! GIF search (Giphy) through the server, so the browser never talks to the provider, and import into the media store
//! so a sent GIF is an ordinary saved photo. The API key is kept in the database and set by an admin.
use crate::media::media_path;
use crate::state::*;
use axum::{extract::{Query, State}, Json};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::process::Command;

fn key(db: &Connection) -> Option<String> {
    db.query_row("SELECT value FROM settings WHERE key='giphy_key'", [], |r| r.get(0)).ok().filter(|k: &String| !k.is_empty())
}

pub async fn status(State(st): State<S>, _u: User) -> R { Ok(Json(json!({"enabled": key(&st.db()).is_some()}))) }

#[derive(Deserialize)]
pub struct KeyBody { key: String }

pub async fn set_key(State(st): State<S>, u: User, Json(b): Json<KeyBody>) -> R {
    if !u.is_admin { return Err(ApiError::forbidden("admins only")); }
    let k = b.key.trim();
    if k.len() > 100 || !k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { return Err(ApiError::bad("that does not look like an API key")); }
    let db = st.db();
    if k.is_empty() { db.execute("DELETE FROM settings WHERE key='giphy_key'", [])?; }
    else { db.execute("INSERT INTO settings(key,value) VALUES('giphy_key',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k])?; }
    Ok(Json(json!({"enabled": !k.is_empty()})))
}

async fn curl_text(url: &str) -> Result<String, ApiError> {
    let out = Command::new("curl").args(["-sS", "--proto", "=https", "--max-time", "10", "--max-filesize", "2000000", url]).output().await
        .map_err(|_| ApiError::bad("GIF search is unavailable (curl is missing)"))?;
    if !out.status.success() { return Err(ApiError::bad("GIF search could not be reached")); }
    String::from_utf8(out.stdout).map_err(|_| ApiError::bad("unexpected reply"))
}

#[derive(Deserialize)]
pub struct Q { q: Option<String>, offset: Option<u32> }

pub async fn search(State(st): State<S>, u: User, Query(p): Query<Q>) -> R {
    if !st.allow(&format!("gif:{}", u.id), 40, 60) { return Err(ApiError::busy()); }
    let k = key(&st.db()).ok_or_else(|| ApiError::bad("GIFs are not set up. An admin can add a Giphy API key."))?;
    let q = p.q.unwrap_or_default();
    let enc = |s: &str| s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect::<String>();
    let url = if q.trim().is_empty() { format!("https://api.giphy.com/v1/gifs/trending?api_key={k}&limit=24&offset={}&rating=pg-13", p.offset.unwrap_or(0)) }
        else { format!("https://api.giphy.com/v1/gifs/search?api_key={k}&q={}&limit=24&offset={}&rating=pg-13", enc(q.trim()), p.offset.unwrap_or(0)) };
    let v: Value = serde_json::from_str(&curl_text(&url).await?).map_err(|_| ApiError::bad("unexpected reply from the GIF service"))?;
    let rows: Vec<Value> = v["data"].as_array().cloned().unwrap_or_default().iter().filter_map(|g| {
        let img = |n: &str| g["images"][n]["url"].as_str().map(str::to_string);
        Some(json!({"id": g["id"].as_str()?, "title": g["title"].as_str().unwrap_or(""),
            "preview": img("fixed_width_small").or_else(|| img("fixed_width"))?, "url": img("fixed_height").or_else(|| img("original"))?,
            "w": g["images"]["fixed_width_small"]["width"].as_str().and_then(|s| s.parse::<u32>().ok()).unwrap_or(100),
            "h": g["images"]["fixed_width_small"]["height"].as_str().and_then(|s| s.parse::<u32>().ok()).unwrap_or(100)}))
    }).collect();
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub struct Import { url: String }

/// Downloads a GIF chosen from the search and stores it as this user's upload.
pub async fn import(State(st): State<S>, u: User, Json(b): Json<Import>) -> R {
    if !st.allow(&format!("gifimp:{}", u.id), 30, 60) { return Err(ApiError::busy()); }
    let host = b.url.strip_prefix("https://").and_then(|r| r.split('/').next()).unwrap_or("");
    let ok_host = host == "giphy.com" || host.ends_with(".giphy.com");
    if !ok_host || host.contains('@') || host.contains(':') || b.url.len() > 400 || b.url.chars().any(|c| c.is_whitespace() || c.is_control()) { return Err(ApiError::bad("that GIF address is not allowed")); }
    let id = id_token(16);
    let path = media_path(&st.cfg.data_dir, &id, "gif");
    tokio::fs::create_dir_all(path.parent().unwrap()).await.map_err(|_| ApiError::bad("cannot store file"))?;
    let out = Command::new("curl").args(["-sS", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "0", "--max-time", "20", "--max-filesize", "15000000", "-o"]).arg(&path).arg(&b.url).output().await
        .map_err(|_| ApiError::bad("cannot download (curl is missing)"))?;
    let size = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
    let magic = tokio::fs::read(&path).await.map(|d| d.starts_with(b"GIF8")).unwrap_or(false);
    if !out.status.success() || size == 0 || !magic { let _ = tokio::fs::remove_file(&path).await; return Err(ApiError::bad("could not download that GIF")); }
    st.db().execute("INSERT INTO media(id,owner_id,kind,mime,ext,size,created_at) VALUES(?1,?2,'image','image/gif','gif',?3,?4)", params![id, u.id, size as i64, now()])?;
    Ok(Json(json!({"id": id})))
}
