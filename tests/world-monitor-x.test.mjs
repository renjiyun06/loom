import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import test from 'node:test';
import {readXHome,sampleX} from '../src/tools/world-monitor-x-browser.mjs';
import {analyzeX,parseX,screenX} from '../src/tools/world-monitor-x-analysis.mjs';
import {startXWatch} from '../src/tools/world-monitor-x.mjs';

const {JSDOM}=createRequire(new URL('../third_party/worldmonitor/package.json',import.meta.url))('jsdom');
const base=Date.parse('2026-12-14T12:00:00+08:00');
const post=(n=1)=>({id:String(12345678+n),author:'writer',published:base,text:'我的项目演示和真实结果，@member https://example.org/private',
  via:'',repos:[],sources:['following'],partial:false});
const card=(posts=[1])=>({title:'项目实测',kind:'实践',summary:'作者发布实验结果',why:'比较开销',caveat:'单次实验',change:'',posts,prior:0,news:0});
const result=cards=>({model:'Loom · Luna',content:JSON.stringify({cards})});
class Pending extends Error {}

test('home extraction uses only visible original bylines and skips promotions, private posts and quoted links',()=>{
  const row=(id,extra='')=>'<article data-testid="tweet">'+extra+'<div data-testid="User-Name"><a href="/writer/status/'+id+'"><time datetime="2026-12-14T03:00Z"></time></a></div>'+
    '<div data-testid="tweetText">一个实际可运行的示例应用程序 <a>github.com/example/project</a></div>'+
    '<a href="/ignored/status/12345"><time datetime="2026-12-14T03:03Z"></time></a></article>';
  const {window}=new JSDOM('<a data-testid="AppTabBar_Profile_Link" href="/Owner"></a><main><div role="tab" aria-selected="true">Following</div>'+
    '<section role="region">'+row(123456,'<span data-testid="socialContext">Someone reposted</span>')+
    '<div data-testid="placementTracking">'+row(222222)+'</div>'+row(333333,'<svg aria-label="Protected account"></svg>')+row('bad')+
    '</section></main>',{url:'https://x.com/home',runScripts:'outside-only'});
  try {
    const snapshot=window.eval('('+readXHome.toString()+')()');
    assert.equal(snapshot.profile,'/owner');
    assert.equal(snapshot.rows.length,1);
    assert.equal(snapshot.rows[0].via,'Someone');
    assert.equal(snapshot.rows[0].id,'123456');
    assert.equal(snapshot.rows[0].repos[0],'example/project');
  } finally {window.close();}
});

test('duplicate posts across three tabs are merged, previous tab restored, account switches discard the sample',async()=>{
  let active='discovery', changed=false;
  const ctx={signal:new AbortController().signal,page:async()=>{},evaluate:async code=>{
    if (code.startsWith('window.scrollBy')) return;
    const selected=JSON.parse(code.slice(code.lastIndexOf(')(')+2,-1));
    if (selected) { active=selected;return {state:'selected'}; }
    return {profile:changed && active==='community'?'/other':'/account',state:'ready',active,
      tabs:['following','community','discovery'],rows:[{...post(),sources:undefined}]};
  }};
  const first=await sampleX(ctx,null,async()=>{});
  assert.equal(first.rows.length,1);
  assert.deepEqual(first.rows[0].sources,['discovery','following','community']);
  assert.equal(active,'discovery');
  changed=true;
  assert.deepEqual(await sampleX(ctx,first.profile,async()=>{}),{state:'accountChanged'});
  assert.equal(active,'discovery');
});

test('Jev only drops confident noise, never incomplete, uncertain or unavailable decisions',async()=>{
  const rows=[post(1),post(2),{...post(3),partial:true},post(4)];
  const decision=drop=>({type:'choice',choice:'drop',probabilities:{keep:1-drop,drop}});
  let request;
  const screened=await screenX(rows,async(spec,params)=>{
    request={spec,source:params.source};
    return {answers:{p0:decision(.98),p1:decision(.77),p2:decision(.99),p3:decision(2)}};
  },new AbortController().signal);
  assert.equal(request.source,'x-watch');
  assert.doesNotMatch(JSON.stringify(request.spec.state),/writer|example.org|member|123456/);
  assert.deepEqual(screened,rows.slice(1));
  assert.deepEqual(await screenX(rows,async()=>{throw Error('timeout');},new AbortController().signal),rows);
});

