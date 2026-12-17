// Real packaged UI and worker, synthetic origin and credentials, private Edge profile.
// Run src/browser-extension/build.ps1 first. No access to live Loom or user tabs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHandler} from '../../src/web/server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'runtime/mermaid/package.json'));
const executablePath = [process.env.ProgramW6432, process.env.ProgramFiles,
  process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
  .map(base => path.join(base, 'Microsoft/Edge/Application/msedge.exe')).find(fs.existsSync);
assert.ok(executablePath, 'Edge is required');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-chat-overlay-'));
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const sessions = ['main', 'architecture', 'illustration', 'operations', 'notebooks', 'research', 'cedar'];
const now = Date.now();
const recent = sessions.map((id,i) => ({id,at:now,activityAt:now-i}));
let loomPage;
const server = createServer((req, res) => {
  if (!req.headers.host.startsWith('127.0.0.1:')) {
    if (req.url !== '/probe') res.setHeader('Content-Security-Policy', "default-src 'self'; frame-src 'none'");
    return res.writeHead(200, {'Content-Type':'text/html'}).end(
      '<!doctype html><body><input><article>Original page</article></body>');
  }
  const route = new URL(req.url, 'http://localhost').pathname;
  if (route === '/') return loomPage(req, res);
  if (['/extension-badge.html', '/session-activity.js', '/extension-badge.js'].includes(route)) {
    res.setHeader('Content-Type', route.endsWith('html') ? 'text/html' : 'text/javascript');
    return res.end(read('src/web' + route).replace('<html ', '<html data-public-session="true" '));
  }
  res.setHeader('Content-Type', 'application/json');
  const send = data => res.end(JSON.stringify(data));
  if (route === '/api/login') return send({ok:true, token:'fixture-secret'});
  if (req.headers.authorization !== 'Bearer fixture-secret') return res.writeHead(401).end('{}');
  if (route.endsWith('/events')) {
    res.writeHead(200, {'Content-Type':'text/event-stream'});
    return res.write('event: badge\ndata: {"count":1}\n\n');
  }
  if (route === '/api/state' || route === '/api/chat/cedar/state') return send({messages:[], busy:false, nextBefore:null});
  if (route === '/api/chat-entries') return send({sessions});
  if (route === '/api/business/recent-chats') return send({limit:6, sessions:recent});
  if (route === '/api/messages') {
    let bytes = '';
    req.on('data', chunk => { bytes += chunk; });
    return req.on('end', () => send({ok:req.headers['content-type'].includes('multipart/form-data') &&
      bytes.includes('test submission')}));
  }
  send({});
});

let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  loomPage = createHandler({origin, username:'fixture', passwordSalt:'00'.repeat(16), passwordHash:'00'.repeat(32)}, {});
  fs.cpSync(path.join(root, 'runtime/browser-extension'), dir, {recursive:true});
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.side_panel.default_path, 'sidepanel.html');
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.ok(!manifest.permissions.some(p => ['scripting','activeTab','tabs'].includes(p)));
  assert.equal(manifest.web_accessible_resources, undefined);
  manifest.key = JSON.parse(read('src/browser-extension/manifest.json')).key;
  manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; frame-src 'self' " + origin;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'badge.html'), read('src/browser-extension/badge.html').replace('__LOOM_ORIGIN__', origin));
  const bg = path.join(dir, 'background.js');
  fs.writeFileSync(bg, `
    const register = chrome.action.onClicked.addListener.bind(chrome.action.onClicked);
    chrome.action.onClicked.addListener = listener => { register(listener); self.press = listener; };
  ` + fs.readFileSync(bg, 'utf8'));
  browser = await require('puppeteer-core').launch({executablePath, headless:true, pipe:true, defaultViewport:null,
    ignoreDefaultArgs:['--disable-extensions'], args:['--window-size=1340,820', '--disable-extensions-except=' + dir,
      '--load-extension=' + dir, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      '--no-proxy-server', '--host-resolver-rules=MAP example.test 127.0.0.1']});
  const target = await browser.waitForTarget(t => t.type() === 'service_worker' &&
    t.url().endsWith('/background.js'), {timeout:12000});
  const worker = await target.worker();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const other = await browser.newPage();
  await other.goto('http://example.test:' + port + '/probe');
  await page.bringToFront();
  const windowId = await worker.evaluate(async () => (await chrome.windows.getCurrent()).id);
  await page.goto('http://example.test:' + port);
  const press = () => worker.evaluate(async windowId => {
    const [tab] = await chrome.tabs.query({active:true, windowId});
    await self.press(tab);
  }, windowId);
  const fullWidth = await page.evaluate(() => innerWidth);
  const hostURL = new URL('floating.html', target.url()).href;
  const panelURL = new URL('popup.html?view=extension-chat', target.url()).href;
  const waitForFloating = async () => {
    const host = await (await browser.waitForTarget(t => t.url() === hostURL, {timeout:6000})).page();
    await host.waitForSelector('#open:enabled', {timeout:8000});
    if (!await host.evaluate(() => !!documentPictureInPicture.window)) await host.click('#open');
    await host.waitForFunction(() => documentPictureInPicture.window?.loomFloating &&
      document.querySelector('#open:enabled'), {timeout:8000});
    const pip = (await browser.pages()).find(p => p.frames().some(f => f.url() === panelURL));
    assert.ok(pip);
    pip.on('pageerror', error => errors.push(error.message));
    return pip.frames().find(f => f.url() === panelURL);
  };
  const newTab = () => worker.evaluate(async windowId =>
    (await chrome.tabs.create({windowId, active:true})).id, windowId);
  const checkSingle = async () => {
    const live = await worker.evaluate(async () => (await clients.matchAll({type:'window'}))
      .filter(c => c.url === panelURL || c.url === sideURL).length);
    assert.equal(live, 1);
  };
  await press();
  const panel = await waitForFloating();
  await panel.waitForSelector('#password', {visible:true, timeout:8000});
  await panel.waitForSelector('#close', {visible:true});
  await panel.type('#password', 'fixture');
  await panel.click('#loginButton');
  await panel.waitForSelector('#messageInput', {visible:true, timeout:8000});
  await panel.waitForSelector('#businessChatTabs button[aria-pressed="true"]', {visible:true});
  const checkHeader = async (ids = sessions.slice(0,5)) => {
    const row = await panel.evaluate(() => {
      const tabs = document.querySelector('#businessChatTabs');
      const all = document.querySelector('#businessAllChats summary');
      const close = document.querySelector('#businessCloseChat');
      const toggle = document.querySelector('#extensionSwitchMode');
      const boxes = [...tabs.children, all, toggle, close].map(el => el.getBoundingClientRect());
      return {
        ids:[...tabs.children].map(b => b.dataset.id),
        aligned:boxes.every(b => b.width > 0 && Math.abs(b.y+b.height/2-boxes[0].y-boxes[0].height/2) < 1),
        fits:tabs.scrollWidth <= tabs.clientWidth && boxes.every((b,i) =>
          b.right <= innerWidth && b.left >= (i ? boxes[i-1].right : 0)),
      };
    });
    assert.deepEqual(row, {ids, aligned:true, fits:true});
  };
  await checkHeader();
  const pip = panel.page();
  await pip.setViewport({width:320,height:600});
  await checkHeader();
  await pip.setViewport(null);
  await panel.click('#businessAllChats summary');
  await panel.waitForSelector('#businessAllChats input:focus');
  assert.deepEqual(await panel.$$eval('#businessAllChats button', buttons => buttons.map(b => b.dataset.id)), sessions);
  await panel.click('#businessAllChats button[data-id="cedar"]');
  await panel.waitForSelector('#businessChatTabs [data-id="cedar"][aria-pressed="true"]');
  await checkHeader([...sessions.slice(0,4), 'cedar']);
  await panel.click('#businessChatTabs button[data-id="main"]');
  await panel.click('#recordButton');
  await panel.waitForSelector('#toggleRecording:enabled', {visible:true, timeout:6000});
  await panel.click('#extensionSwitchMode');
  await panel.waitForFunction(() => document.querySelector('#toolbarNotice').textContent.includes('录音'),
    {timeout:3000});
  await panel.click('#cancelRecording');
  await panel.waitForSelector('#recordButton', {visible:true, timeout:4000});
  await panel.type('#messageInput', 'draft');
  await other.bringToFront();
  await newTab();
  await press();
  await checkSingle();
  assert.equal(await panel.$eval('#messageInput', el => el.value), 'draft');
  assert.equal(await panel.evaluate(() => document.visibilityState), 'visible');
  assert.equal(await panel.evaluate(async () => {
    const body = new FormData();
    body.append('text', 'test submission');
    return (await (await fetch('/api/messages', {method:'POST', body})).json()).ok;
  }), true);
  await page.bringToFront();
  await page.goto('http://example.test:' + port + '/b');
  assert.equal(await page.evaluate(() => innerWidth), fullWidth);
  assert.equal(await page.evaluate(() => document.querySelector(':popover-open') === null), true);
  const floating = panel;
  await floating.waitForSelector('#businessChatTabs [aria-pressed="true"]', {visible:true, timeout:6000});
  await floating.waitForSelector('#businessAllChats summary', {visible:true, timeout:6000});
  await floating.click('#businessAllChats summary');
  await floating.waitForSelector('#businessAllChats button[data-id="cedar"]', {visible:true, timeout:4000});
  await floating.click('#businessAllChats button[data-id="cedar"]');
  const selected = '#businessChatTabs [data-id="cedar"][aria-pressed="true"]';
  await floating.waitForSelector(selected, {visible:true, timeout:6000});
  await floating.type('#messageInput', 'one');
  await floating.evaluate(() => {
    // Another open panel can update the shared last selection.
    localStorage.setItem('loom-extension-chat-id', 'main');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['attachment data'], 'draft.txt', {type:'text/plain'}));
    const picker = document.querySelector('#fileInput');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change'));
  });
  const waitForSide = async () => {
    const target = await browser.waitForTarget(t => t.url().endsWith('/sidepanel.html'), {timeout:7000});
    const side = await target.asPage();
    side.on('pageerror', error => errors.push(error.message));
    await side.waitForSelector('#chatOptions [data-id="cedar"][aria-selected="true"]', {timeout:6000});
    return side;
  };
  const checkSidebarMenu = async side => {
    const layout = await side.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const session = box('chatSession'), bar = box('sessionToolbar');
      return {
        headers:['businessChatTabs','businessAllChats','businessCloseChat','phoneChatHeader']
          .filter(id => box(id).height),
        top:box('messageScroll').top, drawer:box('phoneActivityDrawer').height > 0,
        bottomRight:session.top > box('messageInput').bottom && bar.right - session.right < 10 &&
          session.right <= innerWidth && bar.bottom - session.bottom < 10,
        switchBesideMic:box('extensionSwitchMode').left >= box('recordButton').right &&
          box('extensionSwitchMode').right <= box('conversationMode').left,
      };
    });
    assert.deepEqual(layout, {headers:[], top:0, drawer:true, bottomRight:true, switchBesideMic:true});
    await side.click('#chatSession');
    await side.waitForSelector('#chatSessionMenu #openSettings', {visible:true, timeout:3000});
    assert.deepEqual(await side.$$eval('#chatOptions button', rows => rows.map(row => row.dataset.id)), sessions);
    assert.ok(await side.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const menu = box('chatSessionMenu');
      return menu.left >= 0 && menu.top >= 0 && menu.right <= innerWidth &&
        menu.bottom <= box('chatSession').top && box('newConversation').bottom <= menu.bottom &&
        box('chatOptions').bottom <= box('openSettings').top;
    }));
  };
  const checkDraft = async (view, text) => {
    assert.equal(await view.$eval('#messageInput', el => el.value), text);
    assert.match(await view.$eval('#draftFiles', el => el.textContent), /draft\.txt/);
    assert.equal(await view.evaluate(() => window.LoomExtension.takeDraft().chats
      .find(([id]) => id === 'cedar')[2][0].text()), 'attachment data');
    assert.equal(await view.evaluate(() => localStorage.getItem('loom-web-session')), null);
  };
  const dock = '#extensionSwitchMode[aria-label="切换到右侧栏"]';
  await floating.click(dock);
  const side = await waitForSide();
  assert.equal(floating.detached, true);
  await page.waitForFunction(w => innerWidth < w, {}, fullWidth);
  await checkSingle();
  await checkSidebarMenu(side);
  await side.click('#chatOptions [data-id="main"]');
  await side.waitForFunction(() => document.querySelector('#chatSessionName').textContent === 'main');
  assert.equal(await side.$eval('#messageInput', el => el.value), 'draft');
  await side.setViewport({width:320, height:620});
  await checkSidebarMenu(side);
  await side.click('#chatOptions [data-id="cedar"]');
  await side.waitForFunction(() => document.querySelector('#chatSessionName').textContent === 'cedar');
  await side.setViewport(null);
  await checkDraft(side, 'one');
  await press();
  await newTab();
  await page.close();
  await other.bringToFront();
  await other.waitForFunction(w => innerWidth < w, {}, fullWidth);
  await other.reload();
  assert.equal(await other.evaluate(() => !!document.querySelector(':popover-open')), false);
  await checkDraft(side, 'one');
  await side.type('#messageInput', ' two');
  const undock = '#extensionSwitchMode[aria-label="切换到悬浮窗"]';
  await side.click(undock);
  const returned = await waitForFloating();
  await returned.waitForSelector(selected, {visible:true, timeout:6000});
  await other.waitForFunction(w => innerWidth === w, {}, fullWidth);
  await checkDraft(returned, 'one two');
  await checkSingle();
  await returned.click(dock);
  const second = await waitForSide();
  await checkDraft(second, 'one two');
  await worker.evaluate(windowId => chrome.sidePanel.close({windowId}), windowId);
  await other.waitForFunction(w => innerWidth === w, {}, fullWidth);
  await other.evaluate(url => new Promise(resolve => {
    const f = document.createElement('iframe');
    f.onload = f.onerror = () => resolve();
    f.src = url;
    document.body.append(f);
  }), panelURL);
  assert.ok(!other.frames().some(f => f.url() === panelURL));
  assert.deepEqual(errors, []);
  console.log('Shared PiP and native sidebar, tab changes, drafts, attachments and private entry points passed.');
} finally {
  server.close();
  server.closeAllConnections();
  await browser?.close();
  if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('loom-chat-overlay-')) {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:3});
  }
}
