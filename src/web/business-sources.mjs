import {statSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const cache = new Map();
const refreshAfter = 30_000;

function stamp(file) {
  const stat = statSync(file, {bigint: true, throwIfNoEntry: false});
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

// No open handle is retained between polls. Observe both the base database and
// its WAL; periodically re-read even if the filesystem coalesced timestamps.
function readSource(file, read) {
  const key = file + '#' + read.name;
  let db;
  try {
    const main = stamp(file);
    if (!main) { cache.delete(key); return null; }
    const version = [main, stamp(file + '-wal'), stamp(file + '-journal')].join('|');
    const now = Date.now();
    const previous = cache.get(key);
    if (previous?.version === version && now - previous.readAt < refreshAfter) return previous.value;
    db = new DatabaseSync(file, {readOnly: true});
    db.exec('BEGIN');
    const value = read(db);
    db.exec('COMMIT');
    if (cache.size >= 128 && !cache.has(key)) cache.delete(cache.keys().next().value);
    cache.set(key, {version, value, readAt: now});
    return value;
  } catch {
    cache.delete(key);
    return null;
  } finally {
    db?.close();
  }
}

function iso(value) {
  if (value == null || value === '') return null;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) ? time.toISOString() : null;
}

function web(db) {
  // Only user items can receive a reply. Look up receipt IDs first, so only
  // outstanding items and proactive assistant entries require JSON decoding.
  const {pending} = db.prepare(`SELECT count(*) AS pending FROM messages m
    WHERE NOT EXISTS (SELECT 1 FROM replies r WHERE r.id=m.id)
    AND coalesce(json_extract(m.data,'$.role'),'user')='user'`).get();
  const {completed} = db.prepare('SELECT count(*) AS completed FROM replies').get();
  const last = db.prepare(`SELECT json_extract(data,'$.createdAt') AS time FROM messages
    WHERE coalesce(json_extract(data,'$.role'),'user')='user' ORDER BY sequence DESC LIMIT 1`).get();
  return {total: completed + pending, pending, latestAt: iso(last?.time)};
}

function mail(db) {
  const row = db.prepare(`SELECT count(*) AS total, max(sent_at) AS time FROM mail_messages
    WHERE direction='incoming'`).get();
  // A surviving 'sending' task has an uncertain SMTP outcome. Only the
  // following phases are automatically taken up by the mail worker.
  const {pending} = db.prepare(`SELECT count(*) AS pending FROM mail
    WHERE phase IN ('pending','correcting','ready')`).get();
  return {total: row.total, pending, latestAt: iso(row.time)};
}

function weixin(db) {
  const row = db.prepare(`SELECT count(*) AS total, max(created_ms) AS time,
    count(*) FILTER (WHERE phase IN ('pending','answering','reply_ready','preparing_reply','sending')) AS pending
    FROM messages`).get();
  return {total: row.total, pending: row.pending, latestAt: iso(row.time)};
}

function channel(value) {
  return value ? {ready: true, ...value} : {ready: false, total: null, pending: null, latestAt: null};
}

export function readBusinessSources(root) {
  const state = path.resolve(root, 'state');
  const conversationFile = path.join(state, 'conversation', 'conversation.sqlite');
  const channels = {
    web: channel(readSource(conversationFile, web)),
    mail: channel(readSource(path.join(state, 'mail', 'mail.sqlite'), mail)),
    weixin: channel(readSource(path.join(state, 'weixin', 'weixin.sqlite'), weixin)),
  };
  return {channels};
}
