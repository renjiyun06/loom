import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startRecommendationService, classifyRecommendations} from '../src/tools/world-monitor-recommend.mjs';
import {screenRecommendations} from '../src/tools/world-monitor-recommend-screen.mjs';

class Pending extends Error {}
const row={url:'https://www.zhihu.com/question/999/answer/111',kind:'回答',
  title:'如何理解导数？',author:'作者',excerpt:'精选预告，报名课程…'};
const feed={state:'ready',scanned:50,rows:[row],profile:'/people/test-reader'};
const detail='引言和背景。'.repeat(1000)+'结论是用切线斜率理解导数。';
const summary='作者从图像入手，说明如何用切线斜率直观地理解导数。';
const readOriginals=async urls=>({state:'ready',rows:urls.map(url=>({url,body:detail}))});
function fixture(t, options) {
  const dir=mkdtempDisposableSync(join(tmpdir(),'recommend-'));
  const service=startRecommendationService(options.classify,Pending,{
    enabled:true,directory:dir.path,tickMs:10,collect:async()=>feed,readOriginals,judge:null,...options,
  });
  t.after(()=>{service.close();dir.remove();});
  return (action,body,query={})=>service.request(action,query,body);
}
const reply=(matches,n=1)=>({content:JSON.stringify({items:Array.from({length:n},(_,i)=>({i,matches,summary}))})});
async function until(check) {
  for(let i=0;i<150;i++) { if (check()) return; await delay(10); }
  assert.fail('Timed out waiting for the recommendation service');
}

const topic=skip=>({type:'choice',choice:skip>.5?'skip':'keep',probabilities:{skip,keep:1-skip}});

test('production stays paused on startup, refresh and restart without opening the store',async t=>{
  const dir=mkdtempDisposableSync(join(tmpdir(),'recommend-paused-'));
  t.after(()=>dir.remove());
  let calls=0;
  const counted=async()=>{calls++};
  for (let boot=0;boot<2;boot++) {
    const service=startRecommendationService(counted,Pending,{
      directory:dir.path,tickMs:5,collect:counted,readOriginals:counted,login:counted,judge:counted,
    });
    try {
      assert.equal(service.request().state,'paused');
      assert.equal(service.request('refresh').state,'paused');
      for (const action of ['preview','login','save','delete','read'])
        assert.throws(()=>service.request(action,{},{}),/已暂停/);
      await delay(20);
      assert.equal(calls,0);
      assert.equal(existsSync(join(dir.path,'zhihu-recommend.sqlite')),false);
    } finally {service.close();}
  }
});

test('only confident off-topic originals bypass Terra, with no metadata or feedback sent to Jev',async t=>{
  const rows=[1,2,3].map(i=>({...row,url:row.url+i}));
  const bodies=['不相关的全文。','可能跨领域的全文。','相关的全文。'];
  const checks=[],jobs=[];
  const call=fixture(t,{
    collect:async()=>({...feed,rows}),
    readOriginals:async urls=>({state:'ready',rows:urls.map((url,i)=>({url,body:bodies[i]}))}),
    judge:async(spec,options)=>{
      checks.push({spec,options});
      return {answers:{post3:topic(.01),post1:topic(.99),post2:topic(.98)}};
    },
    classify:async(op,job)=>{
      jobs.push(JSON.parse(job.messages[1].content));
      if (jobs.length===1) throw new Pending();
      return reply([0,1],2);
    },
  });
  await until(()=>call().lastSuccess && !call().pending);
  assert.equal(checks.length,1);
  const {spec,options}=checks[0];
  assert.equal(options.source,'zhihu-recommend');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(spec.state,{interests:call().rules.map(r=>r.criteria),posts:{
    post1:{title:row.title,text:bodies[0]},post2:{title:row.title,text:bodies[1]},post3:{title:row.title,text:bodies[2]},
  }});
  assert.deepEqual(Object.keys(spec.questions),['post1','post2','post3']);
  assert.equal(jobs.length,2);
  assert.deepEqual(jobs[0],jobs[1]);
  assert.deepEqual(jobs[0].posts.map(p=>[p.i,p.text]),[[0,bodies[1]],[1,bodies[2]]]);
  assert.deepEqual(call().items.map(p=>p.url),rows.slice(1).map(r=>r.url));
  assert.deepEqual(call().rules.map(r=>r.total),[2,2]);
  const preview=call('preview',{criteria:call().rules[0].criteria});
  assert.deepEqual([preview.checked,preview.matched],[3,2]);
});

