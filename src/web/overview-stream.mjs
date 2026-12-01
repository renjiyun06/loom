import {watch} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const batchSize = 128;

function sessionView(row) {
  return {id: row.id, state: row.state,
    recent: JSON.parse(row.recent),
    activity: row.summary === null ? null : {seq: row.seq, text: row.summary}};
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
  let cursor = 0;
  let watcher;
  let queuedRead;
  let fallback;
  let heartbeat;

  function closeDatabase() {
    db?.close();
    db = snapshot = changes = undefined;
  }

  function openDatabase() {
    if (db) return;
    db = new DatabaseSync(database, {readOnly: true});
    try {
      const select = `SELECT o.seq, o.session_id AS id, o.state, o.summary,
        (SELECT json_group_array(json_object('seq',seq,'text',summary)) FROM
          (SELECT seq,summary FROM loom_web_recent WHERE session_id=o.session_id ORDER BY seq)) AS recent
        FROM loom_web_overview o`;
      snapshot = db.prepare(select + ' ORDER BY seq');
      changes = db.prepare(select + ' WHERE seq > ? ORDER BY seq LIMIT ?');
    } catch (error) {
      closeDatabase();
      throw error;
    }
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
    try {
      openDatabase();
      rows = changes.all(cursor, batchSize);
    } catch {
      closeDatabase();
      return;
    }
    for (const row of rows) {
      if (!clients.size) return;
      cursor = row.seq;
      const text = frame('session', row.seq, sessionView(row));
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
    try {
      openDatabase();
      rows = snapshot.all();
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
    if (!write(client, frame('snapshot', high, {sessions: rows.map(sessionView)}))) return;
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
