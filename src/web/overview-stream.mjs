import {watch} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const batchSize = 128;

function sessionView(row, options) {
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
  return {id: row.id, state: row.state, recent,
    model, modelLabel: options.labels[model] || model, effort: settings?.effort ?? null, fast: settings?.fast ?? null,
    contextUsed, contextWindow, contextPercent,
    activity: recent.at(-1) ?? null};
}

function frame(event, seq, value) {
  return 'event: ' + event + '\nid: ' + seq + '\ndata: ' + JSON.stringify(value) + '\n\n';
}

export function createOverviewStream(database, {fallbackMs = 2000, heartbeatMs = 20_000} = {}) {
  const clients = new Set();
  const basename = path.basename(database);
  let db;
  let snapshot;
  let changes;
  let modelOptions;
  let cursor = 0;
  let watcher;
  let queuedRead;
  let fallback;
  let heartbeat;

  function closeDatabase() {
    db?.close();
    db = snapshot = changes = modelOptions = undefined;
  }

  function openDatabase() {
    if (db) return;
    db = new DatabaseSync(database, {readOnly: true});
    try {
      const select = `SELECT o.seq, o.session_id AS id, o.state, t.settings_json AS settings, u.data AS usage,
        (SELECT json_group_array(json_object('seq',seq,'text',summary,'kind',kind,'tool',tool)) FROM
          (SELECT seq,summary,kind,tool FROM loom_web_recent WHERE session_id=o.session_id ORDER BY seq)) AS recent
        FROM loom_web_overview o LEFT JOIN loom_sessions s ON s.id=o.session_id
        LEFT JOIN bindings b ON b.client_key=s.client_key LEFT JOIN thread_settings t ON t.thread_id=b.thread_id
        LEFT JOIN loom_thread_usage u ON u.thread_id=b.thread_id`;
      snapshot = db.prepare(select + ' ORDER BY o.seq');
      changes = db.prepare(select + ' WHERE o.seq > ? ORDER BY o.seq LIMIT ?');
      modelOptions = db.prepare('SELECT defaults,labels FROM loom_web_model_options WHERE id=1');
    } catch (error) {
      closeDatabase();
      throw error;
    }
  }

  function options() {
    const row = modelOptions.get();
    return row ? {defaults: JSON.parse(row.defaults), labels: JSON.parse(row.labels)} : {defaults: null, labels: {}};
  }

  function stop() {
    clearTimeout(queuedRead);
    clearInterval(fallback);
    clearInterval(heartbeat);
    watcher?.close();
    queuedRead = watcher = undefined;
    closeDatabase();
    cursor = 0;
  }

  function remove(client) {
    if (clients.delete(client) && !clients.size) stop();
  }

  function end(client) {
    remove(client);
    client.response.end();
  }

  function write(client, text) {
    if (client.expires <= Date.now()) {
      end(client);
      return false;
    }
    if (!client.response.writableNeedDrain) {
      client.response.write(text);
      return true;
    }
    // A slow client can reconnect for a current snapshot without buffering an event backlog.
    remove(client);
    client.response.destroy();
    return false;
  }

  function refresh() {
    if (!clients.size) return;
    let rows;
    let currentOptions;
    try {
      openDatabase();
      rows = changes.all(cursor, batchSize);
      if (rows.length) currentOptions = options();
    } catch {
      closeDatabase();
      return;
    }
    for (const row of rows) {
      if (!clients.size) return;
      cursor = row.seq;
      const text = frame('session', row.seq, sessionView(row, currentOptions));
      for (const client of clients) {
        if (row.seq > client.cursor && write(client, text)) client.cursor = row.seq;
      }
    }
    if (rows.length === batchSize) schedule(0);
  }

  function schedule(ms = 35) {
    if (!clients.size || queuedRead) return;
    queuedRead = setTimeout(() => {
      queuedRead = undefined;
      refresh();
    }, ms).unref();
  }

  function start() {
    // Watch the directory so SQLite may replace the WAL file without losing the watch.
    try {
      const handle = watch(path.dirname(database), {persistent: false}, (_, filename) => {
        if (!filename || filename === basename || filename === basename + '-wal') schedule();
      });
      watcher = handle;
      handle.on('error', () => {
        handle.close();
        if (watcher === handle) watcher = undefined;
      });
    } catch { /* The shared timeout still covers filesystems without notifications. */ }
    fallback = setInterval(schedule, fallbackMs).unref();
    heartbeat = setInterval(() => {
      for (const client of clients) {
        let authorized = false;
        try { authorized = client.authorized(); } catch { /* Reconnect to retry the session check. */ }
        if (authorized) write(client, ': keep-alive\n\n');
        else end(client);
      }
    }, heartbeatMs).unref();
    // Cover the interval between reading a snapshot and starting the watcher.
    schedule(0);
  }

  function subscribe(response, session, origin, authorized) {
    let rows;
    let currentOptions;
    try {
      openDatabase();
      rows = snapshot.all();
      currentOptions = options();
    } catch (error) {
      if (!clients.size) closeDatabase();
      throw error;
    }
    const high = rows.at(-1)?.seq ?? 0;
    const first = !clients.size;
    const client = {response, token: session.token, expires: session.expires, origin, authorized, cursor: high};
    response.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no'});
    clients.add(client);
    response.once('close', () => remove(client));
    if (!write(client, frame('snapshot', high, {sessions: rows.map(row => sessionView(row, currentOptions))}))) return;
    if (first) {
      cursor = high;
      start();
    }
  }

  function revoke(token, origin) {
    for (const client of clients) {
      if (client.token === token && client.origin === origin) end(client);
    }
  }

  return {subscribe, revoke};
}
