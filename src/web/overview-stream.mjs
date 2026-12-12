import {DatabaseSync} from 'node:sqlite';
import {createLatestActivitySummary} from './chat-activity-reader.mjs';
import {createSqliteEventStream, eventFrame} from './sqlite-event-stream.mjs';

// The phone session picker only needs registered names, including those that
// have no thread or activity. Avoid initializing the overview feed for this read.
export function readSessionIds(database) {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    return db.prepare("SELECT id FROM loom_sessions ORDER BY (id='main') DESC,id").all().map(row => row.id);
  } finally { db.close(); }
}

function sessionView(row, options, latestSummary) {
  const settings = row.settings ? JSON.parse(row.settings) : options.defaults;
  const model = settings?.model ?? null;
  const usage = row.usage ? JSON.parse(row.usage) : null;
  const contextUsed = Number.isSafeInteger(usage?.recent) && usage.recent >= 0 ? usage.recent : null;
  const contextWindow = Number.isSafeInteger(usage?.window) && usage.window > 0 ? usage.window : null;
  const contextPercent = contextUsed !== null && contextWindow !== null ?
    Math.min(100, Math.round(100 * contextUsed / contextWindow)) : null;
  const recent = JSON.parse(row.recent).map(entry => {
    if (!entry.tool) delete entry.tool;
    return entry;
  });
  return {id: row.id, threadId: row.threadId, state: row.state, recent, latestActivity: latestSummary(row.id),
    model, modelLabel: options.labels[model] || model, effort: settings?.effort ?? null, fast: settings?.fast ?? null,
    contextUsed, contextWindow, contextPercent,
    activity: recent.at(-1) ?? null};
}

function overviewFeed(db) {
  const latestSummary = createLatestActivitySummary(db);
  const select = `SELECT o.seq, o.session_id AS id, b.thread_id AS threadId, o.state, COALESCE(t.settings_json,p.settings_json) AS settings, u.data AS usage,
    (SELECT json_group_array(json_object('seq',seq,'text',summary,'kind',kind,'tool',tool)) FROM
      (SELECT seq,summary,kind,tool FROM loom_web_recent WHERE session_id=o.session_id ORDER BY seq)) AS recent
    FROM loom_web_overview o LEFT JOIN loom_sessions s ON s.id=o.session_id
    LEFT JOIN bindings b ON b.client_key=s.client_key LEFT JOIN thread_settings t ON t.thread_id=b.thread_id
    LEFT JOIN session_settings p ON p.session_id=s.id
    LEFT JOIN loom_thread_usage u ON u.thread_id=b.thread_id`;
  const snapshot = db.prepare(select + ' ORDER BY o.seq');
  const changes = db.prepare(select + ' WHERE o.seq > ? ORDER BY o.seq LIMIT ?');
  const modelOptions = db.prepare('SELECT defaults,labels FROM loom_web_model_options WHERE id=1');

  function options() {
    const row = modelOptions.get();
    return row ? {defaults: JSON.parse(row.defaults), labels: JSON.parse(row.labels)} : {defaults: null, labels: {}};
  }

  function initial() {
    const rows = snapshot.all();
    const seq = rows.at(-1)?.seq ?? 0;
    const currentOptions = options();
    return {position: {revision: seq, seq}, frame: eventFrame('snapshot', seq, {sessions: rows.map(row => sessionView(row, currentOptions, latestSummary))})};
  }

  function next(cursor, limit) {
    const rows = changes.all(cursor.seq, limit);
    const currentOptions = rows.length ? options() : null;
    const events = rows.map(row => ({
      position: {revision: row.seq, seq: row.seq},
      frame: eventFrame('session', row.seq, sessionView(row, currentOptions, latestSummary)),
    }));
    return {events, position: events.at(-1)?.position ?? cursor, more: rows.length === limit};
  }

  return {initial, next};
}

export function createOverviewStream(database, options) {
  return createSqliteEventStream(database, overviewFeed, options);
}

// Match the chat tabs' running indicator, including entries outside the recent
// list. The badge needs neither session identities nor activity summaries.
export function createChatBadgeStream(database, chatIds, options) {
  const entries = JSON.stringify(chatIds);
  return createSqliteEventStream(database, db => {
    const select = db.prepare(`SELECT coalesce(max(seq), 0) AS seq,
      count(*) FILTER (WHERE state = 'running') AS count
      FROM loom_web_overview WHERE session_id IN (SELECT value FROM json_each(?))`);
    function read() {
      const {seq, count} = select.get(entries);
      return {revision: seq, seq, count};
    }
    function event(position) {
      return {position, frame: eventFrame('badge', position.seq, {count: position.count})};
    }
    return {
      initial: () => event(read()),
      next(cursor) {
        const position = read();
        return {position, events: position.count === cursor.count ? [] : [event(position)]};
      },
    };
  }, options);
}
