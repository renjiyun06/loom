import assert from 'node:assert/strict';
import {scryptSync} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {createHandler} from '../src/web/server.mjs';

test('overview uses authenticated snapshots and sends session changes in increasing order', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-overview-'));
  const overviewDatabase = path.join(folder, 'sessions.sqlite');
  const db = new DatabaseSync(overviewDatabase);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE loom_web_overview(seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, summary TEXT);');
  db.exec('CREATE TABLE loom_web_recent(session_id TEXT, seq INTEGER, summary TEXT, PRIMARY KEY(session_id,seq)) WITHOUT ROWID');
  const setState = db.prepare('INSERT OR REPLACE INTO loom_web_overview(session_id, state, summary) VALUES (?, ?, ?)');
  const append = db.prepare('INSERT INTO loom_web_recent VALUES(?,?,?)');
  const prune = db.prepare('DELETE FROM loom_web_recent WHERE session_id=? AND seq NOT IN (SELECT seq FROM loom_web_recent WHERE session_id=? ORDER BY seq DESC LIMIT 3)');
  function write(id, state, summary) {
    const {lastInsertRowid} = setState.run(id, state, summary);
    if (summary) {append.run(id, lastInsertRowid, summary); prune.run(id, id);}
  }
  write('main', 'running', '准备回复');
  write('cedar', 'unbound', null);

  const origin = 'https://127.0.0.1:8443';
  const publicOrigin = 'https://public.example.test';
  const loginSessions = new LoginSessions(':memory:');
  const Cookie = '__Host-loom-web=' + loginSessions.issue(origin);
  const Authorization = 'Bearer ' + loginSessions.issue(publicOrigin);
  const salt = Buffer.alloc(16);
  const handler = createHandler({origin, publicOrigin, overviewDatabase, username: 'loom',
    passwordSalt: salt.toString('hex'), passwordHash: scryptSync('fixture', salt, 32).toString('hex'),
    loginSessions}, {state: () => ({messages: []})});
  const server = http.createServer(handler);
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const closed = [...sockets].map(socket => new Promise(resolve => socket.once('close', resolve)));
    server.closeAllConnections();
    await Promise.all(closed);
    await new Promise(resolve => server.close(resolve));
    loginSessions.close();
    db.close();
    for (const name of await fs.readdir(folder)) await fs.unlink(path.join(folder, name));
    await fs.rmdir(folder);
  });

  function request(base, headers = {}, pathname = '/api/overview/events', method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname: '127.0.0.1', port: server.address().port, method, path: pathname,
        headers: {Host: new URL(base).host, ...headers}, signal: AbortSignal.timeout(5000)}, resolve);
      req.on('error', reject);
      req.end();
    });
  }

  async function stream(base, headers) {
    const response = await request(base, headers);
    assert.equal(response.statusCode, 200);
    assert.match(response.headers['content-type'], /^text\/event-stream/);
    assert.equal(response.headers['x-accel-buffering'], 'no');
    assert.equal(response.headers['cache-control'], 'no-store');
    const chunks = response.setEncoding('utf8')[Symbol.asyncIterator]();
    let buffer = '';
    return async () => {
      let boundary = buffer.indexOf('\n\n');
      while (boundary < 0) {
        const {value, done} = await chunks.next();
        if (done) return undefined;
        buffer += value;
        boundary = buffer.indexOf('\n\n');
      }
      const lines = buffer.slice(0, boundary).split('\n');
      buffer = buffer.slice(boundary + 2);
      const values = lines.map(line => line.slice(line.indexOf(':') + 2));
      return {type: values[0], seq: Number(values[1]), data: JSON.parse(values[2])};
    };
  }

  for (const response of [
    await request(origin), await request(publicOrigin, {Cookie}), await request(origin, {Authorization}),
  ]) {
    assert.equal(response.statusCode, 401);
    response.resume();
  }
  const crossSite = await request(origin, {Cookie, 'Sec-Fetch-Site': 'cross-site'});
  assert.equal(crossSite.statusCode, 403);
  crossSite.resume();

  const [fromLan, fromPublic] = await Promise.all([stream(origin, {Cookie}), stream(publicOrigin, {Authorization})]);
  const snapshot = {type: 'snapshot', seq: 2, data: {sessions: [
    {id: 'main', state: 'running', activity: {seq: 1, text: '准备回复'}, recent: [{seq: 1, text: '准备回复'}]},
    {id: 'cedar', state: 'unbound', activity: null, recent: []},
  ]}};
  assert.deepEqual(await fromLan(), snapshot);
  assert.deepEqual(await fromPublic(), snapshot);

  db.exec('BEGIN');
  write('main', 'running', '处理中');
  write('main', 'idle', '处理完成');
  write('cedar', 'running', '准备回复');
  db.exec('COMMIT');

  for (const next of [fromLan, fromPublic]) {
    assert.deepEqual(await next(), {type: 'session', seq: 4,
      data: {id: 'main', state: 'idle', activity: {seq: 4, text: '处理完成'},
        recent: [{seq: 1, text: '准备回复'}, {seq: 3, text: '处理中'}, {seq: 4, text: '处理完成'}]}});
    assert.deepEqual(await next(), {type: 'session', seq: 5,
      data: {id: 'cedar', state: 'running', activity: {seq: 5, text: '准备回复'}, recent: [{seq: 5, text: '准备回复'}]}});
  }

  const connectedLater = await stream(origin, {Cookie});
  assert.equal((await connectedLater()).seq, 5);
  const logout = await request(publicOrigin, {Authorization, Origin: publicOrigin}, '/api/logout', 'POST');
  assert.equal(logout.statusCode, 200);
  logout.resume();
  assert.equal(await fromPublic(), undefined);
  write('cedar', 'idle', '处理完成');
  for (const next of [fromLan, connectedLater]) {
    assert.deepEqual(await next(), {type: 'session', seq: 6,
      data: {id: 'cedar', state: 'idle', activity: {seq: 6, text: '处理完成'},
        recent: [{seq: 5, text: '准备回复'}, {seq: 6, text: '处理完成'}]}});
  }
});
