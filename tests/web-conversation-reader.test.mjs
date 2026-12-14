import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createConversationReader} from '../src/web/conversation-reader.mjs';

async function fixture(t, pageSize = 30) {
  const tempDirectory = path.resolve(os.tmpdir());
  const root = await fs.mkdtemp(path.join(tempDirectory, 'loom-web-conversation-'));
  const directory = path.join(root, 'conversation');
  const audioDirectory = path.join(root, 'audio');
  const runtimeDirectory = path.join(root, 'ipc');
  await Promise.all([fs.mkdir(path.join(directory, 'corrections'), {recursive: true}), fs.mkdir(audioDirectory), fs.mkdir(runtimeDirectory)]);

  const writer = new DatabaseSync(path.join(directory, 'conversation.sqlite'));
  writer.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE messages(id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, audio_id TEXT UNIQUE, data TEXT NOT NULL);
    CREATE TABLE replies(id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL);
    CREATE TABLE attachments(id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id), data TEXT NOT NULL);
  `);
  const reader = createConversationReader({directory, audioDirectory, runtimeDirectory, pageSize});
  t.after(async () => {
    reader.close();
    writer.close();
    assert.equal(path.dirname(root), tempDirectory);
    await fs.rm(root, {recursive: true, force: true});
  });

  const writeJson = (file, data) => fs.writeFile(file, JSON.stringify(data));
  const setupRuntime = (sessionControl, session, currentId, status = 'ready', suspendedMessageId) => Promise.all([
    writeJson(path.join(runtimeDirectory, 'runtime-status.json'), {status, sessionControl}),
    writeJson(path.join(runtimeDirectory, 'web-conversation-state.json'), {session, currentId, suspendedMessageId}),
  ]);
  const submit = (id, sequence, data = {}, audioId = null) => writer.prepare('INSERT INTO messages VALUES (?, ?, ?, ?)')
    .run(id, sequence, audioId, JSON.stringify({id, sequence, ...data}));
  const reply = (id, data) => writer.prepare('INSERT INTO replies VALUES (?, ?)').run(id, JSON.stringify(data));
  const attachment = (id, messageId, data) => writer.prepare('INSERT INTO attachments VALUES (?, ?, ?)').run(id, messageId, JSON.stringify(data));
  const correction = (id, data) => writeJson(path.join(directory, 'corrections', id + '.json'), data);

  async function audio(id, data, originalName) {
    const folder = path.join(audioDirectory, id);
    await fs.mkdir(folder, {recursive: true});
    await writeJson(path.join(folder, 'message.json'), {id, ...data});
    if (originalName) await fs.writeFile(path.join(folder, originalName), 'audio fixture');
  }

  return {reader, writer, audioDirectory, audio, correction, setupRuntime, submit, reply, attachment};
}

test('direct SQLite reads preserve history order, attachment ownership and reply publication order', async t => {
  const {reader, submit, reply, attachment} = await fixture(t, 2);
  submit('old', 1, {text: 'first question'});
  submit('newer', 2, {attachmentIds: ['zeta', 'unrelated', 'alpha'], text: 'second question'});
  submit('newest', 3, {text: 'third question', createdAt: '2026-11-30T08:00:04Z'});
  attachment('alpha', 'newer', {name: 'a.txt', relativePath: 'internal'});
  attachment('zeta', 'newer', {name: 'z.txt', relativePath: 'internal'});
  attachment('unrelated', 'old', {name: 'private.txt'});
  reply('newest', {text: 'third answer', ok: false, completedAt: '2026-11-30T08:00:08Z'});
  reply('newer', {text: 'second answer', invocation: {private: true}});
  reply('old', {text: 'first answer'});

  const state = await reader.state();
  assert.deepEqual(state, {
    nextBefore: 2,
    messages: [
      {id: 'newer-user', role: 'user', sequence: 2, text: 'second question', at: null,
        attachments: [{id: 'zeta', name: 'z.txt'}, {id: 'alpha', name: 'a.txt'}], corrections: []},
      {id: 'newer-assistant', role: 'assistant', sequence: 2, text: 'second answer', at: null, ok: true, feedback: null},
      {id: 'newest-user', role: 'user', sequence: 3, text: 'third question', at: '2026-11-30T08:00:04Z',
        attachments: [], corrections: []},
      {id: 'newest-assistant', role: 'assistant', sequence: 3, text: 'third answer', at: '2026-11-30T08:00:08Z', ok: false},
    ],
    activities: [], busy: false, latestReplyId: 'old', activeMessageId: null,
    olderLatestReplyMessages: [
      {id: 'old-user', role: 'user', sequence: 1, text: 'first question', at: null, attachments: [], corrections: []},
      {id: 'old-assistant', role: 'assistant', sequence: 1, text: 'first answer', at: null, ok: true, feedback: null},
    ],
  });
  assert.deepEqual((await reader.history(state.nextBefore)).messages.map(message => message.id), ['old-user', 'old-assistant']);
  assert.equal((await reader.history(state.nextBefore)).nextBefore, null);
  assert.deepEqual(await reader.history(1), {messages: [], nextBefore: null});
});

test('feedback follows the successful final reply in current and historical pages only', async t => {
  const {reader, writer, submit, reply} = await fixture(t);
  writer.exec('CREATE TABLE reply_feedback(message_id TEXT PRIMARY KEY REFERENCES replies(id), data TEXT NOT NULL)');
  submit('a', 1);
  submit('progress', 2, {role: 'assistant', replyTo: 'a', text: 'Working'});
  reply('a', {text: 'Final', completedAt: '2026-12-14T02:00:00Z'});
  submit('later', 3, {role: 'assistant', replyTo: 'a', text: 'Later', createdAt: '2026-12-14T03:00:00Z'});
  submit('notice', 4, {role: 'assistant', text: 'Notice'});
  submit('failed', 5);
  reply('failed', {ok: false, text: 'Error'});
  submit('cancelled', 6);
  reply('cancelled', {cancelled: true});
  const visible = page => page.messages.filter(m => Object.hasOwn(m, 'feedback')).map(m => [m.id, m.feedback]);
  assert.deepEqual(visible(await reader.state()), [['a-assistant', null]]);
  const feedback = {liked: true, text: '需要例子', revision: 2, updatedAt: '2026-12-14T05:00:00Z'};
  writer.prepare('INSERT INTO reply_feedback VALUES (?, ?)').run('a', JSON.stringify(feedback));
  assert.deepEqual(visible(await reader.state()), [['a-assistant', feedback]]);
  assert.deepEqual(visible(await reader.history(4)), [['a-assistant', feedback]]);
  assert.equal((await reader.state()).latestReplyId, 'cancelled');
});

test('user messages retain their pinned board references in current state and history', async t => {
  const {reader, submit, reply} = await fixture(t, 1);
  const board = {id: 'board-a', revision: 2, selected: 'mb', selectedIds: ['ma', 'mb'],
    alsoSelected: [{id: 'board-b', revision: 1, selected: 'g1'}]};
  submit('first', 1, {text: '比较这些节点', board});
  reply('first', {text: '已比较'});
  const current = (await reader.state()).messages;
  assert.deepEqual(current[0].board, board);
  assert.equal(current[1].board, undefined);
  submit('second', 2, {text: '再问一个问题'});
  assert.deepEqual((await reader.history(2)).messages[0].board, board);
});

test('the board index includes earlier assistant fences once, in publication order, and follows later writes', async t => {
  const {reader, submit, reply} = await fixture(t, 1);
  const [a, b, c, d, excluded] = [...'abcde'].map(char => char.repeat(24));
  const fence = id => ['~~~LOOM-BOARD', id, '~~~'].join('\n');
  submit('old', 1, {text: fence(excluded)});
  submit('progress', 2, {role: 'assistant', replyTo: 'old', text: fence(a)});
  const pending = await reader.state();
  assert.equal(pending.busy, true);
  assert.deepEqual(pending.messages.map(m => m.id), ['old-user', 'progress-assistant']);
  assert.equal(pending.messages[1].text, fence(a));
  assert.deepEqual(pending.boardIndex, [{id: a, messageId: 'progress-assistant', sequence: 1}]);
  reply('old', {completedAt: '2026-12-07T00:00:00Z', text: [fence(a), fence(b)].join('\n')});
  submit('later', 3, {role: 'assistant', replyTo: 'old', createdAt: '2026-12-07T01:00:00Z', text: fence(c)});
  submit('literal', 4, {role: 'assistant', text: ['~~~~md', fence(excluded), '~~~~', '~~~loom-board', excluded].join('\n')});
  submit('cancelled', 5);
  reply('cancelled', {text: fence(excluded), cancelled: true});
  const first = [{id: a, messageId: 'progress-assistant', sequence: 1}, {id: b, messageId: 'old-assistant', sequence: 1},
    {id: c, messageId: 'later-assistant', sequence: 1}];
  assert.deepEqual((await reader.state()).boardIndex, first);
  submit('notice', 6, {role: 'assistant', createdAt: '2026-12-07T02:00:00Z', text: [fence(b), fence(d)].join('\n')});
  const published = [...first, {id: d, messageId: 'notice-assistant', sequence: 6}];
  assert.deepEqual((await reader.state()).boardIndex, published);
  submit('delayed', 7, {role: 'assistant', replyTo: 'old', createdAt: '2026-12-07T03:00:00Z', text: fence(excluded)});
  assert.deepEqual((await reader.state()).boardIndex, [...published, {id: excluded, messageId: 'delayed-assistant', sequence: 1}]);
});

test('standalone assistant messages keep their author across polling, history and reopening', async t => {
  const {reader, submit, reply, setupRuntime} = await fixture(t, 2);
  submit('question', 1, {text: 'first question'});
  assert.equal((await reader.state()).busy, true);

  const at = '2026-12-02T10:30:00Z';
  const text = '异步任务已经完成。\n这是第二段。';
  submit('notice', 2, {role: 'assistant', kind: 'assistant', text, createdAt: at});
  await setupRuntime('current', 'current', 'notice', 'ready', 'question');
  const notice = {id: 'notice-assistant', role: 'assistant', sequence: 2, text, at, ok: true};
  let state = await reader.state();
  assert.deepEqual(state.messages.map(message => message.id), ['question-user', 'notice-assistant']);
  assert.deepEqual(state.messages[1], notice);
  assert.equal(state.activeMessageId, 'question');
  assert.equal(state.busy, true);

  reply('question', {text: 'answer to the original question'});
  submit('another', 3, {role: 'assistant', kind: 'assistant', text: 'another update'});
  submit('last', 4, {role: 'assistant', kind: 'assistant', text: 'last update'});
  state = await reader.state();
  assert.equal(state.busy, false);
  assert.equal(state.activeMessageId, null);
  assert.equal(state.latestReplyId, 'question');
  assert.deepEqual(state.messages.map(message => message.id), ['another-assistant', 'last-assistant']);
  assert.equal(state.nextBefore, 3);
  const history = await reader.history(state.nextBefore);
  assert.deepEqual(history.messages.map(message => message.id), ['question-user', 'question-assistant', 'notice-assistant']);
  assert.deepEqual(history.messages.at(-1), notice);
  assert.equal(history.nextBefore, null);

  reader.close();
  assert.deepEqual(await reader.state(), state);
  assert.deepEqual(await reader.history(state.nextBefore), history);
});

test('progress, final answers and later follow-ups page with their original question', async t => {
  const {reader, submit, reply, setupRuntime} = await fixture(t, 1);
  const time = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
  submit('a', 1, {text:'Question A'});
  submit('b', 2, {text:'Question B'});
  submit('a-progress', 3, {role:'assistant', replyTo:'a', text:'Progress', createdAt:time(3)});
  await setupRuntime('current', 'current', 'a');
  const active = await reader.state();
  assert.deepEqual(active.olderActiveMessages.map(m => m.id), ['a-user', 'a-progress-assistant']);
  reply('a', {text:'Answer A', completedAt:time(4)});
  submit('a-later', 4, {role:'assistant', replyTo:'a', text:'Follow-up', createdAt:time(5)});
  const state = await reader.state();
  assert.deepEqual(state.messages.map(m => m.id), ['b-user']);
  assert.equal(state.nextBefore, 2);
  const group = (await reader.history(state.nextBefore)).messages;
  assert.deepEqual(group.map(m => m.id), ['a-user', 'a-progress-assistant', 'a-assistant', 'a-later-assistant']);
  assert.deepEqual(group.map(m => m.sequence), [1, 1, 1, 1]);
  assert.equal(group[1].replyTo, 'a');
  assert.deepEqual(group, state.olderLatestReplyMessages);
  reply('b', {text:'Answer B', completedAt:time(6)});
  submit('a-last', 5, {role:'assistant', replyTo:'a', text:'Delivered later', createdAt:time(7)});
  const refreshed = await reader.state();
  assert.equal(refreshed.latestReplyId, 'b');
  assert.equal(refreshed.olderProgressMessages.at(-1).id, 'a-last-assistant');
});

test('only matching current-epoch snapshots show an unanswered message as active', async t => {
  const {reader, setupRuntime, submit, reply} = await fixture(t);
  submit('question', 1, {text: 'waiting'});

  await setupRuntime('next', 'old', 'question');
  let state = await reader.state();
  assert.equal(state.busy, true);
  assert.equal(state.activeMessageId, null);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].queued, true);

  await setupRuntime('next', 'next', 'question');
  state = await reader.state();
  assert.equal(state.activeMessageId, 'question');
  assert.equal(state.messages[0].queued, undefined);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].processing, true);

  await setupRuntime('next', 'next', 'question', 'starting');
  assert.equal((await reader.state()).messages.length, 1);
  await setupRuntime('next', 'next', 'question');
  reply('question', {text: 'committed even while snapshot is stale'});
  state = await reader.state();
  assert.equal(state.busy, false);
  assert.equal(state.activeMessageId, null);
  assert.equal(state.messages[0].processing, undefined);
  assert.equal(state.messages[0].queued, undefined);
  assert.equal(state.messages.at(-1).text, 'committed even while snapshot is stale');
  assert.equal(state.latestReplyId, 'question');
});

test('out-of-page active and completed rows keep their corrections without changing history cursors', async t => {
  const {reader, setupRuntime, submit, reply} = await fixture(t, 2);
  submit('first', 1, {text: 'original', corrections: ['first correction', 42, 'second correction']});
  submit('second', 2, {text: 'middle'});
  submit('third', 3, {text: 'queued', corrections: 'invalid legacy value'});
  submit('fourth', 4, {text: 'priority', priority: true});
  await setupRuntime('current-session', 'current-session', 'first');

  const active = await reader.state();
  assert.equal(active.activeMessageId, 'first');
  assert.equal(active.nextBefore, 3);
  assert.deepEqual(active.messages.map(({id, queued, priority, corrections}) => [id, queued, priority, corrections]), [
    ['third-user', true, undefined, []], ['fourth-user', true, true, []],
  ]);
  assert.deepEqual(active.olderActiveMessages, [
    {id: 'first-user', role: 'user', sequence: 1, text: 'original', at: null, attachments: [],
      corrections: ['first correction', 'second correction'], processing: true, cancellable: true},
  ]);
  const past = await reader.history(active.nextBefore);
  assert.deepEqual(past.messages.map(({id}) => id), ['first-user', 'second-user']);
  assert.equal(past.nextBefore, null);

  reply('first', {text: 'completed answer'});
  await setupRuntime('current-session', 'current-session', 'fourth');
  const next = await reader.state();
  assert.equal(next.activeMessageId, 'fourth');
  assert.equal(next.messages.at(-1).processing, true);
  assert.equal(next.messages.at(-1).priority, undefined);
  assert.equal(next.olderActiveMessages, undefined);
  assert.equal(next.olderLatestReplyMessages[1].text, 'completed answer');
  assert.equal(next.olderLatestReplyMessages[1].pending, undefined);
  assert.deepEqual(next.olderLatestReplyMessages[0].corrections, ['first correction', 'second correction']);
  assert.equal(next.nextBefore, 3);
});

test('a taken priority message suspends and then restores its original message across pages', async t => {
  const {reader, setupRuntime, submit, reply} = await fixture(t, 1);
  submit('parent', 1);
  submit('priority', 2, {priority: true});
  submit('ordinary', 3);
  await setupRuntime('s', 's', 'priority', 'ready', 'parent');
  const taken = await reader.state();
  assert.equal(taken.suspendedMessageId, 'parent');
  assert.equal(taken.activeMessageId, 'priority');
  assert.deepEqual(taken.messages.map(row => [row.id, row.queued]), [['ordinary-user', true]]);
  const status = row => [row.id, row.waitingToResume, row.processing, row.queued];
  assert.deepEqual(taken.olderSuspendedMessages.map(status), [['parent-user', true, undefined, undefined]]);
  assert.deepEqual(taken.olderActiveMessages.map(status), [['priority-user', undefined, true, undefined]]);
  assert.deepEqual((await reader.history(2)).messages.map(status), taken.olderSuspendedMessages.map(status));
  reply('priority', {text: 'its own priority answer'});
  const resumed = await reader.state();
  assert.equal(resumed.suspendedMessageId, undefined);
  assert.equal(resumed.activeMessageId, 'parent');
  assert.equal(resumed.olderActiveMessages[0].processing, true);
  assert.equal(resumed.olderLatestReplyMessages[1].text, 'its own priority answer');
  assert.equal((await reader.history(2)).messages[0].processing, true);
});

test('cancellation settles only its own message, even across pages and stale activity snapshots', async t => {
  const {reader, setupRuntime, submit, reply} = await fixture(t, 1);
  submit('parent', 1);
  submit('child', 2, {priority: true});
  await setupRuntime('s', 's', 'child', 'ready', 'parent');
  assert.equal((await reader.state()).messages[0].cancellable, true);
  reply('parent', {cancelled: true, ok: false, text: '已取消'});
  const running = await reader.state();
  assert.equal(running.activeMessageId, 'child');
  assert.equal(running.suspendedMessageId, undefined);
  assert.equal(running.olderLatestReplyMessages.length, 1);
  assert.equal(running.olderLatestReplyMessages[0].cancelled, true);
  assert.equal(running.olderLatestReplyMessages[0].cancellable, undefined);
  reply('child', {cancelled: true, ok: false, text: '已取消'});
  const done = await reader.state();
  assert.equal(done.messages.length, 1);
  assert.equal(done.messages[0].cancelled, true);
  assert.equal(done.activeMessageId, null);
  assert.equal(done.busy, false);
  assert.deepEqual((await reader.history(2)).messages, running.olderLatestReplyMessages);
});

test('audio projection keeps correction visibility, actionability and playback path rules', async t => {
  const {reader, audioDirectory, audio, correction, setupRuntime, submit, reply} = await fixture(t);
  submit('voice', 1, {text: '附言'}, 'recording');
  await audio('recording', {state: 'processing', original: 'recording.wav'}, 'recording.wav');
  let state = await reader.state();
  assert.equal(state.busy, false);
  assert.equal(state.messages[0].queued, true);
  assert.deepEqual(state.messages[0].audio, {id: 'recording', state: 'processing', error: null, playable: true});

  const completed = {state: 'completed', transcript: ' 原始转写 ', original: 'recording.wav', duration: 63.75};
  await audio('recording', completed);
  state = await reader.state();
  assert.equal(state.messages[0].queued, true);
  assert.equal(state.messages[0].audio.state, 'completed');
  assert.equal(state.messages[0].audio.durationSeconds, 63.75);
  assert.equal(state.messages[0].text, '附言');
  await setupRuntime('session', 'session', 'voice');
  state = await reader.state();
  assert.equal(state.busy, true);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].processing, true);
  assert.equal(state.messages[0].text, '附言');
  assert.equal(state.messages[0].audio.state, 'correcting');

  await correction('voice', {ok: false, error: 'internal failure'});
  state = await reader.state();
  assert.deepEqual(state.messages[0].audio, {
    id: 'recording', state: 'correctionFailed', error: '纠正失败', playable: true, durationSeconds: 63.75,
  });
  assert.equal(state.messages[0].text, '附言\n原始转写');
  assert.equal(state.messages.length, 1);

  await correction('voice', {ok: true, text: '已纠正'});
  state = await reader.state();
  assert.equal(state.messages[0].text, '附言\n已纠正');
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].processing, true);
  reply('voice', {text: '回答'});
  await fs.writeFile(path.join(audioDirectory, 'outside.wav'), 'outside the job directory');
  await audio('recording', {...completed, original: '../outside.wav'});

  state = await reader.state();
  assert.equal(state.busy, false);
  assert.equal(state.messages[0].text, '附言\n已纠正');
  assert.deepEqual(state.messages[0].audio, {
    id: 'recording', state: 'corrected', error: null, playable: false, durationSeconds: 63.75,
  });
  assert.deepEqual((await reader.history(2)).messages, state.messages);
});

test('unavailable or terminal audio has no queue action', async t => {
  const {reader, submit, audio, correction} = await fixture(t);
  const states = ['missing', 'failed', 'unknown', 'completed', 'correctionFailed'];
  for (const [index, state] of states.entries()) {
    submit(state, index + 1, {priority: true}, state);
    if (state === 'missing') continue;
    if (state === 'correctionFailed') {
      await audio(state, {state: 'completed', transcript: 'raw'});
      await correction(state, {ok: false});
    } else {
      await audio(state, {state, transcript: ''});
    }
  }
  const {messages} = await reader.state();
  assert.deepEqual(messages.map(row => row.audio.state), states);
  assert(messages.every(row => !row.processing && !row.queued && !row.priority));
});
