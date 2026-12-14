import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {item,openRecommendations} from '../src/tools/world-monitor-recommend-store.mjs';

const day = 86_400_000;
const start = Date.UTC(2026, 10, 1);
const profile = '/people/reader';
const answer = n => ({kind:'回答', url:'https://www.zhihu.com/question/18/answer/' + n,
  title:'同一个问题', author:'用户' + n, excerpt:'回答摘要' + n});
const feed = (...rows) => ({profile, scanned:rows.length, rows});
const urls = rows => rows.map(row => row.url);
const body = '以相似三角形为例，逐步推导几何关系。';

function collect(db, batch, now) {
  const count = db.record(batch,now);
  const requested = db.needsOriginals(now,50);
  db.recordOriginals(requested, requested.map(url=>({url,body})), now);
  return count;
}

function decide(db,batch,results) {
  db.commit(batch,results,batch.posts.map(()=> '用几何作图解释三角形相似性。'));
}

function open(t) {
  const store = openRecommendations(':memory:');
  t.after(() => store.close());
  return store;
}

test('repeated cards and titles deduplicate by original, retaining distinct answers and first-seen rank', t => {
  const db = open(t);
  const a = answer(1), b = answer(2), c = answer(3);
  const article = {kind:'文章', url:'https://zhuanlan.zhihu.com/p/1', title:'文章'};
  const repeat = {...article, title:'另一张卡片的标题'};
  assert.equal(collect(db,feed(a, article, b, repeat), start), 3);
  const first = db.nextBatch();
  assert.deepEqual(urls(first.posts), urls([a, article, b]));
  assert.equal(first.posts[1].title, article.title);
  assert.equal(db.snapshot().scanned, 4);
  assert.equal(db.snapshot().pending, 3);
  decide(db,first, [[0], [0], [0]]);
  assert.equal(collect(db,feed(b, c, repeat), start + day), 1);
  const next = db.nextBatch();
  assert.deepEqual(urls(next.posts), [c.url]);
  decide(db,next, [[0]]);
  const page = db.snapshot({limit:2});
  assert.equal(page.more, true);
  assert.deepEqual(urls(page.items), urls([c, a]));
  assert.deepEqual(page.items.map(p => p.seenAt), [start + day, start]);
  const tail = db.snapshot({limit:2, before:page.items.at(-1).id});
  assert.equal(tail.more, false);
  assert.deepEqual(urls(tail.items), urls([article, b]));
  assert.equal(db.record(feed(a), start + 2*day), 0);
  assert.equal(db.nextBatch(), null);
});

test('combined recommendations merge matches before paging, without creating a rule', t => {
  const db=open(t);
  db.saveRule({name:'人生',criteria:'个人成长'},start);
  const all=opts=>db.snapshot({rule:'all',...opts});
  assert.equal(all().combinedTotal,0);
  const rows=[1,2,3,4,5].map(answer);
  collect(db,feed(...rows),start);
  const batch=db.nextBatch();
  assert.equal(batch.rules.length,3);
  decide(db,batch,[[1],[0,1],[],[2],[0,2]]);
  const first=all({limit:2});
  assert.equal(first.rule,'all');
  assert.equal(first.combinedTotal,4);
  assert.deepEqual(first.rules,db.snapshot().rules);
  assert.deepEqual(urls(first.items),urls([rows[0],rows[1]]));
  assert.deepEqual(first.items.map(p=>p.sources),[['AI 科技'],['数学','AI 科技']]);
  assert.ok(first.more);
  const second=all({limit:2,before:first.items[1].id});
  assert.deepEqual(urls(second.items),urls([rows[3],rows[4]]));
  assert.equal(second.combinedTotal,4);
  assert.equal(second.more,false);
  assert.equal(second.items[1].summary,db.snapshot().items[1].summary);
  const {id}=first.items[1];
  db.markRead({id,read:true});
  assert.equal(db.snapshot().items[0].read,true);
  const unread=all({unread:true,limit:1});
  assert.deepEqual(unread.unreadIds,[first.items[0].id,...second.items.map(p=>p.id)]);
  assert.equal(unread.combinedTotal,3);
  assert.equal(unread.items.length,1);
  assert.equal(unread.more,true);
  const rest=all({unread:true,before:unread.items[0].id});
  assert.equal(rest.combinedTotal,3);
  assert.deepEqual(rest.items,second.items);
  assert.equal(rest.unreadIds,undefined);
  assert.equal(first.unreadIds,undefined);
  assert.throws(()=>db.setFeedback('all',{id:batch.posts[2].id,feedback:'less'}),{status:400});
  const [math,tech,life]=first.rules;
  db.removeRule(math.id);
  assert.deepEqual(all().items[1].sources,[tech.name]);
  db.removeRule(tech.id);
  assert.deepEqual(urls(all().items),urls([rows[3],rows[4]]));
  db.removeRule(life.id);
  assert.equal(all().rule,null);
  assert.deepEqual(all().items,[]);
});

