import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {createHandler, createLiveBridge} from '../src/web/server.mjs';

test('authenticated state and history read committed chat data while GT is paused', async t => {
  const temporary = path.resolve(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(temporary, 'loom-web-read-'));
  assert.equal(path.dirname(fixture), temporary);
  const directory = path.join(fixture, 'conversation');
  const audioDirectory = path.join(fixture, 'audio');
  const runtimeDirectory = path.join(fixture, 'ipc');
  const mailbox = path.join(runtimeDirectory, 'mailbox');
  await Promise.all([fs.mkdir(directory), fs.mkdir(audioDirectory), fs.mkdir(mailbox, {recursive: true})]);
  await fs.writeFile(path.join(mailbox, 'checkpoint-paused.st'), 'nil');
  await fs.writeFile(path.join(runtimeDirectory, 'runtime-status.json'), JSON.stringify({
    status: 'ready', sessionControl: 'fixture-session',
  }));
  await fs.writeFile(path.join(runtimeDirectory, 'web-conversation-state.json'), JSON.stringify({
    session: 'fixture-session', currentId: 'current',
  }));

  const bridge = createLiveBridge({directory, audioDirectory, runtimeDirectory});
  const origin = 'https://127.0.0.1:8443';
  const loginSessions = new LoginSessions(':memory:');
  const Cookie = '__Host-loom-web=' + loginSessions.issue(origin);
  const diagnostics = [];
  const server = http.createServer(createHandler({origin, username: 'loom', passwordSalt: '00'.repeat(16),
    passwordHash: '00'.repeat(32), loginSessions, syncDiagnostic: entry => diagnostics.push(entry)}, bridge));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let database;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    bridge.close();
    loginSessions.close();
    database?.close();
    await fs.rm(fixture, {recursive: true, force: true});
  });

  function request(pathname, headers = {Cookie}) {
    return new Promise((resolve, reject) => {
      const req = http.get({hostname: '127.0.0.1', port: server.address().port, path: pathname,
        headers: {Host: new URL(origin).host, ...headers}, signal: AbortSignal.timeout(3500)}, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({status: response.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8'))}));
      });
      req.on('error', reject);
    });
  }

  assert.equal((await request('/api/state', {})).status, 401);
  const starting = await request('/api/state');
  assert.equal(starting.status, 503);
  assert.equal(starting.body.code, 'conversation_read_unavailable');
  assert.equal(diagnostics.at(-1).kind, 'storage_unavailable');

  database = new DatabaseSync(path.join(directory, 'conversation.sqlite'));
  database.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE messages(id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, audio_id TEXT UNIQUE, data TEXT NOT NULL);
    CREATE TABLE replies(id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL);
    CREATE TABLE attachments(id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id), data TEXT NOT NULL);
    CREATE TABLE staged_browser_replies(id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL);
  `);
  const insert = database.prepare('INSERT INTO messages VALUES (?, ?, NULL, ?)');
  insert.run('past', 1, JSON.stringify({id: 'past', text: 'older message'}));
  insert.run('current', 2, JSON.stringify({id: 'current', text: 'newer message'}));
  database.prepare('INSERT INTO replies VALUES (?, ?)').run('past', JSON.stringify({id: 'past', text: 'saved reply'}));

  // No GT process consumes the mailbox. Both routes must still return these rows.
  const [now, history] = await Promise.all([request('/api/state'), request('/api/history?before=2')]);
  assert.equal(now.status, 200);
  assert.equal(now.body.busy, true);
  assert.equal(now.body.latestReplyId, 'past');
  assert.deepEqual(now.body.messages.map(message => [message.id, message.text, Boolean(message.processing)]),
    [['past-user', 'older message', false], ['past-assistant', 'saved reply', false],
      ['current-user', 'newer message', true]]);
  assert.equal(history.status, 200);
  assert.equal(history.body.nextBefore, null);
  assert.deepEqual(history.body.messages.map(message => [message.id, message.text]),
    [['past-user', 'older message'], ['past-assistant', 'saved reply']]);
  const registeredChats = JSON.parse(await fs.readFile(new URL('../config/chat-entries.json', import.meta.url), 'utf8'));
  assert.deepEqual((await request('/api/chat-entries')).body, {sessions: registeredChats});
  assert.equal((await request('/api/chat/cedar/state', {})).status, 401);
  assert.equal((await request('/api/chat/tool-only/state')).status, 404);
  const cedarDir = path.join(fixture, 'chat-sessions', 'cedar');
  await fs.mkdir(cedarDir, {recursive: true});
  const cedar = new DatabaseSync(path.join(cedarDir, 'conversation.sqlite'));
  try {
    for (const {sql} of database.prepare("SELECT sql FROM sqlite_master WHERE type='table'").all()) cedar.exec(sql);
    cedar.prepare('INSERT INTO messages VALUES (?, ?, NULL, ?)').run('independent', 1,
      JSON.stringify({id: 'independent', role: 'assistant', text: 'Cedar only'}));
    const named = await request('/api/chat/cedar/state');
    assert.equal(named.status, 200);
    assert.equal(named.body.busy, false);
    assert.deepEqual(named.body.messages.map(m => m.text), ['Cedar only']);
    assert.deepEqual((await request('/api/state')).body.messages, now.body.messages);
  } finally { cedar.close(); }
  assert.deepEqual(await fs.readdir(mailbox), ['checkpoint-paused.st']);
});
