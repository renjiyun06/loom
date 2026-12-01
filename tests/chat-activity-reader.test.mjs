import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createChatActivityReader} from '../src/web/chat-activity-reader.mjs';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE loom_activities(seq INTEGER PRIMARY KEY, visible INTEGER, data TEXT, change_revision INTEGER, call_id TEXT, item_id TEXT);
    CREATE INDEX loom_activity_revision ON loom_activities(change_revision);
    CREATE TABLE calls(request_id TEXT PRIMARY KEY, state TEXT, request_json TEXT, result_json TEXT);
    INSERT INTO calls VALUES('turn','started','{"prompt":"real input"}',NULL);
    CREATE TABLE loom_sessions(id TEXT PRIMARY KEY, client_key TEXT);
    INSERT INTO loom_sessions VALUES('main','main-key'),('other','other-key');
    CREATE TABLE loom_web_activity_owner(client_key TEXT,seq INTEGER,PRIMARY KEY(client_key,seq)) WITHOUT ROWID;`);
  const insert = db.prepare('INSERT INTO loom_activities VALUES(?,?,?,?,?,?)');
  const assign = db.prepare('INSERT INTO loom_web_activity_owner VALUES(?,?)');
  const update = db.prepare('UPDATE loom_activities SET data=json_patch(data,?), change_revision=? WHERE seq=?');
  return {
    db, reader: createChatActivityReader(db),
    add(seq, data, {owner = 'main-key', visible = 1, revision = seq, call = 'turn', item = String(seq)} = {}) {
      insert.run(seq, visible, JSON.stringify({at: '2026-12-01T16:00:00+08:00', status: 'inProgress', ...data}), revision, call, item);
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
  add(6, {type: 'agentMessage', phase: 'final_answer', text: secret, status: 'interrupted'});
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
  assert.deepEqual(items[1], {seq: 2, revision: 2, turnId: 'turn', turnStatus: 'running', at: '2026-12-01T08:00:00.000Z',
    kind: 'tool', title: 'node_repl.js', status: 'failed', durationMs: 173});
  assert.equal(items[2].status, 'failed');
  assert.equal(items[2].durationMs, 0);
  assert.equal(items[4].status, 'interrupted');
  assert.equal(items[4].title, 'runtime_eval');
  assert.equal(items[9].status, 'unknown');
  assert.equal(items[9].at, null);
  assert.equal(items[9].title, '工具调用');
  for (const row of items) assert.ok(Object.keys(row).every(key =>
    ['seq','revision','turnId','turnStatus','phase','kind','status','at','title','durationMs'].includes(key)));
  assert.ok(!JSON.stringify(items).includes(secret));
});

test('a bounded snapshot includes the full turn dialogue, actual input, published result and its resume cursor', t => {
  const {reader, add, db} = fixture(t);
  const call = {type: 'loomActivity', phase: 'callRequest', text: 'display description'};
  add(1, call, {visible: 0, item: 'web-call-request'});
  add(2, {type: 'agentMessage', phase: 'commentary', text: 'first update'});
  add(3, {type: 'agentMessage', phase: 'partial_answer', text: 'partial reply'}, {visible: 0});
  add(4, {type: 'loomActivity', phase: 'callSteer', text: 'second actual input'}, {visible: 0});
  add(5, {type: 'agentMessage', phase: 'final_answer', text: 'discarded draft'});
  add(6, {type: 'agentMessage', phase: 'final_answer', text: 'published reply', status: 'completed'});
  add(7, {type: 'subAgentActivity', text: 'private subagent details'});
  add(8, {type: 'newNativeActivity', text: 'private body'});
  add(9, {type: 'agentMessage', phase: 'commentary', text: 'other session'}, {owner: 'other-key', call: 'other'});
  const pending = reader.page(null, 2);
  assert.equal(pending.cursor, '9-9');
  assert.equal(pending.nextBefore, 7);
  assert.deepEqual(pending.items.map(row => row.seq), [7,8]);
  assert.deepEqual(pending.context.map(row => [row.kind, row.text]),
    [['request','real input'],['message','first update'],['message','partial reply'],['request','second actual input'],
      ['message',undefined],['message','published reply']]);
  assert.deepEqual(pending.turns, [{id: 'turn', status: 'running', prompt: 'real input'}]);
  db.prepare("UPDATE calls SET state='completed', result_json=?").run(JSON.stringify({ok: true, text: 'published reply\nsecond part'}));
  add(10, {type: 'agentMessage', phase: 'final_answer', text: 'second part', status: 'completed'});
  const complete = reader.page(null, 2);
  assert.equal(complete.context.at(-1).text, 'published reply');
  assert.equal(complete.items.at(-1).text, 'second part');
  assert.equal(complete.turns[0].status, 'completed');
  assert.equal(complete.context[4].text, undefined);
  assert.ok(!/private|other session|discarded draft|display description/.test(JSON.stringify(complete)));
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

test('terminal backfill carries native order across a history boundary without changing row keys or resume cursors', t => {
  const {reader, add} = fixture(t);
  const item = {type: 'commandExecution'};
  add(1, item);
  add(4, item);
  add(7, item);
  const handoff = reader.highWater();
  add(8, {...item, beforeSeq: 4, snapshotOrder: 2});
  add(9, {...item, beforeSeq: 4, snapshotOrder: 3});
  const recent = reader.page(null, 2);
  assert.deepEqual(recent.items.map(row => [row.seq, row.beforeSeq, row.snapshotOrder]), [[8,4,2], [9,4,3]]);
  assert.equal(recent.nextBefore, 8);
  assert.equal(recent.cursor, '9-9');
  const middle = reader.page(recent.nextBefore, 2);
  const earliest = reader.page(middle.nextBefore, 2);
  assert.deepEqual([...earliest.items,...middle.items,...recent.items].map(row => row.seq), [1,4,7,8,9]);
  assert.equal(earliest.nextBefore, null);
  const resumed = reader.changes(handoff);
  assert.deepEqual(resumed.map(row => [row.seq, row.revision, row.beforeSeq, row.snapshotOrder]), [[8,8,4,2],[9,9,4,3]]);
  add(10, {...item, beforeSeq: '4', snapshotOrder: 1});
  add(11, {...item, beforeSeq: 4, snapshotOrder: -1});
  assert.ok(reader.changes(resumed[1]).every(row => !('beforeSeq' in row) && !('snapshotOrder' in row)));
});

test('a legacy turn with no request marker or message phase recovers only its published result and real input', t => {
  const {reader, add, db} = fixture(t);
  add(1, {type: 'agentMessage', text: 'private draft'}, {visible: 0});
  add(2, {type: 'agentMessage', text: 'old answer', status: 'completed'}, {visible: 0});
  add(3, {type: 'commandExecution'});
  assert.deepEqual(reader.page().items.map(row => row.seq), [3]);
  db.prepare("UPDATE calls SET state='completed',result_json=?").run(JSON.stringify({ok:true, text:'old answer'}));
  const page = reader.page(null, 1);
  assert.equal(page.turns[0].prompt, 'real input');
  assert.deepEqual(page.context.map(row => [row.seq, row.phase, row.text]), [[2,'final_answer','old answer']]);
});

test('paging into a historical crash cannot reactivate its footer after a newer main call', t => {
  const {reader, add, db} = fixture(t);
  add(1, {type:'commandExecution'});
  const addCall = db.prepare("INSERT INTO calls VALUES(?,'started',?,NULL)");
  addCall.run('other-turn',JSON.stringify({clientKey:'other-key',action:'ask',prompt:'other'}));
  assert.equal(reader.page().turns[0].status,'running');
  addCall.run('new-turn',JSON.stringify({clientKey:'main-key',action:'ask',prompt:'new input'}));
  add(2,{type:'commandExecution'},{call:'new-turn'});
  assert.deepEqual(reader.page().turns.map(turn => turn.status), ['interrupted','running']);
  assert.equal(reader.page(2).items[0].turnStatus,'interrupted');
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

test('named session pages, their turn context, and subsequent revisions stay with the requested session', t => {
  const {reader, add, update, db} = fixture(t);
  const insert = db.prepare("INSERT INTO calls VALUES(?,'started',?,NULL)");
  insert.run('other-turn', JSON.stringify({clientKey: 'other-key', action: 'ask', prompt: 'other input'}));
  insert.run('new-main', JSON.stringify({clientKey: 'main-key', action: 'ask', prompt: 'main input'}));
  const addOther = (seq, data) => add(seq, data, {owner: 'other-key', call: 'other-turn'});
  addOther(1, {type: 'agentMessage', phase: 'commentary', text: 'other progress'});
  add(2, {type: 'agentMessage', phase: 'commentary', text: 'main progress'}, {call: 'new-main'});
  addOther(3, {type: 'reasoning'});
  const page = reader.page(null, 1, 'other');
  assert.deepEqual(page.items.map(row => row.seq), [3]);
  assert.deepEqual(page.turns, [{id: 'other-turn', status: 'running', prompt: 'other input'}]);
  assert.deepEqual(page.context.map(row => row.text), ['other progress']);
  assert.deepEqual(reader.page(page.nextBefore, 1, 'other').items.map(row => row.seq), [1]);
  assert.equal(reader.page(null, 1, 'unregistered'), null);
  update(2, 4, {text: 'latest main progress'});
  update(1, 5, {text: 'latest other progress'});
  const changes = reader.changes({revision: 3, seq: 3}, 32, 'other');
  assert.deepEqual(changes.map(row => [row.seq, row.text, row.prompt]), [[1, 'latest other progress', 'other input']]);
});