test('a partial result leaves only the unfinished parallel job queued for recovery', t => {
  const db=open(t);
  collect(db,feed(...[1,2,3].map(answer)),start);
  const batch=db.nextBatch();
  decide(db,{...batch,posts:batch.posts.slice(1)},[[0],[0]]);
  const remaining=db.nextBatch();
  assert.equal(remaining.posts.length,1);
  assert.equal(remaining.posts[0].url,answer(1).url);
  db.deferBatch(remaining,start);
  collect(db,feed(answer(4)),start+day);
  const retry=db.nextBatch(1,1000,start+day);
  assert.equal(retry.posts[0].url,answer(1).url);
  assert.equal(db.snapshot().items.length,2);
});

test('one original can match several rules with shared read state and independently filtered lists', t => {
  const db = open(t);
  collect(db,feed(answer(1), answer(2), answer(3)), start);
  decide(db,db.nextBatch(), [[0, 1], [1], []]);
  const {rules, items:[shared]} = db.snapshot();
  assert.deepEqual(rules.map(r => [r.total,r.unread]), [[1,1], [2,2]]);
  const rule = rules[1].id;
  db.markRead({id:shared.id, read:true});
  assert.equal(db.snapshot({rule}).items[0].read, true);
  assert.deepEqual(db.snapshot().rules.map(r => r.unread), [0,1]);
  assert.deepEqual(urls(db.snapshot({rule, unread:true}).items), [answer(2).url]);
  db.removeRule(rules[0].id);
  assert.equal(db.snapshot({rule}).items[0].read, true);
  db.markRead({id:shared.id, read:false});
  assert.equal(db.snapshot({rule, unread:true}).items.length, 2);
});

test('feedback persists per stream, can be changed or cleared and does not affect read state', t => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'loom-recommend-feedback-'));
  const file = join(folder.path, 'test.sqlite');
  let db = openRecommendations(file);
  t.after(() => { db.close(); folder.remove(); });
  db.saveRule({name:'人生',criteria:'个人成长'},start);
  collect(db,feed(answer(1)),start);
  decide(db,db.nextBatch(),[[0,1]]);
  const {items:[{id}],rules:[math,tech,life]} = db.snapshot();
  const first = rule => db.snapshot({rule:rule.id}).items[0];
  db.setFeedback(math.id,{id,feedback:'useful'});
  assert.equal(first(tech).feedback,null);
  db.setFeedback(tech.id,{id,feedback:'less'});
  const combined=()=>db.snapshot({rule:'all'}).items[0];
  assert.equal(combined().feedback,null);
  db.setFeedback('all',{id,feedback:'useful'});
  db.close();
  db = openRecommendations(file);
  assert.equal(combined().feedback,'useful');
  db.setFeedback('all',{id,feedback:null});
  assert.equal(combined().feedback,null);
  assert.equal(first(math).feedback,'useful');
  assert.equal(first(tech).feedback,'less');
  assert.equal(first(tech).read,false);
  const before = db.snapshot();
  for (const rule of [undefined,'','missing',life.id])
    assert.throws(()=>db.setFeedback(rule,{id,feedback:'less'}),{status:400});
  for (const input of [null,{id},{id,feedback:'bad'},{id,feedback:false},
    {id:String(id),feedback:null},{id:id+1,feedback:'less'}])
    assert.throws(()=>db.setFeedback(math.id,input),{status:400});
  assert.deepEqual(db.snapshot(),before);
  db.markRead({id,read:true});
  db.setFeedback(math.id,{id,feedback:'less'});
  assert.equal(first(math).feedback,'less');
  db.setFeedback(math.id,{id,feedback:null});
  assert.equal(first(math).feedback,null);
  assert.equal(first(tech).feedback,'less');
  assert.equal(first(math).read,true);
});

