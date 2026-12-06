import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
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
  assert.throws(
    () => run({operation: 'read', id}, 'cedar'),
    (e) => e.status === 404,
  );
  const fence = ['```loom-board', id, '```'].join('\n');
  const messages = [fence, '上方\n\n' + fence + '\n\n下方'].map((text, i) => ({
    id: 'board' + i + '-assistant',
    role: 'assistant',
    sequence: i + 1,
    text,
  }));
  const sent = [];
  const bridge = {
    state: () => ({messages, busy: false}),
    history: () => ({messages}),
    toolbarStatus: () => ({}),
    callQueue: () => ({waiting: []}),
    submit: (...args) => {
      sent.push(args);
      return 'text';
    },
    submitAudio: (...args) => {
      sent.push(args);
      return 'audio';
    },
  };
  bridge.forChat = () => bridge;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port,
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
  browser = await createRequire(path.join(root, 'runtime/mermaid/package.json'))('puppeteer-core').launch({
    executablePath: chromiumPath(),
    headless: true,
    pipe: true,
  });
  const page = await browser.newPage();
  await page.setViewport({width: 1100, height: 880});
  await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
  await page.goto(origin);
  const panel = '[data-id="board1-assistant"] loom-chat-board';
  await page.waitForSelector(panel + ' .board-point', {visible: true});
  assert.deepEqual(
    await page.$eval(panel, (e) => [e.previousElementSibling.textContent, e.nextElementSibling.textContent]),
    ['上方', '下方'],
  );
  await page.waitForSelector('[data-id="board0-assistant"] loom-chat-board .board-point');
  const node = (id) => panel + ' [data-object="' + id + '"]';
  async function position(target) {
    await page.$eval(panel, async (e) => {
      e.scrollIntoView({block:'nearest',behavior:'instant'});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    return page.$eval(target, (e) => {
      const b = e.getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    });
  }
  const p = await position(node('g1') + ' circle.hit');
  await page.waitForFunction(
    (p) => document.elementFromPoint(...p)?.closest('[data-object]')?.dataset.object === 'g1',
    {},
    p,
  );
  await page.mouse.move(...p);
  await page.mouse.down();
  await page.mouse.move(p[0] + 20, p[1] + 45, {steps: 6});
  await page.mouse.up();
  const revision = () => run({operation: 'read', id}).revision;
  async function saved(n) {
    try {
      await page.waitForFunction(
        (s, n) => document.querySelector(s).record?.revision >= n,
        {timeout: 5000},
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
  const original = run({operation: 'read', id, revision: 1}),
    moved = run({operation: 'read', id});
  assert.notDeepEqual(original.values.g10, moved.values.g10);
  assert.deepEqual(moved.userChanges.modified, ['g1']);
  await page.click(panel + ' .board-head button');
  await page.click(panel + ' [data-tool="midpoint"]');
  // Pick B and C without clicking the overlapping altitude.
  for (const id of ['g2', 'g3']) await page.mouse.click(...(await position(node(id) + ' circle.hit')));
  await saved(3);
  await page.click(panel + ' [data-tool="segment"]');
  for (const id of ['g1', 'g11']) await page.mouse.click(...(await position(node(id) + ' circle.hit')));
  await saved(4);
  const read = run({operation: 'read', id});
  assert.deepEqual(read.document.geometry.nodes.at(-1).parents, ['g1', 'g11']);
  assert.equal(read.document.geometry.nodes.at(-2).label, 'M');
  await page.click(panel + ' [data-tool="text"]');
  const b = await page.$eval(panel + ' svg', (el) => el.getBoundingClientRect().toJSON());
  await page.mouse.click(b.x + 35, b.y + 35);
  await page.type(panel + ' input', 'midpoint');
  await page.keyboard.press('Enter');
  await saved(5);
  const selected = run({operation: 'read', id}).document.marks[0].id;
  assert.equal(sent.length, 0);
  await page.reload();
  await page.waitForSelector(panel + ' .board-annotation');
  assert.equal(await page.$eval(panel + ' .board-annotation', (e) => e.textContent), 'midpoint');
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
  assert.equal(await page.$eval(panel + ' strong', (e) => e.textContent), '继续作图');
  console.log(
    'Passed inline and standalone boards, pointer drag, midpoint and segment construction, annotations, persistent edits, text and voice context, frozen references, conflicts, mobile and chat isolation.',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  sessions.close();
  assert.equal(path.dirname(fixture), os.tmpdir());
  fs.rmSync(fixture, {recursive: true, force: true});
}
