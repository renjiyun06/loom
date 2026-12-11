import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {root} from '../tools/paths.mjs';

const digest = token => crypto.createHash('sha256').update(token).digest('hex');
export const sessionDatabase = path.join(root, 'state', 'web', 'login-sessions.sqlite');
export const sessionLifetime = 30 * 86400;

export class LoginSessions {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS playback_preferences (username TEXT PRIMARY KEY, rate REAL NOT NULL, revision INTEGER NOT NULL, auto_narrate INTEGER NOT NULL DEFAULT 0, auto_replay INTEGER NOT NULL DEFAULT 1);
        CREATE TABLE IF NOT EXISTS chat_visits (username TEXT NOT NULL, chat TEXT NOT NULL, opened_at INTEGER NOT NULL, PRIMARY KEY(username, chat));
        CREATE TABLE IF NOT EXISTS chat_tab_preferences (username TEXT PRIMARY KEY, tab_limit INTEGER NOT NULL);`);
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('playback_preferences') WHERE name = 'auto_narrate'").get())
        this.db.exec('ALTER TABLE playback_preferences ADD COLUMN auto_narrate INTEGER NOT NULL DEFAULT 0');
      if (!this.db.prepare("SELECT 1 FROM pragma_table_info('playback_preferences') WHERE name = 'auto_replay'").get())
        this.db.exec('ALTER TABLE playback_preferences ADD COLUMN auto_replay INTEGER NOT NULL DEFAULT 1');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  issue(origin) {
    const now = Date.now();
    const token = crypto.randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), origin, now + sessionLifetime * 1000);
    return token;
  }

  expiry(token, origin) {
    return this.db.prepare('SELECT expires FROM sessions WHERE digest = ? AND origin = ? AND expires > ?')
      .get(digest(token), origin, Date.now())?.expires;
  }

  revoke(token, origin) {
    this.db.prepare('DELETE FROM sessions WHERE digest = ? AND origin = ?').run(digest(token), origin);
  }

  playbackPreference(username) {
    const row = this.db.prepare('SELECT rate, revision, auto_narrate AS autoNarrate, auto_replay AS autoReplay FROM playback_preferences WHERE username = ?').get(username);
    return row && {...row, autoNarrate: Boolean(row.autoNarrate), autoReplay: Boolean(row.autoReplay)};
  }

  savePlaybackPreference(username, {rate, autoNarrate, autoReplay}) {
    this.db.prepare(`INSERT INTO playback_preferences(username, rate, auto_narrate, auto_replay, revision)
      VALUES ($username, coalesce($rate, 1), coalesce($sound, 0), coalesce($replay, 1), 1)
      ON CONFLICT(username) DO UPDATE SET rate = coalesce($rate, rate),
        auto_narrate = coalesce($sound, auto_narrate), auto_replay = coalesce($replay, auto_replay), revision = revision + 1`)
      .run({username, rate: rate ?? null, sound: autoNarrate === undefined ? null : Number(autoNarrate),
        replay: autoReplay === undefined ? null : Number(autoReplay)});
    return this.playbackPreference(username);
  }

  close() {
    this.db.close();
  }
}
