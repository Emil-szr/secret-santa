import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(path);
  sql.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  sql.exec(
    'CREATE TABLE IF NOT EXISTS users ('+
    ' id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT, avatar TEXT,'+
    ' phone TEXT NOT NULL DEFAULT \x27\x27, address TEXT NOT NULL DEFAULT \x27\x27,'+
    ' verified_at INTEGER, revoked_at INTEGER);'+
    'CREATE TABLE IF NOT EXISTS sessions ('+
    ' key TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS auth_tokens ('+
    ' key TEXT PRIMARY KEY, purpose TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS auth_tokens_user ON auth_tokens(user_id,purpose);'+
    'CREATE TABLE IF NOT EXISTS rooms ('+
    ' id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id),'+
    ' budget INTEGER NOT NULL, draw_at INTEGER NOT NULL, delivery_at INTEGER NOT NULL,'+
    ' status TEXT NOT NULL DEFAULT \x27scheduled\x27, code TEXT NOT NULL UNIQUE, invite TEXT NOT NULL UNIQUE,'+
    ' created_at INTEGER NOT NULL, draw_error TEXT, revealed_at INTEGER);'+
    'CREATE TABLE IF NOT EXISTS room_events ('+
    ' room_id TEXT NOT NULL REFERENCES rooms(id), kind TEXT NOT NULL, occurred_at INTEGER NOT NULL,'+
    ' detail TEXT, PRIMARY KEY(room_id,kind));'+
    'CREATE TABLE IF NOT EXISTS members ('+
    ' room_id TEXT NOT NULL REFERENCES rooms(id), user_id INTEGER NOT NULL REFERENCES users(id),'+
    ' joined_at INTEGER NOT NULL, avoid TEXT NOT NULL DEFAULT \x27\x27, PRIMARY KEY(room_id,user_id));'+
    'CREATE INDEX IF NOT EXISTS members_by_user ON members(user_id,room_id);'+
    'CREATE TABLE IF NOT EXISTS wishes ('+
    ' id TEXT PRIMARY KEY, room_id TEXT NOT NULL, user_id INTEGER NOT NULL,'+
    ' position INTEGER NOT NULL, title TEXT NOT NULL, comment TEXT NOT NULL, url TEXT NOT NULL,'+
    ' FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id) ON DELETE CASCADE);'+
    'CREATE INDEX IF NOT EXISTS wishes_by_user ON wishes(room_id,user_id,position);'+
    'CREATE TABLE IF NOT EXISTS exclusions ('+
    ' room_id TEXT NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY(room_id,a,b),'+
    ' FOREIGN KEY(room_id,a) REFERENCES members(room_id,user_id) ON DELETE CASCADE,'+
    ' FOREIGN KEY(room_id,b) REFERENCES members(room_id,user_id) ON DELETE CASCADE);'+
    'CREATE TABLE IF NOT EXISTS assignments ('+
    ' room_id TEXT NOT NULL, giver INTEGER NOT NULL, recipient INTEGER NOT NULL,'+
    ' bought INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0,'+
    ' PRIMARY KEY(room_id,giver), UNIQUE(room_id,recipient), CHECK(giver<>recipient),'+
    ' FOREIGN KEY(room_id,giver) REFERENCES members(room_id,user_id),'+
    ' FOREIGN KEY(room_id,recipient) REFERENCES members(room_id,user_id));'+
    'CREATE TABLE IF NOT EXISTS messages ('+
    ' id TEXT PRIMARY KEY, room_id TEXT NOT NULL, giver INTEGER NOT NULL, sender INTEGER NOT NULL REFERENCES users(id),'+
    ' text TEXT NOT NULL, created_at INTEGER NOT NULL,'+
    ' FOREIGN KEY(room_id,giver) REFERENCES assignments(room_id,giver));'+
    'CREATE INDEX IF NOT EXISTS messages_by_thread ON messages(room_id,giver,created_at);'+
    'CREATE TABLE IF NOT EXISTS votes ('+
    ' room_id TEXT NOT NULL, user_id INTEGER NOT NULL, agree INTEGER NOT NULL,'+
    ' PRIMARY KEY(room_id,user_id), FOREIGN KEY(room_id,user_id) REFERENCES members(room_id,user_id));'+
    'CREATE TABLE IF NOT EXISTS notifications ('+
    ' id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),'+
    ' title TEXT NOT NULL, body TEXT NOT NULL, href TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER);'+
    'CREATE INDEX IF NOT EXISTS notifications_by_user ON notifications(user_id,created_at);'+
    'CREATE TABLE IF NOT EXISTS mail ('+
    ' id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, user_id INTEGER REFERENCES users(id),'+
    ' to_email TEXT NOT NULL, subject TEXT NOT NULL, text TEXT NOT NULL, url TEXT NOT NULL,'+
    ' created_at INTEGER NOT NULL, retry_at INTEGER NOT NULL, sent_at INTEGER);'+
    'CREATE INDEX IF NOT EXISTS mail_due ON mail(sent_at,retry_at);'
  );
  const userColumns = new Set(sql.prepare('PRAGMA table_info(users)').all().map(column => column.name));
  if (!userColumns.has('phone')) {
    sql.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  }
  if (!userColumns.has('address')) {
    sql.exec("ALTER TABLE users ADD COLUMN address TEXT NOT NULL DEFAULT ''");
  }
  return {
    sql,
    get: (query, ...values) => sql.prepare(query).get(...values),
    all: (query, ...values) => sql.prepare(query).all(...values),
    run: (query, ...values) => sql.prepare(query).run(...values),
    transaction(action) {
      sql.exec('BEGIN IMMEDIATE');
      try {
        const result = action();
        sql.exec('COMMIT');
        return result;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => sql.close(),
  };
}
