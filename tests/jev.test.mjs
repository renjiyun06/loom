import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {decide, model} from '../src/tools/jev.mjs';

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
