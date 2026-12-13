import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFollowStore} from '../src/tools/world-monitor-follow.mjs';
import {discover,day} from '../src/tools/world-monitor-follow-discovery.mjs';

const now = Date.UTC(2026,11,13,6);
const q = i => 'https://www.zhihu.com/question/'+i;
const a = (i,j) => q(i)+'/answer/'+j;
const owner = '/people/owner';
const act = (name,url,offset=0,extra={}) => ({
  actor:name,actorKey:'/people/'+name,action:'赞同了回答',kind:'回答',url,observed:now-offset,actionAt:now-offset,
  title:'产品标准',excerpt:'部分产品已经量产，其他厂商的成本没有公开。',...extra,
});
const view = (rows,votes=[]) => discover(rows,new Map(),new Map(votes),now,owner).view;

test('a question joins routes without copying votes, duplicate actors, malformed avatars or stale activity',()=>{
  const rows = [act('A',q(1),0,{kind:'问题',action:'关注了问题'}),act('B',a(1,2)),
    act('B',a(1,2),0,{action:'、赞同了回答'}),act('B',a(1,3)),act('',a(1,4)),act('Fake',a(1,5),0,{actorKey:'/question/1'}),
    act('A',a(4,5),31*day)];
  const {posts,activityCount,postCount} = view(rows);
  assert.equal(activityCount,3);
  assert.equal(postCount,3);
  assert.equal(posts.length,1);
  assert.equal(posts[0].peopleCount,2);
  assert.equal(posts[0].answerCount,2);
  assert.deepEqual(posts[0].items.find(i=>i.url===a(1,2)).signals,['B赞同了回答']);
  assert.equal(posts[0].unusual,false);
  assert.ok(!JSON.stringify(posts).includes('actorKey'));
});

test('a card identifies picks by permalink and profile, including people outside the rankings',t=>{
  const writer={author:'作者',authorKey:'/people/writer',authorFollowed:true};
  const rows=[act('A',a(1,1),0,{...writer,actor:'同名'}),
    act('A',a(1,1),0,{...writer,actor:'同名',action:'收藏了回答'}),
    act('B',a(1,2),0,{actor:'同名'}),act('C',q(1),0,{kind:'问题',action:'关注了问题'}),
    act('writer',a(1,1),0,writer)];
  const {posts,people,related}=view(rows);
  const item=url=>posts[0].items.find(i=>i.url===url);
  const id='curator:/people/A';
  assert.deepEqual(item(a(1,1)).pickers,[{id,name:'同名',action:'赞同了回答、收藏了回答'}]);
  assert.deepEqual(item(a(1,2)).pickers.map(p=>p.id),['curator:/people/B']);
  assert.deepEqual(item(q(1)).pickers,[]);
  assert.equal(people.length,0);
  assert.ok(related.find(p=>p.id===item(a(1,1)).authorId).followed);
  assert.ok(related.find(p=>p.id===id));
  const store=openFollowStore(':memory:',{discovery:true});
  t.after(()=>store.close());
  store.record({profile:owner,rows},now);
  assert.ok(store.reading.feedback({target:'person',id,value:'useful'},now));
  assert.equal(store.reading.snapshot(now).related.find(p=>p.id===id).feedback,'useful');
  assert.equal(store.reading.feedback({target:'person',id:'curator:/people/C',value:'less'},now),false);
});

test('a rare overlap requires prior disjoint histories, not two new names or a shared older discussion',()=>{
  const rows = [act('A',a(1,1)),act('B',a(1,2))];
  for (let i=0;i<5;i++) rows.push(act('A',a(10+i,2),10*day),act('B',a(20+i,1),12*day));
  assert.equal(view(rows).posts[0].unusual,true);
  assert.deepEqual(view(rows).posts[0].overlap,['A','B']);
  rows.push(act('A',a(20,3),11*day));
  assert.equal(view(rows).posts[0].unusual,false);
  assert.equal(view(rows).posts[0].overlap,undefined);
});

