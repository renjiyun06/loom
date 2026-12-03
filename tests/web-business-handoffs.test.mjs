import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {businessHandoffs, maxBusinessCursorLength} from '../src/web/business-handoffs.mjs';

const stamp = '2026-12-02T12:00:00.100+00:00';
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-business-handoffs-'));
  const requests = path.join(dir,'requests.sqlite'), sessions = path.join(dir,'sessions.sqlite');
  const r = new DatabaseSync(requests), s = new DatabaseSync(sessions);
  t.after(async () => {
    r.close(); s.close();
    await fs.unlink(requests); await fs.unlink(sessions); await fs.rmdir(dir);
  });
  r.exec(`CREATE TABLE session_requests(id TEXT PRIMARY KEY,sender TEXT,recipient TEXT,state TEXT,outcome TEXT,
    request_json TEXT,returned_json TEXT,result_json TEXT,created_at TEXT,updated_at TEXT,work_call_id TEXT,notification_call_id TEXT)`);
  s.exec(`CREATE TABLE calls(request_id TEXT PRIMARY KEY,state TEXT,request_json TEXT,result_json TEXT);
    CREATE TABLE loom_activities(call_id TEXT,item_id TEXT,data TEXT,UNIQUE(call_id,item_id))`);
  const add = (id,state = 'pending') => r.prepare("INSERT INTO session_requests VALUES (?,'main','cedar',?,?,?,NULL,?,?,?,?,?)")
    .run(id,state,state === 'delivered' ? 'succeeded' : null,JSON.stringify('请求 ' + id),
      state === 'delivered' ? 'null' : null,stamp,stamp,id+'-w',id+'-n');
  function receipt(id,call,selector,businessId = id) {
    s.prepare("INSERT INTO calls VALUES (?,'started',?,NULL)").run(call,JSON.stringify({
      action:'ask',activityDescription:{businessType:'sessionRequest',businessId,selector},
    }));
    s.prepare("INSERT INTO loom_activities VALUES (?,'web-call-request',?)").run(call,JSON.stringify({at:stamp}));
  }
  return {r,s,requests,sessions,add,receipt,read: options => businessHandoffs(requests,sessions,options)};
}

test('registration and settlement between two reads survives paging, equal times and a fresh Node process', async t => {
  const f = await fixture(t);
  const initial = f.read({limit:2});
  assert.deepEqual(initial.events,[]);
  for (const id of ['one','two','three','四"五']) {
    f.add(id,'delivered');
    f.receipt(id,id+'-w','handleSessionRequest:');
    f.receipt(id,id+'-n','receiveSessionResponse:');
  }
  const first = f.read({cursor:initial.cursor,limit:2});
  assert.equal(first.hasMore,true);
  const moduleUrl = new URL('../src/web/business-handoffs.mjs',import.meta.url).href;
  const resumed = spawnSync(process.execPath,['--input-type=module','-e',
    "const [u,r,s,c]=process.argv.slice(1); const m=await import(u); console.log(JSON.stringify(m.businessHandoffs(r,s,{cursor:c,limit:2})));",
    moduleUrl,f.requests,f.sessions,first.cursor],{encoding:'utf8'});
  assert.equal(resumed.status,0,resumed.stderr);
  const second = JSON.parse(resumed.stdout);
  assert.equal(second.hasMore,false);
  const events = [...first.events,...second.events];
  assert.equal(new Set(events.map(e => e.key)).size,20);
  for (const id of ['one','two','three','四"五']) {
    const group = events.filter(e => e.requestId === id);
    assert.deepEqual(group.map(e => e.kind),['submitted','workStarted','result','returnStarted','acknowledged']);
    assert.equal(group[2].at,null);
    assert.equal(group[1].at,stamp);
    assert.equal(group[4].at,stamp);
    assert.equal(group[2].outcome,'succeeded');
  }
  assert.equal(f.read({cursor:second.cursor}).events.length,0);
  assert.deepEqual(f.read().recent[0].events,events.slice(-5));
  assert.deepEqual(f.read().events,[]);
});

