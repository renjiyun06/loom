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
import {startBrowserAgent} from '../../src/web/browser-agent.mjs';
import {runLoomBrowser} from '../../src/tools/loom-browser.mjs';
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
<div id="echo" style="position:absolute;left:600px;top:20px;width:80px;height:80px;background:black"></div>
<script>document.querySelector('input').oninput=e=>{
document.getElementById('echo').style.background=e.target.value.length%2?'white':'black';
history.pushState({},'', '/typed?q='+encodeURIComponent(e.target.value))}</script>`;
const proxy = http.createServer((req, res) => {
  if (new URL(req.url).hostname !== 'fixture.test') return res.writeHead(403).end();
  const pathname = new URL(req.url).pathname;
  if (pathname === '/clip.webm') return res.writeHead(200, {'Content-Type':'video/webm','Content-Length':clip.length}).end(clip);
  const colors = {'/icons/red.svg':'red', '/icons/green.svg':'lime', '/favicon.ico':'blue'};
  if (colors[pathname]) return res.writeHead(200, {'Content-Type':'image/svg+xml'}).end(
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="' + colors[pathname] + '"/></svg>');
  const staticPage = `<!doctype html><meta charset="utf-8"><title>Static fixture</title>
    <link rel="icon" href="icons/red.svg">
    <body style="background:rgb(7,170,64)"><p style="font:12px sans-serif">网页小字 · 中文输入 · Text 0123456789</p>
    <svg style="position:absolute;left:128px;top:128px" width="128" height="32" viewBox="0 0 96 24">
      <defs><pattern id="lines" width="1" height="32" patternUnits="userSpaceOnUse">
        <rect width="1" height="32" fill="white"/><rect width=".5" height="32" fill="black"/>
      </pattern></defs><rect width="128" height="32" fill="url(#lines)"/>
    </svg><button onclick="document.body.style.background='rgb(17,27,213)';document.title='更新后的标题';document.querySelector('link').href='/icons/green.svg'">Change color</button></body>`;
  res.writeHead(200, {'Content-Type': 'text/html;charset=utf-8'}).end(pathname === '/static' ? staticPage : fixture);
});
proxy.on('connect', (req, s) => {
  s.on('error', () => s.destroy());
  s.end('HTTP/1.1 403 Forbidden\r\n\r\n');
});
const proxyUrl = await listen(proxy);
const portProbe = http.createServer();
const debuggingPort = Number(new URL(await listen(portProbe)).port);
await close(portProbe);
const workspace = createBrowserWorkspace(directory, (profile, lost) =>
  openBrowserCapture(profile, lost, async () => ({url: proxyUrl, close() {}}), debuggingPort)
);
const sessions = new LoginSessions(':memory:');
let handler;
let httpInputs = 0;
const fallback = process.argv.includes('--fallback');
let interruptOpen = fallback;
const testAgent = process.argv.includes('--agent'), session = 'loom-browser-test-' + process.pid;
let control, agent;
const site = http.createServer((req, res) => {
  if (req.url === '/api/business/browser/input') httpInputs++;
  if (interruptOpen && req.url === '/api/business/browser/action' && req.headers.cookie) {
    interruptOpen = false;
    req.resume();
    return res.writeHead(503, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Temporary launch failure'}));
  }
  if (fallback && req.url === '/api/business/browser/peer' && req.headers.cookie) return res.writeHead(503).end();
  handler(req, res);
});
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
  if (testAgent) {
    control = await startBrowserAgent(directory, workspace);
    agent = code => runLoomBrowser(session, code, {businessDirectory:directory, harnessState:path.join(directory, 'harness')});
    await agent(`goto_url("chrome://version/")
