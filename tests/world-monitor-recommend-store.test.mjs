import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openRecommendations} from '../src/tools/world-monitor-recommend-store.mjs';

const day = 86_400_000;
const start = Date.UTC(2026, 10, 1);
const profile = '/people/reader';
const answer = n => ({kind:'回答', url:'https://www.zhihu.com/question/18/answer/' + n,
  title:'同一个问题', author:'用户' + n, excerpt:'回答摘要' + n});
const feed = (...rows) => ({profile, scanned:rows.length, rows});
const urls = rows => rows.map(row => row.url);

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
  assert.equal(db.record(feed(a, article, b, repeat), start), 3);
  const first = db.nextBatch();
  assert.deepEqual(urls(first.posts), urls([a, article, b]));
  assert.equal(first.posts[1].title, article.title);
  assert.equal(db.snapshot().scanned, 4);
  assert.equal(db.snapshot().pending, 3);
  db.commit(first, [[0], [0], [0]]);
  assert.equal(db.record(feed(b, c, repeat), start + day), 1);
  const next = db.nextBatch();
  assert.deepEqual(urls(next.posts), [c.url]);
  db.commit(next, [[0]]);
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

test('one original can match several rules with shared read state and independently filtered lists', t => {
  const db = open(t);
  db.record(feed(answer(1), answer(2), answer(3)), start);
  db.commit(db.nextBatch(), [[0, 1], [1], []]);
  const {rules, items:[shared]} = db.snapshot();
  assert.deepEqual(rules.map(r => [r.total,r.unread]), [[1,1], [2,2], [0,0]]);
  const rule = rules[1].id;
  db.markRead({id:shared.id, read:true});
  assert.equal(db.snapshot({rule}).items[0].read, true);
  assert.deepEqual(db.snapshot().rules.map(r => r.unread), [0,1,0]);
  assert.deepEqual(urls(db.snapshot({rule, unread:true}).items), [answer(2).url]);
  db.removeRule(rules[0].id);
  assert.equal(db.snapshot({rule}).items[0].read, true);
  db.markRead({id:shared.id, read:false});
  assert.equal(db.snapshot({rule, unread:true}).items.length, 2);
});

test('late decisions skip edited or deleted rules, leaving unaffected matches intact', t => {
  const db = open(t);
  db.record(feed(answer(1), answer(2)), start);
  const old = db.nextBatch();
  const [math, tech, life] = db.snapshot().rules;
  db.saveRule({...math, criteria:'只收几何构造'}, start);
  db.removeRule(life.id);
  db.commit(old, [[0,1,2], [0]]);
  assert.deepEqual(db.snapshot().rules.map(r => [r.id,r.total]), [[math.id,0],[tech.id,1]]);
  assert.equal(db.snapshot().pending, 2);
  const current = db.nextBatch();
  assert.equal(current.rules.length, 1);
  assert.equal(current.rules[0].criteria, '只收几何构造');
  db.commit(current, [[], [0]]);
  assert.deepEqual(urls(db.snapshot({rule:math.id}).items), [answer(2).url]);
  db.saveRule({...tech, name:'新名字'}, start);
  assert.equal(db.nextBatch(), null, 'a name-only change should keep previous decisions');
  assert.deepEqual(urls(db.snapshot({rule:tech.id}).items), [answer(1).url]);
});

test('a rule replays 30 days including unselected posts, while older hits and pending work survive pruning', t => {
  const db = open(t);
  db.record(feed(answer(1), answer(2)), start);
  db.commit(db.nextBatch(), [[0], []]);
  db.record(feed(answer(3)), start + day);
  db.commit(db.nextBatch(), [[]]);
  db.record(feed(answer(4)), start + 2*day);
  const now = start + 31*day;
  db.prune(now);
  assert.deepEqual(urls(db.recent(now)), urls([answer(4), answer(3)]));
  assert.deepEqual(urls(db.snapshot().items), [answer(1).url]);
  const rule = db.saveRule({name:'复盘', criteria:'第一手案例'}, now);
  const replay = db.nextBatch();
  assert.deepEqual(urls(replay.posts), [answer(4).url]);
  db.commit(replay, [[replay.rules.findIndex(r => r.id === rule)]]);
  const backfill = db.nextBatch();
  assert.deepEqual(urls(backfill.posts), [answer(3).url]);
  db.commit(backfill, [[0]]);
  assert.deepEqual(urls(db.snapshot({rule}).items), urls([answer(4), answer(3)]));
  db.record(feed(answer(5)), now);
  db.prune(now + 31*day);
  assert.deepEqual(urls(db.nextBatch().posts), [answer(5).url]);
  assert.deepEqual(urls(db.snapshot({rule}).items), urls([answer(4), answer(3)]));
  assert.equal(db.record(feed(answer(2)), now + 31*day), 1, 'expired non-match has been pruned');
});

test('the disk store resumes outstanding enrichment, and an intentionally empty rule list stays empty', t => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'loom-recommend-'));
  const file = join(folder.path, 'test.sqlite');
  let db = openRecommendations(file);
  t.after(() => { db.close(); folder.remove(); });
  assert.deepEqual(db.snapshot().rules.map(r => r.name), ['数学', 'AI 科技', '人生']);
  db.record(feed(answer(1)), start);
  const body = '展开后才读到的完整文章内容';
  db.commit(db.nextBatch(), [[0]], [{url:answer(1).url, body}]);
  assert.equal(db.snapshot().items.length, 0, 'tentative verdict must wait for the additional text');
  db.close();
  db = openRecommendations(file);
  const queued = db.nextBatch();
  assert.equal(queued.refining, true);
  assert.equal(queued.posts[0].detail, body);
  db.commit(queued, [[1]]);
  for (const rule of db.snapshot().rules) db.removeRule(rule.id);
  db.close();
  db = openRecommendations(file);
  assert.deepEqual(db.snapshot().rules, []);
  assert.equal(db.snapshot().rule, null);
  assert.equal(db.nextBatch(), null);
  db.saveRule({name:'重新开始',criteria:'项目总结'}, start);
  assert.deepEqual(urls(db.nextBatch().posts), [answer(1).url]);
});

test('a different account sees no private rules or posts and cannot pollute the original history', t => {
  const db = open(t);
  db.record(feed(answer(1)), start);
  db.commit(db.nextBatch(), [[0]]);
  db.record({...feed(answer(2)), profile:'/people/other'}, start + day);
  const locked = db.snapshot();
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
  db.record(feed(external, answer(1)), start);
  db.commit(db.nextBatch(), [[0]]);
  const {id} = db.snapshot().items[0];
  for (const input of [{id,read:'true'}, {id:String(id), read:true}, {id:id+1, read:true}]) {
    assert.throws(() => db.markRead(input), invalid);
  }
  assert.deepEqual(urls(db.snapshot({unread:true}).items), [answer(1).url]);
});
