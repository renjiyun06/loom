import {existsSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

function readDatabase(file, read) {
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file, {readOnly:true});
  try { return read(db); }
  catch (error) {
    // A newly registered session may not have initialized its storage yet.
    if (!error.message.startsWith('no such table:')) throw error;
  } finally { db.close(); }
}

export function recentChats(root, overviewDatabase, ids, preferences, username) {
  const opened = new Map(preferences.prepare('SELECT chat, opened_at FROM chat_visits WHERE username=?')
    .all(username).map(row => [row.chat, row.opened_at]));
  const tasks = new Map();
  readDatabase(overviewDatabase, db => {
    const lastTask = db.prepare(`
      SELECT json_extract(c.result_json,'$.completedAt') AS finished,
             json_extract(a.data,'$.at') AS started
      FROM calls c LEFT JOIN loom_activities a ON a.call_id=c.request_id AND a.item_id='web-call-request'
      WHERE CAST(json_extract(c.request_json,'$.clientKey') AS TEXT)=(SELECT client_key FROM loom_sessions WHERE id=?)
        AND json_extract(c.request_json,'$.action')='ask'
      ORDER BY c.rowid DESC LIMIT 1`);
    for (const id of ids) {
      const row = lastTask.get(id);
      tasks.set(id, Math.max(Date.parse(row?.finished) || 0, Date.parse(row?.started) || 0));
    }
  });
  const sessions = ids.map(id => {
    const dir = id === 'main' ? ['conversation'] : ['chat-sessions', id];
    const row = readDatabase(path.join(root, 'state', ...dir, 'conversation.sqlite'), db => db.prepare(`
      SELECT (SELECT json_extract(data,'$.createdAt') FROM messages ORDER BY sequence DESC LIMIT 1) AS message,
             (SELECT json_extract(data,'$.completedAt') FROM replies ORDER BY rowid DESC LIMIT 1) AS reply`).get());
    const activityAt = Math.max(tasks.get(id) || 0, Date.parse(row?.message) || 0, Date.parse(row?.reply) || 0);
    return {id, activityAt, at:Math.max(opened.get(id) || 0, activityAt)};
  });
  return {sessions:sessions.sort((a,b) => b.at-a.at), limit:chatTabLimit(preferences, username)};
}

export function chatTabLimit(db, username) {
  return db.prepare('SELECT tab_limit FROM chat_tab_preferences WHERE username=?').get(username)?.tab_limit ?? 6;
}
