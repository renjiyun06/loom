import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {createBrowserWorkspace} from '../src/web/browser-workspace.mjs';
import {requestBrowserAgent, startBrowserAgent} from '../src/web/browser-agent.mjs';
import {openBrowserNetwork, publicAddress} from '../src/web/browser-network.mjs';

test('the local control socket requires its file credential and rejects browser-origin requests', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-browser-agent-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  let calls = 0;
  const control = await startBrowserAgent(dir, {agent(action, session) { calls++; return {action, session}; }});
  t.after(() => control.close());
  const {socketPath, token} = JSON.parse(await fs.readFile(path.join(dir, 'agent-control.json'), 'utf8'));
  for (const headers of [{}, {authorization:'Bearer ' + token, origin:'https://example.org'}]) {
    const status = await new Promise((resolve, reject) => {
      http.request({socketPath, method:'POST', path:'/attach/test', headers}, res => {
        res.resume(); resolve(res.statusCode);
      }).once('error', reject).end();
    });
    assert.equal(status, 403);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await requestBrowserAgent(dir, 'attach', 'test'), {action:'attach', session:'test'});
  assert.equal(calls, 1);
});

test('opening Business shows one desktop tab and releasing the agent leaves the window open', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-visible-window-'));
  t.mock.timers.enable({apis:['setTimeout']});
  let launches = 0, closes = 0, front = 0;
  const workspace = createBrowserWorkspace(dir, (_profile, onLost) => {
    launches++;
    return {tab: () => ({on() {}, bringToFront() { front++; }, async close() {}}),
      agentTarget: () => ({}), close() { closes++; onLost(); }};
  });
  try {
    const {active} = await workspace.change({action:'open'});
    assert.equal((await workspace.change({action:'open'})).active, active);
    await workspace.agent('attach', 'test', active);
    await workspace.agent('release', 'test');
    t.mock.timers.tick(121000);
    await workspace.change({action:'select', id:active});
    assert.equal(workspace.state().tabs.length, 1);
    assert.equal(launches, 1);
    assert.equal(front, 3);
    assert.equal(closes, 0);
    await workspace.change({action:'close', id:active});
    assert.equal(closes, 1);
  } finally {
    t.mock.timers.reset();
    await workspace.close();
    await fs.unlink(path.join(dir, 'workspace.sqlite'));
    await fs.rmdir(dir);
  }
});

test('saved browser tabs, order and selection survive reopening without launching Chrome', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-tab-state-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  let workspace = createBrowserWorkspace(dir, () => assert.fail('Chrome should open only for a live page'));
  assert.deepEqual(workspace.state(), {tabs: [], active: null, canGoBack:false, canGoForward:false});
  const one = (await workspace.change({action: 'new', url: 'example.org'})).active;
  const two = (await workspace.change({action: 'new', url: 'https://www.w3.org/'})).active;
  await workspace.change({action: 'select', id: one});
  const state = workspace.state();
  assert.equal(state.tabs[0].id, one);
  assert.equal(state.tabs[1].id, two);
  assert.equal(state.tabs[0].url, 'https://example.org/');
  await workspace.close();
  workspace = createBrowserWorkspace(dir);
  assert.deepEqual(workspace.state(), state);
  await assert.rejects(workspace.change({action: 'new', url: 'file:///C:/Windows'}), /HTTP/);
  const after = await workspace.change({action: 'close', id: one});
  assert.equal(after.active, two);
  await workspace.close();
});

test('tabs saved before favicon support keep their identity, title and selection', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-tab-upgrade-'));
  const db = new DatabaseSync(path.join(dir, 'workspace.sqlite'));
  db.exec(`CREATE TABLE tabs(id TEXT PRIMARY KEY,url TEXT NOT NULL,title TEXT NOT NULL);
    CREATE TABLE selection(singleton INTEGER PRIMARY KEY,id TEXT);
    INSERT INTO tabs VALUES('saved','https://example.org/','Saved page');
    INSERT INTO selection VALUES(1,'saved');`);
  db.close();
  const workspace = createBrowserWorkspace(dir, () => assert.fail('Reading saved tabs must not launch Chrome'));
  t.after(async () => {
    await workspace.close();
    await fs.rm(dir, {recursive:true, force:true});
  });
  const state = await workspace.refreshState();
  assert.equal(state.active, 'saved');
  assert.deepEqual({...state.tabs[0]}, {id:'saved',url:'https://example.org/',title:'Saved page',favicon:''});
  assert.equal((await workspace.change({action:'new'})).tabs.length, 2);
});

test('browser network excludes host services, private IPs and mapped addresses', async (t) => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '172.16.2.3',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fd12::1',
    '2002:7f00:1::'
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress('1.1.1.1'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  const proxy = await openBrowserNetwork();
  t.after(() => proxy.close());
  const address = new URL(proxy.url);
  const code = await new Promise((resolve, reject) => {
    http
      .get({hostname: address.hostname, port: address.port, path: 'http://localhost/'}, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
      .on('error', reject);
  });
  assert.equal(code, 403);
});
