import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {startWorldMonitorText} from '../src/tools/world-monitor-text.mjs';
import {newsDecision} from '../src/tools/world-monitor-decisions.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {EMBED_MODEL, EMBED_DIMS, loomEmbeddingRoute} from '../third_party/worldmonitor/scripts/lib/brief-dedup-consts.mjs';
import {embedBatch} from '../third_party/worldmonitor/scripts/lib/brief-embedding.mjs';

const messages = [{role:'system',content:'Keep the labels.\n只返回 JSON。'}, {role:'user',content:'  News 标题  '}];

test('embedding relay bounds concurrent provider calls and persists successful output statistics', async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'loom-wm-embed-'));
  const file = path.join(dir,'text.sqlite');
  const credential = 'test-provider-key';
  const gate = Promise.withResolvers();
  let peak = 0, running = 0, malformed = false;
  const embeddingFetch = async (url,init) => {
    assert.equal(url,'https://openrouter.ai/api/v1/embeddings');
    assert.equal(init.headers.Authorization,'Bearer ' + credential);
    peak = Math.max(peak,++running);
    await gate.promise;
    running--;
    const {input} = JSON.parse(init.body);
    return Response.json({data:input.map((_,index) => ({index,embedding:Array(malformed ? 1 : EMBED_DIMS).fill(.5)}))});
  };
  let bridge = await startWorldMonitorText(file,{embeddingKey:credential,embeddingFetch});
  const db = new DatabaseSync(file,{readOnly:true});
  t.after(async () => { gate.resolve(); await bridge.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
  const stats = () => db.prepare('SELECT * FROM embedding_totals').get();
  const post = (input,token = bridge.embeddingToken,signal) => fetch(bridge.url+'/embeddings',{method:'POST',signal,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({model:EMBED_MODEL,dimensions:EMBED_DIMS,input})});
  assert.equal((await post(['item'],bridge.token)).status,401);
  assert.equal((await post([])).status,400);
  assert.throws(() => loomEmbeddingRoute({LOOM_WM_EMBED_URL:'https://example.org/embeddings',LOOM_WM_EMBED_TOKEN:'unused'}));
  const requests = Array.from({length:6},(_,i)=>post(['first '+i,'second '+i]));
  const cancelled = new AbortController();
  for (let i=0; i<100 && stats().queued !== 2; i++) await delay(10);
  assert.equal(stats().running,4);
  assert.equal(stats().queued,2);
  const extra = post(['cancelled'],bridge.embeddingToken,cancelled.signal);
  for (let i=0; i<100 && stats().queued !== 3; i++) await delay(10);
  assert.equal(stats().queued,3);
  cancelled.abort();
  await assert.rejects(extra);
  for (let i=0; i<100 && stats().queued !== 2; i++) await delay(10);
  gate.resolve();
  for (const r of await Promise.all(requests)) { assert.equal(r.status,200); assert.equal((await r.json()).data.length,2); }
  malformed = true;
  assert.equal((await post(['invalid response'])).status,502);
  const row = stats();
  assert.deepEqual([peak,row.calls,row.succeeded,row.failed,row.vectors,row.running,row.queued],[4,7,6,1,12,0,0]);
  assert.ok(row.elapsed_ms > 0);
  await bridge.close();
  bridge = await startWorldMonitorText(file,{embeddingKey:credential,embeddingFetch});
  assert.equal(stats().since,row.since);
  assert.equal(stats().calls,7);
  malformed = false;
  const route = bridge.url+'/embeddings';
  const output = await embedBatch(['public weather bulletin'],{
    env:{LOOM_WM_EMBED_URL:route,LOOM_WM_EMBED_TOKEN:bridge.embeddingToken},
    redisPipeline:async commands => commands.map(()=>({result:null})),
    fetch:(url,init) => {
      assert.equal(url,route);
      assert.equal(init.headers.Authorization,'Bearer ' + bridge.embeddingToken);
      assert.equal(init.redirect,'error');
      return fetch(url,init);
    },
  });
  assert.equal(output[0].length,EMBED_DIMS);
  assert.equal(stats().calls,8);
});

