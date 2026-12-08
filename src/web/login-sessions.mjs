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
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS playback_preferences (username TEXT PRIMARY KEY, rate REAL NOT NULL, revision INTEGER NOT NULL);`);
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
    return this.db.prepare('SELECT rate, revision FROM playback_preferences WHERE username = ?').get(username);
  }

  savePlaybackRate(username, rate) {
    return this.db.prepare(`INSERT INTO playback_preferences VALUES (?, ?, 1)
      ON CONFLICT(username) DO UPDATE SET rate = excluded.rate, revision = revision + 1
      RETURNING rate, revision`).get(username, rate);
  }

  close() {
    this.db.close();
  }
}
