import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {decide, model} from '../src/tools/jev.mjs';
import {decisionUsage, recordDecision} from '../src/tools/decision-usage.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-jev-'));
  t.after(() => fs.rmSync(directory, {recursive:true,force:true}));
  const folder = path.join(directory, 'state/worldmonitor/private');
  fs.mkdirSync(folder, {recursive:true});
  fs.writeFileSync(path.join(folder, 'openrouter-embeddings.key'), 'fixture-only\n');
  return directory;
}

const spec = {state:{text:'解释两者的关系'}, questions:{
  explain:{type:'noul', instructions:'要解释吗？'},
  intent:{type:'choice',instructions:'意图是什么？',criteria:{explain:'解释',draw:'作图'}},
  clarity:{type:'score', instructions:'是否明确？',criteria:['模糊','明确']},
}};
const answers = {explain:{type:'noul',noul:0.99},clarity:{type:'score',score:0.92},
  intent:{type:'choice',choice:'explain',probabilities:{explain:0.99,draw:0.01}}};

test('Jev uses one fixed Decisions endpoint and keeps credentials out of the request body and result', async t => {
  const directory = fixture(t);
  let sent;
  const result = await decide({...spec, model:'other', url:'not-used'}, {directory, fetchImpl:async (url, init) => {
    sent = {url, ...init};
    return Response.json({model:model+'-version', answers, usage:{cost:0.0001}, private:'fixture-only'});
  }});
  assert.equal(sent.url,'https://openrouter.ai/api/alpha/decisions');
  assert.equal(sent.method,'POST');
  assert.equal(sent.redirect,'error');
  assert.equal(sent.headers.Authorization,'Bearer fixture-only');
  assert.ok(sent.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(sent.body), {model, state:JSON.stringify(spec.state), questions:spec.questions});
  assert.deepEqual(result.answers,answers);
  assert.equal(result.cost,0.0001);
  assert.doesNotMatch(JSON.stringify(result),/fixture-only/);
  const data = decisionUsage(directory);
  assert.equal(data.today.calls,1);
  assert.equal(data.today.judgments,3);
  assert.equal(data.today.cost,0.0001);
  assert.equal(data.sources.find(row => row.id === 'general').total.calls,1);
  assert.doesNotMatch(JSON.stringify(data), /fixture-only|意图是什么/);
});

test('usage groups by source, Shanghai day and month, preserving missing charges and tiny costs', t => {
  const dir = fixture(t);
  const now = Date.parse('2026-12-02T00:00:00+08:00');
  assert.equal(decisionUsage(dir,now).total.calls,0);
  const write = (source, when, judgments, cost) => recordDecision(dir,
    {source, judgments, elapsedMs:20, cost, timedOut:!judgments},when);
  write('world-framing',now-86400001,10,.000000123);
  write('world-event',now-1,2,.000000456);
  write('board',now,8,.000000789);
  write('board',now,0,undefined);
  const usage = decisionUsage(dir,now);
  assert.equal(usage.since,now-86400001);
  assert.deepEqual(usage.today,{calls:2, judgments:8, failures:1, timeouts:1, elapsedMs:40, cost:.000000789, unpriced:1});
  assert.deepEqual(usage.sources.find(row=>row.id==='board').today,usage.today);
  assert.deepEqual([usage.month.calls,usage.month.judgments,usage.month.cost],[3,10,.000001245]);
  assert.deepEqual([usage.total.calls,usage.total.judgments,usage.total.cost],[4,20,.000001368]);
});

test('missing questions, invalid probabilities, network and HTTP errors fail without echoing provider details', async t => {
  const directory = fixture(t);
  for (const invalid of [{}, {...answers, explain:{type:'noul',noul:1.3}},
    {...answers,intent:{...answers.intent,probabilities:{explain:0.99,draw:0.9}}}]) {
    await assert.rejects(decide(spec,{directory,fetchImpl:async () => Response.json({answers:invalid})}),/有效/);
  }
  const fetchImpl = async () => new Response('fixture-only',{status:429});
  await assert.rejects(decide(spec, {directory,fetchImpl}), /^Error: Jev 请求失败（HTTP 429）。$/);
  const fail = async () => { throw Error('fixture-only'); };
  await assert.rejects(decide(spec,{directory,fetchImpl:fail,signal:AbortSignal.abort()}), /超时/);
  await assert.rejects(decide(spec,{directory,fetchImpl:fail}), /^Error: Jev 请求失败或响应无效。$/);
  await assert.rejects(decide(spec,{directory:path.join(directory,'empty'),fetchImpl:fail}), /密钥/);
});