test('all misses need no summaries, a new custom rule still rechecks the saved original locally',async t=>{
  let checks=0,reads=0;
  const jobs=[];
  const call=fixture(t,{
    readOriginals:async urls=>{reads++;return {state:'ready',rows:urls.map(url=>({url,body:'一个完整的生活故事。'}))};},
    judge:async()=>{checks++;return {answers:{post1:topic(1)}};},
    classify:async(op,job)=>{jobs.push(JSON.parse(job.messages[1].content));return reply([0]);},
  });
  await until(()=>call().lastSuccess && !call().pending);
  assert.equal(jobs.length,0);
  assert.equal(call().deferred,0);
  assert.equal(call().items.length,0);
  const {rule}=call('save',{name:'故事',criteria:'我的私人筛选偏好'});
  await until(()=>call(undefined,undefined,{rule}).items.length===1);
  assert.equal(checks,1);
  assert.equal(reads,1);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].posts[0].text,'一个完整的生活故事。');
  assert.equal(call(undefined,undefined,{rule}).items[0].summary,summary);
});

test('Jev timeouts, invalid or incomplete groups, and cancellation never count as misses',async()=>{
  const rules=[{criteria:'兴趣'}], posts=[1,2].map(id=>({...row,id,detail:'完整正文'}));
  const controller=new AbortController();
  const screen=judge=>screenRecommendations(judge,rules,posts,controller.signal);
  for (const judge of [
    async()=>{throw Error('timeout');},
    async()=>({answers:{post1:topic(1)}}),
    async()=>({answers:{post1:topic(1),post2:topic(1.01)}}),
    async()=>({answers:{post1:topic(1),post2:{...topic(.5),probabilities:{skip:.99,keep:.9}}}}),
    async()=>{controller.abort();return {answers:{post1:topic(1),post2:topic(1)}};},
  ]) assert.equal((await screen(judge)).size,0);
});

test('screen checks only complete short texts, with bounded groups and a shared deadline',async()=>{
  const extra=['',detail,'https://example.org','@名字','13912345678','盐选专享'];
  const bodies=[...Array(8).fill('短文'),...extra,'甲'.repeat(3200),'乙'.repeat(3200)];
  const posts=bodies.map((detail,id)=>({...row,id,detail,feedbackReason:'私人备注'}));
  const seen=[],signals=[];
  let active=0,peak=0;
  const skipped=await screenRecommendations(async(spec,{signal})=>{
    seen.push(Object.values(spec.state.posts));
    signals.push(signal);
    peak=Math.max(peak,++active);
    await delay(5);
    active--;
    return {answers:Object.fromEntries(Object.keys(spec.questions).map(key=>[key,topic(1)]))};
  },[{criteria:'主题'}],posts,new AbortController().signal);
  assert.equal(peak,2);
  assert.equal(new Set(signals).size,1);
  assert.ok(seen.every(part=>part.length<=6 && part.reduce((n,p)=>n+p.title.length+p.text.length,0)<=4800));
  assert.deepEqual(new Set(seen.flat().map(p=>p.text)),new Set(['短文',...bodies.slice(-2)]));
  assert.deepEqual(skipped,new Set([0,1,2,3,4,5,6,7,14,15]));
});

test('the worker receives complete originals including endings, without teasers, links, IDs or profile',async()=>{
  const batch={rules:[{criteria:'数学'}],posts:[{...row,profile:feed.profile,read:true,id:9,detail}]};
  const response=await classifyRecommendations(async (op,job)=>{
    assert.equal(op,'summarize');
    assert.deepEqual(job.routingPolicy,{allowedProviders:['loom']});
    const payload=JSON.parse(job.messages[1].content);
    assert.deepEqual(Object.keys(payload.posts[0]).sort(),['author','i','kind','text','title']);
    assert.equal(payload.posts[0].text,detail);
    for(const content of ['bad','{}','{"items":[]}',reply([2]).content,reply([false]).content,
      reply([],2).content,reply([]).content.replace(summary,''),reply([]).content.replace(summary,'截断…'),
      reply([]).content.replace('"i":0','"i":2'),'{"count":1,"matches":{"0":[0]}}'])
      assert.equal(job.validate(content),false);
    assert.equal(job.validate(reply([]).content),true);
    return reply([0]);
  },batch);
  assert.deepEqual(response,{result:[[0]],summaries:[summary]});
  await assert.rejects(classifyRecommendations(()=>assert.fail('no teaser-only decisions'),
    {...batch,posts:[row]}),/Full original required/);
});

