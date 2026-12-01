import {watch} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function eventFrame(type, id, data) {
  return 'event: ' + type + '\nid: ' + id + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

export function comparePosition(left, right) {
  return left.revision - right.revision || left.seq - right.seq;
}

// One reader and WAL watcher serve all subscribers to the same feed. Each new
// connection starts at its own initial position, even while a batch is pending.
export function createSqliteEventStream(database, createFeed, {fallbackMs = 2000, heartbeatMs = 20_000} = {}) {
  const clients = new Set();
  const basename = path.basename(database);
  const batchSize = 128;
  let db, feed, cursor, watcher, queuedRead, fallback, heartbeat;

  function closeDatabase() {
    db?.close();
    db = feed = undefined;
  }

  function reader() {
    if (feed) return feed;
    db = new DatabaseSync(database, {readOnly: true});
    try { return feed = createFeed(db); }
    catch (error) { closeDatabase(); throw error; }
  }

  function read(action) {
    try { return action(reader()); }
    finally { if (!clients.size) closeDatabase(); }
  }

  function remove(client) {
    if (!clients.delete(client) || clients.size) return;
    clearTimeout(queuedRead);
    clearInterval(fallback);
    clearInterval(heartbeat);
    watcher?.close();
    queuedRead = watcher = cursor = undefined;
    closeDatabase();
  }

  function end(client) {
    remove(client);
    client.response.end();
  }

  function write(client, data) {
    if (client.expires <= Date.now()) { end(client); return false; }
    if (client.response.writableNeedDrain) {
      remove(client);
      client.response.destroy();
      return false;
    }
    client.response.write(data);
    return true;
  }

  function refresh() {
    if (!clients.size) return;
    let batch;
    try { batch = reader().next(cursor, batchSize); }
    catch { closeDatabase(); return; }
    for (const entry of batch.events) {
      for (const client of clients) {
        if (comparePosition(entry.position, client.cursor) > 0 && write(client, entry.frame)) {
          client.cursor = entry.position;
        }
      }
    }
    if (!clients.size) return;
    cursor = batch.position;
    if (batch.more) schedule(0);
  }

  function schedule(ms = 35) {
    if (!clients.size || queuedRead) return;
    queuedRead = setTimeout(() => { queuedRead = undefined; refresh(); }, ms).unref();
  }

  function start() {
    try {
      // SQLite may replace the WAL file while this connection is open.
      const handle = watch(path.dirname(database), {persistent: false}, (_, filename) => {
        if (!filename || filename === basename || filename === basename + '-wal') schedule();
      });
      watcher = handle;
      handle.on('error', () => {
        handle.close();
        if (watcher === handle) watcher = undefined;
      });
    } catch { /* The shared timer covers filesystems without watch notifications. */ }
    fallback = setInterval(schedule, fallbackMs).unref();
    heartbeat = setInterval(() => {
      for (const client of clients) {
        let authorized = false;
        try { authorized = client.authorized(); } catch { /* Reconnect to retry authentication. */ }
        if (authorized) write(client, ': keep-alive\n\n');
        else end(client);
      }
    }, heartbeatMs).unref();
    schedule(0);
  }

  function subscribe(response, session, origin, authorized) {
    let initial;
    try { initial = reader().initial(); }
    catch (error) { if (!clients.size) closeDatabase(); throw error; }
    const first = !clients.size;
    const client = {response, token: session.token, expires: session.expires, origin, authorized, cursor: initial.position};
    response.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no'});
    clients.add(client);
    response.once('close', () => remove(client));
    if (write(client, initial.frame) && first) {
      cursor = initial.position;
      start();
    }
  }

  function revoke(token, origin) {
    for (const client of clients) {
      if (client.token === token && client.origin === origin) end(client);
    }
  }

  return {subscribe, revoke, read};
}
