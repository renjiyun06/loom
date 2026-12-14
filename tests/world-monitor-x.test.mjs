import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createRequire} from 'node:module';
import test from 'node:test';
import {readXHome,sampleX} from '../src/tools/world-monitor-x-browser.mjs';
import {analyzeX,parseX,screenX} from '../src/tools/world-monitor-x-analysis.mjs';
import {DatabaseSync} from 'node:sqlite';
import {parseFollowing,followingResponse,followingPlan,accumulateFollowing,hour} from '../src/tools/world-monitor-x-following.mjs';
import {startXWatch} from '../src/tools/world-monitor-x.mjs';

const {JSDOM}=createRequire(new URL('../third_party/worldmonitor/package.json',import.meta.url))('jsdom');
const base=Date.parse('2026-12-14T12:00:00+08:00');
const post=(n=1)=>({id:String(12345678+n),author:'writer',published:base,text:'我的项目演示和真实结果，@member https://example.org/private',
  via:'',repos:[],sources:['following'],partial:false});
const card=(posts=[1])=>({title:'项目实测',kind:'实践',summary:'作者发布实验结果',why:'比较开销',excerpts:posts.map(()=>'项目演示和真实结果'),
  rule:'判断依据',reason:'列出了该项目的实际运行开销。',caveat:'单次实验',change:'',posts,prior:0,news:0});
const result=cards=>({model:'Loom · Luna',content:JSON.stringify({cards})});
class Pending extends Error {}

const timeline=entries=>({data:{home:{home_timeline_urt:{instructions:[{type:'TimelineAddEntries',entries}]}}}});
const tweet=(n,at=base,options={})=>({rest_id:post(n).id, __typename:'Tweet',
  core:{user_results:{result:{core:{screen_name:'writer'},privacy:{protected:!!options.locked},
    relationship_perspectives:{following:options.followed!==false}}}},
  legacy:{created_at:new Date(at).toUTCString(),full_text:options.text??post(n).text,
    entities:{urls:[{expanded_url:'https://github.com/example/repo/'}]},
    ...(options.rt ? {retweeted_status_result:{result:options.rt}} : {})}});
const asItem=t=>({tweet_results:{result:t}});
const entry=t=>({entryId:'tweet-'+t.rest_id,content:{itemContent:asItem(t)}});
const endpoint=(ranked=false,next=false)=>'https://x.com/i/api/graphql/test/HomeLatestTimeline?variables='+
  encodeURIComponent(JSON.stringify({enableRanking:ranked,...(next?{cursor:'next'}:{})}));
const plan=followingPlan(null,base);
test('only the Following control is selected; other timelines are never read',()=>{
  const {window}=new JSDOM('<a data-testid="AppTabBar_Profile_Link" href="/Owner"></a><main>'+
    '<div role="tab" aria-selected="true">For you</div><div role="tab">Following</div><div role="tab">Community</div>'+
    '</main>',{url:'https://x.com/home',runScripts:'outside-only'});
  try {
    const clicked=[];
    for(const el of window.document.querySelectorAll('[role=tab]')) el.onclick=()=>clicked.push(el.textContent);
    const read=window.eval('('+readXHome.toString()+')');
    assert.equal(read().profile,'/owner');
    read({profile:'/other',name:'select'});
    assert.equal(clicked.length,0);
    read({profile:'/owner',name:'select'});
    assert.deepEqual(clicked,['Following']);
    assert.equal(followingResponse(endpoint().replace('HomeLatestTimeline','HomeTimeline')),undefined);
    assert.equal(followingResponse(endpoint().replace('x.com','other.invalid')),undefined);
    assert.equal(followingResponse(endpoint().replace('HomeLatestTimeline','CommunityTweetsTimeline')),undefined);
    assert.equal(followingResponse('https://x.com/i/api/graphql/abc/HomeLatestTimeline'),undefined);
    assert.deepEqual(followingResponse(endpoint(true)),{ranked:true,next:false});
  } finally {window.close();}
});

