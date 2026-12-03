import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {readBusinessSources} from '../src/web/business-sources.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'loom-business-sources-'));
  const writers = [];
  t.after(() => {
    for (const writer of writers) writer.close();
    rmSync(root, {recursive: true, force: true});
  });
  function database(store, file, schema) {
    const dir = path.join(root, 'state', store);
    mkdirSync(dir, {recursive: true});
    const writer = new DatabaseSync(path.join(dir, file));
    writers.push(writer);
    writer.exec(schema);
    return writer;
  }
  return {root, database};
}

const conversationSchema = `
  CREATE TABLE messages (id TEXT PRIMARY KEY, sequence INTEGER UNIQUE, data TEXT NOT NULL);
  CREATE TABLE replies (id TEXT PRIMARY KEY, data TEXT);
  CREATE TABLE message_projects (message_id TEXT, project_id TEXT, PRIMARY KEY(message_id, project_id));
  CREATE TABLE attachments (id TEXT PRIMARY KEY, message_id TEXT, data TEXT);`;
const insertWeb = (writer, id, sequence, data) =>
  writer.prepare('INSERT INTO messages VALUES (?,?,?)').run(id, sequence, JSON.stringify(data));

test('missing and uninitialized stores have unknown counts, initialized empty stores have zero', t => {
  const {root, database} = fixture(t);
  const missing = readBusinessSources(root);
  assert.deepEqual(missing.channels.web, {ready: false, total: null, pending: null, latestAt: null});
  assert.deepEqual(missing.archives, {historyReady: false, attachmentsReady: false,
    materialsReady: false, snapshotsReady: false, projects: []});
  const web = database('conversation', 'conversation.sqlite', 'CREATE TABLE old_schema (id);');
  assert.equal(readBusinessSources(root).channels.web.ready, false);
  web.exec(conversationSchema);
  const available = readBusinessSources(root);
  assert.deepEqual(available.channels.web, {ready: true, total: 0, pending: 0, latestAt: null});
  assert.equal(available.archives.historyReady, true);
  assert.equal(available.archives.attachmentsReady, true);
  assert.equal(available.archives.materialsReady, false);
  assert.equal(available.channels.mail.ready, false);
});

