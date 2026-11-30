//! One WebSocket per signed-in client; events are filtered by membership.
use crate::state::*;
use axum::{
    extract::{ws::{Message, WebSocket, WebSocketUpgrade}, State},
    response::Response,
};
use tokio::sync::broadcast::error::RecvError;

pub async fn handler(State(st): State<S>, u: User, ws: WebSocketUpgrade) -> Response {
    ws.max_message_size(4096).on_upgrade(move |sock| run(st, u, sock))
}

fn wanted(st: &AppState, u: &User, ev: &Event) -> bool {
    if let Some(user) = ev.user { return user == u.id; }
    let db = st.db();
    if let Some(g) = ev.group { return is_member(&db, u.id, g); }
    if let Some(c) = ev.channel { return channel_group(&db, u.id, c).is_ok(); }
    false
}

async fn run(st: S, u: User, mut sock: WebSocket) {
    *st.online.lock().unwrap_or_else(|e| e.into_inner()).entry(u.id).or_insert(0) += 1;
    pump(&st, &u, &mut sock).await;
    let mut m = st.online.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(n) = m.get_mut(&u.id) { *n = n.saturating_sub(1); if *n == 0 { m.remove(&u.id); } }
}

async fn pump(st: &AppState, u: &User, sock: &mut WebSocket) {
    let mut rx = st.events.subscribe();
    let mut ping = tokio::time::interval(std::time::Duration::from_secs(25));
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(ev) => { if wanted(st, u, &ev) && sock.send(Message::Text(ev.json.into())).await.is_err() { break; } }
                Err(RecvError::Lagged(_)) => { if sock.send(Message::Text(r#"{"type":"resync","data":{}}"#.into())).await.is_err() { break; } }
                Err(RecvError::Closed) => break,
            },
            msg = sock.recv() => match msg { Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break, _ => {} },
            _ = ping.tick() => { if sock.send(Message::Ping(Vec::new().into())).await.is_err() { break; } }
        }
    }
}
