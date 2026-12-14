import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {openRecommendations} from '../../src/tools/world-monitor-recommend-store.mjs';

// Bundle the real panel without booting Vite, the dashboard or a user profile.
const wm = join(root, 'third_party/worldmonitor');
const {build} = createRequire(join(wm, 'package.json'))('esbuild');
const puppeteer = createRequire(join(root, 'runtime/mermaid/package.json'))('puppeteer-core');
const {outputFiles} = await build({
  absWorkingDir:wm, entryPoints:['src/components/ZhihuRecommendPanel.ts'],
  bundle:true, write:false, outdir:'test', format:'iife', globalName:'zhihu',
  // Vite normally supplies the locale dictionary glob.
  banner:{js:'function testLocales() { return {}; }'},
  define:{'import.meta.env':'{}', 'import.meta.glob':'testLocales'},
});

const store = openRecommendations(':memory:');
const summary = '动态作图可以用来检验猜想，不能直接代替演绎证明。作者用三角形的中点连线演示了这个区别。拖动顶点观察长度比例后，再利用相似三角形证明中位线平行于第三边且长度为它的一半。';
const rows = Array.from({length:45}, (_, i) => ({
  url:'https://www.zhihu.com/question/100/answer/' + (i + 1), kind:'回答',
  title:'用程序演示几何构造 ' + i, author:'示例作者', excerpt:'通过拖动控制点理解曲线的形状。',
}));
store.record({profile:'/people/fixture', scanned:rows.length, rows});
store.recordOriginals(rows.map(r => r.url), rows.map(r => ({url:r.url, body:r.title + summary})));
store.commit(store.nextBatch(), rows.map((_, i) => i === 0 ? [0, 1] : [0]), rows.map(() => summary));
const {rules:[math, tech], items:[first]} = store.snapshot();
const criteria = '只看有几何作图演示的回答';
let paused = false, pausedRequests = 0;

function respond(request) {
  const {pathname, searchParams} = new URL(request.url());
  if (pathname === '/') return request.respond({contentType:'text/html', body:'<!doctype html><html lang="zh-CN"><body></body></html>'});
  if (!pathname.startsWith('/api/loom-zhihu-recommend')) return request.abort();
  assert.equal(request.headers()['x-loom-follow'], '1');
  if (paused) {
    pausedRequests++;
    return request.respond({contentType:'application/json', body:JSON.stringify({
      state:'paused', collecting:false, rule:null, rules:[], items:[], pending:0, deferred:0,
    })});
  }
  const query = {...Object.fromEntries(searchParams), unread:searchParams.get('unread') === '1'};
  const input = JSON.parse(request.postData() || '{}');
  switch (pathname.split('/').pop()) {
    case 'loom-zhihu-recommend': break;
    case 'read': store.markRead(input); break;
    case 'preview':
      assert.equal(input.criteria, criteria);
      return request.respond({contentType:'application/json', body:JSON.stringify({
        state:'ready', checked:rows.length - 2, total:rows.length, matched:1, items:[first],
      })});
    case 'save':
      query.rule = store.saveRule(input);
      store.commit(store.nextBatch(), rows.map((_, i) => i === 0 ? [0] : []), rows.map(() => summary));
      break;
    case 'delete': store.removeRule(input.id); break;
    default: assert.fail('Unexpected route ' + pathname);
  }
  const data = store.snapshot(query);
  if (data.items[1] && data.items.length < rows.length) {
    data.items[1].summary = null;
    data.deferred = 2;
  }
  return request.respond({contentType:'application/json', body:JSON.stringify(data)});
}

