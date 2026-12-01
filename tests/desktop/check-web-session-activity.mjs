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

async function assertActivityPreviewRevisions(page) {
  await page.click('#chatActivityToggle');
  const preview = '#chatActivitySummary .chat-activity-current';
  const rolls = await page.evaluateHandle(() => {
    const counter = {count: 0};
    counter.observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node.classList?.contains('chat-activity-outgoing')) counter.count++;
      }
    });
    counter.observer.observe(document.getElementById('chatActivitySummary'), {childList: true});
    return counter;
  });
  for (const [seq, kind, title] of [[1000, 'reasoning', '思考'], [1001, 'tool', 'runtime_eval']]) {
    const start = {seq, revision: seq, kind, title, status: 'running'};
    const before = await rolls.evaluate(counter => counter.count);
    await page.evaluate(item => activityFeed.send(item), start);
    await page.waitForFunction((selector, title) => {
      const node = document.querySelector(selector);
      return node.querySelector('.chat-summary-title')?.textContent === title && !!node.querySelector('[data-state="running"]');
    }, {}, preview, title);
    assert.equal(await rolls.evaluate(counter => counter.count), before + 1, 'A distinct live activity should roll in once');
    const current = await page.$(preview);
    await page.evaluate(item => activityFeed.send(item), {...start, revision: seq + 1, status: 'completed', durationMs: 123});
    await page.waitForFunction(selector =>
      document.querySelector(selector + ' .chat-summary-duration')?.textContent === '0.123 秒', {}, preview);
    assert.ok(await current.evaluate(node => node.isConnected && node.classList.contains('chat-activity-current')),
      'The running preview should show its own completion in place');
    assert.equal(await rolls.evaluate(counter => counter.count), before + 1, 'A revision must not start a second roll');
    await current.dispose();
  }
  await rolls.evaluate(counter => counter.observer.disconnect());
  await rolls.dispose();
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

async function assertComposerLayout(page, phone = false) {
  const controls = ['toolbarModel', 'toolbarEffort', 'toolbarContext', 'toolbarWeekly', 'openSettings', 'newConversation'];
  const layout = await page.evaluate(ids => {
    const composer = document.getElementById('composer');
    const header = document.getElementById('phoneChatHeader');
    const inputRect = document.getElementById('messageInput').getBoundingClientRect();
    const scroll = document.getElementById('messageScroll').getBoundingClientRect();
    const activity = document.getElementById('chatActivityToggle').getBoundingClientRect();
    const compactControls = ids.map(id => {
      const control = document.getElementById(id);
      const rect = control.getBoundingClientRect();
      return {id, inside: composer.contains(control), inHeader: header.contains(control),
        aboveHistory: rect.bottom <= scroll.top + 1, visible: rect.width > 0 && rect.height > 0,
        belowInput: rect.top >= inputRect.bottom - 1,
        inViewport: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
        reachable: control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))};
    });
    const logo = header.querySelector('img');
    return {compactControls, width: document.documentElement.scrollWidth, viewport: innerWidth, scrollTop: scroll.top,
      activityTop: activity.top, activityBottom: activity.bottom,
      headerHeight: header.getBoundingClientRect().height, logo: logo?.naturalWidth && logo.getBoundingClientRect().width,
      bottomActions: ['sendButton', 'attachButton'].every(id => composer.contains(document.getElementById(id)))};
  }, controls);
  assert.ok(layout.width <= layout.viewport, 'The shell overflows horizontally');
  assert.ok(layout.bottomActions);
  if (phone) {
    assert.ok(layout.logo > 0 && layout.headerHeight > 0 && layout.headerHeight <= 112, JSON.stringify(layout));
    assert.ok(layout.activityTop >= layout.headerHeight - 1 && layout.activityBottom <= layout.scrollTop + 1,
      'Mobile activity should sit between the header and chat history: ' + JSON.stringify(layout));
  } else {
    assert.ok(layout.headerHeight === 0 && layout.scrollTop <= 1, 'Desktop chat history starts at the top');
  }
  for (const control of layout.compactControls) {
    assert.ok(control.visible && control.inViewport, JSON.stringify(control));
    if (phone) assert.ok(control.inHeader && control.aboveHistory && !control.inside, JSON.stringify(control));
    else assert.ok(control.inside && control.belowInput && !control.inHeader, JSON.stringify(control));
    if (['openSettings', 'newConversation'].includes(control.id)) assert.ok(control.reachable, control.id);
  }
}

