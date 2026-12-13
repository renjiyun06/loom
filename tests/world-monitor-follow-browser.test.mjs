import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {accountMenu, enrichInWorker, readFollowPage, stableMenu} from '../src/tools/world-monitor-follow-browser.mjs';

test('a column may show another profile while loading, but only a stable owner can be read', async () => {
  const owner='/people/owner', transient='/people/placeholder';
  const probe = async sequence => {
    let i=0;
    const result=await stableMenu(async()=>{
      const profile=sequence[Math.min(i++,sequence.length-1)];
      return profile?.startsWith('/') ? {state:'ready',profile} : {state:profile};
    },owner,undefined,async()=>{});
    return [result,i];
  };
  assert.deepEqual(await probe(['waiting',...Array(6).fill(transient),owner,owner]),
    [{state:'ready',profile:owner},9]);
  assert.deepEqual(await probe([owner,transient,owner,owner]),[{state:'ready',profile:owner},4]);
  assert.deepEqual(await probe([transient]),[{state:'accountChanged'},30]);
  assert.deepEqual(await probe([owner,'login']),[{state:'login'},2]);
  await assert.rejects(probe([...Array(29).fill('waiting'),owner]), /unavailable/);
});

const require = createRequire(new URL('../third_party/worldmonitor/package.json', import.meta.url));
const {JSDOM} = require('jsdom');
const base = 'https://www.zhihu.com';
const follow = base + '/follow';
const answer = base + '/question/23/answer/45';
const article = 'https://zhuanlan.zhihu.com/p/67';

