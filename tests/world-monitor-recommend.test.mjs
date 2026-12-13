import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startRecommendationService, classifyRecommendations} from '../src/tools/world-monitor-recommend.mjs';

class Pending extends Error {}
const row={url:'https://www.zhihu.com/question/999/answer/111',kind:'回答',
  title:'如何理解导数？',author:'作者',excerpt:'直观地理解。'};
const feed={state:'ready',scanned:50,rows:[row],profile:'/people/test-reader'};
function fixture(t, options) {
  const dir=mkdtempDisposableSync(join(tmpdir(),'recommend-'));
  const service=startRecommendationService(options.classify,Pending,{
    directory:dir.path, tickMs:10, ...options,
  });
  t.after(()=>{service.close();dir.remove();});
  return (action,body,query={})=>service.request(action,query,body);
}
const reply=(matches,inspect=[])=>({content:JSON.stringify({count:1,matches,inspect})});
async function until(check) {
  for(let i=0;i<150;i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out waiting for the recommendation service');
}

test('classifies public text only and rejects malformed or out-of-range model output',async()=>{
  const batch={rules:[{criteria:'数学'}],posts:[{...row,profile:feed.profile,read:true,id:9}]};
  const response=await classifyRecommendations(async (op,job)=>{
    assert.equal(op,'classify');
    assert.deepEqual(job.routingPolicy,{allowedProviders:['loom']});
    const payload=JSON.parse(job.messages[1].content);
    assert.deepEqual(Object.keys(payload.posts[0]).sort(),['author','i','kind','text','title']);
    for(const content of ['bad','{}','{"count":0,"matches":{}}',reply({0:[2]}).content,
      reply({1:[]}).content,reply({0:[0]},[-1]).content,reply({0:[false]}).content])
      assert.equal(job.validate(content),false);
    assert.equal(job.validate(reply({}).content),true);
    return reply({0:[0]});
  },batch);
  assert.deepEqual(response,{result:[[0]],inspect:[]});
});

test('hourly collection coalesces refreshes, deduplicates, retries pending work and shares read state',async t=>{
  let time=Date.now(), polls=0, runs=0;
  const first=Promise.withResolvers();
  const call=fixture(t,{now:()=>time,collect:async(signal,owner,limit)=>{
    polls++;
    assert.equal(owner,polls===1?null:feed.profile);
    assert.equal(limit,50);
    return first.promise;
  },classify:async()=>{
    if(++runs===1)throw new Pending();
    return reply({0:[0,1]});
  }});
  call('refresh',{});
  first.resolve(feed);
  await until(()=>call().rules[0].total===1);
  assert.equal(polls,1);
  const {rules,items}=call();
  call('read',{id:items[0].id,read:true});
  assert.equal(call(undefined,undefined,{rule:rules[1].id}).items[0].read,true);
  time+=3599999;
  await delay(35);
  assert.equal(polls,1);
  time++;
  await until(()=>polls===2&&!call().collecting);
  assert.equal(call().added,0);
  assert.equal(runs,2);
  assert.equal(call().rules[1].unread,0);
});

test('uncertain posts can use browser details, while preview does not change existing lists',async t=>{
  let inspected=0, classified=0;
  const call=fixture(t,{collect:async()=>feed,enrich:async(urls,signal,profile)=>{
    inspected++;
    assert.deepEqual(urls,[row.url]);
    assert.equal(profile,feed.profile);
    return {state:'ready',rows:[{url:row.url,body:'在图上看一条曲线的斜率，理解导数。'}]};
  },classify:async(op,job)=>{
    classified++;
    const input=JSON.parse(job.messages[1].content);
    return input.posts[0].text.includes('斜率')?reply({0:[0]}):reply({},[0]);
  }});
  await until(()=>call().items.length===1);
  assert.equal(inspected,1);
  assert.equal(call('preview',{criteria:call().rules[0].criteria}).matched,1);
  assert.equal(classified,2,'an unchanged rule uses the original decisions');
  const draft={criteria:'曲线的斜率'};
  assert.equal(call('preview',draft).state,'pending');
  await until(()=>call('preview',draft).state==='ready');
  assert.equal(call('preview',draft).matched,1);
  assert.equal(call().rules.length,3);
  const saved=call('save',{...draft,name:'分析'});
  assert.equal(saved.rules[3].id,saved.rule);
  await until(()=>call().rules[3].total===1);
  assert.equal(classified,3,'the new rule can reuse the exact preview');
  call('delete',{id:saved.rule});
  assert.equal(call().rules.length,3);
});

test('account mismatch stays locked through further failed refreshes until original identity returns',async t=>{
  const attempts=[feed,{state:'accountChanged'},{state:'login'},{state:'unavailable'},feed];
  const call=fixture(t,{collect:async()=>attempts.shift(),classify:async()=>reply({0:[0]})});
  await until(()=>call().items.length===1);
  for(let i=0;i<3;i++) {
    call('refresh',{});
    await until(()=>!call().collecting);
    assert.equal(call().state,'accountChanged');
    assert.deepEqual(call().items,[]);
    assert.throws(()=>call('preview',{criteria:'数学'}),{status:400});
  }
  call('refresh',{});
  await until(()=>!call().collecting);
  assert.equal(call().state,'ready');
  assert.equal(call().items.length,1);
});