command_line = js("document.getElementById('command_line').textContent")
assert "--remote-debugging-port=${debuggingPort}" in command_line and "--enable-automation" not in command_line
assert "--headless" not in command_line
goto_url("http://fixture.test/static")
assert js("navigator.webdriver") is True
assert js("document.querySelector('button').textContent") == "Change color"`);
    assert.equal(workspace.state().tabs[0].url, 'http://fixture.test/static');
  }
  assert.equal((await fetch(origin + '/api/business/browser/state')).status, 401);
  assert.equal((await fetch(origin + '/api/business/browser/peer', {method:'POST'})).status, 401);
  const [page] = await chrome.pages();
  const login = sessions.issue(origin);
  await page.setCookie({name: '__Host-loom-web', value: login, url: origin, secure: true, path: '/'});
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
        window.browserAuthLost = true;
      },
      onToggle() {}
    });
    document.body.replaceChildren(document.querySelector('.icon-library'), card.toggle, card.body);
    document.body.style.display = 'block';
    card.body.style.height = '460px';
    card.toggle.style.height = '36px';
    card.setVisible(true);
    card.setOpen(true);
  });
  const address = '.bc-browser-bar input',
    movie = '.bc-browser-screen video';
  if (fallback) await page.waitForSelector('.bc-browser-tab.is-active', {timeout:35000});
  if (!testAgent) {
    await page.type(address, 'http://fixture.test/static');
    await page.keyboard.press('Enter');
  }
  await page.waitForFunction((sel) => document.querySelector(sel).currentTime > 0.2, {timeout: 35000}, movie);
  assert.equal(await page.$eval(movie, v => v.srcObject instanceof MediaStream), !fallback,
    'Check the actual media transport, including the automatic fallback.');
  const rail = '.bc-browser-rail';
  const expectTab = (title, rgb) => page.waitForFunction((title, rgb) => {
    const pick = document.querySelector('.bc-browser-tab.is-active > button');
    const icon = pick?.querySelector('img');
    if (pick?.title !== title || pick.querySelector('.bc-tab-caption').textContent !== title || !icon?.naturalWidth) return false;
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(icon, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0,3).join(',') === rgb;
  }, {timeout:20000}, title, rgb);
  await expectTab('Static fixture', '255,0,0');
  const frame = await page.$eval(movie, el => el.getBoundingClientRect().x);
  const railWidth = await page.$eval(rail, el => el.clientWidth);
  await page.hover(rail);
  await page.waitForFunction((sel, width) => document.querySelector(sel).clientWidth > width + 80, {}, rail, railWidth);
  assert.equal(await page.$eval(movie, el => el.getBoundingClientRect().x), frame);
  const selected = '.bc-browser-tab.is-active > button:first-child';
  const background = el => getComputedStyle(el).backgroundColor;
  const beforeHover = await page.$eval(selected, background);
  await page.hover(selected);
  assert.equal(await page.$eval(selected, background), beforeHover);
  assert.equal(await page.$eval(rail, el => getComputedStyle(el).boxShadow), 'none');
  assert.match(await page.$eval('.bc-browser-tab.is-active', background), /^rgb\((\d+), \1, \1\)$/);
  await page.hover(address);
  await page.waitForFunction((sel, width) => document.querySelector(sel).clientWidth === width, {}, rail, railWidth);
  assert.equal(await page.$('.bc-browser-foot, [aria-label="重新连接网页"]'), null);
  assert.equal(await page.$eval('.bc-browser-notice', el => el.checkVisibility()), false);
  // The fixture has three stripes per two CSS pixels; upscaling a blurred capture cannot recreate them.
  const detail = await page.$eval(movie, v => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    const scale = v.videoWidth / 1024;
    ctx.drawImage(v, 144 * scale, 144 * scale, 64 * scale, scale, 0, 0, canvas.width, 1);
    const pixels = ctx.getImageData(0, 0, canvas.width, 1).data;
    let difference = 0;
    for (let i = 0; i < canvas.width; i += 2) difference += Math.abs(pixels[4*i] - pixels[4*(i+1)]);
    return {width:v.videoWidth, height:v.videoHeight, stripeContrast:Math.round(2 * difference / canvas.width)};
  });
  console.log('Decoded static page:', detail);
  assert.ok(detail.width >= 1536 && detail.height >= 864, 'The card should receive the high-density page.');
  assert.ok(detail.stripeContrast >= 160, 'Fine strokes should remain distinguishable in the received video.');
  if (testAgent) {
    await agent(`js("document.querySelector('button').click()")`);
    await expectTab('更新后的标题', '0,255,0');
    await page.waitForFunction(sel => {
      const video = document.querySelector(sel), ctx = document.createElement('canvas').getContext('2d');
      ctx.drawImage(video, video.videoWidth/2, video.videoHeight/2, 1, 1, 0, 0, 1, 1);
      const [r,g,b] = ctx.getImageData(0, 0, 1, 1).data;
      return b > 170 && r < 60 && g < 75;
    }, {timeout:10000}, movie);
    console.log('Browser Harness navigated before the viewer opened; a DOM click changed pixels in the live card.');
  }
  await page.click(address, {clickCount:3});
  await page.keyboard.type('http://fixture.test/start');
  await page.keyboard.press('Enter');
  await expectTab('Media fixture', '0,0,255');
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
        const input = v.srcObject ? ctx.createMediaStreamSource(v.srcObject) : ctx.createMediaElementSource(v),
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
  // Time a real keydown through remote input, rendering, encoding and presentation.
  const timings = [];
  for (let i = 0; i < 14; i++) {
    await page.$eval(movie, (video, white) => {
      const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
      window.keyEcho = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Key echo missing from presented video')), 7000);
        document.addEventListener('keydown', () => {
          const start = performance.now();
          function frame() {
            ctx.drawImage(video, video.videoWidth * 640 / 1024, video.videoHeight * 60 / 576, 1, 1, 0, 0, 1, 1);
            const red = ctx.getImageData(0, 0, 1, 1).data[0];
            if (white ? red > 200 : red < 40) {
              clearTimeout(timeout);
              resolve(performance.now() - start);
            } else video.requestVideoFrameCallback(frame);
          }
          video.requestVideoFrameCallback(frame);
        }, {once: true, capture: true});
      });
    }, i % 2 === 0);
    await page.keyboard.type('a');
    const elapsed = await page.evaluate(() => window.keyEcho);
    if (i >= 2) timings.push(elapsed);
  }
  timings.sort((a,b) => a-b);
  assert.equal(httpInputs > 0, fallback, 'Direct mode should use the ordered WebRTC input channel.');
  console.log('Keydown to visible echo (same host), samples=%d median=%d ms p90=%d ms',
    timings.length, Math.round((timings[5]+timings[6])/2), Math.round(timings[10]));
  const keyboard = await page.createCDPSession();
  await keyboard.send('Input.imeSetComposition', {text:'zhongwen', selectionStart:8, selectionEnd:8});
  await keyboard.send('Input.insertText', {text:'中文'});
  await page.waitForFunction(() => new URL(document.querySelector('.bc-browser-bar input').value)
    .searchParams.get('q') === 'Loom' + 'a'.repeat(14) + '中文');
  await page.click('[aria-label="后退"]');
  await page.waitForSelector('[aria-label="前进"]:enabled');
  await page.click('[aria-label="前进"]');
  await page.waitForFunction(sel => document.querySelector(sel).value.includes('q=Loom'), {}, address);
  await page.click('[aria-label="收起浏览器"]');
  const collapsedAt = await page.$eval(movie, v => v.currentTime);
  await page.waitForFunction((sel, last) => {
    const v = document.querySelector(sel);
    return !v.paused && !v.muted && v.currentTime > last + 0.25;
  }, {}, movie, collapsedAt);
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
  await page.click('[aria-label="展开浏览器"]');
  await page.click('[aria-label="新建标签页"]');
  await page.waitForFunction(
    () => document.querySelectorAll('.bc-browser-tab').length === 2
  );
  await page.waitForFunction((sel) => document.querySelector(sel).currentTime > 0.2, {timeout:35000}, movie);
  await page.hover(address);
  await page.hover(rail);
  await page.waitForFunction(sel => document.querySelector(sel).clientWidth >= 210, {}, rail);
  await page.click('.bc-browser-tab:first-child > button:first-child');
  await page.waitForFunction(sel => document.querySelector(sel).value.includes('q=Loom'), {}, address);
  await page.click('.bc-browser-tab:nth-child(2) > button:first-child');
  await page.waitForFunction(sel => !document.querySelector(sel).value, {}, address);
  await page.click('.bc-browser-tab.is-active > button + button');
  await page.waitForFunction(
    () => document.querySelectorAll('.bc-browser-tab').length === 1
  );
  await expectTab('Clicked', '0,0,255');
  const before = workspace.state();
  assert.equal(before.tabs[0].title, 'Clicked');
  assert.match(before.tabs[0].favicon, /^data:image\/png;base64,/);
  await page.waitForFunction((sel) => document.querySelector(sel).currentTime > 0.2, {timeout:35000}, movie);
  sessions.revoke(login, origin);
  await page.waitForFunction(() => window.browserAuthLost && !document.querySelector('.bc-browser-screen video').srcObject,
    {timeout:15000});
  await page.goto('about:blank');
  await workspace.close();
  const reopened = createBrowserWorkspace(directory);
  try {
    assert.deepEqual(reopened.state().tabs, before.tabs);
    assert.equal(reopened.state().active, before.active);
    assert.equal(before.tabs.length, 1);
  } finally {
    await reopened.close();
  }
  console.log(
    'Visible Business Chrome, authenticated audio/video, mouse and keyboard, collapsed playback, navigation and vertical tabs passed.'
  );
} finally {
  control?.close();
  await chrome.close();
  await workspace.close().catch(() => {});
  sessions.close();
  await close(site);
  await close(proxy);
  await fs.rm(directory, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
