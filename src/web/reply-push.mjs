import {createHash} from 'node:crypto';
import {readReplyCompletions} from './reply-completions.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');

export function validPushSubscription(value) {
  if (typeof value?.endpoint !== 'string' || value.endpoint.length > 4096 ||
      !/^[\w-]{87}$/.test(value.keys?.p256dh) || !/^[\w-]{22}$/.test(value.keys?.auth)) return false;
  let url;
  try { url = new URL(value.endpoint); } catch { return false; }
  const host = url.hostname;
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (host === 'fcm.googleapis.com' || host.endsWith('.push.services.mozilla.com') ||
     host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com'));
}

export function createReplyPush(db, root, chats, subject, load = () => import('web-push')) {
  db.exec(`CREATE TABLE IF NOT EXISTS reply_push_keys(id INTEGER PRIMARY KEY, keys TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reply_push_devices(endpoint TEXT PRIMARY KEY, subscription TEXT NOT NULL,
      owner TEXT NOT NULL, origin TEXT NOT NULL, cursors TEXT NOT NULL)`);
  let credentials, timer, reading = false, closed = false;
  const retryAfter = new Map();
  async function keys() {
    const lib = await load();
    if (!credentials) {
      const row = db.prepare('SELECT keys FROM reply_push_keys WHERE id=1').get();
      credentials = row ? JSON.parse(row.keys) : lib.generateVAPIDKeys();
      if (!row) db.prepare('INSERT INTO reply_push_keys VALUES(1,?)').run(JSON.stringify(credentials));
    }
    return credentials;
  }
  function subscribe(subscription, token, origin) {
    const owner = digest(token);
    const baseline = readReplyCompletions(root, chats).cursors;
    db.prepare(`INSERT INTO reply_push_devices VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET
      subscription=excluded.subscription, owner=excluded.owner, origin=excluded.origin,
      cursors=CASE WHEN owner=excluded.owner AND origin=excluded.origin THEN cursors ELSE excluded.cursors END`)
      .run(subscription.endpoint, JSON.stringify(subscription), owner, origin, JSON.stringify(baseline));
  }
  function remove(endpoint, token) {
    db.prepare('DELETE FROM reply_push_devices WHERE endpoint=? AND owner=?').run(endpoint,digest(token));
    retryAfter.delete(endpoint);
  }
  async function deliver(device) {
    const {endpoint, owner} = device;
    if (Date.now() < (retryAfter.get(endpoint) ?? 0)) return;
    const cursors = JSON.parse(device.cursors);
    const page = readReplyCompletions(root, chats, cursors);
    if (JSON.stringify(page.cursors) === device.cursors) return;
    const save = db.prepare('UPDATE reply_push_devices SET cursors=? WHERE endpoint=? AND owner=?');
    try {
      for (const {chat,id,ok,position} of page.replies) {
        if (closed || !db.prepare(`SELECT 1 FROM reply_push_devices d JOIN sessions s
          ON s.digest=d.owner AND s.origin=d.origin WHERE d.endpoint=? AND d.owner=? AND s.expires>?`).get(endpoint,owner,Date.now())) return;
        const lib = await load();
        await lib.sendNotification(JSON.parse(device.subscription), JSON.stringify({chat,id,ok}),
          {vapidDetails:{...await keys(), subject}, TTL:3600, timeout:10000});
        if (closed) return;
        cursors[chat] = position;
        save.run(JSON.stringify(cursors), endpoint, owner);
      }
      save.run(JSON.stringify(page.cursors), endpoint, owner);
      retryAfter.delete(endpoint);
    } catch (error) {
      if (closed) return;
      if ([404,410].includes(error.statusCode)) {
        db.prepare('DELETE FROM reply_push_devices WHERE endpoint=? AND owner=?').run(endpoint,owner);
        retryAfter.delete(endpoint);
      } else retryAfter.set(endpoint, Date.now() + 30000);
    }
  }
  async function poll() {
    if (closed || reading) return;
    reading = true;
    try {
      db.prepare(`DELETE FROM reply_push_devices WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE
        s.digest=owner AND s.origin=reply_push_devices.origin AND s.expires>?)`).run(Date.now());
      await Promise.allSettled(db.prepare('SELECT * FROM reply_push_devices').all().map(deliver));
    } finally { reading = false; }
  }
  return {keys, subscribe, remove, poll,
    start() { timer ??= setInterval(() => poll().catch(() => {}), 3000).unref(); },
    close() { closed = true; clearInterval(timer); }};
}
