// Test the toolbar callback in an isolated Edge profile, without logging in.
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
let browser;
try {
  for (const name of ['manifest.json', 'background.js', 'overlay.js']) {
    fs.copyFileSync(new URL('src/browser-extension/' + name, root), path.join(dir, name));
  }
  fs.copyFileSync(new URL('src/web/icons/icon-192.png', root), path.join(dir, 'loom.png'));
  // Drive the real worker from its allowed sender with deterministic counts.
  fs.writeFileSync(path.join(dir, 'badge.html'), '<!doctype html><title>Badge test</title>');
  fs.writeFileSync(path.join(dir, 'sidepanel.html'), '<!doctype html><title>Sidebar</title>');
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
} finally {
  await browser?.close();
  for (const name of ['manifest.json', 'background.js', 'overlay.js', 'loom.png', 'badge.html', 'sidepanel.html']) {
    fs.rmSync(path.join(dir, name), {force:true});
  }
  fs.rmdirSync(dir);
}