test('optional reasons are private to the stream, editable and cleared on a vote change', t => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'loom-reason-'));
  const file = join(folder.path, 'test.sqlite');
  let db = openRecommendations(file);
  t.after(() => { db.close(); folder.remove(); });
  collect(db,feed(answer(1)),start);
  decide(db,db.nextBatch(),[[0,1]]);
  const {items:[{id}],rules:[math,tech]} = db.snapshot();
  const first = rule => db.snapshot({rule}).items[0];
  const vote = (rule,feedbackReason,feedback='less') => db.setFeedback(rule,{id,feedback,feedbackReason});
  vote('all','  只有参数，没有论证。  ');
  vote(tech.id,'广告');
  assert.equal(first('all').feedbackReason,'只有参数，没有论证。');
  assert.equal(first(math.id).feedbackReason,null);
  assert.equal(first(tech.id).feedbackReason,'广告');
  for (const reason of [42,{},false,'字'.repeat(501)])
    assert.throws(()=>vote('all',reason),{status:400});
  for (const choice of ['useful',null])
    assert.throws(()=>vote('all','理由',choice),{status:400});
  assert.equal(first('all').feedbackReason,'只有参数，没有论证。');
  vote('all','字'.repeat(500));
  db.close();
  db = openRecommendations(file);
  assert.equal(first('all').feedbackReason,'字'.repeat(500));
  assert.equal(first('all').read,false);
  vote('all','  ');
  assert.equal(first('all').feedbackReason,null);
  assert.equal(first('all').feedback,'less');
  vote(tech.id,null,null);
  assert.equal(first(tech.id).feedbackReason,null);
  vote('all','观点没有依据');
  db.setFeedback('all',{id,feedback:'useful'});
  assert.equal(first('all').feedbackReason,null);
});

test('new criteria hide stale hits while rescreening, keep read flags and retain private reasons', t => {
  const db = open(t);
  collect(db,feed(...[1,2,3,4].map(answer)),start);
  decide(db,db.nextBatch(),[[0],[0],[0],[]]);
  const {rules:[math],items:[read,keep,drop]} = db.snapshot();
  const unread = () => db.snapshot({rule:'all',unread:true});
  db.markRead({id:read.id,read:true});
  db.setFeedback('all',{id:drop.id,feedback:'less',feedbackReason:'只列结论'});
  db.saveRule({...math,criteria:'解释巧妙解法'},start);
  assert.deepEqual(unread().items,[]);
  assert.equal(unread().pending,4);
  const batch = db.nextBatch();
  assert.ok(!JSON.stringify(batch).includes('只列结论'));
  decide(db,batch,[[0],[0],[],[0]]);
  assert.deepEqual(urls(unread().items),[keep.url,answer(4).url]);
  assert.equal(db.snapshot().items[0].read,true);
  db.prune(start+31*day);
  assert.ok(db.recent(start).some(p=>p.id===drop.id && p.combinedFeedbackReason==='只列结论'));
});

