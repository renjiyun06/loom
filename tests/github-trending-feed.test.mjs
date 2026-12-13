import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import http from 'node:http';
import {openGithubFeed,dayInShanghai} from '../src/tools/github-trending-store.mjs';
import {collectBoards,evidence} from '../src/tools/github-trending-source.mjs';
import {refreshGithub,decodeCards} from '../src/tools/github-trending-feed.mjs';
import {createHandler} from '../src/web/server.mjs';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {LoomTextPending} from '../third_party/worldmonitor/server/_shared/loom-text.ts';

const now=Date.UTC(2026,11,13,1), day=dayInShanghai(now);
const rootFor=t=>{
  const dir=mkdtempDisposableSync(join(tmpdir(),'loom-github-'));
  t.after(()=>dir.remove());
  return dir.path;
};
const entry=n=>({repositoryId:n,fullName:'sample/project-'+n,release:'123',
  sources:['https://github.com/sample/project-'+n+'#readme'],previouslyShown:false});
const analysis=i=>({i,summary:'用中文讲清用途。',problemSolved:'省去手动转换。',howItWorks:'按关键字检索索引。',
  useCases:['查找日志。'],limitations:'需要建立索引。',updateNote:null});
const render=(inputs,items)=>decodeCards(JSON.stringify({items}),inputs);
const choose=async inputs=>render(inputs,inputs.slice(0,4).map((_,i)=>analysis(i)));
const candidates=[1,2,3,4,5,6,7,8].map(n=>entry(n));
const board=async()=>candidates.map((r,index)=>({fullName:r.fullName,starsToday:20-index}));
const inspect=async name=>candidates.find(r=>r.fullName===name);

test('boards merge languages, keep successful sources and roll hourly vs daily independently',async t=>{
  const db=openGithubFeed(rootFor(t));
  try {
    const calls=[];
    const read=async key=>{
      calls.push(key);
      if (key==='weekly') throw Error('offline');
      return [{fullName:'sample/core'},{fullName:'../bad'},{fullName:'sample/'+key}];
    };
    const rows=await collectBoards(db,now,day,read);
    assert.equal(calls.length,6);
    assert.equal(rows.length,6);
    assert.equal(rows[0].boards.length,5);
    calls.length=0;
    await collectBoards(db,now+60000,day,read);
    assert.deepEqual(calls,['weekly']);
    calls.length=0;
    await collectBoards(db,now+3600000,day,read);
    assert.deepEqual(calls,['python','javascript','typescript','weekly']);
    assert.equal((await collectBoards(db,now+30*3600000,'next',async()=>[])).length,0);
  } finally { db.close(); }
});

test('hourly candidates survive until the next edition and contribute at most once per language',async t=>{
  const db=openGithubFeed(rootFor(t));
  try {
    const read=key=>key==='python' ? [{fullName:'sample/current'}] : [];
    await collectBoards(db,now,day,key=>[...read(key),...(key==='python'?[{fullName:'sample/brief'}]:[])]);
    const rows=await collectBoards(db,now+23*3600000,'next',read);
    assert.deepEqual(rows.map(row=>row.fullName),['sample/current','sample/brief']);
    assert.deepEqual(rows[0].boards,['python']);
    const after=await collectBoards(db,now+24*3600000,'next',read);
    assert.deepEqual(after.map(row=>row.fullName),['sample/current']);
  } finally {db.close()}
});