const browser = await puppeteer.launch({executablePath:chromiumPath(), headless:true, pipe:true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setRequestInterception(true);
  page.on('request', respond);
  await page.goto('https://dashboard.invalid/');
  for (const file of ['panels.css', 'main.css']) {
    const css = readFileSync(join(wm, 'src/styles', file), 'utf8');
    await page.addStyleTag({content:css.replace(/^@import .*$/gm, '')});
  }
  await page.addStyleTag({content:outputFiles.find(f => f.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(f => f.path.endsWith('.js')).text});
  await page.evaluate(() => {
    const panel = window.testPanel = new zhihu.ZhihuRecommendPanel();
    const node = panel.getElement();
    node.style.cssText = 'width:320px;height:360px';
    document.body.append(node);
    panel.notifyConnected();
  });
  const click = action => page.click('[data-action="' + action + '"]');
  const select = async rule => {
    const tab = '[data-rule="' + rule.id + '"]';
    await page.click(tab);
    await page.waitForSelector(tab + '[aria-pressed=true]');
  };
  const firstRow = 'article[data-item="' + first.id + '"]';
  await page.waitForSelector(firstRow);
  assert.deepEqual(await page.$eval(firstRow + ' .zr-summary', el =>
    [el.textContent, el.scrollHeight <= el.clientHeight + 1, el.scrollWidth <= el.clientWidth + 1]),
    [summary, true, true], 'Display the whole summary at narrow panel widths');
  assert.equal(await page.$eval('article:nth-child(2) .zr-summary', el => el.textContent), '待全文复核');
  assert.match(await page.$eval('.zr-status', el => el.textContent), /2 篇稍后重试/);
  assert.ok(!await page.$eval('.zr-list', (el, excerpt) => el.textContent.includes(excerpt), rows[0].excerpt));
  if (process.env.LOOM_PHONE_SCREENSHOTS) {
    const panel = await page.$('[data-panel="zhihu-recommend"]');
    await panel.screenshot({path:join(process.env.LOOM_PHONE_SCREENSHOTS, 'zhihu-recommend-card.png')});
  }
  assert.equal(await page.$$eval('article', list => list.length), 40);
  await click('more');
  await page.waitForSelector('article:nth-child(45)');
  assert.equal(await page.$eval('article:nth-child(2) .zr-summary', el => el.textContent), summary);
  await page.$eval('.panel-content', el => { el.scrollTop = 310; });
  await select(tech);
  assert.equal(await page.$$eval('article', list => list.length), 1);
  // Exercise the panel's link listener while keeping all browsing in the fixture.
  const href = await page.$eval(firstRow + ' a', link => {
    link.addEventListener('click', event => event.preventDefault(), {once:true});
    return link.href;
  });
  assert.equal(href, rows[0].url);
  await page.click(firstRow + ' a');
  await page.waitForSelector(firstRow + '[data-read=true]');
  await select(math);
  assert.ok(Math.abs(await page.$eval('.panel-content', el => el.scrollTop) - 310) < 2);
  assert.ok(await page.$(firstRow + '[data-read=true]'));
  await page.click('[name=unread]');
  await page.waitForSelector(firstRow, {hidden:true});
  assert.ok(await page.$('article[data-read=false]'));

  await click('add');
  await page.type('[name=name]', '作图');
  await page.type('[name=criteria]', criteria);
  await click('preview');
  await page.waitForSelector('.zr-preview a');
  assert.match(await page.$eval('.zr-preview', el => el.innerText), /全文筛选 43 篇.*2 篇未筛选/);
  assert.equal(store.snapshot().rules.length, 2, 'Preview must not save the draft');
  await click('save');
  await page.waitForSelector('.zr-tabs button:nth-child(3).active');
  assert.equal(store.snapshot().rules.at(-1).criteria, criteria);
  await click('edit');
  await click('delete');
  assert.equal(store.snapshot().rules.length, 3, 'Deleting needs confirmation');
  await click('confirm-delete');
  await page.waitForSelector('.zr-tabs button.active');
  assert.equal(store.snapshot().rules.length, 2);
  paused = true;
  await page.evaluate(() => window.testPanel.fetchData());
  assert.equal(await page.$eval('.zr-status', el => el.innerText), '知乎推荐已暂停。');
  assert.ok(await page.$('[data-action="refresh"]:disabled'));
  assert.equal(await page.$('.zr-tabs, article'), null);
  await page.evaluate(() => window.testPanel.fetchData());
  assert.equal(pausedRequests, 1, 'Background updates stop after a paused response');
  assert.deepEqual(errors, []);
  console.log('Zhihu recommendation tabs, paging, reading position, shared read state, preview and rule changes passed.');
} finally {
  store.close();
  await browser.close();
}
