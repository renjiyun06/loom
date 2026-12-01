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

async function assertNoTooltips(page) {
  const tips = await page.$$eval('body [title]:not([title=""]), [role="tooltip"], svg title', nodes =>
    nodes.map(node => node.id || node.className || node.tagName));
  assert.deepEqual(tips, [], 'Unexpected hover tips');
}

async function assertNeutralChrome(page, selector) {
  const colors = await page.$$eval(selector, nodes => [...new Set(nodes.flatMap(node => {
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor, style.borderInlineEndColor];
  }))]);
  assert.ok(colors.length);
  for (const color of colors) {
    const channels = color.match(/[\d.]+/g)?.map(Number);
    assert.ok(channels && channels[0] === channels[1] && channels[1] === channels[2], color);
  }
}

async function assertComposerLayout(page) {
  const controls = ['toolbarModel', 'toolbarEffort', 'toolbarContext', 'toolbarWeekly', 'openSettings', 'newConversation'];
  const layout = await page.evaluate(ids => {
    const composer = document.getElementById('composer');
    const inputRect = document.getElementById('messageInput').getBoundingClientRect();
    const compactControls = ids.map(id => {
      const control = document.getElementById(id);
      const rect = control.getBoundingClientRect();
      return {id, inside: composer.contains(control), visible: rect.width > 0 && rect.height > 0,
        belowInput: rect.top >= inputRect.bottom - 1,
        inViewport: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
        reachable: control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))};
    });
    return {compactControls, width: document.documentElement.scrollWidth, viewport: innerWidth,
      scrollTop: document.getElementById('messageScroll').getBoundingClientRect().top};
  }, controls);
  assert.ok(layout.width <= layout.viewport, 'The shell overflows horizontally');
  assert.ok(layout.scrollTop <= 1, 'A chat header is taking space above the history');
  for (const control of layout.compactControls) {
    assert.ok(control.inside && control.visible && control.belowInput && control.inViewport, JSON.stringify(control));
    if (['openSettings', 'newConversation'].includes(control.id)) assert.ok(control.reachable, control.id);
  }
}

async function assertWhiteSurfaces(page) {
  const surfaces = await page.evaluate(() => {
    const selectors = ['body', '.entry', '.workspace-nav', '#messageScroll', '.chat-bottom', '.activity-directory', '.activity-inspector'];
    return selectors.map(selector => {
      let node = document.querySelector(selector);
      while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') node = node.parentElement;
      return [selector, node && getComputedStyle(node).backgroundColor];
    });
  });
  for (const [selector, color] of surfaces) assert.equal(color, 'rgb(255, 255, 255)', selector);
  const divider = await page.$eval('.workspace-nav', nav => {
    const style = getComputedStyle(nav);
    return [style.borderInlineEndWidth, style.borderInlineEndStyle, style.borderInlineEndColor];
  });
  assert.deepEqual(divider.slice(0, 2), ['1px', 'solid']);
  assert.notEqual(divider[2], 'rgb(255, 255, 255)');
  assert.equal(await page.$eval('#chat', chat => getComputedStyle(chat).borderInlineStartWidth), '0px');
}

async function assertUsage(page, expected) {
  const usage = await page.$$eval('#composer #toolbarContext, #composer #toolbarWeekly', nodes => nodes.map(node => node.innerText));
  assert.deepEqual(usage, expected);
  const footer = await page.$eval('.composer-session', node => node.innerText);
  assert.match(footer, /上下文占用/);
  assert.match(footer, /本周剩余/);
  assert.doesNotMatch(footer, /[·•]/);
}

async function assertModelStatus(page, label, fastEnabled) {
  const status = await page.$eval('.composer-model', group => {
    const fast = group.querySelector('#toolbarFast');
    const visible = group.cloneNode(true);
    visible.querySelectorAll('.sr-only, [hidden]').forEach(node => node.remove());
    const usage = document.querySelector('.composer-usage');
    const modelRect = group.getBoundingClientRect();
    const usageRect = usage.getBoundingClientRect();
    const stacked = usageRect.top >= modelRect.bottom;
    const innerGaps = [group, usage].map(node => parseFloat(getComputedStyle(node)[stacked ? 'rowGap' : 'columnGap']));
    return {
      text: visible.textContent.trim().replace(/\s+/g, ' '),
      fastVisible: fast.getClientRects().length > 0,
      weights: [...group.querySelectorAll('[id]')].map(node => getComputedStyle(node).fontWeight),
      assistiveLabels: [...group.querySelectorAll('.sr-only')].map(node => node.textContent.trim()),
      groupGap: stacked ? usageRect.top - modelRect.bottom : usageRect.left - modelRect.right,
      innerGap: Math.max(...innerGaps),
    };
  });
  assert.equal(status.text, [label, 'Ultra', ...(fastEnabled ? ['Fast'] : [])].join(' '));
  assert.equal(status.fastVisible, fastEnabled);
  assert.ok(status.weights.every(weight => weight === '400'), JSON.stringify(status.weights));
  assert.deepEqual(status.assistiveLabels, ['模型', '思考强度']);
  assert.ok(status.groupGap > status.innerGap, JSON.stringify(status));
}

