//! Web Push: VAPID (RFC 8292) and message encryption (RFC 8291, aes128gcm). Sent with curl, so no TLS stack is built in.
//! Subscription endpoints are user supplied URLs the server will call, so they are limited to the known push services.
use crate::state::*;
use aes_gcm::{aead::Aead, Aes128Gcm, KeyInit, Nonce};
use axum::{extract::State, Json};
use hkdf::Hkdf;
use p256::{
    ecdh::diffie_hellman,
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::sec1::ToEncodedPoint,
    PublicKey, SecretKey,
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use sha2::Sha256;
use std::{io::Write, process::{Command, Stdio}};

pub fn b64u(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut o = String::new();
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        o.push(T[(n >> 18) as usize & 63] as char);
        o.push(T[(n >> 12) as usize & 63] as char);
        if c.len() > 1 { o.push(T[(n >> 6) as usize & 63] as char); }
        if c.len() > 2 { o.push(T[n as usize & 63] as char); }
    }
    o
}
pub fn unb64u(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut buf, mut bits) = (Vec::new(), 0u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'-' | b'+' => 62, b'_' | b'/' => 63, _ => return None } as u32;
        buf = (buf << 6) | v; bits += 6;
        if bits >= 8 { out.push((buf >> (bits - 8)) as u8); bits -= 8; }
    }
    Some(out)
}

/// The VAPID key pair lives in the data folder so subscriptions survive restarts.
pub fn load_or_create_key(dir: &std::path::Path) -> SecretKey {
    let path = dir.join("vapid.key");
    if let Ok(h) = std::fs::read_to_string(&path) {
        if let Some(k) = unhex(h.trim()).and_then(|b| SecretKey::from_slice(&b).ok()) { return k; }
    }
    loop {
        let hex = id_token(32);
        if let Some(k) = unhex(&hex).and_then(|b| SecretKey::from_slice(&b).ok()) {
            let _ = crate::config::write_private(&path, &hex, 0o600);
            return k;
        }
    }
}
fn unhex(s: &str) -> Option<Vec<u8>> { (0..s.len() / 2).map(|i| u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()).collect() }

pub fn public_b64(k: &SecretKey) -> String { b64u(k.public_key().to_encoded_point(false).as_bytes()) }

/// RFC 8291 section 3: encrypt one message for a subscription. `as_secret` and `salt` are random per message.
pub fn encrypt(ua_public: &[u8], auth: &[u8], plaintext: &[u8], as_secret: &SecretKey, salt: &[u8; 16]) -> Result<Vec<u8>, String> {
    let ua = PublicKey::from_sec1_bytes(ua_public).map_err(|_| "bad subscription key")?;
    let as_pub = as_secret.public_key().to_encoded_point(false);
    let shared = diffie_hellman(as_secret.to_nonzero_scalar(), ua.as_affine());
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public); key_info.extend_from_slice(as_pub.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth), shared.raw_secret_bytes()).expand(&key_info, &mut ikm).map_err(|_| "hkdf")?;
    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|_| "hkdf")?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|_| "hkdf")?;
    let mut padded = plaintext.to_vec(); padded.push(2); // single, final record
    let ct = Aes128Gcm::new_from_slice(&cek).unwrap().encrypt(Nonce::from_slice(&nonce), padded.as_slice()).map_err(|_| "encrypt")?;
    let mut body = salt.to_vec();
    body.extend_from_slice(&4096u32.to_be_bytes()); body.push(65); body.extend_from_slice(as_pub.as_bytes()); body.extend_from_slice(&ct);
    Ok(body)
}