test('counts only actual incoming work and exposes neither message content nor credentials', t => {
  const {root, database} = fixture(t);
  const web = database('conversation', 'conversation.sqlite', conversationSchema);
  insertWeb(web, 'one', 1, {createdAt: '2026-01-01T00:00:00Z', text: 'PRIVATE-BODY'});
  insertWeb(web, 'two', 2, {role: 'user', createdAt: '2026-01-02T00:00:00Z'});
  insertWeb(web, 'three', 3, {role: 'assistant', createdAt: '2026-01-03T00:00:00Z'});
  web.prepare('INSERT INTO replies VALUES (?,?)').run('one', '{"ok":false,"cancelled":true}');
  const mail = database('mail', 'mail.sqlite', `
    CREATE TABLE mail (phase TEXT, task TEXT);
    CREATE TABLE mail_messages (direction TEXT, sent_at TEXT, body TEXT);`);
  const task = mail.prepare("INSERT INTO mail VALUES (?, 'PRIVATE-BODY')");
  for (const phase of ['pending','correcting','ready','sending','failed','validation_failed','ignored','sent']) {
    task.run(phase);
  }
  const archive = mail.prepare("INSERT INTO mail_messages VALUES (?, ?, 'PRIVATE-BODY')");
  archive.run('incoming', '2026-01-04T00:00:00.000000+00:00');
  archive.run('incoming', null);
  archive.run('outgoing', '2026-01-05T00:00:00.000000+00:00');
  const weixin = database('weixin', 'weixin.sqlite',
    'CREATE TABLE messages (phase TEXT, created_ms INTEGER, context TEXT);');
  const wx = weixin.prepare("INSERT INTO messages VALUES (?, ?, 'PRIVATE-TOKEN')");
  for (const phase of ['pending','answering','reply_ready','preparing_reply','sending','interrupted',
    'missing_context','send_failed','answer_failed','delivery_unknown','delivery_unconfirmed','accepted']) {
    wx.run(phase, Date.parse('2026-01-06T00:00:00Z'));
  }
  const result = readBusinessSources(root);
  assert.deepEqual(result.channels, {
    web: {ready: true, total: 2, pending: 1, latestAt: '2026-01-02T00:00:00.000Z'},
    mail: {ready: true, total: 2, pending: 3, latestAt: '2026-01-04T00:00:00.000Z'},
    weixin: {ready: true, total: 12, pending: 5, latestAt: '2026-01-06T00:00:00.000Z'},
  });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('project archives report material, web attachment, history and snapshot evidence by project ID', t => {
  const {root, database} = fixture(t);
  const web = database('conversation', 'conversation.sqlite', conversationSchema);
  insertWeb(web, 'one', 1, {attachmentIds: ['attached'], text: 'PRIVATE-BODY'});
  web.exec("INSERT INTO message_projects VALUES ('one','p'),('one','tagged');");
  web.exec(`INSERT INTO attachments VALUES ('attached','one','{"name":"web.pdf","file":"PRIVATE-PATH"}'),
    ('orphan','one','{"name":"PRIVATE-ORPHAN"}');`);
  const partial = readBusinessSources(root).archives.projects.find(project => project.id === 'p');
  assert.equal(partial.messageCount, 1);
  assert.equal(partial.attachmentCount, 1);
  assert.equal(partial.registeredMaterialCount, null);
  assert.equal(partial.materialCount, null);
  const files = database('project-materials', 'materials.sqlite',
    'CREATE TABLE project_materials (project_id TEXT, file TEXT, data TEXT, PRIMARY KEY(project_id,file));');
  const add = files.prepare('INSERT INTO project_materials VALUES (?,?,?)');
  for (const name of ['A','B','C','D']) add.run('p', 'PRIVATE-PATH/' + name, JSON.stringify({name}));
  const snapshots = database('project-snapshots', 'snapshots.sqlite',
    'CREATE TABLE snapshots (project_id TEXT PRIMARY KEY, data TEXT);');
  snapshots.prepare('INSERT INTO snapshots VALUES (?,?)').run('snapshot-only', JSON.stringify({
    projectName: 'Project One', generatedAt: '2026-02-03T01:00:00Z', turnCount: 5,
    firstSequence: 1, lastSequence: 9, text: 'PRIVATE-SNAPSHOT',
  }));
  const result = readBusinessSources(root);
  const archived = result.archives.projects;
  assert.deepEqual(archived.map(p => p.id), ['p','snapshot-only','tagged']);
  assert.deepEqual(archived[0], {id: 'p', messageCount: 1, registeredMaterialCount: 4,
    attachmentCount: 1, materialCount: 5, materialNames: ['A','B','C'], snapshot: null});
  assert.deepEqual(archived[1].snapshot, {projectName: 'Project One', generatedAt: '2026-02-03T01:00:00.000Z',
    turnCount: 5, firstSequence: 1, lastSequence: 9});
  assert.deepEqual(archived[2].materialNames, ['web.pdf']);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('short polling observes committed WAL changes and ignores uncommitted writes', t => {
  const {root, database} = fixture(t);
  const web = database('conversation', 'conversation.sqlite',
    'PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;' + conversationSchema);
  insertWeb(web, 'asked', 1, {createdAt: '2026-01-01T00:00:00Z'});
  assert.equal(readBusinessSources(root).channels.web.pending, 1);
  web.exec('BEGIN');
  web.prepare('INSERT INTO replies VALUES (?,?)').run('asked', '{}');
  assert.equal(readBusinessSources(root).channels.web.pending, 1);
  web.exec('COMMIT');
  const after = readBusinessSources(root).channels.web;
  assert.equal(after.total, 1);
  assert.equal(after.pending, 0);
});
