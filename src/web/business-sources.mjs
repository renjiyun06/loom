import {statSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const cache = new Map();
const refreshAfter = 30_000;
const sampleSize = 3;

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

function history(db) {
  return db.prepare('SELECT project_id AS id, count(*) AS count FROM message_projects GROUP BY project_id').all();
}

function materials(db) {
  const rows = db.prepare('SELECT project_id AS id, count(*) AS count FROM project_materials GROUP BY project_id').all();
  const samples = db.prepare(`SELECT substr(json_extract(data,'$.name'),1,180) AS name
    FROM project_materials WHERE project_id=? ORDER BY file LIMIT ?`);
  return rows.map(row => ({...row, names: samples.all(row.id, sampleSize).map(item => item.name).filter(Boolean)}));
}

function attachments(db) {
  // The project object includes the files attached to attributed web messages
  // in addition to explicitly registered project materials.
  const rows = db.prepare(`WITH ranked AS (
    SELECT p.project_id AS id, a.id AS attachmentId,
      count(*) OVER (PARTITION BY p.project_id) AS count,
      row_number() OVER (PARTITION BY p.project_id ORDER BY m.sequence, ids.key) AS position
    FROM attachments a JOIN messages m ON m.id=a.message_id
    JOIN message_projects p ON p.message_id=m.id
    JOIN json_each(m.data,'$.attachmentIds') ids ON ids.value=a.id
  ) SELECT ranked.id, ranked.count, substr(json_extract(a.data,'$.name'),1,180) AS name
    FROM ranked JOIN attachments a ON a.id=ranked.attachmentId
    WHERE position<=? ORDER BY ranked.id, position`).all(sampleSize);
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.id)) groups.set(row.id, {id: row.id, count: row.count, names: []});
    if (row.name) groups.get(row.id).names.push(row.name);
  }
  return [...groups.values()];
}

function snapshots(db) {
  return db.prepare(`SELECT project_id AS id, substr(json_extract(data,'$.projectName'),1,180) AS projectName,
    json_extract(data,'$.generatedAt') AS generatedAt,
    json_extract(data,'$.turnCount') AS turnCount, json_extract(data,'$.firstSequence') AS firstSequence,
    json_extract(data,'$.lastSequence') AS lastSequence FROM snapshots`).all();
}

function indexById(rows) {
  return new Map((rows ?? []).map(row => [row.id, row]));
}

export function readBusinessSources(root) {
  const state = path.resolve(root, 'state');
  const conversationFile = path.join(state, 'conversation', 'conversation.sqlite');
  const channels = {
    web: channel(readSource(conversationFile, web)),
    mail: channel(readSource(path.join(state, 'mail', 'mail.sqlite'), mail)),
    weixin: channel(readSource(path.join(state, 'weixin', 'weixin.sqlite'), weixin)),
  };
  const messageRows = readSource(conversationFile, history);
  const attachmentRows = readSource(conversationFile, attachments);
  const materialRows = readSource(path.join(state, 'project-materials', 'materials.sqlite'), materials);
  const snapshotRows = readSource(path.join(state, 'project-snapshots', 'snapshots.sqlite'), snapshots);
  const messages = indexById(messageRows);
  const files = indexById(materialRows);
  const attached = indexById(attachmentRows);
  const saved = indexById(snapshotRows);
  const ids = new Set([...messages.keys(), ...files.keys(), ...attached.keys(), ...saved.keys()]);
  const projects = [...ids].sort().map(id => {
    const registeredMaterialCount = materialRows ? files.get(id)?.count ?? 0 : null;
    const attachmentCount = attachmentRows ? attached.get(id)?.count ?? 0 : null;
    const entry = saved.get(id);
    return {
      id, messageCount: messageRows ? messages.get(id)?.count ?? 0 : null,
      registeredMaterialCount, attachmentCount,
      materialCount: registeredMaterialCount != null && attachmentCount != null ? registeredMaterialCount + attachmentCount : null,
      materialNames: [...(files.get(id)?.names ?? []), ...(attached.get(id)?.names ?? [])].slice(0, sampleSize),
      snapshot: entry ? {projectName: entry.projectName, generatedAt: iso(entry.generatedAt), turnCount: entry.turnCount,
        firstSequence: entry.firstSequence, lastSequence: entry.lastSequence} : null,
    };
  });
  return {channels, archives: {historyReady: messageRows !== null, attachmentsReady: attachmentRows !== null,
    materialsReady: materialRows !== null, snapshotsReady: snapshotRows !== null, projects}};
}