test('an old request outside recent is watched, with only matching admissions and persisted outcomes exposed', async t => {
  const f = await fixture(t);
  f.add('older');
  f.add('newer','delivered');
  const preview = '确认\u0000第二行';
  f.r.prepare('UPDATE session_requests SET request_json=? WHERE id=?').run(JSON.stringify(preview), 'newer');
  const initial = f.read({limit:1});
  assert.equal(initial.recent[0].id,'newer');
  assert.equal(initial.recent[0].requestPreview, preview);
  const update = sql => f.r.exec("UPDATE session_requests SET " + sql + " WHERE id='older'");
  update("state='running'");
  f.receipt('older','older-w','handleSessionRequest:','unrelated');
  f.receipt('older','older-n','correctAndReplyTo:usingContext:publishCorrection:');
  const noAdmission = f.read({cursor:initial.cursor,limit:1});
  assert.deepEqual(noAdmission.events,[]);
  update("returned_json='null'");
  const result = f.read({cursor:noAdmission.cursor});
  assert.deepEqual(result.events.map(e => [e.kind,e.at,e.outcome]),[['result',stamp,'succeeded']]);
  update("state='notification_unknown',returned_json=NULL,result_json='null',outcome='succeeded'");
  const unknown = f.read({cursor:result.cursor});
  assert.deepEqual(unknown.events.map(e => e.kind),['deliveryUnknown']);
  update("state='delivered'");
  const resolved = f.read({cursor:unknown.cursor,limit:1});
  assert.deepEqual(resolved.events.map(e => e.kind),['acknowledged']);
  assert.equal(f.read({cursor:resolved.cursor}).events.length,0);
});

test('failed work preserves its actual outcome and unknown event times, absent receipts do not invent starts', async t => {
  const f = await fixture(t);
  f.add('failed');
  f.r.exec("UPDATE session_requests SET state='ready',outcome='failed',result_json='null'");
  const row = f.read().recent[0];
  assert.equal(row.hasResult,false);
  assert.deepEqual(row.events.map(e => [e.kind,e.outcome,e.at]),[
    ['submitted',null,stamp],['result','failed',null],
  ]);
});

test('large outstanding sets reconcile in bounded pages and include both old completions and later arrivals', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 120; i++) f.add('long-'+i);
  let page = f.read({limit:7});
  assert.deepEqual(page.events,[]);
  const observed = new Set();
  function next() {
    assert(page.cursor.length <= maxBusinessCursorLength);
    page = f.read({cursor:page.cursor,limit:7});
    for (const e of page.events) if (e.kind === 'acknowledged') observed.add(e.requestId);
  }
  next();
  assert.equal(page.reconciled,true);
  assert(page.hasMore);
  f.add('new-on-sweep','delivered');
  f.r.exec("UPDATE session_requests SET state='delivered',outcome='succeeded',result_json='null'");
  for (let i=0; i < 90 && observed.size < 121; i++) next();
  assert.equal(observed.size,121);
  assert(observed.has('long-0') && observed.has('new-on-sweep'));
  for (let i=0; i<25 && page.hasMore; i++) next();
  next();
  assert.deepEqual(page.events,[]);
});

test('validates cursor shape, size and limits; an absent source is never created', async t => {
  const f = await fixture(t);
  const missing = f.requests + '.missing';
  const first = businessHandoffs(missing,missing);
  assert.deepEqual(first.recent,[]);
  assert.equal(businessHandoffs(missing,missing,{cursor:first.cursor}).cursor,first.cursor);
  await assert.rejects(fs.stat(missing),{code:'ENOENT'});
  const token = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  for(const cursor of ['',42,'??','a'.repeat(2049),token([1,9,[[10,1]],null]),token([1,1,[[1,64]],null]),
    token([1,2,[[1,1],[1,2]],null]),token([1,3,[],[4,0]])]) {
    assert.throws(() => f.read({cursor}),RangeError);
  }
  for (const limit of [0,101,'10',1.5]) assert.throws(() => f.read({limit}),RangeError);
});
