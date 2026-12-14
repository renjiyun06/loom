// Test the toolbar callback and persistent chat in an isolated Edge profile, without logging in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';

const root = new URL('../../', import.meta.url);
const require = createRequire(new URL('runtime/mermaid/package.json', root));
const executablePath = [process.env.ProgramW6432, process.env.ProgramFiles,
  process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
  .map(base => path.join(base, 'Microsoft/Edge/Application/msedge.exe')).find(fs.existsSync);
assert.ok(executablePath, 'Edge is required for the extension toolbar test');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-badge-test-'));
const fixture = createServer((_, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><input><button>Close</button><script>
    const send = message => parent.postMessage(message, location.ancestorOrigins[0]);
    document.querySelector('button').onclick = () => send('loom-close-chat');
    send('loom-chat-ready');
  </script>`);
});
let browser;
try {
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + fixture.address().port;
  const source = name => fs.readFileSync(new URL('src/browser-extension/' + name, root), 'utf8');
  const manifest = JSON.parse(source('manifest.json'));
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.side_panel.default_path, 'popup.html');
  fs.writeFileSync(path.join(dir, 'popup.html'), source('popup.html').replace('__LOOM_ORIGIN__', origin));
  // Puppeteer cannot click the toolbar. Forward a gesture from our extension
  // test page to the same listener with the sender's real tab.
  fs.writeFileSync(path.join(dir, 'background.js'), `
    const register = chrome.action.onClicked.addListener.bind(chrome.action.onClicked);
    chrome.action.onClicked.addListener = listener => {
      register(listener);
      chrome.runtime.onMessage.addListener((message, sender, reply) => {
        if (message !== 'test-action') return;
        listener(sender.tab);
        reply(sender.tab.windowId);
      });
    };
  ` + source('background.js'));
  for (const name of ['manifest.json', 'popup.js']) {
    fs.copyFileSync(new URL('src/browser-extension/' + name, root), path.join(dir, name));
  }
  fs.copyFileSync(new URL('src/web/icons/icon-192.png', root), path.join(dir, 'loom.png'));
  // Drive the real worker from its allowed sender with deterministic counts.
  fs.writeFileSync(path.join(dir, 'badge.html'), '<!doctype html><title>Badge test</title><input>');
  browser = await require('puppeteer-core').launch({executablePath, headless:true, pipe:true,
    ignoreDefaultArgs:['--disable-extensions'],
    args:['--disable-extensions-except=' + dir, '--load-extension=' + dir]});
  const target = await browser.waitForTarget(t => t.type() === 'service_worker' &&
    t.url().endsWith('/background.js'), {timeout: 8000});
  const worker = await target.worker();
  const page = await browser.newPage();
  await page.goto(new URL('badge.html', target.url()).href);
  await worker.evaluate(() => {
    const setIcon = chrome.action.setIcon.bind(chrome.action);
    self.calls = [];
    chrome.action.setIcon = (icon, done) => setIcon(icon, () => {
      // The title and getBadgeText alone can look correct while setIcon fails.
      self.calls.push(chrome.runtime.lastError?.message || 'ok');
      self.lastImage = icon.imageData;
      done();
    });
  });
  const update = count => page.evaluate(n => chrome.runtime.sendMessage({
    type: 'loom-chat-count', count:n,
  }), count);
  for (const count of [2, 1, 0, null, 0]) {
    assert.equal(await update(count), true);
    const status = await worker.evaluate(async () => {
      const original = await logo;
      const sizes = Object.keys(self.lastImage);
      const clean = sizes.filter(size => {
        const ctx = new OffscreenCanvas(+size, +size).getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(original, 0, 0, +size, +size);
        const expected = ctx.getImageData(0, 0, +size, +size).data;
        return self.lastImage[size].data.every((value, i) => value === expected[i]);
      });
      return {result:self.calls.splice(0), sizes, clean, text:await chrome.action.getBadgeText({}),
        title:await chrome.action.getTitle({})};
    });
    assert.deepEqual(status.result, ['ok']);
    assert.deepEqual(status.sizes.map(Number), [16, 20, 24, 28, 32, 40, 48, 64]);
    assert.deepEqual(status.clean, count === 0 ? status.sizes : []);
    assert.equal(status.text, '');
    assert.ok(status.title.includes(count === null ? '无法获取' : count ? count + ' 个会话' : '没有会话'));
  }
  console.log('Edge accepted 2 → 1 → idle and offline → idle. Every idle bitmap matches the unbadged logo.');
  await checkPanel(browser, page, worker, origin);
} finally {
  fixture.close();
  await browser?.close();
  for (const name of ['manifest.json', 'background.js', 'loom.png', 'badge.html', 'popup.html', 'popup.js']) {
    fs.rmSync(path.join(dir, name), {force:true});
  }
  fs.rmdirSync(dir);
}

// Exercise the real action listener, native side panel and cross-origin chat
// messages. The test profile has no Loom cookies or access to live sessions.
async function checkPanel(browser, page, worker, origin) {
  const open = () => page.evaluate(() => chrome.runtime.sendMessage('test-action'));
  const windowId = await open();
  const panelURL = new URL('popup.html', page.url()).href;
  const target = await browser.waitForTarget(t => t.url() === panelURL, {timeout: 8000});
  const panel = await target.asPage();
  await panel.waitForSelector('#opening', {hidden:true, timeout:8000});
  const chat = await panel.waitForFrame(f => f.url() === origin + '/?view=extension-chat', {timeout:8000});
  await chat.type('input', 'draft');
  const assertOpen = async () => {
    assert.equal(panel.isClosed(), false);
    assert.equal(await chat.$eval('input', input => input.value), 'draft');
    assert.equal(await panel.evaluate(() => {
      const frame = document.querySelector('iframe');
      return !document.hidden && !document.querySelector('#opening') &&
        frame.clientWidth === innerWidth && frame.clientHeight === innerHeight;
    }), true);
  };
  assert.equal(await panel.evaluate(() => document.hasFocus()), true);
  await page.click('input');
  await assertOpen();
  await open();
  await assertOpen();
  const tab = await browser.newPage();
  await tab.bringToFront();
  await assertOpen();
  const other = await page.evaluate(async () => (await chrome.windows.create({focused:true})).id);
  assert.notEqual(other, windowId);
  assert.equal(await worker.evaluate(async () => (await chrome.windows.getLastFocused()).id), other);
  assert.equal(await panel.evaluate(() => document.hasFocus()), false);
  await assertOpen();
  await page.evaluate(id => chrome.windows.remove(id), other);
  await page.bringToFront();
  await panel.evaluate(() => window.postMessage('loom-close-chat', location.origin));
  await assertOpen();
  await chat.click('button').catch(error => { if (!panel.isClosed()) throw error; });
  await page.waitForFunction(async () =>
    !(await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})).length, {timeout:5000});
  assert.equal(page.isClosed(), false);
  console.log('Edge kept the draft on page click, repeated action, tab switch and window blur. Only the chat close button dismissed the panel.');
}
