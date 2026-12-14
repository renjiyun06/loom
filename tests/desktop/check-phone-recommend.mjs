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
const delayed={...rows[0],url:'https://zhuanlan.zhihu.com/p/42',kind:'文章',title:'延迟收录'};
store.record({profile:'/people/fixture',scanned:1,rows:[delayed]});
store.record({profile:'/people/fixture', scanned:rows.length, rows});
store.recordOriginals(rows.map(r => r.url), rows.map(r => ({url:r.url, body:r.title + summary})));
store.commit(store.nextBatch(), rows.map((_, i) => i === 0 ? [0, 1] : [0]), rows.map(() => summary));
const {rules:[math, tech], items:[first]} = store.snapshot();
const calls = [];
let checking = false, paused = false, readGate, failNextReason = false;
const api = {
  '/api/state': {messages:[], nextBefore:null, busy:false},
  '/api/toolbar': {current:{model:'fixture', effort:'medium'}, modelLabel:'测试模型'},
  '/api/chat-entries': {sessions:['main']},
  '/api/chat-activity': {items:[], context:[], turns:[], cursor:'0-0', nextBefore:null},
  '/api/mode': {modes:[], selectedIds:[], conflicts:[]},
  '/api/business/recent-chats': {sessions:[], limit:6},
};
async function respond(request) {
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
  assert.equal(query.rule,'all');
  if (action==='recommend') assert.equal(query.unread,true);
  calls.push({action, input});
  assert.equal(request.method(), action === 'recommend' ? 'GET' : 'POST');
  if (paused) return json({state:'paused', rules:[], items:[], unreadIds:[], pending:0});
  if (calls.length === 1) return request.respond({status:503, contentType:'application/json',
    body:JSON.stringify({error:'暂时无法读取推荐流。'})});
  switch (action) {
    case 'recommend': break;
    case 'read':
      if (failNextReason && input.feedbackReason) {
        failNextReason = false;
        return request.respond({status:503, contentType:'application/json', body:JSON.stringify({error:'保存失败'})});
      }
      if (Object.hasOwn(input, 'feedback')) store.setFeedback(query.rule, input);
      else {
        assert.equal(input.read, true, 'The phone must never mark an article unread');
        if (readGate) await readGate.promise;
        store.markRead(input);
      }
      break;
    default: assert.fail('Unexpected action ' + action);
  }
  const data = store.snapshot(query);
  if (checking) { data.pending = 1; data.deferred = 2; }
  // Simulate an old match whose homepage teaser is present but whose full text is pending.
  for (const p of data.items) if (p.url===rows[1].url) p.summary=null;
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
  const action = async id => {
    const control = await page.waitForSelector(panel + ' [data-action="' + id + '"]:enabled', {visible:true});
    await control.tap();
  };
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
    assert.equal(store.snapshot({rule:'all'}).items[0].feedback, value);
  };
  const url = () => page.$eval(active + ' a', link => link.href);
  const nextCard = () => swipe(rail,-175,0);
  const onlyCards = async () => {
    assert.equal(await page.$(panel + ' :is(header, h2, .recommend-position, [data-action=previous], [data-action=next])'), null);
    assert.doesNotMatch(await page.$eval(panel, el=>el.innerText), /数学|AI 科技|\d+ 篇新推荐|本轮第/);
    assert.ok(await page.$eval(rail, list => Math.abs(list.getBoundingClientRect().top -
      list.closest('#phoneRecommendPanel').getBoundingClientRect().top) < 2), 'No empty header space');
  };
  const waitUrl = expected => page.waitForFunction((sel, href) =>
    document.querySelector(sel)?.href === href, {}, active + ' a', expected);
  const leave = async () => {
    await page.tap('#phoneActivityTab');
    await page.waitForSelector(panel + '[hidden]');
  };
  const enter = async () => {
    await page.tap('#phoneRecommendTab');
    await page.waitForSelector('#phoneRecommendTab[aria-pressed=true]');
  };
  const noRules = async () => {
    assert.equal(await page.$(panel + ' :is(.recommend-rules, [data-rule], [data-action=back], [data-action=read], input, textarea:not(.recommend-reason textarea))'), null);
    assert.doesNotMatch(await page.$eval(panel, el => el.innerText), /只看未读|编辑规则|标记?为已读|标记?为未读|全部推荐/);
    for (const rule of [math,tech]) assert.ok(!await page.$eval(panel,(el, criteria)=>el.textContent.includes(criteria),rule.criteria));
  };
  const jump = n => page.$eval(rail, (list, i) => { list.scrollLeft = list.getBoundingClientRect().width * i; }, n);
  const end = () => page.waitForSelector(rail + ' .recommend-end:not([inert])');
  const unread = () => store.snapshot({rule:'all',unread:true,limit:100}).items;
  const add = (n) => {
    const uri = 'https://zhuanlan.zhihu.com/p/' + n;
    store.record({profile:'/people/fixture', scanned:1, rows:[{...rows[0],url:uri,title:'新推荐 '+n,kind:'文章'}]});
    store.recordOriginals([uri],[{url:uri,body:summary}]);
    store.commit(store.nextBatch(),[[1]],[summary]);
    return uri;
  };
  await page.waitForSelector(post, {timeout:9000});
  assert.deepEqual(calls.map(c=>c.action),['recommend','recommend']);
  await atCard(0);
  await noRules();
  await onlyCards();
  assert.equal(await url(),first.url);
  assert.deepEqual(await page.$eval(post + ' .recommend-summary', node =>
    [node.textContent, node.scrollHeight <= node.clientHeight + 1, node.scrollWidth <= node.clientWidth + 1]),
    [summary, true, true]);
  assert.equal(await page.$eval(rail + ' li:nth-child(2) p', el=>el.textContent),'待全文复核');
  assert.ok(!await page.$eval(panel, (el, excerpt) => el.textContent.includes(excerpt), rows[0].excerpt));
  await checkLayout('feed');
  await activeUnread();
  assert.deepEqual(await page.$$eval(active + ' button', buttons => buttons.map(el => el.textContent.trim()).sort()),
    ['不感兴趣', '正合我意'].sort());
  await checkFeedback(null);
  await vote('less');
  const reason = active + ' .recommend-reason textarea';
  const submit = active + ' [data-action=save-reason]';
  const note = '只是介绍产品功能，缺少实测和自己的判断。';
  const storedReason = () => store.snapshot({rule:'all'}).items[0].feedbackReason;
  const notice = text => page.waitForFunction((selector, value) =>
    document.querySelector(selector)?.textContent === value, {}, active + ' .recommend-reason [role=status]', text);
  assert.equal(await page.$eval(reason, el => el.maxLength), 500);
  assert.ok(await page.$(submit + ':disabled'));
  assert.equal(storedReason(), null);
  await page.tap(reason);
  await page.keyboard.sendCharacter(note);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await atCard(0);
  await activeUnread();
  failNextReason = true;
  await action('save-reason');
  await notice('未保存，请重试');
  assert.equal(await page.$eval(reason, el => el.value), note);
  assert.equal(storedReason(), null);
  await action('save-reason');
  await notice('理由已保存');
  assert.equal(storedReason(), note);
  await checkLayout('reason');
  await leave();
  await enter();
  await atCard(0);
  await checkFeedback('less');
  assert.equal(await page.$eval(reason, el => el.value), note);
  await noRules();
  await page.$eval(reason, input => { input.focus(); input.select(); });
  await page.keyboard.press('Backspace');
  await page.waitForSelector(submit + ':enabled');
  assert.equal(await page.$eval(submit, el => el.textContent), '清除理由');
  await action('save-reason');
  await notice('理由已清除');
  assert.equal(storedReason(), null);
  await page.focus(reason);
  await page.keyboard.sendCharacter('只列参数');
  await action('save-reason');
  await notice('理由已保存');
  await vote('useful');
  assert.equal(storedReason(), null);
  assert.equal(await page.$(reason), null);
  await vote('useful',null);
  await vote('useful');
  await activeUnread();
  await checkLayout('feedback');
  await leave();
  await enter();
  await atCard(0);
  await checkFeedback('useful');
  assert.equal(unread().length,rows.length);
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
  // A genuine tab change starts over with only unread articles. The interrupted
  // article is the first one, and retains its vertical scroll position.
  await leave();
  await enter();
  await atCard(0);
  await noRules();
  await onlyCards();
  assert.equal(await url(),rows[2].url);
  assert.equal(await page.$(post),null);
  assert.ok(await page.$eval(active, el=>el.scrollTop>10));
  await swipe(rail,-175,0);
  await atCard(1);
  await readAt(0);
  await swipe(rail,175,0);
  await atCard(0);
  await readAt(1);
  assert.equal(await url(),rows[2].url,'Read cards are still available this visit');
  await nextCard();
  await atCard(1);
  await nextCard();
  await atCard(2);
  await activeUnread();

  // One older post that was waiting for its full text now qualifies. Its
  // ID is below the cursor, and several other posts have just become read.
  store.recordOriginals([delayed.url],[{url:delayed.url,body:summary}]);
  store.commit(store.nextBatch(),[[1]],[summary]);
  const fresh = rail + ' .recommend-end:not([inert]) [data-action=fresh]:not([hidden])';
  await page.waitForResponse(res => new URL(res.url()).searchParams.get('limit')==='1' &&
    res.request().method()==='GET', {timeout:9500});
  await onlyCards();
  assert.equal(await page.$(panel+' [data-action=fresh]'),null);
  assert.equal(await url(),rows[4].url,'Polling cannot move the current card');
  await checkLayout('new');
  await jump(28);
  await atCard(28);
  await page.waitForSelector(rail+' .recommend-end');
  assert.deepEqual(await page.$$eval(rail+' a', links=>links.map(a=>a.href)),rows.slice(2).map(r=>r.url));
  await swipe(rail,-175,0);
  await atCard(29);
  await swipe(rail,-175,0);
  await atCard(30);
  assert.equal(await url(),rows[32].url);
  await onlyCards();
  assert.equal(await page.$(fresh),null);
  await jump(42);
  await atCard(42);
  await nextCard();
  await end();
  await page.waitForSelector(fresh,{visible:true});
  assert.equal(await page.$eval(fresh,el=>el.textContent),'查看新推荐');
  await checkLayout('new-at-end');
  await action('fresh');
  await waitUrl(delayed.url);
  await atCard(0);
  assert.equal(await page.$(fresh),null);
  await onlyCards();
  assert.ok(unread().some(p=>p.url===rows[33].url),'Jumping to the end must not mark skipped cards read');
  await jump(28);
  await atCard(28);
  await page.waitForSelector(rail+' .recommend-end');
  const links = await page.$$eval(rail+' a', aa=>aa.map(a=>a.href));
  assert.equal(links.filter(href=>href===delayed.url).length,1);

  // Arrivals while away are first on re-entry. A read acknowledgement in
  // flight must not race the next entry or pull the previous post back.
  await leave();
  const newest = add(123);
  await enter();
  await waitUrl(newest);
  await atCard(0);
  readGate=Promise.withResolvers();
  await nextCard();
  await atCard(1);
  const nextUrl = await url();
  await leave();
  await enter();
  readGate.resolve();
  readGate=null;
  await waitUrl(nextUrl);
  await atCard(0);
  assert.ok(!unread().some(p=>p.url===newest));
  await activeUnread();
  await page.setViewport({width:390, height:844, isMobile:true, hasTouch:true});
  await page.waitForFunction((sel, oldWidth) => window.innerWidth === 390 &&
    document.querySelector(sel).clientWidth > oldWidth, {}, rail, box.width);
  await page.$eval('#phoneActivityDrawer', async drawer => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    await Promise.allSettled(drawer.getAnimations().map(animation => animation.finished));
  });
  await atCard(0);
  await activeUnread();
  await page.focus(active + ' a');
  await page.keyboard.press('ArrowRight');
  await atCard(1);
  await readAt(0);
  assert.ok(await page.$(rail + ':focus'));
  await page.keyboard.press('ArrowLeft');
  await atCard(0);
  await readAt(1);
  await noRules();

  // The last (even the only) card can be swiped away. Backtracking from
  // the end works until the reader switches tabs.
  await leave();
  for (const p of unread().slice(1)) store.markRead({id:p.id,read:true});
  await enter();
  await atCard(0);
  await onlyCards();
  await swipe(rail,-200,0);
  await end();
  await readAt(0);
  assert.equal(unread().length,0);
  assert.equal(await page.$(fresh),null);
  await checkLayout('end');
  await swipe(rail,200,0);
  await atCard(0);
  await leave();
  checking=true;
  await enter();
  await page.waitForSelector(panel+' .recommend-empty');
  assert.equal(await page.$(rail),null);
  assert.match(await page.$eval(panel+' .recommend-empty', node=>node.textContent),/正在筛选/);
  await noRules();
  await checkLayout('empty');
  const arrived=add(124);
  checking=false;
  await page.waitForSelector(rail, {timeout:9500});
  await waitUrl(arrived);
  await atCard(0);
  // Opening an original does not pop the current card out from under the reader.
  await page.$eval(active+' a', link => link.addEventListener('click', e=>e.preventDefault(), {once:true}));
  await page.tap(active+' a');
  await readAt(0);
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitUrl(arrived);
  await leave();
  await enter();
  await page.waitForSelector(panel+' .recommend-empty');
  assert.equal(await page.$(rail),null);
  await noRules();
  for (const rule of [math,tech]) store.removeRule(rule.id);
  await leave();
  await enter();
  await page.waitForFunction(sel=>document.querySelector(sel).textContent.includes('暂时没有推荐'),{},panel);
  await noRules();
  assert.equal(await page.$(rail),null);
  await leave();
  paused = true;
  await enter();
  await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('知乎推荐已暂停。'),{},panel);
  assert.equal(await page.$(rail), null);
  await checkLayout('paused');
  await page.focus('#phoneRecommendTab');
  await page.keyboard.press('Home');
  await page.waitForSelector('#phoneActivityTab:focus');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#phoneActivityView', {visible:true});
  assert.deepEqual(errors, []);
  console.log('Mobile unread cards, backtracking, arrivals, end of deck and re-entry passed.');
} finally {
  await browser.close();
  store.close();
}
