// Run with runtime/node/node.exe. All requests stay in a fresh, intercepted browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {openRecommendations} from '../../src/tools/world-monitor-recommend-store.mjs';

const puppeteer = createRequire(join(root, 'runtime/mermaid/package.json'))('puppeteer-core');
const store = openRecommendations(':memory:');
const summary = '动态作图可以用来检验猜想，不能直接代替演绎证明。作者用三角形的中点连线演示了这个区别。拖动顶点观察长度比例后，再利用相似三角形证明中位线平行于第三边且长度为它的一半。';
const rows = Array.from({length:45}, (_, i) => ({
  url:'https://www.zhihu.com/question/100/answer/' + (i + 1), kind:'回答',
  title:['几何构造能否用计算机验证？', '如何直观理解圆锥曲线？', '从相似三角形到勾股定理'][i] ?? '作图练习 ' + i,
  author:'示例作者', excerpt:'通过拖动控制点理解曲线的形状，再用一段代码检验猜想。',
}));
store.record({profile:'/people/fixture', scanned:rows.length, rows});
store.recordOriginals(rows.map(r => r.url), rows.map(r => ({url:r.url, body:r.title + summary})));
store.commit(store.nextBatch(), rows.map((_, i) => i === 0 ? [0, 1] : [0]), rows.map(() => summary));
const {rules:[math, tech, life], items:[first]} = store.snapshot();
const calls = [];
let checking = false;
const api = {
  '/api/state': {messages:[], nextBefore:null, busy:false},
  '/api/toolbar': {current:{model:'fixture', effort:'medium'}, modelLabel:'测试模型'},
  '/api/chat-entries': {sessions:['main']},
  '/api/chat-activity': {items:[], context:[], turns:[], cursor:'0-0', nextBefore:null},
  '/api/mode': {modes:[], selectedIds:[], conflicts:[]},
  '/api/business/recent-chats': {sessions:[], limit:6},
};
function respond(request) {
  const {origin, pathname, searchParams} = new URL(request.url());
  if (origin !== 'https://loom.invalid') return request.abort();
  const json = data => request.respond({contentType:'application/json', body:JSON.stringify(data)});
  if (pathname === '/') return request.respond({contentType:'text/html; charset=utf-8',
    body:readFileSync(join(root, 'src/web/index.html'), 'utf8').replace('<html ', '<html data-world-monitor ')});
  if (/^\/(vendor\/)?[\w.-]+\.(m?js|css)$/.test(pathname)) {
    const file = pathname === '/vendor/katex.min.js' ? 'node_modules/katex/dist/katex.min.js' : pathname;
    return request.respond({contentType:pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
      body:readFileSync(join(root, 'src/web', file))});
  }
  if (api[pathname]) return json(api[pathname]);
  if (!pathname.startsWith('/api/zhihu/recommend')) return request.respond({status:404});
  const action = pathname.split('/').at(-1);
  const query = {...Object.fromEntries(searchParams), unread:searchParams.get('unread') === '1'};
  const input = JSON.parse(request.postData() || '{}');
  assert.equal(searchParams.has('unread'), false);
  calls.push({action, input});
  assert.equal(request.method(), action === 'recommend' ? 'GET' : 'POST');
  if (calls.length === 1) return request.respond({status:503, contentType:'application/json',
    body:JSON.stringify({error:'暂时无法读取推荐流。'})});
  switch (action) {
    case 'recommend': break;
    case 'read':
      if (Object.hasOwn(input, 'feedback')) store.setFeedback(query.rule, input);
      else {
        assert.equal(input.read, true, 'The phone must never mark an article unread');
        store.markRead(input);
      }
      break;
    default: assert.fail('Unexpected action ' + action);
  }
  const data = store.snapshot(query);
  if (!query.rule && data.rules.length) data.deferred = 1;
  if (checking) { data.pending = 1; data.deferred = 2; }
  // Simulate an old match whose homepage teaser is present but whose full text is pending.
  if (query.rule === math.id && data.items[1] && data.items.length < rows.length) data.items[1].summary = null;
  for (const item of data.items) if (item.title === rows[2].title) item.summary = summary.repeat(8);
  return json(data);
}

