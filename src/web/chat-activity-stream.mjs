import {createChatActivityReader} from './chat-activity-reader.mjs';
import {comparePosition, createSqliteEventStream, eventFrame} from './sqlite-event-stream.mjs';

function chatFeed(db) {
  const reader = createChatActivityReader(db);
  const recentlySent = new Map();
  const cursorId = ({revision, seq}) => revision + '-' + seq;

  function initial() {
    const position = reader.highWater();
    return {position, frame: eventFrame('ready', cursorId(position), {})};
  }

  function next(cursor, limit) {
    const high = reader.highWater();
    if (comparePosition(high, cursor) <= 0) return {position: cursor, events: [], more: false};
    const rows = reader.changes(cursor, limit);
    const events = [];
    let position = cursor;
    for (const row of rows) {
      position = {revision: row.revision, seq: row.seq};
      // Text deltas can update a stored item many times while its visible
      // lifecycle stays the same. Send only changes a reader can actually see.
      const signature = JSON.stringify([row.kind, row.title, row.status, row.at, row.durationMs]);
      if (recentlySent.get(row.seq) === signature) continue;
      recentlySent.delete(row.seq);
      recentlySent.set(row.seq, signature);
      if (recentlySent.size > 512) recentlySent.delete(recentlySent.keys().next().value);
      events.push({position, frame: eventFrame('activity', cursorId(position), row)});
    }
    const more = rows.length === limit;
    if (!more && comparePosition(high, position) > 0) position = high;
    return {position, events, more};
  }

  return {initial, next, page: reader.page};
}

export function createChatActivityStream(database, options) {
  return createSqliteEventStream(database, chatFeed, options);
}