async function assertWhiteSurfaces(page) {
  const surfaces = await page.evaluate(() => {
    const selectors = ['body', '.entry', '.workspace-nav', '#messageScroll', '.chat-bottom', '#chatActivityRail',
      '#chatActivityToggle', '#chatActivityPanel', '.activity-page', '.activity-workspace'];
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

async function assertActivityScrollContained(page) {
  const layout = await page.evaluate(() => {
    const root = document.scrollingElement;
    const transcript = document.querySelector('#chatActivityPanel .activity-transcript');
    const panel = document.getElementById('chatActivityPanel');
    const rail = document.getElementById('chatActivityRail');
    const history = document.getElementById('messageScroll');
    const previous = transcript.scrollTop;
    const historyTop = history.scrollTop;
    transcript.scrollTop = previous > 60 ? previous - 60 : previous + 60;
    const movement = Math.abs(previous - transcript.scrollTop);
    window.scrollTo(0, root.scrollHeight);
    const result = {rootHeight: root.scrollHeight, viewportHeight: root.clientHeight, rootTop: root.scrollTop,
      movement, panelTop: panel.scrollTop, railTop: rail.scrollTop, chatMovement: history.scrollTop - historyTop,
      overshoot: panel.getBoundingClientRect().bottom - innerHeight,
      scrollStyle: getComputedStyle(transcript).overflowY};
    transcript.scrollTop = previous;
    return result;
  });
  assert.ok(layout.rootHeight <= layout.viewportHeight + 1 && layout.overshoot <= 1,
    'Expanded activity must fit the viewport: ' + JSON.stringify(layout));
  assert.deepEqual([layout.rootTop, layout.panelTop, layout.railTop, layout.chatMovement], [0, 0, 0, 0]);
  assert.ok(layout.movement >= 59 && ['auto', 'scroll'].includes(layout.scrollStyle),
    'Only the activity transcript should scroll: ' + JSON.stringify(layout));
}

async function assertSingleLineActivities(page, longTool) {
  const layout = await page.$eval('#chatActivityPanel .activity-transcript', (transcript, tool) => {
    const rows = [...transcript.querySelectorAll('.chat-summary-row')];
    const overflow = [document.scrollingElement, transcript, ...rows].find(node => node.scrollWidth > node.clientWidth + 1);
    const badRows = rows.filter(row => {
      const cells = [row.querySelector('.activity-icon'), row.querySelector('.chat-summary-title'),
        ...row.querySelectorAll('.chat-summary-status:not(.sr-only), .chat-summary-duration:not([hidden])')];
      if (cells.some(cell => !cell)) return true;
      const boxes = cells.map(node => node.getBoundingClientRect());
      const bounds = row.getBoundingClientRect();
      const sameLine = Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom));
      return !sameLine || boxes.some((box, i) => !box.width || !box.height || box.left < bounds.left - 1 ||
        box.right > bounds.right + 1 || (i && box.left < boxes[i - 1].right - 1));
    }).map(row => row.closest('li').dataset.seq);
    const row = transcript.querySelector(`li[data-seq="${tool.seq}"] .chat-summary-row`);
    const title = row.querySelector('.chat-summary-title');
    const duration = row.querySelector('.chat-summary-duration');
    const range = document.createRange();
    range.selectNodeContents(duration);
    const rects = [...range.getClientRects()];
    const box = duration.getBoundingClientRect();
    return {overflow: overflow?.tagName, badRows, title: title.textContent, ellipsis: getComputedStyle(title).textOverflow,
      titleClipped: title.scrollWidth > title.clientWidth && getComputedStyle(title).overflowX === 'hidden',
      duration: duration.innerText, durationFits: rects.length === 1 && rects[0].width > 0 &&
        rects[0].left >= box.left - 1 && rects[0].right <= box.right + 1,
      hasTime: !!transcript.querySelector('time') || /\d{1,2}:\d{2}/.test(transcript.innerText)};
  }, longTool);
  assert.equal(layout.overflow, undefined, 'Activity rows, transcript and viewport must fit horizontally');
  assert.deepEqual(layout.badRows, [], 'Every activity should keep its icon, title and metadata together on one line');
  assert.equal(layout.title, longTool.title);
  assert.equal(layout.ellipsis, 'ellipsis');
  assert.ok(layout.titleClipped, 'The long tool name should use the space left by the metadata');
  assert.equal(layout.duration, '1.2 秒');
  assert.ok(layout.durationFits, 'The duration beside a clipped tool name must remain fully visible');
  assert.equal(layout.hasTime, false, 'Chat activity should omit wall-clock timestamps');
}

async function assertCompactRail(page) {
  const headers = await page.evaluate(() => {
    const rail = document.getElementById('chatActivityRail');
    const activity = document.getElementById('chatActivityToggle');
    const queue = document.getElementById('queueToggle');
    return {inside: rail.contains(queue) && rail.contains(activity), gap: queue.getBoundingClientRect().top - activity.getBoundingClientRect().bottom,
      expanded: [activity, queue].map(node => node.getAttribute('aria-expanded'))};
  });
  assert.ok(headers.inside && Math.abs(headers.gap) <= 3, 'Place both compact headers together at the top: ' + JSON.stringify(headers));
  assert.deepEqual(headers.expanded, ['false', 'false']);
}

async function assertPhoneMessagesReachable(page) {
  const history = '#messageScroll';
  const target = await page.$eval(history, scroll => {
    const viewport = scroll.getBoundingClientRect();
    const panelsEnd = Math.max(...['chatActivityPanel', 'queuePanel'].map(id =>
      document.getElementById(id).getBoundingClientRect().bottom));
    const available = viewport.bottom - Math.max(viewport.top, panelsEnd);
    for (const message of scroll.querySelectorAll('.message-body')) {
      const rect = message.getBoundingClientRect();
      const top = Math.max(rect.top, panelsEnd, viewport.top);
      const bottom = Math.min(rect.bottom, viewport.bottom);
      if (bottom - top < 8) continue;
      const x = (rect.left + rect.right) / 2, y = (top + bottom) / 2;
      if (message.contains(document.elementFromPoint(x, y))) return {x, y, available, scrollTop: scroll.scrollTop};
    }
    return {available};
  });
  assert.ok(target.available >= 32 && Number.isFinite(target.x),
    'Opening both phone panes should leave message text readable and reachable: ' + JSON.stringify(target));
  await page.mouse.move(target.x, target.y);
  await page.mouse.wheel({deltaY: target.scrollTop > 32 ? -64 : 64});
  await page.waitForFunction(previous => Math.abs(document.getElementById('messageScroll').scrollTop - previous) > 8, {}, target.scrollTop);
}

async function assertUsage(page, expected) {
  const usage = await page.$$eval('#toolbarContext, #toolbarWeekly', nodes => nodes.map(node => node.innerText));
  assert.deepEqual(usage, expected);
  const footer = await page.$eval('.composer-session', node => node.innerText);
  assert.match(footer, /上下文占用/);
  assert.match(footer, /本周剩余/);
  assert.doesNotMatch(footer, /[·•]/);
}

async function assertModelStatus(page, label, fastEnabled, phone = false) {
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
  if (!phone) assert.ok(status.groupGap > status.innerGap, JSON.stringify(status));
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
    document.getElementById('entry').hidden = true;
    document.getElementById('shell').hidden = false;
    document.getElementById('chat').hidden = true;
    document.getElementById('activityPage').hidden = false;
    document.getElementById('navChat').removeAttribute('aria-current');
    document.getElementById('navActivity').setAttribute('aria-current', 'page');
    const fixture = {latest: 4, rev: 1, connections: 0, failAt: null, detailReads: 0, historyReads: []};
    window.fixture = fixture;
    const sessions = [
      {id: 'main', state: 'running', model: 'gpt-6.2-astra', modelLabel: 'GPT-6.2-Astra', effort: 'ultra', fast: true, contextPercent: 37,
        recent: [{seq: 2, text: '调用工具 runtime_eval', kind: 'tool', tool: 'runtime_eval'},
          {seq: 3, text: '<img data-injected>', kind: 'file'}, {seq: 4, text: '完成摘要', kind: 'response'}]},
      {id: 'github-trending', state: 'idle', model: 'gpt-6.2-sol', modelLabel: 'GPT-6.2-Sol', effort: 'medium', fast: false, contextPercent: 0,
        recent: [{seq: 1, text: '今日榜单已推送', kind: 'response'}]},
      {id: 'empty', state: 'unbound', recent: []},
    ];
    fixture.send = (type, value) => {
      const bytes = new TextEncoder().encode('event: ' + type + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n');
      // Split both SSE framing and multibyte text across arbitrary network reads.
      for (let i = 0; i < bytes.length; i += 7) fixture.stream.enqueue(bytes.slice(i, i + 7));
    };
    fixture.notify = (index = 0) => {
      const session = sessions[index];
      session.activity = session.recent.at(-1) || null;
      fixture.send('session', session);
    };
    fixture.update = (index, recent) => {sessions[index].recent = recent; fixture.notify(index);};
    fixture.setEffort = (index, effort) => {sessions[index].effort = effort; fixture.notify(index);};
    fixture.setContext = (index, value) => {sessions[index].contextPercent = value; fixture.notify(index);};
    fixture.addSession = (id, fields = {}) => {
      sessions.push({id, state: 'idle', recent: [], ...fields});
      fixture.notify(sessions.length - 1);
    };
    const openOverview = async signal => {
      fixture.connections++;
      return new Response(new ReadableStream({start(controller) {
        fixture.stream = controller;
        fixture.send('snapshot', {sessions});
        signal.addEventListener('abort', () => {try {controller.close();} catch {}}, {once: true});
      }}));
    };
    const titles = ['整理附件', '调用工具 runtime_eval', '读取附件', '回复摘要'];
    const api = async endpoint => {
      const url = new URL(endpoint, 'https://fixture.invalid/');
      const id = url.searchParams.get('session');
      if (url.pathname.endsWith('/detail')) {
        fixture.detailReads++;
        return {text: '详情 ' + fixture.rev};
      }
      fixture.historyReads.push(id);
      if (id === 'worker-08' && fixture.delayHistory) {
        await new Promise(resolve => {fixture.releaseDelayedHistory = resolve;});
      }
      if (id === 'empty') return new Promise(resolve => {
        fixture.release = () => resolve({items: [{seq: 99, title: '过期响应'}], nextBefore: null});
      });
      if (id === 'github-trending') return {items: [{seq: 1, role: 'response', type: 'agentMessage', phase: 'final_answer',
        title: '榜单已生成', text: '已收录 3 个项目。'}], nextBefore: null};
      const before = Number(url.searchParams.get('before')) || fixture.latest + 1;
      if (before === fixture.failAt) throw Error('暂时不可用');
      const items = [];
      for (let seq = Math.min(before - 1, fixture.latest); seq >= 1 && items.length < 3; seq--) {
        const role = seq === 1 ? 'request' : seq === 4 ? 'response' : 'activity';
        const type = seq === 2 || seq === 8 ? 'dynamicToolCall' : seq === 1 ? 'loomActivity' : 'agentMessage';
        items.push({seq, role, type, tool: type === 'dynamicToolCall' ? 'runtime_eval' : null,
          phase: seq === 4 ? 'final_answer' : null, callId: 'attachment-call',
          revision: fixture.legacy ? null : fixture.rev, title: seq === 8 && fixture.title || titles[seq-1] || '活动 ' + seq,
          text: seq === 4 ? '附件里有两项待确认。请核对报价表的交付日期，以及采购清单的最后一次修订。'
            : seq === 1 ? '请整理今天收到的两份采购附件，并标出需要再次确认的日期。' : '',
          at: '2026-12-01T10:30:00.000+08:00', status: 'completed'});
      }
      const last = items.at(-1)?.seq;
      return {items, nextBefore: last > 1 ? last : null};
    };
    fixture.activity = LoomSessionActivity.create({api, openOverview, onUnauthorized() {throw Error('unexpected expiry');}});
    fixture.activity.show();
  });
  const main = '.activity-card[data-session="main"]';
  const github = '.activity-card[data-session="github-trending"]';
  const empty = '.activity-card[data-session="empty"]';
  const toggle = card => page.click(card + ' .activity-card-toggle');
  const titles = (card = main) => page.$$eval(card + ' .event-title', nodes => nodes.map(node => node.textContent));
  const preview = card => page.$$eval(card + ' .preview-text', nodes => nodes.map(node => node.textContent));
  const waitPreview = (card, text) => page.waitForFunction((selector, text) =>
    [...document.querySelectorAll(selector + ' .preview-text')].some(node => node.textContent === text), {}, card, text);
  const waitTitles = (card, expected) => page.waitForFunction((selector, titles) =>
    JSON.stringify([...document.querySelectorAll(selector + ' .event-title')].map(node => node.textContent)) === JSON.stringify(titles),
  {}, card, expected);
  await waitPreview(main, '完成摘要');
  assert.deepEqual(await preview(main), ['调用工具 runtime_eval', '<img data-injected>', '完成摘要']);
  assert.deepEqual(await preview(github), ['今日榜单已推送']);
  assert.equal(await page.$('[data-injected]'), null);
  assert.deepEqual(await page.evaluate(() => fixture.historyReads), []);
  assert.equal(await page.$$eval('.activity-card-toggle[aria-expanded="false"]', nodes => nodes.length), 3);
  assert.equal(await page.$eval(empty + ' .session-state', node => node.textContent), '未绑定');
  assert.equal(await page.$('#activityPage :is(textarea, input, [contenteditable="true"])'), null);
  await assertNoTooltips(page);
  await assertNeutralChrome(page, '.activity-card');
  const settingsText = card => page.$eval(card + ' .activity-card-toggle', toggle =>
    ['.session-model', '.session-effort', '.session-fast'].map(selector => {
      const node = toggle.querySelector(selector);
      return node?.getClientRects().length ? node.innerText : '';
    }));
  assert.deepEqual(await settingsText(main), ['GPT-6.2-Astra', '思考 Ultra', 'Fast']);
  assert.deepEqual(await settingsText(github), ['GPT-6.2-Sol', '思考 Medium', '']);
  assert.deepEqual(await settingsText(empty), ['', '', '']);
  const contextText = card => page.$eval(card + ' .session-context', node => node.innerText);
  assert.equal(await contextText(main), '上下文 37%');
  assert.equal(await contextText(github), '上下文 0%');
  assert.equal(await contextText(empty), '上下文 —');
  assert.doesNotMatch(await page.$eval('#activitySessions', node => node.innerText), /本周|周用量|周额度/);
  assert.equal(await page.$eval(main + ' .session-name', node => node.textContent), 'main');
  const type = await page.$eval(main, card =>
    ['name', 'context', 'context-value', 'model', 'effort', 'fast'].map(field => {
      const style = getComputedStyle(card.querySelector('.session-' + field));
      return [style.fontWeight, style.fontSize];
    }));
  assert.deepEqual(type.map(([weight]) => weight), ['550', '400', '400', '400', '400', '400']);
  assert.equal(new Set(type.map(([, size]) => size)).size, 1);
  const iconNames = selector => page.$$eval(selector + ' .activity-icon', icons => icons.map(icon => {
    const svg = icon.querySelector('svg');
    return svg && svg.getBoundingClientRect().width > 0 ? icon.dataset.icon : null;
  }));
  assert.deepEqual(await iconNames(main + ' .activity-preview'), ['runtime', 'file', 'response']);
  const indicator = await page.$$eval(main + ' .session-state, ' + github + ' .session-state', nodes => nodes.map(node => {
    const box = node.getBoundingClientRect();
    const label = node.parentElement.querySelector('.session-name').getBoundingClientRect();
    const sr = node.querySelector('.sr-only');
    const dot = getComputedStyle(node, '::before').backgroundColor;
    return {before: box.right <= label.left + 1, height: box.height, width: box.width, color: dot,
      label: sr?.textContent, hiddenLabel: sr && sr.getBoundingClientRect().width <= 1};
  }));
  assert.deepEqual(indicator.map(item => item.label), ['运行中', '空闲']);
  assert.ok(indicator.every(item => item.before && item.hiddenLabel && item.width <= 14 && item.height <= 16), JSON.stringify(indicator));
  const [red, green, blue] = (indicator[0].color || '').match(/\d+/g)?.map(Number) || [];
  assert.ok(green > red && green > blue, 'Running indicator should be green: ' + JSON.stringify(indicator[0]));
  assert.notEqual(indicator[0].color, indicator[1].color);
  const visiblePageHeading = () => page.$eval('#activityPage', node => {
    const header = node.cloneNode(true);
    header.querySelectorAll('[hidden], .sr-only, #activitySessions').forEach(el => el.remove());
    return header.textContent.replace(/\s+/g, ' ').trim();
  });
  assert.doesNotMatch(await visiblePageHeading(), /实时更新|会话活动|\d+ 个会话/);

  await page.evaluate(() => {
    fixture.addSession('newly-registered-session');
    fixture.update(0, [{seq: 3, text: '<img data-injected>', kind: 'file'}, {seq: 4, text: '完成摘要', kind: 'response'},
      {seq: 5, text: '收到下一次调用', kind: 'request'}]);
    fixture.setEffort(1, 'high');
    fixture.setContext(0, 42);
  });
  await waitPreview(main, '收到下一次调用');
  assert.deepEqual(await preview(main), ['<img data-injected>', '完成摘要', '收到下一次调用']);
  assert.deepEqual(await preview(github), ['今日榜单已推送']);
  assert.equal(await page.$$eval('.activity-card', nodes => nodes.length), 4);
  assert.deepEqual(await iconNames(main + ' .activity-preview'), ['file', 'response', 'request']);
  assert.deepEqual(await settingsText(github), ['GPT-6.2-Sol', '思考 High', '']);
  assert.equal(await contextText(main), '上下文 42%');
  assert.equal(await contextText(github), '上下文 0%');
  assert.doesNotMatch(await visiblePageHeading(), /实时更新|会话活动|\d+ 个会话/);
  await page.evaluate(() => {
    for (const [id, state, kind, text] of [
      ['mail-review', 'running', 'search', '正在检索发票邮件'], ['weekly-report', 'idle', 'file', '本周报告已保存'],
      ['zhihu-recommendations', 'idle', 'response', '已筛选最新推荐'], ['monthly-close', 'queued', 'status', '等待处理'],
    ]) fixture.addSession(id, {state, recent: [{seq: 1, kind, text}], model: 'gpt-6.2-sol', effort: 'high',
      modelLabel: id === 'monthly-close' ? 'Long model display name with an extended context window' : null,
      fast: id === 'monthly-close'});
  });
  await waitPreview('[data-session="monthly-close"]', '等待处理');
  const headerBoxes = (card = main) => page.$eval(card + ' .activity-card-toggle', toggle => {
    const box = node => {
      const {left, right, top, bottom, height} = node.getBoundingClientRect();
      return {left, right, top, bottom, height};
    };
    return {toggle: box(toggle), name: box(toggle.querySelector('.session-name')),
      context: box(toggle.querySelector('.session-context')), arrow: box(toggle.querySelector('.activity-card-chevron')),
      model: box(toggle.querySelector('.session-model')), effort: box(toggle.querySelector('.session-effort')),
      fast: box(toggle.querySelector('.session-fast'))};
  });
  const updateContext = async percent => {
    await page.evaluate(value => fixture.setContext(0, value), percent);
    await page.waitForFunction(value => document.querySelector('[data-session="main"] .session-context-value').innerText === value + '%', {}, percent);
  };
  for (const width of [1680, 1280, 850]) {
    await page.setViewport({width, height: 760});
    const layout = await page.$$eval('.activity-card', cards => {
      const bounds = cards.map(card => card.getBoundingClientRect());
      return {columns: bounds.filter(box => Math.abs(box.top - bounds[0].top) < 1).length,
        right: Math.max(...bounds.map(box => box.right)),
        pageWidth: document.documentElement.scrollWidth, viewport: innerWidth};
    });
    assert.ok(layout.columns >= (width >= 1280 ? 3 : 2) && layout.columns <= 4, JSON.stringify(layout));
    assert.ok(layout.right <= width + 1 && layout.pageWidth <= width, JSON.stringify(layout));
    await updateContext(9);
    const before = await headerBoxes();
    await updateContext(100);
    const after = await headerBoxes();
    assert.deepEqual(after.arrow, before.arrow, 'Updating context usage moved the chevron');
    assert.deepEqual(after.toggle, before.toggle);
    assert.ok(Math.abs(after.name.top - after.context.top) <= 1 && after.context.right <= after.arrow.left);
    assert.ok(after.name.bottom <= after.model.top && Math.abs(after.name.left - after.model.left) <= 1);
    assert.ok(Math.abs(after.model.top - after.effort.top) <= 1 && Math.abs(after.effort.top - after.fast.top) <= 1);
    assert.ok(after.model.right <= after.effort.left + 1 && after.effort.right <= after.fast.left + 1);
    const clipped = await page.$eval('[data-session="monthly-close"] .session-model', model => {
      return {ellipsis: getComputedStyle(model).textOverflow, overflow: model.scrollWidth - model.clientWidth};
    });
    assert.equal(clipped.ellipsis, 'ellipsis');
    if (width === 850) assert.ok(clipped.overflow > 0);
  }
  await updateContext(42);
  await page.setViewport({width: 1280, height: 760});
  const cardBounds = () => page.$$eval('.activity-card', cards => cards.map(card => {
    const {x, width, top, height} = card.getBoundingClientRect();
    return {id: card.dataset.session, x, width, top, height};
  }));
  const settleLayout = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settleLayout();
  const compactBounds = await cardBounds();
  const compactHeader = await headerBoxes();
  await page.focus(main + ' .activity-card-toggle');
  await page.keyboard.press('Enter');
  await waitTitles(main, ['调用工具 runtime_eval', '读取附件', '回复摘要']);
  await page.click(main + ' .activity-more');
  await waitTitles(main, ['整理附件', '调用工具 runtime_eval', '读取附件', '回复摘要']);
  assert.deepEqual(await page.$$eval(main + ' .activity-event', nodes => nodes.map(n => n.dataset.side)),
    ['incoming', 'outgoing', 'outgoing', 'outgoing']);
  assert.ok((await page.$eval(main + ' .activity-timeline', n => n.innerText)).includes('附件里有两项待确认。'));
  await settleLayout();
  const openBounds = await cardBounds();
  const openHeader = await headerBoxes();
  for (const field of ['toggle', 'name', 'context', 'model', 'effort', 'fast']) {
    assert.deepEqual(openHeader[field], compactHeader[field], 'Expansion moved header field ' + field);
  }
  assert.deepEqual(openBounds.map(({id, x, width}) => [id, x, width]), compactBounds.map(({id, x, width}) => [id, x, width]));
  assert.ok(openBounds[0].height > compactBounds[0].height);
  const neighborsBelow = compactBounds.filter(card => card.x !== compactBounds[0].x && card.top > compactBounds[0].top + 1);
  assert.ok(neighborsBelow.length, 'The fixture must include occupied second rows in neighboring columns');
  for (const neighbor of neighborsBelow) {
    const after = openBounds.find(card => card.id === neighbor.id);
    assert.ok(Math.abs(after.top - neighbor.top) < 2, 'Expansion unexpectedly moved ' + neighbor.id);
  }
  const rightAligned = await page.$$eval(main + ' .activity-event', rows => rows.map(row => {
    const timeline = row.parentElement.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return timeline.right - box.right < box.left - timeline.left;
  }));
  assert.deepEqual(rightAligned, [true, false, false, false], 'Incoming requests belong to the right, tool actions and replies to the left');
  assert.deepEqual(await iconNames(main + ' .activity-timeline'), ['request', 'runtime', 'message', 'response']);
  await page.setViewport({width: 850, height: 760});
  await settleLayout();
  const narrow = await page.$eval(main, card => {
    const rows = [...card.querySelectorAll('.activity-event')];
    const bubbles = rows.map(row => row.getBoundingClientRect());
    const body = rows.at(-1).querySelector('.event-text');
    const range = document.createRange();
    range.selectNodeContents(body);
    return {cardWidth: card.clientWidth, scrollWidth: card.scrollWidth, viewport: innerWidth,
      pageWidth: document.documentElement.scrollWidth, lines: range.getClientRects().length,
      text: body.innerText, minBubbleWidth: Math.min(...bubbles.map(box => box.width))};
  });
  assert.ok(narrow.cardWidth > 130 && narrow.cardWidth < 420 && narrow.scrollWidth <= narrow.cardWidth + 1, JSON.stringify(narrow));
  assert.ok(narrow.pageWidth <= narrow.viewport && narrow.minBubbleWidth > 50 && narrow.lines >= 2, JSON.stringify(narrow));
  assert.match(narrow.text, /最后一次修订/);
  await page.setViewport({width: 1280, height: 760});
  await settleLayout();
  const beforeToggle = await headerBoxes(github);
  await toggle(github);
  await waitTitles(github, ['榜单已生成']);
  assert.equal(await page.$$eval('.activity-card-toggle[aria-expanded="true"]', nodes => nodes.length), 2);
  await page.focus(github + ' .activity-card-toggle');
  await page.keyboard.press('Space');
  await page.waitForSelector(github + ' [aria-expanded="false"]');
  await settleLayout();
  assert.deepEqual(await headerBoxes(github), beforeToggle, 'Collapsing a card changed its header');

  await page.evaluate(() => {fixture.latest = 8; fixture.failAt = 6; fixture.notify();});
  await page.waitForSelector(main + ' .activity-retry:not([hidden])');
  assert.deepEqual(await titles(), ['整理附件', '调用工具 runtime_eval', '读取附件', '回复摘要']);
  await page.evaluate(() => {fixture.failAt = null;});
  await page.click(main + ' .activity-retry');
  await waitTitles(main, ['整理附件', '调用工具 runtime_eval', '读取附件', '回复摘要', '活动 5', '活动 6', '活动 7', '活动 8']);

  await page.click(main + ' .activity-event[data-seq="8"] summary');
  const detailText = value => page.waitForFunction((selector, text) =>
    document.querySelector(selector + ' details[open] .event-detail')?.textContent === text, {}, main, value);
  await detailText('详情 1');
  await page.evaluate(() => {fixture.rev = 2; fixture.notify();});
  await detailText('详情 2');
  assert.equal(await page.evaluate(() => fixture.detailReads), 2);
  await page.evaluate(() => fixture.stream.close());
  await page.waitForFunction(() => fixture.connections >= 2 && !document.querySelector('#activityConnection:not([hidden])')?.textContent?.trim());
  await detailText('详情 2');

  await toggle(empty);
  await page.waitForFunction(() => typeof fixture.release === 'function');
  await toggle(empty);
  await page.evaluate(() => fixture.release());
  assert.ok(!(await page.$eval('#activitySessions', n => n.innerText)).includes('过期响应'));
  assert.equal((await titles()).at(-1), '活动 8');
  await page.evaluate(() => {fixture.legacy = true; fixture.title = '原始标题'; fixture.notify();});
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' .event-title')].at(-1)?.textContent === '原始标题', {}, main);
  await page.evaluate(() => {fixture.title = '更新后的标题'; fixture.notify();});
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' .event-title')].at(-1)?.textContent === '更新后的标题', {}, main);
  // Activity can advance by many pages while the reader has a tool's detail open.
  await page.evaluate(() => {fixture.historyReads = []; fixture.latest = 50; fixture.notify();});
  await page.waitForSelector(main + ' .activity-live:not([hidden])');
  assert.ok((await page.evaluate(() => fixture.historyReads.length)) <= 2, 'Background updates should not replay every skipped page');
  assert.equal((await titles()).at(-1), '更新后的标题');
  await detailText('详情 2');
  await page.click(main + ' .activity-live');
  await waitTitles(main, ['活动 48', '活动 49', '活动 50']);
  await page.evaluate(() => {fixture.historyReads = []; fixture.latest = 65; fixture.notify();});
  await waitTitles(main, Array.from({length: 6}, (_, i) => '活动 ' + (60 + i)));
  assert.ok((await page.evaluate(() => fixture.historyReads.length)) <= 2);
  await page.evaluate(() => {fixture.activity.hide(); fixture.latest = 180; fixture.activity.show();});
  await waitTitles(main, ['活动 178', '活动 179', '活动 180']);
  await page.evaluate(() => {
    for (let i = 0; i < 20; i++) fixture.addSession('worker-' + String(i).padStart(2, '0'));
  });
  const lastToggle = '[data-session="worker-19"] .activity-card-toggle';
  await page.waitForSelector(lastToggle);
  assert.equal(await page.$$eval('.activity-card', nodes => nodes.length), 28);
  await page.setViewport({width: 1280, height: 540});
  await settleLayout();
  await page.evaluate(() => {
    const board = document.querySelector('.activity-workspace');
    const target = document.querySelector('[data-session="worker-08"]');
    const neighbor = document.querySelector('[data-session="worker-09"]');
    target.scrollIntoView({block: 'center'});
    fixture.delayHistory = true;
    fixture.positions = [];
    let sampling = true;
    const sample = () => {
      fixture.positions.push({top: target.getBoundingClientRect().top, height: target.getBoundingClientRect().height,
        neighbor: neighbor.getBoundingClientRect().top, scroll: board.scrollTop});
      if (sampling) requestAnimationFrame(sample);
    };
    fixture.stopSampling = () => {sampling = false;};
    requestAnimationFrame(sample);
  });
  await page.waitForFunction(() => fixture.positions.length >= 4);
  await page.$eval('[data-session="worker-08"] .activity-card-toggle', node => node.click());
  await page.waitForFunction(() => typeof fixture.releaseDelayedHistory === 'function' && fixture.positions.length >= 12);
  const beforeContent = await page.evaluate(() => fixture.positions.slice());
  assert.ok(beforeContent[0].scroll > 0, 'Exercise a board that is already scrolled');
  assert.ok(beforeContent.every(frame => Math.abs(frame.height - beforeContent[0].height) < 2),
    'A pending expansion should keep the compact card’s space');
  await page.evaluate(() => fixture.releaseDelayedHistory());
  await waitTitles('[data-session="worker-08"]', ['活动 178', '活动 179', '活动 180']);
  await settleLayout();
  const frames = await page.evaluate(() => {fixture.stopSampling(); return fixture.positions;});
  assert.ok(frames.at(-1).height > frames[0].height);
  assert.ok(frames.every(f => Math.abs(f.top - frames[0].top) <= 2 && Math.abs(f.neighbor - frames[0].neighbor) <= 2 &&
    Math.abs(f.scroll - frames[0].scroll) <= 2), 'Expanding a delayed card shifted its neighbors or the board');
  assert.ok(frames.every((f, i) => !i || f.height >= frames[i - 1].height - 1), 'The card shrank and grew while opening');
  await page.focus(lastToggle);
  assert.ok(await page.$eval(lastToggle, node => {
    const box = node.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight + 1 && node === document.activeElement;
  }));
  await page.evaluate(() => fixture.activity.reset());
  assert.equal(await page.$$eval('#activitySessions > *', nodes => nodes.length), 0);
  await page.close();

  const shell = await browser.newPage();
  shell.on('pageerror', error => errors.push(error.message));
  await shell.setViewport({width: 1280, height: 760});
  await shell.setRequestInterception(true);
  // Request interception can return a finite response, but live updates need an open stream.
  await shell.evaluateOnNewDocument(() => {
    const clients = new Set();
    const log = [];
    const frame = (event, data, id) => new TextEncoder().encode((id ? 'id: ' + id + '\n' : '') + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    function replay(client, cursor) {
      client.enqueue(frame('ready', {}, cursor));
      const [revision, seq] = (cursor || '0-0').split('-').map(Number);
      for (const item of log) {
        if (item.revision > revision || (item.revision === revision && item.seq > seq)) {
          client.enqueue(frame('activity', item, item.revision + '-' + item.seq));
        }
      }
    }
    const feed = window.activityFeed = {clients, opens: 0, overviewOpens: 0, resumes: [], holdReady: false, send(item) {
      log.push(item);
      if (!this.holdReady) for (const client of clients) client.enqueue(frame('activity', item, item.revision + '-' + item.seq));
    }, ready() {
      this.holdReady = false;
      for (const client of clients) replay(client, client.cursor);
    }, disconnect() {
      for (const client of clients) client.close();
      clients.clear();
    }};
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      const url = new URL(resource, location.href);
      const chat = url.pathname === '/api/chat-activity/events';
      if (!chat && url.pathname !== '/api/overview/events') return fetch(resource, options);
      if (chat) {
        feed.opens++;
        feed.resumes.push([url.search, new Headers(options.headers).get('Last-Event-ID')]);
      } else feed.overviewOpens++;
      return Promise.resolve(new Response(new ReadableStream({start(controller) {
        if (chat) {
          clients.add(controller);
          controller.cursor = new Headers(options.headers).get('Last-Event-ID') || url.searchParams.get('after');
          if (!feed.holdReady) replay(controller, controller.cursor);
        } else controller.enqueue(frame('snapshot', {sessions: [{id: 'other', state: 'idle', recent: []}]}));
        options.signal.addEventListener('abort', () => {if (!chat || clients.delete(controller)) controller.close();}, {once: true});
      }}), {headers: {'Content-Type': 'text/event-stream'}}));
    };
  });
  const assets = new Map([['/', ['index.html', 'text/html']], ['/styles.css', ['styles.css', 'text/css']],
    ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
    ['/app.js', ['app.js', 'application/javascript']], ['/session-activity.js', ['session-activity.js', 'application/javascript']],
    ['/call-queue.js', ['call-queue.js', 'application/javascript']]]);
  const messages = Array.from({length: 64}, (_, i) => ({id: 'fixture-' + i, sequence: i + 1,
    role: i % 2 ? 'assistant' : 'user', text: '历史消息 ' + i, createdAt: '2026-12-01T10:30:00Z'}));
  const cancellable = Object.assign(messages.at(-2), {id: 'target-user', queued: true, cancellable: true});
  const current = {model: 'gpt-6.2-astra', effort: 'ultra', fast: true};
  const model = {id: current.model, label: 'GPT-6.2-Astra', efforts: ['ultra'], fast: true};
  let usage = {contextPercent: 37, weeklyPercent: 18};
  const activityRequests = [];
  const expectedReads = [];
  const initialRead = '/api/chat-activity?limit=25';
  const range = (first, last) => Array.from({length: last - first + 1}, (_, i) => first + i);
  const chatSequences = () => shell.$$eval('#chatActivityPanel li[data-seq]', nodes => nodes.map(node => Number(node.dataset.seq)));
  let storedLatest = 44;
  let turnPage;
  let delayedHistory;
  function pauseHistory(path) {
    const arrival = Promise.withResolvers();
    const release = Promise.withResolvers();
    const timeout = setTimeout(() => arrival.reject(new Error('Expected a history request at ' + path)), 10000);
    delayedHistory = {path, wait: release.promise, arrived() {clearTimeout(timeout); arrival.resolve();}};
    return {requested: arrival.promise,
      resume() {delayedHistory = undefined; release.resolve();}};
  }
  const item = (seq, values = {}) => ({seq, revision: seq, kind: 'tool', title: 'exec_command', status: 'completed',
    at: '2026-12-01T10:30:00Z', durationMs: 123, ...values});
  const longTool = item(78, {title: 'mcp__project_materials__search_registered_document_sessions_and_list_recent_activity', durationMs: 1200});
  const liveItems = range(45, 73).map(seq => item(seq));
  liveItems.push(item(74, {status: 'interrupted'}), item(75, {durationMs: undefined}),
    item(76, {durationMs: 0}), item(77, {durationMs: 62000}), longTool,
    item(79, {title: 'web_search', status: 'running', durationMs: undefined}),
    item(80, {kind: 'reasoning', title: '思考'}), item(81, {kind: 'compaction', title: '上下文压缩'}),
    item(82, {title: 'runtime_eval', status: 'running', durationMs: 750}));
  let signedIn = true;
  let contextResets = 0;
  let sentMessage;
  const a = {id: 'a', title: '回复语音消息', source: '主对话', selector: 'replyTo:usingContext:', summary: '整理会议记录'};
  const b = {id: 'b', title: '拟定邮件回复', source: '邮件', selector: 'replyToMail:usingContext:', summary: '<img data-queue-test>'};
  const c = {id: 'c', title: '核对交付时间', source: '主对话', selector: 'replyTo:usingContext:', summary: '先查交付时间', kind: 'priority'};
  const input = {id: 'input', title: '回复用户消息', summary: '确认草稿', kind: 'pendingInput'};
  const blankQueue = {current: null, waiting: []};
  let queue = {current: a, waiting: [b], next: input, suspended: input, pendingInputs: [input]};
  let queueReads = 0;
  shell.on('request', async request => {
    const {pathname, search, searchParams} = new URL(request.url());
    const asset = assets.get(pathname);
    if (asset) return request.respond({contentType: asset[1] + '; charset=utf-8', body: fs.readFileSync(path.join(root, 'src/web', asset[0]))});
    if (pathname === '/api/call-queue') {
      queueReads++;
      return request.respond(queue ? {contentType: 'application/json', body: JSON.stringify(queue)} : {status: 503});
    }
    if (pathname === '/api/chat-activity' || pathname === '/api/activity' || pathname === '/api/activity/detail') {
      activityRequests.push(pathname + search);
      if (!signedIn) return request.respond({status: 401});
      if (pathname !== '/api/chat-activity') return request.respond({status: 403});
      const before = searchParams.get('before');
      const end = before === null ? storedLatest : Number(before) - 1;
      const size = Number(searchParams.get('limit') ?? 40);
      const start = Math.max(1, end - size + 1);
      const items = range(start, end).map(seq => item(seq));
      const page = turnPage ?? {items, context: [], turns: [], cursor: storedLatest + '-' + storedLatest, nextBefore: start > 1 ? start : null};
      if (delayedHistory?.path === pathname + search) {
        delayedHistory.arrived();
        await delayedHistory.wait;
      }
      return request.respond({contentType: 'application/json', body: JSON.stringify(page)});
    }
    if (!signedIn && pathname.startsWith('/api/')) return request.respond({status: 401});
    if (pathname === '/api/messages/cancel') {
      assert.equal(request.method(), 'POST');
      assert.deepEqual(JSON.parse(request.postData()), {messageId: 'target'});
      Object.assign(cancellable, {queued: false, cancellable: false, cancelled: true});
      return request.respond({contentType: 'application/json', body: JSON.stringify({ok: true})});
    }
    if (pathname === '/api/messages' && request.method() === 'POST') {
      sentMessage = request.postData();
      return request.respond({contentType: 'application/json', body: '{}'});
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
  async function expectInitialPage(navigate) {
    expectedReads.push(initialRead);
    await navigate();
    await shell.waitForSelector('#chatActivityPanel li[data-seq="' + storedLatest + '"]');
    assert.deepEqual(await chatSequences(), range(storedLatest - 24, storedLatest));
    assert.ok(await shell.$eval('#chatActivityPanel .activity-transcript', scroll =>
      scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2), 'The initial page should reveal the latest stored activity');
    assert.deepEqual(activityRequests, expectedReads, 'Each authenticated page load should fetch just the latest 25 activities');
  }
  await expectInitialPage(() => shell.goto(origin));
  await shell.waitForFunction(() => document.querySelectorAll('#messageList > li').length === 64);
  const target = '[data-id="target-user"]';
  await shell.click(target + ' .message-cancel');
  await shell.waitForFunction(selector => {
    const row = document.querySelector(selector);
    return row.querySelector('.message-state-label').textContent === '已取消' &&
      row.querySelector('.message-cancel').hidden && row.querySelector('.message-promote').hidden;
  }, {}, target);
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
  // The temporary reset confirmation changes history height independently of the rail.
  await shell.waitForSelector('#toolbarNotice', {hidden: true});
  await shell.$eval('#messageScroll', node => {node.scrollTop = 350;});
  await shell.waitForSelector('#jumpButton:not([hidden])');
  const top = await shell.$eval('#messageScroll', node => node.scrollTop);
  assert.ok(top > 0);
  const ax = await shell.createCDPSession();
  async function assertRailHeader(selector, expanded, ...labels) {
    const button = await shell.$(selector);
    const visible = await button.evaluate(node => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const parts = [];
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const parent = text.parentElement;
        if (!parent.closest('.sr-only, svg, [aria-hidden="true"]') && parent.checkVisibility()) parts.push(text.textContent);
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    });
    const {nodes} = await ax.send('Accessibility.getPartialAXTree', {backendNodeId: await button.backendNodeId(), fetchRelatives: false});
    const accessible = nodes[0].name.value;
    assert.equal(await button.evaluate(node => node.getAttribute('aria-expanded')), String(expanded));
    if (expanded) {
      assert.equal(visible, labels[0]);
      assert.ok([labels[0], '收起' + labels[0]].includes(accessible), accessible);
    } else {
      if (selector === '#chatActivityToggle') assert.equal(visible, labels.join(' '));
      for (const label of labels) assert.ok(visible.includes(label) && accessible.includes(label), JSON.stringify({visible, accessible, label}));
    }
    return accessible;
  }
  const push = (...items) => shell.evaluate(rows => rows.forEach(row => activityFeed.send(row)), items);
  const running = {title: 'runtime_eval', state: 'running', statusLabel: '运行中', duration: ''};
  const finished = {title: 'runtime_eval', state: 'completed', statusLabel: '成功', duration: '1.2 秒'};
  const failed = {title: 'web_search', state: 'failed', statusLabel: '失败', duration: ''};
  const chatPanel = '#chatActivityPanel';
  const transcript = chatPanel + ' .activity-transcript';
  const row = seq => chatPanel + ' [data-seq="' + seq + '"]';
  const rowView = seq => row(seq) + ' .chat-summary-row';
  const chatPreview = '#chatActivityToggle .chat-activity-current .chat-summary-row';
  const separator = '#chatRailSeparator';
  const panelSizes = () => shell.evaluate(() =>
    ['chatActivityPanel', 'queuePanel'].map(id => document.getElementById(id).getBoundingClientRect().height));
  const splitValue = () => shell.$eval(separator, node => Number(node.getAttribute('aria-valuenow')));
  async function queueTopEdge(queueSelector) {
    const edge = await shell.$eval(queueSelector, (node, selector) => {
      const box = node.getBoundingClientRect();
      const activity = document.getElementById('chatActivityPanel').getBoundingClientRect();
      const handle = document.querySelector(selector);
      const positions = [.05, .5, .95].map(fraction => box.left + box.width * fraction);
      return {positions, y: box.top, gap: box.top - activity.bottom,
        hits: positions.map(x => handle.contains(document.elementFromPoint(x, box.top)))};
    }, separator);
    assert.ok(Math.abs(edge.gap) <= 1, 'The queue edge should meet the activity pane without reserving a strip: ' + edge.gap);
    assert.deepEqual(edge.hits, [true, true, true], 'Both ends and the middle of the queue edge should accept a drag');
    return edge;
  }
  async function assertBothExpanded() {
    await shell.waitForSelector(separator, {visible: true});
    await assertRailHeader('#chatActivityToggle', true, '活动记录');
    await assertRailHeader('#queueToggle', true, '调用队列');
    assert.ok((await panelSizes()).every(height => height > 0), 'Both panes should have room for their content');
  }
  async function assertActivityView(selector, expected) {
    await shell.waitForFunction((selector, expected) => {
      const node = document.querySelector(selector);
      return node?.querySelector('.chat-summary-title')?.textContent === expected.title &&
        node.querySelector('.chat-summary-status')?.dataset.state === expected.state;
    }, {}, selector, expected);
    const view = await shell.$eval(selector, node => {
      const kind = node.querySelector('.activity-icon');
      const title = node.querySelector('.chat-summary-title');
      const status = node.querySelector('.chat-summary-status');
      const duration = node.querySelector('.chat-summary-duration');
      const label = status.matches('.sr-only') ? status : status.querySelector('.sr-only');
      const icon = status.querySelector('svg');
      const cells = [kind, title];
      if (!status.matches('.sr-only')) cells.push(status);
      if (duration?.checkVisibility()) cells.push(duration);
      const boxes = cells.map(child => child.getBoundingClientRect());
      const bounds = node.getBoundingClientRect();
      const oneLine = Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom)) &&
        boxes.every((box, i) => box.width > 0 && box.right <= bounds.right + 1 && box.left >= (i ? boxes[i - 1].right : bounds.left) - 1);
      const metaWidth = node.querySelector('.chat-summary-meta').getBoundingClientRect().width;
      return {oneLine, hasTime: !!node.querySelector('time') || /\d{1,2}:\d{2}/.test(node.textContent),
        extraWidth: metaWidth - (duration?.getBoundingClientRect().width || 0), hasDuration: !!duration,
        color: getComputedStyle(status).color, hiddenLabel: label?.getBoundingClientRect().width <= 1,
        decorative: [kind.querySelector('svg'), ...(icon ? [icon] : [])].every(svg =>
          svg?.closest('[aria-hidden="true"]') && svg.getBoundingClientRect().width > 0),
        signature: {kindIcon: kind.dataset.icon, statusIcon: icon?.innerHTML, title: title.textContent,
          state: status.dataset.state, statusLabel: label?.textContent ?? status.innerText, duration: duration?.checkVisibility() ? duration.textContent : ''}};
    });
    assert.ok(view.oneLine && view.decorative && !view.hasTime, JSON.stringify(view));
    const {kindIcon, statusIcon, ...values} = view.signature;
    assert.ok(kindIcon, 'Every activity should keep its type icon');
    assert.equal(view.hasDuration, !!expected.duration);
    if (expected.state === 'completed') {
      assert.equal(statusIcon, undefined);
      assert.ok(view.hiddenLabel, 'Success should remain available to screen readers');
      assert.ok(Math.abs(view.extraWidth) <= 1, 'A successful activity must reserve no space beside its duration');
    } else if (expected.state === 'failed') {
      assert.equal(statusIcon, undefined);
      assert.equal(view.hiddenLabel, false, 'Failure should have a visible text label');
      const [red, green, blue] = view.color.match(/\d+/g).map(Number);
      assert.ok(red > green + 45 && red > blue + 45, 'Failure text should be red: ' + view.color);
    } else {
      assert.ok(statusIcon && view.hiddenLabel, 'The status icon needs a screen-reader label');
    }
    assert.deepEqual(values, expected);
    return view.signature;
  }
  async function assertActivityPreview(expected) {
    const view = await assertActivityView(chatPreview, expected);
    const labels = [expected.title];
    if (expected.state === 'failed') labels.push(expected.statusLabel);
    if (expected.duration) labels.push(expected.duration);
    const name = await assertRailHeader('#chatActivityToggle', false, ...labels);
    assert.ok(name.includes(expected.statusLabel), name);
    return view;
  }
  await shell.waitForFunction(() => activityFeed.clients.size === 1);
  await assertBothExpanded();
  assert.equal(await splitValue(), 60, 'A fresh browser starts with the default split');
  await shell.click('#queueToggle');
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.deepEqual(await chatSequences(), range(20, 44), 'Stored activity should already be visible without any live frame');
  await shell.click('#chatActivityToggle');
  await push(...liveItems);
  const runningPreview = await assertActivityPreview(running);
  assert.ok(await shell.$eval(chatPreview + ' .chat-summary-status', node => node.getAnimations({subtree: true})
    .some(animation => animation.effect.getTiming().iterations === Infinity)), 'Running activity should show an animated spinner');
  assert.deepEqual(activityRequests, expectedReads, 'Collapsing the activity rail must not repeat the initial page');
  const chatGeometry = () => shell.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
    return [rect('messageScroll'), rect('composer'), document.getElementById('messageScroll').scrollTop];
  });
  const compactChat = await chatGeometry();
  assert.ok(await shell.$eval('#chatActivityToggle', toggle =>
    toggle.getBoundingClientRect().left >= document.getElementById('messageScroll').getBoundingClientRect().right - 1));
  const railWidth = await shell.$eval('#chatActivityRail', rail => rail.clientWidth);
  assert.ok(railWidth > 320 && railWidth < compactChat[0].width, 'Keep a readable desktop activity column beside the wider chat');
  await shell.focus('#chatActivityToggle');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector(row(82));
  await assertSingleLineActivities(shell, longTool);
  assert.deepEqual(await assertActivityView(rowView(82), running), runningPreview);
  await assertActivityView(rowView(74), {title: 'exec_command', state: 'interrupted', statusLabel: '已中断', duration: '0.123 秒'});
  await assertActivityView(rowView(75), {...finished, title: 'exec_command', duration: ''});
  assert.deepEqual(await shell.$$eval([20, 76, 77, 78].map(seq => rowView(seq) + ' .chat-summary-duration').join(','),
    nodes => nodes.map(node => node.innerText)), ['0.123 秒', '0 秒', '62 秒', '1.2 秒']);
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.match(await shell.$eval(row(80), node => node.innerText), /思考/);
  assert.match(await shell.$eval(row(81), node => node.innerText), /上下文压缩/);
  assert.match(await shell.$eval(row(82), node => node.innerText), /runtime_eval/);
  assert.equal(await shell.$(chatPanel + ' :is(details, [data-seq] button, [data-seq] a)'), null);
  assert.deepEqual(await chatGeometry(), compactChat, 'Opening activity shifted the chat');
  assert.ok(await shell.$eval(transcript, node => node.scrollHeight - node.clientHeight - node.scrollTop < 4),
    'Opening the panel should reveal the newest activity');
  await shell.click(row(82));
  const failedTool = item(79, {revision: 83, title: 'web_search', status: 'failed', durationMs: 90});
  await push(failedTool);
  await assertActivityView(rowView(79), failed);
  assert.equal(await shell.$$eval(row(79), nodes => nodes.length), 1);
  await assertActivityScrollContained(shell);
  const readingTop = await shell.$eval(transcript, node => {node.scrollTop = 100; return node.scrollTop;});
  assert.ok(readingTop > 0);
  await push(item(82, {revision: 84, title: 'runtime_eval', durationMs: 1200}),
    item(82, {revision: 82, title: 'runtime_eval', status: 'running', durationMs: undefined}));
  const jump = chatPanel + ' .activity-live';
  await shell.waitForSelector(jump, {visible: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.ok(Math.abs((await shell.$eval(transcript, node => node.scrollTop)) - readingTop) < 2,
    'A live activity interrupted reading older entries');
  await shell.click(jump);
  const completedView = await assertActivityView(rowView(82), finished);
  assert.equal(await shell.$$eval(row(82), nodes => nodes.length), 1, 'Tool lifecycle updates must update the same row');
  assert.ok(await shell.$eval(transcript, node => node.scrollHeight - node.scrollTop - node.clientHeight < 4));
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityPreview(finished), completedView, 'A revision of the latest tool must appear immediately on collapse');
  await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  const planRunning = {...running, title: '更新计划'};
  const planFailed = {...failed, title: '更新计划'};
  await push(item(83, {revision: 85, kind: 'plan', title: planRunning.title, status: 'running'}));
  await assertActivityPreview(planRunning);
  assert.deepEqual(await shell.$eval('#chatActivityToggle', node => node.getAnimations({subtree: true}).map(a => a.playState)), [],
    'Reduced motion should keep the running indicator and rolling preview still');
  await push(item(83, {revision: 86, kind: 'plan', title: planFailed.title, status: 'failed', durationMs: 0}));
  const failedPreview = await assertActivityPreview(planFailed);
  await shell.evaluate(() => {activityFeed.holdReady = true; activityFeed.disconnect();});
  await shell.waitForFunction(() => activityFeed.opens >= 2 && activityFeed.clients.size === 1);
  assert.deepEqual(await shell.evaluate(() => activityFeed.resumes), [['', '44-44'], ['', '86-83']]);
  assert.deepEqual(await assertActivityPreview(planFailed), failedPreview, 'Disconnection should preserve the latest activity');
  await shell.emulateMediaFeatures([]);
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityView(rowView(83), planFailed), failedPreview);
  const connectionNotice = chatPanel + ' > .activity-message[role="status"]';
  assert.match(await shell.$eval(connectionNotice, node => node.checkVisibility() ? node.innerText : ''), /重连/,
    'An expanded panel should report the disconnected stream separately from its rows');
  await push(item(84, {revision: 87}));
  await shell.evaluate(() => activityFeed.ready());
  await shell.waitForSelector(connectionNotice, {hidden: true});
  assert.deepEqual(await assertActivityView(rowView(83), planFailed), failedPreview);
  await push(item(85, {revision: 88, title: 'runtime_eval', durationMs: 1200}));
  await shell.waitForSelector(row(85));
  const latest = await assertActivityView(rowView(85), finished);
  assert.deepEqual(activityRequests, expectedReads, 'Receiving, opening, clicking rows and reconnecting must not request extra history or details');
  assert.equal(await shell.$$eval(row(84), nodes => nodes.length), 1, 'A disconnected activity should be replayed once');
  await shell.click(chatPanel + ' .activity-more');
  await shell.waitForSelector(row(1));
  assert.deepEqual(await chatSequences(), range(1, 85));
  await shell.waitForSelector(chatPanel + ' .activity-more', {hidden: true});
  expectedReads.push('/api/chat-activity?before=20');
  assert.deepEqual(activityRequests, expectedReads);
  await assertActivityScrollContained(shell);
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityPreview(finished), latest, 'Loading earlier pages should preserve the collapsed latest activity');
  assert.deepEqual(await chatGeometry(), compactChat, 'Closing activity shifted the chat');
  const queueRows = () => shell.$$eval('#queueCalls > li', rows => rows.map(row => row.dataset.id));
  const queueCaptions = () => shell.$$eval('#queueHeadlines .queue-caption', nodes => nodes.map(n => n.textContent));
  const rowLabels = () => shell.$$eval('#queueCalls .queue-row-state', nodes => nodes.map(n => n.textContent));
  const waitQueueRows = ids => shell.waitForFunction(expected => {
    const rows = Array.from(document.querySelectorAll('#queueCalls > li'), n => n.dataset.id);
    return rows.join(',') === expected.join(',');
  }, {}, ids);
  const waitQueueTitle = label => shell.waitForFunction(text =>
    document.querySelector('#queueToggle').getClientRects().length > 0 &&
    document.querySelector('#queueHeadlines').innerText.includes(text), {}, label);
  await waitQueueTitle('拟定邮件回复');
  await assertCompactRail(shell);
  await assertRailHeader('#queueToggle', false, '当前', a.title, '队首', b.title, '等待 1 项');
  assert.deepEqual(await queueCaptions(), ['当前', '队首']);
  assert.equal(await shell.$eval('#queueCount', n => n.textContent), '等待 1 项');
  await shell.focus('#queueToggle');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector('#queuePanel:not([hidden])');
  await assertRailHeader('#queueToggle', true, '调用队列');
  await assertActivityPreview(finished);
  assert.equal(await shell.$eval(chatPanel, node => node.hidden), true);
  await shell.waitForSelector(separator, {hidden: true});
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(row(82));
  await shell.waitForSelector(separator, {visible: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.equal(await shell.$eval(separator, node => node.getAttribute('role')), 'separator');
  assert.equal(await splitValue(), 60);
  const initialSizes = await panelSizes();
  assert.ok(initialSizes[0] > initialSizes[1] && initialSizes[1] > 0);
  await shell.focus(separator);
  await shell.keyboard.press('ArrowUp');
  assert.equal(await splitValue(), 55);
  const afterKey = await panelSizes();
  assert.ok(afterKey[0] < initialSizes[0] && afterKey[1] > initialSizes[1]);
  await shell.keyboard.press('End');
  assert.equal(await splitValue(), 85);
  await shell.keyboard.press('Home');
  assert.equal(await splitValue(), 15);
  const desktopEdge = await queueTopEdge('#queueToggle');
  const x = desktopEdge.positions[0];
  await shell.mouse.move(x, desktopEdge.y);
  await shell.mouse.down();
  await shell.mouse.move(x, desktopEdge.y + 130, {steps: 6});
  await shell.mouse.up();
  const dragged = await splitValue();
  assert.ok(dragged > 15 && dragged < 85, 'Dragging must change the ratio');
  const splitSizes = await panelSizes();
  await assertActivityScrollContained(shell);
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {hidden: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  await assertRailHeader('#queueToggle', false, a.title, b.title);
  const onlyActivity = await panelSizes();
  assert.ok(onlyActivity[0] > splitSizes[0] && onlyActivity[1] === 0);
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {visible: true});
  assert.equal(await splitValue(), dragged);
  assert.deepEqual(await panelSizes(), splitSizes);
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(separator, {hidden: true});
  const onlyQueue = await panelSizes();
  assert.ok(onlyQueue[0] === 0 && onlyQueue[1] > splitSizes[1]);
  assert.deepEqual(await chatGeometry(), compactChat);
  assert.deepEqual(await queueRows(), ['a', 'b']);
  assert.ok(!(await shell.$eval('#callQueue', n => n.innerText)).includes(input.title));
  const mailSummary = '#queueCalls [data-id="b"] summary';
  await shell.click(mailSummary);
  assert.equal(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open), true);
  assert.match(await shell.$eval('#queueCalls [data-id="b"] dl', node => node.innerText), /replyToMail:usingContext:/);
  assert.equal(await shell.$('[data-queue-test]'), null);
  queue = {current: a, waiting: [c, b]};
  await waitQueueRows(['a', 'c', 'b']);
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.deepEqual(await rowLabels(), ['当前', '等待 1', '等待 2']);
  queue = {current: c, waiting: [b], suspended: a, next: a};
  await waitQueueRows(['c', 'b']);
  assert.deepEqual(await rowLabels(), ['当前', '等待 1']);
  assert.ok(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open));
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);
  queue = {current: null, waiting: [a]};
  await waitQueueRows(['a']);
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.deepEqual(await rowLabels(), ['等待 1']);
  await shell.click('#queueToggle');
  await waitQueueTitle(a.title);
  await assertRailHeader('#queueToggle', false, '队首', a.title, '等待 1 项');
  assert.deepEqual(await queueCaptions(), ['队首']);

  queue = {current: c, waiting: []};
  await waitQueueTitle(c.title);
  await assertRailHeader('#queueToggle', false, '当前', c.title);
  assert.deepEqual(await queueCaptions(), ['当前']);
  await shell.click('#queueToggle');
  assert.deepEqual(await queueRows(), [c.id]);
  assert.equal(await shell.$eval('#queueCount', n => n.hidden), true);
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(separator, {visible: true});
  const chatBeforeIdle = await chatGeometry();
  const panesBeforeIdle = await panelSizes();
  queue = {...blankQueue, next: input, suspended: c, pendingInputs: [input]};
  await waitQueueRows([]);
  await assertBothExpanded();
  assert.equal(await shell.$eval('#queuePanel', panel => panel.innerText.trim()), '', 'An idle queue should reserve a blank pane');
  assert.deepEqual(await panelSizes(), panesBeforeIdle, 'The divider must stay in place when the queue empties');
  assert.deepEqual(await chatGeometry(), chatBeforeIdle, 'An idle queue should not resize desktop chat');
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {hidden: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  queue = {...blankQueue, current: b};
  await waitQueueTitle(b.title);
  assert.equal(await shell.$eval('#queueToggle', n => n.disabled), false);
  assert.equal(await shell.$eval('#queueToggle', n => n.getAttribute('aria-expanded')), 'false');
  await shell.click('#chatActivityToggle');

  const unavailable = shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.status() === 503);
  queue = null;
  await unavailable;
  await shell.waitForFunction(stale => !document.getElementById('queueHeadlines').textContent.includes(stale), {}, b.title);
  await assertCompactRail(shell);
  assert.equal(await shell.$eval('#queuePanel', n => n.hidden), true);
  queue = blankQueue;
  await shell.click('#navActivity');
  await shell.waitForSelector('#activityPage:not([hidden])');
  assert.equal(await shell.$eval('#navActivity', n => n.getAttribute('aria-current')), 'page');
  await shell.waitForSelector('.activity-card[data-session="other"]');
  assert.equal(await shell.$eval('#chatActivityRail', node => node.getClientRects().length), 0);
  await Promise.all([shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.ok()),
    shell.click('#navChat')]);
  await shell.waitForSelector('#chat:not([hidden])');
  await shell.waitForSelector('#queueToggle', {visible: true});
  await assertCompactRail(shell);
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);

  await shell.evaluate(() => {window.testToolbar = document.querySelector('.composer-session');});
  await shell.setViewport({width: 720, height: 760});
  await shell.waitForSelector('#phoneChatHeader .composer-session');
  assert.ok(await shell.$eval('#phoneChatHeader .composer-session', group => group === window.testToolbar));
  assert.equal(await shell.$eval('#messageInput', node => node.value), '普通草稿');
  await shell.setViewport({width: 1280, height: 760});
  await shell.waitForSelector('#composer .composer-session');
  assert.ok(await shell.$eval('#composer .composer-session', group => group === window.testToolbar));
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);
  await assertComposerLayout(shell);
  await Promise.all([shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.ok()),
    expectInitialPage(() => shell.reload())]);
  await assertBothExpanded();
  assert.equal(await splitValue(), dragged, 'Reloading the desktop should restore the dragged split');
  assert.equal(await shell.$eval('#queuePanel', panel => panel.innerText.trim()), '');
  assert.deepEqual(await panelSizes(), splitSizes, 'The empty queue should get the same height after reload');
  const reloadedDivider = await shell.$(separator);
  const reloadedEdge = await queueTopEdge('#queueToggle');
  const dividerX = reloadedEdge.positions[2], dividerY = reloadedEdge.y;
  await shell.mouse.move(dividerX, dividerY);
  await shell.mouse.down();
  await shell.mouse.move(dividerX, dividerY + (splitSizes[0] + splitSizes[1]) * .05, {steps: 4});
  await shell.mouse.up();
  assert.equal(await splitValue(), dragged + 5);
  assert.equal(await reloadedDivider.evaluate(node => getComputedStyle(node).outlineStyle), 'none',
    'The first mouse drag after reload should not leave a keyboard focus ring');
  await shell.keyboard.press('Tab');
  await shell.keyboard.down('Shift');
  await shell.keyboard.press('Tab');
  await shell.keyboard.up('Shift');
  assert.ok(await reloadedDivider.evaluate(node => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle !== 'none'),
    'Tab navigation should visibly focus the divider');
  await shell.keyboard.press('ArrowUp');
  assert.equal(await splitValue(), dragged);
  await reloadedDivider.dispose();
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
    await expectInitialPage(() => shell.goto(origin + '?width=' + width + '#activity'));
    await shell.waitForFunction(() => !document.querySelector('#shell').hidden && location.hash === '#chat');
    await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
    await shell.waitForFunction(() => activityFeed.clients.size === 1);
    await push(...liveItems);
    await assertBothExpanded();
    if (width === 320) assert.equal(await splitValue(), dragged, 'The narrow layout should honor the saved divider setting');
    await waitQueueRows([a.id, ...many.map(item => item.id)]);
    await assertPhoneMessagesReachable(shell);
    await shell.click('#chatActivityToggle');
    await assertRailHeader('#queueToggle', true, '调用队列');
    await shell.click('#queueToggle');
    await assertCompactRail(shell);
    await shell.click('#queueToggle');
    assert.equal(await shell.$eval('#queuePanel', p => p.scrollHeight > p.clientHeight), true);
    assert.equal(await shell.$eval('#queueToggle', b => b.getBoundingClientRect().bottom <=
      document.querySelector('#composer').getBoundingClientRect().top), true);
    assert.equal(await shell.$eval('#queueToggle', b => b.clientWidth >= b.scrollWidth), true);
    assert.deepEqual(await shell.evaluate(() => [document.querySelector('#chat').hidden,
      document.querySelector('#activityPage').hidden, document.querySelector('#navActivity').getClientRects().length]),
    [false, true, 0]);
    await assertComposerLayout(shell, true);
    const phonePreview = await assertActivityPreview(running);
    assert.deepEqual(await shell.evaluate(() => [activityFeed.opens, activityFeed.clients.size, activityFeed.overviewOpens]), [1, 1, 0],
      'Phone chat should use only its compact live stream');
    if (width === 320) {
      await shell.click('#chatActivityToggle');
      await shell.waitForSelector(row(82), {visible: true});
      assert.deepEqual(await assertActivityView(rowView(82), running), phonePreview);
      await assertSingleLineActivities(shell, longTool);
      await shell.click('#chatActivityToggle');
      await push({...longTool, seq: 83, revision: 83});
      await assertActivityPreview({...finished, title: longTool.title});
      assert.ok(await shell.$eval(chatPreview + ' .chat-summary-title', title =>
        title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis'),
      'A long name must also truncate in the collapsed phone preview');
    }
    if (width === 390) {
      const before = await chatGeometry();
      await shell.click('#chatActivityToggle');
      await shell.waitForSelector(row(82), {visible: true});
      assert.deepEqual(await assertActivityView(rowView(82), running), phonePreview);
      await assertSingleLineActivities(shell, longTool);
      await shell.waitForSelector(separator, {visible: true});
      await assertRailHeader('#chatActivityToggle', true, '活动记录');
      await assertRailHeader('#queueToggle', true, '调用队列');
      const phoneEdge = await queueTopEdge('#queuePanel');
      const handleX = phoneEdge.positions[2], handleY = phoneEdge.y;
      const firstQueueRow = '#queueCalls > li:first-child details';
      await shell.tap(firstQueueRow + ' summary');
      await shell.waitForSelector(firstQueueRow + '[open]');
      await shell.tap(firstQueueRow + ' summary');
      await shell.waitForSelector(firstQueueRow + ':not([open])');
      const previousShare = await splitValue();
      const touch = await shell.touchscreen.touchStart(handleX, handleY);
      await touch.move(handleX, handleY - 50);
      await touch.end();
      const phoneShare = await splitValue();
      assert.ok(phoneShare < previousShare, 'The phone divider should respond to a touch drag');
      const activityTop = await shell.$eval(transcript, node => node.scrollTop);
      const swipe = await shell.$eval('#queuePanel', panel => {
        panel.scrollTop = 0;
        const box = panel.getBoundingClientRect();
        return {x: box.left + box.width / 2, y: box.top + box.height * .8, distance: box.height * .55};
      });
      const queueScroll = await shell.touchscreen.touchStart(swipe.x, swipe.y);
      for (const fraction of [.4, .7, 1]) await queueScroll.move(swipe.x, swipe.y - swipe.distance * fraction);
      await queueScroll.end();
      await shell.waitForFunction(() => document.getElementById('queuePanel').scrollTop > 0);
      assert.equal(await splitValue(), phoneShare, 'Touch-scrolling inside the queue should not resize it');
      assert.equal(await shell.$eval(transcript, node => node.scrollTop), activityTop, 'The two panes scroll independently');
      await assertActivityScrollContained(shell);
      assert.ok(await shell.$eval(chatPanel, panel => {
        const box = panel.getBoundingClientRect();
        const history = document.getElementById('messageScroll').getBoundingClientRect();
        return box.top < history.bottom && box.bottom > history.top && box.left >= 0 && box.right <= innerWidth + 1;
      }), 'Narrow layout should open activity over the chat');
      assert.deepEqual(await chatGeometry(), before);
      await shell.click('#chatActivityToggle');
      assert.deepEqual(await assertActivityPreview(running), phonePreview);
      await assertRailHeader('#queueToggle', true, '调用队列');
      await push(item(82, {revision: 90, title: running.title, status: 'failed', durationMs: 1200}));
      const phoneFailure = {...failed, title: running.title};
      const failurePreview = await assertActivityPreview(phoneFailure);
      await shell.click('#chatActivityToggle');
      assert.deepEqual(await assertActivityView(rowView(82), phoneFailure), failurePreview);
      await shell.click('#chatActivityToggle');
      await expectInitialPage(() => shell.reload());
      await assertBothExpanded();
      assert.equal(await splitValue(), phoneShare, 'Reloading the phone should restore its touch adjustment');
      await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
    }
    await assertUsage(shell, expected);
    await assertModelStatus(shell, model.label, fast === true, true);
    await assertNoTooltips(shell);
    if (width === 320) {
      await shell.click('#queueToggle');
      await shell.type('#messageInput', '从手机发送');
      await shell.click('#openSettings');
      await shell.waitForFunction(() => document.querySelector('#settingsDialog').open);
      await shell.click('#settingsFast');
      await shell.click('#saveSettings');
      await shell.waitForFunction(() => !document.querySelector('#settingsDialog').open && document.querySelector('#toolbarFast').hidden);
      await shell.click('#newConversation');
      await shell.waitForFunction(() => !document.querySelector('#newConversation').disabled);
      assert.equal(contextResets, 2);
      assert.equal(await shell.$eval('#messageInput', n => n.value), '从手机发送');
      await shell.click('#sendButton');
      await shell.waitForFunction(() => document.querySelector('#messageInput').value === '');
      assert.match(sentMessage, /从手机发送/);
    }
  }
  // Activities written after the snapshot must be replayed from its cursor, even if the response was delayed.
  storedLatest = 150;
  const initial = pauseHistory(initialRead);
  expectedReads.push(initialRead);
  await shell.goto(origin);
  await initial.requested;
  await assertBothExpanded();
  await shell.click('#chatActivityToggle');
  await shell.click('#chatActivityToggle');
  assert.ok(await shell.$eval(chatPanel + ' .activity-more', button => button.disabled && !button.getClientRects().length),
    'The unavailable paging button should take no space while the initial request is pending');
  const revised = {title: '实时工具', state: 'failed', statusLabel: '失败', duration: ''};
  await push(item(150, {revision: 200, title: revised.title, status: 'failed'}), ...range(151, 185).map(seq => item(seq, {revision: seq + 50})));
  initial.resume();
  await shell.waitForSelector(row(185));
  assert.deepEqual(await chatSequences(), range(126, 185), 'The snapshot and queued events should form one chronological list');
  await assertActivityView(rowView(150), revised);
  const rowTop = seq => shell.$eval(row(seq), node => node.getBoundingClientRect().top);
  async function readRow(seq) {
    const position = await shell.$eval(row(seq), node => {
      const scroll = node.closest('.activity-transcript'), viewport = scroll.getBoundingClientRect();
      scroll.scrollTop += node.getBoundingClientRect().top - viewport.top - 3;
      const bounds = node.getBoundingClientRect();
      return {top: bounds.top, visible: Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top)};
    });
    assert.ok(position.visible >= 8, 'The reading anchor must actually be visible');
    return position.top;
  }
  assert.deepEqual(activityRequests, expectedReads);

  for (const before of [126, 86]) {
    await shell.$eval(transcript, node => {node.scrollTop = 0;});
    const path = '/api/chat-activity?before=' + before;
    const older = pauseHistory(path);
    await shell.click(chatPanel + ' .activity-more');
    await older.requested;
    const readingOldest = await readRow(before);
    older.resume();
    await shell.waitForSelector(row(before - 40));
    expectedReads.push(path);
    assert.deepEqual(activityRequests, expectedReads, 'Manual paging should continue before the previous oldest row at the default page size');
    assert.deepEqual(await chatSequences(), range(before - 40, 185));
    const afterPage = await rowTop(before);
    assert.ok(Math.abs(afterPage - readingOldest) <= 2, `Loading before ${before} moved the oldest row from ${readingOldest} to ${afterPage}`);
  }
  await assertActivityPreviewRevisions(shell);
  const turnId = 'request-200';
  const prompt = 'Loom 调用了你。';
  const commentary = '先核对调用记录。\n再检查工具状态。';
  const finalText = '已核对。<img data-unsafe-test> 是消息正文。';
  const turnItem = (seq, values) => item(seq, {turnId, turnStatus: 'running', ...values});
  turnPage = {
    items: range(250, 273).map(seq => turnItem(seq, {title: 'exec_command', status: seq === 273 ? 'running' : 'completed'})),
    context: [
      turnItem(200, {kind: 'request', title: '调用消息', text: prompt}),
      turnItem(201, {kind: 'message', title: '中间回复', phase: 'commentary', text: commentary}),
    ],
    turns: [{id: turnId, prompt, status: 'running'}], nextBefore: 250, cursor: '273-273',
  };
  await shell.setViewport({width: 1280, height: 760});
  expectedReads.push(initialRead);
  await shell.goto(origin);
  const turn = '.chat-turn[data-turn-id="request-200"]';
  const call = turn + ' .chat-turn-message[data-side="incoming"]:not([hidden])';
  const reply = turn + ' .chat-turn-message[data-side="outgoing"]';
  const footer = chatPanel + ' .chat-turn-live';
  await shell.waitForSelector(call, {visible: true});
  assert.equal((await shell.$eval(call, node => node.textContent)).trim(), prompt);
  assert.equal((await shell.$eval(reply + '[data-phase="commentary"]', node => node.textContent)).trim(), commentary);
  const edges = await shell.evaluate((first, second) => [first, second].map(selector => {
    const box = document.querySelector(selector).getBoundingClientRect();
    return {left: box.left, right: box.right};
  }), call, reply);
  assert.ok(edges[0].left > edges[1].left && edges[0].right > edges[1].right, 'Invocation should sit on the right, replies on the left');
  const liveLine = footer + ' > .chat-summary-row';
  await shell.waitForSelector(liveLine, {visible: true});
  const liveLayout = await shell.$eval(footer, async (bar, revision, nextTool) => {
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const hasScrollbar = () => ['auto', 'scroll'].includes(getComputedStyle(bar).overflowY) &&
      bar.scrollHeight > bar.clientHeight;
    const spinner = () => bar.querySelector('.chat-summary-status[data-state="running"] svg');
    const rotation = () => spinner().getAnimations({subtree: true}).find(a => a.effect.getTiming().iterations === Infinity);
    const center = () => {
      const svg = spinner(), view = svg.viewBox.baseVal, box = bar.getBoundingClientRect();
      const point = new DOMPoint(view.x + view.width / 2, view.y + view.height / 2)
        .matrixTransform(svg.querySelector('path').getScreenCTM());
      return {x: point.x - box.left, y: point.y - box.top};
    };
    const origin = center(), spin = rotation();
    let maxDrift = 0;
    function sampleCenter() {
      const {x, y} = center();
      maxDrift = Math.max(maxDrift, Math.hypot(x - origin.x, y - origin.y));
    }
    spin.pause();
    for (const fraction of [0, .25, .5, .75]) {
      spin.currentTime = spin.effect.getTiming().duration * fraction;
      sampleCenter();
    }
    spin.play();
    const initialOverflow = hasScrollbar();
    activityFeed.send(revision);
    await nextFrame();
    sampleCenter();
    const continuedOnRevision = rotation() === spin;
    activityFeed.send(nextTool);
    await nextFrame();
    const title = bar.querySelector('.chat-summary-title');
    const titleRolls = bar.getAnimations({subtree: true}).some(a =>
      a.effect.getTiming().iterations !== Infinity && a.effect.target.contains(title));
    let overflowDuringUpdate = false;
    const started = performance.now();
    do {
      sampleCenter();
      overflowDuringUpdate ||= hasScrollbar();
      await nextFrame();
    } while (performance.now() - started < 220);
    const style = getComputedStyle(bar);
    return {maxDrift, continuedOnRevision, continuedOnNextTool: rotation() === spin, titleRolls,
      initialOverflow, overflowDuringUpdate, borderVisible: parseFloat(style.borderTopWidth) > 0 &&
      style.borderTopStyle !== 'none' && style.borderTopColor !== 'rgba(0, 0, 0, 0)',
      title: title.textContent};
  }, turnItem(273, {revision: 274, title: 'exec_command', status: 'running'}),
    turnItem(274, {revision: 275, title: 'runtime_eval', status: 'running', durationMs: undefined}));
  const {maxDrift, ...liveState} = liveLayout;
  assert.ok(maxDrift < .5, 'Spinner center moved ' + maxDrift + 'px during rotation or a tool update');
  assert.deepEqual(liveState, {continuedOnRevision: true, continuedOnNextTool: true, titleRolls: true,
    initialOverflow: false, overflowDuringUpdate: false, borderVisible: true, title: 'runtime_eval'});
  await assertActivityView(liveLine, running);
  await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  assert.equal(await shell.$eval(liveLine, line => line.getAnimations({subtree: true}).length), 0,
    'Reduced motion should leave the live running status visible and still');
  await shell.emulateMediaFeatures([]);
  await shell.click(liveLine);
  assert.equal(await shell.$(footer + ' :is(details, summary, button, ol, [aria-expanded])'), null,
    'The live tool status is a single line without a dropdown');
  assert.equal(await shell.$$eval(footer + ' .chat-summary-row', nodes => nodes.length), 1);
  await shell.evaluate(() => {activityFeed.holdReady = true; activityFeed.disconnect();});
  await push(turnItem(275, {revision: 276, kind: 'reasoning', title: '思考'}),
    turnItem(276, {revision: 277, title: 'web_search', durationMs: 1200}));
  await shell.waitForFunction(() => activityFeed.opens >= 2 && activityFeed.clients.size === 1);
  assert.deepEqual(await shell.evaluate(() => activityFeed.resumes.at(-1)), ['', '275-274']);
  await shell.evaluate(() => activityFeed.ready());
  await assertActivityView(liveLine, {...finished, title: 'web_search'});
  // A later reply confirms both recovered tools have been applied before checking the live line.
  await push(turnItem(277, {title: '查看图片', beforeSeq: 251, snapshotOrder: 4}),
    turnItem(278, {title: '子代理活动', beforeSeq: 251, snapshotOrder: 3}),
    turnItem(279, {kind: 'message', phase: 'commentary', text: '继续核对。'}));
  await shell.waitForSelector(turn + ' [data-seq="279"]', {visible: true});
  assert.equal(await shell.$eval(liveLine + ' .chat-summary-title', node => node.textContent), 'web_search',
    'A backfilled tool should not replace a newer tool in the status line');
  const finalItem = turnItem(280, {kind: 'message', title: '最终回复', phase: 'final_answer', text: finalText, turnStatus: 'completed'});
  await push(finalItem);
  await shell.waitForSelector(reply + '[data-phase="final_answer"]', {visible: true});
  assert.equal((await shell.$eval(reply + '[data-phase="final_answer"]', node => node.textContent)).trim(), finalText);
  assert.equal(await shell.$(turn + ' img[data-unsafe-test]'), null);
  async function assertTurnEnded(selector, status) {
    await shell.waitForSelector(selector + '[data-status="' + status + '"]');
    await shell.waitForSelector(footer, {hidden: true});
    assert.equal(await shell.$$eval(selector + ' .chat-turn-history', nodes => nodes.some(node => node.checkVisibility())), false);
    assert.doesNotMatch(await shell.$eval(selector, node => node.innerText), /\d+\s*条活动记录/);
  }
  await assertTurnEnded(turn, 'completed');
  assert.equal((await shell.$eval(reply + '[data-phase="commentary"]', node => node.textContent)).trim(), commentary);
  assert.equal(await shell.$$eval(call, nodes => nodes.length), 1, 'A contextual request and its turn prompt must render only once');
  // A refreshed page must render stored terminal turns without bringing back the count.
  turnPage.turns[0].status = 'completed';
  turnPage.items = [...turnPage.items.slice(1), finalItem].map(item => ({...item, turnStatus: 'completed'}));
  turnPage.cursor = '280-280';
  expectedReads.push(initialRead);
  await shell.reload();
  await assertTurnEnded(turn, 'completed');
  await shell.waitForSelector(reply + '[data-phase="final_answer"]', {visible: true});
  for (const [seq, status] of [[300, 'failed'], [310, 'interrupted']]) {
    const id = 'request-' + seq;
    const selector = '.chat-turn[data-turn-id="' + id + '"]';
    const progress = turnItem(seq + 1, {turnId: id, title: 'runtime_eval'});
    await push(turnItem(seq, {turnId: id, kind: 'request', text: prompt}), progress);
    await shell.waitForSelector(liveLine, {visible: true});
    await push({...progress, revision: seq + 2, turnStatus: status, status});
    await assertTurnEnded(selector, status);
    assert.equal(await shell.$eval(selector + ' [data-seq="' + seq + '"]', node => node.innerText), prompt);
  }
  signedIn = false;
  await shell.goto(origin);
  await shell.waitForSelector('#loginForm', {visible: true});
  assert.deepEqual(activityRequests, expectedReads, 'A signed-out page must not request chat activity history');
  assert.equal(await shell.$eval('#chatActivityRail', node => node.getClientRects().length), 0);
  assert.equal(await shell.evaluate(() => activityFeed.opens), 0);
  assert.ok(queueReads >= 6);
  assert.deepEqual(errors, []);
  console.log('Session activity, chat activity rail, main call queue, composer controls, chat reading position and phone layouts passed.');
} finally {
  await browser.close();
}