test('use repost time, conversation activity, short and media posts; skip protected, ads and unrelated parents',()=>{
  const old=base-100*hour;
  const page=parseFollowing(timeline([
    entry(tweet(1,base,{rt:tweet(10,old,{followed:false})})),
    {entryId:'home-conversation-1',content:{items:[tweet(2,old),tweet(3,base-hour,{text:'Hi'})]
      .map(t=>({item:{itemContent:asItem(t)}}))}},
    entry(tweet(4,base-hour,{locked:true})), entry(tweet(5,base-hour,{text:''})),
    entry(tweet(6,base-hour,{rt:tweet(7,old,{locked:true})})),
    entry(tweet(8,base-hour,{followed:false})),
    {...entry(tweet(9)),entryId:'promoted-tweet-12345'},
    {entryId:'tweet-12345',content:{itemContent:{...asItem(tweet(11)),promotedMetadata:{}}}},
  ]),base);
  assert.deepEqual(page.times,[base,base-hour,base-hour]);
  const a=accumulateFollowing(plan);
  assert.equal(a.append(page).reached,false);
  const {rows}=a.result();
  assert.deepEqual(rows.map(r=>r.eventId),[post(1).id,post(3).id,post(5).id]);
  assert.equal(rows[0].published,old);
  assert.equal(rows[0].id,post(10).id);
  assert.deepEqual(rows[0].repos,['example/repo']);
  assert.ok(rows.every(r=>r.sources.join()==='following'));
});

test('72h bootstrap and later overlap tolerate reordered or deleted anchors, interruption and repeated pages',()=>{
  assert.equal(plan.since,base-72*hour);
  const a=accumulateFollowing(plan);
  const chunk=times=>({times,rows:times.map((t,i)=>({...post(i),eventAt:t,eventId:String(t)}))});
  const first=chunk([base,plan.since-hour,base-hour]);
  assert.equal(a.append(first).reached,false);
  assert.equal(a.append(first).progress,false);
  assert.equal(a.result().rows.length,2);
  assert.equal(a.result().gap,true);
  assert.equal(a.append(chunk([plan.since,plan.since-1,plan.since-2,plan.since-3])).reached,true);
  assert.equal(a.result().rows.length,3);
  const next=followingPlan({through:base,anchors:[String(base)]},base+100*hour);
  assert.equal(next.since,base);
  const b=accumulateFollowing(next);
  assert.equal(b.append(chunk([base+hour,base,base-1])).reached,false);
  assert.equal(b.append(chunk([base-0.4*hour,base-0.5*hour,base-0.6*hour])).reached,true);
  const c=accumulateFollowing(next);
  assert.equal(c.append(chunk([base-0.4*hour,base-0.5*hour,base-0.6*hour])).reached,false);
  assert.equal(c.append(chunk([base-1.1*hour,base-1.2*hour,base-1.3*hour])).reached,true);
});

