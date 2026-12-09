import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {sessionBrowser} from '../../src/tools/session-browser.mjs';
import {runLoomBrowser} from '../../src/tools/loom-browser.mjs';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';

const require = createRequire(new URL('../../runtime/mermaid/package.json', import.meta.url));
const puppeteer = require('puppeteer-core');
const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-session-browser-'));
const directory = path.join(folder, 'state');
await fs.mkdir(directory);
const launched = new Set();
const blocker = http.createServer((_request, response) => response.writeHead(404).end());
async function open(session) {
  const row = await sessionBrowser('open', session, directory);
  launched.add(row.endpoint);
  return row;
}
async function closeBrowser(endpoint) {
  const browser = await puppeteer.connect({browserWSEndpoint:endpoint});
  const exited = new Promise(resolve => browser.once('disconnected', resolve));
  await browser.close();
  await exited;
  launched.delete(endpoint);
}
async function checkBusinessLaunch() {
  const overviewDatabase = path.join(folder, 'sessions.sqlite');
  const db = new DatabaseSync(overviewDatabase);
  db.exec("CREATE TABLE loom_sessions(id TEXT PRIMARY KEY); INSERT INTO loom_sessions VALUES ('alpha'), ('beta')");
  db.close();
  const loginSessions = new LoginSessions(':memory:');
  let handler;
  const web = http.createServer((req, res) => handler(req, res));
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + web.address().port;
  handler = createHandler({origin, username:'test', passwordSalt:'00'.repeat(16), passwordHash:'00'.repeat(32),
    loginSessions, overviewDatabase, businessRoot:folder}, {});
  const url = origin + '/api/business/session-browsers';
  const headers = {cookie:'__Host-loom-web=' + loginSessions.issue(origin), origin, 'content-type':'application/json'};
  const launch = session => fetch(url, {method:'POST', headers, body:JSON.stringify({session})});
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(origin + '/api/business/browser/state', {headers})).status, 404);
    assert.equal((await launch('unknown')).status, 400);
    const response = await launch('beta');
    assert.equal(response.status, 200);
    const publicRow = await response.json(), live = await sessionBrowser('existing', 'beta', directory);
    launched.add(live.endpoint);
    assert.deepEqual(publicRow, {session:'beta', port:live.port, profile:live.profile, running:true});
    const status = await fetch(url, {headers});
    assert.equal(status.status, 200);
    const rows = (await status.json()).sessions;
    assert.deepEqual(rows.find(row => row.session === 'beta'), {...publicRow, launchable:true});
    return live;
  } finally {
    web.closeAllConnections();
    await new Promise(resolve => web.close(resolve));
    loginSessions.close();
  }
}
try {
  await assert.rejects(sessionBrowser('existing', 'unused', directory));
  const [a, secondA, b] = await Promise.all([open('alpha'), open('alpha'), open('beta')]);
  assert.equal(a.endpoint, secondA.endpoint);
  assert.notEqual(a.port, b.port);
  assert.notEqual(a.profile, b.profile);
  for (const row of [a, b]) assert.ok(row.port >= 29222 && row.port <= 30222);
  assert.equal((await sessionBrowser('list', undefined, directory)).length, 2);
  await assert.rejects(open('ALPHA'), /不匹配/);

  // Recover a running browser even if the launcher died before recording it.
  const db = new DatabaseSync(path.join(directory, 'session-browsers.sqlite'));
  db.prepare('DELETE FROM browsers WHERE session=?').run('alpha');
  db.close();
  assert.equal((await sessionBrowser('existing', 'alpha', directory)).endpoint, a.endpoint);

  await closeBrowser(b.endpoint);
  await delay(700);
  const restarted = await checkBusinessLaunch();
  assert.equal(restarted.port, b.port);
  assert.notEqual(restarted.endpoint, b.endpoint);
  if (process.argv.includes('--agent')) {
    const client = await puppeteer.connect({browserWSEndpoint:restarted.endpoint});
    try {
      const [page] = await client.pages();
      await page.goto('data:text/html,<title>Loom session fixture</title>');
      const inspect = 'tab = next(t for t in list_tabs() if t.get("title") == "Loom session fixture")\n' +
        'switch_tab(tab["target_id"])\nassert js("document.title") == "Loom session fixture"';
      await runLoomBrowser('beta', inspect, {existingOnly:true, stateDirectory:directory});
      assert.equal(await page.title(), 'Loom session fixture');
      console.log('Browser Harness attached to the registered session and read its existing tab.');
    } finally { await client.disconnect(); }
  }

  await closeBrowser(a.endpoint);
  await delay(700);
  await new Promise((resolve, reject) => blocker.once('error', reject).listen(a.port, '127.0.0.1', resolve));
  await assert.rejects(sessionBrowser('existing', 'alpha', directory), /没有可连接/);
  assert.equal((await sessionBrowser('status', undefined, directory)).find(row => row.session === 'alpha').running, false);
  const moved = await open('alpha');
  assert.notEqual(moved.port, a.port);
  assert.notEqual(moved.port, b.port);
  assert.equal(moved.profile, a.profile);
  assert.equal((await sessionBrowser('existing', 'alpha', directory)).endpoint, moved.endpoint);
  const oldBrowser = await puppeteer.launch({executablePath:chromiumPath(), headless:true,
    userDataDir:path.join(directory, 'browser-profiles', 'legacy'), args:['--remote-debugging-port=0']});
  try {
    const legacy = await sessionBrowser('existing', 'legacy', directory);
    assert.equal(legacy.endpoint, oldBrowser.wsEndpoint());
    await assert.rejects(open('legacy'), /旧 Chrome/);
  } finally {
    await oldBrowser.close();
  }
  console.log('Session isolation, concurrent launches, recovery, stable ports and occupied-port reassignment passed.');
} finally {
  if (blocker.listening) {
    blocker.closeAllConnections();
    await new Promise(resolve => blocker.close(resolve));
  }
  await Promise.all([...launched].map(closeBrowser));
  const resolved = await fs.realpath(folder);
  assert.equal(path.dirname(resolved), await fs.realpath(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('loom-session-browser-'));
  await fs.rm(resolved, {recursive:true, force:true, maxRetries:8, retryDelay:250});
}
