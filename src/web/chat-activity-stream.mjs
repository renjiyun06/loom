import {createChatActivityReader} from './chat-activity-reader.mjs';
import {comparePosition, createSqliteEventStream, eventFrame} from './sqlite-event-stream.mjs';

export function parseChatActivityCursor(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)-(0|[1-9]\d*)$/.test(value)) return null;
  const [revision, seq] = value.split('-').map(Number);
  return Number.isSafeInteger(revision) && Number.isSafeInteger(seq) ? {revision, seq} : null;
}

function chatFeed(db) {
  const reader = createChatActivityReader(db);
  const cursorId = ({revision, seq}) => revision + '-' + seq;

  function initial(resume) {
    const high = reader.highWater();
    const position = resume && comparePosition(resume, high) <= 0 ? resume : high;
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
