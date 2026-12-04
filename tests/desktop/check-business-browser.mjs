// Exercise the production capture, authenticated media transport and card in two real Chrome instances.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';
import {createBrowserWorkspace} from '../../src/web/browser-workspace.mjs';
import {openBrowserCapture} from '../../src/web/browser-capture.mjs';
import {chromiumPath} from '../../src/tools/chromium.mjs';

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-browser-ui-'));
const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
const close = (server) => {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
};
const clip = execFileSync(fileURLToPath(new URL('../../runtime/media/ffmpeg.exe', import.meta.url)), [
  '-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000',
  '-t','3','-c:v','libvpx','-deadline','realtime','-c:a','libopus','-f','webm','pipe:1'
], {windowsHide:true});
const fixture = `<!doctype html><title>Media fixture</title><style>*{margin:0}button,input{width:180px;height:60px}
video{position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1}</style>
<video src="/clip.webm" autoplay loop></video>
<button onclick="document.title='Clicked';history.pushState({},'', '/clicked')">Click</button><input aria-label="text">
<script>document.querySelector('input').oninput=e=>{history.pushState({},'', '/typed?q='+encodeURIComponent(e.target.value))}</script>`;
const proxy = http.createServer((req, res) => {
  if (new URL(req.url).hostname !== 'fixture.test') return res.writeHead(403).end();
  if (new URL(req.url).pathname === '/clip.webm') return res.writeHead(200, {'Content-Type':'video/webm','Content-Length':clip.length}).end(clip);
  const staticPage = '<!doctype html><title>Static fixture</title><body style="background:rgb(7,170,64)">Static page</body>';
  res.writeHead(200, {'Content-Type': 'text/html;charset=utf-8'}).end(new URL(req.url).pathname === '/static' ? staticPage : fixture);
});
proxy.on('connect', (req, s) => {
  s.on('error', () => s.destroy());
  s.end('HTTP/1.1 403 Forbidden\r\n\r\n');
});
const proxyUrl = await listen(proxy);
const workspace = createBrowserWorkspace(directory, (profile, lost) =>
  openBrowserCapture(profile, lost, async () => ({url: proxyUrl, close() {}}))
);
const sessions = new LoginSessions(':memory:');
let handler;
const site = http.createServer((req, res) => handler(req, res));
const origin = await listen(site);
handler = createHandler(
  {
    origin,
    username: 'test',
    passwordSalt: '00'.repeat(16),
    passwordHash: '00'.repeat(32),
    loginSessions: sessions,
    browserWorkspace: workspace
  },
  {}
);
const require = createRequire(new URL('../../runtime/mermaid/package.json', import.meta.url));
const chrome = await require('puppeteer-core').launch({
  executablePath: chromiumPath(),
  headless: true,
  pipe: true,
  args: ['--autoplay-policy=no-user-gesture-required']
});
try {
  assert.equal((await fetch(origin + '/api/business/browser/state')).status, 401);
  const [page] = await chrome.pages();
  await page.setCookie({name: '__Host-loom-web', value: sessions.issue(origin), url: origin, secure: true, path: '/'});
  await page.goto(origin);
  await page.evaluate(async () => {
    const {createBrowserCard} = await import('/browser-card.js');
    const fetchApi = (path, options = {}) => fetch('/api/' + path, options);
    const api = async (path, options) => {
      const r = await fetchApi(path, options);
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      return data;
    };
    const card = createBrowserCard({
      api,
      fetchApi,
      onUnauthorized() {
        throw Error('auth lost');
      },
      onToggle() {}
    });
    document.body.replaceChildren(card.toggle, card.library, card.body);
    document.body.style.display = 'block';
    card.body.style.height = '460px';
    card.library.style.height = '62px';
    card.toggle.style.height = '36px';
    card.setVisible(true);
    card.setOpen(true);
  });
  const address = '.bc-browser-bar input',
    movie = '.bc-browser-screen video';
  await page.type(address, 'http://fixture.test/static');
  await page.keyboard.press('Enter');
  await page.waitForFunction((sel) => document.querySelector(sel).currentTime > 0.2, {timeout: 35000}, movie);
  await page.click(address, {clickCount:3});
  await page.keyboard.type('http://fixture.test/start');
  await page.keyboard.press('Enter');
  const sample = () =>
    page.$eval(movie, (v) => {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const ctx = c.getContext('2d');
      ctx.drawImage(v, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].join(',');
    });
  const first = await sample();
  await page.waitForFunction(
    (sel, first) => {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const ctx = c.getContext('2d');
      ctx.drawImage(document.querySelector(sel), 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].join(',') !== first;
    },
    {},
    movie,
    first
  );
  const amplitude = () =>
    page.$eval(movie, async (v) => {
      if (!v.meter) {
        const ctx = new AudioContext();
        await ctx.resume();
        const input = ctx.createMediaElementSource(v),
          analyser = ctx.createAnalyser();
        input.connect(analyser);
        analyser.connect(ctx.destination);
        v.meter = analyser;
      }
      const analyser = v.meter;
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      for (let i = 0; i < 20 && peak <= 0.005; i++) {
        await new Promise((r) => setTimeout(r, 100));
        analyser.getFloatTimeDomainData(samples);
        peak = Math.max(...samples.map(Math.abs));
      }
      return peak;
    });
  assert.ok((await amplitude()) > 0.005, 'Remote audio must contain the fixture tone.');
  const box = await page.$eval('.bc-browser-input', (p) => p.getBoundingClientRect().toJSON());
  await page.mouse.click(box.x + (60 / 1024) * box.width, box.y + (25 / 576) * box.height);
  await page.waitForFunction(() => document.querySelector('.bc-browser-bar input').value.endsWith('/clicked'));
  await page.mouse.click(box.x + (220 / 1024) * box.width, box.y + (25 / 576) * box.height);
  await page.keyboard.type('Loom');
  await page.waitForFunction(() => document.querySelector('.bc-browser-bar input').value.endsWith('q=Loom'));
  await page.click('[aria-label="收藏此页"]');
  await page.waitForSelector('.bc-browser-shelf:nth-child(2) button');
  await page.click('[aria-label="收起浏览器"]');
  const peak = await amplitude();
  assert.ok(
    peak > 0.005,
    'Audio must continue while collapsed: ' +
      JSON.stringify(
        await page.$eval(movie, (v) => ({
          time: v.currentTime,
          paused: v.paused,
          ready: v.readyState,
          buffered: v.buffered.length && v.buffered.end(v.buffered.length - 1),
          status: document.querySelector('.bc-browser-notice').textContent
        }))
      )
  );
  await page.click('[aria-label="新建标签页"]');
  await page.waitForFunction(
    () => document.querySelectorAll('.bc-browser-chips')[0].querySelectorAll('button').length === 2
  );
  await page.click('[aria-label="关闭当前标签页"]');
  await page.waitForFunction(
    () => document.querySelectorAll('.bc-browser-chips')[0].querySelectorAll('button').length === 1
  );
  const before = workspace.state();
  await page.goto('about:blank');
  await workspace.close();
  const reopened = createBrowserWorkspace(directory);
  try {
    assert.deepEqual(reopened.state(), before);
    assert.equal(before.bookmarks.length, 1);
    assert.equal(before.tabs.length, 1);
  } finally {
    await reopened.close();
  }
  console.log(
    'Real Chrome, authenticated audio/video, mouse and keyboard, collapsed playback, tabs and persistent bookmarks passed.'
  );
} finally {
  await chrome.close();
  await workspace.close().catch(() => {});
  sessions.close();
  await close(site);
  await close(proxy);
  await fs.rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