test('only public README evidence, trusted sources and meaningful new releases can be used', async()=>{
  const info={visibility:'public',id:1,full_name:'sample/new-name'};
  const release={id:2,published_at:new Date(now).toISOString(),body:'增加离线推理。',html_url:'https://github.com/sample/new-name/releases/tag/v2'};
  const calls=[];
  const request=async route=>{
    calls.push(route);
    if(route.endsWith('/readme'))return {encoding:'base64',content:Buffer.from('Example manual. '.repeat(15)).toString('base64')};
    return route.endsWith('/latest')?release:info;
  };
  const store={latest:()=>({release:'1',publishedAt:now-10000})};
  assert.equal(await evidence('../bad',store,request),undefined);
  assert.equal(calls.length,0);
  assert.equal(await evidence('sample/x',store,async()=>({...info,visibility:'private'})),undefined);
  const repo=await evidence('sample/x',store,request);
  assert.equal(repo.fullName,info.full_name);
  assert.ok(repo.readme.includes('Example manual'));
  assert.equal(render([repo],[analysis(0)]),null);
  const [update]=render([repo],[{...analysis(0),sources:['https://invalid.invalid/'],updateNote:release.body}]);
  assert.deepEqual(update.analysis.sources,['https://github.com/sample/new-name#readme',release.html_url]);
  release.published_at=new Date(now-15000).toISOString();
  assert.equal(await evidence('sample/x',store,request),undefined);
  for (const items of [[analysis(0),analysis(0)],[analysis(2)],[{...analysis(0),useCases:[]}]]) {
    assert.equal(render([entry(1)],items),null);
  }
});

test('daily selection resumes the exact prompt, never presents old manual analyses as arrivals',async t=>{
  const root=rootFor(t);
  const db=openGithubFeed(root);
  try {
    const old=new DatabaseSync(join(root,'state/github-trending/repositories.sqlite'));
    old.prepare('INSERT INTO repositories VALUES (?,?,?,?)').run(11,'sample/manual','{}','2026-10-01');
    old.close();
    await refreshGithub(root,{now:now-3600000,read:board,inspect,choose});
    assert.deepEqual(db.snapshot().items,[]);
    let original;
    await refreshGithub(root,{now,read:board,inspect,choose:async inputs=>{original=inputs;throw new LoomTextPending()}});
    assert.equal(db.snapshot().pending,1);
    await refreshGithub(root,{now:now+300000,read:board,inspect:()=>assert.fail(),choose:async inputs=>{
      assert.deepEqual(inputs,original);
      return choose(inputs);
    }});
    assert.equal(db.snapshot().pending,0);
    assert.equal(db.count(day),4);
    await refreshGithub(root,{now:now+600000,read:board,inspect,choose:()=>assert.fail()});
    assert.deepEqual(db.snapshot().items.map(p=>p.fullName),original.slice(0,4).map(r=>r.fullName));
  } finally { db.close(); }
});

test('the text client polls the local bridge and publishes only validated, source-linked cards',async t=>{
  const root=rootFor(t), requests=[];
  const id='f'.repeat(64);
  const bridge=http.createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({url:req.url,body:Buffer.concat(chunks).toString()});
    const content=JSON.stringify({items:[analysis(2),analysis(1),analysis(0)]});
    res.end(JSON.stringify(req.method==='POST'?{id,state:'queued'}:{id,state:'done',content}));
  });
  await new Promise(r=>bridge.listen(0,'127.0.0.1',r));
  const local={LOOM_WM_TEXT_URL:'http://127.0.0.1:'+bridge.address().port,LOOM_WM_TEXT_TOKEN:'fixture'};
  const prior={...process.env};
  Object.assign(process.env,local);
  try {
    await refreshGithub(root,{now,read:board,inspect});
    assert.deepEqual(requests.map(r=>r.url),['/jobs','/jobs/'+id]);
    const body=JSON.parse(requests[0].body);
    assert.equal(body.operation,'synthesize');
    assert.equal(JSON.parse(body.messages[1].content).records[2].fullName,candidates[2].fullName);
    const db=openGithubFeed(root);
    try {
      const {items,pending}=db.snapshot();
      assert.equal(items.length,3);
      assert.deepEqual(items[0].sources,candidates[2].sources);
      assert.equal(pending,0);
    } finally { db.close(); }
  } finally {
    for(const key of Object.keys(local)) {
      if(prior[key]===undefined) delete process.env[key];
      else process.env[key]=prior[key];
    }
    await new Promise(r=>bridge.close(r));
  }
});

