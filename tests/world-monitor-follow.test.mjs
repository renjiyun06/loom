import assert from 'node:assert/strict';
import test from 'node:test';
import {openFollowStore} from '../src/tools/world-monitor-follow.mjs';
import {eventKey} from '../src/tools/world-monitor-follow-browser.mjs';

test('replayed or reordered cards preserve event times and distinct actors share one original', t => {
  const store = openFollowStore(':memory:');
  t.after(() => store.close());
  const first = {actorKey:'/people/a',actor:'A',action:'赞同了回答',when:'2 分钟前',kind:'回答',
    url:'https://www.zhihu.com/question/1/answer/2',title:'题目',excerpt:'节选',author:'原作者',published:'2025-01-01'};
  const second = {...first,actorKey:'/people/b', actor:'B'};
  const stamp = Date.UTC(2026, 11, 11);
  store.record({rows:[first,second]}, stamp);
  store.record({rows:[second,first].map(row => ({...row,when:'8 分钟前'}))}, stamp + 360_000);
  const {activity,originals} = store.snapshot();
  assert.equal(activity.length, 2);
  assert.equal(originals.length, 1);
  assert.equal(originals[0].count, 2);
  assert.equal(activity[0].actionAt, stamp - 120_000);
  assert.equal(activity[0].observed, stamp);
  assert.equal(activity[0].author, '原作者');
  assert.equal(activity[0].published, '2025-01-01');
  assert.deepEqual(store.previous(), new Set([first,second].map(eventKey)));
  const next = {...first,action:'关注了问题',when:'',kind:'问题',url:'https://www.zhihu.com/question/1'};
  store.record({rows:[next],gap:true}, stamp + 600_000);
  store.set('state','login');
  assert.equal(store.snapshot().activity.length, 3);
  assert.equal(store.snapshot().activity[0].actionAt, null);
  assert.equal(store.snapshot().lastGap, stamp + 600_000);
  assert.deepEqual(store.previous(), new Set([eventKey(next)]));
});