test('a plausible high risk or one uncertain headline defers the original task to Luna', () => {
  const event = newsDecision({operation:'classify',messages},'classify-event');
  const category = {choice:'general',probabilities:{general:1}};
  const level = {choice:'low',probabilities:{low:.8,high:.12,critical:.08}};
  assert.equal(event.format({level,category}),undefined);
  level.probabilities = {low:.9,high:.08,critical:.02};
  assert.deepEqual(event.format({level,category}),{level:'low',category:'general'});
  const batch = newsDecision({operation:'classify',
    messages:[messages[0],{role:'user',content:'Subject country: Canada (CA)\n\nHeadlines:\n1. [en] "First"\n2. [en] "Second"'}],
    responseFormat:{type:'json_schema',json_schema:{name:'headline_framing'}}});
  assert.equal(batch.format({item1:{choice:'neutral',probabilities:{neutral:1}},
    item2:{choice:'critical',probabilities:{critical:.6,neutral:.4}}}),undefined);
});

test('semantic decisions are deduplicated, preserve both news contracts and fall back to Luna', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loom-world-decisions-'));
  const filename = path.join(dir,'text.sqlite'), db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,tier TEXT,operation TEXT,payload TEXT,state TEXT,worker TEXT,
    content TEXT,error TEXT,created INTEGER,updated INTEGER,rejections INTEGER NOT NULL DEFAULT 0)`);
  const calls = [], choice = (label,p=1) => ({choice:label,probabilities:{[label]:p}});
  const judge = async ({state,questions},{source,signal}) => {
    calls.push({source,questions});
    if (state.headline === 'outage') throw Error('unavailable');
    if (state.headline === 'pending') await new Promise(resolve=>signal.addEventListener('abort',resolve));
    signal.throwIfAborted();
    if (state.headlines) return {answers:{item1:choice('neutral'),item2:choice('critical')}};
    const level = state.headline === 'uncertain' ? choice('low',.5) : choice('high');
    return {answers:{level,category:choice('disaster')}};
  };
  let bridge = await startWorldMonitorText(filename,{judge});
  t.after(async () => { await bridge.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
  const request = async (job, route = '/jobs', headers = {}) => {
    const response = await fetch(bridge.url+route, {method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+bridge.token,...headers},body:JSON.stringify(job)});
    return {status:response.status,...await response.json()};
  };
  const event = headline => ({operation:'classify',stage:'classify-event',messages:[messages[0],{role:'user',content:headline}]});
  const first = event('flood');
  assert.equal((await request(first,'/jobs/lookup')).status,404);
  assert.equal(calls.length,0);
  const saved = await Promise.all(Array.from({length:6},()=>request(first)));
  const result = await request(first,'/jobs/lookup');
  assert.ok(saved.every(r=>r.id === result.id));
  assert.equal(calls.length,1);
  assert.equal(calls[0].source,'world-event');
  assert.deepEqual(JSON.parse(result.content),{level:'high',category:'disaster'});
  assert.equal(result.tier,'jev');
  const restricted = {...first,lunaOnly:true};
  assert.equal((await request(restricted,'/jobs/lookup')).status,404);
  const original = await request(restricted);
  assert.notEqual(original.id,result.id);
  assert.equal(original.tier,'luna');
  assert.equal(calls.length,1);
  const rejected = await request({content:result.content},'/jobs/'+result.id+'/reject',{'if-match':'"0"'});
  assert.deepEqual([rejected.tier,rejected.state],['luna','queued']);
  for (const title of ['uncertain','outage']) {
    await request(event(title));
    const fallback = await request(event(title));
    assert.deepEqual([fallback.tier,fallback.state],['luna','queued']);
  }
  const framing = {...event('Subject country: Canada (CA)\n\nHeadlines:\n1. [en] "Market report"\n2. [zh] "批评"'),
    responseFormat:{type:'json_schema',json_schema:{name:'headline_framing'}}};
  delete framing.stage;
  await request(framing);
  const batch = await request(framing);
  assert.equal(calls.at(-1).source,'world-framing');
  assert.deepEqual(JSON.parse(batch.content),{labels:[{id:1,framing:'neutral'},{id:2,framing:'critical'}]});
  // A queued row with no active decision is recoverable without another paid call.
  db.prepare("UPDATE jobs SET tier='jev' WHERE id=?").run(result.id);
  assert.equal((await request(first,'/jobs/lookup')).tier,'luna');
  const pending = await request(event('pending'));
  await bridge.close();
  bridge = await startWorldMonitorText(filename,{judge});
  assert.equal((await request(framing)).content,batch.content);
  assert.equal((await request(event('pending'))).tier,'luna');
  assert.equal(db.prepare('SELECT state FROM jobs WHERE id=?').get(pending.id).state,'queued');
  assert.equal(calls.length,5);
});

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