test('late decisions skip edited or deleted rules, leaving unaffected matches intact', t => {
  const db = open(t);
  db.saveRule({name:'人生',criteria:'个人成长'},start);
  collect(db,feed(answer(1), answer(2)), start);
  const old = db.nextBatch();
  const [math, tech, life] = db.snapshot().rules;
  db.saveRule({...math, criteria:'只收几何构造'}, start);
  db.removeRule(life.id);
  decide(db,old, [[0,1,2], [0]]);
  assert.deepEqual(db.snapshot().rules.map(r => [r.id,r.total]), [[math.id,0],[tech.id,1]]);
  assert.equal(db.snapshot().pending, 2);
  const current = db.nextBatch();
  assert.equal(current.rules.length, 1);
  assert.equal(current.rules[0].criteria, '只收几何构造');
  decide(db,current, [[], [0]]);
  assert.deepEqual(urls(db.snapshot({rule:math.id}).items), [answer(2).url]);
  db.saveRule({...tech, name:'新名字'}, start);
  assert.equal(db.nextBatch(), null, 'a name-only change should keep previous decisions');
  assert.deepEqual(urls(db.snapshot({rule:tech.id}).items), [answer(1).url]);
});

test('a rule replays 30 days including unselected posts, while older hits and pending work survive pruning', t => {
  const db = open(t);
  collect(db,feed(answer(1), answer(2)), start);
  decide(db,db.nextBatch(), [[0], []]);
  collect(db,feed(answer(3)), start + day);
  decide(db,db.nextBatch(), [[]]);
  collect(db,feed(answer(4)), start + 2*day);
  const now = start + 31*day;
  db.prune(now);
  assert.deepEqual(urls(db.recent(now)), urls([answer(4), answer(3)]));
  assert.deepEqual(urls(db.snapshot().items), [answer(1).url]);
  const rule = db.saveRule({name:'复盘', criteria:'第一手案例'}, now);
  const replay = db.nextBatch();
  assert.deepEqual(urls(replay.posts), [answer(4).url]);
  decide(db,replay, [[replay.rules.findIndex(r => r.id === rule)]]);
  const backfill = db.nextBatch();
  assert.deepEqual(urls(backfill.posts), [answer(3).url]);
  decide(db,backfill, [[0]]);
  assert.deepEqual(urls(db.snapshot({rule}).items), urls([answer(4), answer(3)]));
  collect(db,feed(answer(5)), now);
  db.prune(now + 31*day);
  assert.deepEqual(urls(db.nextBatch().posts), [answer(5).url]);
  assert.deepEqual(urls(db.snapshot({rule}).items), urls([answer(4), answer(3)]));
  assert.equal(db.record(feed(answer(2)), now + 31*day), 1, 'expired non-match has been pruned');
});

test('the disk store resumes outstanding full-text analysis, and an intentionally empty rule list stays empty', t => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'loom-recommend-'));
  const file = join(folder.path, 'test.sqlite');
  let db = openRecommendations(file);
  t.after(() => { db.close(); folder.remove(); });
  assert.deepEqual(db.snapshot().rules.map(r => r.name), ['数学', 'AI 科技']);
  db.record(feed(answer(1)), start);
  assert.equal(db.nextBatch(), null);
  db.recordOriginals([answer(1).url],[{url:answer(1).url, body}],start);
  const job = db.nextBatch();
  assert.equal(db.snapshot().items.length, 0);
  db.close();
  db = openRecommendations(file);
  const queued = db.nextBatch();
  assert.equal(JSON.stringify(queued),JSON.stringify(job));
  assert.equal(queued.posts[0].detail, body);
  decide(db,queued, [[1]]);
  for (const rule of db.snapshot().rules) db.removeRule(rule.id);
  db.close();
  db = openRecommendations(file);
  assert.deepEqual(db.snapshot().rules, []);
  assert.equal(db.snapshot().rule, null);
  assert.equal(db.nextBatch(), null);
  db.saveRule({name:'重新开始',criteria:'项目总结'}, start);
  assert.deepEqual(urls(db.nextBatch().posts), [answer(1).url]);
});

