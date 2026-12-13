import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {collectRecommendations, readRecommendationFeed, readRecommendationPage, readOriginalBatch,
  readOriginalPage, readRecommendationOriginals} from '../src/tools/world-monitor-recommend-browser.mjs';

const require = createRequire(new URL('../third_party/worldmonitor/package.json', import.meta.url));
const {JSDOM} = require('jsdom');
const home = 'https://www.zhihu.com';
const menu = '<a class="AppHeaderProfileMenu-item" href="/people/me">我的主页</a>';
const question = '/question/1234';
const card = (path, title, text, more = '', kind = 'AnswerItem') =>
  '<div class="TopstoryItem"><div class="ContentItem ' + kind + '">' +
    '<h2 class="ContentItem-title"><a href="' + path + '">' + title + '</a></h2>' + more +
    '<div class="RichContent-inner">' + text + '</div></div></div>';
const answer = card(question + '/answer/9/?source=feed#top', '标题甲', '甲： 你好…阅读全文​');
const article = card('https://zhuanlan.zhihu.com/p/67?utm=abc', '标题乙', '乙：文章', '', 'ArticleItem');

// No network access. Evaluate the same serialized expressions as Chrome.
async function fixture(cards, run, url = home) {
  const {window} = new JSDOM(menu + '<main class="Topstory-recommend">' + cards + '</main>' + answer,
    {url, runScripts:'outside-only'});
  try {
    await new Promise(resolve => window.addEventListener('load', resolve, {once:true}));
    const evaluate = expr => structuredClone(window.eval(expr));
    return await run(evaluate, window.document);
  } finally { window.close(); }
}

test('only recommendation cards count towards the cap, including ads and repeated title variants', async () => {
  const ad = '<div class="TopstoryItem"><div class="AdCard">广告</div></div>';
  const duplicate = card('/p/67', '不同的标题', '乙：相同的帖子', '', 'ArticleItem');
  const result = await fixture(answer + ad + article + duplicate + answer, run =>
    run('(' + readRecommendationPage.toString() + ')(4)'));
  assert.equal(result.scanned, 4);
  assert.deepEqual(result.rows, [
    {url:home + question + '/answer/9', kind:'回答', title:'标题甲', author:'甲', excerpt:'你好'},
    {url:'https://zhuanlan.zhihu.com/p/67', kind:'文章', title:'标题乙', author:'乙', excerpt:'文章'},
    {url:'https://zhuanlan.zhihu.com/p/67', kind:'文章', title:'不同的标题', author:'乙', excerpt:'相同的帖子'},
  ]);
});

test('same-question answers keep their permalinks, filtering outside origins and quoted links', async () => {
  const byline = '<div class="AuthorInfo"><span class="AuthorInfo-name">作者丙</span></div>';
  const second = card(question, '标题甲', '一段原文', byline + '<meta itemprop="url" content="/question/1234/answer/10">');
  const quoted = card(question, '仅有问题链接', '<span class="RichText"><meta itemprop="url" content="/question/1/answer/2"></span>');
  const outside = card('https://www.zhihu.com.invalid/question/1/answer/2', '广告', '不要采集');
  const q = card(question, '原问题', '描述', '', 'QuestionItem');
  const pin = card('/pin/888', '', '短想法', '', 'PinItem');
  const video = card('/zvideo/888', '视频', '仅有预告', '', 'VideoItem');
  const {rows} = await fixture(answer + second + quoted + outside + q + pin + video, run =>
    run('(' + readRecommendationPage.toString() + ')()'));
  assert.deepEqual(rows.map(row => row.url), [home + question + '/answer/9', home + question + '/answer/10',
    home + question, home + '/pin/888']);
  assert.equal(rows[1].author, '作者丙');
  assert.equal(rows[3].title, '短想法');
  assert.equal((await fixture(answer, run => run('(' + readRecommendationPage.toString() + ')()'), home + '/follow')).state,
    'waiting');
});

test('focus stays on the hidden target and the profile is verified again before returning any batch', async () => {
  await fixture(answer, async (evaluate, document) => {
    const context = {
      signal:AbortSignal.timeout(3000),
      page:async (method, params) => {
        if (method === 'Page.enable') return;
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          assert.ok(params.source.includes(home + '/'));
          assert.ok(params.source.includes('delete window.IntersectionObserver;'));
          return;
        }
        assert.equal(method, 'Emulation.setFocusEmulationEnabled');
        assert.equal(params.enabled, true);
      },
      identify:async (url, profile) => {
        assert.equal(url, home);
        assert.equal(profile, '/people/me');
        return {state:'ready', profile};
      },
      evaluate:async expr => {
        if (!expr.startsWith('window.scrollTo')) return evaluate(expr);
        document.querySelector('.Topstory-recommend').insertAdjacentHTML('beforeend', article);
      },
    };
    const batch = await readRecommendationFeed(context, '/people/me', 2);
    assert.equal(batch.state, 'ready');
    assert.equal(batch.scanned, 2);
    assert.equal(batch.profile, '/people/me');
    document.querySelector('a').href = '/people/different';
    assert.deepEqual(await readRecommendationFeed(context, '/people/me', 2), {state:'accountChanged'});
    document.body.insertAdjacentHTML('beforeend', '<div class="Captcha-container"></div>');
    assert.deepEqual(await readRecommendationFeed(context, '/people/me', 2), {state:'login'});
  });
});

