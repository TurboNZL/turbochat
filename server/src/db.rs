use rusqlite::Connection;
use std::path::Path;

const LATEST: i64 = 4;

const V1: &str = "
CREATE TABLE users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, is_owner INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL);
CREATE TABLE groups(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE members(
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  PRIMARY KEY(group_id, user_id));
CREATE TABLE channels(
  id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE messages(
  id INTEGER PRIMARY KEY, channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL,
  reply_to INTEGER, expires_at INTEGER, created_at INTEGER NOT NULL, edited_at INTEGER);
CREATE INDEX messages_channel ON messages(channel_id, id);
-- per-user deletion ('delete for me'); deleting your own message for everyone removes the row
CREATE TABLE hidden(user_id INTEGER NOT NULL, message_id INTEGER NOT NULL, PRIMARY KEY(user_id, message_id));
CREATE VIRTUAL TABLE messages_fts USING fts5(body, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body); END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, body) VALUES('delete', old.id, old.body); END;
CREATE TRIGGER messages_au AFTER UPDATE OF body ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES('delete', old.id, old.body);
  INSERT INTO messages_fts(rowid, body) VALUES (new.id, new.body); END;
";

const V2: &str = "
ALTER TABLE users ADD COLUMN uuid TEXT;
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN totp_secret TEXT;
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX users_username ON users(username) WHERE username IS NOT NULL;
CREATE UNIQUE INDEX users_uuid ON users(uuid);
CREATE TABLE passkeys(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cred_id BLOB NOT NULL UNIQUE, passkey TEXT NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE sessions(
  token_hash BLOB PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
CREATE TABLE invites(
  code TEXT PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL, expires_at INTEGER NOT NULL, max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0);
CREATE TABLE media(
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, ext TEXT NOT NULL,
  size INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE stickers(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL, name TEXT NOT NULL);
CREATE TABLE views(message_id INTEGER NOT NULL, user_id INTEGER NOT NULL, opened_at INTEGER NOT NULL, PRIMARY KEY(message_id, user_id));
ALTER TABLE groups ADD COLUMN owner_id INTEGER;
ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE messages ADD COLUMN media_id TEXT;
ALTER TABLE messages ADD COLUMN view_once INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN expired INTEGER NOT NULL DEFAULT 0;
CREATE INDEX messages_expiry ON messages(expires_at) WHERE expires_at IS NOT NULL;
";

const V3: &str = "
CREATE TABLE push_subs(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL);
";

const V4: &str = "
ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN read_receipts INTEGER NOT NULL DEFAULT 0;
UPDATE users SET is_admin=1 WHERE is_owner=1;
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE channel_reads(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL, PRIMARY KEY(user_id, channel_id));
";

/// Opens the database under `data_dir`, migrating by `user_version`.
/// Refuses a database written by a newer version.
pub fn open(data_dir: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("cannot create {}: {e}", data_dir.display()))?;
    let conn = Connection::open(data_dir.join("turbochat.db")).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;")
        .map_err(|e| e.to_string())?;
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if v > LATEST {
        return Err(format!("database is version {v}, this server only understands up to {LATEST}; update the server"));
    }
    if v < 1 {
        conn.execute_batch(&format!("BEGIN; {V1} PRAGMA user_version=1; COMMIT;")).map_err(|e| e.to_string())?;
    }
    if v < 2 {
        conn.execute_batch(&format!("BEGIN; {V2} PRAGMA user_version=2; COMMIT;")).map_err(|e| e.to_string())?;
    }
    if v < 3 {
        conn.execute_batch(&format!("BEGIN; {V3} PRAGMA user_version=3; COMMIT;")).map_err(|e| e.to_string())?;
    }
    if v < 4 {
        conn.execute_batch(&format!("BEGIN; {V4} PRAGMA user_version=4; COMMIT;")).map_err(|e| e.to_string())?;
    }
    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_and_delete_keep_index_in_step() {
        let dir = std::env::temp_dir().join(format!("tc-db-{}", std::process::id()));
        let c = open(&dir).unwrap();
        c.execute_batch("
          INSERT INTO users(name,created_at) VALUES('a',1);
          INSERT INTO groups(name,created_at) VALUES('g',1);
          INSERT INTO channels(group_id,name,created_at) VALUES(1,'c',1);
          INSERT INTO messages(channel_id,author_id,body,created_at) VALUES(1,1,'hello cat photos',1);").unwrap();
        let hit = |q: &str| -> i64 { c.query_row("SELECT count(*) FROM messages_fts WHERE messages_fts MATCH ?", [q], |r| r.get(0)).unwrap() };
        assert_eq!(hit("cat"), 1);
        c.execute("UPDATE messages SET body='dog' WHERE id=1", []).unwrap();
        assert_eq!((hit("cat"), hit("dog")), (0, 1));
        c.execute("DELETE FROM messages WHERE id=1", []).unwrap();
        assert_eq!(hit("dog"), 0);
        assert_eq!(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 4);
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }
}
