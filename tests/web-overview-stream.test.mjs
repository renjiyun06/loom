import assert from 'node:assert/strict';
import {scryptSync} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {createChatBadgeStream} from '../src/web/overview-stream.mjs';
import {createHandler} from '../src/web/server.mjs';

test('overview uses authenticated snapshots and sends session changes in increasing order', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-overview-'));
  const overviewDatabase = path.join(folder, 'sessions.sqlite');
  const db = new DatabaseSync(overviewDatabase);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE loom_web_overview(seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL, summary TEXT);');
  db.exec(`CREATE TABLE loom_web_recent(session_id TEXT, seq INTEGER, summary TEXT, kind TEXT, tool TEXT, PRIMARY KEY(session_id,seq)) WITHOUT ROWID;
    CREATE TABLE loom_sessions(id TEXT PRIMARY KEY,client_key TEXT);
    CREATE TABLE bindings(client_key TEXT PRIMARY KEY,thread_id TEXT);
    CREATE TABLE session_settings(session_id TEXT PRIMARY KEY,settings_json TEXT);
    CREATE TABLE thread_settings(thread_id TEXT PRIMARY KEY,settings_json TEXT);
    CREATE TABLE loom_thread_usage(thread_id TEXT PRIMARY KEY,data TEXT);
    CREATE TABLE loom_web_model_options(id INTEGER PRIMARY KEY,defaults TEXT,labels TEXT);
    INSERT INTO loom_sessions VALUES('main','default'),('cedar','cedar-client');
    INSERT INTO bindings VALUES('default','main-thread'),('cedar-client',NULL);`);
  const standard = {model: 'base', effort: 'medium', fast: false};
  const override = {model: 'focused', effort: 'high', fast: true};
  const unbound = {...standard, fast: true};
  db.prepare('INSERT INTO session_settings VALUES(?,?)').run('cedar', JSON.stringify(unbound));
  const labels = {base: 'Base Model', focused: 'Focused Model'};
  db.prepare('INSERT INTO loom_web_model_options VALUES(1,?,?)').run(JSON.stringify(standard), JSON.stringify(labels));
  const saveThread = db.prepare('INSERT OR REPLACE INTO thread_settings VALUES(?,?)');
  saveThread.run('main-thread', JSON.stringify(override));
  const saveUsage = db.prepare('INSERT OR REPLACE INTO loom_thread_usage VALUES(?,?)');
  saveUsage.run('main-thread', JSON.stringify({recent: 1, total: 40000, window: 3}));
  const setState = db.prepare('INSERT OR REPLACE INTO loom_web_overview(session_id, state, summary) VALUES (?, ?, ?)');
  const append = db.prepare('INSERT INTO loom_web_recent VALUES(?,?,?,?,?)');
  const prune = db.prepare('DELETE FROM loom_web_recent WHERE session_id=? AND seq NOT IN (SELECT seq FROM loom_web_recent WHERE session_id=? ORDER BY seq DESC LIMIT 3)');
  function write(id, state, summary, kind, tool = null) {
    const {lastInsertRowid} = setState.run(id, state, summary);
    if (summary) {append.run(id, lastInsertRowid, summary, kind, tool); prune.run(id, id);}
  }
  write('main', 'running', '准备回复', 'message');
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

  async function stream(base, headers, pathname) {
    const response = await request(base, headers, pathname);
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
      return {type: values[0], seq: /^\d+$/.test(values[1]) ? Number(values[1]) : values[1], data: JSON.parse(values[2])};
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

  await t.test('session names are authenticated, include idle registrations and require no activity tables', async () => {
    const path = '/api/sessions';
    for (const [base, headers, expected] of [
      [origin, {}, 401], [publicOrigin, {Cookie}, 401], [origin, {Authorization}, 401],
      [publicOrigin, {Authorization, Origin: origin}, 403], [origin, {Cookie, 'Sec-Fetch-Site': 'cross-site'}, 403],
    ]) {
      const response = await request(base, headers, path);
      assert.equal(response.statusCode, expected);
      response.resume();
    }
    db.exec("INSERT INTO loom_sessions VALUES('idle','idle-client')");
    for (const [base, headers] of [[origin, {Cookie}], [publicOrigin, {Authorization}]]) {
      const response = await request(base, headers, path);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'no-store');
      let text = '';
      for await (const chunk of response) text += chunk.toString();
      assert.deepEqual(JSON.parse(text), {sessions: ['main', 'cedar', 'idle']});
    }
  });

  await t.test('chat streams ordered changes and resumes each client at its applied cursor', async () => {
    const url = '/api/chat-activity';
    const chatToken = {Authorization: 'Bearer ' + loginSessions.issue(publicOrigin)};
    for (const endpoint of [url, url + '/events']) {
      for (const [headers, code] of [[{}, 401], [{...chatToken, Origin: origin}, 403]]) {
        const rejected = await request(publicOrigin, headers, endpoint);
        assert.equal(rejected.statusCode, code);
        rejected.resume();
      }
    }
    for (const query of ['before=0', 'limit=0', 'limit=41', 'limit=1.5', 'limit=2x', 'limit=', 'session=../',
      'after=a', 'after=0-0&before=2', 'after=0-0&limit=2']) {
      const rejected = await request(publicOrigin, chatToken, url + '?' + query);
      assert.equal(rejected.statusCode, 400);
      rejected.resume();
    }
    for (const bad of ['2', '3-a','-1-1','99999999999999999999-1']) {
      const rejected = await request(publicOrigin, {...chatToken,'Last-Event-ID':bad}, url + '/events');
      assert.equal(rejected.statusCode, 400);
      rejected.resume();
    }
    db.exec(`CREATE TABLE loom_activities(seq INTEGER PRIMARY KEY, visible INTEGER, data TEXT, change_revision INTEGER,
        call_id TEXT DEFAULT 'turn', item_id TEXT);
      CREATE TABLE calls(request_id TEXT PRIMARY KEY,state TEXT,request_json TEXT,result_json TEXT);
      INSERT INTO calls VALUES('turn','started','{"prompt":"Loom called"}',NULL);
      INSERT INTO calls VALUES('cedar-turn','started','{"prompt":"Cedar input","clientKey":"cedar-client","action":"ask"}',NULL);
      CREATE INDEX loom_activity_revision ON loom_activities(change_revision);
      CREATE TABLE loom_web_activity_owner(client_key TEXT, seq INTEGER, PRIMARY KEY(client_key,seq)) WITHOUT ROWID;`);
    const insert = db.prepare('INSERT OR REPLACE INTO loom_activities(seq,visible,data,change_revision,item_id,call_id) VALUES(?,1,?,?,?,?)');
    const owner = db.prepare('INSERT OR IGNORE INTO loom_web_activity_owner VALUES(?,?)');
    const privateText = 'PRIVATE-BODY'.repeat(8000);
    const at = '2026-12-01T09:00:00.000Z';
    function store(seq, revision, item, key = 'default') {
      db.exec('BEGIN');
      insert.run(seq, JSON.stringify({at, ...item}), revision, String(seq), key === 'default' ? 'turn' : 'cedar-turn');
      owner.run(key, seq);
      db.exec('COMMIT');
    }
    const item = {type: 'dynamicToolCall', tool: 'runtime_eval', status: 'inProgress', arguments: {code: privateText}};
    store(1, 1, {type: 'reasoning', status: 'completed', text: privateText});
    for (const endpoint of [url, url + '/events']) {
      const unknown = await request(publicOrigin, chatToken, endpoint + '?session=unregistered');
      assert.equal(unknown.statusCode, 404);
      unknown.resume();
    }
    const cedar = await stream(publicOrigin, chatToken, url + '/events?session=cedar');
    assert.equal((await cedar()).seq, '1-1');
    const tabs = await stream(publicOrigin, chatToken, url + '/events?view=tabs');
    assert.deepEqual(await tabs(), {type:'ready',seq:'1-1',data:{}});
    const first = await stream(publicOrigin, chatToken, url + '/events');
    assert.deepEqual(await first(), {type: 'ready', seq: '1-1', data: {}});
    store(2, 2, item);
    const started = await first();
    assert.deepEqual(started, {type: 'activity', seq: '2-2', data: {seq: 2, revision: 2, turnId: 'turn', turnStatus:'running', prompt: 'Loom called', kind: 'tool',
      title: 'runtime_eval', status: 'running', at}});
    const second = await stream(publicOrigin, {...chatToken, 'Last-Event-ID': '0-0'}, url + '/events');
    assert.deepEqual(await second(), {type: 'ready', seq: '0-0', data: {}});
    const replayedFirst = await second();
    assert.equal(replayedFirst.seq, '1-1');
    assert.equal(replayedFirst.data.prompt, 'Loom called');
    const replayedSecond = await second();
    assert.deepEqual({...replayedSecond.data, prompt: replayedFirst.data.prompt}, started.data);
    assert.equal(replayedSecond.seq, started.seq);
    store(2, 3, {...item, arguments: {code: 'changed private body'}});
    store(3, 4, item, 'cedar-client');
    store(4, 5, {type: 'contextCompaction', status: 'completed'});
    for (const [seq,id] of [['2-2','main'],['3-2','main'],['4-3','cedar']]) {
      assert.deepEqual(await tabs(), {type:'pulse',seq,data:{id,kind:'tool',tool:'runtime_eval'}});
    }
    const compactedTab = {type:'pulse',seq:'5-4',data:{id:'main',kind:'compaction'}};
    assert.deepEqual(await tabs(), compactedTab);
    const resumedTabs = await stream(publicOrigin, {...chatToken,'Last-Event-ID':'4-3'}, url + '/events?view=tabs');
    assert.deepEqual(await resumedTabs(), {type:'ready',seq:'4-3',data:{}});
    assert.deepEqual(await resumedTabs(), compactedTab);
    const cedarEvent = await cedar();
    assert.equal(cedarEvent.seq, '4-3');
    assert.equal(cedarEvent.data.prompt, 'Cedar input');
    async function getPage(query) {
      const response = await request(publicOrigin, chatToken, url + '?' + query);
      assert.equal(response.statusCode, 200);
      let text = '';
      for await (const chunk of response) text += chunk;
      return JSON.parse(text);
    }
    const cedarPage = await getPage('session=cedar&limit=25');
    assert.deepEqual(cedarPage.items.map(row => row.seq), [3]);
    assert.deepEqual(cedarPage.turns.map(row => row.prompt), ['Cedar input']);
    const cedarDelta = await getPage('session=cedar&after=1-1');
    assert.deepEqual(cedarDelta, {items: [cedarEvent.data], cursor:'5-4', more:false});
    for (const next of [first, second]) {
      const revised = await next();
      assert.equal(revised.seq, '3-2');
      assert.ok(!JSON.stringify(revised).includes('changed private body'));
      const compacted = await next();
      assert.equal(compacted.seq, '5-4');
      assert.equal(compacted.data.kind, 'compaction');
    }
    store(2, 6, {...item, status: 'completed', success: false, durationMs: 1250, result: privateText});
    for (const next of [first, second]) {
      assert.deepEqual(await next(), {type: 'activity', seq: '6-2', data: {...started.data, revision: 6, status: 'failed', durationMs: 1250}});
    }
    const history = await request(publicOrigin, chatToken, url + '?before=4');
    let body = '';
    for await (const chunk of history) body += chunk;
    assert.equal(history.statusCode, 200);
    assert.ok(Buffer.byteLength(body) < 1000);
    assert.deepEqual(JSON.parse(body).items.map(row => row.seq), [1, 2]);
    assert.ok(!body.includes('PRIVATE-BODY'));
    const limited = await request(publicOrigin, chatToken, url + '?before=4&limit=1');
    let limitedBody = '';
    for await (const chunk of limited) limitedBody += chunk;
    assert.equal(limited.statusCode, 200);
    const page = JSON.parse(limitedBody);
    assert.deepEqual(page.items.map(row => row.seq), [2]);
    assert.equal(page.nextBefore, 2);
    assert.equal(page.cursor, '6-2');
    // The page transaction ended before the next activities were written. A
    // subscriber can cross a batch boundary and socket backpressure without a gap.
    for (let seq = 5; seq <= 143; seq++) store(seq, seq + 2, {type:'agentMessage',phase:'commentary',
      text:seq === 5 ? 'x'.repeat(130000) : 'public update', status:'completed'});
    const firstBatch = await getPage('session=main&after=' + page.cursor);
    const lastBatch = await getPage('session=main&after=' + firstBatch.cursor);
    assert.equal(firstBatch.more, true);
    assert.equal(lastBatch.more, false);
    assert.deepEqual([...firstBatch.items, ...lastBatch.items].map(i => i.seq),
      Array.from({length:139}, (_, i) => 5 + i));
    assert.deepEqual(await getPage('session=cedar&after=5-4'), {items:[], cursor:'145-143', more:false});
    const resumed = await stream(publicOrigin, chatToken, url + '/events?after=' + page.cursor);
    assert.deepEqual(await resumed(), {type:'ready',seq:page.cursor,data:{}});
    await Promise.all([first, second, resumed].map(async next => {
      for (let seq = 5; seq <= 143; seq++) {
        const event = await next();
        assert.equal(event.seq, (seq + 2) + '-' + seq);
        assert.equal(event.data.seq, seq);
      }
    }));
    const logout = await request(publicOrigin, {...chatToken, Origin: publicOrigin}, '/api/logout', 'POST');
    logout.resume();
    for (const next of [first, second, resumed, cedar]) assert.equal(await next(), undefined);
  });

  // This higher storage key belongs before the last visible message.
  db.exec(`INSERT INTO loom_activities VALUES(144,1,'{"type":"fileChange","beforeSeq":143,"snapshotOrder":1}',146,'turn','144');
    INSERT INTO loom_web_activity_owner VALUES('default',144)`);
  const [fromLan, fromPublic] = await Promise.all([stream(origin, {Cookie}), stream(publicOrigin, {Authorization})]);
  const unknown = {contextUsed: null, contextWindow: null, contextPercent: null};
  const initialUsage = {contextUsed: 1, contextWindow: 3, contextPercent: 33};
  function session(id, state, settings, recent, usage = id === 'main' ? initialUsage : unknown) {
    const latestActivity = id === 'main' ? {seq:143, kind:'message', title:'更新进度', status:'completed'} :
      {seq:3, kind:'tool', title:'runtime_eval', status:'running'};
    return {id, threadId: id === 'main' ? 'main-thread' : null, state, latestActivity, ...settings, ...usage, modelLabel: labels[settings.model], recent, activity: recent.at(-1) ?? null};
  }
  const first = {seq: 1, text: '准备回复', kind: 'message'};
  const tool = {seq: 3, text: '读取消息', kind: 'tool', tool: 'runtime_eval'};
  const done = {seq: 4, text: '处理完成', kind: 'response'};
  const cedarStart = {seq: 5, text: '准备回复', kind: 'message'};
  const snapshot = {type: 'snapshot', seq: 2, data: {sessions: [
    session('main', 'running', override, [first]), session('cedar', 'unbound', unbound, []),
  ]}};
  assert.deepEqual(await fromLan(), snapshot);
  assert.deepEqual(await fromPublic(), snapshot);

  db.exec('BEGIN');
  write('main', 'running', tool.text, tool.kind, tool.tool);
  write('main', 'idle', done.text, done.kind);
  write('cedar', 'running', cedarStart.text, cedarStart.kind);
  db.exec('COMMIT');

  for (const next of [fromLan, fromPublic]) {
    assert.deepEqual(await next(), {type: 'session', seq: 4,
      data: session('main', 'idle', override, [first, tool, done])});
    assert.deepEqual(await next(), {type: 'session', seq: 5,
      data: session('cedar', 'running', unbound, [cedarStart])});
  }

  const connectedLater = await stream(origin, {Cookie});
  assert.equal((await connectedLater()).seq, 5);
  const logout = await request(publicOrigin, {Authorization, Origin: publicOrigin}, '/api/logout', 'POST');
  assert.equal(logout.statusCode, 200);
  logout.resume();
  assert.equal(await fromPublic(), undefined);
  const reconfigured = {...override, effort: 'low', fast: false};
  db.exec('BEGIN');
  saveThread.run('main-thread', JSON.stringify(reconfigured));
  setState.run('main', 'idle', done.text);
  db.exec('COMMIT');
  const cedarDone = {seq: 7, text: '处理完成', kind: 'response'};
  write('cedar', 'idle', cedarDone.text, cedarDone.kind);
  for (const next of [fromLan, connectedLater]) {
    assert.deepEqual(await next(), {type: 'session', seq: 6,
      data: session('main', 'idle', reconfigured, [first, tool, done])});
    assert.deepEqual(await next(), {type: 'session', seq: 7,
      data: session('cedar', 'idle', unbound, [cedarStart, cedarDone])});
  }
  // Token updates have their own SSE cursors and preserve the three actual activities.
  for (const [contextUsed, contextWindow, contextPercent] of [[0, 100, 0], [5, null, null], [120, 100, 100]]) {
    db.exec('BEGIN');
    saveUsage.run('main-thread', JSON.stringify({recent: contextUsed, total: 50000, window: contextWindow}));
    const {lastInsertRowid} = setState.run('main', 'idle', done.text);
    db.exec('COMMIT');
    const expected = session('main', 'idle', reconfigured, [first, tool, done], {contextUsed, contextWindow, contextPercent});
    for (const next of [fromLan, connectedLater]) {
      assert.deepEqual(await next(), {type: 'session', seq: lastInsertRowid, data: expected});
    }
  }

  await t.test('badge counts only running Chat entries and stops on logout', async () => {
    const url = '/api/overview/events?view=chat-badge';
    const headers = {Authorization:'Bearer ' + loginSessions.issue(publicOrigin)};
    for (const [auth, status] of [[{}, 401], [{...headers, Origin:origin}, 403]]) {
      const rejected = await request(publicOrigin, auth, url);
      assert.equal(rejected.statusCode, status);
      rejected.resume();
    }
    setState.run('internal-only', 'running', 'must not leak');
    setState.run('main', 'queued', 'not running yet');
    const read = await stream(publicOrigin, headers, url);
    assert.deepEqual((await read()).data, {count:0});
    setState.run('internal-only', 'idle', null);
    setState.run('main', 'running', 'private activity');
    const busy = await read();
    assert.equal(busy.type, 'badge');
    assert.deepEqual(busy.data, {count:1});
    setState.run('internal-only', 'running', null);
    setState.run('main', 'running', 'changed activity');
    setState.run('main', 'idle', null);
    assert.deepEqual((await read()).data, {count:0});
    const logout = await request(publicOrigin, {...headers, Origin:publicOrigin}, '/api/logout', 'POST');
    logout.resume();
    assert.equal(await read(), undefined);
  });

  await t.test('the badge includes entries beyond the six recent tabs', () => {
    const ids = Array.from({length:8}, (_, i) => 'chat-' + i);
    const badge = createChatBadgeStream(overviewDatabase, ids);
    const count = () => badge.read(feed => feed.initial().position.count);
    setState.run('internal-only', 'running', null);
    for (const id of ids) setState.run(id, 'running', null);
    assert.equal(count(), 8);
    setState.run(ids[7], 'queued', null);
    assert.equal(count(), 7);
    for (const id of ids.slice(0, 6)) setState.run(id, 'idle', null);
    assert.equal(count(), 1);
  });
});