test('Luna is the only text route and invented references, duplicate evidence and over-budget results fail closed',async()=>{
  const batch={posts:[post()],prior:[],remaining:1,news:[],repos:[]};
  const output=await analyzeX(batch,async(operation,prompt)=>{
    assert.equal(operation,'classify');
    assert.deepEqual(prompt.routingPolicy.allowedProviders,['loom']);
    assert.doesNotMatch(prompt.messages[1].content,/writer|example.org|member|123456/);
    assert.ok(prompt.validate(result([card()]).content));
    return result([card()]);
  });
  assert.equal(output[0].title,'项目实测');
  for (const c of [card([2]),card([1,1]),{...card(),prior:1},{...card(),news:1}])
    assert.equal(parseX(result([c]).content,batch),null);
  assert.equal(parseX(result([card()]).content,{...batch,remaining:0}),null);
  await assert.rejects(analyzeX(batch,async()=>({...result([card()]),model:'Loom · Terra'})));
});

async function idle(service) {
  for (let i=0;i<120;i++) {
    if (!service.request().busy) return service.request();
    await delay(5);
  }
  throw Error('Watch did not settle');
}

function setup(t,call) {
  const dir=mkdtempDisposableSync(join(tmpdir(),'x-watch-'));
  let service,time=base;
  const source={state:'ready',profile:'account',rows:[post()],sources:['following']};
  t.after(()=>{service?.close();dir.remove();});
  return {source, advance(ms=3600000){time+=ms;},start(){
    service?.close();
    return service=startXWatch(call,Pending,{directory:dir.path,now:()=>time,tickMs:999999,collect:async()=>source,screen:async rows=>rows});
  }};
}
test('checkpoint resumes an identical Luna job and preserves follow, read and less feedback across restarts',async t=>{
  const jobs=[];
  const f=setup(t,async(_,prompt)=>{
    jobs.push(prompt.messages);
    if (jobs.length===1) throw new Pending();
    if (jobs.length===2) return result([card()]);
    return result([{...card(),prior:1,change:'增加独立测试'}]);
  });
  assert.equal((await idle(f.start())).pending,1);
  let s=f.start();
  const first=await idle(s);
  assert.deepEqual(jobs[0],jobs[1]);
  const {id}=first.items[0];
  for (const field of ['watched','read']) s.request('feedback',{id,field,value:true});
  s=f.start();
  const restored=(await idle(s)).items[0];
  assert.ok(restored.watched && restored.read);
  assert.equal(jobs.length,2);
  f.source.rows=[post(2)];f.advance();
  s.request('refresh');
  const updated=await idle(s);
  assert.equal(updated.items.length,1);
  assert.equal(updated.items[0].id,id);
  assert.equal(updated.items[0].sources.length,2);
  assert.ok(updated.items[0].watched && !updated.items[0].read);
  assert.equal(s.request('feedback',{id,field:'less',value:true}).items.length,0);
  s=f.start();
  assert.equal((await idle(s)).reduced.length,1);
  assert.equal(s.request('feedback',{id,field:'less',value:false}).items.length,1);
  assert.throws(()=>s.request('feedback',{id,field:'title',value:true}));
  f.source.profile='another';f.advance();s.request('refresh');
  assert.equal((await idle(s)).state,'accountChanged');
  assert.deepEqual(s.request().items,[]);
  assert.throws(()=>s.request('feedback',{id,field:'read',value:true}));
});

test('daily cap survives refresh, old posts are ignored, a new Shanghai day allows new items',async t=>{
  let calls=0;
  const f=setup(t,async(_,prompt)=>{
    const {posts,remaining}=JSON.parse(prompt.messages[1].content);
    calls++;
    assert.equal(remaining,5);
    assert.ok(posts.length<=5);
    return result(posts.map((_,i)=>card([i+1])));
  });
  f.source.rows=[1,2,3,4,5].map(post).concat({...post(10),published:base-8*86400000});
  const s=f.start();
  assert.equal((await idle(s)).items.length,5);
  f.source.rows=[post(6)];f.advance();s.request('refresh');
  assert.equal((await idle(s)).items.length,5);
  assert.equal(calls,1);
  f.advance(12*3600000);s.request('refresh');
  assert.equal((await idle(s)).items.length,6);
  assert.equal(calls,2);
});
