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
  calls.push({action, input});
  assert.equal(request.method(), action === 'recommend' ? 'GET' : 'POST');
  if (calls.length === 1) return request.respond({status:503, contentType:'application/json',
    body:JSON.stringify({error:'暂时无法读取推荐流。'})});
  switch (action) {
    case 'recommend': break;
    case 'read': store.markRead(input); break;
    case 'preview': return json({state:'ready', checked:rows.length - 2, total:rows.length, matched:1, items:[first]});
    case 'save': {
      query.rule = store.saveRule(input);
      const batch = store.nextBatch();
      if (batch) store.commit(batch, batch.posts.map(p => p.id === first.id ? [0] : []), batch.posts.map(() => summary));
      break;
    }
    case 'delete': store.removeRule(input.id); break;
    default: assert.fail('Unexpected action ' + action);
  }
  const data = store.snapshot(query);
  if (!query.rule && data.rules.length) data.deferred = 1;
  if (checking) { data.pending = 1; data.deferred = 2; }
  // Simulate an old match whose homepage teaser is present but whose full text is pending.
  if (data.items[1] && data.items.length < rows.length) data.items[1].summary = null;
  return json(data);
}

const browser = await puppeteer.launch({executablePath:chromiumPath(), headless:true, pipe:true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setViewport({width:320, height:740, isMobile:true, hasTouch:true});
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
  await checkLayout('feed');
  await page.tap(post + ' [data-action=read]');
  await page.waitForSelector(post + '[data-read=true]');
  assert.equal(store.snapshot({rule:tech.id}).rules[1].unread, 0);
  await action('unread');
  await view('feed');
  await page.waitForSelector(panel + ' [data-action=unread][aria-pressed=true]');
  assert.equal(await page.$(post), null);
  await action('unread');
  await page.waitForSelector(post + '[data-read=true]');
  checking = true;
  await action('more');
  await page.waitForSelector(panel + ' li[data-post]:nth-child(' + rows.length + ')');
  assert.match(await page.$eval(panel + ' [role=status]', el => el.textContent), /1 篇待筛选.*2 篇稍后重试/);
  const ids = await page.$$eval(panel + ' li[data-post]', nodes => nodes.map(node => Number(node.dataset.post)));
  assert.deepEqual(ids, store.snapshot({rule:math.id, limit:50}).items.map(p => p.id));
  const anchor = panel + ' li[data-post="' + ids[34] + '"]';
  await page.$eval(anchor, row => row.scrollIntoView({block:'start'}));
  const offset = () => page.$eval(anchor, row =>
    row.getBoundingClientRect().top - row.closest('.recommend-scroll').getBoundingClientRect().top);
  const originalOffset = await offset();
  checking = false;
  await page.waitForSelector(panel + ' [role=status][hidden]', {timeout:9000});
  assert.equal(await page.$eval(panel + ' li[data-post]:nth-child(2) p', el => el.textContent), summary);
  assert.ok(Math.abs(await offset() - originalOffset) < 2, 'Summary backfill should preserve the reading position');
  await action('back');
  await view('list');
  await page.tap(rule(tech.id));
  await page.waitForSelector(post + '[data-read=true]');
  await page.tap(post + ' [data-action=read]');
  await page.waitForSelector(post + '[data-read=false]');
  // Exercise reading an original without navigating or contacting Zhihu.
  await page.$eval(post + ' a', link => link.addEventListener('click', e => e.preventDefault(), {once:true}));
  await page.tap(post + ' a');
  await page.waitForSelector(post + '[data-read=true]');
  await action('back');
  await view('list');
  await page.tap(rule(math.id));
  await page.waitForSelector(anchor);
  assert.ok(Math.abs(await offset() - originalOffset) < 2, 'The saved position should survive across pages and streams');
  await action('latest');
  await page.waitForSelector(post + '[data-read=true]');
  await action('back');
  await view('list');
  await page.tap(rule(life.id));
  await view('feed');
  await action('edit');
  await view('editor');
  const criteria = '只看包含可复现的几何计算代码的回答。';
  const nameField = panel + ' input[name=name]';
  const ruleField = panel + ' textarea[name=criteria]';
  for (const [field, value] of [[nameField, '计算几何'], [ruleField, criteria]]) {
    await page.$eval(field, el => { el.focus(); el.select(); });
    await page.keyboard.type(value);
  }
  await checkLayout('editor');
  await action('preview');
  await page.waitForSelector(panel + ' .recommend-preview a');
  assert.match(await page.$eval(panel + ' .recommend-preview', el => el.innerText), /全文筛选 43 篇.*2 篇未筛选/);
  assert.equal(calls.find(c => c.action === 'preview').input.criteria, criteria);
  assert.deepEqual(store.snapshot().rules.find(r => r.id === life.id), life, 'Preview must not change the stream');
  await checkLayout('preview');
  await action('save');
  await view('feed');
  const edited = store.snapshot().rules.find(r => r.id === life.id);
  assert.equal(edited.name, '计算几何');
  assert.equal(edited.criteria, criteria);
  await action('edit');
  await view('editor');
  await checkLayout('edit');
  assert.equal(await page.$eval(ruleField, el => el.value), criteria);
  await page.type(ruleField, '排除广告。');
  await action('save');
  await view('feed');
  await action('back');
  await view('list');
  assert.equal(store.snapshot().rules.length, 3);
  assert.ok(await page.$eval(rule(life.id), el => el.innerText.includes('排除广告。')));
  await page.tap(rule(life.id));
  await view('feed');
  await action('edit');
  await view('editor');
  page.once('dialog', dialog => dialog.dismiss());
  await action('delete');
  assert.equal(store.snapshot().rules.length, 3, 'Dismissing deletion keeps the stream');
  page.once('dialog', dialog => dialog.accept());
  await action('delete');
  await checkCollection();
  assert.equal(store.snapshot().rules.length, 2);
  for (const r of [math, tech]) {
    await page.tap(rule(r.id));
    await view('feed');
    await action('edit');
    await view('editor');
    page.once('dialog', dialog => dialog.accept());
    await action('delete');
    await checkCollection();
  }
  assert.equal(store.snapshot().rules.length, 0);
  assert.equal(await page.$(panel + ' button'), null);
  assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /新建推荐流|刷新/);
  await page.focus('#phoneRecommendTab');
  await page.keyboard.press('Home');
  await page.waitForSelector('#phoneActivityTab:focus');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#phoneActivityView', {visible:true});
  assert.deepEqual(errors, []);
  console.log('Touch drawer scrolling, recommendation collections, shared read state, previews and rule changes passed.');
} finally {
  await browser.close();
  store.close();
}
