import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {root} from '../tools/paths.mjs';

const digest = token => crypto.createHash('sha256').update(token).digest('hex');
export const deviceDatabase = path.join(root, 'state', 'web', 'trusted-devices.sqlite');
export const inviteLifetime = 20 * 60 * 1000;
const deviceLifetime = 90 * 86400 * 1000;

export class TrustedDevices {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS invitations (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (digest TEXT PRIMARY KEY, origin TEXT NOT NULL, expires INTEGER NOT NULL);`);
  }

  issue(origin) {
    const now = Date.now();
    const invite = crypto.randomBytes(32).toString('base64url');
    this.db.prepare('DELETE FROM invitations WHERE expires <= ?').run(now);
    this.db.prepare('INSERT INTO invitations VALUES (?, ?, ?)').run(digest(invite), origin, now + inviteLifetime);
    return invite;
  }

  exchange(invite, origin, token) {
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const consumed = this.db.prepare('DELETE FROM invitations WHERE digest = ? AND origin = ? AND expires > ?')
        .run(digest(invite), origin, now);
      const expires = consumed.changes ? this.remember(token, origin) : undefined;
      this.db.exec('COMMIT');
      return expires;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  remember(token, origin) {
    const now = Date.now();
    const expires = now + deviceLifetime;
    this.db.prepare('DELETE FROM devices WHERE expires <= ?').run(now);
    this.db.prepare('INSERT INTO devices VALUES (?, ?, ?)').run(digest(token), origin, expires);
    return expires;
  }

  expiry(token, origin) {
    return this.db.prepare('SELECT expires FROM devices WHERE digest = ? AND origin = ? AND expires > ?')
      .get(digest(token), origin, Date.now())?.expires;
  }

  revoke(token, origin) {
    this.db.prepare('DELETE FROM devices WHERE digest = ? AND origin = ?').run(digest(token), origin);
  }

  close() {
    this.db.close();
  }
}