const browser = await puppeteer.launch({executablePath:chromiumPath(), headless:true, pipe:true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setViewport({width:320, height:740, isMobile:true, hasTouch:true});
  if (process.env.LOOM_PHONE_NO_SCROLLEND) await page.evaluateOnNewDocument(() => {
    for (let p = HTMLElement.prototype; p; p = Object.getPrototypeOf(p))
      if (Object.hasOwn(p, 'onscrollend')) delete p.onscrollend;
  });
  await page.setRequestInterception(true);
  page.on('request', respond);
  await page.goto('https://loom.invalid/#chat');
  const tabs = '.phone-drawer-tabs';
  const panel = '#phoneRecommendPanel';
  const view = async id => {
    await page.waitForSelector(panel + '[data-view="' + id + '"]', {visible:true});
    await page.waitForSelector(panel + ' [role=status][hidden]');
  };
  const action = async id => {
    const control = await page.waitForSelector(panel + ' [data-action="' + id + '"]:enabled', {visible:true});
    await control.tap();
  };
  const rule = id => panel + ' button[data-rule="' + id + '"]';
  const post = panel + ' li[data-post="' + first.id + '"]';
  async function checkLayout(name) {
    assert.deepEqual(await page.$$eval('html, #phoneActivityDrawer, #phoneRecommendPanel', nodes =>
      nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.id || n.tagName)), []);
    assert.deepEqual(await page.$$eval(panel + ' *', nodes => nodes.filter(n => {
      const {color, fontWeight} = getComputedStyle(n);
      const [r, g, b] = color.match(/\d+/g);
      return r !== g || g !== b || Number(fontWeight) > 500;
    }).map(n => n.tagName + '.' + n.className)), [], 'Use the neutral palette and regular or emphasis weight');
    if (process.env.LOOM_PHONE_SCREENSHOTS) await page.screenshot({
      path:join(process.env.LOOM_PHONE_SCREENSHOTS, 'phone-recommend-' + name + '.png'),
    });
  }
  async function swipe(selector, dx, dy) {
    const el = await page.waitForSelector(selector, {visible:true});
    const {x, y, width, height} = await el.boundingBox();
    const startX = x + width / 2 - dx / 2, startY = y + height / 2;
    const finger = await page.touchscreen.touchStart(startX, startY);
    for (let i = 1; i <= 6; i++) await finger.move(startX + dx * i / 6, startY + dy * i / 6);
    await finger.end();
  }
  await swipe('#phoneActivityToggle', 0, -155);
  await page.waitForSelector('#phoneActivityDrawer[data-panel-open]');
  assert.ok(await page.$eval(tabs, el => el.scrollWidth > el.clientWidth && el.scrollLeft === 0));
  for (const dx of [-224, 224, -224]) {
    await swipe(tabs, dx, 0);
    await page.waitForFunction((sel, left) => {
      const bar = document.querySelector(sel);
      return left ? bar.scrollLeft <= 1 : bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 1;
    }, {}, tabs, dx > 0);
    assert.ok(await page.$('#phoneActivityTab[aria-pressed=true]'), 'Dragging must not select a tab');
  }
  assert.equal(calls.length, 0, 'Recommendation data should load on demand');
  await page.tap('#phoneRecommendTab');
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('暂时无法读取'), {}, panel);
  assert.equal(await page.$(panel + ' [data-action="refresh"]'), null);
  await page.waitForSelector(rule(life.id), {timeout:9000});
  assert.deepEqual(calls.map(call => call.action), ['recommend', 'recommend'], 'Retry only the saved-data read');
  const checkCollection = async () => {
    await view('list');
    assert.equal(await page.$(panel + ' :is(header, [data-action=new], [data-action=refresh])'), null);
    assert.ok(await page.$eval(panel, el => Math.abs(el.querySelector('.recommend-scroll').getBoundingClientRect().top -
      el.getBoundingClientRect().top) < 1), 'No title row or reserved space above the list');
  };
  await checkCollection();
  assert.deepEqual(await page.$eval(panel + ' .recommend-rules button', el => [el.dataset.rule, el.querySelector('strong').textContent]),
    ['all', '全部推荐']);
  assert.ok(await page.$('#phoneRecommendTab[aria-pressed=true]'));
  assert.deepEqual(await page.$$eval('#phoneActivityContent > :not([hidden])', sections => sections.map(n => n.id)),
    ['phoneRecommendPanel']);
  for (const r of [math, tech, life]) {
    assert.deepEqual(await page.$eval(rule(r.id), el => [
      el.querySelector('strong').textContent, el.querySelector('.recommend-criteria').textContent,
      el.textContent, el.querySelector('svg') === null,
    ]), [r.name, r.criteria, r.name + r.criteria, true]);
  }
  await checkLayout('list');
  await page.tap(rule(math.id));
  await view('feed');
  await page.waitForSelector(post);
  assert.equal(await page.$eval(post + ' a', a => a.href), first.url);
  assert.deepEqual(await page.$eval(post + ' .recommend-summary', node =>
    [node.textContent, node.scrollHeight <= node.clientHeight + 1, node.scrollWidth <= node.clientWidth + 1]),
    [summary, true, true], 'Show the complete summary without clamping or overflow');
  assert.equal(await page.$eval(panel + ' li[data-post]:nth-child(2) p', node => node.textContent), '待全文复核');
  assert.ok(!await page.$eval(panel, (el, excerpt) => el.textContent.includes(excerpt), rows[0].excerpt));
  const rail = panel + ' .recommend-articles';
  const active = rail + ' li:not([inert]) article';
  const atCard = async index => {
    await page.waitForFunction((sel, n) => {
      const list = document.querySelector(sel);
      return list?.children[n]?.inert === false &&
        Math.abs(list.children[n].getBoundingClientRect().left - list.getBoundingClientRect().left) < 1;
    }, {}, rail, index);
    assert.equal((await page.$$(active)).length, 1);
  };
  const noEditor = async () => {
    assert.equal(await page.$(panel + ' :is([data-action=edit], [data-action=unread], [data-action=read], input, textarea)'), null);
    assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /只看未读|编辑规则|标记?为已读|标记?为未读/);
  };
  const readAt = n => page.waitForSelector(rail + ' li:nth-child(' + (n + 1) + ')[data-read=true]');
  const activeUnread = async () => assert.ok(await page.$(rail + ' li:not([inert])[data-read=false]'));
  const checkFeedback = async value => {
    for (const id of ['less', 'useful']) {
      await page.waitForSelector(active + ' [data-action=' + id + '][aria-pressed=' + (value === id) + ']:enabled');
    }
  };
  const vote = async (id, value = id) => {
    const response = page.waitForResponse(res => res.url().includes('/api/zhihu/recommend/read?') &&
      JSON.parse(res.request().postData()).feedback === value);
    await page.tap(active + ' [data-action=' + id + ']');
    assert.ok((await response).ok());
    await atCard(0);
    await checkFeedback(value);
    assert.equal(store.snapshot({rule:math.id}).items[0].feedback, value);
  };
  await noEditor();
  await atCard(0);
  assert.equal(await page.$eval(panel + ' [data-action=latest]', el => el.textContent), '1 / 45');
  assert.ok(await page.$(panel + ' [data-action=previous]:disabled'));
  await checkLayout('feed');
  await activeUnread();
  assert.deepEqual(await page.$$eval(active + ' button', buttons => buttons.map(el => el.textContent.trim()).sort()),
    ['不感兴趣', '正合我意'].sort());
  await checkFeedback(null);
  await vote('less');
  await vote('useful');
  await vote('useful', null);
  await vote('useful');
  await activeUnread();
  await checkLayout('feedback');
  await action('back');
  await checkCollection();
  await page.tap(rule(math.id));
  await atCard(0);
  await checkFeedback('useful');
  assert.equal(store.snapshot().rules[0].unread, rows.length, 'Giving feedback and leaving the stream do not mark read');
  // Crossing the midpoint and dragging back before release is not a page turn.
  const box = await (await page.$(rail)).boundingBox();
  const x = box.x + box.width * .9, y = box.y + box.height * .5;
  const drag = await page.touchscreen.touchStart(x, y);
  for (let step = 1; step <= 8; step++) await drag.move(x - step * box.width * .09, y);
  await page.waitForFunction(sel => {
    const list = document.querySelector(sel);
    return list.scrollLeft > list.clientWidth / 2;
  }, {}, rail);
  for (let step = 7; step >= 0; step--) await drag.move(x - step * box.width * .09, y);
  await drag.end();
  await atCard(0);
  await activeUnread();
  assert.equal(calls.filter(c => c.input.read).length, 0);
  await swipe(rail, -175, 0);
  await atCard(1);
  await readAt(0);
  await activeUnread();
  await checkFeedback(null);
  assert.equal(store.snapshot({rule:tech.id}).rules[1].unread, 0, 'Read status crosses streams');
  assert.equal(await page.$eval(active + ' p', el => el.textContent), '待全文复核');
  await swipe(rail, -175, 0);
  await atCard(2);
  await readAt(1);
  // A tap while kinetic scrolling is still running can be consumed to stop the fling.
  await page.$eval(active, card => {
    card.addEventListener('scrollend', () => { card.dataset.scrolled = 'true'; }, {once:true});
  });
  await swipe(rail, 0, -70);
  await page.waitForSelector(active + '[data-scrolled=true]');
  assert.ok(await page.$eval(active, card => card.scrollTop > 10));
  await atCard(2);
  await checkLayout('long');
  await activeUnread();
  await action('back');
  await checkCollection();
  await page.tap(rule(math.id));
  await atCard(2);
  assert.ok(await page.$eval(active, el => el.scrollTop > 10), 'Remember the position inside a long summary');
  await activeUnread();
  assert.equal(store.snapshot().rules[0].unread, rows.length - 2, 'Vertical scrolling and reopening must not mark read');
  await swipe(rail, 175, 0);
  await atCard(1);
  await readAt(2);
  await swipe(rail, 175, 0);
  await atCard(0);
  assert.equal(store.snapshot().rules[0].unread, rows.length - 3);
  await checkFeedback('useful');
  await action('next');
  await atCard(1);
  await action('previous');
  await atCard(0);
  checking = true;
  const jump = n => page.$eval(rail, (list, index) => { list.scrollLeft = list.clientWidth * index; }, n);
  await jump(28);
  await atCard(28);
  await page.waitForSelector(panel + ' li[data-post]:nth-child(' + rows.length + ')');
  assert.match(await page.$eval(panel + ' [role=status]', el => el.textContent), /1 篇待筛选.*2 篇稍后重试/);
  const ids = await page.$$eval(panel + ' li[data-post]', nodes => nodes.map(node => Number(node.dataset.post)));
  assert.deepEqual(ids, store.snapshot({rule:math.id, limit:50}).items.map(p => p.id));
  await swipe(rail, -175, 0);
  await atCard(29);
  await swipe(rail, -175, 0);
  await atCard(30);
  await jump(34);
  await atCard(34);
  checking = false;
  await page.waitForSelector(panel + ' [role=status][hidden]', {timeout:9000});
  assert.equal(await page.$eval(panel + ' li[data-post]:nth-child(2) p', el => el.textContent), summary);
  await atCard(34);
  assert.equal(await page.$eval(active, el => Number(el.parentNode.dataset.post)), ids[34]);
  await activeUnread();
  await action('back');
  await view('list');
  await page.tap(rule(tech.id));
  await page.waitForSelector(post + '[data-read=true]');
  await checkFeedback(null);
  assert.equal(store.snapshot({rule:tech.id}).items[0].feedback, null, 'Feedback belongs only to its stream');
  await action('back');
  await view('list');
  await page.tap(rule(math.id));
  await atCard(34);
  await activeUnread();
  await swipe(rail, 175, 0);
  await atCard(33);
  await readAt(34);
  await page.setViewport({width:390, height:844, isMobile:true, hasTouch:true});
  // A snap can still be aligned at the old width before the resize event arrives.
  await page.waitForFunction((sel, oldWidth) => window.innerWidth === 390 &&
    document.querySelector(sel).clientWidth > oldWidth, {}, rail, box.width);
  // Resizing animates the drawer's height. A moving target can slide out from under a tap.
  await page.$eval('#phoneActivityDrawer', async drawer => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    await Promise.allSettled(drawer.getAnimations().map(animation => animation.finished));
  });
  await atCard(33);
  await activeUnread();
  assert.equal(store.snapshot({rule:math.id, limit:50}).items[33].read, false, 'Resize must not mark read');
  await action('next');
  await atCard(34);
  await readAt(33);
  await jump(44);
  await atCard(44);
  assert.ok(await page.$(panel + ' [data-action=next]:disabled'));
  await checkLayout('end');
  await activeUnread();
  // Exercise reading an original without navigating or contacting Zhihu.
  await page.$eval(active + ' a', link => link.addEventListener('click', e => e.preventDefault(), {once:true}));
  await page.tap(active + ' a');
  await readAt(44);
  assert.equal(store.snapshot({rule:math.id, limit:50}).items[44].read, true);
  await action('latest');
  await atCard(0);
  await page.waitForSelector(post + '[data-read=true]');
  await checkFeedback('useful');
  await action('back');
  await view('list');
  // Old vertical lists stored just an id and offset, with no card index.
  await page.evaluate((rule, id) => localStorage.setItem('loom.phone.recommend.' + rule + '.all',
    JSON.stringify({id, offset:0})), math.id, ids[30]);
  await page.tap(rule(math.id));
  await atCard(30);
  await page.focus(panel + ' [data-action=previous]');
  await page.keyboard.press('ArrowLeft');
  await atCard(29);
  await page.keyboard.press('ArrowRight');
  await atCard(30);
  await page.keyboard.press('Escape');
  await checkCollection();
  await page.tap(rule(life.id));
  await view('feed');
  await noEditor();
  await page.waitForSelector(panel + ' .recommend-empty');
  assert.equal(await page.$(rail), null);
  await action('back');
  await checkCollection();
  assert.equal(store.snapshot().rules.length, 3);
  // A tech-only article and an overlapping one must both be accessible without switching streams.
  const newest = {...rows[0], url:'https://zhuanlan.zhihu.com/p/99', kind:'文章', title:'可视化工具的实测记录'};
  store.record({profile:'/people/fixture', scanned:1, rows:[newest]});
  store.recordOriginals([newest.url],[{url:newest.url,body:'测试工具的操作步骤。'}]);
  store.commit(store.nextBatch(), [[1]], ['比较两款工具的操作步骤。']);
  await page.tap(rule('all'));
  await atCard(0);
  await noEditor();
  assert.equal(await page.$eval(panel + ' h2', el => el.textContent),'全部推荐');
  assert.equal(await page.$eval(panel + ' [data-action=latest]', el => el.textContent),'1 / 46');
  assert.equal(await page.$eval(active + ' a', el => el.href),newest.url);
  const sources = () => page.$eval(active + ' .recommend-sources', el => el.textContent);
  assert.equal(await sources(),tech.name);
  await activeUnread();
  await swipe(rail,-210,0);
  await atCard(1);
  await readAt(0);
  assert.equal(store.snapshot({rule:tech.id}).items[0].read,true);
  assert.equal(await page.$eval(active + ' a', el => el.href),first.url);
  assert.equal(await sources(),math.name + ' · ' + tech.name);
  await checkLayout('combined');
  await checkFeedback(null);
  await page.tap(active + ' [data-action=less]');
  await checkFeedback('less');
  assert.equal(store.snapshot({rule:math.id}).items[0].feedback,'useful');
  assert.equal(store.snapshot({rule:tech.id}).items[1].feedback,null);
  await jump(28);
  await atCard(28);
  await page.waitForSelector(rail + ' li:nth-child(46)');
  assert.deepEqual(await page.$$eval(rail + ' a', aa => aa.map(a => a.href)),[newest.url,...rows.map(r => r.url)]);
  await jump(1);
  await atCard(1);
  await action('back');
  await checkCollection();
  await page.tap(rule(math.id));
  await atCard(30);
  assert.equal(await page.$(active + ' .recommend-sources'),null);
  await action('back');
  await checkCollection();
  await page.tap(rule('all'));
  await atCard(1);
  await checkFeedback('less');
  await action('back');
  await checkCollection();
  // Removing streams from chat should also clear the phone list on next open.
  for (const rule of [math, tech, life]) store.removeRule(rule.id);
  await page.tap('#phoneActivityTab');
  await page.tap('#phoneRecommendTab');
  await page.waitForSelector(panel + ' .recommend-empty');
  assert.equal(await page.$(panel + ' button'), null);
  assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /新建推荐流|刷新/);
  await page.focus('#phoneRecommendTab');
  await page.keyboard.press('Home');
  await page.waitForSelector('#phoneActivityTab:focus');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#phoneActivityView', {visible:true});
  assert.deepEqual(errors, []);
  console.log('Touch drawer, recommendation cards, paging, reading positions, swipe-to-read and feedback passed.');
} finally {
  await browser.close();
  store.close();
}