test('pagination, feedback, deduplication by repository ID and replacement only with an update note',async t=>{
  const root=rootFor(t);
  let db=openGithubFeed(root);
  try {
    const cards=await choose(candidates);
    db.publish(cards,day,now);
    const first=db.snapshot({limit:2});
    assert.ok(first.more);
    assert.deepEqual(first.unreadIds,[4,3,2,1]);
    assert.deepEqual(db.snapshot({before:3}).items.map(p=>p.id),[2,1]);
    db.react({id:4,feedback:'less',feedbackReason:'  过于简单  '});
    db.close();
    db=openGithubFeed(root);
    assert.equal(db.snapshot().items[0].feedbackReason,'过于简单');
    db.react({id:4,feedback:'useful'});
    assert.equal(db.snapshot().items[0].feedbackReason,null);
    for (const change of [{read:false},{read:true,feedback:'less'},{feedback:'bad'},
      {feedback:'less',feedbackReason:'字'.repeat(501)},{feedback:null,feedbackReason:'test'}])
      assert.throws(()=>db.react({id:4,...change}),{status:400});
    db.react({id:4,read:true});
    const next='2026-12-14';
    assert.equal(db.publish(cards.map(c=>({...c,fullName:'new/alias'})),next),0);
    assert.equal(db.publish([{...cards[0],release:'2'}],next),0);
    assert.equal(db.publish([{...cards[0],release:'2',updateNote:'支持自定义语言。'},
      {...cards[1],release:'3',updateNote:'支持离线使用。'}],next),2);
    const refreshed=db.snapshot();
    assert.equal(refreshed.items.length,4);
    assert.equal(refreshed.items[0].feedback,null);
    assert.ok(!refreshed.unreadIds.includes(3));
    assert.ok(!refreshed.unreadIds.includes(4));
    db.react({id:3,read:true});
    assert.deepEqual(db.snapshot().unreadIds,refreshed.unreadIds);
  } finally {db.close()}
});

test('authenticated mobile requests only accept same-origin feedback and keep read state isolated',async t=>{
  const root=rootFor(t);
  const db=openGithubFeed(root);
  db.publish(await choose(candidates),day,now);
  db.close();
  const loginSessions=new LoginSessions(':memory:');
  const origin='https://phone.example';
  const server=http.createServer(createHandler({businessRoot:root,origin,loginSessions,
    username:'test',passwordSalt:'0'.repeat(32),passwordHash:'0'.repeat(64)},{}));
  t.after(async()=>{await new Promise(r=>server.close(r));loginSessions.close()});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const headers={host:'phone.example',origin,cookie:'__Host-loom-web='+loginSessions.issue(origin),'content-type':'application/json'};
  const request=(suffix='',body,extra={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:'/api/github/trending'+suffix,
      method:body?'POST':'GET',headers:{...headers,...extra}},res=>{
      const chunks=[];
      res.on('data',c=>chunks.push(c));
      res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks))}));
    });
    req.on('error',reject);
    req.end(body && JSON.stringify(body));
  });
  assert.equal((await request('',null,{cookie:''})).status,401);
  assert.equal((await request('',null,{origin:'https://unrelated.example'})).status,403);
  assert.equal((await request('/read',{id:4,read:true},{'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await request('/read',{id:4,read:true},{'content-type':'text/plain'})).status,415);
  assert.equal((await request('/read',{id:4,read:false})).status,400);
  const feed=await request('?rule=all&unread=1&limit=1');
  assert.equal(feed.status,200);
  assert.equal(feed.data.items.length,1);
  assert.equal(feed.data.items[0].url,'https://github.com/sample/project-1');
  assert.equal((await request('/read?rule=all',{id:4,feedback:'less',feedbackReason:'用途重复'})).status,200);
  assert.equal((await request()).data.items[0].feedbackReason,'用途重复');
  assert.equal((await request('/read?rule=all',{id:4,read:true})).status,200);
  assert.deepEqual((await request()).data.unreadIds,[3,2,1]);
});
