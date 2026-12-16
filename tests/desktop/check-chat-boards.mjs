import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {testGeometryPlayback} from './geometry-playback.mjs';
import {testBoardWriting} from './board-writing.mjs';
import {testBoardTracks} from './board-tracks.mjs';
import {testBoardAutoplay} from './board-autoplay.mjs';
import {testBoardConstruction} from './board-construction.mjs';
import {testConstructionRules} from './geometry-construction.mjs';
import {testBoardLabels} from './board-labels.mjs';
import {testBoardBodies} from './board-bodies.mjs';
import {root} from '../../src/tools/paths.mjs';
import {boardOperation} from '../../src/tools/chat-boards.mjs';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';
import {createHandler} from '../../src/web/server.mjs';

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-board-')),
  sessions = new LoginSessions(':memory:');
const server = http.createServer(),
  run = (request, chat = 'main') => boardOperation(fixture, chat, request);
let browser;
try {
  const spec = {operation: 'create', key: 'triangle', message: 'first', preset: 'altitudes'};
  const board = run(spec),
    id = board.id;
  assert.equal(run(spec).id, id);
  const replaySpec = {operation: 'replay', id, revision: board.revision, steps: [
    {caption: '不共线的三个点确定一个三角形。', objects: ['g1', 'g2', 'g3']},
    {caption: '每个顶点都对应一条不经过它的边。', objects: ['g4', 'g5', 'g6']},
    {caption: '过顶点且垂直于对边所在直线的直线就是高所在的直线。', objects: ['g7', 'g8', 'g9']},
    {caption: '两条高确定垂心 H', objects: ['g10']},
  ]};
  const geoReplay = run(replaySpec).replayId;
  const replayFence = token => ['```loom-board-replay', token, '```'].join('\n');
  assert.equal(run(replaySpec).replayId, geoReplay);
  assert.throws(() => run({...replaySpec, revision: 99999}), e => e.status === 400);
  assert.throws(() => run({...replaySpec, steps: replaySpec.steps.map(s => ({...s, caption: s.caption + '。'}))}), e => e.status === 409);
  assert.equal(run({operation: 'read', id}).replayId, geoReplay);
  assert.throws(() => run({...replaySpec, steps: replaySpec.steps.toReversed()}), e => e.status === 400);
  assert.throws(() => run({...replaySpec, steps: replaySpec.steps.slice(1, 2)}), e => e.status === 400);
  assert.throws(() => run({operation: 'readReplay', id: geoReplay}, 'cedar'), e => e.status === 404);
  assert.throws(
    () => run({operation: 'read', id}, 'cedar'),
    (e) => e.status === 404,
  );
  const fence = ['```loom-board', id, '```'].join('\n');
  const messages = [fence, '上方\n\n' + fence + '\n\n下方'].map((text, i) => ({
    id: 'board' + i + '-assistant',
    role: 'assistant',
    sequence: i + 2,
    text,
  }));
  let hasEarlierPage = true, activeMessageId = null;
  // Scrolling the first speaker into view must stay clear of the 96px history trigger.
  // The source button below exercises loading that earlier page separately.
  messages[0].text = [...replaySpec.steps.map(step => step.caption), fence, replayFence(geoReplay)].join('\n\n');
  const oldMessage = {id: 'old-assistant', role: 'assistant', sequence: 1, text: fence};
  const boardIndex = [{id, sequence: 1, messageId: oldMessage.id}];
  const sent = [];
  let rejectNext = false,
    afterAccepted;
  const bridge = {
    state: () => ({messages, busy: Boolean(activeMessageId), activeMessageId, boardIndex, nextBefore: hasEarlierPage ? 2 : null}),
    history: () => ({messages: [oldMessage], nextBefore: null}),
    toolbarStatus: () => ({}),
    callQueue: () => ({waiting: []}),
    submit: (...args) => {
      if (rejectNext) {
        rejectNext = false;
        throw Object.assign(new Error('fixture unavailable'), {status: 503});
      }
      afterAccepted?.();
      sent.push(args);
      return 'text';
    },
    submitAudio: (...args) => {
      sent.push(args);
      return 'audio';
    },
  };
  bridge.forChat = chat => chat === 'main' ? bridge : {...bridge, state: () => ({messages: [], busy: false})};
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Exercise cookie sessions on the test host. The numeric loopback origin
  // is reserved for the extension's separate bearer-token flow.
  const origin = 'http://localhost:' + server.address().port,
    token = sessions.issue(origin);
  server.on(
    'request',
    createHandler(
      {
        origin,
        username: 'loom',
        passwordSalt: '00'.repeat(16),
        passwordHash: '00'.repeat(32),
        loginSessions: sessions,
        businessRoot: fixture,
        overviewDatabase: path.join(fixture, 'overview.sqlite'),
        sessionRequestsDatabase: path.join(fixture, 'requests.sqlite'),
      },
      bridge,
    ),
  );
  const speechPath = '/api/boards?replay=' + geoReplay + '&speech=0';
  const auth = {headers: {Cookie: '__Host-loom-web=' + token}};
  assert.equal((await fetch(origin + speechPath)).status, 401);
  assert.equal((await fetch(origin + speechPath.replace('/api/', '/api/chat/cedar/'), auth)).status, 404);
  assert.equal((await fetch(origin + speechPath.replace('speech=0', 'speech=99'), auth)).status, 404);
  assert.equal((await fetch(origin + speechPath.replace(geoReplay, board.replayId), auth)).status, 404);
  assert.ok(run({operation:'readReplay', id:board.replayId}).steps.every(step => step.caption === ''));
  const waves = await Promise.all([0, 1].map(async () => {
    const response = await fetch(origin + speechPath, auth);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'audio/wav');
    return Buffer.from(await response.arrayBuffer());
  }));
  assert.equal(waves[0].toString('ascii', 8, 12), 'WAVE');
  assert.ok(waves[0].length > 8000);
  assert.deepEqual(waves[0], waves[1]);
  const cache = path.join(fixture, 'state/chat-boards/narration');
  assert.equal(fs.readdirSync(cache).length, 1);
  browser = await createRequire(path.join(root, 'runtime/mermaid/package.json'))('puppeteer-core').launch({
    executablePath: chromiumPath(),
    headless: true,
    pipe: true,
  });
  const page = await browser.newPage();
  await page.setViewport({width: 1100, height: 880});
  await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
  await testBoardAutoplay(browser, origin, run({operation: 'readReplay', id: geoReplay}), waves[0]);
  // First the board is visible only in the list. Its source message is published below.
  const originalTexts = messages.map(message => message.text);
  for (const message of messages) message.text = '先前的画板见列表。';
  await page.goto(origin);
  const gallery = '#railBoardList loom-chat-board[data-board-id="' + id + '"]';
  async function assertBottomAligned(boardSelector) {
    const gap = await page.$eval(boardSelector, board =>
      document.getElementById('composer').getBoundingClientRect().bottom - board.getBoundingClientRect().bottom);
    assert.ok(Math.abs(gap) <= 1, 'The board and composer bottom edges differ by ' + gap + ' CSS pixels');
  }
  await page.waitForFunction(s => {
    const board = document.querySelector(s);
    return board?.inView && board.record.replayId && board.surface.querySelector('.board-point');
  }, {}, gallery);
  await assertBottomAligned(gallery);
  assert.deepEqual(await page.$eval(gallery, board => [
    Boolean(board.replay), Boolean(board.record.replaySnapshot),
    localStorage.getItem('loom-board-played:main/' + board.dataset.boardId),
    board.surface.querySelectorAll('[data-object]').length,
  ]), [false, false, null, 10]);
  // Replay audio follows the account default on both initial and repeat plays.
  const listContext = await browser.createBrowserContext();
  try {
    const listPage = await listContext.newPage();
    await listPage.setViewport({width: 1100, height: 880});
    await listPage.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await listPage.goto(origin);
    await listPage.waitForSelector(gallery + ' .board-point', {visible: true});
    await listPage.click(gallery + ' .board-replay-open');
    await listPage.waitForSelector(gallery + ' loom-board-replay');
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', p => Boolean(p.narration.enabled || p.narration.request)), true);
    await listPage.click(gallery + ' [aria-label="返回最新版"]');
    await listPage.click('#openGlobalSettings');
    assert.equal(await listPage.$('#settingsDialog #notificationToggle'), null);
    assert.equal(await listPage.$('#boardAutoNarrate, #businessChatLimit'), null);
    await listPage.waitForSelector('#globalSettingsDialog #notificationToggle', {visible: true});
    await listPage.click('#globalSettingsDialog label[for^="field-trigger-"]');
    await listPage.keyboard.press('End');
    await listPage.keyboard.press('Escape');
    assert.equal(await listPage.$eval('#boardDefaultSpeed', select =>
      select.value === '1' && select.closest('dialog').open &&
      select.parentElement.querySelector('.picker-field') === document.activeElement), true);
    await listPage.click('#boardDefaultSpeed ~ .picker-field');
    await listPage.click('#globalSettingsDialog [role="option"][data-id="2"]');
    assert.equal(await listPage.$eval('#boardAutoReplay', el => el.checked), true);
    await listPage.click('#boardAutoReplay');
    assert.notEqual(await listPage.evaluate(() => document.documentElement.dataset.boardPlaybackRate), '1.5');
    await listPage.click('#closeGlobalSettings');
    await listPage.click('#openGlobalSettings');
    assert.equal(await listPage.$eval('#boardDefaultSpeed', el => el.value), '1');
    assert.equal(await listPage.$eval('#boardAutoReplay', el => el.checked), true);
    await listPage.select('#boardDefaultSpeed', '1.5');
    await listPage.click('#saveGlobalSettings');
    await listPage.waitForFunction(() => document.documentElement.dataset.boardPlaybackRate === '1.5' &&
      !document.querySelector('#globalSettingsDialog').open);
    const phoneContext = await browser.createBrowserContext();
    try {
      await phoneContext.overridePermissions(origin, ['notifications']);
      const mobile = await phoneContext.newPage();
      await mobile.setViewport({width: 390, height: 844, isMobile: true, hasTouch: true});
      await mobile.evaluateOnNewDocument(() => {
        localStorage.setItem('loom-web-reply-notifications', 'on');
        navigator.serviceWorker.register = async () => { throw new Error('Push unavailable in fixture'); };
      });
      await mobile.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
      await mobile.goto(origin);
      await mobile.waitForSelector('#phoneChatTools #openGlobalSettings', {visible: true});
      await mobile.tap('#phoneChatTools #openGlobalSettings');
      await mobile.waitForSelector('#globalSettingsDialog[open]', {visible: true});
      await mobile.tap('#closeGlobalSettings');
      await mobile.waitForFunction(() => document.documentElement.dataset.boardPlaybackRate === '1.5' &&
        document.documentElement.dataset.boardAutoReplay === 'true');
      await mobile.setViewport({width: 1100, height: 880});
      await mobile.click('#openGlobalSettings');
      await mobile.waitForSelector('#globalSettingsDialog[open]', {visible: true});
      await mobile.waitForFunction(() => document.querySelector('#notificationNote').textContent.includes('后台推送暂不可用'));
      assert.ok(await mobile.$eval('#notificationToggle', toggle => {
        const note = document.getElementById(toggle.getAttribute('aria-describedby')).getBoundingClientRect();
        const label = toggle.labels[0].getBoundingClientRect(), control = toggle.getBoundingClientRect();
        return toggle.checked && note.width <= 1 && note.height <= 1 &&
          Math.abs(label.top + label.height / 2 - control.top - control.height / 2) <= 1;
      }), 'A background push failure should leave the notification label and switch aligned on one row');
      assert.equal(await mobile.$eval('#boardDefaultSpeed', el => el.value), '1.5');
      assert.equal(await mobile.$eval('#boardAutoReplay', el => el.checked), true);
      await mobile.click('#boardDefaultSpeed ~ .picker-field');
      assert.equal(await mobile.$eval('.field-options:not([hidden])', menu => {
        const r = menu.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
          menu.querySelector('[aria-selected="true"]').textContent === '1.5×';
      }), true);
      await mobile.click('.field-options:not([hidden]) [role="option"][data-id="3"]');
      assert.equal(await mobile.$eval('#boardDefaultSpeed ~ .picker-field', b => b.textContent), '2×');
      await mobile.click('#closeGlobalSettings');
      assert.equal(await mobile.evaluate(() => document.documentElement.dataset.boardPlaybackRate), '1.5');
    } finally { await phoneContext.close(); }
    await listPage.click(gallery + ' .board-replay-open');
    await listPage.waitForFunction(() => document.querySelector('loom-board-replay')?.narration.enabled);
    await listPage.waitForFunction(() => document.querySelector('loom-board-replay')?.narration.started);
    assert.deepEqual(await listPage.$eval(gallery + ' loom-board-replay', p =>
      [p.rate, p.narration.media.playbackRate, p.narration.media.preservesPitch]), [1.5, 1.5, true]);
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', async player => {
      const step = player.index;
      player.elapsed = player.duration;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return player.narration.waiting && player.index === step;
    }), true);
    await listPage.reload();
    await listPage.waitForSelector(gallery + ' .board-point', {visible: true});
    await listPage.click(gallery + ' .board-replay-open');
    await listPage.waitForSelector(gallery + ' loom-board-replay');
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', player => player.narration.enabled), true);
    await listPage.click('#openGlobalSettings');
    await listPage.click('#boardAutoReplay');
    await listPage.click('#saveGlobalSettings');
    await listPage.waitForFunction(() => document.documentElement.dataset.boardAutoReplay === 'false');
    await listPage.reload();
    await listPage.waitForSelector(gallery + ' .board-point', {visible: true});
    await listPage.click(gallery + ' .board-replay-open');
    await listPage.waitForSelector(gallery + ' loom-board-replay');
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', player => Boolean(player.narration.enabled)), false);
    assert.equal(await listPage.$(gallery + ' loom-board-replay button[title]'), null);
    const speedControl = gallery + ' .board-speed';
    if (await listPage.$eval(gallery + ' .board-replay-more', b => b.checkVisibility()))
      await listPage.click(gallery + ' .board-replay-more');
    const sound = gallery + ' .board-sound-toggle';
    const soundPaint = () => listPage.$eval(sound, b => getComputedStyle(b).boxShadow);
    await listPage.mouse.move(0, 0);
    const idleSound = await soundPaint();
    await listPage.hover(sound);
    assert.notEqual(await soundPaint(), idleSound, 'Give the narration button the same hover feedback as other controls');
    await listPage.mouse.move(0, 0);
    assert.equal(await soundPaint(), idleSound);
    assert.equal(await listPage.$eval(speedControl, el => el.textContent), '1.5×');
    for (const rate of ['2', '1', '1.25', '1.5']) {
      await listPage.click(speedControl);
      assert.equal(await listPage.$eval(speedControl, el => el.textContent), rate + '×');
      assert.ok(await listPage.$eval(speedControl, field => {
        const rect = field.getBoundingClientRect();
        const adjacent = field.closest('loom-board-replay').querySelector('.board-sound-toggle').getBoundingClientRect();
        return rect.height === adjacent.height && rect.right <= adjacent.left && field.scrollWidth <= field.clientWidth;
      }), rate + '× fits beside the sound button');
    }
    await listPage.keyboard.press('Enter');
    const drawingRate = await listPage.$eval(gallery + ' loom-board-replay', async player => {
      player.elapsed = 0;
      const start = performance.now();
      await new Promise(resolve => setTimeout(resolve, 200));
      return player.elapsed / (performance.now() - start);
    });
    assert.ok(drawingRate > 1.5 && drawingRate < 2.5, 'Drawing follows the selected 2× speed');
    await listPage.click(gallery + ' [aria-label="听讲解"]');
    await listPage.waitForFunction(() => {
      const narration = document.querySelector('loom-board-replay')?.narration;
      return narration?.started && narration.media.playbackRate === 2;
    });
    assert.equal(await listPage.$eval(gallery + ' .board-sound-toggle', el => getComputedStyle(el).outlineStyle), 'none');
    await listPage.keyboard.press('Tab');
    await listPage.keyboard.down('Shift');
    await listPage.keyboard.press('Tab');
    await listPage.keyboard.up('Shift');
    assert.equal(await listPage.$eval(gallery + ' .board-sound-toggle', el => el.matches(':focus-visible') &&
      getComputedStyle(el).outlineStyle === 'solid'), true);
    assert.equal(await listPage.$eval('#boardDefaultSpeed', el => el.value), '1.5');
    await listPage.click(speedControl);
    await listPage.click(speedControl);
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', p => p.narration.media.playbackRate), 1.25);
    await listPage.click(gallery + ' [aria-label="关闭讲解"]');
    assert.equal(await listPage.$eval(gallery + ' loom-board-replay', p => Boolean(p.narration.source || p.narration.enabled)), false);
    await listPage.click(gallery + ' [aria-label="返回最新版"]');
    await listPage.click(gallery + ' .board-replay-open');
    await listPage.waitForFunction(() => document.querySelector('loom-board-replay')?.rate === 1.5);
    await listPage.click('#openGlobalSettings');
    await listPage.select('#boardDefaultSpeed', '1');
    await listPage.click('#saveGlobalSettings');
    await listPage.waitForFunction(() => document.documentElement.dataset.boardPlaybackRate === '1');
  } finally { await listContext.close(); }
  messages.forEach((message, index) => { message.text = originalTexts[index]; });
  const panel = '[data-id="board1-assistant"] loom-chat-board';
  const manualContext = await browser.createBrowserContext();
  try {
    const manualPage = await manualContext.newPage();
    await manualPage.setViewport({width: 1100, height: 880});
    await manualPage.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await manualPage.goto(origin);
    await manualPage.waitForFunction(s => {
      const board = document.querySelector(s);
      return board?.inView && board.record.replayId && board.surface.querySelector('.board-point');
    }, {}, panel);
    assert.deepEqual(await manualPage.$eval(panel, board => [board.autoReplayEnabled, Boolean(board.replay),
      Boolean(board.record.replaySnapshot), board.surface.querySelectorAll('[data-object]').length]), [false, false, false, 10]);
    await manualPage.click(panel + ' .board-replay-open');
    await manualPage.waitForSelector(panel + '[data-replaying] loom-board-replay');
    assert.equal(await manualPage.$eval(panel + ' loom-board-replay', p => Boolean(p.narration.enabled)), false);
    await manualPage.click('#openGlobalSettings');
    assert.equal(await manualPage.$eval('#boardAutoReplay', el => el.checked), false);
    await manualPage.click('#boardAutoReplay');
    await manualPage.click('#saveGlobalSettings');
    await manualPage.waitForFunction(() => document.documentElement.dataset.boardAutoReplay === 'true');
  } finally { await manualContext.close(); }
  await page.reload();
  async function checkReplayStrip(selector) {
    await page.waitForSelector(selector + ' loom-board-replay', {visible: true});
    const state = await page.$eval(selector, board => {
      const player = board.replay, surface = board.surface.getBoundingClientRect();
      const buttons = [...player.querySelectorAll('button')].filter(b => b.checkVisibility());
      const strip = player.querySelector('.board-strip').getBoundingClientRect();
      return [player.closest('.board-command-items') === board.replayButton.parentElement,
        !player.querySelector('.board-step-progress, progress, [role="progressbar"]'),
        player.position.checkVisibility() && player.position.textContent === (player.index + 1) + ' / ' + player.snapshot.steps.length,
        strip.top > surface.top && strip.top - surface.top < 16 && strip.right <= surface.right && strip.left >= surface.left,
        buttons.includes(player.toggle), buttons.some(b => b.ariaLabel === '返回最新版'),
        buttons.every(b => Math.abs(b.getBoundingClientRect().top - strip.top) < 1),
        player.caption.hidden, !board.replayButton.checkVisibility()];
    });
    assert.ok(state.every(Boolean), JSON.stringify(state));
  }
  await checkReplayStrip(panel + '[data-replaying]');
  await page.waitForSelector(gallery + ' .board-point', {visible: true});
  assert.equal(await page.$eval(gallery, board => board.hasAttribute('data-replaying')), false);
  assert.equal(await page.$eval('loom-chat-board[data-replaying]', b => b.contains(document.activeElement)), false);
  const speaker = (await page.waitForFunction(() => [...document.querySelectorAll('loom-board-replay')]
    .find(player => player.narration.enabled))).asElement();
  assert.equal(await page.$$eval('loom-board-replay', players => players.filter(p => p.narration.enabled).length), 1);
  await speaker.evaluate(player => player.scrollIntoView({block: 'nearest', behavior: 'instant'}));
  if (await speaker.evaluate(player => player.narration.blocked)) {
    if (await speaker.$eval('.board-replay-more', b => b.checkVisibility())) await speaker.click('.board-replay-more');
    await speaker.click('.board-sound-toggle');
  }
  await page.waitForFunction(p => p.narration.started && p.narration.media.currentTime > 0, {}, speaker);
  assert.ok(await page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const buffer = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes.buffer);
    return buffer.getChannelData(0).some(sample => Math.abs(sample) > 0.01);
  }, waves[0].toString('base64')));
  async function pressSpeakerControl(selector) {
    await (await speaker.$(selector)).focus();
    await page.keyboard.press('Space');
  }
  await pressSpeakerControl('button[aria-label="暂停"]');
  await page.waitForFunction(p => p.narration.media.paused, {}, speaker);
  await pressSpeakerControl('button[aria-label="下一步"]');
  assert.equal(await speaker.evaluate(p => Boolean(p.narration.source)), false);
  await pressSpeakerControl('button[aria-label="继续播放"]');
  await page.waitForFunction(p => p.narration.started && !p.narration.media.paused && p.narration.index === 1, {}, speaker);
  await pressSpeakerControl('button[aria-label="返回最新版"]');
  await page.waitForFunction(p => !p.narration.source && p.narration.media.paused, {}, speaker);
  await page.$eval('#messageScroll', list => { list.scrollTop = list.scrollHeight; });
  await page.waitForFunction(() => !document.querySelector('loom-chat-board[data-replaying]'));
  await page.waitForSelector(panel + ' .board-point', {visible: true});
  async function waitForTools(view) {
    await page.waitForSelector(view + ' .board-more', {visible: true});
  }
  async function checkTools(view, hasReplay = true) {
    await waitForTools(view);
    const layout = await page.$eval(view, board => {
      const rect = selector => board.querySelector(selector).getBoundingClientRect();
      const canvas = rect('.board-surface'), dock = rect('.board-tools'), zoom = rect('.board-command-items');
      return {
        replay: board.replayButton.checkVisibility(),
        closed: board.moreButton.ariaExpanded === 'false' && !board.palette.checkVisibility(),
        right: canvas.right - zoom.right, top: zoom.top - canvas.top,
        bottom: canvas.bottom - dock.bottom, offset: (canvas.left + canvas.right - dock.left - dock.right) / 2,
        inside: dock.width < canvas.width && zoom.left >= canvas.left && zoom.bottom < dock.top && rect('.board-stage').height === canvas.height,
        labels: [...board.querySelectorAll('.board-command-items button')].filter(b => b.checkVisibility()).map(b => b.ariaLabel),
        tools: [...board.querySelectorAll('.board-tools button')].filter(b => b.checkVisibility()).map(b => b.ariaLabel),
      };
    });
    assert.equal(layout.replay, hasReplay);
    assert.ok(layout.closed && layout.inside && Math.abs(layout.offset) <= 1 &&
      [layout.top, layout.right, layout.bottom].every(n => n > 0 && n <= 12), JSON.stringify(layout));
    for (const label of ['缩小画布', '放大画布', '锁定画布缩放', '适应画布']) assert.ok(layout.labels.includes(label));
    assert.equal(layout.labels.includes('回放绘制过程'), hasReplay);
    assert.ok(layout.labels.includes('全屏') || layout.labels.includes('退出全屏'));
    assert.deepEqual(layout.tools, ['手形', '选择', '画笔', '文字', '矩形', '椭圆', '菱形', '箭头', '更多工具']);
    assert.equal(await page.$(view + ' .board-controls [title]'), null);
  }
  await checkTools(panel);
  await checkTools(gallery);
  assert.equal(await page.$eval('#railBoardList', list => list.children.length), 1);
  assert.equal(await page.$('[data-id="old-assistant"]'), null);
  const railLayout = await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    return [rect('railBoards').height > rect('railMonitor').height,
      Math.abs(rect('railBoards').width - rect('railMonitor').width) < 1,
      rect('chatActivityToggle').right <= rect('queueToggle').left + 1];
  });
  assert.deepEqual(railLayout, [true, true, true]);
  assert.ok(await page.$eval('#railSessions', panel =>
    panel.parentElement.id === 'chatActivityRail' && panel.nextElementSibling.id === 'railMonitor'));
  async function chooseChat(id) {
    await page.click('#chatSession');
    await page.click('#chatOptions [data-id="' + id + '"]');
  }
  const headerEdges = await page.evaluate(() => {
    const edge = (selector, side) => getComputedStyle(document.querySelector(selector))
      .getPropertyValue('border-block-' + side);
    return [edge('#chatActivityPanel', 'start'), edge('#railBoardsTitle', 'end')];
  });
  assert.match(headerEdges[0], /^1px solid /);
  assert.equal(headerEdges[1], headerEdges[0]);
  const titleBars = await page.$$eval('#chatActivityRail .rail-header', bars => bars.map(bar => {
    const range = document.createRange();
    range.selectNodeContents(bar.querySelector('.rail-panel-title') || bar);
    const text = range.getBoundingClientRect(), box = bar.getBoundingClientRect();
    return {height: box.height, inset: text.left - box.left, center: (text.top + text.bottom - box.top - box.bottom) / 2};
  }));
  assert.equal(titleBars.length, 4);
  assert.ok(titleBars.every(bar => bar.height === titleBars[0].height &&
    Math.abs(bar.inset - titleBars[0].inset) <= 1 && Math.abs(bar.center) <= 1.5), JSON.stringify(titleBars));
  const oldScroll = await page.$eval('#messageScroll', el => el.scrollTop);
  await page.click(gallery + ' .board-more');
  assert.ok(await page.$eval(gallery, board => board.palette.checkVisibility() && board.moreButton.ariaExpanded === 'true'));
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(gallery, board => board.palette.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  assert.ok(await page.$eval(gallery, board => board.palette.hidden && document.activeElement === board.moreButton));
  await page.click(gallery + ' .board-more');
  const playbackSlot = selector => page.$eval(selector, board => {
    const surface = board.surface.getBoundingClientRect();
    const button = (board.replay?.toggle ?? board.replayButton).getBoundingClientRect();
    return [surface.width, surface.height, surface.right - button.right, button.top - surface.top, button.width, button.height];
  });
  const initialSlot = await playbackSlot(gallery);
  const playBox = await (await page.$(gallery + ' .board-replay-open')).boundingBox();
  const clickPlayback = () => page.mouse.click(playBox.x + playBox.width / 2, playBox.y + playBox.height / 2);
  await clickPlayback();
  await checkReplayStrip(gallery + '[data-replaying]');
  assert.deepEqual(await playbackSlot(gallery), initialSlot, 'Pause replaces Play without shifting the drawing');
  assert.equal(await page.$eval(gallery + ' loom-board-replay', p => Boolean(p.narration.enabled)), true);
  assert.equal(await page.$$eval('loom-chat-board[data-replaying]', boards => boards.length), 1);
  await clickPlayback();
  assert.ok(await page.$(gallery + ' .board-play[aria-label="继续播放"]'));
  assert.deepEqual(await playbackSlot(gallery), initialSlot);
  // On a short rail preview a tall triangle must still fill the drawing area and keep A visible.
  await page.$eval(gallery, board => {
    board.surface.style.height = '280px';
    board.style.width = '316px';
    board.replay.seek(1);
  });
  await page.waitForFunction(selector => {
    const board = document.querySelector(selector);
    const toolbar = board.querySelector('.board-command-items').getBoundingClientRect();
    const top = board.surface.querySelector('[data-object="g1"] [data-label-ax]').getBoundingClientRect();
    const base = board.surface.querySelector('[data-object="g2"] circle').getBoundingClientRect();
    return top.height > 0 && top.top >= toolbar.bottom && base.top - top.top >= board.surface.clientHeight / 2;
  }, {}, gallery);
  const smallSlot = await playbackSlot(gallery);
  await page.click(gallery + ' .board-replay-more');
  assert.deepEqual(await playbackSlot(gallery), smallSlot);
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval(gallery + ' .board-replay-more', b => b.ariaExpanded), 'false');
  await page.$eval(gallery, board => {
    board.surface.style.removeProperty('height');
    board.style.removeProperty('width');
  });
  await clickPlayback();
  assert.ok(await page.$(gallery + ' .board-play[aria-label="暂停"]'));
  await page.keyboard.press('Escape');
  await page.waitForSelector(gallery + ':not([data-replaying]) .board-point', {visible: true});
  assert.deepEqual(await playbackSlot(gallery), initialSlot);
  await checkTools(panel);
  await checkTools(gallery);
  for (const target of [gallery, panel]) {
    assert.ok(await page.$(target + ' [data-tool="hand"][aria-pressed="true"] use[href="#lucide-hand"]'));
  }
  await page.click(gallery + ' [data-tool="select"]');
  await page.click(gallery + ' button[aria-label="放大画布"]');
  assert.equal(await page.$eval('#messageScroll', el => el.scrollTop), oldScroll);
  const leftView = await page.$eval(panel, el => [el.scale, ...el.center]);
  const galleryHit = await page.$(gallery + ' [data-object="g1"] circle.hit');
  const hit = await galleryHit.boundingBox();
  const leftPoint = () => page.$eval(panel + ' [data-object="g1"] circle.hit', node => node.getAttribute('cx'));
  const beforePreview = await leftPoint();
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.mouse.down();
  await page.mouse.move(hit.x + hit.width / 2 + 18, hit.y + hit.height / 2 + 13, {steps: 3});
  assert.notEqual(await leftPoint(), beforePreview);
  await page.$eval(gallery, view => view.surface.releasePointerCapture(view.drag.pointer));
  await page.mouse.up();
  assert.equal(await leftPoint(), beforePreview, 'Cancelling a drag clears its preview in both views');
  assert.deepEqual(await page.$eval(panel, el => [el.scale, ...el.center]), leftView);
  assert.equal(await page.$eval('#messageScroll', el => el.scrollTop), oldScroll);
  await page.click(gallery + ' .board-commands button[aria-controls="messageScroll"]');
  await page.waitForFunction(() => {
    const board = document.querySelector('[data-id="old-assistant"] loom-chat-board');
    return board?.record?.doc && Math.abs(board.getBoundingClientRect().top -
      document.querySelector('#messageScroll').getBoundingClientRect().top) < 45;
  });
  hasEarlierPage = false;
  await page.click('#jumpButton');
  const boardButton = (label) => panel + ' button[aria-label="' + label + '"]';
  await checkTools(panel);
  assert.deepEqual(await page.$eval(panel + ' .board-commands .board-replay-open', b =>
    [b.checkVisibility(), b.innerText.trim(), b.querySelector('use')?.getAttribute('href'), b.ariaLabel, b.title]),
    [true, '', '#lucide-play', '回放绘制过程', '']);
  await page.focus(panel + ' .board-more');
  await page.keyboard.press('Enter');
  assert.ok(await page.$eval(panel, board => board.palette.checkVisibility()));
  await page.keyboard.press('Space');
  await checkTools(panel);
  const percentage = () => page.$eval(panel + ' .board-zoom-value', (e) => e.textContent);
  const fittedPercentage = await percentage();
  const border = (selector) => page.$eval(selector, (e) => {
    const style = getComputedStyle(e);
    return [style.borderTopWidth, style.borderTopColor];
  });
  await page.focus('#messageInput');
  const inputFocus = await border('#composer');
  assert.equal(inputFocus[0], '1px');
  const surface = panel + ' .board-surface';
  const chatScroll = () => page.$eval('#messageScroll', async e => {
    // Wait for the preceding wheel or focus scroll and composer layout to settle.
    let last = e.scrollTop, stable = 0;
    for (let i = 0; i < 60 && stable < 4; i++) {
      await new Promise(requestAnimationFrame);
      stable = last === e.scrollTop ? stable + 1 : 0;
      last = e.scrollTop;
    }
    return last;
  });
  await page.hover(surface);
  const beforeReading = await chatScroll();
  await page.mouse.wheel({deltaY: -60});
  await page.waitForFunction(top => document.querySelector('#messageScroll').scrollTop < top, {}, beforeReading);
  assert.equal(await percentage(), fittedPercentage);
  await page.click(panel + ' [data-tool="select"]');
  await page.click(surface, {offset: {x: 12, y: 74}});
  assert.deepEqual(await border(panel), inputFocus);
  const beforeZoom = await chatScroll();
  await page.mouse.wheel({deltaY: -60});
  await page.waitForFunction((s, initial) => document.querySelector(s + ' .board-zoom-value').textContent !== initial, {}, panel, fittedPercentage);
  assert.equal(await chatScroll(), beforeZoom);
  const zoomedPercentage = await percentage();
  const zoomLock = boardButton('锁定画布缩放');
  await page.click(zoomLock);
  const lockedView = await page.$eval(panel, b => [b.scale, ...b.center]);
  for (const view of [panel, gallery]) {
    assert.deepEqual(await page.$eval(view, b => [
      b.scale, b.zoomLock.ariaPressed, b.zoomLock.querySelector('use').getAttribute('href'),
      b.querySelectorAll('.board-zoom button:disabled').length,
    ]), [lockedView[0], 'true', '#lucide-lock', 4]);
  }
  await page.hover(surface);
  const lockedScroll = await chatScroll();
  await page.mouse.wheel({deltaY: 120});
  assert.equal(await chatScroll(), lockedScroll);
  assert.deepEqual(await page.$eval(panel, b => [b.scale, ...b.center]), lockedView);
  await page.click(zoomLock);
  assert.equal(await page.$eval(zoomLock + ' use', e => e.getAttribute('href')), '#lucide-lock-open');
  await page.focus('#messageInput');
  await page.hover(surface);
  await page.$eval('#messageScroll', el => { el.scrollTop = Math.min(el.scrollTop, el.scrollHeight - el.clientHeight - 80); });
  const beforeReturn = await chatScroll();
  const visibleSurface = await page.$eval(surface, el => {
    const rect = el.getBoundingClientRect(), viewport = document.getElementById('messageScroll').getBoundingClientRect();
    return [rect.x + rect.width / 2, (Math.max(rect.top, viewport.top) + Math.min(rect.bottom, viewport.bottom)) / 2];
  });
  await page.mouse.move(...visibleSurface);
  await page.mouse.wheel({deltaY: 60});
  await page.waitForFunction(top => document.querySelector('#messageScroll').scrollTop > top, {}, beforeReturn);
  assert.equal(await percentage(), zoomedPercentage);
  assert.equal(await page.$(panel + ' strong'), null);
  assert.equal(await page.$eval(panel + ' .board-foot', (e) => e.checkVisibility()), false);
  assert.equal(await page.$eval(boardButton('适应画布') + ' use', (e) => e.getAttribute('href')), '#lucide-scan');
  await page.click(panel + ' .board-zoom-value');
  assert.equal(await percentage(), '100%');
  await page.click(boardButton('放大画布'));
  assert.equal(await percentage(), '125%');
  await page.click(boardButton('缩小画布'));
  assert.equal(await percentage(), '100%');
  await page.click(boardButton('适应画布'));
  assert.equal(await percentage(), fittedPercentage);
  await page.click(boardButton('全屏'));
  await page.waitForSelector(boardButton('退出全屏'), {visible: true});
  assert.equal(await page.$eval(panel, (e) => document.fullscreenElement === e), true);
  await checkTools(panel);
  await page.click(boardButton('更多工具'));
  await page.focus(panel + ' [data-tool="rotation"]');
  await page.keyboard.press('Escape');
  await checkTools(panel);
  await page.click(boardButton('退出全屏'));
  await page.waitForFunction(() => !document.fullscreenElement);
  assert.deepEqual(
    await page.$eval(panel, (e) => [e.previousElementSibling.textContent, e.nextElementSibling.textContent]),
    ['上方', '下方'],
  );
  await page.waitForSelector('[data-id="board0-assistant"] loom-chat-board .board-point');
  const node = (id) => panel + ' [data-object="' + id + '"]';
  async function position(target) {
    await page.$eval(panel, async (e) => {
      e.scrollIntoView({block: 'nearest', behavior: 'instant'});
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    return page.evaluate((selector) => {
      const b = document.querySelector(selector).getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    }, target);
  }
  async function blankPoint(boardSelector) {
    return page.$eval(boardSelector + ' .board-surface', surface => {
      surface.scrollIntoView({block: 'nearest', behavior: 'instant'});
      const rect = surface.getBoundingClientRect();
      for (const fy of [.12, .5, .8]) {
        for (const fx of [.05, .25, .8]) {
          const point = [rect.left + fx * rect.width, rect.top + fy * rect.height];
          if (document.elementFromPoint(...point) === surface) return point;
        }
      }
      throw Error('No visible blank canvas point');
    });
  }
  const draftChip = '#draftBoardRefs .board-reference';
  const waitForChip = (label) => page.waitForFunction((selector, label) =>
    [...document.querySelectorAll(selector)].some(chip => chip.checkVisibility() && chip.innerText.includes(label)), {timeout: 8000}, draftChip, label);
  await waitForChip('整张画板');
  await page.mouse.click(...(await blankPoint(gallery)));
  await page.waitForSelector(draftChip, {hidden: true});
  await page.mouse.click(...(await blankPoint(gallery)));
  await waitForChip('整张画板');
  assert.equal(await page.$eval(draftChip + ' .board-reference-copy > span', name => name.textContent), board.document.title);
  await page.evaluate(() => postChatMessage('main', '看这张画板', []));
  assert.deepEqual(sent.pop().at(-1), {id, revision: board.revision, selected: null});
  await page.click(draftChip + ' button');
  await page.evaluate(() => postChatMessage('main', '不带画板', []));
  assert.equal(sent.pop().length, 3);
  const peerPoint = () => page.$eval(gallery + ' [data-object="g1"] circle.hit', el =>
    [el.getAttribute('cx'), el.getAttribute('cy')]);
  const initialPeer = await peerPoint();
  const p = await position(node('g1') + ' circle.hit');
  await page.waitForFunction(
    (p) => document.elementFromPoint(...p)?.closest('[data-object]')?.dataset.object === 'g1',
    {},
    p,
  );
  await page.mouse.move(...p);
  await page.mouse.down();
  await page.mouse.move(p[0] + 20, p[1] + 45, {steps: 6});
  assert.notDeepEqual(await peerPoint(), initialPeer, 'The second view must change before pointerup');
  assert.equal(run({operation: 'read', id}).revision, board.revision);
  assert.equal(await page.$eval(gallery, el => el.record.undo.length), 0);
  await page.mouse.up();
  assert.equal(await page.$eval(gallery, el => el.record.undo.length), 1);
  const revision = () => run({operation: 'read', id}).revision;
  async function saved(n) {
    try {
      await page.waitForFunction(
        (s, n) => document.querySelector(s).record?.revision >= n,
        {timeout: 15000}, // Label preflight starts a separate Chromium process.
        panel,
        n,
      );
    } catch (e) {
      throw Error(
        'Expected revision ' +
          n +
          ': ' +
          (await page.$eval(panel, (el) =>
            [
              el.innerText,
              el.record?.error,
              el.selected,
              el.mode,
              JSON.stringify(el.record?.doc?.geometry.nodes[0]),
            ].join(' | '),
          )),
        {cause: e},
      );
    }
  }
  await saved(2);
  assert.ok(await page.$(gallery + ' [data-object="g1"].selected'));
  await page.mouse.click(...(await blankPoint(gallery)));
  assert.equal(await page.$(panel + ' [data-object].selected'), null);
  assert.equal(await page.$(gallery + ' [data-object].selected'), null);
  await waitForChip('画板改动');
  const mobileContext = await browser.createBrowserContext();
  async function openMobileChat() {
    const tab = await mobileContext.newPage();
    await tab.setViewport({width: 390, height: 844, isMobile: true, hasTouch: true});
    await tab.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await tab.goto(origin);
    await tab.waitForSelector('#draftBoardRefs[data-references]');
    return tab;
  }
  const phoneTab = await openMobileChat();
  const sibling = await openMobileChat();
  await sibling.waitForSelector(draftChip + '[data-changed]', {visible: true});
  await phoneTab.bringToFront();
  await phoneTab.tap(draftChip + '[data-changed] button');
  await phoneTab.waitForSelector(draftChip, {hidden: true});
  await sibling.waitForSelector(draftChip, {hidden: true});
  await sibling.close();
  await phoneTab.close();
  const reopened = await openMobileChat();
  assert.equal(await reopened.$eval('#draftBoardContext', el => el.hidden), true, 'Closing and reopening the phone chat must keep a dismissed edit out of the composer');
  await reopened.evaluate(() => postChatMessage('main', '手机重开后发送', []));
  assert.equal(sent.pop().length, 3, 'A dismissed board revision must also stay out of the submitted message');
  await reopened.close();
  await page.bringToFront();
  await waitForChip('画板改动');
  await page.click(draftChip + ' button');
  await page.evaluate(() => postChatMessage('main', '不带这次改动', []));
  assert.equal(sent.pop().length, 3);
  assert.equal(await page.$eval('#draftBoardContext', group => group.hidden), true);
  assert.deepEqual(await page.$eval(panel, view => [view.record.revision, view.record.undo.length]), [2, 1]);
  const original = run({operation: 'read', id, revision: 1}),
    moved = run({operation: 'read', id});
  assert.notDeepEqual(original.values.g10, moved.values.g10);
  assert.deepEqual(moved.userChanges.modified, ['g1']);
  await page.click(boardButton('更多工具'));
  await page.click(panel + ' [data-tool="midpoint"]');
  assert.ok(await page.$eval(panel, board => board.palette.hidden && board.mode === 'midpoint' &&
    board.moreButton.ariaPressed === 'true' && !board.moreButton.title && board.moreButton.getAttribute('aria-description').includes('中点')));
  // Pick B and C without clicking the overlapping altitude.
  for (const id of ['g2', 'g3']) await page.mouse.click(...(await position(node(id) + ' circle.hit')));
  await saved(3);
  const updated = await openMobileChat();
  assert.match(await updated.$eval(draftChip + '[data-changed]', el => el.innerText), /第 3 版/);
  // A tab left open before the upgrade still has its last dismissal in session storage.
  const omissionKey = 'loom-board-omitted:main:' + id;
  await updated.evaluate(key => sessionStorage.setItem(key, '3'), omissionKey);
  await updated.reload();
  await updated.waitForSelector('#draftBoardRefs[data-references]');
  assert.equal(await updated.$eval('#draftBoardContext', el => el.hidden), true);
  assert.equal(await updated.evaluate(key => localStorage.getItem(key), omissionKey), '3');
  await mobileContext.close();
  await page.bringToFront();
  await page.click(boardButton('更多工具'));
  await page.click(panel + ' [data-tool="segment"]');
  for (const id of ['g1', 'g11']) await page.mouse.click(...(await position(node(id) + ' circle.hit')));
  await saved(4);
  const read = run({operation: 'read', id});
  assert.deepEqual(read.document.geometry.nodes.at(-1).parents, ['g1', 'g11']);
  assert.equal(read.document.geometry.nodes.at(-2).label, 'M');
  await page.click(panel + ' [data-tool="text"]');
  const b = await page.$eval(panel + ' .board-surface', (el) => el.getBoundingClientRect().toJSON());
  await page.mouse.click(b.x + 35, b.y + 75);
  await page.waitForSelector(panel + ' .board-text-editor textarea:focus');
  await page.keyboard.type('midpoint');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.sendCharacter('中点');
  await page.keyboard.press('Enter');
  await saved(5);
  assert.ok(await page.$(panel + ' [data-tool="text"][aria-pressed="true"]'));
  await page.mouse.click(b.x + 35, b.y + 130);
  await page.waitForSelector(panel + ' .board-text-editor textarea:focus');
  assert.equal(await page.$eval(panel + ' .board-text-editor textarea', el => el.value), '');
  await page.keyboard.press('Escape');
  assert.ok(await page.$(panel + ' [data-tool="hand"][aria-pressed="true"]'));
  const [annotation] = run({operation: 'read', id}).document.marks;
  assert.equal(annotation.text, 'midpoint\n中点');
  const selected = annotation.id;
  assert.equal(sent.length, 0);
  await page.reload();
  await page.waitForSelector(panel + ' .board-annotation');
  assert.deepEqual(await page.$$eval(panel + ' .board-annotation tspan', rows => rows.map(n => n.textContent)), ['midpoint', '中点']);
  await page.type('#messageInput', '这是什么？');
  await page.click('#sendButton');
  await page.waitForFunction(() => !document.querySelector('#messageInput').value);
  assert.deepEqual(sent[0].at(-1), {id, revision: 5, selected});
  const pinned = sent[0].at(-1);
  await page.evaluate(() =>
    postChatMessage('main', '', [], {audio: new File(['sound'], 'voice.webm', {type: 'audio/webm'})}),
  );
  assert.deepEqual(sent[1].at(-1), pinned);
  const next = structuredClone(run({operation: 'read', ...pinned}).document);
  next.title = '继续作图';
  run({operation: 'save', id, baseRevision: 5, document: next});
  assert.equal(run({operation: 'read', ...pinned}).document.title, '三角形的垂心');
  assert.equal(run({operation: 'read', id}).document.marks[0].id, selected);
  assert.throws(
    () => run({operation: 'save', id, baseRevision: 5, document: board.document}),
    (e) => e.status === 409,
  );
  assert.equal(revision(), 6);
  await page.setViewport({width: 390, height: 780});
  await page.reload();
  await page.waitForSelector(panel + ' .board-point', {visible: true});
  assert.ok(await page.$eval(panel, (e) => e.clientWidth > 160 && e.clientWidth <= 390));
  assert.equal(await page.$eval(panel + ' .board-surface', (e) => e.getAttribute('aria-label')), '继续作图');
  const architecture = run({
    operation: 'create',
    key: 'architecture',
    message: 'second',
    document: {title: '服务架构', marks: []},
  });
  messages[1].text = fence.replace(id, architecture.id);
  await page.setViewport({width: 1100, height: 960});
  await page.reload();
  await page.waitForFunction(
    (s) => document.querySelector(s + ' .board-surface')?.getAttribute('aria-label') === '服务架构',
    {},
    panel,
  );
  await checkTools(panel, false);
  assert.equal(await page.$(panel + ' select'), null);
  assert.ok(await page.$$eval(panel + ' .board-tools button', (all) =>
    all.every(b => !b.title && b.getAttribute('aria-label') && b.querySelector('svg') && !b.textContent)));
  assert.equal(await page.$eval(panel + ' [data-tool="midpoint"]', e => e.checkVisibility()), false);
  const tool = async (key) => page.click(panel + ' [data-tool="' + key + '"]');
  const sketchButton = boardButton('手绘样式');
  async function canvasPoint(fx, fy) {
    await page.$eval(panel + ' .board-surface', (el) =>
      el.scrollIntoView({block: 'nearest', behavior: 'instant'}),
    );
    return page.$eval(
      panel + ' .board-surface',
      (el, fx, fy) => {
        const r = el.getBoundingClientRect();
        return [r.x + r.width * fx, r.y + r.height * fy];
      },
      fx,
      fy,
    );
  }
  async function place(kind, label, fx, fy) {
    await tool(kind);
    await page.mouse.click(...(await canvasPoint(fx, fy)));
    assert.equal(await page.$(panel + ' .board-text-editor:not([hidden])'), null);
    await page.click(boardButton('改名称'));
    await page.keyboard.type(label);
    await page.keyboard.press('Enter');
  }
  await place('rectangle', 'Client', 0.22, 0.45);
  await saved(3);
  await tool('ellipse');
  await page.click(boardButton('更多工具'));
  await page.click(sketchButton);
  await page.mouse.click(...(await canvasPoint(0.74, 0.5)));
  assert.equal(await page.$(panel + ' .board-text-editor:not([hidden])'), null);
  await page.click(boardButton('改名称'));
  await page.keyboard.type('Service');
  await page.keyboard.press('Enter');
  await saved(5);
  const readDiagram = () => run({operation: 'read', id: architecture.id});
  let [client, service] = readDiagram().document.marks;
  assert.equal(client.appearance, 'clean');
  assert.deepEqual([client.width,client.height],[120/50,58/50]);
  assert.equal(service.appearance, 'sketch');
  assert.deepEqual([client.label, service.label], ['Client', 'Service']);
  await tool('connector');
  for (const m of [client, service])
    await page.mouse.click(...(await position(node(m.id) + ' .diagram-paper')));
  await saved(6);
  const connector = readDiagram().document.marks.at(-1);
  assert.deepEqual([connector.from, connector.to], [client.id, service.id]);
  const wire = node(connector.id) + ' .diagram-hit',
    sketch = node(service.id) + ' .diagram-ink.sketch';
  const pathOf = (s) => page.$eval(s, (el) => el.getAttribute('d'));
  const beforeWire = await pathOf(wire),
    beforeSketch = await pathOf(sketch);
  await tool('select');
  const center = await position(node(service.id) + ' .diagram-paper');
  await page.mouse.move(...center);
  await page.mouse.down();
  await page.mouse.move(center[0] - 22, center[1] + 32, {steps: 5});
  await page.mouse.up();
  await saved(7);
  assert.notEqual(await pathOf(wire), beforeWire);
  assert.equal(await pathOf(sketch), beforeSketch);
  assert.deepEqual(await page.$eval(node(service.id) + ' .diagram-selection', (e) => {
    const s = getComputedStyle(e);
    return [s.strokeWidth, s.stroke, s.vectorEffect];
  }), [...inputFocus, 'non-scaling-stroke']);
  assert.equal(await page.$eval(sketch, (e) => getComputedStyle(e).strokeWidth), '1.15px');
  const handle = await position(node(service.id) + ' .diagram-handle');
  await page.mouse.move(...handle);
  await page.mouse.down();
  await page.mouse.move(handle[0] + 28, handle[1] + 15, {steps: 5});
  await page.mouse.up();
  await saved(8);
  assert.ok(readDiagram().document.marks.find((m) => m.id === service.id).width > service.width);
  assert.equal(sent.length, 2);
  await page.reload();
  await page.waitForSelector(sketch);
  await tool('select');
  await page.mouse.click(...(await position(node(service.id) + ' .diagram-paper')));
  await page.type('#messageInput', '这个节点做什么？');
  await page.click('#sendButton');
  await page.waitForFunction(() => !document.querySelector('#messageInput').value);
  assert.deepEqual(sent.at(-1).at(-1), {id: architecture.id, revision: 8, selected: service.id});
  const pinnedShape = run({operation: 'read', ...sent.at(-1).at(-1)});
  const invalid = structuredClone(pinnedShape.document);
  invalid.marks = invalid.marks.filter((m) => m.id !== client.id);
  assert.throws(
    () => run({operation: 'save', id: architecture.id, baseRevision: 8, document: invalid}),
    (e) => e.status === 400,
  );
  const palette = await page.$eval(panel, (board) =>
    [board, board.querySelector('.board-surface'), board.querySelector('.diagram-ink')].map((e, i) => {
      const s = getComputedStyle(e);
      return [s.color, s.backgroundColor, s.stroke][i].match(/\d+/g)?.map(Number);
    }),
  );
  for (const [red, green, blue] of palette) assert.ok(red === green && green === blue);
  await page.click(boardButton('删除所选'));
  await saved(9);
  const selectedRef = () =>
    page.evaluate(async () => (await import('/chat-board.mjs')).messageReference('main'));
  const beforeNavigation = await selectedRef();
  const previousPanel = '[data-id="board0-assistant"] loom-chat-board';
  await page.click(previousPanel + ' .board-more');
  await page.click(previousPanel + ' [data-tool="midpoint"]');
  await page.click(previousPanel + ' [data-tool="select"]');
  const corner = await page.$eval(previousPanel + ' .board-surface', (el) => {
    el.scrollIntoView({block: 'center', behavior: 'instant'});
    const r = el.getBoundingClientRect();
    return [r.left + 12, r.top + 74];
  });
  await page.mouse.move(...corner);
  const beforePan = await page.$eval(previousPanel, b => b.center);
  await page.mouse.down({button: 'middle'});
  await page.mouse.move(corner[0] + 33, corner[1] + 22);
  await page.mouse.up({button: 'middle'});
  assert.notDeepEqual(await page.$eval(previousPanel, b => b.center), beforePan);
  const previousViewport = () => page.$eval(previousPanel, b => [b.scale, ...b.center]);
  const panned = await previousViewport();
  await page.mouse.wheel({deltaY: -90});
  await page.waitForFunction((s, old) => document.querySelector(s).scale !== old, {}, previousPanel, panned[0]);
  const zoomedView = await previousViewport();
  assert.deepEqual(await selectedRef(), beforeNavigation);
  assert.deepEqual(
    readDiagram().document.marks.map((m) => m.id),
    [client.id],
  );
  assert.equal(run({operation: 'read', ...sent.at(-1).at(-1)}).document.marks.length, 3);
  // A fresh phone has no per-tab selection; actual changes still follow the chat.
  await page.evaluate(() => sessionStorage.removeItem('loom-board:main'));
  const cdp = await page.createCDPSession();
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await page.reload();
  await page.waitForSelector(panel + ' .diagram-paper', {visible: true});
  await checkTools(panel, false);
  // A mobile browser without element fullscreen can still use the whole
  // viewport. A subsequent native rotation must not turn the drawing twice.
  await page.$eval(panel, board => {
    board.requestFullscreen = undefined;
    window.orientationCalls = [];
    Object.defineProperties(screen.orientation, {
      lock: {configurable: true, value: async mode => { orientationCalls.push(mode); }},
      unlock: {configurable: true, value: () => orientationCalls.push('unlock')},
    });
  });
  await page.tap(boardButton('全屏'));
  await page.waitForSelector(panel + '[data-fullscreen="page"] .board-screen[data-turned]', {visible:true});
  const phoneFrame = () => page.$eval(panel, b => [b.screenFrame.clientWidth, b.screenFrame.clientHeight]);
  assert.deepEqual(await phoneFrame(), [780, 390]);
  await page.setViewport({width: 780, height: 390, isMobile: true, hasTouch: true, isLandscape: true});
  await page.waitForSelector(panel + ' .board-screen:not([data-turned])', {visible:true});
  assert.deepEqual(await phoneFrame(), [780, 390]);
  await page.tap(boardButton('退出全屏'));
  await page.waitForSelector(boardButton('全屏'), {visible:true});
  assert.deepEqual(await page.evaluate(() => orientationCalls), ['landscape', 'unlock']);
  await page.$eval(panel, board => {
    delete board.requestFullscreen;
    delete screen.orientation.lock;
    delete screen.orientation.unlock;
  });
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await checkTools(panel, false);
  await page.tap(panel + ' .board-more');
  await page.waitForSelector(panel + ' .board-palette', {visible: true});
  await page.tap(panel + ' .board-more');
  await checkTools(panel, false);
  assert.equal(
    await page.$eval(panel + ' .board-surface', (e) => e.getAttribute('aria-label')),
    readDiagram().document.title,
  );
  assert.equal(await selectedRef(), null);
  const scale = () => page.$eval(panel, (e) => e.scale);
  const oldScale = await scale(),
    [cx, cy] = await canvasPoint(0.5, 0.55);
  const touch = (type, offset) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: offset.map((d, i) => ({x: cx + d, y: cy, id: i + 1})),
    });
  await page.tap(zoomLock);
  const beforePinch = await page.$eval(panel, b => b.center);
  await touch('touchStart', [-24, 24]);
  await touch('touchMove', [-36, 60]);
  await touch('touchEnd', []);
  assert.equal(await scale(), oldScale);
  assert.notDeepEqual(await page.$eval(panel, b => b.center), beforePinch);
  await page.tap(zoomLock);
  await touch('touchStart', [-24, 24]);
  await touch('touchMove', [-48, 48]);
  await touch('touchEnd', []);
  assert.ok((await scale()) > oldScale * 1.6);
  assert.equal(readDiagram().revision, 9);
  assert.equal(await selectedRef(), null);
  // Pinching a fitted single rectangle can cover the whole phone viewport.
  // Restore actual size and verify the paper before panning on blank space.
  await page.tap(panel + ' .board-zoom-value');
  assert.equal(await scale(), 50);
  const actual = await page.$eval(panel + ' .diagram-paper', n => n.getBoundingClientRect().width);
  assert.ok(Math.abs(actual - 120) < 1);
  const panStart = await blankPoint(panel);
  const cameraBefore = await page.$eval(panel, (e) => e.center);
  const single = (type, p) =>
    cdp.send('Input.dispatchTouchEvent', {type, touchPoints: p ? [{x: p[0], y: p[1], id: 1}] : []});
  await single('touchStart', panStart);
  await single('touchMove', [panStart[0] + 20, panStart[1] - 18]);
  await single('touchEnd');
  assert.notDeepEqual(await page.$eval(panel, (e) => e.center), cameraBefore);
  assert.deepEqual(readDiagram().document.marks[0], client);
  assert.equal(readDiagram().revision, 9);
  assert.equal(await selectedRef(), null);
  assert.equal(await page.$(panel + ' .diagram-handle'), null);
  // A second real edit on another board is pending. An extra edit arrives while the first message is submitted.
  const userEdit = (boardId, title) => {
    const current = run({operation: 'read', id: boardId});
    return boardOperation(
      fixture,
      'main',
      {
        operation: 'save',
        id: boardId,
        baseRevision: current.revision,
        document: {...current.document, title},
      },
      'user',
    );
  };
  const other = userEdit(id, '第二张画板');
  const sendPhone = (chat = 'main') => page.evaluate((chat) => postChatMessage(chat, '继续看图', []), chat);
  await waitForChip('第二张画板');
  await sendPhone('cedar');
  assert.equal(sent.at(-1).length, 3);
  rejectNext = true;
  await assert.rejects(() => sendPhone());
  afterAccepted = () => {
    afterAccepted = null;
    userEdit(architecture.id, '稍后提交的修改');
  };
  await sendPhone();
  assert.deepEqual(sent.at(-1).at(-1), {
    id,
    revision: other.revision,
    selected: null,
    alsoChanged: [{id: architecture.id, revision: 9, selected: null}],
  });
  await waitForChip('稍后提交的修改');
  await page.evaluate(() =>
    postChatMessage('main', '', [], {audio: new File(['sound'], 'voice.webm', {type: 'audio/webm'})}),
  );
  assert.deepEqual(sent.at(-1).at(-1), {id: architecture.id, revision: 10, selected: null});
  await sendPhone();
  assert.equal(sent.at(-1).length, 3);
  const lettering = run({
    operation: 'create',
    key: 'lettering',
    message: 'third',
    document: {
      title: '手绘文字',
      marks: [
        {
          id: 'mlabel',
          type: 'shape',
          shape: 'rectangle',
          x: 0,
          y: 0,
          width: 3.8,
          height: 1.1,
          label: '画板 Board',
          appearance: 'sketch',
        },
        {id: 'mplain', type: 'text', x: -1.5, y: -1.1, text: '规整文字 Plain'},
      ],
    },
  });
  messages[1].text = fence.replace(id, lettering.id);
  await page.setViewport({width: 1100, height: 920, isMobile: false, hasTouch: false});
  await page.reload();
  await checkReplayStrip(panel + '[data-replaying]');
  await page.waitForSelector(panel + ':not([data-replaying]) .board-more', {visible: true});
  await page.waitForSelector(node('mlabel') + ' .diagram-label tspan', {visible: true});
  await tool('text');
  await page.click(boardButton('更多工具'));
  await page.click(sketchButton);
  await page.mouse.click(...(await canvasPoint(0.28, 0.24)));
  await page.keyboard.sendCharacter('中英 ABC 龘');
  await page.keyboard.press('Enter');
  await saved(2);
  const savedText = run({operation: 'read', id: lettering.id}).document.marks.at(-1);
  assert.equal(savedText.appearance, 'sketch');
  assert.equal(savedText.text, '中英 ABC 龘');
  assert.ok(!Object.hasOwn(run({operation: 'read', id: lettering.id}).document.marks[1], 'appearance'));

  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  async function printedFonts(selector) {
    const dom = await cdp.send('DOM.getDocument');
    const {nodeId} = await cdp.send('DOM.querySelector', {nodeId: dom.root.nodeId, selector});
    return (await cdp.send('CSS.getPlatformFontsForNode', {nodeId})).fonts.filter((f) => f.glyphCount > 0);
  }
  async function assertHandwriting() {
    for (const [selector, expected] of [
      [node('mlabel') + ' tspan', '画板 Board'],
      [node(savedText.id), '中英 ABC 龘'],
    ]) {
      await page.waitForSelector(selector, {visible: true});
      await page.$eval(selector, (e) => {
        e.getBoundingClientRect();
        return document.fonts.ready.then(() => true);
      });
      assert.equal(await page.$eval(selector, (e) => e.textContent), expected);
      const fonts = await printedFonts(selector);
      assert.ok(
        fonts.length && fonts.every((f) => f.isCustomFont && /xiaolai/i.test(f.postScriptName)),
        JSON.stringify(fonts),
      );
    }
    const plain = await printedFonts(node('mplain'));
    assert.ok(plain.length && plain.every((f) => !f.isCustomFont));
  }
  await assertHandwriting();
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await page.reload();
  await assertHandwriting();
  const colored = run({
    operation: 'create',
    key: 'colored',
    message: 'palette',
    document: {
      title: '画板配色',
      geometry: {
        version: 1, nextId: 5,
        nodes: [
          {id: 'g1', type: 'point', parents: [], x: -2, y: -1, label: 'A', color: '#127744'},
          {id: 'g2', type: 'point', parents: [], x: 2, y: -1, label: 'B'},
          {id: 'g3', type: 'segment', parents: ['g1', 'g2'], label: '', color: '#335577'},
          {id: 'g4', type: 'midpoint', parents: ['g1', 'g2'], label: 'M', color: '#AA3355'},
        ],
      },
      marks: [
        {id: 'mhill', type: 'stroke', points: [[-2, 0], [0, 1], [2, 0]], fill: '#99CC66', color: '#338844'},
        {id: 'mpen', type: 'stroke', points: [[0, 0], [1, 0]], color: '#FF9900'},
        {id: 'mt', type: 'text', x: 0, y: 1, text: '草地', color: '#224422'},
        {id: 'ma', type: 'shape', shape: 'ellipse', x: -2, y: 2, width: 1, height: 1, label: 'A',
          fill: '#103050', color: '#225577', appearance: 'sketch'},
        {id: 'mb', type: 'shape', shape: 'rectangle', x: 2, y: 2, width: 1, height: 1, label: 'B', fill: '#F0FFFF'},
        {id: 'mlink', type: 'connector', from: 'ma', to: 'mb', color: '#885522'},
      ],
    },
  });
  const badColor = structuredClone(colored.document);
  badColor.marks[0].fill = 'url(#paint)';
  assert.throws(() => run({operation: 'save', id: colored.id, baseRevision: 1, document: badColor}),
    (error) => error.status === 400);
  messages[1].text = fence.replace(id, colored.id);
  async function assertColors() {
    await page.waitForSelector(node('mhill') + ':is(polygon)');
    for (const [selector, property, rgb] of [
      [node('mhill'), 'fill', '153, 204, 102'],
      [node('mpen'), 'stroke', '255, 153, 0'],
      [node('mt'), 'fill', '34, 68, 34'],
      [node('ma') + ' .diagram-paper', 'fill', '16, 48, 80'],
      [node('ma') + ' .diagram-label', 'fill', '255, 255, 255'],
      [node('mb') + ' .diagram-label', 'fill', '0, 0, 0'],
      [node('ma') + ' .diagram-ink', 'stroke', '34, 85, 119'],
      [node('mlink') + ' .diagram-ink', 'stroke', '136, 85, 34'],
      [node('g1') + ' text', 'fill', '18, 119, 68'],
      [node('g3') + ' line:not(.hit)', 'stroke', '51, 85, 119'],
      [node('g4') + ' circle:not(.hit)', 'stroke', '170, 51, 85'],
    ]) {
      assert.equal(await page.evaluate((s, prop) => getComputedStyle(document.querySelector(s))[prop], selector, property), 'rgb(' + rgb + ')');
    }
  }
  await page.reload();
  await checkReplayStrip(panel + '[data-replaying]');
  async function waitForInk(selector) {
    await page.waitForFunction(s => {
      const path = document.querySelector(s);
      if (!path) return false;
      const offset = parseFloat(getComputedStyle(path).strokeDashoffset);
      return offset > 0 && offset < path.getTotalLength();
    }, {polling: 'raf'}, selector);
  }
  await waitForInk(node('mhill') + '[data-tracing]');
  await waitForInk(node('mpen') + '[data-tracing]');
  await waitForInk(node('ma') + '[data-tracing] .diagram-ink');
  await waitForInk(node('mlink') + '[data-tracing] .diagram-ink');
  await page.waitForSelector(panel + ':not([data-replaying]) .board-more', {visible: true});
  await assertColors();
  const readColored = () => run({operation: 'read', id: colored.id});
  const wirePath = () => pathOf(node('mlink') + ' .diagram-hit');
  const shapeCenter = (id) => position(node(id) + ' .diagram-paper');
  // A touch starting on a movable object should pan without picking up the object.
  assert.ok(await page.$(panel + ' [data-tool="hand"][aria-pressed="true"]'));
  const [handX, handY] = await shapeCenter('ma');
  const beforeHand = await page.$eval(panel, b => [b.record.doc, b.record.undo.length, b.selected]);
  const beforeCenter = await page.$eval(panel, b => b.center);
  await single('touchStart', [handX, handY]);
  await single('touchMove', [handX + 18, handY + 12]);
  await single('touchEnd');
  assert.notDeepEqual(await page.$eval(panel, b => b.center), beforeCenter);
  assert.deepEqual(await page.$eval(panel, b => [b.record.doc, b.record.undo.length, b.selected]), beforeHand);
  assert.equal(readColored().revision, 1);
  await page.tap(boardButton('适应画布'));
  await tool('select');
  // Adding a second finger to a pending node move discards the preview and starts a pinch.
  const [firstX, firstY] = await shapeCenter('ma');
  await single('touchStart', [firstX, firstY]);
  await single('touchMove', [firstX + 15, firstY + 10]);
  await page.waitForFunction((s) => document.querySelector(s).drag?.moved, {}, panel);
  const fingers = (type, gap) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: [{id: 1, x: firstX + 15, y: firstY + 10}, {id: 2, x: firstX + gap, y: firstY + 10}],
  });
  const scaleBeforePinch = await scale();
  await fingers('touchStart', 70);
  await fingers('touchMove', 90);
  await single('touchEnd');
  const pinchedScale = await scale();
  assert.ok(pinchedScale > scaleBeforePinch);
  assert.equal(readColored().revision, 1);
  await page.reload();
  await assertColors();
  await tool('select');
  assert.equal(await scale(), pinchedScale);
  let expectedRevision = 1;
  for (const id of ['ma', 'mb']) {
    const [x, y] = await shapeCenter(id);
    const pathBefore = await wirePath();
    const camera = await page.$eval(panel, (e) => e.center);
    const original = readColored().document.marks.find((m) => m.id === id);
    await single('touchStart', [x, y]);
    await single('touchMove', [x + 3, y + 2]);
    await single('touchEnd');
    assert.equal((await selectedRef()).selected, id);
    assert.equal(readColored().revision, expectedRevision);
    assert.ok(await page.$(node(id) + ' .diagram-selection'));
    assert.equal(await page.$(node(id) + ' .diagram-handle'), null);
    const [dragX, dragY] = await shapeCenter(id);
    await single('touchStart', [dragX, dragY]);
    await single('touchMove', [dragX + 14, dragY + 20]);
    await page.waitForFunction((s) => document.querySelector(s).drag?.moved, {}, panel);
    assert.notEqual(await wirePath(), pathBefore);
    await single('touchEnd');
    await saved(++expectedRevision);
    const moved = readColored().document.marks.find((m) => m.id === id);
    assert.ok(moved.x > original.x && moved.y < original.y);
    assert.deepEqual({...moved, x: original.x, y: original.y}, original);
    assert.deepEqual(await page.$eval(panel, (e) => e.center), camera);
    assert.deepEqual(await selectedRef(), {id: colored.id, revision: expectedRevision, selected: id});
  }
  const phoneEdits = readColored();
  const emptyTouch = await blankPoint(panel);
  const beforeCancel = await page.$eval(panel, b => b.center);
  await single('touchStart', emptyTouch);
  await single('touchMove', [emptyTouch[0] + 20, emptyTouch[1] + 10]);
  await page.waitForSelector(panel + ' .board-marquee', {visible: true});
  await single('touchCancel');
  assert.equal(await page.$(panel + ' .board-marquee'), null);
  assert.deepEqual(await page.$eval(panel, b => b.center), beforeCancel);
  assert.equal((await selectedRef()).selected, 'mb');
  await single('touchStart', await blankPoint(panel));
  await single('touchEnd');
  assert.equal(await selectedRef(), null);
  await waitForChip('画板改动');
  await single('touchStart', await blankPoint(panel));
  await single('touchEnd');
  await waitForChip('整张画板');
  assert.deepEqual(await selectedRef(), {id: colored.id, revision: expectedRevision, selected: null});
  await page.tap(draftChip + ':first-child button');
  assert.equal(await selectedRef(), null);
  assert.equal(readColored().revision, phoneEdits.revision);
  await page.setViewport({width: 1100, height: 920, isMobile: false, hasTouch: false});
  await page.reload();
  await assertColors();
  assert.deepEqual(await page.$eval(panel, (e) => e.record.doc.marks), phoneEdits.document.marks);
  await page.click(boardButton('更多工具'));
  await tool('point');
  await page.mouse.click(...(await canvasPoint(0.8, 0.8)));
  await saved(expectedRevision + 1);
  const coloredEdit = readColored();
  assert.deepEqual(coloredEdit.document.geometry.nodes.slice(0, 4), colored.document.geometry.nodes);
  assert.deepEqual(coloredEdit.document.marks, phoneEdits.document.marks);
  assert.deepEqual(coloredEdit.userChanges.modified, ['ma', 'mb']);
  await tool('select');
  const withShift = async gesture => {
    await page.keyboard.down('Shift');
    try { await gesture(); } finally { await page.keyboard.up('Shift'); }
  };
  await page.evaluate(() => sessionStorage.setItem('loom-board:main:multi', '1'));
  await page.mouse.click(...(await position(node('ma') + ' .diagram-paper')));
  const clickB = async () => page.mouse.click(...(await position(node('mb') + ' .diagram-paper')));
  await withShift(clickB);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'mb']);
  await withShift(clickB);
  assert.deepEqual(await selectedRef(), {id: colored.id, revision: coloredEdit.revision, selected: 'ma'});
  await clickB();
  assert.deepEqual(await selectedRef(), {id: colored.id, revision: coloredEdit.revision, selected: 'mb'});
  await page.mouse.click(...(await position(node('ma') + ' .diagram-paper')));
  await withShift(clickB);
  const selectedChip = '#draftBoardRefs .board-reference:not([data-changed])';
  await page.waitForFunction((s) => document.querySelectorAll(s).length === 2, {}, selectedChip);
  const checkGroup = async () => {
    assert.equal(await page.$$eval(panel + ' .diagram-selection', els => els.length), 1);
    assert.equal(await page.$(panel + ' :is(.diagram-handle,.board-selected-path,[data-object] .diagram-selection)'), null);
    assert.ok(await page.$eval(panel, view => {
      const rect = view.surface.querySelector('.board-group-selection').getBoundingClientRect();
      return [...view.surface.querySelectorAll('[data-object].selected')].every(object => {
        const b = (object.querySelector('.diagram-paper, .hit + *') ?? object).getBoundingClientRect();
        return rect.left < b.left && rect.top < b.top && rect.right > b.right && rect.bottom > b.bottom;
      });
    }));
  };
  await checkGroup();
  await page.focus('#messageInput');
  assert.deepEqual(await border(panel), inputFocus);
  assert.deepEqual(await page.$$eval(selectedChip + ' .board-reference-copy > span', els => els.map(e => e.textContent)), ['A', 'B']);
  // This board was zoomed and panned before reloading. Refit it to reach the outer point.
  assert.deepEqual(await previousViewport(), zoomedView);
  await page.click(previousPanel + ' [aria-label="适应画布"]');
  const otherPoint = previousPanel + ' [data-object="g2"] circle.hit';
  await page.click(previousPanel + ' [data-tool="select"]');
  await withShift(() => page.click(otherPoint));
  await page.waitForFunction((s) => document.querySelectorAll(s).length === 3, {}, selectedChip);
  await page.reload();
  await page.waitForSelector(selectedChip + ' button', {visible: true});
  assert.equal(await page.$('#multiBoardRefs'), null);
  const draft = await selectedRef();
  assert.equal(draft.id, id);
  assert.equal(draft.selected, 'g2');
  assert.deepEqual(draft.alsoSelected, [{id: colored.id, revision: coloredEdit.revision, selected: 'mb', selectedIds: ['ma', 'mb']}]);
  rejectNext = true;
  await assert.rejects(() => sendPhone());
  assert.deepEqual(await selectedRef(), draft);
  await sendPhone();
  const submitted = sent.at(-1).at(-1);
  assert.deepEqual(submitted.alsoSelected, draft.alsoSelected);
  assert.deepEqual(run({operation: 'read', ...submitted.alsoSelected[0]}).selectedIds, ['ma', 'mb']);
  await page.evaluate(() => postChatMessage('main', '', [], {audio: new File(['sound'], 'voice.webm', {type: 'audio/webm'})}));
  const {alsoChanged, ...explicit} = submitted;
  assert.deepEqual(alsoChanged.map(ref => ref.id), [lettering.id]);
  assert.deepEqual(sent.at(-1).at(-1), explicit);
  messages.push({id: 'multi-user', sequence: 8, role: 'user', text: '比较这些节点', board: submitted});
  const renamed = structuredClone(coloredEdit.document);
  renamed.marks.find(m => m.id === 'mb').label = '新名称';
  run({operation: 'save', id: colored.id, baseRevision: coloredEdit.revision, document: renamed});
  await page.reload();
  const sentChips = '[data-id="multi-user"] .board-reference';
  await page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => e.textContent.includes('画板配色')), {}, sentChips);
  await page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => e.textContent.includes('手绘文字')), {}, sentChips);
  assert.deepEqual(await page.$$eval(sentChips + ' .board-reference-copy > span', els => els.map(e => e.textContent)), ['B', 'A', 'B', '手绘文字']);
  await page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => e.textContent.includes('新名称')), {}, selectedChip);
  await page.click(selectedChip + ':last-child button');
  assert.deepEqual((await selectedRef()).alsoSelected[0].selected, 'ma');
  assert.equal(await page.$$eval(sentChips, els => els.length), 4);
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await page.reload();
  await page.waitForSelector('#draftBoardRefs button', {visible: true});
  await page.tap(selectedChip + ':first-child button');
  assert.equal((await selectedRef()).id, colored.id);
  await page.tap(selectedChip + ' button');
  assert.equal(await selectedRef(), null);
  assert.equal(await page.$eval('#draftBoardContext', e => e.hidden), true);
  // Exercise the floating controls, board-scoped shortcuts and native text editing.
  await page.setViewport({width: 1100, height: 920, isMobile: false, hasTouch: false});
  await page.reload();
  await page.waitForSelector(node('ma') + ' .diagram-paper');
  // Bring the lower points back into view after the phone pinch.
  await tool('select');
  await page.click(boardButton('适应画布'));
  const baseline = readColored();
  let editRevision = baseline.revision;
  const selectionCorners = async () => {
    await position(node('ma') + ' .diagram-paper');
    return page.$eval(panel, board => {
      const shape = board.querySelector('[data-object="ma"] .diagram-paper').getBoundingClientRect();
      const point = board.querySelector('[data-object="g1"] .hit + circle').getBoundingClientRect();
      return [
        [Math.floor(Math.min(shape.left, point.left)) - 8, Math.floor(Math.min(shape.top, point.top)) - 8],
        [Math.ceil(Math.max(shape.right, point.right)) + 8, Math.ceil(Math.max(shape.bottom, point.bottom)) + 8],
      ];
    });
  };
  await page.mouse.click(...(await shapeCenter('mb')));
  await withShift(async () => {
    const [start, end] = await selectionCorners();
    await page.mouse.move(...end);
    await page.mouse.down();
    await page.mouse.move(...start, {steps: 5});
    await page.mouse.up();
  });
  assert.deepEqual((await selectedRef()).selectedIds, ['mb', 'ma', 'g1']);
  await checkGroup();
  const checkTranslation = (doc, ids) => {
    const objects = d => [...d.geometry.nodes, ...d.marks];
    const delta = [];
    for (const before of objects(baseline.document)) {
      const after = objects(doc).find(n => n.id === before.id);
      if (!ids.includes(before.id)) { assert.deepEqual(after, before); continue; }
      assert.deepEqual({...after, x: before.x, y: before.y}, before);
      delta.push([after.x - before.x, after.y - before.y]);
    }
    assert.ok(delta[0][0] > 0 && delta[0][1] < 0);
    assert.ok(delta.every(([x, y]) => Math.abs(x - delta[0][0]) < 1e-8 && Math.abs(y - delta[0][1]) < 1e-8));
  };
  const [groupX,groupY] = await shapeCenter('ma');
  // Both endpoints move by the same delta. The SVG path stays local to its translated source.
  const wirePosition = () => page.$eval(node('mlink')+' .diagram-hit', el => {
    const {x,y} = el.getBoundingClientRect();
    return [x,y];
  });
  const wireBeforeGroup = await wirePosition();
  const startGroup = async () => {
    await page.mouse.move(groupX,groupY);
    await page.mouse.down();
    await page.mouse.move(groupX+18,groupY+12,{steps:4});
    await checkGroup();
    const [x,y] = await wirePosition();
    assert.ok(Math.abs(x-wireBeforeGroup[0]-18)<1 && Math.abs(y-wireBeforeGroup[1]-12)<1);
    checkTranslation(await page.$eval(panel,b=>b.drag.doc), ['ma','mb','g1']);
    assert.equal(readColored().revision, editRevision);
  };
  await startGroup();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await wirePosition(),wireBeforeGroup);
  assert.equal(readColored().revision,editRevision);
  await startGroup();
  await page.mouse.up();
  await saved(++editRevision);
  checkTranslation(readColored().document, ['ma','mb','g1']);
  assert.deepEqual((await selectedRef()).selectedIds, ['mb', 'ma', 'g1']);
  await page.click(boardButton('撤销'));
  await saved(++editRevision);
  assert.deepEqual(readColored().document,baseline.document);
  await checkGroup();
  const [cornerA, cornerB] = await selectionCorners();
  await page.mouse.move(...cornerB);
  await page.mouse.down();
  await page.mouse.move(...cornerA, {steps: 5});
  const marquee = panel + ' .board-marquee';
  assert.ok(await page.$eval(marquee, box => box.getBoundingClientRect().width > 20));
  await page.mouse.up();
  assert.equal(await page.$(marquee), null);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  assert.deepEqual(await page.$$eval(panel + ' [data-object].selected', objects => objects.map(n => n.dataset.object)), ['ma', 'g1']);
  assert.equal(readColored().revision, editRevision);
  await page.mouse.move(...cornerA);
  await page.mouse.down();
  await page.mouse.move(cornerA[0] + 12, cornerA[1] + 12);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.$(marquee), null);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  await page.keyboard.press('Delete');
  await saved(++editRevision);
  assert.ok(!readColored().document.marks.some(m => m.id === 'ma'));
  assert.ok(!readColored().document.geometry.nodes.some(n => n.id === 'g1'));
  assert.ok(readColored().document.marks.some(m => m.id === 'mb'));
  await checkTools(panel);
  await page.click(boardButton('撤销'));
  await saved(++editRevision);
  assert.deepEqual(readColored().document, baseline.document);
  await page.mouse.click(...(await shapeCenter('ma')));
  await withShift(async () => page.mouse.click(...(await position(node('g1') + ' .hit'))));
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  assert.equal(await page.$eval(boardButton('删除所选'), e => e.checkVisibility()), true);
  await page.keyboard.press('Delete');
  await saved(++editRevision);
  const deleted = readColored().document;
  assert.deepEqual(deleted.marks, baseline.document.marks.filter(m => !['ma', 'mlink'].includes(m.id)));
  assert.deepEqual(deleted.geometry.nodes, baseline.document.geometry.nodes.filter(n => !['g1', 'g3', 'g4'].includes(n.id)));
  const undoKey = async () => {
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
  };
  await page.type('#messageInput', 'x');
  await undoKey();
  assert.equal(await page.$eval('#messageInput', e => e.value), '');
  assert.equal(readColored().revision, editRevision);
  await page.$eval(panel + ' .board-surface', e => e.focus());
  await undoKey();
  await saved(++editRevision);
  assert.deepEqual(readColored().document, baseline.document);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  await page.keyboard.press('Backspace');
  await saved(++editRevision);
  assert.deepEqual(readColored().document, deleted);
  await page.click(boardButton('撤销'));
  await saved(++editRevision);
  assert.deepEqual(readColored().document, baseline.document);
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await page.waitForSelector(node('ma') + ' .diagram-paper', {visible: true});
  await page.tap(boardButton('适应画布'));
  await page.tap(panel + ' [data-tool="select"]');
  const [touchStart, touchEnd] = await selectionCorners();
  assert.ok(await page.evaluate(p => document.elementFromPoint(...p)?.matches('.board-surface'), touchStart),
    'Object controls should leave space to start a selection above the shape');
  await single('touchStart', touchStart);
  await single('touchMove', touchEnd);
  await page.waitForSelector(marquee, {visible: true});
  await single('touchEnd');
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  const holdB = async () => {
    await single('touchStart', await shapeCenter('mb'));
    await page.waitForFunction(s => document.querySelector(s).drag?.extendSelection, {}, panel);
    await single('touchEnd');
  };
  const phoneReferencesHeight = () => page.$eval('#draftBoardRefs', list => list.getBoundingClientRect().height);
  const twoReferencesHeight = await phoneReferencesHeight();
  await holdB();
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1', 'mb']);
  assert.equal(await phoneReferencesHeight(), twoReferencesHeight, 'Adding a reference should keep the phone composer height stable');
  await holdB();
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'g1']);
  assert.equal(readColored().revision, editRevision);
  await checkGroup();
  const touchCenter = await page.$eval(panel, b => b.center);
  const [tx, ty] = await shapeCenter('ma');
  await single('touchStart', [tx,ty]);
  await single('touchMove', [tx+14,ty+20]);
  await page.waitForFunction(s => document.querySelector(s).drag?.moved, {}, panel);
  await single('touchEnd');
  await saved(++editRevision);
  checkTranslation(readColored().document, ['ma','g1']);
  assert.deepEqual(await page.$eval(panel,b=>b.center),touchCenter);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma','g1']);
  await page.tap(boardButton('撤销'));
  await saved(++editRevision);
  assert.deepEqual(readColored().document,baseline.document);
  await page.tap(node('ma') + ' .diagram-paper');
  await page.tap(boardButton('删除所选'));
  await saved(++editRevision);
  assert.ok(!readColored().document.marks.some(m => m.id === 'ma'));
  await page.tap(boardButton('撤销'));
  await saved(++editRevision);
  assert.deepEqual(readColored().document, baseline.document);
  await page.setViewport({width: 1100, height: 920, isMobile: false, hasTouch: false});
  await page.waitForSelector(node('ma') + ' .diagram-paper', {visible: true});
  await tool('stroke');
  for (const height of [0.65, 0.75]) {
    const [x, y] = await canvasPoint(0.3, height);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 45, y + 8, {steps: 4});
    await page.mouse.up();
    await saved(++editRevision);
  }
  assert.equal(readColored().document.marks.length, baseline.document.marks.length + 2);
  await undoKey();
  await saved(++editRevision);
  assert.equal(readColored().document.marks.length, baseline.document.marks.length + 1);
  await undoKey();
  await saved(++editRevision);
  assert.deepEqual(readColored().document, baseline.document);
  function publishBoard(entry, sequence) {
    const messageId = 'gallery-' + sequence;
    messages.push({id: messageId, role: 'assistant', sequence, text: fence.replace(id, entry.id)});
    boardIndex.push({id: entry.id, sequence, messageId});
  }
  const waitForBoardBottom = () => page.waitForFunction(() => {
    const list = document.getElementById('railBoardList');
    return list.lastElementChild?.querySelector('loom-chat-board')?.record?.doc && list.clientHeight > 0 &&
      Math.abs(list.scrollHeight - list.clientHeight - list.scrollTop) <= 1;
  }, {timeout: 8000});
  activeMessageId = 'explain-diagram';
  const question = {id: activeMessageId + '-user', role: 'user', sequence: 10, text: '边画边讲', processing: true};
  messages.push(question);
  publishBoard(architecture, 10);
  messages.at(-1).replyTo = activeMessageId;
  await page.waitForFunction(() => document.querySelector('#railBoardList').children.length === 2);
  await waitForBoardBottom();
  const progressBoard = '[data-id="gallery-10"] loom-chat-board';
  const progressView = await page.waitForSelector(progressBoard);
  await page.waitForSelector(progressBoard + ' .diagram-shape');
  const finalRow = '[data-id="explain-diagram-assistant"]';
  assert.equal(await page.$(finalRow), null);
  messages.push({id: activeMessageId + '-assistant', role: 'assistant', sequence: 10, text: '讲解完成。'});
  activeMessageId = null;
  question.processing = false;
  await page.waitForSelector(finalRow);
  assert.equal(await progressView.evaluate((view, selector) => document.querySelector(selector) === view, progressBoard), true);
  assert.equal(await page.$(finalRow + ' loom-chat-board'), null);
  await page.$eval('#railBoardList', list => { list.scrollTop = 0; });
  await page.waitForFunction(() => document.getElementById('railBoardList').scrollTop === 0);
  await page.$eval('#railBoardList', list => { list.scrollTop = list.scrollHeight; });
  await waitForBoardBottom();
  for (const expanded of ['false', 'true']) {
    await page.click('#railSessionsTitle');
    await page.waitForSelector('#railSessionsTitle[aria-expanded="' + expanded + '"]');
    await waitForBoardBottom();
  }
  await page.setViewport({width: 1100, height: 460});
  publishBoard(lettering, 11);
  await page.waitForFunction(() => document.querySelector('#railBoardList').children.length === 3);
  await waitForBoardBottom();
  await assertBottomAligned('#railBoardList > article:last-child loom-chat-board');
  const galleryPosition = await page.$eval('#railBoardList', list => {
    list.scrollTop = Math.floor((list.scrollHeight - list.clientHeight) / 2);
    return list.scrollTop;
  });
  assert.ok(galleryPosition > 0);
  const mountedView = await page.$(gallery);
  publishBoard(colored, 12);
  messages.at(-1).text = fence + '\n\n' + messages.at(-1).text;
  messages.push({id: 'after-gallery', role: 'assistant', sequence: 13, text: '后续聊天记录\n\n'.repeat(40)});
  await page.waitForFunction(() => document.querySelector('#railBoardList').children.length === 4);
  assert.deepEqual(await page.$$eval('#railBoardList > article', cards => cards.map(c => c.dataset.boardId)),
    [id, architecture.id, lettering.id, colored.id]);
  async function checkBoardColumn() {
    const {width, boards} = await page.$eval('#railBoardList', list => {
      const style = getComputedStyle(list);
      return {
        width: list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        boards: [...list.querySelectorAll('loom-chat-board')].map(board => board.getBoundingClientRect().toJSON()),
      };
    });
    for (const [index, board] of boards.entries()) {
      assert.ok(Math.abs(board.width - width) <= 1 && board.height >= 230);
      assert.equal(board.left, boards[0].left);
      if (index) assert.ok(board.top > boards[index - 1].bottom);
    }
  }
  await checkBoardColumn();
  assert.equal(await mountedView.evaluate(el => el.isConnected), true);
  assert.equal(await page.$eval('#railBoardList', list => list.scrollTop), galleryPosition);
  await chooseChat('cedar');
  await page.waitForSelector('#railBoards[hidden]');
  assert.equal(await page.$eval('#railBoardList', list => list.children.length), 0);
  await chooseChat('main');
  await waitForBoardBottom();
  assert.equal(await page.$eval('#railBoardList', list => list.children.length), 4);
  await page.setViewport({width: 1000, height: 600});
  await page.$eval('#railBoardList', list => { list.scrollTop = 0; });
  await page.reload();
  await waitForBoardBottom();
  const lastBoard = '#railBoardList > article:last-child loom-chat-board';
  const sourceButton = lastBoard + ' .board-head button[aria-controls="messageScroll"]';
  const expandButton = lastBoard + ' .board-head button[aria-controls="railBoardList"]';
  await waitForTools(lastBoard);
  assert.equal(await page.$('#railBoardList :is(h3, header)'), null);
  assert.equal(await page.$('#messageList loom-chat-board :is(.board-source, .board-rail-expand)'), null);
  const sourceIcon = () => page.$eval(sourceButton, button =>
    [button.querySelector('use')?.getAttribute('href'), button.textContent.trim(), button.ariaLabel, button.title]);
  const expectedSource = ['#lucide-message-square-reply', '', '回到原消息', ''];
  assert.deepEqual(await sourceIcon(), expectedSource);
  const panelBounds = () => page.evaluate(() => ['railMonitor', 'railBoards'].map(id => {
    const rect = document.getElementById(id).getBoundingClientRect();
    return [rect.top, rect.height];
  }));
  const railView = () => page.$eval(lastBoard, board => {
    const list = document.getElementById('railBoardList');
    const chat = document.getElementById('messageScroll').getBoundingClientRect();
    const surface = board.surface.getBoundingClientRect(), toolbar = board.querySelector('.board-command-items').getBoundingClientRect();
    return {height: surface.height, right: surface.right - toolbar.right, top: toolbar.top - surface.top,
      listTop: list.scrollTop, chatWidth: chat.width, chatTop: document.getElementById('messageScroll').scrollTop,
      full: !!document.fullscreenElement, scale: board.scale, visibleCards: [...list.children].filter(c => c.checkVisibility()).length};
  });
  const beforeExpand = await railView();
  const beforePanels = await panelBounds();
  assert.ok(beforeExpand.right >= 0 && beforeExpand.right < 12 && beforeExpand.top >= 0 && beforeExpand.top < 12);
  await page.click(expandButton);
  const expanded = await railView();
  await assertBottomAligned(lastBoard);
  assert.deepEqual(await panelBounds(), beforePanels);
  assert.ok(await page.$eval(lastBoard, board => {
    const list = document.getElementById('railBoardList');
    const bounds = list.getBoundingClientRect(), card = board.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(list).paddingBottom);
    return card.width > bounds.width * .9 && card.height > 0 && card.top >= bounds.top && card.top - bounds.top < 8 &&
      Math.abs(bounds.bottom - inset - card.bottom) <= 1;
  }), 'The expanded board should fill the board list within its original panel');
  assert.deepEqual([expanded.full, expanded.visibleCards, expanded.chatWidth, expanded.chatTop, expanded.scale],
    [false, 1, beforeExpand.chatWidth, beforeExpand.chatTop, beforeExpand.scale]);
  assert.equal(await page.$eval(expandButton, button => button.ariaLabel), '返回画板列表');
  await page.hover(expandButton);
  assert.equal(await page.$eval(expandButton, button => getComputedStyle(button).outlineStyle), 'none');
  await page.focus(sourceButton);
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(expandButton, button => button.matches(':focus-visible') && getComputedStyle(button).outlineStyle !== 'none'));
  await page.focus('#chatWidthSeparator');
  await page.keyboard.press('ArrowLeft');
  assert.ok((await railView()).chatWidth < expanded.chatWidth);
  await page.keyboard.press('ArrowRight');
  await page.click(expandButton);
  assert.deepEqual(await railView(), beforeExpand);
  await page.click(expandButton);
  assert.ok(await page.$eval(sourceButton, button => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }));
  await page.click(sourceButton);
  await page.waitForFunction(id => {
    const target = document.querySelector('[data-id="gallery-12"] loom-chat-board[data-board-id="' + id + '"]');
    return target && Math.abs(target.getBoundingClientRect().top - document.querySelector('#messageScroll').getBoundingClientRect().top) < 12;
  }, {}, colored.id);
  assert.deepEqual(await sourceIcon(), expectedSource);
  assert.equal(await page.$eval(expandButton, button => button.ariaExpanded), 'true');
  await page.click(expandButton);
  // Refit both boards in this shorter chat column before selecting their edge objects.
  await page.click(boardButton('适应画布'));
  await page.click(previousPanel + ' [aria-label="适应画布"]');
  await tool('select');
  await page.click(previousPanel + ' [data-tool="select"]');
  await page.click(otherPoint);
  const otherBoardSelection = await selectedRef();
  await withShift(() => page.click(node('ma') + ' .diagram-paper'));
  await withShift(clickB);
  assert.deepEqual((await selectedRef()).selectedIds, ['ma', 'mb']);
  await page.mouse.click(...(await blankPoint(panel)));
  assert.deepEqual(await selectedRef(), otherBoardSelection);
  assert.equal(await page.$$eval(selectedChip, chips => chips.length), 1);
  async function assertPanelChoices(expected) {
    await page.waitForSelector('#railBoards:not([hidden])');
    const choices = await page.evaluate(() => {
      const toggles = ['chatActivityToggle', 'queueToggle', 'railBoardsTitle'].map(id => document.getElementById(id));
      return [
        toggles.map(button => button.ariaExpanded === 'true'),
        toggles.map(button => !document.getElementById(button.getAttribute('aria-controls')).hidden),
      ];
    });
    assert.deepEqual(choices, [expected, expected]);
  }
  await page.click('#chatActivityToggle');
  await page.click('#railBoardsTitle');
  await page.reload();
  await assertPanelChoices([false, true, false]);
  await page.click('#railBoardsTitle');
  await waitForBoardBottom();
  await waitForTools(lastBoard);
  await page.click(expandButton);
  await page.reload();
  await waitForTools(lastBoard);
  await page.waitForSelector(expandButton + '[aria-expanded="true"]', {visible: true});
  assert.equal((await railView()).visibleCards, 1);
  await assertPanelChoices([false, true, true]);
  assert.ok(await page.$eval('#queueToggle', button => button.checkVisibility()));
  await page.click('#railBoardsTitle');
  await chooseChat('cedar');
  await page.waitForSelector('#railBoards[hidden]');
  await chooseChat('main');
  await assertPanelChoices([false, true, false]);
  await page.click('#railBoardsTitle');
  await waitForTools(lastBoard);
  await page.waitForSelector(expandButton + '[aria-expanded="true"]', {visible: true});
  await page.click(expandButton);
  await page.click('#chatActivityToggle');
  await page.click('#queueToggle');
  await page.reload();
  await assertPanelChoices([true, false, true]);
  await waitForBoardBottom();
  assert.equal((await railView()).visibleCards, 4);
  await waitForTools(lastBoard);
  await page.click(expandButton);
  const expandedCard = '#railBoardList > [data-expanded]';
  async function expectExpandedBoard(id) {
    await page.waitForFunction((selector, id) => {
      const card = document.querySelector(selector);
      return card?.dataset.boardId === id && card.querySelector('loom-chat-board')?.record?.doc
        && card.querySelector('.board-rail-expand')?.ariaExpanded === 'true';
    }, {}, expandedCard, id);
    assert.equal(await page.$$eval('#railBoardList > article', cards => cards.filter(card => card.checkVisibility()).length), 1);
  }
  const nextBoard = run({...spec, key: 'next-board', message: 'next-board'});
  publishBoard(nextBoard, 14);
  await expectExpandedBoard(nextBoard.id);
  await page.goto('about:blank');
  const offlineBoard = run({...spec, key: 'offline-board', message: 'offline-board'});
  publishBoard(offlineBoard, 15);
  await page.goto(origin);
  await expectExpandedBoard(offlineBoard.id);
  await waitForTools(lastBoard);
  await page.click(expandButton);
  await waitForBoardBottom();
  await checkBoardColumn();
  const olderBoard = '#railBoardList loom-chat-board[data-board-id="' + nextBoard.id + '"]';
  await page.$eval(olderBoard, el => el.scrollIntoView({block: 'center'}));
  await waitForTools(olderBoard);
  await page.click(olderBoard + ' .board-rail-expand');
  publishBoard(run({...spec, key: 'pinned-board-test', message: 'pinned-board-test'}), 16);
  await page.waitForFunction(() => document.querySelector('#railBoardList').children.length === 7);
  await expectExpandedBoard(nextBoard.id);
  await page.reload();
  await expectExpandedBoard(nextBoard.id);
  await waitForTools(olderBoard);
  await page.click(olderBoard + ' .board-rail-expand');
  const oldFrame = run({operation: 'readReplay', id: geoReplay});
  assert.deepEqual(oldFrame.document, board.document);
  assert.notDeepEqual(oldFrame.document, run({operation: 'read', id}).document);
  assert.throws(() => run({operation: 'replay', id: architecture.id, revision: 8, steps: []}), e => e.status === 400);
  assert.equal(run({operation: 'read', id: architecture.id}).replayId, undefined);
  const originalPlan = run({operation: 'read', id: architecture.id, revision: 8}).document;
  originalPlan.marks = [connector, client, service];
  const plan = run({operation: 'create', message: 'initial-plan', key: 'plan',
    document: originalPlan});
  const automaticPlan = run({operation: 'readReplay', id: plan.replayId});
  assert.deepEqual(automaticPlan.steps.flatMap(step => step.objects), [client.id, service.id, connector.id]);
  assert.ok(automaticPlan.steps.every(step => step.caption === ''));
  assert.throws(() => run({operation: 'readReplay', id: plan.replayId}, 'cedar'), e => e.status === 404);
  const intro = {caption: '客户端提出请求，服务端负责处理。', objects: [client.id, service.id]};
  const connect = {caption: '客户端发起请求', objects: [connector.id]};
  for (const effect of [{targets: [connector.id], scale: 1.3}, {targets: [service.id], opacity: 2},
    {targets: [client.id, client.id], rotate: 15}]) {
    assert.throws(() => run({operation: 'replay', id: plan.id, revision: 1,
      steps: [intro, {caption: '强调', effects: [effect]}, connect]}), e => e.status === 400);
  }
  const arrows = run({operation: 'replay', id: plan.id, revision: 1, steps: [
    intro, connect,
    {caption: '重点是服务端', effects: [
      {targets: [service.id], scale: 1.3, rotate: 30, highlight: true},
      {targets: [client.id, connector.id], opacity: 0.35},
    ], durationMs: 1600, transitionMs: 800},
    {caption: '服务端把处理结果返回给客户端。', durationMs: 1200},
  ]});
  const saveRemote = (boardId, baseRevision, document) =>
    boardOperation(fixture, 'main', {operation: 'save', id: boardId, baseRevision, document}, 'user');
  const editedPlan = saveRemote(plan.id, 1, readDiagram().document);
  assert.deepEqual(run({operation: 'readReplay', id: plan.replayId}), automaticPlan);
  assert.deepEqual(run({operation: 'readReplay', id: readColored().replayId}).document, colored.document);
  const obsoleteId = 'a'.repeat(24);
  const legacy = new DatabaseSync(path.join(fixture, 'state/chat-boards/boards.sqlite'));
  try {
    legacy.prepare('INSERT INTO board_replays VALUES(?,?,?,?,?)').run('main', obsoleteId, plan.id, 2, '[]');
  } finally { legacy.close(); }
  assert.throws(() => run({operation: 'readReplay', id: obsoleteId}), e => e.status === 404);
  assert.equal(run({operation: 'read', id: plan.id}).replayId, arrows.replayId);
  await page.reload();
  const geometryBoard = '[data-id="board0-assistant"] loom-chat-board';
  const planBoard = '[data-id="legacy-plan"] loom-chat-board';
  const openReplay = async selector => {
    await waitForTools(selector);
    const trigger = selector + ' .board-replay-open';
    await page.waitForSelector(trigger, {visible: true});
    const slot = await playbackSlot(selector);
    await page.click(trigger);
    await checkReplayStrip(selector + '[data-replaying]');
    assert.deepEqual(await playbackSlot(selector), slot);
    await page.waitForFunction(sel => [...document.querySelectorAll(sel + ' [data-object]')]
      .some(object => getComputedStyle(object).visibility === 'visible'), {}, selector);
    assert.equal(await page.$('dialog[open]'), null);
  };
  const control = (selector, name) => selector + ' loom-board-replay button[aria-label="' + name + '"]';
  const visibleObjects = selector => page.$eval(selector, board => [...board.surface.querySelectorAll('[data-object]')]
    .filter(el => getComputedStyle(el).visibility === 'visible').map(el => el.dataset.object).sort());
  const originalSurface = await page.waitForSelector(geometryBoard + ' .board-surface');
  await openReplay(geometryBoard);
  assert.equal(await originalSurface.evaluate(node => node === node.closest('loom-chat-board').querySelector('.board-surface')), true);
  await page.waitForFunction(sel => {
    const line = document.querySelector(sel + ' [data-object="g4"][data-tracing] line:nth-child(2)');
    return line && parseFloat(getComputedStyle(line).strokeDashoffset) > 0;
  }, {}, geometryBoard);
  await page.click(control(geometryBoard, '暂停'));
  const frozen = () => page.$eval(geometryBoard + ' [data-object="g4"]', el => el.style.getPropertyValue('--remaining'));
  const progress = await frozen();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await frozen(), progress);
  await page.click(control(geometryBoard, '下一步'));
  await page.click(control(geometryBoard, '下一步'));
  assert.equal((await visibleObjects(geometryBoard)).length, 10);
  await page.keyboard.press('Escape');
  await page.waitForSelector(geometryBoard + ':not([data-replaying]) .board-replay-open', {visible: true});
  assert.equal(await page.$$eval('[data-id="board0-assistant"] loom-chat-board', els => els.length), 1);
  await page.setViewport({width: 390, height: 780, isMobile: true, hasTouch: true});
  await page.waitForSelector(geometryBoard + ' .board-surface');
  // Deliberately page back after the phone reload, so new boards stay offscreen.
  await page.focus('#messageScroll');
  await page.keyboard.press('PageUp');
  await page.waitForSelector('#jumpButton:not([hidden])');
  await page.keyboard.press('PageUp');
  await page.waitForFunction(() => {
    const list = document.getElementById('messageScroll');
    return list.scrollHeight - list.clientHeight - list.scrollTop > list.clientHeight;
  });
  messages.push({id: 'legacy-plan', sequence: 17, role: 'assistant', text: replayFence(arrows.replayId)},
    {id: 'retired-replay', sequence: 18, role: 'assistant', text: replayFence(obsoleteId)});
  await page.waitForFunction(sel => document.querySelector(sel)?.record?.replayId, {}, planBoard);
  assert.deepEqual(await page.$eval(planBoard, board => [
    board.getBoundingClientRect().top >= document.getElementById('messageScroll').getBoundingClientRect().bottom,
    Boolean(board.replay || board.record.replaySnapshot),
  ]), [true, false]);
  await page.$eval(planBoard, board => board.scrollIntoView({block: 'center', behavior: 'instant'}));
  await checkReplayStrip(planBoard + '[data-replaying]');
  await page.tap(control(planBoard, '下一步'));
  assert.deepEqual(await visibleObjects(planBoard), [client.id, service.id, connector.id].sort());
  assert.equal(await page.$eval(planBoard + ' .board-surface .diagram-hit', el => getComputedStyle(el).pointerEvents), 'none');
  const effectState = () => page.$eval(planBoard, (board, ids) => ids.map(id => {
    const layer = board.surface.querySelector('[data-object="' + id + '"]').parentElement;
    const style = getComputedStyle(layer);
    const matrix = new DOMMatrix(style.transform);
    return [Math.hypot(matrix.a, matrix.b).toFixed(2), Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI),
      style.opacity, style.filter !== 'none'];
  }), [service.id, client.id, connector.id]);
  const neutral = ['1.00', 0, '1', false];
  await page.tap(control(planBoard, '下一步'));
  const emphasized = await effectState();
  assert.deepEqual(emphasized, [['1.30', 30, '1', true], ['1.00', 0, '0.35', false], ['1.00', 0, '0.35', false]]);
  await page.tap(control(planBoard, '下一步'));
  assert.deepEqual(await effectState(), [neutral, neutral, neutral]);
  await page.tap(control(planBoard, '上一步'));
  assert.deepEqual(await effectState(), emphasized);
  await page.tap(control(planBoard, '上一步'));
  await page.tap(control(planBoard, '继续播放'));
  await page.waitForFunction(sel => {
    const player = document.querySelector(sel).replay;
    return player?.index === 2 && player.elapsed > 100 && player.elapsed < 650;
  }, {}, planBoard);
  await page.tap(control(planBoard, '暂停'));
  const pausedEffects = await effectState();
  assert.ok(Number(pausedEffects[0][0]) > 1 && Number(pausedEffects[0][0]) < 1.3);
  await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  assert.deepEqual(await effectState(), pausedEffects);
  const livePlan = structuredClone(editedPlan.document);
  livePlan.marks[0].label = '回放期间修改';
  const during = saveRemote(plan.id, editedPlan.revision, livePlan);
  await page.keyboard.press('Delete');
  await page.tap(control(planBoard, '继续播放'));
  await page.waitForSelector(planBoard + ':not([data-replaying]) .board-more', {visible: true});
  await page.waitForSelector(planBoard + ' .diagram-shape[aria-label="回放期间修改"]');
  assert.deepEqual(await visibleObjects(planBoard), [client.id]);
  assert.deepEqual(run({operation: 'read', id: plan.id}).revision, during.revision);
  await page.reload();
  await page.waitForSelector(planBoard + ' .diagram-shape');
  await page.$eval(planBoard, board => board.scrollIntoView({block: 'center', behavior: 'instant'}));
  assert.equal(await page.$eval(planBoard, board => board.replay || board.surface.querySelector('.diagram-shape').getAttribute('aria-label')), '回放期间修改');
  await openReplay(planBoard);
  await page.tap(control(planBoard, '返回最新版'));
  await page.waitForSelector(planBoard + ':not([data-replaying]) .board-replay-open', {visible: true});
  assert.deepEqual(await visibleObjects(planBoard), [client.id]);
  await page.tap(planBoard + ' [data-tool="select"]');
  const restoredPoint = await page.$eval(planBoard, board => {
    board.scrollIntoView({block: 'center', behavior: 'instant'});
    const box = board.surface.querySelector('.diagram-paper').getBoundingClientRect();
    return [box.x + box.width / 2, box.y + box.height / 2];
  });
  await page.touchscreen.tap(...restoredPoint);
  await page.tap(planBoard + ' button[aria-label="删除所选"]');
  await page.waitForSelector(planBoard + ' .diagram-shape', {hidden: true});
  await page.tap(planBoard + ' button[aria-label="撤销"]');
  await page.waitForSelector(planBoard + ' .diagram-shape', {visible: true});
  assert.equal(await page.$eval(planBoard + ' .diagram-shape', el => el.getAttribute('aria-label')), '回放期间修改');
  assert.equal(await page.$('[data-id="retired-replay"] .board-replay-open'), null);
  console.log('Passed real Mandarin audio, unified autoplay and narration on initial and repeat plays, manual sound, pause and step synchronization.');
  console.log('Passed first-visible autoplay, floating drawing tools and in-place top-right playback controls, reload persistence, manual replay and return to concurrent edits on desktop and phone.');
  console.log('Passed live board appends at the bottom, while reading earlier boards and with one board expanded.');
  console.log('Passed independent panel preferences across reloads and expanded board restoration per chat.');
  console.log('Passed historical board navigation, live dual-view drag and cancellation, independent scroll, append order and chat switches.');
  console.log('Passed selection deletion, dependent objects, board and text undo shortcuts, and contextual phone actions.');
  console.log('Passed multi-board selections, removable composer chips, pinned sent labels, voice, retries and mobile.');
  console.log('Passed colored marks, geometry, label contrast and color persistence through desktop edits and phone rendering.');
  console.log(
    'Passed actual handwritten Chinese and English glyphs in mixed node labels and saved annotations on desktop and phone.',
  );
  console.log(
    'Passed phone node dragging, connector routing, direct swipe selection, touch cancellation, pinch zoom and cross-device edits.',
  );
  console.log(
    'Passed native diagram shapes, labels, bound arrows, stable hand-drawn strokes, resizing, neutral colors, pinned semantic edits, deletion and mobile pinch zoom.',
  );
  console.log(
    'Passed inline and standalone boards, pointer drag, midpoint and segment construction, annotations, persistent edits, text and voice context, frozen references, conflicts, mobile and chat isolation.',
  );
  await testGeometryPlayback(browser, origin, run, token);
  await testBoardWriting(browser, origin, run, token);
  await testBoardTracks(browser, origin, run);
  await testBoardConstruction(browser, origin, run, token);
  await testConstructionRules(browser, origin, run, token);
  await testBoardLabels(browser, origin, run, fixture, token);
  await testBoardBodies(fixture);
  console.log('Passed material frames and rolling contact checks for straight tracks and both sides of a circular track.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  sessions.close();
  assert.equal(path.dirname(fixture), os.tmpdir());
  fs.rmSync(fixture, {recursive: true, force: true});
}
