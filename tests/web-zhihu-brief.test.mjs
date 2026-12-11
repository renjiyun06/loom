import assert from 'node:assert/strict';
import test from 'node:test';
import {readZhihuBrief} from '../src/web/zhihu-brief.mjs';

const url = id => 'https://www.zhihu.com/question/' + id;
const matches = [{id:'topic', name:'自选主题', reason:'符合所选条件'}];
const rule = {id:'topic', enabled:1};
const article = id => ({url:url(id), title:'主题条目 ' + id, matches, capturedAt:'2026-12-11T09:00:00Z', cursor:id});
const action = (id, actor) => ({url:url(id), title:'关注条目 ' + id, actor, action:'回答了问题', observed:100, excerpt:'原文节选'});
const offline = async () => { throw Error('offline'); };

test('the brief combines both selected sources, collapses repeats and excludes disabled topics', async () => {
  const follow = async () => ({state:'unavailable', lastSuccess:100, brief:{items:[{url:url(1), note:'简报摘录'}]},
    activity:[action(1,'甲'),action(1,'乙'),action(2,'丙'),action(3,'丁')]});
  const feed = async () => ({rules:[rule], items:[article(1),{...article(9), matches:[{id:'disabled'}]}, article(7)]});
  const {items, notices} = await readZhihuBrief(follow, feed);
  assert.equal(items.length,3);
  assert.equal(new Set(items.map(item => item.url)).size,3);
  assert.equal(items[0].note,'简报摘录');
  assert.match(items[0].label,/甲回答了问题.*乙回答了问题.*自选主题/);
  assert.equal(items[0].reason,'符合所选条件');
  assert.ok(!items.some(item => item.url === url(9)));
  assert.match(notices.join(' '),/上次成功采集/);
});

test('older enabled matches remain available when the archive starts with disabled rules', async () => {
  const calls = [];
  const feed = async id => {
    calls.push(id);
    return id ? {items:[article(8)]} : {rules:[rule],more:true,items:[{...article(9),matches:[]}]};
  };
  const {items,notices} = await readZhihuBrief(offline, feed);
  assert.deepEqual(calls,['','topic']);
  assert.deepEqual(items.map(item => item.url),[url(8)]);
  assert.match(notices.join(' '),/关注暂时无法读取/);
});

test('account change hides old personal activity, and empty successful sources stay empty', async () => {
  const changed = await readZhihuBrief(async () => ({state:'accountChanged', activity:[action(1,'甲')]}), offline);
  assert.equal(changed.items.length, 0);
  assert.match(changed.notices.join(' '), /账号已变更/);
  const clean = await readZhihuBrief(async () => ({state:'ready', lastSuccess:100, activity:[]}), async () => ({rules:[],items:[]}));
  assert.deepEqual(clean,{items:[],notices:[]});
});