test('separate creators from selectors by profile, never recommend an already-followed writer or self',()=>{
  const by = (id,followed=null) => ({author:'同名',authorKey:'/people/'+id,authorFollowed:followed});
  const rows = [act('A',a(1,1),day,by('writer',false)),act('B',a(2,2),0,by('writer',false)),
    act('A',a(3,1),0,by('other')),act('A',a(4,3),0,by('friend',true)),act('B',a(5,2),0,by('owner')),
    act('A',a(6,3),0,{author:'同名'})];
  const {people} = view(rows,[['post:'+a(1,1),'useful']]);
  const writers = people.filter(p=>p.role==='author');
  assert.equal(writers.length,2);
  assert.equal(writers[0].postCount,2);
  assert.equal(writers[0].topicCount,2);
  assert.equal(writers[0].peopleCount,2);
  assert.equal(writers[0].days,2);
  assert.equal(writers[1].followed,null);
  assert.ok(people.find(p=>p.id==='curator:/people/A').reason.includes('最早'));
  assert.equal(view(rows,[['person:author:/people/writer','less']]).people.find(p=>p.role==='author').id,'author:/people/other');
});

test('people need repeated, distinct evidence across days and discussions, with ties giving no head start',()=>{
  const rows = (offset,topic,lag)=>[a(1,1),a(topic,2)].flatMap((url,i)=>{
    const by={authorKey:'/people/Writer',author:'Writer'};
    return [act('A',url,i*offset+lag,by),act('B',url,i*offset,by)];
  });
  const patterns = (...args)=>Object.fromEntries(view(rows(...args)).people.map(p=>[p.id,p.track]));
  const result = patterns(day,2,1000);
  assert.deepEqual(result['author:/people/Writer'],{kind:'multiple',count:2});
  assert.deepEqual(result['curator:/people/A'],{kind:'early',count:2});
  assert.equal(result['curator:/people/B'],undefined);
  assert.equal(patterns(day,2,0)['curator:/people/A'],undefined);
  for (const pair of [[0,2],[day,1]]) assert.ok(Object.values(patterns(...pair,1000)).every(v=>!v));
});

test('local feedback for a question, an answer and a person is independent, persistent and reversible',t=>{
  const dir = mkdtempSync(join(tmpdir(),'loom-discovery-'));
  const file = join(dir,'follow.sqlite');
  let store = openFollowStore(file,{discovery:true});
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  store.record({profile:owner,rows:[act('A',a(1,1)),act('A',a(2,1))]},now);
  const notes = [{target:'post',id:a(1,1),value:'less'},{target:'topic',id:q(1),value:'useful'},
    {target:'person',id:'curator:/people/A',value:'useful'}];
  for (const note of notes) assert.ok(store.reading.feedback(note,now));
  assert.equal(store.reading.feedback({...notes[0],id:'https://other.com'},now),false);
  assert.equal(store.reading.feedback({...notes[0],value:'other'},now),false);
  store.close();store = openFollowStore(file,{discovery:true});
  const {posts,people} = store.reading.snapshot(now);
  assert.equal(posts[0].feedback,'useful');
  assert.equal(posts[0].items[0].feedback,'less');
  assert.equal(people[0].feedback,'useful');
  for (const note of notes) assert.ok(store.reading.feedback({...note,value:null},now));
  assert.equal(store.reading.snapshot(now).people[0].feedback,null);
  assert.equal(store.snapshot().activity.length,2);
});

class Pending extends Error {}
function job(synthesize, enrich) {
  return {signal: new AbortController().signal, PendingError:Pending, synthesize,enrich,news:()=>[]};
}
const text='统计数据表明成本上升了两成。';
function answer(_,options) {
  const docs = JSON.parse(options.messages[1].content).docs;
  const content = JSON.stringify({items:docs.map(({i})=>({i,claim:'成本上升',evidence:text,delta:'增加了成本数据'}))});
  assert.ok(options.validate(content));
  return {content};
}

