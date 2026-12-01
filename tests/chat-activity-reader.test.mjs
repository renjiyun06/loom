import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createChatActivityReader} from '../src/web/chat-activity-reader.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE loom_activities(seq INTEGER PRIMARY KEY, visible INTEGER, data TEXT, change_revision INTEGER);
    CREATE INDEX loom_activity_revision ON loom_activities(change_revision);
    CREATE TABLE loom_sessions(id TEXT PRIMARY KEY, client_key TEXT);
    INSERT INTO loom_sessions VALUES('main','main-key'),('other','other-key');
    CREATE TABLE loom_web_activity_owner(client_key TEXT,seq INTEGER,PRIMARY KEY(client_key,seq)) WITHOUT ROWID;`);
  const insert = db.prepare('INSERT INTO loom_activities VALUES(?,?,?,?)');
  const assign = db.prepare('INSERT INTO loom_web_activity_owner VALUES(?,?)');
  const update = db.prepare('UPDATE loom_activities SET data=json_patch(data,?), change_revision=? WHERE seq=?');
  return {
    reader: createChatActivityReader(db),
    add(seq, data, {owner = 'main-key', visible = 1, revision = seq} = {}) {
      insert.run(seq, visible, JSON.stringify({at: '2026-12-01T16:00:00+08:00', status: 'inProgress', ...data}), revision);
      if (owner) assign.run(owner, seq);
    },
    update(seq, revision, data) { update.run(JSON.stringify(data), revision, seq); },
  };
}

test('public Codex rows contain only safe, bounded metadata from the main session', t => {
  const {reader, add} = fixture(t);
  const secret = 'private test contents';
  add(1, {type: 'reasoning', text: secret});
  add(2, {type: 'mcpToolCall', server: 'node_repl', tool: 'js', title: secret, arguments: {password: secret},
    status: 'completed', durationMs: 173, success: false, error: secret, result: {message: secret}});
  add(3, {type: 'commandExecution', command: secret, aggregatedOutput: secret, status: 'completed', exitCode: 2, durationMs: 0});
  add(4, {type: 'contextCompaction', text: secret, status: 'completed'});
  add(5, {type: 'dynamicToolCall', tool: 'runtime_eval', arguments: {code: secret}, status: 'interrupted',
    execution: {title: secret, summary: secret, status: 'interrupted'}});
  add(6, {type: 'agentMessage', phase: 'final_answer', text: secret, status: 'completed'});
  add(7, {type: 'plan', text: secret, status: 'completed'});
  add(8, {type: 'fileChange', changes: [secret]});
  add(9, {type: 'webSearch', action: secret});
  add(10, {type: 'dynamicToolCall', tool: secret, at: secret, status: secret});
  add(11, {type: 'loomActivity', phase: 'callRequest', text: secret});
  add(12, {type: 'agentMessage', text: secret}, {visible: 0});
  add(13, {type: 'reasoning'}, {owner: 'other-key'});
  add(14, {type: 'commandExecution'}, {owner: null});
  const {items, nextBefore} = reader.page();
  assert.equal(nextBefore, null);
  assert.deepEqual(items.map(row => row.seq), [1,2,3,4,5,6,7,8,9,10]);
  assert.deepEqual(items.map(row => row.kind), ['reasoning','tool','command','compaction','tool','message','plan','file','search','tool']);
  assert.deepEqual(items[1], {seq: 2, revision: 2, at: '2026-12-01T08:00:00.000Z',
    kind: 'tool', title: 'node_repl.js', status: 'failed', durationMs: 173});
  assert.equal(items[2].status, 'failed');
  assert.equal(items[2].durationMs, 0);
  assert.equal(items[4].status, 'interrupted');
  assert.equal(items[4].title, 'runtime_eval');
  assert.equal(items[9].status, 'unknown');
  assert.equal(items[9].at, null);
  assert.equal(items[9].title, '工具调用');
  for (const row of items) assert.ok(Object.keys(row).every(key =>
    ['seq','revision','kind','status','at','title','durationMs'].includes(key)));
  assert.ok(!JSON.stringify(items).includes(secret));
});

test('history pages are bounded, chronological and do not overlap', t => {
  const {reader, add} = fixture(t);
  for (let i = 1; i <= 100; i++) add(i, {type: 'reasoning'});
  const latest = reader.page(), older = reader.page(latest.nextBefore), oldest = reader.page(older.nextBefore);
  assert.equal(latest.items.length, 40);
  assert.equal(older.items.length, 40);
  assert.equal(oldest.nextBefore, null);
  assert.deepEqual([...oldest.items,...older.items,...latest.items].map(row => row.seq), Array.from({length: 100}, (_, i) => i + 1));
  const initial = reader.page(null, 25);
  assert.equal(initial.items.length, 25);
  assert.equal(initial.nextBefore, 76);
  const previous = reader.page(initial.nextBefore);
  assert.equal(previous.items.length, 40);
  assert.equal(previous.items.at(-1).seq, 75);
  assert.equal(reader.page(26, 25).nextBefore, null);
  for (const size of [0, -1, 41, 1.5]) assert.throws(() => reader.page(null, size), RangeError);
});

test('incremental cursor uses revision plus stable sequence, including in-place completions', t => {
  const {reader, add, update} = fixture(t);
  assert.deepEqual(reader.highWater(), {revision: 0, seq: 0});
  add(1, {type: 'reasoning'});
  add(2, {type: 'dynamicToolCall', tool: 'runtime_eval'});
  add(3, {type: 'commandExecution'});
  const start = reader.highWater();
  update(2, 4, {status: 'completed', durationMs: 340, success: true});
  update(1, 4, {status: 'completed', text: 'private reasoning'});
  add(4, {type: 'fileChange'}, {owner: 'other-key', revision: 5});
  const first = reader.changes(start, 1);
  assert.equal(first.length, 1);
  assert.equal(first[0].seq, 1);
  assert.equal(first[0].status, 'completed');
  const second = reader.changes(first[0], 1);
  assert.equal(second.length, 1);
  assert.equal(second[0].seq, 2);
  assert.equal(second[0].revision, 4);
  assert.equal(second[0].durationMs, 340);
  assert.deepEqual(reader.changes(second[0], 1), []);
  assert.deepEqual(reader.highWater(), {revision: 5, seq: 4});
});
