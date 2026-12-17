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
  assert.equal(manifest.side_panel, undefined);
  assert.ok(manifest.permissions.includes('activeTab'));
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.deepEqual(manifest.web_accessible_resources.flatMap(entry => entry.resources), ['popup.html']);
  // Only in the fixture. Puppeteer cannot click the actual toolbar to grant activeTab.
  // The temp path changes each run. Use the packaged build's stable identity
  // so Edge evaluates the real Loom page's microphone allowlist.
  manifest.key = JSON.parse(read('src/browser-extension/manifest.json')).key;
  manifest.host_permissions = ['http://example.test/*', 'http://127.0.0.1/*'];
  manifest.content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; frame-src " + origin;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'badge.html'), read('src/browser-extension/badge.html').replace('__LOOM_ORIGIN__', origin));
  const bg = path.join(dir, 'background.js');
  fs.writeFileSync(bg, `
    const register = chrome.action.onClicked.addListener.bind(chrome.action.onClicked);
    chrome.action.onClicked.addListener = listener => { register(listener); self.press = listener; };
  ` + fs.readFileSync(bg, 'utf8'));
  browser = await require('puppeteer-core').launch({executablePath, headless:true, pipe:true,
    ignoreDefaultArgs:['--disable-extensions'], args:['--window-size=1340,820', '--disable-extensions-except=' + dir,
      '--load-extension=' + dir, '--use-fake-device-for-media-stream',
      '--no-proxy-server', '--host-resolver-rules=MAP example.test 127.0.0.1']});
  const target = await browser.waitForTarget(t => t.type() === 'service_worker' &&
    t.url().endsWith('/background.js'), {timeout:12000});
  const worker = await target.worker();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width:1260, height:860});
  await page.goto('http://example.test:' + port);
  const press = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    await self.press(tab);
  });
  const layout = () => page.evaluate(() => {
    const article = document.querySelector('article');
    return [innerWidth, innerHeight, document.documentElement.clientWidth,
      document.body.scrollWidth, article.offsetWidth, article.offsetTop];
  });
  const count = () => worker.evaluate(async () =>
    [ (await chrome.windows.getAll()).length, (await chrome.tabs.query({})).length ]);
  const before = await layout(), initial = await count();
  const open = async () => {
    await press();
    return page.waitForFrame(frame => frame.url().includes('?view=extension-chat'), {timeout:8000});
  };
  const panel = await open();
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
  await page.setViewport({width:320, height:860});
  await panel.waitForFunction(() => innerWidth < 320);
  await checkHeader();
  await page.setViewport({width:440, height:860});
  await panel.waitForFunction(() => innerWidth > 320 && innerWidth < 440);
  await checkHeader();
  // Let Edge update the embedded frame's hit targets after resizing the host.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.mouse.move(1,1);
  await panel.hover('#businessChatTabs [data-id="architecture"]');
  await panel.waitForSelector('#businessChatTabs [data-id="architecture"][title="architecture"]', {timeout:3000});
  await panel.click('#businessAllChats summary');
  await panel.waitForSelector('#businessAllChats input:focus');
  assert.deepEqual(await panel.$$eval('#businessAllChats button', buttons => buttons.map(b => b.dataset.id)), sessions);
  await panel.click('#businessAllChats button[data-id="cedar"]');
  await panel.waitForSelector('#businessChatTabs [data-id="cedar"][aria-pressed="true"]');
  await checkHeader([...sessions.slice(0,4), 'cedar']);
  await panel.click('#businessChatTabs button[data-id="main"]');
  await page.setViewport({width:1260, height:860});
  await panel.type('#messageInput', 'draft');
  assert.deepEqual(await count(), initial);
  assert.deepEqual(await layout(), before);
  assert.ok(await page.evaluate(() => document.querySelector('iframe') === null &&
    document.querySelector(':popover-open').shadowRoot === null));
  assert.equal(await panel.evaluate(() => localStorage.getItem('loom-web-session')), null);
  assert.equal(await panel.evaluate(async () => {
    const body = new FormData();
    body.append('text', 'test submission');
    return (await (await fetch('/api/messages', {method:'POST', body})).json()).ok;
  }), true);
  await page.click('input');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.postMessage('loom-close-chat', '*'));
  await press();
  assert.equal(await page.evaluate(() => document.querySelectorAll(':popover-open').length), 1);
  const tab = await browser.newPage();
  await tab.bringToFront();
  const other = await worker.evaluate(async () => (await chrome.windows.create({focused:true})).id);
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id), other);
  assert.equal(await panel.evaluate(() => document.hasFocus()), false);
  await worker.evaluate(id => chrome.windows.remove(id), other);
  await page.bringToFront();
  assert.equal(await panel.$eval('#messageInput', el => el.value), 'draft');
  assert.deepEqual(await layout(), before);
  await panel.click('#businessCloseChat');
  await page.waitForFunction(() => !document.querySelector(':popover-open'), {timeout:4000});
  assert.deepEqual(await layout(), before);
  const again = await open();
  await again.waitForSelector('#messageInput', {visible:true, timeout:6000});
  assert.equal(await again.$eval('#messageInput', el => el.value), 'draft');
  await page.reload();
  const restored = await page.waitForFrame(f => f.url() === again.url(), {timeout:7000});
  await restored.waitForSelector('#messageInput', {visible:true, timeout:6000});
  assert.equal(await restored.$eval('#messageInput', el => el.value), 'draft');
  await restored.click('#businessCloseChat');
  await page.waitForFunction(() => !document.querySelector(':popover-open'));
  assert.equal(await worker.evaluate(async () => Object.keys(await chrome.storage.session.get()).length), 0);

  // Stop emulating a fixed viewport. Measure Edge's actual split and make
  // sure neither mode creates a browser tab or leaves the other UI behind.
  await page.setViewport(null);
  const full = await layout(), windows = await count();
  const floating = await open();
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
    const target = await browser.waitForTarget(t => t.url().includes('/sidepanel.html?'), {timeout:7000});
    const side = await target.asPage();
    side.on('pageerror', error => errors.push(error.message));
    await side.waitForSelector('#chatSession[aria-haspopup="dialog"]', {visible:true, timeout:6000});
    await side.waitForSelector('#chatOptions [data-id="cedar"][aria-selected="true"]', {timeout:6000});
    await page.waitForFunction(width => innerWidth < width && !document.querySelector(':popover-open'),
      {timeout:4000}, full[0]);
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
  assert.deepEqual(await count(), windows);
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
  await page.reload();
  assert.equal(await page.evaluate(() => !!document.querySelector(':popover-open')), false);
  await checkDraft(side, 'one');
  await side.type('#messageInput', ' two');
  const undock = '#extensionSwitchMode[aria-label="切换到悬浮窗"]';
  // Simulate a revoked activeTab grant for one attempt. The original panel
  // must stay usable and retain its draft until the new one is admitted.
  await worker.evaluate(() => {
    const run = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async () => {
      chrome.scripting.executeScript = run;
      throw new Error('injection denied');
    };
  });
  await side.click(undock);
  await side.waitForFunction(() => document.querySelector('#toolbarNotice').textContent.includes('无法悬浮'),
    {timeout:3000});
  await checkDraft(side, 'one two');
  await side.click(undock);
  const returned = await page.waitForFrame(f => f.url() === panel.url(), {timeout:7000});
  await returned.waitForSelector(selected, {visible:true, timeout:6000});
  await page.waitForFunction(width => innerWidth === width, {timeout:4000}, full[0]);
  assert.equal(side.isClosed(), true);
  assert.deepEqual(await layout(), full);
  assert.deepEqual(await count(), windows);
  await checkDraft(returned, 'one two');
  await returned.click(dock);
  const second = await waitForSide();
  await checkDraft(second, 'one two');
  // The sidebar has only Edge's own close control.
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
    await chrome.sidePanel.close({tabId:tab.id});
  });
  await page.waitForFunction(width => innerWidth === width, {timeout:4000}, full[0]);
  assert.equal(await page.evaluate(() => !!document.querySelector(':popover-open')), false);
  assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get()), {});

  await page.goto('http://example.test:' + port + '/probe');
  // A site embedding the public URL without a toolbar click cannot start chat.
  await page.evaluate(url => {
    const f = document.createElement('iframe');
    f.src = url;
    document.body.append(f);
  }, panel.url());
  const probe = await page.waitForFrame(f => f.url() === panel.url(), {timeout:4000});
  assert.equal(await probe.evaluate(() => new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = event => resolve(event.data);
    navigator.serviceWorker.controller.postMessage({type:'loom-open', proof:'invalid'}, [channel.port2]);
  })), false);
  assert.equal(await probe.evaluate(async () => (await fetch('/api/state')).status), 403);
  assert.equal(await probe.$('#messageInput'), null);
  // The next site must not inherit this tab's side panel or relay grant.
  await page.reload();
  const protectedTab = await open();
  await protectedTab.waitForSelector(dock, {visible:true, timeout:6000});
  await protectedTab.click(dock);
  await waitForSide();
  // Only the synthetic host has a mic grant. The child needs both its iframe
  // allow attribute and the exact extension origin in the parent policy.
  await browser.defaultBrowserContext().overridePermissions(origin, ['microphone']);
  await page.goto(origin);
  await page.waitForFunction(width => innerWidth === width, {timeout:4000}, full[0]);
  assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get()), {});
  const voice = await open();
  await voice.waitForSelector('#recordButton', {visible:true, timeout:8000});
  assert.equal(await voice.evaluate(() => document.featurePolicy.allowsFeature('microphone')), true);
  await voice.click('#recordButton');
  await voice.waitForSelector('#toggleRecording:enabled', {visible:true, timeout:6000});
  await voice.click(dock);
  await voice.waitForFunction(() => document.querySelector('#toolbarNotice').textContent.includes('录音'),
    {timeout:3000});
  assert.equal(await voice.evaluate(() => !!document.querySelector('#toggleRecording:enabled')), true);
  await voice.click('#cancelRecording');
  await voice.waitForSelector('#recordButton', {visible:true, timeout:4000});
  assert.deepEqual(errors, []);
  console.log('Edge overlay and native sidebar passed. Layout, switching, session, drafts, attachments, access and microphone.');
} finally {
  server.close();
  server.closeAllConnections();
  await browser?.close();
  if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('loom-chat-overlay-')) {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:3});
  }
}