test('resumes a pending analysis unchanged and invalidates stale content without leaking account metadata',async t=>{
  const store = openFollowStore(':memory:',{discovery:true});
  t.after(()=>store.close());
  const prior = act('Reader1',a(1,1));
  const later = act('Reader2',a(1,2),0,{authorKey:'/people/writer',author:'作者',authorFollowed:false});
  store.record({profile:owner,rows:[prior]},now-day);
  store.record({profile:owner,rows:[later]},now);
  const calls = [];
  const synthesize = (...args)=>{
    const request = JSON.stringify(args);
    assert.doesNotMatch(request,/Reader[12]|people\/writer|people\/owner/);
    calls.push(request);
    if (calls.length===1) throw new Pending();
    return answer(...args);
  };
  let count=0;
  const opts = job(synthesize, async (urls,_,profile)=>{
    assert.equal(profile,owner);
    count++;
    return {state:'ready',rows:[{url:later.url,body:text,author:'作者',authorKey:'/people/writer',authorFollowed:false}]};
  });
  await store.reading.run(opts,now);
  assert.equal(store.reading.snapshot(now).analysisState,'pending');
  await store.reading.run(opts,now+60_000);
  assert.equal(count,1);
  assert.equal(calls[0],calls[1]);
  assert.equal(store.reading.snapshot(now).analysisState,'ready');
  const [post] = store.reading.snapshot(now).posts;
  assert.equal(post.items[0].scope,'body');
  assert.equal(post.items[0].insight.comparedUrl,prior.url);
  assert.ok(post.items[0].insight.delta);
  assert.equal(store.snapshot().activity[0].authorKey,undefined);
  store.record({profile:owner,rows:[{...prior,excerpt:'更改过的文字'}]},now+80000);
  assert.equal(store.reading.snapshot(now+80000).posts[0].items.find(i=>i.url===prior.url).insight,undefined);
});

test('missing lead summaries use captured text between collection cycles without more browser reads',async t=>{
  const store=openFollowStore(':memory:',{discovery:true});
  t.after(()=>store.close());
  const rows=Array.from({length:9},(_,i)=>act('A',a(i+1,1)));
  store.record({profile:owner,rows},now);
  let reads=0;
  const opts=job(answer,async()=>{reads++;return {state:'ready',rows:[]};});
  for (const [offset,count] of [[0,4],[10_000,4],[60_000,8],[120_000,9]]) {
    await store.reading.run(opts,now+offset);
    const view=store.reading.snapshot(now+offset);
    assert.equal(view.posts.filter(p=>p.items[0].insight).length,count);
    assert.equal(reads,1);
  }
});

test('account mismatch, blocked login and stopping the service cannot queue analysis',async t=>{
  const store = openFollowStore(':memory:',{discovery:true});
  t.after(()=>store.close());
  store.record({profile:owner,rows:[act('A',a(1,1))]},now);
  let calls=0;
  const options=job(()=>{calls++;},async()=>({state:'accountChanged',rows:[]}));
  await store.reading.run(options,now);
  assert.equal(store.get('state'),'accountChanged');
  assert.equal(store.snapshot().activity.length,0);
  assert.equal(store.reading.feedback({target:'post',id:a(1,1),value:'useful'},now),false);
  store.set('state','login');
  await store.reading.run(options,now+day);
  store.set('state','ready');
  await store.reading.run({...options,signal:AbortSignal.abort()},now+day);
  assert.equal(calls,0);
  assert.equal(store.get('pendingDiscovery'),null);
});

test('a high-scoring analyzed answer leaves a reading slot for new material in a tracked question',async t=>{
  const store = openFollowStore(':memory:',{discovery:true});
  t.after(()=>store.close());
  const original = a(1,1), fresh = a(1,2);
  store.record({profile:owner,rows:[act('A',original)]},now-day);
  store.reading.feedback({target:'topic',id:q(1),value:'useful'},now-day);
  const reads=[];
  const options=job(answer,async urls=>{
    reads.push(urls);
    return {state:'ready',rows:urls.map(url=>({url,body:text}))};
  });
  await store.reading.run(options,now-day);
  store.record({profile:owner,rows:[act('B',fresh),...Array.from({length:6},(_,i)=>act('C',a(i+5,1)))]},now-3600000);
  await store.reading.run(options,now-3600000);
  assert.equal(reads[1][0],fresh);
  assert.equal(reads[1].length,3);
  assert.equal(store.reading.snapshot(now).posts[0].items.length,2);
});
