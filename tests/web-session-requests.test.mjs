import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createHandler} from '../src/web/server.mjs';
import {sessionRequestDetail, sessionRequestsPage, sessionRequestTopology} from '../src/web/session-requests-reader.mjs';

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-session-requests-test-'));
  const file = path.join(directory, 'requests.sqlite');
  const db = new DatabaseSync(file);
  t.after(async () => {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) await fs.rm(file + suffix, {force: true});
    await fs.rmdir(directory);
  });
  return {file, db};
}

function populate(db) {
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE session_requests (id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, request_json TEXT,
      origin_call_id TEXT, state TEXT, claim TEXT, work_call_id TEXT, notification_call_id TEXT,
      returned_json TEXT, outcome TEXT, result_json TEXT, error TEXT, notification_error TEXT, created_at TEXT, updated_at TEXT)`);
  const insert = db.prepare(`INSERT INTO session_requests (id,sender,recipient,request_json,origin_call_id,state,claim,
    work_call_id,notification_call_id,returned_json,outcome,result_json,error,notification_error,created_at,updated_at)
    VALUES (:id,'main','worker',:request,'origin-call',:state,'secret-claim',:work,:notification,:returned,:outcome,:result,
      :error,:notificationError,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`);
  function add(id, state, other = {}) {
    insert.run({id, state, request: '"待办"', work: null, notification: null,
      returned: null, outcome: null, result: null, error: null, notificationError: null, ...other});
  }
  add('未开始','pending');
  add('已办理/1','delivered', {outcome: 'succeeded', result: 'null'});
  add('未返回','running', {work: 'transport-only'});
  add('已保存','running', {work: 'work-call', returned: 'null', request: JSON.stringify('🙂'.repeat(174) + 'SECRET')});
  add('已中断','delivered', {outcome: 'interrupted', result: 'null', error: '办理中断'});
  add('待回送','ready', {outcome: 'failed', result: 'null', error: '办理失败', notificationError: '正在重试'});
  add('回送中','notifying', {outcome: 'succeeded', result: 'false', notification: 'notification-call'});
  add('已确认','notifying', {outcome: 'failed', result: 'null', error: '失败', returned: 'true'});
  add('送达未知','notification_unknown', {outcome: 'succeeded', result: '{"details":[1,true]}',
    request: '{"task":["a",null]}', notification: 'last-call', notificationError: '送达情况待核实'});
}

function populateRegistry(db) {
  db.exec(`CREATE TABLE loom_sessions(id TEXT PRIMARY KEY, client_key TEXT UNIQUE);
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE calls(request_id TEXT PRIMARY KEY, state TEXT, request_json TEXT, result_json TEXT);
    INSERT INTO loom_sessions VALUES ('worker','worker-client'),('main','default'),('idle','idle-client')`);
}

test('uninitialized stores stay empty and absent files are never created', async t => {
  const {db, file} = await fixture(t);
  const missing = file + '.missing';
  for (const source of [missing, file]) {
    assert.deepEqual(sessionRequestsPage(source, null, 30), {active: [], history: [], nextBefore: null});
    assert.equal(sessionRequestDetail(source, 'absent'), null);
    assert.deepEqual(sessionRequestTopology(source, source), {sessions: [], active: []});
  }
  await assert.rejects(fs.stat(missing), {code: 'ENOENT'});
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all(), []);
});

test('topology includes idle sessions, only unfinished returns, and verifies the owner and admission of each call', async t => {
  const requests = await fixture(t);
  const registry = await fixture(t);
  populateRegistry(registry.db);
  const read = () => sessionRequestTopology(requests.file, registry.file);
  assert.deepEqual(read(), {sessions: ['main', 'idle', 'worker'], active: []});
  populate(requests.db);
  const lookup = (id, field = 'workQueueState') => read().active.find(row => row.id === id)?.[field];
  const addCall = (id, key, state) => registry.db.prepare('INSERT INTO calls VALUES(?,?,?,NULL)')
    .run(id, state, JSON.stringify({clientKey: key}));
  addCall('unrelated', 'worker-client', 'started');
  addCall('notification-call', 'default', 'started');
  assert.deepEqual(read().active.map(row => row.id), ['回送中', '待回送', '已保存', '未返回', '未开始']);
  assert.equal(lookup('未开始'), 'queued');
  assert.equal(lookup('未返回'), null);
  assert.equal(lookup('回送中', 'notificationQueueState'), 'running');
  assert.equal(lookup('已保存'), null);
  assert.equal(lookup('待回送'), null);
  assert(!JSON.stringify(read()).includes('secret-claim'));
  assert(!JSON.stringify(read()).includes('SECRET'));
  addCall('transport-only', 'idle-client', 'started');
  assert.equal(lookup('未返回'), null);
  registry.db.prepare('UPDATE calls SET request_json=? WHERE request_id=?')
    .run(JSON.stringify({clientKey: 'worker-client'}), 'transport-only');
  assert.equal(lookup('未返回'), 'running');
  registry.db.exec("INSERT INTO meta VALUES ('paused-session/worker-client','1')");
  assert.equal(lookup('未返回'), 'queued');
  registry.db.exec("DELETE FROM meta; UPDATE calls SET state='completed' WHERE request_id='transport-only'");
  assert.equal(lookup('未返回'), null);
  requests.db.exec("UPDATE session_requests SET returned_json='true' WHERE id='回送中'");
  assert.equal(lookup('回送中'), undefined);
  assert(!Object.hasOwn(read(), 'history'));
});

test('every page includes all active records, keyset history, bounded previews and only public fields', async t => {
  const {db, file} = await fixture(t);
  populate(db);
  const page = sessionRequestsPage(file, null, 2);
  const activeIds = ['已确认', '回送中', '待回送', '已保存', '未返回', '未开始'];
  assert.deepEqual(page.active.map(item => item.id), activeIds);
  assert.deepEqual(page.history.map(item => item.id), ['送达未知', '已中断']);
  assert.equal(page.nextBefore, 5);
  const staged = page.active.find(item => item.id === '已保存');
  assert.deepEqual(staged, {id: '已保存', from: 'main', to: 'worker', state: 'running', outcome: null, hasResult: true,
    acknowledged: false, originCallId: 'origin-call', workCallId: 'work-call', notificationCallId: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', requestPreview: '🙂'.repeat(160) + '…'});
  assert(!JSON.stringify(page).includes('secret-claim'));
  assert(!JSON.stringify(page).includes('SECRET'));
  assert(!JSON.stringify(page).includes('送达情况待核实'));
  assert(!JSON.stringify(page).includes('details'));
  const old = sessionRequestsPage(file, page.nextBefore, 2);
  assert.deepEqual(old.active.map(item => item.id), activeIds);
  assert.deepEqual(old.history.map(item => item.id), ['已办理/1']);
  assert.equal(old.nextBefore, null);
  assert.equal(sessionRequestsPage(file, 1, 2).history.length, 0);
});

test('work returns including JSON null and false survive independently of outcome notification and transport IDs', async t => {
  const {db, file} = await fixture(t);
  populate(db);
  const detail = id => sessionRequestDetail(file, id);
  for (const id of ['已保存', '已办理/1']) {
    assert.equal(detail(id).hasResult, true);
    assert.equal(detail(id).result, null);
  }
  const started = detail('未返回');
  assert.equal(started.workCallId, 'transport-only');
  assert.equal(started.hasResult, false);
  assert.equal(started.outcome, null);
  const stagedAck = detail('已确认');
  assert.equal(stagedAck.acknowledged, true);
  assert.equal(stagedAck.hasResult, false);
  assert.equal(stagedAck.result, null);
  assert.equal(stagedAck.outcome, 'failed');
  const inFlight = detail('回送中');
  assert.equal(inFlight.notificationCallId, 'notification-call');
  assert.equal(inFlight.acknowledged, false);
  assert.equal(inFlight.result, false);
  assert.equal(detail('已中断').hasResult, false);
  assert.equal(detail('待回送').notificationError, '正在重试');
  const unknown = detail('送达未知');
  assert.deepEqual(unknown.result, {details: [1, true]});
  assert.deepEqual(unknown.request, {task: ['a', null]});
  assert.equal(unknown.acknowledged, false);
  assert.equal(unknown.notificationError, '送达情况待核实');
  assert.equal(detail('does-not-exist'), null);
});

test('previews handle escaped control characters, escaped surrogate pairs, and a partial trailing escape', async t => {
  const {db, file} = await fixture(t);
  populate(db);
  const update = db.prepare("UPDATE session_requests SET request_json=? WHERE id='已保存'");
  const preview = () => sessionRequestsPage(file, null, 1).active.find(item => item.id === '已保存').requestPreview;
  const short = '\0引号"换行\n斜杠\\';
  update.run(JSON.stringify(short));
  assert.equal(preview(), short);
  const escaped = '\\ud83d\\ude42';
  update.run('"' + escaped.repeat(160) + '"');
  assert.equal(preview(), '🙂'.repeat(160));
  update.run('"x' + escaped.repeat(400) + '"');
  assert.equal(preview(), 'x' + '🙂'.repeat(159) + '…');
});

test('the selected record follows late delivery and later acknowledgement outside the history window', async t => {
  const {db, file} = await fixture(t);
  populate(db);
  const id = '未开始';
  const watch = () => sessionRequestsPage(file, null, 1, id);
  const head = watch();
  assert(head.active.some(item => item.id === id));
  assert.equal(head.watched, undefined);
  db.prepare(`UPDATE session_requests SET state='notification_unknown',outcome='succeeded',result_json=?,
    notification_error='unknown' WHERE id=?`).run('"full result"', id);
  const closed = watch();
  assert.deepEqual(closed.history, head.history);
  assert.equal(closed.nextBefore, head.nextBefore);
  assert(!closed.active.some(item => item.id === id));
  assert.equal(closed.watched.id, id);
  assert.equal(closed.watched.state, 'notification_unknown');
  assert.equal(closed.watched.hasResult, true);
  assert.equal(closed.watched.acknowledged, false);
  assert.equal(closed.watched.result, undefined);
  db.prepare("UPDATE session_requests SET state='delivered',notification_error=NULL WHERE id=?").run(id);
  assert.equal(watch().watched.acknowledged, true);
  assert.equal(sessionRequestDetail(file, id).result, 'full result');
  const lastPage = sessionRequestsPage(file, 2, 1, id);
  assert.equal(lastPage.history[0].id, id);
  assert.equal(lastPage.watched, undefined);
  assert.equal(sessionRequestsPage(file, null, 1, '不存在').watched, null);
});

test('HTTP requires the matching origin and login, validates pagination and IDs, and only serves GET', async t => {
  const {db, file} = await fixture(t);
  populate(db);
  const registry = await fixture(t);
  populateRegistry(registry.db);
  const lan = 'https://192.168.1.1:8443';
  const publicOrigin = 'https://example.org';
  const lanToken = 'a'.repeat(43), publicToken = 'b'.repeat(43);
  const loginSessions = {expiry: (token, origin) => ((origin === lan && token === lanToken) ||
    (origin === publicOrigin && token === publicToken)) ? Date.now() + 60_000 : null};
  const handler = createHandler({origin: lan, publicOrigin, username: 'loom', passwordSalt: '0'.repeat(32),
    passwordHash: '0'.repeat(64), loginSessions, sessionRequestsDatabase: file, overviewDatabase: registry.file}, {});
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const cookie = {Cookie: '__Host-loom-web=' + lanToken};
  const bearer = {Authorization: 'Bearer ' + publicToken};
  const request = (origin, route, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({hostname: '127.0.0.1', port: server.address().port, path: route, method,
      headers: {Host: new URL(origin).host, ...headers}}, response => {
      let body = '';
      response.setEncoding('utf8').on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({status: response.statusCode, headers: response.headers, body: JSON.parse(body)}));
      response.on('error', reject);
    });
    req.on('error', reject).end();
  });
  const list = '/api/session-requests';
  const detail = list + '/detail?id=' + encodeURIComponent('已办理/1');
  const topology = list + '/topology';
  for (const route of [list, detail, topology]) {
    assert.equal((await request(lan, route)).status, 401);
    assert.equal((await request(publicOrigin, route, cookie)).status, 401);
    assert.equal((await request(lan, route, bearer)).status, 401);
    assert.equal((await request(lan, route, {...cookie, Origin: publicOrigin})).status, 403);
    assert.equal((await request(publicOrigin, route, {...bearer, 'Sec-Fetch-Site': 'cross-site'})).status, 403);
    const reply = await request(publicOrigin, route, {...bearer, Origin: publicOrigin});
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.equal((await request(lan, route, cookie, 'POST')).status, 404);
  }
  assert.equal((await request(lan, detail, cookie)).body.id, '已办理/1');
  assert.deepEqual((await request(lan, topology, cookie)).body.sessions, ['main', 'idle', 'worker']);
  assert.equal((await request(lan, topology + '?before=1', cookie)).status, 400);
  assert.equal((await request(lan, list + '?limit=1', cookie)).body.active.length, 6);
  assert.equal((await request(lan, list + '?limit=1&watch=' + encodeURIComponent('已办理/1'), cookie)).body.watched.id, '已办理/1');
  for (const query of ['?limit=0', '?limit=101', '?before=1.5', '?before=9007199254740992',
    '?limit=2&limit=3', '?cursor=x', '?watch=%20', '?watch=x&watch=y', '/detail', '/detail?id=%20',
    '/detail?id=%00x', '/detail?id=x&id=y']) {
    assert.equal((await request(lan, list + query, cookie)).status, 400, query);
  }
  assert.equal((await request(lan, list + '/detail?id=absent', cookie)).status, 404);
  db.exec('ALTER TABLE session_requests RENAME COLUMN recipient TO missing_column');
  const unavailable = await request(lan, list, cookie);
  assert.equal(unavailable.status, 503);
  assert(!JSON.stringify(unavailable.body).includes('recipient'));
  assert.equal((await request(lan, topology, cookie)).status, 503);
});