/// RFC 8292: a short-lived ES256 token naming the push service and who is sending.
pub fn vapid_jwt(key: &SecretKey, endpoint: &str, subject: &str) -> Result<String, String> {
    let u = url::Url::parse(endpoint).map_err(|_| "bad endpoint")?;
    let aud = format!("{}://{}", u.scheme(), u.host_str().ok_or("bad endpoint")?) + &u.port().map(|p| format!(":{p}")).unwrap_or_default();
    let head = b64u(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = b64u(json!({ "aud": aud, "exp": now() + 12 * 3600, "sub": subject }).to_string().as_bytes());
    let msg = format!("{head}.{claims}");
    let sig: Signature = SigningKey::from(key).sign(msg.as_bytes());
    Ok(format!("{msg}.{}", b64u(&sig.to_bytes())))
}

fn insecure_ok() -> bool { std::env::var_os("TURBOCHAT_PUSH_ALLOW_INSECURE").is_some() }

/// Only real push services (or loopback in tests) may be called.
pub fn endpoint_allowed(endpoint: &str) -> bool {
    let Ok(u) = url::Url::parse(endpoint) else { return false };
    let host = u.host_str().unwrap_or("");
    if insecure_ok() && matches!(host, "127.0.0.1" | "localhost") { return true; }
    u.scheme() == "https" && u.port().is_none() && u.username().is_empty() &&
        ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"].iter().any(|s| host == *s || host.ends_with(&format!(".{s}")))
}

// ---------- HTTP endpoints

pub async fn public_key(State(st): State<S>, _u: User) -> crate::state::R {
    Ok(Json(json!({ "key": public_b64(&st.vapid) })))
}

#[derive(Deserialize)]
pub struct Keys { p256dh: String, auth: String }
#[derive(Deserialize)]
pub struct Sub { endpoint: String, keys: Keys }

pub async fn subscribe(State(st): State<S>, u: User, Json(b): Json<Sub>) -> crate::state::R {
    if !endpoint_allowed(&b.endpoint) || b.endpoint.len() > 1000 { return Err(ApiError::bad("that is not a push service address")); }
    if unb64u(&b.keys.p256dh).map(|k| k.len()) != Some(65) || unb64u(&b.keys.auth).map(|k| k.len() < 16).unwrap_or(true) { return Err(ApiError::bad("bad subscription keys")); }
    let db = st.db();
    let n: i64 = db.query_row("SELECT count(*) FROM push_subs WHERE user_id=?1", [u.id], |r| r.get(0))?;
    if n >= 20 { return Err(ApiError::bad("too many devices")); }
    db.execute("INSERT INTO push_subs(user_id,endpoint,p256dh,auth,created_at) VALUES(?1,?2,?3,?4,?5)
                ON CONFLICT(endpoint) DO UPDATE SET user_id=?1, p256dh=?3, auth=?4", params![u.id, b.endpoint, b.keys.p256dh, b.keys.auth, now()])?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct Unsub { endpoint: String }

pub async fn unsubscribe(State(st): State<S>, u: User, Json(b): Json<Unsub>) -> crate::state::R {
    st.db().execute("DELETE FROM push_subs WHERE user_id=?1 AND endpoint=?2", params![u.id, b.endpoint])?;
    Ok(Json(json!({ "ok": true })))
}

// ---------- sending

pub struct Note { pub title: String, pub body: String, pub channel: i64 }

/// Pushes to every device of the other members who have no live connection (a connected client already shows the message).
pub fn notify(st: S, author: i64, note: Note) {
    tokio::task::spawn_blocking(move || {
        let subs: Vec<(i64, i64, String, String, String)> = {
            let db = st.db();
            let q = db.prepare("SELECT DISTINCT s.id,s.user_id,s.endpoint,s.p256dh,s.auth FROM push_subs s
                JOIN members m ON m.user_id=s.user_id JOIN channels c ON c.group_id=m.group_id WHERE c.id=?1 AND s.user_id<>?2");
            match q.and_then(|mut q| q.query_map(params![note.channel, author], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect()) { Ok(v) => v, Err(_) => return }
        };
        let subject = match &st.cfg.public_url { Some(u) if u.starts_with("https://") => u.clone(), _ => "mailto:admin@example.org".to_string() };
        let payload = json!({ "title": note.title, "body": note.body, "url": format!("/?channel={}", note.channel), "tag": format!("c{}", note.channel) }).to_string();
        for (id, user, endpoint, p256dh, auth) in subs {
            if st.is_online(user) { continue; }
            let (Some(ua), Some(au)) = (unb64u(&p256dh), unb64u(&auth)) else { continue };
            let secret = loop { if let Some(k) = unhex(&id_token(32)).and_then(|b| SecretKey::from_slice(&b).ok()) { break k; } };
            let salt: [u8; 16] = unhex(&id_token(16)).unwrap().try_into().unwrap();
            let Ok(body) = encrypt(&ua, &au, payload.as_bytes(), &secret, &salt) else { continue };
            let Ok(jwt) = vapid_jwt(&st.vapid, &endpoint, &subject) else { continue };
            match post(&endpoint, &jwt, &public_b64(&st.vapid), &body) {
                Ok(404) | Ok(410) => { let _ = st.db().execute("DELETE FROM push_subs WHERE id=?1", [id]); }
                Ok(c) if c >= 400 => eprintln!("push to {} answered {c}", endpoint.split('/').nth(2).unwrap_or("?")),
                Ok(_) => {}
                Err(e) => eprintln!("push failed: {e}"),
            }
        }
    });
}

fn post(endpoint: &str, jwt: &str, key: &str, body: &[u8]) -> Result<u16, String> {
    let mut c = Command::new("curl");
    c.args(["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "10", "--max-redirs", "0", "-X", "POST",
        "-H", "Content-Encoding: aes128gcm", "-H", "Content-Type: application/octet-stream", "-H", "TTL: 86400", "-H", "Urgency: normal",
        "-H", &format!("Authorization: vapid t={jwt}, k={key}"), "--data-binary", "@-"]);
    if !insecure_ok() { c.args(["--proto", "=https"]); }
    let mut child = c.arg(endpoint).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| format!("cannot run curl: {e}"))?;
    child.stdin.take().unwrap().write_all(body).map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    String::from_utf8_lossy(&out.stdout).trim().parse().map_err(|_| String::from_utf8_lossy(&out.stderr).trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc8291_appendix_a_vector() {
        let as_secret = SecretKey::from_slice(&unb64u("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw").unwrap()).unwrap();
        assert_eq!(public_b64(&as_secret), "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let ua = unb64u("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4").unwrap();
        let auth = unb64u("BTBZMqHH6r4Tts7J_aSIgg").unwrap();
        let salt: [u8; 16] = unb64u("DGv6ra1nlYgDCS1FRnbzlw").unwrap().try_into().unwrap();
        let body = encrypt(&ua, &auth, b"When I grow up, I want to be a watermelon", &as_secret, &salt).unwrap();
        assert_eq!(b64u(&body), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
    }
    #[test]
    fn base64url_roundtrip() { for n in 0..20 { let v: Vec<u8> = (0..n).map(|i| (i * 37) as u8).collect(); assert_eq!(unb64u(&b64u(&v)).unwrap(), v); } }
    #[test]
    fn only_push_services_are_allowed() {
        assert!(endpoint_allowed("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(endpoint_allowed("https://web.push.apple.com/QAbc"));
        assert!(endpoint_allowed("https://updates.push.services.mozilla.com/wpush/v2/x"));
        for bad in ["http://fcm.googleapis.com/x", "https://evil.example.org/x", "https://fcm.googleapis.com.evil.org/x", "https://10.0.0.1/x", "https://fcm.googleapis.com@evil.org/x", "https://localhost/x", "http://127.0.0.1:80/x"] { assert!(!endpoint_allowed(bad), "{bad}"); }
    }
    #[test]
    fn jwt_has_three_parts_and_names_the_service() {
        let k = SecretKey::from_slice(&[7u8; 32]).unwrap();
        let j = vapid_jwt(&k, "https://fcm.googleapis.com/fcm/send/abc", "https://chat.example.org").unwrap();
        let p: Vec<&str> = j.split('.').collect(); assert_eq!(p.len(), 3);
        assert!(String::from_utf8(unb64u(p[1]).unwrap()).unwrap().contains("\"aud\":\"https://fcm.googleapis.com\""));
        assert_eq!(unb64u(p[2]).unwrap().len(), 64);
    }
}