test('overlong originals are read without gaps and final decisions include every section',async()=>{
  const long='第一段。'+'甲'.repeat(23995)+'🌙'+'末段转折。'.repeat(5300)+'最终结论';
  const received=[];
  const analysis=await classifyRecommendations(async (op,job)=>{
    const input=JSON.parse(job.messages[1].content);
    if (input.part) {
      assert.equal(input.part,received.length+1);
      received.push(input.text);
      const content=JSON.stringify({notes:'已读部分'+input.part});
      assert.ok(job.validate(content));
      return {content};
    }
    assert.equal(input.posts[0].sections,'已读部分1\n已读部分2\n已读部分3');
    return reply([]);
  },{rules:[{criteria:'结论'}],posts:[{...row,detail:long}]});
  assert.equal(received.join(''),long);
  assert.deepEqual(analysis.result,[[]]);
});

test('ten-minute collection coalesces refreshes, deduplicates, retries pending work and shares read state',async t=>{
  let time=Date.now(), polls=0, runs=0, reads=0;
  const first=Promise.withResolvers();
  const call=fixture(t,{now:()=>time,collect:async(signal,owner,limit)=>{
    polls++;
    assert.equal(owner,polls===1?null:feed.profile);
    assert.equal(limit,50);
    return first.promise;
  },readOriginals:async(urls,signal,owner)=>{
    reads++;
    assert.equal(owner,feed.profile);
    assert.deepEqual(urls,[row.url]);
    return readOriginals(urls);
  },classify:async()=>{
    if(++runs===1)throw new Pending();
    return reply([0,1]);
  }});
  call('refresh',{});
  first.resolve(feed);
  await until(()=>call().rules[0].total===1);
  assert.equal(polls,1);
  const {rules,items}=call();
  assert.equal(items[0].summary,summary);
  assert.ok(!('detail' in items[0]));
  call('read',{id:items[0].id,read:true});
  assert.equal(call(undefined,undefined,{rule:rules[1].id}).items[0].read,true);
  time+=10*60_000-1;
  await delay(35);
  assert.equal(polls,1);
  time++;
  await until(()=>polls===2&&!call().collecting);
  assert.equal(call().added,0);
  assert.equal(runs,2);
  assert.equal(reads,1);
  assert.equal(call().rules[1].unread,0);
});

test('each ten-minute cycle processes new originals without re-reading earlier matches',async t=>{
  let time=0, polls=0;
  const read=[];
  const second={...row,url:'https://www.zhihu.com/question/999/answer/222'};
  const call=fixture(t,{now:()=>time,
    collect:async()=>++polls===1 ? feed : {...feed,rows:[second,row]},
    readOriginals:async urls=>{read.push(...urls);return readOriginals(urls);},
    classify:async()=>reply([0])});
  await until(()=>call().items.length===1);
  time=599_999;
  await delay(35);
  assert.equal(polls,1);
  time=600_000;
  await until(()=>call().items.length===2);
  assert.equal(call().lastAttempt,time);
  assert.deepEqual(call().items.map(p=>p.url),[second.url,row.url]);
  time=1_200_000;
  await until(()=>polls===3&&!call().collecting);
  assert.deepEqual(read,[row.url,second.url]);
  assert.equal(call().added,0);
});

test('feedback applies to the selected match independently of shared reading state',async t=>{
  const call=fixture(t,{classify:async()=>reply([0,1])});
  await until(()=>call().items.length===1);
  const {rules:[a,b],items:[{id}]}=call();
  const vote=feedback=>call('read',{id,feedback},{rule:a.id}).items[0];
  assert.throws(()=>call('read',{id,feedback:'less'}),{status:400});
  assert.throws(()=>call('read',{id,read:true,feedback:'less'},{rule:a.id}),{status:400});
  assert.throws(()=>call('read',{id,read:true,feedbackReason:'重复'},{rule:'all'}),{status:400});
  const note=call('read',{id,feedback:'less',feedbackReason:'只讲概念'},{rule:'all'}).items[0];
  assert.equal(note.feedbackReason,'只讲概念');
  assert.equal(note.read,false);
  assert.equal(call().items[0].feedbackReason,null);
  assert.equal(vote('useful').feedback,'useful');
  assert.equal(call().items[0].read,false);
  assert.equal(call('read',{id,read:true},{rule:b.id}).items[0].feedback,null);
  assert.equal(call().items[0].feedback,'useful');
  assert.equal(vote('less').feedback,'less');
  assert.equal(vote(null).feedback,null);
  assert.equal(call().items[0].read,true);
});