const browser = await puppeteer.launch({executablePath, headless: true, pipe: true});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width: 1280, height: 760});
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  await page.setContent(html);
  await page.addStyleTag({path: path.join(root, 'src/web/styles.css')});
  await page.$eval('#shell', shell => {shell.hidden = false;});
  assert.equal(await page.$eval('#toolbarFast', fast => fast.getClientRects().length), 0,
    'Fast must be absent before the first toolbar response');
  await page.addScriptTag({path: path.join(root, 'src/web/session-activity.js')});
  await page.evaluate(() => {
    document.getElementById('shell').hidden = false;
    document.getElementById('chat').hidden = true;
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
  await assertNoTooltips(page);
  await assertNeutralChrome(page, '.activity-session, .session-state, .event-status');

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
    ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
    ['/app.js', ['app.js', 'application/javascript']], ['/session-activity.js', ['session-activity.js', 'application/javascript']],
    ['/call-queue.js', ['call-queue.js', 'application/javascript']]]);
  const messages = Array.from({length: 64}, (_, i) => ({id: 'fixture-' + i, sequence: i + 1,
    role: i % 2 ? 'assistant' : 'user', text: '历史消息 ' + i, createdAt: '2026-12-01T10:30:00Z'}));
  const current = {model: 'gpt-6.2-astra', effort: 'ultra', fast: true};
  const model = {id: current.model, label: 'GPT-6.2-Astra', efforts: ['ultra'], fast: true};
  let usage = {contextPercent: 37, weeklyPercent: 18};
  let streamOpens = 0;
  let contextResets = 0;
  const a = {id: 'a', title: '回复语音消息', source: '主对话', selector: 'replyTo:usingContext:', summary: '整理会议记录'};
  const b = {id: 'b', title: '拟定邮件回复', source: '邮件', selector: 'replyToMail:usingContext:', summary: '<img data-queue-test>'};
  const c = {id: 'c', title: '核对交付时间', source: '主对话', selector: 'replyTo:usingContext:', summary: '先查交付时间', kind: 'priority'};
  const input = {id: 'input', title: '回复用户消息', summary: '确认草稿', kind: 'pendingInput'};
  const blankQueue = {current: null, waiting: []};
  let queue = {current: a, waiting: [b], next: input, suspended: input, pendingInputs: [input]};
  let queueReads = 0;
  shell.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    const asset = assets.get(pathname);
    if (asset) return request.respond({contentType: asset[1] + '; charset=utf-8', body: fs.readFileSync(path.join(root, 'src/web', asset[0]))});
    if (pathname === '/api/call-queue') {
      queueReads++;
      return request.respond(queue ? {contentType: 'application/json', body: JSON.stringify(queue)} : {status: 503});
    }
    if (pathname === '/api/overview/events') {
      streamOpens++;
      return request.respond({contentType: 'text/event-stream', body: 'event: snapshot\ndata: {"sessions":[]}\n\n'});
    }
    if (pathname === '/api/new-conversation' && request.method() === 'POST') {
      contextResets++;
      return request.respond({contentType: 'application/json', body: JSON.stringify({current, modelLabel: model.label, ...usage})});
    }
    if (pathname === '/api/settings' && request.method() === 'POST') current.fast = JSON.parse(request.postData()).fast;
    const data = pathname === '/api/state' ? {messages, nextBefore: null, busy: false} :
      pathname === '/api/toolbar' ? {current, modelLabel: model.label, ...usage} :
      pathname === '/api/settings' ? {current, threadId: 'fixture-thread', models: [model]} : undefined;
    return request.respond(data ? {contentType: 'application/json', body: JSON.stringify(data)} : {status: 404});
  });
  const origin = 'https://loom.fixture.test/';
  await shell.goto(origin);
  await shell.waitForFunction(() => document.querySelectorAll('#messageList > li').length === 64);
  await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
  assert.ok(await shell.$('::-p-aria(主会话[role="link"])'));
  assert.ok(await shell.$('::-p-aria(会话活动[role="link"])'));
  const rail = await shell.$eval('.workspace-nav', nav => ({width: nav.getBoundingClientRect().width, text: nav.innerText.trim(),
    logo: nav.querySelector('img')?.naturalWidth,
    icons: [...nav.querySelectorAll('a')].map(link => link.querySelector('svg')?.getBoundingClientRect().width)}));
  assert.ok(rail.width > 0 && rail.width <= 64, JSON.stringify(rail));
  assert.equal(rail.text, '');
  assert.ok(rail.logo > 0);
  assert.ok(rail.icons.length === 2 && rail.icons.every(width => width > 0));
  const logoFilters = await shell.$$eval('.app-logo', logos => logos.flatMap(logo => {
    const filters = [];
    for (let node = logo; node; node = node.parentElement) filters.push(getComputedStyle(node).filter);
    return filters;
  }));
  assert.ok(logoFilters.every(filter => filter === 'none'), 'The original logo should render in color');
  await assertWhiteSurfaces(shell);
  assert.deepEqual(await shell.$$eval('#toolbarContext, #toolbarWeekly', nodes => nodes.map(node => node.id)),
    ['toolbarContext', 'toolbarWeekly']);
  await assertUsage(shell, ['37%', '82%']);
  const pointSeparators = await shell.$$eval('.composer-session *', nodes => nodes.flatMap(node =>
    ['::before', '::after'].map(side => getComputedStyle(node, side)).filter(style =>
      style.content.includes('·') || style.content.includes('•') ||
      (style.content === '""' && style.width === style.height && parseFloat(style.width) > 0 && parseFloat(style.width) <= 4)
    ).map(() => node.className || node.tagName)));
  assert.deepEqual(pointSeparators, [], 'Model information should use spacing rather than dot separators');
  await shell.hover('#navActivity');
  await assertNeutralChrome(shell, '.workspace-nav, .workspace-link, #composer, #openSettings, #newConversation');
  await assertNoTooltips(shell);
  await assertComposerLayout(shell);
  await assertModelStatus(shell, model.label, true);
  assert.ok(await shell.$('::-p-aria(重置模型上下文[role="button"])'));
  await shell.click('#openSettings');
  await shell.waitForFunction(() => document.querySelector('#settingsDialog').open && document.querySelector('#settingsFast').checked);
  assert.equal(await shell.$eval('#settingsModel', n => n.value), current.model);
  await shell.click('#settingsFast');
  await shell.click('#saveSettings');
  await shell.waitForFunction(() => !document.querySelector('#settingsDialog').open && document.querySelector('#toolbarFast').hidden);
  assert.equal(current.fast, false);
  await assertModelStatus(shell, model.label, false);
  await assertUsage(shell, ['37%', '82%']);
  await shell.type('#messageInput', '普通草稿');
  await Promise.all([
    shell.waitForResponse(response => new URL(response.url()).pathname === '/api/new-conversation'),
    shell.click('#newConversation'),
  ]);
  await shell.waitForFunction(() => !document.querySelector('#newConversation').disabled);
  assert.equal(contextResets, 1);
  assert.equal(await shell.$eval('#messageInput', n => n.value), '普通草稿');
  await shell.$eval('#messageScroll', node => {node.scrollTop = 350;});
  await shell.waitForSelector('#jumpButton:not([hidden])');
  const top = await shell.$eval('#messageScroll', node => node.scrollTop);
  assert.ok(top > 0);
  const queueRows = () => shell.$$eval('#queueCalls > li', rows => rows.map(row => row.dataset.id));
  const queueCaptions = () => shell.$$eval('#queueHeadlines .queue-caption', nodes => nodes.map(n => n.textContent));
  const rowLabels = () => shell.$$eval('#queueCalls .queue-row-state', nodes => nodes.map(n => n.textContent));
  const waitQueueTitle = label => shell.waitForFunction(text =>
    document.querySelector('#callQueue').getClientRects().length > 0 &&
    document.querySelector('#queueHeadlines').innerText.includes(text), {}, label);
  const waitQueueHidden = () => shell.waitForFunction(() => document.querySelector('#callQueue').getClientRects().length === 0);
  await waitQueueTitle('拟定邮件回复');
  assert.deepEqual(await queueCaptions(), ['当前', '队首']);
  assert.equal(await shell.$eval('#queueCount', n => n.textContent), '等待 1 项');
  await shell.focus('#queueToggle');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector('#queuePanel:not([hidden])');
  assert.deepEqual(await queueRows(), ['a', 'b']);
  assert.ok(!(await shell.$eval('#callQueue', n => n.innerText)).includes(input.title));
  const mailSummary = '#queueCalls [data-id="b"] summary';
  await shell.click(mailSummary);
  assert.equal(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open), true);
  assert.match(await shell.$eval('#queueCalls [data-id="b"] dl', node => node.innerText), /replyToMail:usingContext:/);
  assert.equal(await shell.$('[data-queue-test]'), null);
  queue = {current: a, waiting: [c, b]};
  await waitQueueTitle(c.title);
  assert.deepEqual(await queueRows(), ['a', 'c', 'b']);
  assert.deepEqual(await rowLabels(), ['当前', '等待 1', '等待 2']);
  queue = {current: c, waiting: [b], suspended: a, next: a};
  await waitQueueTitle(b.title);
  assert.deepEqual(await queueCaptions(), ['当前', '队首']);
  assert.deepEqual(await queueRows(), ['c', 'b']);
  assert.deepEqual(await rowLabels(), ['当前', '等待 1']);
  assert.ok(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open));
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);
  assert.equal(await shell.$eval('#queueCount', n => n.textContent), '等待 1 项');
  queue = {current: null, waiting: [a]};
  await waitQueueTitle(a.title);
  assert.deepEqual(await queueCaptions(), ['队首']);
  assert.deepEqual(await queueRows(), ['a']);
  assert.deepEqual(await rowLabels(), ['等待 1']);

  queue = {current: c, waiting: []};
  await waitQueueTitle(c.title);
  assert.deepEqual(await queueCaptions(), ['当前']);
  assert.deepEqual(await queueRows(), [c.id]);
  assert.equal(await shell.$eval('#queueCount', n => n.hidden), true);
  await shell.click('#queueToggle');
  const busyHistoryHeight = await shell.$eval('#messageScroll', n => n.clientHeight);
  queue = {...blankQueue, next: input, suspended: c, pendingInputs: [input]};
  await waitQueueHidden();
  assert.ok(await shell.$eval('#messageScroll', n => n.clientHeight) > busyHistoryHeight,
    'Finishing the last call should return the queue strip’s space to chat history');
  queue = {...blankQueue, current: b};
  await waitQueueTitle(b.title);
  assert.equal(await shell.$eval('#queueToggle', n => n.disabled), false);

  queue = null;
  await waitQueueHidden();
  assert.equal(await shell.$eval('#queuePanel', n => n.hidden), true);
  queue = blankQueue;
  await shell.click('#navActivity');
  await shell.waitForSelector('#activityPage:not([hidden])');
  assert.equal(await shell.$eval('#navActivity', n => n.getAttribute('aria-current')), 'page');
  await shell.waitForFunction(() => document.querySelector('#activityListNotice').textContent === '暂无会话。');
  await shell.click('#navChat');
  await shell.waitForSelector('#chat:not([hidden])');
  await waitQueueHidden();
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);

  const desktopOpens = streamOpens;
  const many = Array.from({length: 20}, (_, i) => ({...b, id: 'queued-' + i, summary: '邮件主题 ' + i}));
  queue = {current: a, waiting: many};
  for (const [width, height, fast, contextPercent, weeklyPercent, expected] of [
    [320, 640, true, 0, 100, ['0%', '0%']],
    [390, 844, false, null, null, ['—', '—']],
    [932, 430, undefined, 100, 0, ['100%', '100%']],
  ]) {
    current.fast = fast;
    usage = {contextPercent, weeklyPercent};
    if (width === 390) model.label = 'Fixture Model / Long Display Name';
    await shell.setViewport({width, height, hasTouch: true, isMobile: true});
    await shell.goto(origin + '?width=' + width + '#activity');
    await shell.waitForFunction(() => !document.querySelector('#shell').hidden && location.hash === '#chat');
    await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
    await waitQueueTitle(many[0].summary);
    await shell.click('#queueToggle');
    assert.equal(await shell.$eval('#queuePanel', p => p.scrollHeight > p.clientHeight), true);
    assert.equal(await shell.$eval('#queueToggle', b => b.getBoundingClientRect().bottom <=
      document.querySelector('#composer').getBoundingClientRect().top), true);
    assert.equal(await shell.$eval('#queueToggle', b => b.clientWidth >= b.scrollWidth), true);
    assert.deepEqual(await shell.evaluate(() => [document.querySelector('#chat').hidden,
      document.querySelector('#activityPage').hidden, document.querySelector('#navActivity').getClientRects().length]),
    [false, true, 0]);
    await assertComposerLayout(shell);
    await assertUsage(shell, expected);
    await assertModelStatus(shell, model.label, fast === true);
    await assertNoTooltips(shell);
  }
  assert.equal(streamOpens, desktopOpens);
  assert.ok(queueReads >= 6);
  assert.deepEqual(errors, []);
  console.log('Session activity, main call queue, composer controls, chat reading position and phone layouts passed.');
} finally {
  await browser.close();
}
