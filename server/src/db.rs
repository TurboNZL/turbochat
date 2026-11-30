use rusqlite::Connection;
use std::path::Path;

const LATEST: i64 = 1;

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
        assert_eq!(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        drop(c);
        let _ = std::fs::remove_dir_all(dir);
    }
}