// Exercise the same serialized functions as the isolated Chrome worker.
// Files and subresources are not loaded, and page scripts cannot execute.
async function read(url, html, fn = readFollowPage, ...args) {
  const {window} = new JSDOM(html, {url, runScripts:'outside-only'});
  try {
    await new Promise(resolve => window.addEventListener('load', resolve, {once:true}));
    return structuredClone(window.eval('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')'));
  } finally { window.close(); }
}
const name = (key, label) => '<span class="UserLink"><a class="UserLink-link" href="' + base + key + '">' + label + '</a></span>';
const writer = '<div class="AuthorInfo">' + name('/people/writer', '') + name('/people/writer','同名') + '</div>';
const body = '<div class="RichContent-inner"><span class="RichText">样例正文</span></div>';
const feedCard = (line, byline = '') => '<div class="TopstoryItem-isFollow"><div class="FeedSource-firstline">' + line +
  ' · 1 分钟前</div>' + byline + '<div class="ContentItem AnswerItem"><div class="ContentItem-title">' +
  '<a href="' + answer + '">问题</a></div>' + body + '</div></div>';

test('feed identity uses the writer byline, ignoring empty avatars, non-profile links and duplicate names', async () => {
  const line = name('/question/23','') + name('/people/a','同名') + '、' + name('/org/b','同名') + '赞同了回答';
  const result = await read(follow, feedCard(line, '<div class="FeedSource-byline">' + writer + '</div>'));
  assert.deepEqual(result.rows.map(r => r.actorKey), ['/people/a', '/org/b']);
  for (const row of result.rows) {
    assert.equal(row.action, '赞同了回答');
    assert.equal(row.url, answer);
    assert.equal(row.authorKey, '/people/writer');
    assert.equal(row.author, '同名');
    assert.equal(row.authorFollowed, null);
  }
});

test('only authorship actions allow inferring the writer from the actor', async () => {
  const actor = name('/people/a', '甲');
  const {rows} = await read(follow, feedCard(actor + '赞同了回答') + feedCard(actor + '回答了问题'));
  assert.equal(rows[0].authorKey, null);
  assert.equal(rows[0].author, '');
  assert.equal(rows[1].authorKey, '/people/a');
  assert.equal(rows[1].authorFollowed, null);
});

test('original answers are keyed by their own permalink, never another answer or a quoted link', async () => {
  const related = '<div class="ContentItem AnswerItem"><div class="RichText"><meta itemprop="url" content="' + answer +
    '"></div><meta itemprop="url" content="/question/23/answer/99">' + body + '</div>';
  const item = '<div class="ContentItem AnswerItem"><div class="AuthorInfo">' + name('/people/writer', '丙') +
    '<button class="FollowButton">​ 关注</button></div><meta itemprop="url" content="' + answer +
    '"><meta itemprop="dateCreated" content="2026-12-11">' + body + '</div>';
  const {row} = await read(answer, related + item, readFollowPage, null, answer);
  assert.deepEqual(row, {url:answer, author:'丙', authorKey:'/people/writer', authorFollowed:false, body:'样例正文', published:'2026-12-11'});
  assert.equal((await read(answer, related, readFollowPage, null, answer)).state, 'waiting');
  assert.equal((await read(base + '/question/23', item, readFollowPage, null, answer)).state, 'waiting');
});

test('article uses its own writer control, including sibling buttons and absent or unknown labels', async () => {
  for (const [label, value] of [['已关注', true], ['关注', false], ['加载中', null], ['', null]]) {
    const control = label ? '<button class="FollowButton">' + label + '</button>' : '';
    const html = '<article class="Post-Main"><div class="Post-Author">' + writer + control +
      '</div><div class="Post-RichText">正文</div><button class="FollowButton">关注</button></article>';
    const {row} = await read(article, html, readFollowPage, null, article);
    assert.equal(row.authorKey, '/people/writer');
    assert.equal(row.authorFollowed, value);
    assert.equal(row.body, '正文');
  }
});

test('question and pin text exclude recommended answers and embedded writers', async () => {
  const question = base + '/question/23';
  const html = '<div class="QuestionHeader"><div class="QuestionHeader-detail"><span class="RichText">题干</span></div></div>' +
    '<div class="ContentItem AnswerItem">' + writer + body + '</div>';
  const {row} = await read(question, html, readFollowPage, null, question);
  assert.equal(row.authorKey, null);
  assert.equal(row.body, '题干');
  const pin = base + '/pin/88';
  const post = '<div class="ContentItem PinItem"><div class="ContentItem-time"><a data-tooltip="发布于2026-11-19 09:15" href="/pin/88">时间</a></div>' +
    '<div class="PinItem-content"><div class="RichText">想法</div></div><div class="ContentItem">' + writer + '</div></div>';
  const {row:excerpt} = await read(pin, post, readFollowPage, null, pin);
  assert.equal(excerpt.authorKey, null);
  assert.equal(excerpt.published, '2026-11-19 09:15');
  assert.equal(excerpt.body, '想法');
});

test('the account menu binds only the signed-in user and rejects account changes and verification', async () => {
  const menu = '<a class="AppHeaderProfileMenu-item" href="' + base + '/people/owner">我的主页</a>';
  assert.equal((await read(follow, menu, accountMenu, follow)).profile, '/people/owner');
  assert.equal((await read(article, menu, accountMenu, article, '/people/owner')).state, 'ready');
  assert.equal((await read(follow, menu, accountMenu, follow, '/people/other')).state, 'accountChanged');
  assert.equal((await read(base + '/signin', menu, accountMenu, follow)).state, 'login');
  assert.equal((await read(follow, menu + '<div class="Captcha-container"></div>', accountMenu, follow)).state, 'login');
  assert.equal((await read(follow, writer, accountMenu, follow)).state, 'waiting');
});

test('unbound accounts and non-canonical links never reach a browser worker', async () => {
  const signal = AbortSignal.abort();
  const invalid = [answer + '?next=1', answer + '#x', answer + '/extra', base + '/people/abc', base + '/p/23',
    'https://www.zhihu.com.evil.test/question/23', 'http://www.zhihu.com/question/23', 'https://evil.test/p/23'];
  assert.deepEqual((await enrichInWorker(invalid, signal, '/people/a')).rows, []);
  assert.deepEqual((await enrichInWorker([answer, article], signal, null)).rows, []);
  assert.throws(() => enrichInWorker([answer], signal, '/people/a'), {name:'AbortError'});
});
