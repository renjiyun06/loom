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
  let db, feed, watcher, queuedRead, fallback, heartbeat;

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
    queuedRead = watcher = undefined;
    closeDatabase();
  }

  function end(client) {
    remove(client);
    client.response.end();
  }

  function write(client, data) {
    if (client.expires <= Date.now()) { end(client); return false; }
    if (client.blocked) return false;
    if (!client.response.write(data)) {
      client.blocked = true;
      client.response.once('drain', () => {
        client.blocked = false;
        if (clients.has(client)) schedule(0);
      });
    }
    return true;
  }

  function refresh() {
    if (!clients.size) return;
    // Equal cursors within one scope share a read. A reconnecting or slow subscriber
    // replays its own backlog without rewinding clients that are already live.
    const groups = new Map();
    for (const client of clients) {
      if (client.blocked) continue;
      const key = client.scope + ':' + client.cursor.revision + '-' + client.cursor.seq;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(client);
    }
    for (const group of groups.values()) {
      let batch;
      try { batch = reader().next(group[0].cursor, batchSize, group[0].scope); }
      catch { closeDatabase(); return; }
      for (const client of group) {
        for (const entry of batch.events) {
          if (!write(client, entry.frame)) break;
          client.cursor = entry.position;
        }
        if (clients.has(client) && !client.blocked) client.cursor = batch.position;
      }
      if (batch.more) schedule(0);
    }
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

  function subscribe(response, session, origin, authorized, resume, scope) {
    let initial;
    try { initial = reader().initial(resume, scope); }
    catch (error) { if (!clients.size) closeDatabase(); throw error; }
    if (!initial) {
      if (!clients.size) closeDatabase();
      return false;
    }
    const first = !clients.size;
    const client = {response, token: session.token, expires: session.expires, origin, authorized, scope, cursor: initial.position};
    response.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no'});
    clients.add(client);
    response.once('close', () => remove(client));
    if (write(client, initial.frame)) {
      if (first) start();
      else schedule(0);
    }
    return true;
  }

  function revoke(token, origin) {
    for (const client of clients) {
      if (client.token === token && client.origin === origin) end(client);
    }
  }

  return {subscribe, revoke, read};
}