test('no fallback from missing originals, including custom previews and historical backfill',async t=>{
  let time=Date.now(),reads=0,classified=0;
  const other={...row,url:'https://zhuanlan.zhihu.com/p/2',kind:'文章'};
  const call=fixture(t,{now:()=>time,collect:async()=>({...feed,rows:[row,other]}),
    readOriginals:async urls=>{
      if (++reads===1) { assert.equal(urls.length,2); return readOriginals([row.url]); }
      assert.deepEqual(urls,[other.url]);
      return readOriginals(urls);
    },classify:async(op,job)=>{
      classified++;
      const {posts}=JSON.parse(job.messages[1].content);
      assert.equal(posts.length,1);
      assert.ok(posts[0].text.endsWith('切线斜率理解导数。'));
      return reply([0]);
    }});
  await until(()=>call().items.length===1 && call().pending===0);
  assert.equal(call().deferred,1);
  const old=call('preview',{criteria:call().rules[0].criteria});
  assert.deepEqual([old.checked,old.total,old.matched],[1,2,1]);
  assert.equal(classified,1);
  const draft={criteria:'曲线的斜率'};
  assert.equal(call('preview',draft).state,'pending');
  await until(()=>call('preview',draft).state==='ready');
  const result=call('preview',draft);
  assert.deepEqual([result.checked,result.total,result.matched],[1,2,1]);
  assert.equal(result.items[0].summary,summary);
  assert.equal(call().rules.length,2);
  const saved=call('save',{...draft,name:'分析'});
  assert.equal(saved.rules[2].id,saved.rule);
  await until(()=>call().rules[2].total===1);
  assert.equal(classified,2,'save reuses complete preview decisions');
  call('delete',{id:saved.rule});
  time+=16*60_000;
  await until(()=>call().rules[0].total===2);
  assert.equal(call().deferred,0);
  assert.equal(reads,2);
  assert.equal(classified,3);
});

test('a text error cannot record a miss or fall back to a card preview',async t=>{
  let now=Date.now(),runs=0;
  const call=fixture(t,{now:()=>now,classify:async (op,job)=>{
    if (++runs===1) return {content:'{}'};
    assert.equal(JSON.parse(job.messages[1].content).attempt,1);
    return reply([0]);
  }});
  await until(()=>call().deferred===1);
  assert.deepEqual(call().items,[]);
  assert.equal(call('preview',{criteria:call().rules[0].criteria}).checked,0);
  now+=16*60_000;
  await until(()=>call().items.length===1);
  assert.equal(call().items[0].summary,summary);
});

test('only the failed parallel group is retried, without losing its slower sibling',async t=>{
  let now=Date.now(),originals=0;
  const first=Promise.withResolvers(), slow=Promise.withResolvers(), sizes=[];
  const rows=Array.from({length:12},(_,i)=>({...row,url:row.url+i}));
  const call=fixture(t,{now:()=>now,collect:async()=>({...feed,rows}),
    readOriginals:async urls=>{
      originals+=urls.length;
      return {state:'ready',rows:urls.map(url=>({url,body:'短原文。'}))};
    },classify:async (op,job)=>{
      const {posts}=JSON.parse(job.messages[1].content);
      sizes.push(posts.length);
      if (sizes.length===1) return first.promise;
      if (sizes.length===2) throw Error('timeout');
      if (sizes.length===3) return slow.promise;
      return reply([0],posts.length);
    }});
  await until(()=>originals===12);
  first.resolve(reply([0],3));
  await until(()=>call().deferred===8);
  slow.resolve(reply([0]));
  await until(()=>call().items.length===4);
  assert.equal(call().pending,0);
  now+=16*60_000;
  await until(()=>call().items.length===12);
  assert.deepEqual(sizes,[3,8,1,8]);
});

test('a preview interrupted by an account change can restart after sign-in',async t=>{
  const blocked=Promise.withResolvers(), draft={criteria:'新标准'};
  const attempts=[feed,{state:'accountChanged'},feed];
  let runs=0;
  const call=fixture(t,{collect:async()=>attempts.shift(),classify:async()=>{
    if (++runs===2) return blocked.promise;
    return reply([0]);
  }});
  await until(()=>call().items.length===1);
  assert.equal(call('preview',draft).state,'pending');
  call('refresh',{});
  await until(()=>call().state==='accountChanged');
  blocked.resolve(reply([]));
  await delay(15);
  call('refresh',{});
  await until(()=>call().state==='ready');
  await until(()=>call('preview',draft).state==='ready');
  assert.equal(call('preview',draft).matched,1);
  assert.equal(runs,3);
});

test('an account change during original reading blocks card and preview decisions',async t=>{
  const call=fixture(t,{readOriginals:async urls=>({...await readOriginals(urls),state:'accountChanged'}),
    classify:()=>assert.fail('blocked login')});
  await until(()=>call().state==='accountChanged');
  assert.deepEqual(call().rules,[]);
  assert.throws(()=>call('preview',{criteria:'数学'}),{status:400});
});

test('account mismatch stays locked through further failed refreshes until original identity returns',async t=>{
  const attempts=[feed,{state:'accountChanged'},{state:'login'},{state:'unavailable'},feed];
  const call=fixture(t,{collect:async()=>attempts.shift(),classify:async()=>reply([0])});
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
