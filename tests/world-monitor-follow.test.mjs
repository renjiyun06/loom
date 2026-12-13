import assert from 'node:assert/strict';
import test from 'node:test';
import {collectFollow, openFollowStore} from '../src/tools/world-monitor-follow.mjs';

test('a manual retry must positively confirm the bound account before showing saved activity',async t=>{
  const store=openFollowStore(':memory:');
  t.after(()=>store.close());
  const profile='/people/owner', signal=new AbortController().signal;
  const row={actorKey:profile,actor:'A',action:'赞同了回答',url:'https://www.zhihu.com/question/1/answer/2'};
  store.record({profile,rows:[row]});
  for(const attempt of [
    async()=>({state:'accountChanged'}),async()=>{throw Error('offline')},
    async()=>({state:'login'}),async()=>({state:'ready',rows:[]}),
    async()=>({state:'ready',profile:'/people/other',rows:[row]})
  ]) {
    await collectFollow(store,signal,'follow',attempt);
    assert.equal(store.snapshot().state,'accountChanged');
    assert.equal(store.snapshot().activity.length,0);
    assert.equal(store.get('profile'),profile);
  }
  await collectFollow(store,signal,'follow',async()=>({state:'ready',profile,rows:[]}));
  assert.equal(store.snapshot().state,'ready');
  assert.equal(store.snapshot().activity.length,1);
});
import {createHiddenReadingTarget, eventKey} from '../src/tools/world-monitor-follow-browser.mjs';

test('a windowless browser uses a temporary blank frame, then reads in the original profile', async () => {
  for (const retryFails of [false, true]) {
    const calls = [];
    const browser = {async command(method, params) {
      calls.push([method, params]);
      if (calls.length === 1) throw Error('Hidden target can be created only when remote debugging is enabled');
      if (method === 'Target.createBrowserContext') return {browserContextId:'temporary'};
      if (params.hidden && retryFails) throw Error('Reading page unavailable');
      return {targetId:'reading'};
    }};
    if (retryFails) await assert.rejects(createHiddenReadingTarget(browser), /Reading page unavailable/);
    else assert.deepEqual(await createHiddenReadingTarget(browser), {targetId:'reading'});
    assert.deepEqual(calls, [
      ['Target.createTarget',{url:'about:blank',hidden:true}],
      ['Target.createBrowserContext',{disposeOnDetach:true}],
      ['Target.createTarget',{url:'about:blank',browserContextId:'temporary',newWindow:true,background:true,focus:false,windowState:'minimized'}],
      ['Target.createTarget',{url:'about:blank',hidden:true}],
      ['Target.disposeBrowserContext',{browserContextId:'temporary'}],
    ]);
  }
});

test('own activity preserves operation times and rejects a switch of profile atomically', t => {
  const store = openFollowStore(':memory:');
  t.after(() => store.close());
  const profile = '/people/me';
  const row = {actorKey:profile,actor:'我',action:'赞同了回答',kind:'回答',author:'原作者',
    when:'2026-11-15 08:00',operationTime:Date.UTC(2026,10,15),url:'https://www.zhihu.com/question/1/answer/2'};
  const later = {...row, operationTime:row.operationTime + 60_000};
  store.record({profile, rows:[later,row]});
  store.record({profile, rows:[later]});
  assert.deepEqual(store.snapshot().activity.map(a => a.actionAt), [later.operationTime,row.operationTime]);
  assert.equal(store.snapshot().originals[0].count, 2);
  assert.throws(() => store.record({profile:'/people/another', rows:[{...row,actorKey:'/people/another'}]}), /account changed/);
  store.record({profile, rows:[]});
  assert.equal(store.get('profile'), profile);
  assert.equal(store.snapshot().activity.length, 2);
  assert.deepEqual(store.previous(), new Set([eventKey(later)]));
});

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
