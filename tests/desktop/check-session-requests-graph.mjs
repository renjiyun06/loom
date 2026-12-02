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
  await page.setViewport({width: 1080, height: 680});
  // A deterministic local document with an origin for persistent layout tests.
  await page.setRequestInterception(true);
  page.on('request', request => request.respond({contentType: 'text/html', body: '<html lang="zh-CN"><main></main></html>'}));
  const rows = [
    {id: '1', from: 'main', to: 'cedar', state: 'pending'},
    {id: '2', from: 'main', to: 'cedar', state: 'running', workQueueState: 'running'},
    {id: '3', from: 'cedar', to: 'main', state: 'running', workCallId: 'w3', workQueueState: 'queued'},
    {id: '4', from: 'main', to: 'main', state: 'ready', outcome: 'failed'},
    {id: '5', from: 'main', to: 'elm', state: 'notifying', notificationQueueState: 'running'},
    {id: '6', from: 'elm', to: 'cedar', state: 'running', hasResult: true, workQueueState: 'running'},
    {id: '7', from: 'cedar', to: 'elm', state: 'notifying', notificationCallId: 'n7'},
    {id: '8', from: 'main', to: 'retired', state: 'delivered'},
    {id: '9', from: 'main', to: 'retired', state: 'notification_unknown'},
    {id: '10', from: 'main', to: 'retired', state: 'notifying', acknowledged: true},
  ];
  async function load() {
    await page.goto('http://loom-fixture.invalid/');
    await page.addStyleTag({path: path.join(root, 'src/web/styles.css')});
    await page.addStyleTag({path: path.join(root, 'src/web/session-requests-graph.css')});
    await page.addScriptTag({path: path.join(root, 'src/web/session-requests-graph.js')});
    await page.evaluate(requests => {
      window.input = {requests, sessions: ['main', 'cedar', {id: 'oak'}]};
      window.positionsChanged = false;
      window.graph = LoomSessionRequestsGraph.create(document.querySelector('main'), {
        onPairSelect(value) { input.selectedPair = value; input.selectedSession = null; graph.update(input); },
        onSessionSelect(value) { input.selectedPair = null; input.selectedSession = value; graph.update(input); },
        onLayoutChange(value) { window.positionsChanged = value; },
      });
      graph.update(input);
    }, [...rows, rows[0]]);
    await page.waitForFunction(() => Boolean(document.querySelector('.sr-graph-wire')?.getAttribute('d')));
  }

  await load();
  const pair = (from, to) => `.sr-graph-pair[data-from="${from}"][data-to="${to}"]`;
  const session = id => `.sr-graph-node[data-session="${id}"]`;
  const wire = (from, to) => `.sr-graph-wire[data-from="${from}"][data-to="${to}"]`;
  const count = selector => page.$$eval(selector, els => els.length);
  const text = selector => page.$eval(selector, el => el.textContent);
  const bounds = selector => page.$eval(selector, node => {
    const {left, top, width, height} = node.getBoundingClientRect();
    return {x: left + width / 2, y: top + height / 2, w: width, h: height};
  });
  const route = selector => page.$eval(selector, node => node.getAttribute('d'));
  const between = (v, n, tolerance = 2) => Math.abs(v - n) < tolerance;

  assert.equal(await count('.sr-graph-node'), 4);
  assert.equal(await count('.sr-graph-wire'), 6);
  assert.equal(await count(session('main')), 1);
  assert.equal(await count(session('retired')), 0);
  assert.equal(await text(pair('main', 'cedar')), '等待办理 1 · 办理中 1');
  assert.equal(await text(pair('cedar', 'main')), '等待办理');
  assert.equal(await text(pair('main', 'elm')), '回送中');
  assert.equal(await text(pair('elm', 'cedar')), '待回送');
  assert.equal(await text(pair('cedar', 'elm')), '待回送');
  assert.equal(await text(pair('main', 'main')), '待回送');
  const uncertain = await page.evaluate(() => [
    {state: 'running', workCallId: 'w', workQueueState: null},
    {state: 'running', workQueueState: null},
    {state: 'notifying', notificationCallId: 'n', notificationQueueState: null},
    {state: 'notifying', notificationCallId: 'n', notificationQueueState: 'queued'},
  ].map(row => LoomSessionRequestsGraph.phase(row).label));
  assert.deepEqual(uncertain, ['等待应答', '等待办理', '等待签收', '待回送']);
  assert.match(await route(wire('main', 'main')), / C /);
  const forward = await bounds(pair('main', 'cedar')), reverse = await bounds(pair('cedar', 'main'));
  assert.ok(Math.abs(forward.x - reverse.x) > (forward.w + reverse.w) / 2 ||
    Math.abs(forward.y - reverse.y) > (forward.h + reverse.h) / 2);
  await page.focus(pair('main', 'cedar'));
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => input.selectedPair), {from: 'main', to: 'cedar'});
  await page.evaluate(() => { input.requests.reverse(); graph.update(input); });
  assert.equal(await page.$eval(pair('main', 'cedar'), el => el === document.activeElement), true);

  const node = session('main');
  const original = await bounds(node), originalPath = await route(wire('main', 'cedar'));
  await page.mouse.move(original.x, original.y);
  await page.mouse.down();
  await page.mouse.move(original.x - 81, original.y + 57, {steps: 7});
  await page.mouse.up();
  await page.waitForFunction(() => window.positionsChanged);
  const moved = await bounds(node);
  assert.ok(between(moved.x, original.x - 81) && between(moved.y, original.y + 57));
  assert.notEqual(await route(wire('main', 'cedar')), originalPath);
  assert.equal(await page.evaluate(() => input.selectedSession), null, 'Dragging must not select a node');
  await page.focus(node);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => input.selectedSession), 'main');
  const keyboard = await bounds(node);
  assert.ok(between(keyboard.x, moved.x - 12));
  await load();
  assert.ok(await page.evaluate(() => window.positionsChanged));
  const restored = await bounds(node);
  assert.ok(between(restored.x, keyboard.x) && between(restored.y, keyboard.y));
  await page.evaluate(() => graph.resetLayout());
  await page.waitForFunction(() => !window.positionsChanged);
  await page.waitForFunction(x => Math.abs(document.querySelector('[data-session="main"]').getBoundingClientRect().x +
    document.querySelector('[data-session="main"]').offsetWidth / 2 - x) < 2, {}, original.x);

  const motion = () => page.$eval('.sr-graph-wire', el => getComputedStyle(el).animationName);
  assert.notEqual(await motion(), 'none');
  await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  assert.equal(await motion(), 'none');
  await page.evaluate(() => {
    input.requests = input.requests.map(row => ({...row, state: 'delivered'}));
    graph.update(input);
  });
  assert.equal(await count('.sr-graph-wire'), 0);
  assert.equal(await count('.sr-graph-node'), 3);
  await page.setViewport({width: 640, height: 600});
  await page.evaluate(() => {
    input.sessions = Array.from({length: 80}, (_, i) => 'name-' + i);
    graph.update(input);
  });
  await page.waitForFunction(() => document.querySelector('.sr-graph').scrollHeight > 1000);
  assert.equal(await count('.sr-graph-node'), 80);
  const fits = await page.$eval('.sr-graph', graph => graph.scrollWidth === graph.clientWidth);
  assert.ok(fits);
  await page.evaluate(() => graph.destroy());
  assert.equal(await count('.sr-graph'), 0);
  console.log('Live topology states, unique nodes, directed paths, drag and keyboard placement, restoration and reduced motion passed.');
} finally {
  await browser.close();
}
