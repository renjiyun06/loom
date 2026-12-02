import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const puppeteer = createRequire(path.join(root, 'runtime/mermaid/package.json'))('puppeteer-core');
const executablePath = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  .filter(Boolean).flatMap(dir => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
    .map(name => path.join(dir, name))).find(name => fs.existsSync(name));
const browser = await puppeteer.launch({executablePath, headless: true});
try {
  const page = await browser.newPage();
  await page.setViewport({width: 640, height: 680});
  await page.setContent('<html lang="zh-CN"><main></main></html>');
  await page.addStyleTag({path: path.join(root, 'src/web/styles.css')});
  await page.addStyleTag({path: path.join(root, 'src/web/session-requests-graph.css')});
  await page.addScriptTag({path: path.join(root, 'src/web/session-requests-graph.js')});
  const rows = [
    {id: '1', from: 'main', to: 'cedar', state: 'pending'},
    {id: '2', from: 'main', to: 'cedar', state: 'running', workCallId: 'work-2'},
    {id: '3', from: 'cedar', to: 'main', state: 'delivered', outcome: 'failed'},
    {id: '4', from: 'main', to: 'main', state: 'ready'},
    {id: '5', from: 'main', to: 'elm', state: 'notifying', notificationCallId: 'notify-5'},
    {id: '6', from: 'elm', to: 'cedar', state: 'running', hasResult: true, workCallId: 'work-6'},
    {id: '7', from: 'cedar', to: 'elm', state: 'notifying'},
  ];
  await page.evaluate(requests => {
    window.input = {requests, sessions: ['oak']};
    window.graph = LoomSessionRequestsGraph.create(document.querySelector('main'), {
      onPairSelect(value) { input.selectedPair = value; input.selectedSession = null; graph.update(input); },
      onSessionSelect(value) { input.selectedPair = null; input.selectedSession = value; graph.update(input); },
    });
    graph.update(input);
  }, [...rows, rows[1]]);
  const pair = '.sr-graph-pair[aria-label^="main 向 cedar 交办 2 笔"]';
  const count = selector => page.$$eval(selector, elements => elements.length);
  assert.equal(await count('.sr-graph-pair'), 6);
  assert.equal(await count('.sr-graph-link .sr-graph-pulse'), 2);
  assert.equal(await count('.sr-graph-link .is-reply'), 5);
  assert.equal(await count('.sr-graph-isolated .sr-graph-node'), 1);
  assert.equal(await page.$eval('.sr-graph-pair[aria-label^="main 向 main"]', el => el.textContent), '自委托 · 1 笔');
  await page.evaluate(() => {
    input.highlightedPair = {from: 'elm', to: 'cedar'};
    graph.update(input);
  });
  assert.equal(await count('.sr-graph-link.is-highlighted .is-reply'), 1);
  assert.equal(await count('.sr-graph-link.is-highlighted .sr-graph-pulse'), 0);
  assert.equal(await count('.sr-graph-pair[aria-pressed="true"]'), 0);
  const saved = '.sr-graph-pair.is-highlighted[aria-label^="elm 向 cedar"][aria-label*="1 笔已有应答"]';
  assert.equal(await count(saved), 1);
  await page.focus(saved);
  await page.keyboard.press('Enter');
  assert.equal(await count(saved + '[aria-pressed="true"]'), 1);
  await page.focus(pair);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => input.selectedPair), {from: 'main', to: 'cedar'});
  assert.equal(await page.$eval(pair, el => el.getAttribute('aria-pressed')), 'true');
  await page.click('.sr-graph-node[aria-label^="main，发起"]');
  assert.equal(await count('.sr-graph-node[aria-pressed="true"]'), 2);
  await page.evaluate(() => {
    input.requests = input.requests.toReversed();
    graph.update(input);
  });
  assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /^main，发起/);
  await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  assert.equal(await page.$eval('.sr-graph-pulse', el => getComputedStyle(el).display), 'none');
  await page.setViewport({width: 320, height: 600});
  await page.evaluate(() => {
    input.requests = Array.from({length: 80}, (_, i) => ({
      id: String(i), from: 'main', to: 'session-' + i, state: 'delivered',
    }));
    graph.update(input);
  });
  assert.equal(await count('.sr-graph-pulse'), 0);
  const layout = await page.evaluate(() => {
    const canvas = document.querySelector('.sr-graph-canvas');
    const scroll = document.querySelector('.sr-graph-scroll');
    const boxes = [...canvas.querySelectorAll('.sr-graph-node[aria-label*="办理"]')].map(el => el.getBoundingClientRect())
      .sort((a, b) => a.top - b.top);
    return {width: scroll.clientWidth, content: canvas.scrollWidth, scrolls: scroll.scrollHeight > scroll.clientHeight,
      distinct: boxes.every((box, i) => i === 0 || boxes[i - 1].bottom < box.top)};
  });
  assert.ok(layout.distinct && layout.scrolls && layout.content <= layout.width, JSON.stringify(layout));
  await page.evaluate(() => graph.update({requests: []}));
  assert.ok(await page.$eval('.sr-graph-empty', el => !el.hidden));
  await page.evaluate(() => graph.destroy());
  assert.equal(await count('.sr-graph'), 0);
  console.log('Session request graph routing, active signals, keyboard selection and responsive layout passed.');
} finally {
  await browser.close();
}