test('screened misses need no summary, survive restart and remain available for rule edits', t=>{
  const folder=mkdtempDisposableSync(join(tmpdir(),'loom-recommend-screen-'));
  const file=join(folder.path,'test.sqlite');
  let db=openRecommendations(file);
  t.after(()=>{db.close();folder.remove();});
  collect(db,feed(answer(1),answer(2),answer(3)),start);
  const {posts,rules,screenIds}=db.nextBatch();
  const [a,b,c]=posts;
  assert.deepEqual(screenIds,[a.id,b.id,c.id]);
  const remaining=db.finishScreen(new Set([b.id]));
  assert.deepEqual(remaining.map(p=>p.id),[a.id,c.id]);
  db.close();
  db=openRecommendations(file);
  const resumed=db.nextBatch();
  assert.deepEqual(resumed.posts,remaining);
  assert.equal(resumed.screenIds,undefined);
  assert.equal(db.snapshot().pending,2);
  for (const r of rules) assert.equal(db.decision(r.id,b.id),0);
  const missed=db.recent(start).find(p=>p.id===b.id);
  assert.equal(missed.summary,null);
  assert.equal(missed.detail,body);
  decide(db,resumed,[[0],[]]);
  assert.equal(db.nextBatch(),null);
  db.saveRule({id:rules[0].id,name:'数学',criteria:'新的主题'},start);
  const again=db.nextBatch();
  assert.equal(again.screenIds,undefined);
  assert.ok(again.posts.some(p=>p.id===b.id));
  assert.equal(db.decision(rules[0].id,b.id),null);
  assert.equal(db.decision(rules[1].id,b.id),0);
});

test('late Jev misses cannot overwrite edited rules or screen private criteria and retries', t=>{
  const db=open(t);
  collect(db,feed(answer(1)),start);
  const {posts:[a],rules:[math,tech]}=db.nextBatch();
  db.saveRule({id:math.id,name:'新标准',criteria:'自定义偏好'},start);
  db.finishScreen(new Set([a.id]));
  assert.equal(db.decision(math.id,a.id),null);
  assert.equal(db.decision(tech.id,a.id),0);
  const edited=db.nextBatch();
  assert.equal(edited.screenIds,undefined);
  decide(db,edited,[[0]]);
  collect(db,feed(answer(2)),start);
  assert.equal(db.nextBatch().screenIds,undefined);
  decide(db,db.nextBatch(),[[]]);
  db.removeRule(math.id);
  collect(db,feed(answer(3)),start);
  assert.ok(db.nextBatch().screenIds);
  db.finishScreen(new Set());
  assert.equal(db.nextBatch().screenIds,undefined);
  db.deferBatch(db.nextBatch(),start);
  assert.equal(db.nextBatch(3,1000,start+day).screenIds,undefined);
});

test('a different account sees no private rules or posts and cannot pollute the original history', t => {
  const db = open(t);
  collect(db,feed(answer(1)), start);
  decide(db,db.nextBatch(), [[0]]);
  db.record({...feed(answer(2)), profile:'/people/other'}, start + day);
  const locked = db.snapshot();
  assert.deepEqual(db.snapshot({rule:'all'}),locked);
  assert.deepEqual(db.snapshot({rule:'all',unread:true}),locked);
  assert.equal(db.get('profile'), profile);
  assert.equal(locked.state, 'accountChanged');
  assert.equal(locked.lastSuccess, null);
  assert.deepEqual(locked.rules, []);
  assert.deepEqual(locked.items, []);
  assert.equal(db.record(feed(answer(1)), start + 2*day), 0);
  assert.equal(db.snapshot().state, 'ready');
  assert.deepEqual(urls(db.recent(start + 2*day)), [answer(1).url]);
});

