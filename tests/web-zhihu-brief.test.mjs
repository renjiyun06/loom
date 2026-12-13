import assert from 'node:assert/strict';
import test from 'node:test';
import {readZhihuBrief} from '../src/web/zhihu-brief.mjs';

const url = id => 'https://www.zhihu.com/question/' + id;
const action = (id, actor) => ({url:url(id), title:'关注条目 ' + id, actor, action:'回答了问题', observed:100, excerpt:'原文节选'});
const offline = async () => { throw Error('offline'); };

test('the brief uses up to three unique World Monitor originals, prioritizing its selected notes', async () => {
  const follow = async () => ({state:'unavailable', lastSuccess:100, brief:{items:[{url:url(1), note:'简报摘录'}]},
    activity:[action(2,'丙'),action(1,'甲'),action(1,'乙'),action(3,'丁'),action(4,'戊')]});
  const {items, notices} = await readZhihuBrief(follow);
  assert.deepEqual(items.map(item => item.url), [url(1),url(2),url(3)]);
  assert.equal(items[0].note,'简报摘录');
  assert.equal(items[0].label,'知乎关注 · 甲回答了问题 · 乙回答了问题');
  assert.equal(items[1].note,'原文节选');
  assert.match(notices.join(' '),/上次成功采集/);
});

test('a missing or offline World Monitor feed leaves the brief empty', async () => {
  assert.deepEqual(await readZhihuBrief(offline), {items:[], notices:['知乎关注暂时无法读取。']});
  assert.deepEqual(await readZhihuBrief(null), {items:[], notices:['此站点尚未启用知乎关注动态。']});
});

test('account change hides old personal activity, and empty successful sources stay empty', async () => {
  const changed = await readZhihuBrief(async () => ({state:'accountChanged', activity:[action(1,'甲')]}));
  assert.equal(changed.items.length, 0);
  assert.match(changed.notices.join(' '), /账号已变更/);
  const clean = await readZhihuBrief(async () => ({state:'ready', lastSuccess:100, activity:[]}));
  assert.deepEqual(clean,{items:[],notices:[],state:'ready',lastSuccess:100});
});

test('mobile discovery forwards the public reading view only and a locked account returns no cards',async()=>{
  const insight={claim:'主张',worth:'看点',evidence:'原文',delta:'不同之处',comparedUrl:url(9),private:'secret'};
  const pick={id:'curator:/people/reader',name:'读者',action:'赞同了回答'};
  const work={url:url(3),title:'标题',authorId:'author:/people/author',insight,body:'secret',
    pickers:[{...pick,private:'secret'}]};
  const posts=[{id:url(3),peopleCount:7,answerCount:9,overlap:['甲','乙'],reason:'secret',items:[work],private:'secret'}];
  const people=[{id:work.authorId,role:'author',postCount:4,topicCount:3,track:{kind:'multiple',count:2,private:'secret'},
    reason:'secret',feedback:'secret',items:[work]}];
  const related=[{id:pick.id,role:'curator',items:[work],private:'secret'}];
  const discovery={posts,people,related,historyDays:30,analysisState:'pending',private:'secret'};
  const snap={state:'ready',activity:[],discovery,profile:'secret'};
  const open=await readZhihuBrief(async()=>snap);
  assert.equal(open.discovery.posts[0].items[0].insight.delta,'不同之处');
  assert.equal(open.discovery.posts[0].items[0].insight.worth,'看点');
  assert.deepEqual(open.discovery.people[0].track,{kind:'multiple',count:2});
  assert.equal(open.discovery.historyDays,30);
  assert.equal(open.discovery.posts[0].peopleCount,7);
  assert.equal(open.discovery.posts[0].answerCount,9);
  assert.deepEqual(open.discovery.posts[0].overlap,['甲','乙']);
  assert.equal(open.discovery.people[0].postCount,4);
  assert.equal(open.discovery.people[0].topicCount,3);
  assert.equal(open.discovery.people[0].items[0].authorId,work.authorId);
  assert.deepEqual(open.discovery.posts[0].items[0].pickers,[pick]);
  assert.equal(open.discovery.related[0].id,pick.id);
  assert.ok(!JSON.stringify(open).includes('secret'));
  const locked=await readZhihuBrief(async()=>({...snap,state:'accountChanged'}));
  assert.equal(locked.state,'accountChanged');
  assert.equal(locked.discovery,undefined);
  assert.deepEqual(locked.items,[]);
});
