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

  function initial(resume, sessionId = 'main') {
    if (!reader.hasSession(sessionId)) return null;
    const high = reader.highWater();
    const position = resume && comparePosition(resume, high) <= 0 ? resume : high;
    return {position, frame: eventFrame('ready', cursorId(position), {})};
  }

  function batch(cursor, limit, sessionId) {
    db.exec('BEGIN');
    try {
      const high = reader.highWater();
      const items = comparePosition(cursor, high) < 0 ? reader.changes(cursor, limit, sessionId) : [];
      const more = items.length === limit;
      const {revision, seq} = more ? items.at(-1) : high;
      return {items, position: {revision, seq}, more};
    } finally { db.exec('ROLLBACK'); }
  }

  function next(cursor, limit, sessionId) {
    const {items, position, more} = batch(cursor, limit, sessionId);
    const events = items.map(row => ({position: {revision: row.revision, seq: row.seq},
      frame: eventFrame('activity', cursorId(row), row)}));
    return {position, events, more};
  }

  function catchUp(cursor, sessionId) {
    if (!reader.hasSession(sessionId)) return null;
    const {items, position, more} = batch(cursor, 128, sessionId);
    return {items, cursor: cursorId(position), more};
  }

  return {initial, next, catchUp, page: reader.page};
}

export function createChatActivityStream(database, options) {
  return createSqliteEventStream(database, chatFeed, options);
}