test('cancellation and invalid limits do not start a browser', async () => {
  await assert.rejects(collectRecommendations(AbortSignal.abort()), {name:'AbortError'});
  for (const n of [0, -1, 1.5, 101]) {
    await assert.rejects(collectRecommendations(new AbortController().signal, null, n), RangeError);
  }
});

const permalink = home + question + '/answer/9';
const column = 'https://zhuanlan.zhihu.com/p/42';
const original = (url, expand=true) => '(' + readOriginalPage.toString() + ')(' + JSON.stringify(url) + ',' + expand + ')';
const answerItem = (id, text) => '<div class="ContentItem AnswerItem"><meta itemprop="url" content="' + question + '/answer/' +
  id + '"><div class="RichContent-inner"><span class="RichText">' + text + '</span></div></div>';

test('the selected answer retains its last paragraph and equations without including hidden teasers or sibling answers', async () => {
  const paragraphs = '很长的文字'.repeat(2200);
  const related = answerItem(44, '<meta itemprop="url" content="' + permalink + '">错误的回答');
  const full = '<p>' + paragraphs + '</p><p>公式<img data-tex="x+y">。</p><p>最终结论</p>';
  const answer = answerItem(9, full).replace('<div class="RichContent-inner">',
    '<div class="RichContent-collapsedText"><span class="RichText">摘要</span></div><div class="RichContent-inner">');
  await fixture(related + answer, async run => {
    assert.deepEqual(run(original(permalink)), {state:'ready', body:paragraphs + '\n公式x+y。\n最终结论'});
    assert.equal(run(original(home + question + '/answer/44')).state, 'waiting');
  }, permalink);
  await fixture(related, run => assert.equal(run(original(permalink)).state, 'waiting'), permalink);
});

test('column, question and pin each use their own complete text', async () => {
  await fixture('<article class="Post-Main"><div class="Post-RichText"><p>原文</p><p>末段</p></div></article>',
    run => assert.equal(run(original(column)).body, '原文\n末段'), column);
  await fixture('<div class="QuestionHeader"><h1 class="QuestionHeader-title">问题</h1>' +
    '<div class="QuestionHeader-detail"><span class="RichText">说明</span></div></div>' + answerItem(9, '不应出现'),
    run => assert.equal(run(original(home + question)).body, '问题\n说明'), home + question);
  const pin = home + '/pin/77';
  await fixture('<div class="ContentItem PinItem"><div class="ContentItem-time"><a href="/pin/77">日期</a></div>' +
    '<div class="PinItem-content"><span class="RichText">短想法</span></div></div>',
    run => assert.equal(run(original(pin)).body, '短想法'), pin);
});

test('only an ordinary expand control is clicked, never incomplete or paid text', async () => {
  const article = '<article class="Post-Main"><button>展开全文</button><div class="Post-RichText">节选</div></article>';
  await fixture(article, (run, doc) => {
    const button = doc.querySelector('button');
    button.onclick = () => { button.remove(); doc.querySelector('.Post-RichText').append('和结尾'); };
    assert.equal(run(original(column, false)).state, 'expanding');
    assert.equal(run(original(column)).state, 'expanding');
    assert.deepEqual(run(original(column)), {state:'ready',body:'节选和结尾'});
  }, column);
  for (const gated of ['<div class="PayWall"></div>', '<span>购买后继续阅读</span>']) {
    await fixture(article.replace('节选', '节选' + gated), (run, doc) => {
      let clicked = false;
      doc.querySelector('button').onclick = () => clicked = true;
      assert.equal(run(original(column)).state, 'unavailable');
      assert.equal(clicked, false);
    }, column);
  }
  await fixture(answerItem(9,'开头…阅读全文'), run => assert.equal(run(original(permalink)).state, 'waiting'), permalink);
  await fixture(answerItem(9,'只有一段').replace('RichContent-inner', 'RichContent-inner is-collapsed'),
    run => assert.equal(run(original(permalink)).state, 'waiting'), permalink);
});

test('an account change after reading discards the original batch; invalid targets do not launch Chrome', async () => {
  await fixture(answerItem(9, '原文'), async (run, doc) => {
    let reads = 0;
    const batch = await readOriginalBatch({
      signal:AbortSignal.timeout(5000), page:async () => {},
      identify:async () => ({state:'ready',profile:'/people/me'}),
      evaluate:async expr => {
        const value = run(expr);
        if (value.body && ++reads === 2) doc.querySelector('a').href = '/people/other';
        return value;
      },
    }, [permalink], '/people/me');
    assert.equal(reads, 2);
    assert.deepEqual(batch, {state:'accountChanged', rows:[]});
  }, permalink);
  const invalid = ['https://www.zhihu.com.invalid/pin/9', home + '/zvideo/3', column + '?x', 'http://www.zhihu.com/pin/9'];
  const controller = new AbortController();
  assert.deepEqual(await readRecommendationOriginals(invalid, controller.signal, '/people/me'), {state:'ready',rows:[]});
  assert.deepEqual(await readRecommendationOriginals([column], controller.signal, null), {state:'ready',rows:[]});
  controller.abort();
  await assert.rejects(readRecommendationOriginals([column], controller.signal, '/people/me'), {name:'AbortError'});
});
