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
  assert.equal(manifest.name, 'Loom 会话');
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.side_panel.default_path, 'sidepanel.html');
  assert.ok(manifest.permissions.includes('sidePanel'));
  assert.ok(!manifest.permissions.some(p => ['scripting','activeTab','tabs','storage'].includes(p)));
  assert.equal(manifest.web_accessible_resources, undefined);
  manifest.key = JSON.parse(read('src/browser-extension/manifest.json')).key;
  manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; frame-src " + origin;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'badge.html'), read('src/browser-extension/badge.html').replace('__LOOM_ORIGIN__', origin));
  fs.writeFileSync(path.join(dir,'click.html'), '<!doctype html><button>Open</button>');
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
  // Puppeteer cannot click toolbar UI. Capture the real action's options,
  // then call the native API in a private extension page with a user gesture.
  const page = await browser.newPage();
  const other = await browser.newPage();
  await other.goto('http://example.test:' + port + '/probe');
  await page.goto(new URL('click.html',target.url()).href);
  await page.bringToFront();
  const windowId = await page.evaluate(async () => (await chrome.windows.getCurrent()).id);
  const options = await worker.evaluate(async windowId => {
    const [tab] = await chrome.tabs.query({active:true,windowId});
    const open = chrome.sidePanel.open;
    let options;
    chrome.sidePanel.open = value => { options = value; return Promise.resolve(); };
    try { await self.press(tab); } finally { chrome.sidePanel.open = open; }
    return options;
  },windowId);
  assert.deepEqual(options,{windowId});
  const tabs = () => worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id));
  const initial = await tabs();
  const fullWidth = await page.evaluate(() => innerWidth);
  assert.equal(await page.evaluate(async () => (await fetch('/api/state')).status),403);
  await page.evaluate(options => {
    document.querySelector('button').onclick = () => chrome.sidePanel.open(options);
  },options);
  await page.click('button');
  const sidebar = await browser.waitForTarget(t => t.url().endsWith('/sidepanel.html'), {timeout:7000});
  const side = await sidebar.asPage();
  const errors = [];
  side.on('pageerror', err => errors.push(err.message));
  await side.waitForSelector('#password',{visible:true, timeout:8000});
  await side.type('#password','fixture');
  await side.click('#loginButton');
  await side.waitForSelector('#chatSession[aria-haspopup="dialog"]',{visible:true, timeout:8000});
  await page.waitForFunction(w => innerWidth < w, {}, fullWidth);
  assert.equal(await side.title(),manifest.name);
  assert.deepEqual(await tabs(),initial);
  assert.equal(await side.$('#extensionSwitchMode'),null);
  assert.equal(await side.evaluate(() => localStorage.getItem('loom-web-session')),null);
  assert.equal(await side.evaluate(async () => {
    const body = new FormData();
    body.append('text', 'test submission');
    return (await (await fetch('/api/messages', {method:'POST', body})).json()).ok;
  }),true);
  const checkComposer = async () => {
    const geometry = await side.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const session = box('chatSession'), bar = box('sessionToolbar');
      return {
        headers:['businessChatTabs','businessAllChats','businessCloseChat','phoneChatHeader']
          .filter(id => box(id).height),
        top:box('messageScroll').top, drawer:box('phoneActivityDrawer').height > 0,
        bottomLeft:session.top > box('messageInput').bottom && Math.abs(session.left - bar.left) < 10 &&
          session.right <= box('toolbarModel').left && bar.bottom - session.bottom < 10,
      };
    });
    assert.deepEqual(geometry,{headers:[],top:0,drawer:true,bottomLeft:true});
    const styles = [];
    for (const id of ['attachButton','recordButton','sendButton','conversationMode','sessionPause']) {
      await side.hover('#' + id);
      styles.push(await side.$eval('#' + id, el => {
        const s = getComputedStyle(el), {width,height} = el.getBoundingClientRect();
        return {width,height,radius:s.borderRadius,shadow:el.disabled ? null : s.boxShadow};
      }));
    }
    assert.equal(new Set(styles.map(s => s.height)).size,1);
    assert.equal(new Set(styles.map(s => s.radius)).size,1);
    assert.ok(styles.slice(0,3).every(s => s.width === s.height));
    const shadows = styles.map(s => s.shadow).filter(Boolean);
    assert.ok(shadows.length >= 2 && !shadows.includes('none') && new Set(shadows).size === 1);
    await side.click('#chatSession');
    await side.waitForSelector('#chatSessionMenu #openSettings', {visible:true,timeout:3000});
    assert.deepEqual(await side.$$eval('#chatOptions button',rows => rows.map(row => row.dataset.id)),sessions);
    assert.ok(await side.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const menu = box('chatSessionMenu'), session = box('chatSession');
      return Math.abs(menu.left - session.left) < 2 && menu.top >= 0 && menu.right <= innerWidth &&
        menu.bottom <= session.top && box('newConversation').bottom <= menu.bottom &&
        box('chatOptions').bottom <= box('openSettings').top;
    }));
  };
  await side.type('#messageInput','draft');
  await checkComposer();
  await side.click('#chatOptions [data-id="cedar"]');
  await side.waitForFunction(() => document.querySelector('#chatSessionName').textContent === 'cedar');
  await side.setViewport({width:320,height:620});
  await checkComposer();
  await side.click('#chatOptions [data-id="main"]');
  await side.waitForFunction(() => document.querySelector('#messageInput').value === 'draft');
  await side.setViewport(null);
  await side.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['test'], 'draft.txt', {type:'text/plain'}));
    const picker = document.querySelector('#fileInput');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change'));
  });
  await other.bringToFront();
  await other.waitForFunction(w => innerWidth < w, {}, fullWidth);
  await worker.evaluate(windowId => chrome.tabs.create({windowId,active:true}).then(tab => tab.id),windowId);
  await page.close();
  assert.equal(await side.evaluate(() => document.visibilityState),'visible');
  await other.bringToFront();
  await other.reload();
  assert.equal(await side.$eval('#messageInput',el => el.value),'draft');
  assert.match(await side.$eval('#draftFiles',el => el.textContent),/draft\.txt/);
  await side.click('#recordButton');
  await side.waitForSelector('#toggleRecording:enabled',{visible:true,timeout:6000});
  assert.ok(await side.$eval('#chatSession',el => el.disabled));
  await side.click('#cancelRecording');
  await side.waitForSelector('#recordButton',{visible:true,timeout:4000});
  await worker.evaluate(windowId => chrome.sidePanel.close({windowId}),windowId);
  await other.waitForFunction(w => innerWidth === w, {}, fullWidth);
  assert.deepEqual(errors,[]);
  console.log('Shared Edge sidebar, session menu, hover sizing, drafts, microphone and private relay passed.');
} finally {
  server.close();
  server.closeAllConnections();
  await browser?.close();
  if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('loom-chat-overlay-')) {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:3});
  }
}
