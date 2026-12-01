// Run with the bundled Node and Chromium browser used by the offline diagram renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'runtime/mermaid/package.json'));
const puppeteer = require('puppeteer-core');
const executablePath = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  .filter(Boolean).flatMap(dir => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
    .map(filename => path.join(dir, filename))).find(filename => fs.existsSync(filename));
const browser = await puppeteer.launch({executablePath, headless: true, pipe: true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  await page.setContent(html);
  await page.addScriptTag({path: path.join(root, 'src/web/session-activity.js')});
  await page.evaluate(() => {
    document.getElementById('shell').hidden = false;
    document.getElementById('activityPage').hidden = false;
    const fixture = {latest: 3, rev: 1, connections: 0, failAt: null, detailReads: 0};
    window.fixture = fixture;
    const schedule = window.setTimeout.bind(window);
    fixture.periodicReads = 0;
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 7000) fixture.periodicReads++;
      return schedule(callback, delay, ...args);
    };
    const sessions = [{id: 'main', state: 'running', activity: {seq: 1, text: '<img data-injected>'}},
      {id: 'other', state: 'idle', activity: null}];
    fixture.send = (type, value) => {
      const bytes = new TextEncoder().encode('event: ' + type + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n');
      // Split framing and Unicode text across arbitrary network reads.
      for (let i = 0; i < bytes.length; i += 7) fixture.stream.enqueue(bytes.slice(i, i + 7));
    };
    fixture.notify = () => fixture.send('session', sessions[0]);
    fixture.idle = () => {sessions[0].state = 'idle'; fixture.notify();};
    const openOverview = async signal => {
      fixture.connections++;
      return new Response(new ReadableStream({start(controller) {
        fixture.stream = controller;
        fixture.send('snapshot', {sessions});
        signal.addEventListener('abort', () => {try {controller.close();} catch {}}, {once: true});
      }}));
    };
    const api = async endpoint => {
      const url = new URL(endpoint, 'https://fixture.invalid/');
      const id = url.searchParams.get('session');
      if (url.pathname.endsWith('/detail')) {
        fixture.detailReads++;
        return {text: '详情 ' + fixture.rev};
      }
      if (id === 'other') return new Promise(resolve => {fixture.release = () => resolve({items: [{seq: 99, title: '过期响应'}], nextBefore: null});});
      const before = Number(url.searchParams.get('before')) || fixture.latest + 1;
      if (before === fixture.failAt) throw Error('暂时不可用');
      const items = [];
      for (let seq = Math.min(before - 1, fixture.latest); seq >= 1 && items.length < 2; seq--) {
        items.push({seq, revision: fixture.legacy ? null : fixture.rev, title: seq === 8 && fixture.title || '活动 ' + seq,
          at: '2026-12-01T10:30:00.000+08:00', status: 'completed'});
      }
      const last = items.at(-1)?.seq;
      return {items, nextBefore: last > 1 ? last : null};
    };
    fixture.activity = LoomSessionActivity.create({api, openOverview, onUnauthorized() {throw Error('unexpected expiry');}});
    fixture.activity.show();
  });
  const titles = () => page.$$eval('.event-title', nodes => nodes.map(node => node.textContent));
  await page.waitForSelector('.event-title');
  assert.deepEqual(await titles(), ['活动 3', '活动 2']);
  assert.equal(await page.$('[data-injected]'), null);
  assert.equal(await page.$eval('#activitySessionId', n => n.hidden), false);

  await page.evaluate(() => {fixture.latest = 8; fixture.failAt = 7; fixture.notify();});
  await page.waitForSelector('#activityRetry:not([hidden])');
  assert.deepEqual(await titles(), ['活动 3', '活动 2']);
  await page.evaluate(() => {fixture.failAt = null; document.getElementById('activityRetry').click();});
  await page.waitForFunction(() => document.querySelectorAll('.event-title').length === 7);
  await page.click('#activityMore');
  await page.waitForFunction(() => document.querySelectorAll('.event-title').length === 8);
  assert.deepEqual(await titles(), Array.from({length: 8}, (_, i) => '活动 ' + (8-i)));

  await page.click('.activity-event summary');
  await page.waitForFunction(() => document.querySelector('details[open] .event-detail')?.textContent === '详情 1');
  await page.evaluate(() => {fixture.rev = 2; fixture.notify();});
  await page.waitForFunction(() => document.querySelector('details[open] .event-detail')?.textContent === '详情 2');
  assert.equal(await page.evaluate(() => fixture.detailReads), 2);
  await page.evaluate(() => fixture.stream.close());
  await page.waitForFunction(() => fixture.connections >= 2 && document.querySelector('#activityConnection').textContent === '实时更新');

  await page.click('[data-session="other"]');
  await page.waitForFunction(() => typeof fixture.release === 'function');
  await page.click('[data-session="main"]');
  await page.evaluate(() => fixture.release());
  await page.waitForFunction(() => document.querySelector('.event-title')?.textContent === '活动 8');
  assert.deepEqual(await titles(), ['活动 8', '活动 7']);
  await page.evaluate(() => {fixture.periodicReads = 0; fixture.legacy = true; fixture.title = '原始标题'; fixture.idle();});
  await page.waitForFunction(() => document.querySelector('.event-title')?.textContent === '原始标题');
  await page.evaluate(() => {fixture.title = '已更新的标题'; fixture.notify();});
  await page.waitForFunction(() => document.querySelector('.event-title')?.textContent === '已更新的标题');
  assert.equal(await page.evaluate(() => fixture.periodicReads), 0);
  await page.evaluate(() => {fixture.activity.hide(); fixture.latest = 180; fixture.activity.show();});
  await page.waitForFunction(() => document.querySelector('.event-title')?.textContent === '活动 180');
  assert.deepEqual(await titles(), ['活动 180', '活动 179']);
  await page.evaluate(() => fixture.activity.reset());
  assert.equal(await page.$$eval('#activitySessions > *, #activityTimeline > *', n => n.length), 0);
  await page.close();

  const shell = await browser.newPage();
  shell.on('pageerror', error => errors.push(error.message));
  await shell.setViewport({width: 1280, height: 760});
  await shell.setRequestInterception(true);
  const assets = new Map([['/', ['index.html', 'text/html']], ['/styles.css', ['styles.css', 'text/css']],
    ['/app.js', ['app.js', 'application/javascript']], ['/session-activity.js', ['session-activity.js', 'application/javascript']]]);
  const messages = Array.from({length: 64}, (_, i) => ({id: 'fixture-' + i, sequence: i + 1,
    role: i % 2 ? 'assistant' : 'user', text: '历史消息 ' + i, createdAt: '2026-12-01T10:30:00Z'}));
  let streamOpens = 0;
  shell.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    const asset = assets.get(pathname);
    if (asset) return request.respond({contentType: asset[1] + '; charset=utf-8', body: fs.readFileSync(path.join(root, 'src/web', asset[0]))});
    if (pathname === '/api/overview/events') {
      streamOpens++;
      return request.respond({contentType: 'text/event-stream', body: 'event: snapshot\ndata: {"sessions":[]}\n\n'});
    }
    const data = pathname === '/api/state' ? {messages, nextBefore: null, busy: false} :
      pathname === '/api/toolbar' ? {current: {model: 'fixture', effort: 'high'}} : undefined;
    return request.respond(data ? {contentType: 'application/json', body: JSON.stringify(data)} : {status: 404});
  });
  const origin = 'https://loom.fixture.test/';
  await shell.goto(origin);
  await shell.waitForFunction(() => document.querySelectorAll('#messageList > li').length === 64);
  await shell.type('#messageInput', '普通草稿');
  await shell.$eval('#messageScroll', node => {node.scrollTop = 350;});
  await shell.waitForSelector('#jumpButton:not([hidden])');
  const top = await shell.$eval('#messageScroll', node => node.scrollTop);
  assert.ok(top > 0);
  await shell.click('#navActivity');
  await shell.waitForSelector('#activityPage:not([hidden])');
  await shell.waitForFunction(() => document.querySelector('#activityListNotice').textContent === '暂无会话。');
  await shell.click('#navChat');
  await shell.waitForSelector('#chat:not([hidden])');
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);

  const desktopOpens = streamOpens;
  for (const [width, height] of [[390, 844], [932, 430]]) {
    await shell.setViewport({width, height, hasTouch: true, isMobile: true});
    await shell.goto(origin + '?width=' + width + '#activity');
    await shell.waitForFunction(() => !document.querySelector('#shell').hidden && location.hash === '#chat');
    assert.deepEqual(await shell.evaluate(() => [document.querySelector('#chat').hidden,
      document.querySelector('#activityPage').hidden, document.querySelector('#navActivity').getClientRects().length]),
    [false, true, 0]);
  }
  assert.equal(streamOpens, desktopOpens);
  assert.deepEqual(errors, []);
  console.log('Session activity streaming, selection, paging, details, chat drafts, scroll restoration and phone navigation passed.');
} finally {
  await browser.close();
}
