import assert from 'node:assert/strict';
import http from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {createHandler} from '../../src/web/server.mjs';

const require = createRequire(new URL('../../runtime/mermaid/package.json', import.meta.url));
const chrome = await require('puppeteer-core').launch({executablePath:chromiumPath(),headless:true,pipe:true});
let assets, baseline = false;
const events = [], chats = ['main','cedar','daily'];
const server = http.createServer((req,res) => {
  const url = new URL(req.url,'http://localhost');
  if (!url.pathname.startsWith('/api/')) return assets(req,res);
  const send = data => res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
  if (url.pathname === '/api/reply-push/key') return res.writeHead(503).end();
  if (url.pathname === '/api/chat-entries') return send({sessions:chats});
  if (url.pathname.endsWith('/state')) return send({messages:[],nextBefore:null,busy:false});
  if (url.pathname === '/api/reply-completions') {
    const cursor = url.searchParams.get('main');
    if (cursor === null) baseline = true;
    return send({cursors:{main:events.length}, replies:cursor === null ? [] : events.slice(Number(cursor))});
  }
  return res.writeHead(503).end();
});

try {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  assets = createHandler({origin, username:'test', passwordSalt:'00'.repeat(16), passwordHash:'00'.repeat(32)}, {});
  const ctx = chrome.defaultBrowserContext();
  await ctx.overridePermissions(origin,['notifications']);
  const page = await chrome.newPage();
  await page.evaluateOnNewDocument(() => localStorage.setItem('loom-web-reply-notifications','on'));
  const dev = await page.createCDPSession();
  let registrationId;
  dev.on('ServiceWorker.workerRegistrationUpdated', ({registrations}) => {
    for (const row of registrations) if (row.scopeURL === origin + '/') registrationId = row.registrationId;
  });
  await dev.send('ServiceWorker.enable');
  await page.goto(origin);
  await page.bringToFront();
  await page.waitForFunction(() => navigator.serviceWorker.controller && !document.hidden && document.hasFocus());
  assert.ok(baseline);
  const workerTarget = await chrome.waitForTarget(target=>target.type()==='service_worker' && target.url()===origin+'/reply-worker.js');
  const worker = await workerTarget.worker();
  // Windows headless Chrome can accept a notification but return an empty getNotifications().
  // Record successful calls to the real notification API at the point of delivery.
  await worker.evaluate(() => {
    const show = ServiceWorkerRegistration.prototype.showNotification;
    self.displayed = [];
    ServiceWorkerRegistration.prototype.showNotification = async function(title, options) {
      await show.call(this, title, options);
      self.displayed.push({tag: options.tag, title});
    };
  });
  async function expectTags(expected) {
    const deadline = Date.now() + 10000;
    let tags;
    do {
      tags = await worker.evaluate(()=>self.displayed.map(row => row.tag).sort());
      if (tags.length >= expected.length) break;
      await delay(100);
    } while (Date.now() < deadline);
    assert.deepEqual(tags, expected.slice().sort());
  }
  events.push({chat:'cedar',id:'first',ok:true},{chat:'main',id:'second',ok:true});
  const tags = ['loom-reply-cedar-first','loom-reply-main-second'];
  await expectTags(tags);
  assert.deepEqual(await worker.evaluate(() => self.displayed.map(row => row.title).sort()),
    ['Loom cedar 有新回复', 'Loom main 有新回复']);
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message',
    {data:{type:'open-reply',chat:'cedar',id:'first'}})));
  await page.waitForFunction(() => document.getElementById('chatSessionName').textContent === 'cedar');
  assert.deepEqual(await page.evaluate(() => [
    document.title, document.getElementById('navChat').getAttribute('aria-label'), document.getElementById('phoneReaderBack').getAttribute('aria-label'),
  ]), ['Loom cedar', 'cedar', '返回聊天（cedar）']);
  const blank = await chrome.newPage();
  await blank.bringToFront();
  events.push({chat:'daily',id:'third',ok:true});
  assert.ok(await page.evaluate(()=>document.hidden));
  tags.push('loom-reply-daily-third');
  await expectTags(tags);
  assert.ok(registrationId);
  const injector = await blank.createCDPSession();
  await injector.send('ServiceWorker.enable');
  await page.close();
  await injector.send('ServiceWorker.deliverPushMessage',{origin,registrationId,data:JSON.stringify(events[0])});
  const reply = {origin,registrationId,data:JSON.stringify({chat:'daily',id:'closed',ok:true})};
  await injector.send('ServiceWorker.deliverPushMessage',reply);
  tags.push('loom-reply-daily-closed');
  await expectTags(tags);
  console.log('Foreground, background and closed-tab notifications passed across three chats.');
} finally {
  await chrome.close();
  server.closeAllConnections();
  server.close();
}
