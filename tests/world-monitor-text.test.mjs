import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {startWorldMonitorText} from '../src/tools/world-monitor-text.mjs';

const messages = [{role:'system',content:'Keep the labels.\n只返回 JSON。'}, {role:'user',content:'  News 标题  '}];

test('job identity, restart recovery and tier selection preserve the original messages', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loom-world-text-'));
  const filename = path.join(dir,'text.sqlite');
  const worker = new DatabaseSync(filename);
  worker.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,tier TEXT,operation TEXT,payload TEXT,state TEXT,worker TEXT,
    content TEXT,error TEXT,created INTEGER,updated INTEGER,rejections INTEGER NOT NULL DEFAULT 0)`);
  let bridge = await startWorldMonitorText(filename);
  t.after(async () => { await bridge.close(); worker.close(); rmSync(dir, {recursive:true,force:true}); });
  const post = (body, headers = {}, route = '/jobs') => fetch(bridge.url + route, {method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer ' + bridge.token,...headers}, body:JSON.stringify(body)});
  const lookup = body => post(body, {}, '/jobs/lookup');
  const reject = (id, content, version) => post({content},
    version == null ? {} : {'if-match':JSON.stringify(String(version))}, '/jobs/' + id + '/reject');
  const get = id => fetch(bridge.url + '/jobs/' + id, {headers:{authorization:'Bearer ' + bridge.token}});

  const job = {operation:'classify', messages, temperature:0, maxTokens:200};
  assert.equal((await lookup(job)).status,404);
  assert.equal(worker.prepare('SELECT count(*) AS n FROM jobs').get().n,0);
  const submitted = await Promise.all(Array.from({length:8}, async () => {
    const r = await post(job);
    assert.equal(r.status,202);
    return (await r.json()).id;
  }));
  assert.equal(new Set(submitted).size,1);
  const [id] = submitted;
  const row = worker.prepare('SELECT * FROM jobs').get();
  assert.equal(row.id,id);
  assert.equal(row.tier,'luna');
  assert.deepEqual(JSON.parse(row.payload),job);
  assert.equal(row.state,'queued');
  assert.equal(worker.prepare('SELECT count(*) AS n FROM jobs').get().n,1);
  assert.match(row.id,/^[0-9a-f]{64}$/);
  assert.deepEqual(await (await lookup(job)).json(),{id,state:'queued',tier:'luna'});

  assert.notEqual((await (await post({...job,messages:[...messages].reverse()})).json()).id,id);
  assert.notEqual((await (await post({...job,temperature:0.1})).json()).id,id);
  const sampled = {...job,topP:0.9};
  assert.equal((await lookup(sampled)).status,404);
  const sampledId = (await (await post(sampled)).json()).id;
  assert.notEqual(sampledId,id);
  assert.deepEqual(JSON.parse(worker.prepare('SELECT payload FROM jobs WHERE id=?').get(sampledId).payload),sampled);
  const formatted = {...job, responseFormat:{type:'json_object'}};
  const formattedId = (await (await post(formatted)).json()).id;
  assert.notEqual(formattedId,id);
  assert.deepEqual(JSON.parse(worker.prepare('SELECT payload FROM jobs WHERE id=?').get(formattedId).payload),formatted);
  for (const [operation,tier] of [['translate','terra'],['summarize','terra'],['synthesize','sol']]) {
    const data = await (await post({...job,operation})).json();
    assert.equal(worker.prepare('SELECT tier FROM jobs WHERE id=?').get(data.id).tier,tier);
  }
  worker.prepare("UPDATE jobs SET state='running',worker='wm-luna-01' WHERE id=?").run(id);
  assert.deepEqual(await (await get(id)).json(),{id,state:'running',tier:'luna'});
  assert.deepEqual(await (await lookup(job)).json(),{id,state:'running',tier:'luna'});
  const oldToken = bridge.token;
  await bridge.close();
  bridge = await startWorldMonitorText(filename);
  assert.equal((await post(job,{authorization:'Bearer ' + oldToken})).status,401);
  assert.deepEqual(await (await post({messages, maxTokens:200, temperature:0, operation:'classify'})).json(),{id,state:'running',tier:'luna'});
  worker.prepare("UPDATE jobs SET state='done',content=? WHERE id=?").run('{"notice":"已接收"}',id);
  assert.deepEqual(await (await get(id)).json(),{id,state:'done',tier:'luna',content:'{"notice":"已接收"}',resultVersion:0});
  assert.deepEqual(await (await lookup(job)).json(),await (await get(id)).json());
  worker.prepare("UPDATE jobs SET state='failed',error='unavailable' WHERE id=?").run(id);
  assert.deepEqual(await (await lookup(job)).json(),{id,state:'failed',tier:'luna',error:'unavailable'});
  worker.prepare("UPDATE jobs SET state='interrupted',error='restart' WHERE id=?").run(id);
  assert.deepEqual(await (await post(job)).json(),{id,state:'interrupted',tier:'luna',error:'restart'});
  assert.deepEqual(await (await lookup(job)).json(),await (await get(id)).json());
  assert.equal((await get('f'.repeat(64))).status,404);
  const rejected = await (await post({...job,messages:[{role:'user',content:'retry validation'}]})).json();
  const finish = worker.prepare("UPDATE jobs SET state='done',worker='wm-luna-01',content=? WHERE id=?");
  finish.run('bad',rejected.id);
  assert.equal((await reject(rejected.id,'bad')).status,428);
  assert.equal((await (await reject(rejected.id,'different',0)).json()).state,'done');
  const rejections = await Promise.all([reject(rejected.id,'bad',0),reject(rejected.id,'bad',0)]);
  for (const result of rejections) assert.equal((await result.json()).state,'queued');
  const record = () => worker.prepare('SELECT rejections,state,worker,content FROM jobs WHERE id=?').get(rejected.id);
  assert.deepEqual({...record()},{rejections:1,state:'queued',worker:null,content:null});
  finish.run('bad',rejected.id);
  await bridge.close();
  bridge = await startWorldMonitorText(filename);
  const newVersion = await (await reject(rejected.id,'bad',0)).json();
  assert.equal(newVersion.state,'done');
  assert.equal(newVersion.resultVersion,1);
  assert.equal((await (await reject(rejected.id,'bad',newVersion.resultVersion)).json()).state,'failed');
  assert.deepEqual({...record()},{rejections:2,state:'failed',worker:null,content:null});
  assert.equal((await (await reject(rejected.id,'bad',newVersion.resultVersion)).json()).state,'failed');
  assert.equal(record().rejections,2);
  assert.equal((await (await reject(id,'{"notice":"已接收"}',0)).json()).state,'interrupted');
  for (const invalid of [{...job,model:'arbitrary'}, {...job,operation:'arbitrary'},
    {...job,messages:[{role:'user',content:7}]}, {...job,maxTokens:-1}, {...job,temperature:3}, {...job,topP:1.1}])
    assert.equal((await post(invalid)).status,400);
  assert.equal((await post(job,{authorization:'Bearer invalid'})).status,401);
  assert.equal((await post(job,{origin:'https://example.test'})).status,403);
  assert.equal((await post(job,{'sec-fetch-site':'same-site'})).status,403);
  assert.equal((await post(job,{'content-type':'text/plain'})).status,415);
  assert.equal((await post({...job,messages:[{role:'user',content:'x'.repeat(513*1024)}]})).status,413);
});
