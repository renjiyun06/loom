import {existsSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

// A reply may complete long after newer messages, including another reply in the same chat.
// The receipt insertion order gives each chat an independent resume cursor.
export function readReplyCompletions(root, chats, after = {}) {
  const cursors = {...after}, replies = [];
  let more = false;
  for (const chat of chats) {
    const directory = chat === 'main' ? ['conversation'] : ['chat-sessions', chat];
    const file = path.join(root, 'state', ...directory, 'conversation.sqlite');
    if (!existsSync(file)) { cursors[chat] ??= 0; continue; }
    let db;
    try {
      db = new DatabaseSync(file, {readOnly:true});
      const cursor = after[chat];
      if (cursor === undefined) {
        cursors[chat] = db.prepare('SELECT coalesce(max(rowid),0) AS n FROM replies').get().n;
        continue;
      }
      const rows = db.prepare(`SELECT rowid AS n, id, json_extract(data,'$.cancelled') AS cancelled,
        json_extract(data,'$.ok') AS ok FROM replies WHERE rowid > ? ORDER BY rowid LIMIT 65`).all(cursor);
      if (rows.length > 64) more = true;
      for (const row of rows.slice(0,64)) {
        cursors[chat] = row.n;
        if (!row.cancelled) replies.push({chat, id:row.id, ok:row.ok !== 0, position:row.n});
      }
    } catch (error) {
      // A new chat may not have its tables yet. Retain other cursors on temporary database errors.
      if (error.message === 'no such table: replies') cursors[chat] ??= 0;
      else if (![5,6,14].includes(error.errcode & 255)) throw error;
    } finally { db?.close(); }
  }
  return {cursors, replies, more};
}