test('browser reads chronological pages to the cutoff, restores sort and discards an account switch',async()=>{
  async function run(change) {
    let notify,ranked=true,switched=false;
    const calls=[],bodies=[];
    const emit=(requestId,url)=>{
      notify('Network.responseReceived',{requestId,response:{url,status:200}});
      notify('Network.loadingFinished',{requestId});
    };
    const result=await sampleX({signal:new AbortController().signal,observe:f=>{notify=f;},
      page:async(method,args)=>{
        if (method==='Page.navigate') {
          emit('other',endpoint().replace('HomeLatestTimeline','HomeTimeline'));
          emit('ranked',endpoint(true));
        }
        if (method==='Network.getResponseBody') {
          bodies.push(args.requestId);
          const rows=args.requestId==='p1'?Array.from({length:18},(_,i)=>entry(tweet(i,base-i*hour))):
            [entry(tweet(19,base-71*hour)),...[73,74,75].map(i=>entry(tweet(i,base-i*hour)))];
          return {body:JSON.stringify(timeline(rows))};
        }
      },evaluate:async expression=>{
        const action=JSON.parse(expression.slice(expression.lastIndexOf(')(')+2,-1))?.name;
        if (action) calls.push(action);
        if(action==='recent'){ranked=false;emit('p1',endpoint());}
        if(action==='scroll'){emit('p2',endpoint(false,true));if (change) switched=true;}
        if(action==='popular' && !switched)ranked=true;
        return {state:'ready',active:true,profile:switched?'/other':'/owner',selected:!!action};
      }},null,plan,async()=>{});
    if(change) return assert.deepEqual(result,{state:'accountChanged'});
    assert.deepEqual(bodies,['p1','p2']);
    assert.ok(ranked);
    assert.deepEqual(calls,['menu','recent','scroll','menu','popular']);
    assert.equal(result.rows.length,19);
    assert.equal(result.gap,false);
  }
  await run(false);await run(true);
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

test('Luna is the only text route and invented references and duplicate evidence fail closed',async()=>{
  const batch={posts:[post()],prior:[],news:[],repos:[]};
  const output=await analyzeX(batch,async(operation,prompt)=>{
    assert.equal(operation,'classify');
    assert.deepEqual(prompt.routingPolicy.allowedProviders,['loom']);
    assert.match(prompt.messages[0].content,/选中时同时记录决定入选的规则/);
    assert.match(prompt.messages[0].content,/可复现实验/);
    assert.equal(JSON.parse(prompt.messages[1].content).posts[0].index,1);
    assert.doesNotMatch(prompt.messages[1].content,/writer|example.org|member|123456/);
    assert.ok(prompt.validate(result([card()]).content));
    return result([card()]);
  });
  assert.equal(output[0].title,'项目实测');
  assert.equal(output[0].reason,card().reason);
  assert.equal(output[0].rule,'判断依据');
  const wrong={...card(),excerpts:['这段内容来自另外一条帖子']};
  assert.equal(parseX(result([wrong]).content,batch),null);
  const mixed={...batch,posts:[{...post(),text:'支持 Docker 自托管的 AI Agent 长期记忆系统'}]};
  assert.equal(parseX(result([{...card(),excerpts:['支持Docker自托管的AI Agent长期记忆系统']}]).content,mixed).length,1);
  assert.equal(parseX(result([{...card(),excerpts:['支持Docker自托管的AI Agent短期记忆系统']}]).content,mixed),null);
  const two={...batch,posts:[post(),{...post(2),text:'这段内容来自另外一条帖子'}]};
  assert.deepEqual(parseX(result([wrong,{...card([2]),excerpts:wrong.excerpts}]).content,two).map(c=>c.posts),[[2]]);
  for (const rule of [undefined,'','实践','实质更新','作者知名','浏览偏好','依据不足'])
    assert.equal(parseX(result([{...card(),rule}]).content,batch),null);
  for (const reason of [undefined,' ',123,'比较开销。','作者发布实验结果','可用于判断服务器成本。','https://example.org','新'.repeat(65)])
    assert.equal(parseX(result([{...card(),reason}]).content,batch),null);
  for (const c of [card([2]),card([1,1]),{...card(),prior:1},{...card(),news:1}])
    assert.equal(parseX(result([c]).content,batch),null);
  assert.deepEqual(parseX(result([]).content,batch),[]);
  assert.equal(parseX(result([card(),card()]).content,batch),null);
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
  return {source, directory:dir.path, advance(ms=3600000){time+=ms;},start(tickMs=999999){
    service?.close();
    return service=startXWatch(call,Pending,{directory:dir.path,now:()=>time,tickMs,collect:async(_,bound,plan)=>{source.lastPlan=plan;return source;},screen:async rows=>rows});
  }};
}
test('checkpoint resumes an identical Luna job and preserves read and less feedback across restarts',async t=>{
  const jobs=[];
  const f=setup(t,async(_,prompt)=>{
    jobs.push(prompt.messages);
    if (jobs.length===1) throw new Pending();
    if (jobs.length===2) return result([card()]);
    return result([{...card(),prior:1,rule:'实质更新',reason:'新增独立团队对运行开销的测量。',change:'增加独立测试'}]);
  });
  assert.equal((await idle(f.start())).pending,1);
  let s=f.start();
  const first=await idle(s);
  assert.deepEqual(jobs[0],jobs[1]);
  const {id}=first.items[0];
  assert.throws(()=>s.request('feedback',{id,field:'watched',value:true}),{status:400});
  s.request('feedback',{id,field:'read',value:true});
  s=f.start();
  const restored=(await idle(s)).items[0];
  assert.ok(restored.read && !('watched' in restored));
  assert.equal(jobs.length,2);
  f.source.rows=[post(2)];f.advance();
  s.request('refresh');
  const updated=await idle(s);
  assert.equal(updated.items.length,1);
  assert.equal(updated.items[0].id,id);
  assert.equal(updated.items[0].sources.length,2);
  assert.equal(updated.items[0].rule,'实质更新');
  assert.equal(updated.items[0].reason,'新增独立团队对运行开销的测量。');
  assert.equal(updated.items[0].reviewed,false);
  assert.match(updated.criteria[updated.items[0].rule],/更新旧卡.*具体增量/);
  assert.match(updated.criteria['可复现实验'],/优先推荐.*实验条件/);
  assert.ok(!updated.items[0].read && !('watched' in updated.items[0]));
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

function legacyCards(f,edit) {
  const db=new DatabaseSync(join(f.directory,'private/x-watch.sqlite'));
  try {
    const state=JSON.parse(db.prepare('SELECT data FROM watch WHERE id=1').get().data);
    edit(state.cards);
    db.prepare('UPDATE watch SET data=? WHERE id=1').run(JSON.stringify(state));
  } finally {db.close();}
}

test('legacy reasons are filled only after account verification and leave order, timestamps and reads intact',async t=>{
  let requests=0, finish;
  const f=setup(t,async(_,prompt)=>{
    const input=JSON.parse(prompt.messages[1].content);
    if (!Array.isArray(input)) return result([card(),card([2])]);
    requests++;
    const content=JSON.stringify({reasons:[{index:1,rule:'具体做法',reason:'演示中列出了项目的运行步骤。'},
      {index:2,rule:'依据不足',reason:'只有演示结论，无法确认测试方法。'}]});
    assert.deepEqual(prompt.routingPolicy.allowedProviders,['loom']);
    assert.match(prompt.messages[0].content,/可复现实验/);
    assert.match(input[0].posts[0].text,/我的项目演示和真实结果/);
    assert.doesNotMatch(prompt.messages[1].content,/writer|example.org|member|123456|read|less|旧的建议/);
    assert.ok(prompt.validate(content));
    assert.ok(!prompt.validate(content.replace('"index":2','"index":1')));
    assert.ok(!prompt.validate(content.replace('具体做法','点赞数高').replace('依据不足','用户偏好')));
    assert.ok(!prompt.validate(content.replace('演示中列出了项目的运行步骤。','比较开销').replace('依据不足','虚构条件')));
    return new Promise(resolve=>{finish=()=>resolve({model:'Loom · Luna',content});});
  });
  f.source.rows=[post(),post(2)];
  let s=f.start();
  const before=(await idle(s)).items;
  s.close();
  legacyCards(f,cards=>{
    cards.forEach(c=>{delete c.rule; delete c.reviewed; c.reason='旧的建议';});
    delete cards[1].reason;
  });
  f.source.profile='other';
  assert.equal((await idle(f.start())).state,'accountChanged');
  assert.equal(requests,0);
  f.source.profile='account';
  s=f.start();
  await idle(s);
  assert.equal(requests,1);
  s.request('feedback',{id:before[0].id,field:'read',value:true});
  finish();
  await delay(0);
  const after=s.request().items;
  assert.deepEqual(after.map(c=>[c.id,c.at]),before.map(c=>[c.id,c.at]));
  assert.deepEqual(after.map(c=>c.read),[true,false]);
  assert.deepEqual(after.map(c=>c.rule),['具体做法','依据不足']);
  assert.ok(after.every(c=>c.reviewed));
  assert.deepEqual(after.map(c=>c.reason),['演示中列出了项目的运行步骤。','只有演示结论，无法确认测试方法。']);
  assert.deepEqual((await idle(f.start())).items,after);
  assert.equal(requests,1);
});

test('review resumes the same job, retries only an unsupported row and cannot overwrite a newer selection',async t=>{
  const batches=[];
  const held=Promise.withResolvers();
  const review=(index,rule)=>({index,rule,reason:'旧帖列出两次测量的结果。'});
  const reply=(...reasons)=>({model:'Loom · Luna',content:JSON.stringify({reasons})});
  const f=setup(t,async(_,prompt)=>{
    const input=JSON.parse(prompt.messages[1].content);
    if (!Array.isArray(input)) return input.prior.length
      ? result([{...card(),prior:1,change:'新增复测',rule:'实质更新',reason:'新帖提供了复测数据。'}])
      : result([card(),card([2]),card([3])]);
    batches.push(input);
    if (batches.length===1) throw new Pending();
    if (batches.length===2) return held.promise;
    return reply(review(1,'具体做法'));
  });
  f.source.rows=[post(),post(2),post(3)];
  let s=f.start();
  const original=await idle(s);
  s.close();
  legacyCards(f,cards=>cards.forEach(c=>{delete c.reviewed;}));
  s=f.start(10);
  await t.waitFor(()=>assert.equal(batches.length,2));
  assert.deepEqual(batches[0],batches[1]);
  f.source.rows=[post(4)];f.advance();s.request('refresh');
  assert.equal((await idle(s)).items[0].rule,'实质更新');
  held.resolve(reply(review(1,'判断依据'),review(2,'判断依据'),review(3,'流量高')));
  await t.waitFor(()=>assert.equal(s.request().items[2].reviewed,true));
  assert.deepEqual(batches.map(b=>b.length),[3,3,1]);
  const {items}=s.request();
  assert.deepEqual(items.map(c=>c.id),original.items.map(c=>c.id));
  assert.deepEqual(items.map(c=>[c.rule,c.reviewed]),[['实质更新',false],['判断依据',true],['具体做法',true]]);
  assert.equal(items[0].reason,'新帖提供了复测数据。');
});

test('all worthwhile posts can become cards in the same batch and day, including after restart',async t=>{
  const counts=[];
  const f=setup(t,async(_,prompt)=>{
    const {posts}=JSON.parse(prompt.messages[1].content);
    counts.push(posts.length);
    assert.doesNotMatch(JSON.stringify(prompt.messages),/remaining|watched|跟踪/);
    const response=result(posts.map((_,i)=>card([i+1])));
    assert.ok(prompt.validate(response.content));
    return response;
  });
  f.source.rows=Array.from({length:31},(_,i)=>post(i+1)).concat({...post(99),published:base-8*86400000});
  let s=f.start();
  assert.equal((await idle(s)).items.length,25);
  // The next batch runs even without any fresh scrape or follow preference.
  f.source.rows=[];
  s=f.start();
  const all=await idle(s);
  assert.equal(all.items.length,31);
  assert.equal(new Set(all.items.map(c=>c.id)).size,31);
  assert.deepEqual(counts,[25,6]);
  f.advance(13*hour);s.request('refresh');
  assert.equal((await idle(s)).items.length,31);
  assert.ok(archived(f).every(r=>r.handled));
});

test('old quota and tracking fields cannot block a saved job, change ranking or leak to the model',async t=>{
  let n=0;
  const f=setup(t,async(_,prompt)=>{
    n++;
    if (n===2) throw new Pending();
    assert.doesNotMatch(JSON.stringify(prompt.messages),/watched|remaining/);
    return result([card()]);
  });
  let s=f.start();
  const first=(await idle(s)).items[0];
  f.advance(); f.source.rows=[post(2)];s.request('refresh');
  assert.equal((await idle(s)).pending,1);
  s.close();
  const db=new DatabaseSync(join(f.directory,'private/x-watch.sqlite'));
  try {
    const v=JSON.parse(db.prepare('SELECT data FROM watch WHERE id=1').get().data);
    v.cards[0].watched=true;
    v.cards[0].read=true;
    v.batch.prior[0].watched=true;
    v.batch.remaining=0;
    db.prepare('UPDATE watch SET data=? WHERE id=1').run(JSON.stringify(v));
  } finally {db.close();}
  s=f.start();
  const after=await idle(s);
  assert.equal(after.pending,0);
  assert.deepEqual(after.items.map(c=>c.id),[post(2).id,first.id]);
  assert.ok(after.items[1].read && after.items.every(c=>!('watched' in c)));
  f.advance(31*24*hour); f.source.rows=[]; s.request('refresh');
  assert.equal((await idle(s)).items.length,0);
});

test('a transient result read failure reuses the same job on the next poll',async t=>{
  const queries=[];
  const f=setup(t,async(_,prompt)=>{
    queries.push(prompt.messages);
    if (queries.length===1) throw new Error('response unavailable');
    return result([card()]);
  });
  const s=f.start();
  const failure=await idle(s);
  assert.equal(failure.analysisError,true);
  const last=f.source.lastPlan;
  f.advance(15000);
  s.request('refresh');
  const after=await idle(s);
  assert.equal(f.source.lastPlan,last);
  assert.equal(after.analysisError,false);
  assert.equal(after.items.length,1);
  assert.deepEqual(queries[1],queries[0]);
});

test('an empty selection creates no filler and never stops later candidates',async t=>{
  let calls=0;
  const f=setup(t,async()=>result(++calls===1 ? [] : [card()]));
  const s=f.start();
  assert.equal((await idle(s)).items.length,0);
  f.advance(); f.source.rows=[post(2)];s.request('refresh');
  assert.equal((await idle(s)).items[0].id,post(2).id);
});

function archived(f) {
  const db=new DatabaseSync(join(f.directory,'private/x-watch.sqlite'),{readOnly:true});
  try{return db.prepare('SELECT event_id,post_id,handled FROM following ORDER BY event_at DESC').all();}
  finally{db.close();}
}

test('a stalled pass saves and analyzes new posts, and a restart retries without duplicates',async t=>{
  const calls=[];
  const f=setup(t,async(_,prompt)=>{
    const {posts}=JSON.parse(prompt.messages[1].content);
    calls.push(posts.length);
    return result(posts.map((_,i)=>card([i+1])));
  });
  f.source.rows=[1,2,3,4,5].map(post);
  let s=f.start();
  const initial=await idle(s);
  assert.equal(initial.coverage.inserted,5);
  assert.equal(f.source.lastPlan.since,base-72*hour);
  f.advance();
  f.source.rows=[{...post(6),published:base+hour},{...post(7),sources:['community']},{...post(8),sources:['discovery']},
    {...post(9),text:'!'},{...post(10),published:base-80*hour}];
  f.source.gap=true;
  s.request('refresh');
  const partial=await idle(s);
  assert.equal(partial.coverage.through,base);
  assert.ok(partial.coverage.gap);
  assert.equal(partial.coverage.inserted,2);
  assert.equal(archived(f).length,7);
  assert.deepEqual(calls,[5,1]);
  assert.equal(partial.items.length,6);
  f.advance();
  f.source.gap=false;
  s=f.start();
  const recovered=await idle(s);
  assert.equal(f.source.lastPlan.since,base);
  assert.equal(recovered.coverage.inserted,0);
  assert.equal(recovered.coverage.through,base+2*hour);
  assert.equal(archived(f).length,7);
  f.source.rows=[];
  f.advance(12*hour);
  s.request('refresh');
  const next=await idle(s);
  assert.equal(next.items.length,6);
  assert.deepEqual(calls,[5,1]);
  assert.ok(archived(f).every(r=>r.handled));
});

test('a pending analysis never blocks a new hourly scan; mismatched accounts cannot append',async t=>{
  let ready=false;
  const f=setup(t,async()=>{if (!ready) throw new Pending(); return result([card()]);});
  const s=f.start();
  assert.equal((await idle(s)).pending,1);
  f.source.rows=[post(2),{...post(2),eventId:'999999',eventAt:base+hour}];
  f.advance();
  s.request('refresh');
  assert.equal((await idle(s)).coverage.inserted,2);
  assert.equal(archived(f).length,3);
  f.source.profile='changed'; f.source.rows=[post(3)]; f.advance(); s.request('refresh');
  const locked=await idle(s);
  assert.equal(locked.coverage,null);
  assert.equal(archived(f).length,3);
  f.source.profile='account';f.source.rows=[];ready=true;f.advance();s.request('refresh');
  assert.equal((await idle(s)).items.length,1);
  f.advance();s.request('refresh');
  assert.equal((await idle(s)).items.length,2);
  assert.ok(archived(f).every(r=>r.handled));
});