test('invalid inputs never overwrite a rule, mark another post read, or import non-Zhihu links', t => {
  const db = open(t);
  const before = db.snapshot();
  const invalid = {status:400};
  for (const rule of [{name:' '}, {name:'文'.repeat(25)}, {criteria:42}, {criteria:'x'.repeat(501)},
    {id:'deleted'}, {name:' ai 科技 '}, {name:'起名', criteria:'\n'}]) {
    assert.throws(() => db.saveRule({name:'新建',criteria:'经验',...rule},start),invalid);
  }
  assert.throws(() => db.removeRule('missing'), invalid);
  assert.throws(() => db.record(feed(), start));
  assert.throws(() => db.record({...feed(answer(1)),profile:''}, start));
  const external = {...answer(1), url:'https://www.zhihu.com.invalid/question/18/answer/1'};
  assert.throws(() => db.record(feed(external), start));
  assert.deepEqual(db.snapshot(), before);
  const video = {...answer(2),kind:'视频',url:'https://www.zhihu.com/zvideo/2'};
  assert.equal(collect(db,feed(external, video, answer(1)), start),1);
  decide(db,db.nextBatch(), [[0]]);
  const {id} = db.snapshot().items[0];
  for (const input of [{id,read:'true'}, {id:String(id), read:true}, {id:id+1, read:true}]) {
    assert.throws(() => db.markRead(input), invalid);
  }
  assert.deepEqual(urls(db.snapshot({unread:true}).items), [answer(1).url]);
});

test('legacy hits remain readable but all card-only decisions and truncated details are discarded once', t => {
  const folder=mkdtempDisposableSync(join(tmpdir(),'loom-recommend-legacy-'));
  const file=join(folder.path,'legacy.sqlite');
  const legacy=new DatabaseSync(file);
  legacy.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE posts(id INTEGER PRIMARY KEY, url TEXT UNIQUE, kind TEXT, title TEXT, author TEXT,
      excerpt TEXT, seenAt INTEGER, read INTEGER, detail TEXT);
    CREATE TABLE rules(id TEXT PRIMARY KEY, name TEXT UNIQUE, criteria TEXT);
    CREATE TABLE matches(rule TEXT, post INTEGER, hit INTEGER, PRIMARY KEY(rule,post));
    INSERT INTO settings VALUES ('initialized','true'),('state','"ready"'),('batch','{"posts":[{"detail":"片段"}]}');
    INSERT INTO rules VALUES ('a','旧规则','旧标准');
    INSERT INTO matches VALUES ('a',1,1),('a',2,1),('a',3,0),('a',4,NULL);`);
  const insert=legacy.prepare("INSERT INTO posts VALUES (?,?,'回答','标题','作者','预览',?,1,'片段')");
  for (let i=1;i<=4;i++) insert.run(i,answer(i).url,start);
  legacy.close();
  let db=openRecommendations(file);
  t.after(()=>{ db.close(); folder.remove(); });
  const migrated=db.snapshot();
  assert.equal(db.snapshot({rule:'all'}).items[0].summary,null);
  assert.equal(migrated.items[0].feedback,null);
  db.setFeedback('a',{id:2,feedback:'useful'});
  assert.throws(()=>db.setFeedback('a',{id:4,feedback:'useful'}),{status:400});
  assert.equal(migrated.pending,4);
  assert.deepEqual(migrated.rules.map(r=>[r.id,r.name,r.criteria,r.total,r.unread]),[['a','旧规则','旧标准',2,0]]);
  assert.deepEqual(migrated.items.map(p=>[p.id,p.summary,p.read]),[[2,null,true],[1,null,true]]);
  assert.ok(db.recent(start).every(p=>p.detail===null));
  assert.equal(db.decision('a',2),null);
  assert.equal(db.nextBatch(),null);
  assert.deepEqual(db.needsOriginals(start),[2,1,4].map(i=>answer(i).url));
  db.recordOriginals(db.needsOriginals(start,4),[1,3].map(i=>({url:answer(i).url,body})),start);
  const batch=db.nextBatch();
  assert.deepEqual(batch.posts.map(p=>p.id),[1,3]);
  db.commit(batch,[[],[0]],['复核原入选。','复核原落选。']);
  db.close();
  db=openRecommendations(file);
  const result=db.snapshot({},start);
  assert.deepEqual(result.items.map(p=>p.feedback),[null,'useful']);
  assert.equal(result.pending,0);
  assert.equal(result.deferred,2);
  assert.deepEqual(result.items.map(p=>[p.id,p.summary]),[[3,'复核原落选。'],[2,null]]);
  assert.deepEqual([1,2,3,4].map(id=>db.decision('a',id)),[0,null,1,null]);
  assert.equal(db.recent(start).length,4);
});

test('only requested originals enter jobs; missing bodies and failed jobs are postponed independently', t => {
  const db=open(t);
  const [a,b,c,d]=[1,2,3,4].map(answer);
  db.record(feed(a,b,c,d),start);
  assert.equal(db.nextBatch(),null);
  db.recordOriginals([a.url,b.url,c.url],[{url:a.url,body:'   '},{url:c.url,body},{url:d.url,body}],start);
  assert.deepEqual(db.needsOriginals(start),[d.url]);
  const nowState=()=>db.snapshot({},start);
  assert.equal(nowState().pending,2);
  assert.equal(nowState().deferred,2);
  const first=db.nextBatch(5,1000,start);
  assert.deepEqual(urls(first.posts),[c.url]);
  db.deferBatch(first,start);
  assert.equal(nowState().deferred,3);
  db.recordOriginals([d.url],[{url:d.url,body}],start);
  const second=db.nextBatch(5,1000,start);
  assert.deepEqual(urls(second.posts),[d.url]);
  decide(db,second,[[0]]);
  assert.equal(db.nextBatch(5,1000,start),null);
  assert.equal(db.decision(nowState().rule,first.posts[0].id),null);
  assert.deepEqual(db.needsOriginals(start+day),[a.url,b.url]);
  const retry=db.nextBatch(5,1000,start+day);
  assert.deepEqual(urls(retry.posts),[c.url]);
  assert.ok(retry.attempt>first.attempt);
  assert.equal(retry.posts[0].detail,body);
  decide(db,retry,[[0]]);
  assert.deepEqual(urls(nowState().items),[c.url,d.url]);
});

test('batch budgets never truncate an original or expose its body and partial analysis rolls back', t => {
  const db=open(t);
  const [a,b,c]=[1,2,3].map(answer);
  const long=body.repeat(1400)+'最后一段。';
  db.record(feed(a,b,c),start);
  db.recordOriginals([a.url,b.url,c.url],[{url:a.url,body:long},{url:b.url,body},{url:c.url,body}],start);
  const first=db.nextBatch(50,body.length*2);
  assert.deepEqual(urls(first.posts),[a.url]);
  assert.equal(first.posts[0].detail,long);
  assert.throws(()=>db.commit(first,[[0]]));
  assert.throws(()=>db.commit({...first,posts:[{...first.posts[0],detail:'截断'}]},[[0]],['摘要']));
  db.commit(first,[[0]],['包含最后一段的总结。']);
  const last=db.nextBatch(2,body.length*2);
  assert.equal(last.posts.length,2);
  assert.throws(()=>db.commit(last,[[0],[0]],['摘要一',' ']));
  assert.equal(db.snapshot().pending,2);
  assert.equal(db.snapshot().items.length,1);
  assert.equal(db.get('batch').posts.length,2);
  decide(db,last,[[0],[]]);
  const original=db.recent(start)[0];
  assert.ok(!('detail' in item(original)));
  assert.deepEqual(db.snapshot().items[0],item(original));
  assert.equal(original.summary,'包含最后一段的总结。');
});
