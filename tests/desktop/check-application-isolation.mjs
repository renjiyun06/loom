// Exercise a complete supervised Loom in a disposable directory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {root} from '../../src/tools/paths.mjs';
import {evaluate} from '../../src/tools/runtime-client.mjs';
import {CheckpointStorage} from '../../src/tools/checkpoint-storage.mjs';
import {createChatActivityReader} from '../../src/web/chat-activity-reader.mjs';
import {createConversationReader} from '../../src/web/conversation-reader.mjs';

const temporary = path.resolve(os.tmpdir());
const fixture = fs.mkdtempSync(path.join(temporary, 'loom-application-isolation-'));
const ipc = path.join(fixture, 'ipc');
const sessionFile = path.join(ipc, 'runtime-status.json');
const codexHome = path.join(fixture, 'app-server-home');
const runtimeLinks = ['node', 'codex', 'gtoolkit', 'audio', 'media'];
const genericQueueOnly = process.argv.includes('--generic-queue-only');
const sessionRequestsOnly = process.argv.includes('--session-requests-only');
const assistantMessagesOnly = process.argv.includes('--assistant-messages-only');
const namedChatOnly = process.argv.includes('--chat-entries-only');
const settingsOnly = process.argv.includes('--model-settings-only');
const directoryCheckpointOnly = process.argv.includes('--directory-checkpoint-only');
const startupRecoveryOnly = process.argv.includes('--startup-recovery-only');
const heartbeatOnly = process.argv.includes('--heartbeat-only');
const idealProcessorsOnly = process.argv.includes('--ideal-processors-only');
const worldTextOnly = process.argv.includes('--world-monitor-text-only');
const mockCodex = idealProcessorsOnly || heartbeatOnly || startupRecoveryOnly || worldTextOnly || directoryCheckpointOnly || settingsOnly || namedChatOnly || genericQueueOnly || sessionRequestsOnly || assistantMessagesOnly || process.argv.includes('--mock-codex');
const supervisorBinary = process.env.LOOM_TEST_SUPERVISOR ?? path.join(root, 'runtime/supervisor/LoomSupervisor.exe');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let child;

function read(file) {
  if (!fs.existsSync(file)) return undefined;
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

async function until(description, check, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await sleep(100);
  }
  throw Error(`${description} timed out: ${JSON.stringify(read(sessionFile))}`);
}

async function gt(source, label, timeout = 20000) {
  const result = await evaluate(source, label, timeout, ipc);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

// A recovered parent may be on a different Codex thread from the one which
// published this child's transcript before the original turn was interrupted.
async function verifySavedPriorityVoice(parentId) {
  const id = await gt(`| job id |
    job := LoomGtVoice makeJob: 'saved priority transcript' original: 'original.webm'.
    job at: 'state' put: 'completed'; at: 'transcript' put: 'uncorrected fixture speech'.
    LoomGtVoice save: job.
    (LoomConversation instVarNamed: #mutex) critical: [
      id := LoomConversation submitAudio: (job at: 'id') text: ''.
      LoomConversation recordSpeechCorrection: (Dictionary new at: 'ok' put: true;
        at: 'text' put: 'previously corrected speech'; at: 'threadId' put: 'retired-fixture-thread'; yourself) for: id ].
    id`, 'seed-priority-correction-from-earlier-thread');
  const queued = await until('corrected speech is queued before promotion', async () =>
    (await webCallQueue('corrected-voice-awaits-model')).waiting.find(item => item.messageId === id));
  fs.writeFileSync(path.join(fixture, 'workspace', 'priority-parent-last-child'), queued.id);
  assert.deepEqual(await gt(`LMWebConversation prioritizeMessage: '${id}'`, 'promote-previously-corrected-voice'), {ok: true});
  const reply = await until('saved transcript answered on the parent thread', () => gt(`
    (LoomConversation records detect: [ :record | (record at: 'id') = '${id}' ])
      at: 'reply' ifAbsent: [ nil ]`, 'answer-for-saved-priority-correction'));
  assert.equal(reply.ok, true, reply.text);
  assert.equal(reply.text, 'previously corrected speech reply');
  assert.equal(reply.invocation.parentMessageId, parentId);
  assert.notEqual(reply.invocation.threadId, 'retired-fixture-thread');
  const receipt = await gt(`LoomConversation speechCorrectionAt: '${id}'`, 'original-priority-transcript-receipt');
  assert.equal(receipt.threadId, 'retired-fixture-thread');
  assert.equal(receipt.text, 'previously corrected speech');
  return id;
}

async function waitForApplication(name, phase) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const status = await gt(`(Smalltalk globals at: #LoomApplications ifAbsent: [ nil ])
      ifNotNil: [ :apps | (apps respondsTo: #statusFor:) ifTrue: [ apps statusFor: '${name}' ] ]`, 'application-status');
    if (status?.phase === phase) return status;
    if (status?.phase === 'failed' && phase !== 'failed') throw Error(`${status.error} (${status.errorAt ?? name})`);
    await sleep(200);
  }
  const trace = await gt("| frames | frames := Smalltalk globals at: #LoomApplicationLoadTrace ifAbsent: [ #() ]. String lf join: (frames first: (frames size min: 16))",
    'application-load-trace');
  throw Error(`Application ${name} did not report ${phase}: ${trace}`);
}

async function start(previousPid) {
  child = spawn(path.join(fixture, 'runtime/LoomSupervisor.exe'), [fixture], {
    cwd: fixture, windowsHide: true, env: {...process.env, CODEX_HOME: codexHome, CODEX_SQLITE_HOME: codexHome},
  });
  return until('runtime readiness', () => {
    if (child.exitCode !== null || child.signalCode !== null) throw Error('Supervisor quit before readiness: ' + JSON.stringify(read(sessionFile)));
    const state = read(sessionFile);
    if (!state || state.pid === previousPid) return false;
    if (state.status === 'failed') throw Error(state.error);
    return state.status === 'ready' && state;
  });
}

async function stoppedAfter(save, timeout) {
  const stopped = await until('runtime shutdown', () => {
    const state = read(sessionFile);
    if (state?.status === 'failed') throw Error(state.error);
    return state?.status === 'stopped' && state;
  }, timeout);
  assert.equal(stopped.saved, save);
  await until('supervisor exit', () => child.exitCode !== null || child.signalCode !== null);
  assert.equal(child.exitCode, 0);
}

async function submitModel(source, label) {
  const output = path.join(fixture, label + '.json');
  await gt(`[ | result |
   result := [ Dictionary new at: 'ok' put: true; at: 'value' put: [
    ${source}
   ] value; yourself ] on: Error do: [ :error |
    Dictionary new at: 'ok' put: false; at: 'error' put: error messageText; yourself ].
   LMPlatformTools writeJSON: result to: ExperimentRoot / '${label}.json'
  ] fork. true`, label);
  return () => until(label, () => read(output), 150000);
}

function mainObjectCalls() {
  return gt(`LoomNativeCodexHost registry database: [ :db |
    (db execute: 'SELECT COUNT(*) FROM calls WHERE json_extract(request_json,''$.clientKey'')=''default''
     AND json_extract(request_json,''$.objectInvocation'')=1') first asInteger ]`, 'main-object-calls');
}

async function webCallQueue(label) {
  const queue = await gt('LMWebConversation callQueue', label);
  assert.deepEqual(Object.keys(queue).sort(), ['current', 'paused', 'waiting']);
  return queue;
}

async function verifyAssistantMessages(core) {
  await waitForApplication('web-conversation', 'ready');
  const beforeCalls = await mainObjectCalls();
  const conversationPath = path.join(fixture, 'state/conversation');
  const post = "LoomConversation postAssistantMessage: 'Background update' id: 'stable-post' projectIds: ";
  const projects = "#('alpha' 'beta')";
  const rejects = expression => gt(`[ ${expression}. false ] on: Error do: [ :error | true ]`, 'reject-conflicting-post');

  await gt(`#('alpha' 'beta') do: [ :id | LoomProjects register: (LMProject id: id name: id
    rootDirectory: ExperimentRoot guide: nil sessionIds: #()) ].
    (LoomConversation instVarNamed: #mutex) critical: [
      LoomConversationStore submit: (Dictionary new at: 'id' put: 'old-turn'; at: 'text' put: 'Old question';
        at: 'createdAt' put: DateAndTime now asUTC asString; yourself).
      LoomConversationStore saveReply: (Dictionary new at: 'id' put: 'old-turn'; at: 'text' put: 'Old answer';
        at: 'completedAt' put: DateAndTime now asUTC asString; at: 'projectIds' put: #('alpha'); yourself) ]. true`, 'seed-legacy-turn-and-projects');
  assert.equal(await gt(post + projects, 'post-to-web'), 'stable-post');
  assert.equal(await gt(post + "#('beta' 'alpha' 'alpha')", 'replay-web-post'), 'stable-post');
  assert.equal(await rejects(post + "#('alpha')"), true);
  assert.equal(await rejects("LoomConversation postAssistantMessage: 'Changed' id: 'stable-post' projectIds: " + projects), true);
  assert.equal(await rejects("LoomConversation postAssistantMessage: 'Collision' id: 'old-turn' projectIds: #()"), true);

  assert.deepEqual(await gt(`(LoomConversation instVarNamed: #mutex) critical: [ | pending |
    LoomConversationStore submit: (Dictionary new at: 'id' put: 'new-turn'; at: 'text' put: 'New question';
      at: 'createdAt' put: DateAndTime now asUTC asString; yourself).
    pending := LoomConversation pendingInputs collect: [ :input | input at: 'id' ].
    LoomConversationStore saveReply: (Dictionary new at: 'id' put: 'new-turn'; at: 'text' put: 'New answer'; yourself).
    pending ]`, 'only-unanswered-user-turn-is-pending'), ['new-turn']);
  const generated = await gt("LoomConversation postAssistantMessage: 'Second update'", 'post-to-web-with-generated-id');
  assert.ok(typeof generated === 'string' && generated.length > 0 && generated !== 'stable-post');
  const records = await gt("LoomConversation recordsForProject: 'alpha' limit: 5", 'project-history-includes-web-post');
  assert.deepEqual(records.map(row => row.id), ['old-turn', 'stable-post']);
  assert.equal(records[0].reply.text, 'Old answer');
  assert.equal(records[1].role, 'assistant');
  assert.equal(records[1].kind, 'assistant');
  assert.deepEqual(records[1].projectIds, ['alpha', 'beta']);
  assert.equal(records[1].text, 'Background update');
  assert.ok(!records[1].reply);
  await gt("LoomConversation replaceProjectIds: #('beta') forMessage: 'stable-post'", 'correct-project-attribution');
  assert.equal(await gt(post + projects, 'retry-after-attribution-correction'), 'stable-post');
  assert.deepEqual(await gt("LoomConversation projectIdsForMessage: 'stable-post'", 'preserve-corrected-projects'), ['beta']);
  assert.deepEqual(await gt("LoomConversation orderedInputs collect: [ :row | row at: 'id' ]", 'eligible-user-inputs'),
    ['old-turn', 'new-turn']);

  const firstPage = [['new-turn-user', 'user', 'New question'], ['new-turn-assistant', 'assistant', 'New answer'],
    [generated + '-assistant', 'assistant', 'Second update']];
  const olderPage = [['old-turn-user', 'user', 'Old question'], ['old-turn-assistant', 'assistant', 'Old answer'],
    ['stable-post-assistant', 'assistant', 'Background update']];
  const projectMessages = rows => rows.map(({id, role, text}) => [id, role, text]);
  const gtPage = await gt('LMWebConversation stateWithLimit: 2', 'project-newest-web-messages');
  assert.deepEqual(projectMessages(gtPage.messages), firstPage);
  assert.equal(gtPage.busy, false);
  assert.deepEqual(projectMessages((await gt(`LMWebConversation pageWithLimit: 2 before: ${gtPage.nextBefore}`,
    'project-older-web-messages')).messages), olderPage);

  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  await stoppedAfter(true);
  await start(core.pid);
  await waitForApplication('web-conversation', 'ready');
  assert.deepEqual(await gt('LoomConversation pendingInputs', 'restored-posts-excluded-from-dispatch'), []);
  assert.equal(await gt(post + projects, 'retry-post-after-restart'), 'stable-post');
  assert.equal(await mainObjectCalls(), beforeCalls);
  const db = new DatabaseSync(path.join(conversationPath, 'conversation.sqlite'), {readOnly: true});
  try {
    assert.deepEqual(db.prepare('SELECT id FROM messages ORDER BY sequence').all().map(row => row.id),
      ['old-turn', 'stable-post', 'new-turn', generated]);
    assert.deepEqual(db.prepare('SELECT id FROM replies ORDER BY rowid').all().map(row => row.id), ['old-turn', 'new-turn']);
  } finally {
    db.close();
  }
  const reader = createConversationReader({directory: conversationPath, audioDirectory: path.join(fixture, 'state/audio'),
    runtimeDirectory: ipc, pageSize: 2});
  try {
    const state = await reader.state();
    assert.equal(state.busy, false);
    assert.equal(state.activeMessageId, null);
    assert.deepEqual(projectMessages(state.messages), firstPage);
    assert.deepEqual(projectMessages((await reader.history(state.nextBefore)).messages), olderPage);
    const linked = "LoomConversation postAssistantMessage: 'Follow-up' id: 'linked' projectIds: #() inReplyTo: ";
    assert.equal(await gt(linked + "'old-turn'", 'post-linked-follow-up'), 'linked');
    assert.equal(await gt(linked + "'old-turn'", 'retry-linked-follow-up'), 'linked');
    for (const target of ["'new-turn'", "'unknown'", "'stable-post'", "nil"]) {
      assert.equal(await rejects(linked + target), true);
    }
    const contextId = await gt(`(LoomApplications replyContextFor: (Dictionary new at: 'id' put: 'old-turn'; yourself)
      from: 'conversation') postAssistantMessage: 'Context follow-up'`, 'publish-using-original-context');
    const expected = ['old-turn-user', 'old-turn-assistant', 'linked-assistant', contextId + '-assistant', 'stable-post-assistant'];
    const oldGroup = await gt(`LMWebConversation pageWithLimit: 2 before: ${state.nextBefore}`, 'grouped-gt-history');
    assert.deepEqual(oldGroup.messages.map(m => m.id), expected);
    assert.deepEqual((await reader.history(state.nextBefore)).messages, oldGroup.messages);
  } finally {
    reader.close();
  }
}

async function verifySessionRequests(core) {
  await waitForApplication('session-requests', 'ready');
  const directory = path.join(fixture, 'workspace');
  fs.copyFileSync(path.join(root, 'tests/desktop/session-request-fixture.st'), path.join(directory, 'session-request-fixture.st'));
  const pause = (session, paused) => gt(`(LoomSessions session: #${session}) paused: ${paused}`, 'request-pause-' + session);
  const queue = (session) => gt(`(LoomSessions session: #${session}) callQueueSnapshot`, 'request-queue-' + session);
  const lookup = id => gt(`LoomSessionRequests at: '${id}'`, 'request-by-id');
  await pause('cedar', true);
  await pause('birch', true);
  const fast = randomUUID();
  const submitted = await submitModel(`(LoomSessions session: #atlas) fixtureSubmitSessionRequests: '${fast}'`, 'request-submitted');
  const registration = await submitted();
  assert.equal(registration.ok, true, JSON.stringify(registration));
  const [first, second, originCallId] = registration.value;
  const slow = first.id;
  assert.equal(second.id, fast);
  assert.notEqual(slow, fast);
  assert.ok(originCallId);
  assert.equal(first.originCallId, originCallId);
  assert.equal(second.originCallId, originCallId);
  assert.equal((await lookup(slow)).from, 'atlas');
  const fastRequest = {items: ['second', 2, false, null]};
  assert.deepEqual((await lookup(fast)).request, fastRequest);
  for (const session of ['cedar', 'birch']) {
    await until('ordinary request queued for ' + session, async () => {
      const state = await queue(session);
      return state.waiting.length === 1 && state.waiting[0].selector === 'handleSessionRequest:';
    });
  }
  assert.equal(fs.existsSync(path.join(fixture, slow + '-work.json')), false);
  await pause('atlas', true);
  await pause('birch', false);
  await until('later submission completes while first target and origin are paused', async () => {
    const row = await lookup(fast);
    return row.outcome === 'succeeded' && (await queue('atlas')).waiting.some(call => call.selector === 'receiveSessionResponse:');
  });
  const beforeRestart = await lookup(fast);
  assert.deepEqual(beforeRestart.result, {answeredBy: 'birch', echo: fastRequest});
  assert.equal((await lookup(slow)).outcome, null);
  assert.equal(fs.existsSync(path.join(fixture, fast + '-delivery.json')), false);

  // Two persisted calls have no surviving sender stack. One returned JSON null.
  // The other started delivering its notification but never recorded an acknowledgment.
  const savedReturn = randomUUID(), unknownDelivery = randomUUID();
  await gt(`| store row |
    store := LMSessionRequestStore default.
    store submit: '${savedReturn}' from: 'atlas' to: 'cedar' request: 'saved null'.
    row := store claimWork: '${savedReturn}'.
    store recordCall: UUID new asString for: row.
    store stageReturn: nil for: row.
    store submit: '${unknownDelivery}' from: 'atlas' to: 'birch' request: 'uncertain notification'.
    row := store claimWork: '${unknownDelivery}'.
    store finish: row outcome: 'succeeded' result: 'already saved' error: nil.
    row := store claimNotification: '${unknownDelivery}'.
    store recordCall: UUID new asString for: row`, 'seed-orphaned-requests');

  // Simulate power loss in this disposable supervisor's job. SQLite already
  // holds a queued notification, but the latest image still has the target
  // call on its stack because the paused origin has not started a turn.
  const selected = new CheckpointStorage(fixture).verify();
  const returnCheckpoint = read(path.join(fixture, 'target-return-checkpoint.json'));
  assert.equal(returnCheckpoint, selected.pointer.id);
  assert.equal(beforeRestart.state, 'notifying');
  assert.equal(beforeRestart.notificationCallId, null);
  assert.equal(child.pid, core.supervisorPid);
  assert.ok(child.kill());
  await until('isolated session-request supervisor terminated', () => child.exitCode !== null || child.signalCode !== null);
  await start(core.pid);
  assert.equal(path.resolve(read(sessionFile).image), selected.image);
  await waitForApplication('session-requests', 'ready');
  assert.equal(await gt('(LoomSessions session: #atlas) isPaused', 'return-session-still-paused'), true);
  await until('uncertain notification retained without automatic replay',
    async () => (await lookup(unknownDelivery)).state === 'notification_unknown');
  assert.equal((await lookup(unknownDelivery)).result, 'already saved');
  await pause('atlas', false);
  await until('saved response delivered after restart', async () => (await lookup(fast)).state === 'delivered');
  assert.equal((await lookup(fast)).workCallId, beforeRestart.workCallId);
  await until('saved JSON null delivered without running the target again',
    async () => (await lookup(savedReturn)).state === 'delivered');
  const saved = read(path.join(fixture, savedReturn + '-delivery.json'));
  assert.deepEqual([saved.id, saved.request, saved.outcome, saved.result], [savedReturn, 'saved null', 'succeeded', null]);
  assert.equal(fs.existsSync(path.join(fixture, savedReturn + '-work.json')), false);
  assert.equal(fs.existsSync(path.join(fixture, unknownDelivery + '-delivery.json')), false);
  await pause('cedar', false);
  await until('first request can finish after the second', async () => (await lookup(slow)).state === 'delivered');
  for (const [id, target, request] of [[fast, 'birch', fastRequest], [slow, 'cedar', 'first']]) {
    const work = read(path.join(fixture, id + '-work.json'));
    const delivered = read(path.join(fixture, id + '-delivery.json'));
    assert.deepEqual([work.id, work.from, work.to, work.request], [id, 'atlas', target, request]);
    assert.deepEqual([delivered.id, delivered.from, delivered.to, delivered.request], [id, 'atlas', target, request]);
    assert.equal(delivered.originCallId, originCallId);
    assert.equal(delivered.outcome, 'succeeded');
    assert.deepEqual(delivered.result, {answeredBy: target, echo: request});
  }

  const recoveryId = randomUUID();
  const requestRecovery = await submitModel(`(LoomSessions session: #atlas) fixtureSubmitForRecovery: '${recoveryId}'`,
    'request-needing-model-recovery');
  const accepted = await requestRecovery();
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.value.id, recoveryId);
  const recovered = await until('recovered typed response reaches sender', async () => {
    const row = await lookup(recoveryId);
    return row.state === 'delivered' && row;
  }, 90000);
  const [failedCall, recoveredCall] = read(path.join(fixture, 'recovered-target-calls.json'));
  assert.equal(failedCall, read(path.join(fixture, 'failed-target-call.json')));
  assert.notEqual(failedCall, recoveredCall);
  assert.equal(recovered.workCallId, recoveredCall);
  assert.equal(recovered.outcome, 'succeeded');
  assert.deepEqual(recovered.result, {recovered: [true, 2, null]});
  const notification = read(path.join(fixture, recoveryId + '-delivery.json'));
  assert.equal(notification.originCallId, accepted.value.originCallId);
  assert.deepEqual(notification.result, recovered.result);
}

async function verifyGenericCallQueue() {
  const queue = () => webCallQueue('generic-dispatch-queue');
  const initialCalls = await mainObjectCalls();
  const checkpoint = (name, check) => until(name, async () => {
    const state = await queue();
    return check(state) && state;
  });
  await gt('Smalltalk globals at: #LoomTestDispatchOrder put: OrderedCollection new. true', 'generic-dispatch-order');
  const parent = await submitModel("LoomCodex fixtureDispatchParent: 'parent result'", 'generic-parent');
  await until('external parent turn begins', () => {
    const early = read(path.join(fixture, 'generic-parent.json'));
    assert.equal(early, undefined, 'Parent returned before testing priority dispatch: ' + JSON.stringify(early));
    return fs.existsSync(path.join(fixture, 'workspace/fixture-dispatch-parent-ready'));
  });
  const first = await submitModel(`LMCallDescription value: (Dictionary new at: 'title' put: 'fixture review';
    at: 'businessId' put: 'cmd-1'; at: 'selector' put: 'forgedSelector'; at: 'id' put: 'forgedId'; yourself)
    during: [LoomCodex fixtureDispatchFIFO: 'first']`, 'generic-fifo-first');
  await checkpoint('first ordinary caller is queued', state => state.waiting.length === 1);
  const childDone = await submitModel(`| token | token := Object new.
    (LoomCodex fixtureDispatchChild: token) == token`, 'generic-external-child');
  await checkpoint('unrelated child is queued', state => state.waiting.length === 2);
  const last = await submitModel("LoomCodex fixtureDispatchFIFO: 'last'", 'generic-fifo-last');
  const admitted = await checkpoint('three independent waiting callers', state => state.waiting.length === 3);
  const [firstId, childId, lastId] = admitted.waiting.map(item => item.id);
  const parentId = admitted.current.id;
  assert.deepEqual(admitted.waiting.map(item => item.selector), ['fixtureDispatchFIFO:', 'fixtureDispatchChild:', 'fixtureDispatchFIFO:']);
  assert.deepEqual(admitted.waiting.map(item => [item.title, item.businessId]), [
    ['fixture review', 'cmd-1'], ['fixtureDispatchChild:', undefined], ['fixtureDispatchFIFO:', undefined],
  ]);
  assert.notEqual(firstId, 'forgedId');
  assert.equal(new Set([parentId, firstId, childId, lastId]).size, 4);
  assert.deepEqual(await gt(`| child | child := LoomCodex callQueue waiting second.
    Smalltalk globals at: #LoomTestDispatchChild put: child.
    {child isKindOf: LMInvocation. child queueId. child prioritize. child prioritize. child isPrioritized}`,
    'promote-same-object-twice'), [true, childId, true, true, true]);
  const promoted = await queue();
  assert.equal(promoted.current.id, parentId);
  assert.deepEqual(promoted.waiting.map(item => item.id), [childId, firstId, lastId]);
  assert.equal(await gt('LoomCodex callQueue suspended ifNotNil: #queueId', 'parent-before-claim'), null);

  fs.writeFileSync(path.join(fixture, 'dispatch-claim-release'), '');
  assert.equal(await until('model claims the same invocation inside parent turn', () =>
    read(path.join(fixture, 'dispatch-claimed.json'))), childId);
  const nested = await queue();
  assert.equal(nested.current.id, childId);
  assert.deepEqual(nested.waiting.map(item => item.id), [firstId, lastId]);
  assert.equal(await gt('LoomCodex callQueue suspended queueId', 'suspended-dispatch-parent'), parentId);
  fs.writeFileSync(path.join(fixture, 'dispatch-answer-release'), '');
  assert.deepEqual(await childDone(), {ok: true, value: true});
  assert.equal(await gt('LoomTestDispatchChild result == LoomTestDispatchChild message arguments first',
    'retained-invocation-preserves-original-result'), true);
  const answerIdFile = path.join(fixture, 'workspace/fixture-dispatch-answer-id');
  assert.equal(await until('model finishes the in-turn claim', () =>
    fs.existsSync(answerIdFile) && fs.readFileSync(answerIdFile, 'utf8')), childId);
  const resumed = await queue();
  assert.equal(resumed.current.id, parentId);
  assert.deepEqual(resumed.waiting.map(item => item.id), [firstId, lastId]);
  assert.equal(await gt('LoomCodex callQueue suspended ifNotNil: #queueId', 'dispatch-parent-resumed'), null);
  for (const name of ['generic-parent', 'generic-fifo-first', 'generic-fifo-last']) {
    assert.equal(fs.existsSync(path.join(fixture, name + '.json')), false);
  }

  fs.writeFileSync(path.join(fixture, 'dispatch-parent-release'), '');
  assert.deepEqual(await parent(), {ok: true, value: 'parent result'});
  assert.deepEqual(await first(), {ok: true, value: 'FIFO first'});
  assert.deepEqual(await last(), {ok: true, value: 'FIFO last'});
  assert.equal(await mainObjectCalls(), initialCalls + 3, 'Only the parent and the two FIFO callers should start top-level turns');
  assert.deepEqual(await gt('LoomTestDispatchOrder asArray', 'generic-parent-and-fifo-order'), ['parent', 'first', 'last']);
  assert.equal(await gt('LoomTestDispatchChild prioritize', 'completed-invocation-cannot-be-promoted'), false);
  assert.deepEqual(await queue(), {current: null, waiting: [], paused: false});

  const textParent = await submitModel("LoomCodex ask: 'fixture generic text parent'", 'generic-text-parent');
  await until('plain text parent is active', () => fs.existsSync(path.join(fixture, 'workspace/fixture-dispatch-text-ready')));
  const rejected = await submitModel("LoomCodex ask: 'fixture rejected question'", 'generic-rejected-question');
  await checkpoint('second independent text caller is queued', state => state.waiting[0]?.selector === 'ask:');
  assert.equal(await gt(`| child | child := LoomCodex callQueue waiting first.
    Smalltalk globals at: #LoomTestRejectedQuestion put: child. child prioritize`, 'promote-independent-text-question'), true);
  assert.deepEqual(await rejected(), {ok: false, error: 'fixture child failure'});
  assert.equal(await gt('[ LoomTestRejectedQuestion result ] on: Error do: [:error | error messageText]',
    'retained-invocation-preserves-failure'), 'fixture child failure');
  assert.deepEqual(await textParent(), {ok: true, value: 'resumed text result'});
  assert.deepEqual(await queue(), {current: null, waiting: [], paused: false});
  const invalid = await submitModel(`{ ''. 7 } collect: [ :prompt |
    [ LoomCodex ask: prompt ] on: Error do: [ :error | error messageText ] ]`, 'invalid-text-questions');
  assert.deepEqual(await invalid(), {ok: true, value: Array(2).fill('Prompt must be a nonempty string')});
  const recovered = await submitModel(`| answer | answer := LoomCodex ask: 'fixture recover text answer'.
    { answer. LoomCodex lastResponse at: 'id'. LoomCodex lastResponse at: 'text' }`, 'recover-text-question');
  const {ok, value} = await recovered();
  assert.equal(ok, true);
  const [answer, recoveryId, clientText] = value;
  assert.equal(answer, 'recovered text answer');
  assert.equal(clientText, answer);
  const retry = read(path.join(ipc, 'codex-requests', recoveryId + '.json'));
  const firstRequest = read(path.join(ipc, 'codex-requests', retry.originalRequestId + '.json'));
  for (const request of [firstRequest, retry]) {
    assert.equal(request.prompt, 'Loom 调用了你');
    assert.equal(request.objectInvocation, true);
    assert.equal(request.queueId, firstRequest.queueId);
  }
  assert.equal(firstRequest.activityDescription.selector, 'ask:');
  assert.equal(read(path.join(ipc, 'codex-responses', recoveryId + '.json')).text, answer);
  const legacy = await submitModel(`| prompt | prompt := 'queued before upgrade'.
    LoomCodex scheduleMessage: (Message selector: #ask: arguments: {prompt}) caller: thisContext kind: #ask during: [
      LoomCodex performRequest: prompt action: 'ask' ].
    LoomCodex lastResponse`, 'queued-legacy-text-frame');
  const receipt = (await legacy()).value;
  assert.equal(receipt.text, 'queued before upgrade 回执');
  assert.equal(read(path.join(ipc, 'codex-requests', receipt.id + '.json')).prompt, 'Loom 调用了你');
}

async function verifySessionPause() {
  const setPaused = flag => gt(`LMWebConversation session: 'main' paused: ${flag}`, 'set-session-pause');
  const initial = await submitModel("LoomCodex fixtureSessionPause: 'held argument'", 'pause-original');
  const question = await until('nested question before pause', () => {
    const file = path.join(fixture, 'workspace/fixture-pause-question');
    return fs.existsSync(file) && fs.readFileSync(file, 'utf8');
  });
  const active = () => gt(`((LoomNativeCodexHost instVarNamed: #transport) activeForClient: 'default')
    ifNotNil: [ :turn | {turn at: 'requestId'. turn at: 'threadId'. turn at: 'turnId'.
      (turn at: 'completed' ifAbsent: [Dictionary new]) at: 'status' ifAbsent: [nil]} ]`, 'paused-transport');
  const before = await active();
  assert.deepEqual(await setPaused(true), {paused: true});
  assert.deepEqual(await setPaused(true), {paused: true});
  await until('interrupted physical turn', async () => (await active())?.[3] === 'interrupted');
  const queued = await submitModel("LoomCodex ask: 'waited while paused'", 'pause-queued');
  const snapshot = await until('paused queue accepts new calls', async () => {
    const q = await webCallQueue('paused-queue');
    return q.paused && q.waiting.length === 1 && q;
  });
  assert.equal(snapshot.current.selector, 'fixturePausePoint:');
  const independent = await submitModel("(LoomCodex session: 'pause-other') ask: 'independent'", 'pause-other');
  assert.equal((await independent()).value, 'independent 回执');
  assert.deepEqual((await active()).slice(0, 3), before.slice(0, 3));
  assert.equal(fs.existsSync(path.join(fixture, 'pause-original.json')), false);
  const hold = path.join(fixture, 'workspace/fixture-hold-next-continue');
  fs.writeFileSync(hold, '');
  assert.deepEqual(await setPaused(false), {paused: false});
  await until('first continue reached Codex', () => !fs.existsSync(hold));
  const resumed = await active();
  assert.deepEqual(resumed.slice(0, 2), before.slice(0, 2));
  assert.notEqual(resumed[2], before[2]);
  await setPaused(true);
  await until('interrupted resumed turn', async () => (await active())?.[3] === 'interrupted');
  assert.deepEqual(await setPaused(false), {paused: false});
  assert.deepEqual(await initial(), {ok: true, value: question});
  assert.deepEqual(await queued(), {ok: true, value: 'waited while paused 回执'});
  const starts = fs.readFileSync(path.join(fixture, 'workspace/fixture-turn-starts.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line)).filter(turn => turn.args.threadId === before[1]);
  const sequence = starts.slice(starts.findLastIndex(turn => turn.turnId === before[2]));
  assert.deepEqual(sequence.map(turn => turn.args.input), ['Loom 调用了你', '继续', '继续', 'Loom 调用了你']
    .map(text => [{type: 'text', text, text_elements: []}]));
  const continuedTurns = sequence.slice(1, 3);
  for (const turn of continuedTurns) assert.deepEqual({...turn.args, input: null}, {...sequence[0].args, input: null});
  const saved = await submitModel("LoomCodex fixtureHeldResult: 'already saved'", 'pause-saved');
  await until('committed result before pause', () => gt(`((LoomNativeCodexHost instVarNamed: #transport)
    activeForClient: 'default') ifNotNil: [:c | c at: 'objectSaved' ifAbsent: [false]]`, 'pause-before-delivery'));
  const savedTurn = (await active())[2];
  await setPaused(true);
  await until('saved turn drains', async () => (await active())?.[3] === 'interrupted');
  assert.equal(fs.existsSync(path.join(fixture, 'pause-saved.json')), false);
  await setPaused(false);
  assert.deepEqual(await saved(), {ok: true, value: 'already saved'});
  assert.equal(await gt("LoomCodex lastResponse at: 'turnId'", 'saved-pause-no-replay'), savedTurn);
  await setPaused(true);
  const idle = await submitModel("LoomCodex ask: 'paused while idle'", 'pause-idle');
  await until('idle pause leaves head waiting', async () => {
    const q = await webCallQueue('paused-idle');
    return q.paused && !q.current && q.waiting.length === 1;
  });
  await setPaused(false);
  assert.deepEqual(await idle(), {ok: true, value: 'paused while idle 回执'});
  const activityDb = new DatabaseSync(path.join(fixture, 'state/sessions/sessions.sqlite'), {readOnly: true});
  try {
    const resumes = activityDb.prepare(`SELECT seq, item_id, call_id, change_revision FROM loom_activities
      WHERE seq >= (SELECT seq FROM loom_activities WHERE call_id=? AND item_id='web-call-request')
      AND json_extract(data,'$.phase')='callResume' ORDER BY seq`).all(before[0]);
    assert.deepEqual(resumes.map(row => [row.call_id, row.item_id]), continuedTurns.map(turn => [before[0], 'resume-' + turn.turnId]));
    const reader = createChatActivityReader(activityDb);
    const page = reader.page(resumes[1].seq + 1, 1);
    assert.deepEqual([...page.context, ...page.items].filter(item => item.kind === 'request').map(item => item.text),
      ['Loom 调用了你', '继续', '继续']);
    const delta = reader.changes({revision: resumes[0].change_revision - 1, seq: 0});
    assert.deepEqual(delta.filter(item => item.phase === 'callResume').map(item => item.seq), resumes.map(row => row.seq));
  } finally { activityDb.close(); }
}

async function verifyCancellation() {
  const wrapped = code => `[ ${code} ] on: LMInvocationCancelled do: [ :cancel | cancel class name asString ]`;
  const running = await submitModel(wrapped("LoomCodex ask: 'mock-active'"), 'cancel-running-call');
  await until('running call has a turn id', () => gt(`((LoomNativeCodexHost instVarNamed: #transport)
    activeForClient: LoomCodex clientKey) ifNotNil: [ :call | call at: 'turnId' ]`, 'cancel-running-ready'));
  const waiting = await submitModel(wrapped("LoomCodex ask: 'cancel-before-admission'"), 'cancel-waiting-call');
  await until('unadmitted call visible', async () => (await webCallQueue('cancel-await-admission')).waiting.length === 1);
  const cancelled = {ok: true, value: 'LMInvocationCancelled'};
  assert.deepEqual(await gt(`| target | target := LoomCodex callQueue waiting first.
    {target cancel. target cancel}`, 'cancel-queued-twice'), [true, true]);
  assert.deepEqual(await waiting(), cancelled);
  assert.equal(await gt('LoomCodex callQueue current cancel', 'cancel-running'), true);
  assert.deepEqual(await running(), cancelled);
  assert.deepEqual(await webCallQueue('cancel-queue-drained'), {current: null, waiting: [], paused: false});

  const flag = name => path.join(fixture, 'workspace', name);
  assert.deepEqual(await gt(`| conversation old gate returned done |
    conversation := LMConversation new. gate := conversation instVarNamed: #gate.
    returned := false. done := Semaphore new.
    old := [ [ conversation process: Dictionary new. returned := true ] ensure: [ done signal ] ] newProcess.
    conversation instVarNamed: #retiringWorker put: old.
    old resume.
    { done waitTimeoutMilliseconds: 2000. gate waitTimeoutMilliseconds: 2000. returned.
      (conversation instVarNamed: #retiringWorker) isNil }`, 'legacy-process-entry-hands-off-wakeup'),
    [false, false, false, true]);
  const submit = text => gt(`LoomConversation submit: '${text}'`, 'send-chat-' + text);
  const cancel = id => gt(`LMWebConversation cancelMessage: '${id}'`, 'cancel-one-chat-message');
  const replyFor = id => gt(`(LoomConversation records detect: [ :r | (r at: 'id') = '${id}' ])
    at: 'reply' ifAbsent: [ nil ]`, 'cancel-chat-result');
  const parentId = await submit('cancel chat fixture');
  await until('active chat parent', () => fs.existsSync(flag('fixture-cancel-chat-parent')));
  const queuedId = await submit('cancel queued fixture');
  const ordinary = await submit('ordinary queued message');
  await until('ordinary chat call visible while its parent is still running', async () => {
    const state = await webCallQueue('independent-chat-admission');
    return state.current?.messageId === parentId && state.waiting[0]?.messageId === queuedId && state.waiting[1]?.messageId === ordinary;
  });
  assert.equal((await cancel(queuedId)).ok, true);
  assert.equal((await cancel(queuedId)).ok, true);
  assert.equal((await replyFor(queuedId)).cancelled, true);
  const childId = await submit('cancel priority fixture');
  assert.equal((await gt(`LoomConversation prioritizeMessage: '${childId}'`, 'promote-cancel-child')).ok, true);
  await until('independent chat subrequest claimed', () => fs.existsSync(flag('fixture-cancel-chat-child')));
  assert.equal((await cancel(childId)).ok, true);
  assert.equal((await replyFor(childId)).cancelled, true);
  fs.writeFileSync(flag('release-cancel-chat-parent'), '');
  const parentReply = await until('same parent answers after child cancellation', () => replyFor(parentId));
  assert.equal(parentReply.text, 'parent resumed after cancellation');
  const ordinaryReply = await until('queued sender saves its own reply', () => replyFor(ordinary));
  assert.equal(ordinaryReply.text, 'ordinary queued message reply');
  assert.equal(ordinaryReply.invocation.messageId, ordinary);
  assert.notEqual(ordinaryReply.invocation.id, parentReply.invocation.id);
  assert.equal((await cancel(parentId)).ok, false);
  assert.equal((await replyFor(childId)).cancelled, true);
  const nextId = await submit('next after cancellation');
  assert.equal((await until('following message answered', () => replyFor(nextId))).text, 'next after cancellation reply');
  await verifySuspendedChatCancellation({flag, submit, cancel, replyFor});
}

async function verifySuspendedChatCancellation({flag, submit, cancel, replyFor}) {
  const parent = await submit('priority parent fixture');
  await until('parent waits for a priority message', () => fs.existsSync(flag('fixture-priority-parent-ready')));
  const child = await submit('first priority message');
  assert.equal((await gt(`LMWebConversation prioritizeMessage: '${child}'`, 'promote-preserved-child')).ok, true);
  fs.writeFileSync(path.join(fixture, 'priority-claim-release'), '');
  await until('independent child starts', () => read(path.join(fixture, 'priority-child-active.json')) === child);
  assert.equal((await cancel(parent)).ok, true);
  assert.equal((await replyFor(parent)).cancelled, true);
  assert.equal((await webCallQueue('child-continues-after-parent-cancel')).current.messageId, child);
  fs.writeFileSync(path.join(fixture, 'priority-child-release'), '');
  const childReply = await until('independent child finishes after parent cancellation', () => replyFor(child));
  assert.equal(childReply.text, 'first priority message reply');
  assert.equal(childReply.invocation.parentMessageId, parent);
  const next = await submit('next after parent cancellation');
  assert.equal((await until('next message after preserved child', () => replyFor(next))).text,
    'next after parent cancellation reply');
  assert.equal((await replyFor(parent)).cancelled, true);
}

async function verifyModelSettings() {
  await gt(`#('activity-timeline.st' 'activity-dashboard-reader.st') do: [ :name |
    Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / name) contents ]. true`, 'load-standalone-activity-readers');
  const nativeContract = await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-codex-contract.st') contents",
    'native-codex-contract');
  assert.equal(nativeContract, 'GT Codex contract passed');
  assert.equal(await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-project-reminders.st') contents",
    'project-reminders'), 'Project reminders passed');
  assert.equal(await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-code-token.st') contents",
    'code-token'), 'Code token passed');
  const defaults = read(path.join(fixture, 'config/codex.json'));
  const override = {model: 'offline', effort: defaults.effort === 'medium' ? 'high' : 'medium', fast: !defaults.fast};
  const turnSettings = async (sessionId, label, expected) => {
    const run = await submitModel(`(LoomSessions session: '${sessionId}') ask: 'fixture-turn-settings'`, label);
    const result = await run();
    assert.equal(result.ok, true, JSON.stringify(result));
    const {threadId, ...params} = JSON.parse(result.value);
    assert.deepEqual(params, {model: expected.model, effort: expected.effort, serviceTier: expected.fast ? 'priority' : 'default'});
    const starts = fs.readFileSync(path.join(fixture, 'workspace', 'fixture-thread-starts.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    if (label !== 'settings-overridden-turn') {
      const start = starts.find(row => row.threadId === threadId).args;
      assert.deepEqual([start.model, start.config.model_reasoning_effort, start.serviceTier],
        [expected.model, expected.effort, params.serviceTier]);
    }
    return threadId;
  };
  const scopedSession = 'settings-override-fixture';
  const scopedThread = await turnSettings(scopedSession, 'settings-initial-thread', defaults);
  const description = '验证会话配置\n记录线程切换结果';
  const described = await gt(`LoomSessions describe: '${scopedSession}' as: ('验证会话配置', String lf, '记录线程切换结果')`,
    'describe-session');
  assert.equal(described.description, description);
  const listed = await gt('LoomSessions list', 'list-session-descriptions');
  assert.equal(listed.find(session => session.id === scopedSession).description, description);
  const settingsOverview = () => {
    const db = new DatabaseSync(path.join(fixture, 'state', 'sessions', 'sessions.sqlite'), {readOnly: true});
    try {
      return {
        revision: db.prepare('SELECT seq FROM loom_web_overview WHERE session_id=?').get(scopedSession).seq,
        recent: db.prepare('SELECT seq,summary FROM loom_web_recent WHERE session_id=? ORDER BY seq').all(scopedSession),
      };
    } finally { db.close(); }
  };
  const beforeSettings = settingsOverview();
  const values = JSON.stringify({...override, threadId: scopedThread});
  const configure = await submitModel(`(LoomSessions session: '${scopedSession}') configure: (STONJSON fromString: '${values}')`,
    'settings-thread-override');
  assert.deepEqual(await configure(), {ok: true, value: ''});
  const afterSettings = settingsOverview();
  assert.ok(afterSettings.revision > beforeSettings.revision, 'A changed thread preference should reach open cards');
  assert.deepEqual(afterSettings.recent, beforeSettings.recent, 'Changing a preference should not create a fictional activity');
  const saveUsage = (thread, recent) => gt(`LoomNativeCodexHost registry saveTokenUsage: (Dictionary new
    at: 'recent' put: ${recent}; at: 'window' put: 10000; yourself) for: '${thread}'. true`, 'save-session-usage');
  await saveUsage(scopedThread, 3180);
  const afterUsage = settingsOverview();
  assert.ok(afterUsage.revision > afterSettings.revision, 'Changed context use should reach the bound session card');
  assert.deepEqual(afterUsage.recent, beforeSettings.recent);
  await saveUsage(scopedThread, 3180);
  await saveUsage('fixture-unbound-usage-thread', 7000);
  assert.deepEqual(settingsOverview(), afterUsage);
  assert.equal(await turnSettings(scopedSession, 'settings-overridden-turn', override), scopedThread);
  assert.notEqual(await turnSettings('settings-independent-fixture', 'settings-independent-thread', defaults), scopedThread);
  const rotated = await gt(`LoomSessions rotate: '${scopedSession}'`, 'settings-rotate-thread');
  assert.equal(rotated.threadId, null);
  assert.equal(rotated.description, description);
  assert.notEqual(await turnSettings(scopedSession, 'settings-replacement-thread', override), scopedThread);
  assert.equal((await gt(`LoomSessions describe: '${scopedSession}' as: '  '`, 'clear-session-description')).description, null);
  const fresh = 'settings-unbound-fixture';
  await gt(`LoomSessions register: '${fresh}'`, 'register-unbound-settings');
  const configureFresh = values => gt(`LoomSessions modelSettingsFor: '${fresh}' put: ${values}`, 'configure-unbound-settings');
  const beforeStart = await configureFresh(`(STONJSON fromString: '${JSON.stringify(override)}')`);
  assert.equal(beforeStart.threadId, null);
  assert.deepEqual(beforeStart.current, override);
  assert.deepEqual((await gt(`LoomSessions show: '${fresh}'`, 'inspect-session-preference')).modelSettings, override);
  await turnSettings(fresh, 'first-thread-with-session-settings', override);
  assert.deepEqual((await configureFresh('nil')).current, defaults);
  assert.equal((await gt(`LoomSessions show: '${fresh}'`, 'inspect-cleared-preference')).modelSettings, null);
  await gt(`LoomSessions rotate: '${fresh}'`, 'reset-cleared-session');
  await turnSettings(fresh, 'replacement-after-clearing', defaults);
}

async function verifyDirectoryCheckpoint(core) {
  await waitForApplication('web-conversation', 'ready');
  const directory = path.join(fixture, 'directory-check');
  fs.mkdirSync(directory);
  for (const name of ['a', '目录']) fs.mkdirSync(path.join(directory, name));
  fs.writeFileSync(path.join(directory, 'b.txt'), 'b');
  const ref = "ExperimentRoot / 'directory-check'";
  assert.equal(await gt('LoomMailboxPollGate critical: [ false ] ifLocked: [ true ]', 'mailbox-command-inside-poll'), true);
  assert.deepEqual(await gt(`| probe reader done waited |
    probe := (SnapshotOperation << #LoomTestSnapshotOperation package: 'Loom-Tests') install.
    probe compile: 'snapshotPrimitive
      ^ (LoomDirectoryCursorMutex instVarNamed: #owner) == Processor activeProcess'.
    done := Semaphore new.
    LoomDirectoryCursorMutex critical: [
      reader := [ (${ref}) children. done signal ] forkAt: Processor activePriority + 1.
      waited := reader isWaiting ].
    done wait.
    { waited. ((probe save: true andQuit: false withSessionManager: SessionManager default) doSnapshot; isImageStarting) }`,
    'native-read-and-image-write-share-lock'), [true, true]);
  assert.deepEqual(await gt(`| dir |
    dir := ${ref}.
    { (dir directories collect: #basename) sorted. (dir files collect: #basename) sorted.
      (dir / '目录') children isEmpty.
      [ (dir / 'missing') children. false ] on: DirectoryDoesNotExist do: [ :error | true ] }`,
    'directory-entry-semantics'), [['a', '目录'], ['b.txt'], true, true]);

  await gt(`| gate seen ready dir |
    dir := ${ref}. gate := Semaphore new. seen := OrderedCollection new. ready := Semaphore new.
    Smalltalk globals at: #LoomTestDirectoryWalk put: { gate. seen }.
    [ dir fileSystem store directoryAt: dir path nodesDo: [ :entry |
      seen ifEmpty: [
        | detached |
        detached := entry size = 2 and: [
          (thisContext findContextSuchThat: [ :frame | frame method == LoomOriginalDirectoryNodesMethod ]) isNil ].
        Smalltalk globals at: #LoomTestDirectoryDetached put: detached.
        ready signal. gate wait ].
      seen add: entry first ] ] fork.
    ready wait. true`, 'pause-detached-directory-callback');
  assert.equal(await gt('LoomTestDirectoryDetached', 'check-detached-directory-callback'), true);
  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  await stoppedAfter(true, 100000);
  const sealed = new CheckpointStorage(fixture).verify();
  assert.equal(path.resolve(read(sessionFile).image), sealed.image);
  fs.renameSync(path.join(directory, 'b.txt'), path.join(directory, 'new.txt'));
  await start(core.pid);
  await gt('LoomTestDirectoryWalk first signal. true', 'resume-detached-directory-callback');
  await until('saved directory callback completes', async () =>
    (await gt('LoomTestDirectoryWalk second size', 'saved-directory-progress')) === 3);
  assert.deepEqual(await gt('LoomTestDirectoryWalk second sorted asArray', 'saved-directory-names'), ['a', 'b.txt', '目录']);
  assert.deepEqual(await gt(`((${ref}) children collect: #basename) sorted`, 'fresh-directory-after-restore'),
    ['a', 'new.txt', '目录']);
}

async function verifyStartupRecovery(core) {
  await waitForApplication('web-conversation','ready');
  // Use a separate clock and queue to exercise cutover, retry and the idle
  // threshold without sleeping five minutes or disturbing real waiters.
  assert.deepEqual(await gt(`| schedule decisions batch waiter |
    schedule := LMCheckpointSchedule new.
    decisions := OrderedCollection new.
    decisions add: (schedule dueAt: 500 idle: true).
    schedule changedAt: 100.
    decisions add: (schedule dueAt: 129 idle: true);
      add: (schedule dueAt: 130 idle: true);
      add: (schedule dueAt: 130 idle: false).
    schedule changedAt: 395.
    decisions add: (schedule dueAt: 399 idle: true);
      add: (schedule dueAt: 400 idle: false).
    waiter := Semaphore new.
    batch := Dictionary new at: 'waiters' put: {waiter}; yourself.
    schedule instVarNamed: #pending put: batch.
    schedule seal: batch.
    schedule changedAt: 410.
    batch at: 'receipt' put: Dictionary new.
    schedule finish: batch.
    decisions add: (schedule dueAt: 425 idle: true);
      add: (schedule dueAt: 440 idle: true).
    batch := Dictionary new at: 'waiters' put: {Semaphore new. Semaphore new}; yourself.
    schedule instVarNamed: #pending put: batch.
    schedule seal: batch.
    batch at: 'error' put: 'fixture failure'.
    schedule finish: batch.
    decisions add: ((batch at: 'waiters') allSatisfy: [:s | s isSignaled]);
      add: (schedule dueAt: (schedule instVarNamed: #retryAt) idle: true).
    decisions asArray`, 'checkpoint-clock-and-failure'), [false,false,true,false,false,true,false,true,true,true]);
  // A slow notebook reload must never hold the Web mailbox while the
  // checkpoint is waiting for the same shutdown hook.
  await gt(`| entered |
    entered := Semaphore new.
    Smalltalk globals at: #LoomTestReloadGate put: Semaphore new.
    [ LeLocalStoreMonitor shutdownMonitor critical: [
      entered signal. (Smalltalk globals at: #LoomTestReloadGate) wait ] ] fork.
    entered wait. true`, 'hold-reload');
  const saved = await submitModel('LMExecution checkpoint','waiting-checkpoint');
  await until('waiting for store',()=>gt(`(Smalltalk globals at: #LoomExecutionCheckpoint ifAbsent: [ Dictionary new ])
    at: 'handled' ifAbsent: [false]`,'checkpoint-started',4000));
  const joined = await submitModel('LMExecution checkpoint','joined-checkpoint');
  await until('second caller joined',()=>gt("(LoomExecutionCheckpoint at: 'waiters') size = 2", 'two-checkpoint-waiters'));
  assert.equal(fs.existsSync(path.join(fixture,'joined-checkpoint.json')),false);
  assert.ok((await gt('LMWebConversation toolbarStatus','toolbar-during-reload',4000)).current.model);
  await webCallQueue('queue-during-reload');
  await gt('(Smalltalk globals removeKey: #LoomTestReloadGate) signal. true','release-reload');
  const leader = await saved();
  assert.equal(leader.ok,true);
  assert.deepEqual(await joined(),leader);
  assert.equal(read(path.join(ipc,'checkpoint-results',leader.value+'.json')).ok,true);
  assert.equal(await gt("LoomCheckpointSchedule instVarNamed: #dirtySince",'first-checkpoint-clean'),null);
  // Ordinary program changes are observed. Simulate the end of the idle period.
  await gt(`(Smalltalk globals at: #LMExecution) class compile: 'fixtureEdit ^ 3'.
    (LoomCheckpointSchedule instVarNamed: #dirtySince) ifNil: [self error: 'unobserved change'].
    LoomCheckpointSchedule instVarNamed: #changedAt put: DateAndTime now asUnixTime - 31. true`,
    'observe-ordinary-change');
  await until('one deferred save',()=>fs.readdirSync(path.join(ipc,'checkpoint-results')).filter(f=>f.endsWith('.json')).length===2,50000);
  assert.equal(await gt("LoomCheckpointSchedule instVarNamed: #dirtySince",'deferred-checkpoint-clean'),null);
  fs.writeFileSync(path.join(ipc,'stop.json'),'{}');
  await stoppedAfter(true,100000);
  new CheckpointStorage(fixture).verify();

  const db=new DatabaseSync(path.join(fixture,'state/sessions/sessions.sqlite'));
  const insert=db.prepare('INSERT INTO calls VALUES(?,?,?,?)');
  const file=(folder,id)=>path.join(ipc,folder,id+'.json');
  const request=id=>JSON.stringify({id,clientKey:'default',action:'ask',prompt:'must not be resent'});
  const reply=id=>JSON.stringify({id,ok:true,text:'saved answer'});
  const missing=randomUUID(),started=randomUUID(),retained=randomUUID(),control=randomUUID();
  const count=Number(process.env.LOOM_TEST_HISTORY_COUNT || 100);
  try {
    db.exec('BEGIN');
    for (let i=0;i<count;i++) {
      const id=i ? randomUUID() : retained;
      insert.run(id,'completed',request(id),reply(id));
      fs.writeFileSync(file('codex-requests',id),request(id));
      fs.writeFileSync(file('codex-responses',id),reply(id));
    }
    insert.run(missing,'completed',request(missing),reply(missing));
    insert.run(started,'started',request(started),null);
    for(const id of [started,missing]) fs.writeFileSync(file('codex-requests',id),request(id));
    fs.writeFileSync(file('codex-requests',control),JSON.stringify({id:control,clientKey:'default',action:'status',prompt:''}));
    db.exec('COMMIT');
  } finally {db.close();}
  const historyTime=fs.statSync(file('codex-responses',retained)).mtimeMs;
  const startMs=Date.now();
  await start(core.pid);
  await waitForApplication('web-conversation','ready');
  assert.equal(await gt('LeDatabaseStore noLepiterReload','startup-managed-reload'),true);
  assert.ok((await gt('LMWebConversation toolbarStatus','first-toolbar')).current.model);
  await webCallQueue('first-call-queue');
  const interactiveMs=Date.now()-startMs;
  assert.equal(fs.statSync(file('codex-responses',retained)).mtimeMs,historyTime);
  assert.deepEqual(read(file('codex-responses',missing)),JSON.parse(reply(missing)));
  assert.match(read(file('codex-responses',started)).error,/uncertain outcome/);
  assert.equal((await until('new control',()=>read(file('codex-responses',control)))).ok,true);
  const before=new Set(fs.readdirSync(path.join(ipc,'checkpoint-requests')));
  const first=await submitModel("LoomCodex ask: 'startup probe'",'first-turn');
  const answer=await first();
  assert.equal(answer.ok,true,answer.error);
  assert.equal(answer.value,'startup probe 回执');
  const epoch=await gt("OSEnvironment current at: 'LOOM_RUNTIME_EPOCH'",'restored-epoch');
  await until('new health samples after saved restart', () =>
    [0,1,2,3].some(i=>read(path.join(ipc,'gt-health-'+i+'.json'))?.epoch===epoch));
  const checkpoints=fs.readdirSync(path.join(ipc,'checkpoint-requests')).filter(f=>!before.has(f) && f.endsWith('.json')).map(f=>{
    const times=['requests','saved','results'].map(dir=>fs.statSync(path.join(ipc,'checkpoint-'+dir,f)).mtimeMs);
    return {requestedMs:Math.round(times[0]-startMs),snapshotMs:Math.round(times[1]-times[0]),sealMs:Math.round(times[2]-times[1])};
  }).sort((a,b)=>a.requestedMs-b.requestedMs);
  assert.ok(checkpoints.length>=2);
  console.log({count,interactiveMs,firstAnswerMs:Date.now()-startMs,checkpoints,stages:read(path.join(ipc,'startup-timing.json'))});
}

async function verifyWorldTextRestart(core) {
  // Exercise the real text pool without starting the external news services.
  const startPool = async () => {
    await gt(`LoomApplications attempt: 'world-monitor-text' during: [ | pool |
      LoomApplications load: 'world-monitor-text.st'.
      pool := Smalltalk globals at: #LoomWorldText.
      (Smalltalk globals at: #LoomNativeCodexHost) settings models: (pool tiers collect: [:tier |
        Dictionary new at: 'model' put: (pool modelFor: tier); at: 'displayName' put: tier;
          at: 'supportedReasoningEfforts' put: {Dictionary new at: 'reasoningEffort' put: 'medium'; yourself}; yourself]).
      pool start ]`, 'start-world-text');
    await waitForApplication('world-monitor-text', 'ready');
  };
  await waitForApplication('world-monitor', 'disabled');
  await gt(`(LMInvocation << #LMZhihuRecommendationInvocation slots: #(); package: 'Loom-Application') install.
    Smalltalk globals at: #LoomLegacyTextSender put: (Smalltalk globals at: #LMZhihuRecommendationInvocation) new. true`,
    'seed-previous-text-class');
  await startPool();
  assert.equal(await gt('LoomLegacyTextSender expectsTextAnswer', 'preserve-old-text-invocation'),false);
  const file = path.join(fixture, 'state/worldmonitor/text.sqlite');
  const before = () => fs.readdirSync(path.join(ipc,'checkpoint-requests')).filter(f=>f.endsWith('.json')).length;
  const count = before(), first = new DatabaseSync(file,{timeout:5000});
  try {
    first.prepare("INSERT INTO jobs(id,tier,operation,payload,state,created,updated) VALUES(?,?,?,?,'queued',?,?)")
      .run('durable','terra','summarize',JSON.stringify({operation:'summarize'}),Date.now(),Date.now());
    const lookup = first.prepare("SELECT * FROM jobs WHERE id='durable'");
    const job = await until('durable text result', () => {
      const row=lookup.get();
      return !['queued','running'].includes(row.state) && row;
    },30000);
    assert.equal(job.state,'done',job.error);
    assert.equal(job.content,'text response summarize');
    assert.ok(job.claim_id && job.request_id);
    const request = read(path.join(ipc,'codex-requests',job.request_id+'.json'));
    assert.equal(request.activityDescription.businessId,job.id);
    assert.ok(request.senderSession);
    const receipt = await until('text receipt',()=>read(path.join(ipc,'codex-responses',job.request_id+'.json')));
    assert.equal(receipt.text,job.content);
    assert.equal(before(),count,'text must not force an image at either boundary');
    assert.equal(await gt(`[LoomWorldText commitText: 'late result' for: 'durable' claim: '${job.claim_id}' request: '${job.request_id}'. false]
      on: Error do: [:e | true]`, 'late-result'),true);
    assert.equal(lookup.get().content,job.content);
  } finally { first.close(); }
  assert.deepEqual(await gt(`| type invocation missing matches recover |
    type := LMZhihuRecommendationInvocation.
    matches := [:instruction | type handles: {
      'operation' -> 'summarize'. 'messages' -> {
        {'role' -> 'system'. 'content' -> instruction} asDictionary.
        {'role' -> 'user'. 'content' -> '{}'} asDictionary}
    } asDictionary].
    invocation := type new.
    missing := {'id' -> 'test'. 'turnStatus' -> 'completed'.
      'error' -> 'Codex completed without returning a GT object'} asDictionary.
    recover := [:receipt |
      invocation recordAttempt: receipt.
      [(invocation newRecoveryAttemptAfter: receipt) class == type]
        on: Error do: [:e | e messageText]].
    {matches value: '你是知乎全文阅读编辑。测试'.
     matches value: '逐段精读长文。测试'.
     matches value: '其他摘要'.
     recover value: missing. recover value: missing.
     recover value: (missing copy at: 'replaceCodexSession' put: true; yourself).
     recover value: missing. recover value: missing. recover value: missing}`,
    'world-zhihu-empty-results'), [true,true,false,true,true,true,true,true,'知乎推荐连续三次未交回结果，转入延迟重试']);
  await gt(`LoomWorldText class compile: 'complete: payload on: worker
    ^ ''completed by '', worker'.
    Smalltalk globals at: #LoomTestWorldMethod put: (LoomWorldText class >> #dispatch).
    Smalltalk globals at: #LoomTestWorldHost put: (Smalltalk globals at: #LoomNativeCodexHost).
    true`, 'record-world-dispatch');
  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  await stoppedAfter(true, 100000);
  assert.equal(path.resolve(read(sessionFile).image), new CheckpointStorage(fixture).verify().image);

  const orphan = randomUUID(), unknown = randomUUID();
  const db = new DatabaseSync(file);
  try {
    const durable=db.prepare("SELECT request_id FROM jobs WHERE id='durable'").get().request_id;
    const prior=read(path.join(ipc,'codex-requests',durable+'.json'));
    // Simulate a job newer than the image at each possible recovery boundary.
    db.prepare("UPDATE jobs SET state='running',content=NULL WHERE id='durable'").run();
    const seed=db.prepare("INSERT INTO jobs(id,tier,operation,payload,state,created,updated,worker,claim_id,request_id) VALUES(?,'terra','summarize',?,'running',?,?,?,?,?)");
    seed.run('unsent','{"operation":"summarize"}',Date.now(),Date.now(),'wm-terra-02',randomUUID(),orphan);
    seed.run('uncertain','{"operation":"summarize"}',Date.now(),Date.now(),'old-worker',randomUUID(),unknown);
    fs.writeFileSync(path.join(ipc,'codex-requests',orphan+'.json'),JSON.stringify({...prior,id:orphan}));
    const calls=new DatabaseSync(path.join(fixture,'state/sessions/sessions.sqlite'));
    try {
      calls.prepare("INSERT INTO calls(request_id,state,request_json) VALUES(?,'started',?)")
        .run(unknown,JSON.stringify({...prior,id:unknown,queueId:randomUUID()}));
    } finally { calls.close(); }
    const enqueue = db.prepare("INSERT INTO jobs(id,tier,operation,payload,state,created,updated) VALUES(?,?,?,?,'queued',?,?)");
    for (const [tier, operation] of [['luna', 'classify'], ['sol', 'synthesize']]) {
      enqueue.run('restart-' + tier, tier, operation, JSON.stringify({operation}), Date.now(), Date.now());
    }
  } finally { db.close(); }

  await start(core.pid);
  await waitForApplication('world-monitor', 'disabled');
  const reader = new DatabaseSync(file, {readOnly: true, timeout: 5000});
  try {
    const jobs = reader.prepare("SELECT tier,state,worker,content,error FROM jobs WHERE id LIKE 'restart-%' ORDER BY tier");
    await gt('(LoomWorldText instVarNamed: #mutex) critical: [LoomWorldText dispatch]. true', 'dispatch-before-ready');
    assert.deepEqual(jobs.all().map(job => job.state), ['queued', 'queued']);
    await startPool();
    const status=reader.prepare("SELECT * FROM jobs WHERE id=?");
    assert.equal(status.get('durable').content,'text response summarize');
    assert.equal(status.get('uncertain').state,'interrupted');
    await until('only the definitely unsent job is requeued',()=>status.get('unsent').state==='done');
    assert.match(status.get('unsent').content,/^completed by wm-terra/);
    const refused=await until('stale sender refused',()=>read(path.join(ipc,'codex-responses',orphan+'.json')));
    assert.equal(refused.ok,false);
    assert.match(refused.error,/未发送/);
    assert.deepEqual(await gt(`{ (LoomWorldText class >> #dispatch) == LoomTestWorldMethod.
      (Smalltalk globals at: #LoomNativeCodexHost) ~~ LoomTestWorldHost.
      LoomWorldText codexHost == (Smalltalk globals at: #LoomNativeCodexHost).
      LoomWorldText codexHost isCurrent }`, 'world-host-after-restart'), [true, true, true, true]);
    await until('restored pool finishes waiting jobs', () =>
      jobs.all().every(job => !['queued', 'running'].includes(job.state)), 15000);
    for (const job of jobs.all()) {
      assert.equal(job.state, 'done', job.error);
      assert.equal(job.worker, 'wm-' + job.tier + '-01');
      assert.equal(job.content, 'completed by ' + job.worker);
    }
    assert.equal(reader.prepare("SELECT count(*) AS n FROM worker_attempts WHERE state='done'").get().n, 4);
  } finally { reader.close(); }
}

async function verifyHeartbeatRecovery(core) {
  await waitForApplication('web-conversation', 'ready');
  const pulse = path.join(ipc, 'runtime-heartbeat.txt');
  const log = path.join(fixture, 'logs', 'heartbeat-incidents.jsonl');
  const event = (name, occurrence=0) => {
    assert.equal(child.exitCode, null, 'supervisor must keep the same job alive');
    if (!fs.existsSync(log)) return;
    return fs.readFileSync(log, 'utf8').split(/\r?\n/).slice(0,-1).map(line => JSON.parse(line))
      .filter(record => record.event === name)[occurrence];
  };
  const sample = await until('independent GT sampler', () => read(path.join(ipc,'gt-health-0.json')), 15000);
  assert.ok(sample.memoryBytes > 0);
  assert.ok(sample.processes.mailbox.frames.length > 0);
  assert.ok(sample.processes.heartbeat.frames.length > 0);
  assert.equal(sample.heartbeatWriteErrors, 0);
  // Only the disposable fixture loses its pulse file. GT can still run and
  // the writer must recover automatically when the path becomes writable.
  fs.renameSync(pulse, pulse+'.before');
  fs.mkdirSync(pulse);
  try {
    const warning = await until('heartbeat warning', () => event('warning'), 30000);
    assert.equal(warning.pid, core.pid);
    assert.equal(warning.epoch, sample.epoch);
    assert.ok(warning.gt.workingSetBytes > 0 && warning.gt.threads.length > 0);
    assert.ok(warning.io.writes > 0);
    assert.ok(warning.samples.some(s => s.heartbeatWriteErrors > 0 && s.lastWriteError));
    assert.equal(read(sessionFile).status, 'ready');
    assert.equal(read(sessionFile).pid, core.pid);
    await webCallQueue('web-still-usable-after-heartbeat-timeout');
  } finally {
    fs.rmdirSync(pulse);
  }
  const recovered = await until('heartbeat recovered', () => event('recovered'), 10000);
  assert.equal(recovered.pid, core.pid);
  assert.equal(read(sessionFile).pid, core.pid);
  assert.ok(fs.existsSync(pulse));
  assert.equal(event('closing'), undefined);
  assert.equal(await gt('LoomHeartbeatProcess isTerminated or: [LoomHealthProcess isTerminated]', 'both-loops-alive'),false);

  // Simulate loss of both in-image writers. Do not contact GT again until
  // the observer has captured its last samples beyond both historical gaps.
  await gt('LoomHealthProcess terminate. LoomHeartbeatProcess terminate. true', 'pause-fixture-signals');
  const stalled = await until('second incident', () => event('warning',1), 30000);
  assert.ok(stalled.samples.length > 0);
  const observed = await until('retained samples during silence', () => event('observing'), 30000);
  assert.deepEqual(observed.samples,stalled.samples);
  assert.ok(observed.gt.cpuMs >= stalled.gt.cpuMs);
  assert.equal(observed.pid, core.pid);
  await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'heartbeat.st') contents", 'restore-fixture-signals');
  await until('second recovery', () => event('recovered',1), 10000);
  assert.equal(read(sessionFile).status,'ready');
  assert.equal(read(sessionFile).pid,core.pid);
}

async function verifyIdealProcessors(core, preferences) {
  async function check(runtime) {
    await waitForApplication('gt-processor', 'ready');
    await waitForApplication('web-processor', 'ready');
    // MAXIMUM_PROCESSORS queries the preference without changing it on x64.
    const [vm, webPid] = await gt(`{LMPlatformTools idealProcessor: 64 forThread: LMPlatformTools currentThreadHandle.
      LoomWebProcess id}`, 'processor-preferences');
    assert.equal(vm, preferences.gt);
    const probe = `$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ThreadPreference {
  [DllImport("kernel32.dll")] public static extern IntPtr OpenThread(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] public static extern bool GetThreadIdealProcessorEx(IntPtr thread, out uint number);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
}
'@
$web = Get-Process -Id ${webPid}
$thread = $web.Threads | Sort-Object StartTime | Select-Object -First 1
$handle = [ThreadPreference]::OpenThread(0x40, $false, $thread.Id)
try {
  $number = [uint32]0
  if (-not [ThreadPreference]::GetThreadIdealProcessorEx($handle, [ref]$number)) { throw "Cannot read web preference" }
  $parentMask = (Get-Process -Id ${runtime.supervisorPid}).ProcessorAffinity.ToInt64()
  $gtMask = (Get-Process -Id ${runtime.pid}).ProcessorAffinity.ToInt64()
  # PROCESSOR_NUMBER stores the processor index in byte 2, after the 16-bit group.
  $index = ($number -shr 16) -band 255
  @($index, $web.ProcessorAffinity.ToInt64(), $gtMask, $parentMask) | ConvertTo-Json -Compress
} finally { [void][ThreadPreference]::CloseHandle($handle) }`;
    const [web, webMask, gtMask, parentMask] = JSON.parse(execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', probe], {encoding: 'utf8', windowsHide: true}));
    assert.equal(web, preferences.web);
    assert.equal(webMask, parentMask);
    assert.equal(gtMask, parentMask);
    console.log({vm, web, webPid, mask: parentMask.toString(16)});
  }
  await check(core);
  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  await stoppedAfter(true, 100000);
  await check(await start(core.pid));
  const configFile = path.join(fixture, 'config/runtime.json');
  fs.writeFileSync(configFile, JSON.stringify({...read(configFile), idealProcessors: {gt: 64}}));
  assert.deepEqual(await gt(`| attempted |
    attempted := false.
    #('gt' 'web') do: [ :role |
      LoomApplications preferProcessorFor: role using: [ :i | attempted := true ] ].
    { attempted. (LoomApplications statusFor: 'gt-processor') at: 'phase'.
      (LoomApplications statusFor: 'web-processor') at: 'phase'. LoomApplications webListenerReady }`,
    'skip-invalid-or-missing-preferences'), [false, 'failed', 'disabled', true]);
  await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-processor-fixture');
  await stoppedAfter(false);
}

async function run() {
  fs.cpSync(path.join(root, 'src'), path.join(fixture, 'src'), {recursive: true});
  fs.mkdirSync(path.join(fixture, 'tests'));
  fs.copyFileSync(path.join(root, 'tests/gt-voice-recovery.st'), path.join(fixture, 'tests/gt-voice-recovery.st'));
  fs.copyFileSync(path.join(root, 'tests/gt-codex-contract.st'), path.join(fixture, 'tests/gt-codex-contract.st'));
  fs.copyFileSync(path.join(root, 'tests/gt-project-reminders.st'), path.join(fixture, 'tests/gt-project-reminders.st'));
  fs.copyFileSync(path.join(root, 'tests/gt-code-token.st'), path.join(fixture, 'tests/gt-code-token.st'));
  fs.copyFileSync(path.join(root, 'tests/gt-invocation-cancellation.st'), path.join(fixture, 'tests/gt-invocation-cancellation.st'));
  fs.copyFileSync(path.join(root, 'tests/gt-scheduler.st'), path.join(fixture, 'tests/gt-scheduler.st'));
  fs.mkdirSync(path.join(fixture, 'config'));
  fs.mkdirSync(path.join(fixture, 'runtime'));
  fs.mkdirSync(codexHome);
  fs.copyFileSync(supervisorBinary, path.join(fixture, 'runtime/LoomSupervisor.exe'));
  const config = read(path.join(root, 'config/runtime.json'));
  if (mockCodex) {
    config.paths.codexExecutable = 'runtime/fake-codex.exe';
    execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
      ['/nologo', '/target:exe', '/r:System.Web.Extensions.dll', '/out:' + path.join(fixture, config.paths.codexExecutable),
        path.join(root, 'tests/desktop/FakeCodexAppServer.cs')], {windowsHide: true});
  }
  delete config.idealProcessors;
  if (idealProcessorsOnly) {
    const last = os.cpus().length - 1;
    config.idealProcessors = last >= 6 ? {gt: 6, web: 4} : {gt: 0, web: Math.min(1, last)};
    // Use the real Node executable and GT web launcher without the live listener or credentials.
    fs.writeFileSync(path.join(fixture, 'config/web.local.json'), '{}');
    fs.writeFileSync(path.join(fixture, 'src/web/server.mjs'), 'setInterval(() => {}, 10000);');
  }
  fs.writeFileSync(path.join(fixture, 'config/runtime.json'), JSON.stringify({...config, gui: false}));
  fs.copyFileSync(path.join(root, 'config/chat-entries.json'), path.join(fixture, 'config/chat-entries.json'));
  fs.copyFileSync(path.join(root, 'config/codex.json'), path.join(fixture, 'config/codex.json'));
  fs.symlinkSync(path.join(root, 'assets'), path.join(fixture, 'assets'), 'junction');
  for (const name of runtimeLinks) fs.symlinkSync(path.join(root, 'runtime', name), path.join(fixture, 'runtime', name), 'junction');

  const legacy = path.join(fixture, 'state/conversation');
  for (const folder of ['inputs', 'replies']) fs.mkdirSync(path.join(legacy, folder), {recursive: true});
  const id = randomUUID();
  const input = path.join(legacy, 'inputs', id + '.json');
  if (!idealProcessorsOnly && !heartbeatOnly && !startupRecoveryOnly && !worldTextOnly && !genericQueueOnly && !sessionRequestsOnly && !assistantMessagesOnly && !namedChatOnly && !settingsOnly && !directoryCheckpointOnly) fs.writeFileSync(input, '{invalid fixture');

  const core = await start();
  if (idealProcessorsOnly) {
    await verifyIdealProcessors(core, config.idealProcessors);
    console.log('GT and web thread preferences survived saved image restart without limiting process affinity.');
    return;
  }
  if (heartbeatOnly) {
    await verifyHeartbeatRecovery(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true','discard-heartbeat-fixture');
    await stoppedAfter(false);
    console.log('Heartbeat write failure, independent diagnostics, same PID, queue access and recovery passed.');
    return;
  }
  if (startupRecoveryOnly) {
    await verifyStartupRecovery(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true','discard-startup-fixture');
    await stoppedAfter(false);
    console.log('Interactive startup, history reuse, missing receipt, interruption and fresh model call passed.');
    return;
  }
  if (worldTextOnly) {
    await verifyWorldTextRestart(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-world-text-fixture');
    await stoppedAfter(false);
    console.log('World Monitor text dispatch after saved image restart passed.');
    return;
  }
  if (directoryCheckpointOnly) {
    await verifyDirectoryCheckpoint(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-directory-fixture');
    await stoppedAfter(false);
    console.log('Directory metadata, paused callback, verified checkpoint and fresh enumeration after restart passed.');
    return;
  }
  if (settingsOnly) {
    await waitForApplication('web-conversation', 'ready');
    await verifyModelSettings();
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-settings-fixture');
    await stoppedAfter(false);
    console.log('Session settings migration, first thread, rotation, clearing and native start/turn parameters passed.');
    return;
  }
  if (namedChatOnly) {
    await waitForApplication('web-conversation', 'ready');
    await waitForApplication('voice', 'ready');
    assert.deepEqual(await gt("LMChatEntries ids", 'registered-chats'), read(path.join(fixture, 'config/chat-entries.json')));
    await gt("LoomCodex paused: true", 'hold-main');
    const mainId = await gt("LMWebConversation submitText: 'Main text' files: #()", 'main-queue-message');
    const reference = "(Dictionary new at: 'id' put: '0123456789abcdef01234567'; at: 'revision' put: 2; at: 'selected' put: 'g4'; yourself)";
    const cedarId = await gt(`LMChatEntries in: 'cedar' do: [LMWebConversation selectModes: #('humor' 'inquiry').
      LoomChatBoardInput value: ${reference} during: [LMWebConversation submitText: 'Cedar text' files: #()]]`, 'cedar-queue-message');
    const reply = (chat, id) => {
      const dir = chat === 'main' ? 'conversation' : 'chat-sessions/cedar';
      const db = new DatabaseSync(path.join(fixture, 'state', dir, 'conversation.sqlite'), {readOnly: true});
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        const row = db.prepare('SELECT data FROM replies WHERE id=?').get(id);
        return row ? JSON.parse(row.data) : null;
      } finally { db.close(); }
    };
    assert.equal((await until('Cedar answers while main waits', () => reply('cedar', cedarId), 90000)).text, 'Cedar text reply');
    assert.equal(await reply('main', mainId), null);
    fs.writeFileSync(path.join(fixture, 'voice-correction-release'), '');
    fs.writeFileSync(path.join(fixture, 'voice-reply-release'), '');
    const voiceId = await gt(`| job |
      job := LoomGtVoice makeJob: 'Cedar recording' original: 'original.webm'.
      job at: 'state' put: 'completed'; at: 'transcript' put: 'Cedar speech'. LoomGtVoice save: job.
      LoomChatBoardInput value: ${reference} during: [(LMChatEntries at: 'cedar') submitAudio: (job at: 'id') text: '']`, 'cedar-transcribed-recording');
    assert.equal((await until('Cedar voice reply', () => reply('cedar', voiceId), 90000)).text, 'Cedar speech corrected reply');
    const refs = await gt("(LMChatEntries at: 'cedar') records collect: [:r | r at: 'board' ifAbsent: [nil]]", 'cedar-board-references');
    assert.deepEqual(refs, Array(2).fill({id:'0123456789abcdef01234567',revision:2,selected:'g4'}));
    const outgoing = await gt("(LMChatEntries at: 'cedar') postAssistantMessage: 'Cedar update'", 'cedar-proactive-update');
    assert.deepEqual(await gt("LoomConversation records collect: [:row | row at: 'id']", 'main-records'), [mainId]);
    assert.deepEqual(await gt("(LMChatEntries at: 'cedar') records collect: [:row | row at: 'id']", 'cedar-records'), [cedarId, voiceId, outgoing]);
    await gt("LoomCodex paused: false", 'resume-main');
    assert.equal((await until('Main finishes its own message', () => reply('main', mainId), 90000)).text, 'Main text reply');
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-named-chat-fixture');
    await stoppedAfter(false);
    console.log('Parallel named Chat dispatch, voice correction, proactive delivery and independent stores passed.');
    return;
  }
  if (assistantMessagesOnly) {
    await verifyAssistantMessages(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-assistant-messages-fixture');
    await stoppedAfter(false);
    console.log('Standalone assistant posts, retries, project history, web pagination and restore passed.');
    return;
  }
  if (sessionRequestsOnly) {
    await verifySessionRequests(core);
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-session-requests-fixture');
    await stoppedAfter(false);
    console.log('Asynchronous session requests, deduplication, independent queues and restart delivery passed.');
    return;
  }
  if (genericQueueOnly) {
    await waitForApplication('conversation', 'ready');
    await waitForApplication('web-conversation', 'ready');
    assert.equal(await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-invocation-cancellation.st') contents",
      'isolated-cancellation-contract'), true);
    await verifySessionPause();
    await verifyGenericCallQueue();
    await verifyCancellation();
    await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-generic-queue-fixture');
    await stoppedAfter(false);
    console.log('Supervised call queue, promotion, independent results, cancellation and FIFO passed.');
    return;
  }
  const lockedId = '000-locked-command';
  const lockedCommand = path.join(ipc, 'mailbox', lockedId + '.st');
  const readCount = 'Smalltalk globals at: #LoomTestMailboxCount ifAbsent: [ 0 ]';
  const locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $stream = [IO.File]::Open($env:LOOM_LOCKED_COMMAND, 'CreateNew', 'Write', 'None')
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes($env:LOOM_LOCKED_CODE)
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Flush()
      [void][Console]::ReadLine()
    } finally { $stream.Dispose() }`], {
    windowsHide: true, stdio: ['pipe', 'ignore', 'inherit'],
    env: {...process.env, LOOM_LOCKED_COMMAND: lockedCommand,
      LOOM_LOCKED_CODE: `Smalltalk globals at: #LoomTestMailboxCount put: (${readCount}) + 1`},
  });
  try {
    await until('command held exclusively', () => {
      assert.equal(locker.exitCode, null);
      return fs.existsSync(lockedCommand);
    });
    assert.equal(await gt(readCount, 'read-while-older-command-is-locked'), 0);
  } finally {
    locker.stdin.end('\n');
    await until('mailbox lock released', () => locker.exitCode !== null);
  }
  assert.equal(locker.exitCode, 0);
  await until('unlocked command retired', () => !fs.existsSync(lockedCommand));
  assert.deepEqual(read(path.join(ipc, 'results', lockedId + '.json')), {ok: true, value: 1});
  assert.equal(await gt(readCount, 'unlocked-command-count'), 1);
  assert.equal(core.pid, core.enginePid);
  assert.equal(core.transport, 'GT / Codex App Server stdio');
  assert.equal(core.codexHome, undefined);
  if (mockCodex) {
    const models = read(path.join(ipc, 'codex-options.json')).models;
    assert.ok(models.some(model => model.id === 'offline' && model.label === 'Offline fixture'));
  } else assert.ok(fs.existsSync(path.join(codexHome, 'state_5.sqlite')));
  await waitForApplication('conversation-model', 'ready');
  const brokenConversation = await waitForApplication('conversation', 'failed');
  assert.ok(brokenConversation.error?.length, 'The isolated application failure should give a diagnostic');
  await waitForApplication('voice', 'ready');
  await waitForApplication('web-conversation', 'ready');
  await waitForApplication('scheduler', 'ready');
  assert.equal(await gt('LoomScheduler isRunning and: [ LoomScheduler tasks isEmpty ]', 'empty-live-scheduler'), true);
  assert.equal(await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-scheduler.st') contents",
    'scheduler-contract'), 'GT scheduler contract passed');
  const desktopPagesAbsent = `#(LoomConversationWindow LoomActivityDashboardWindow) noneSatisfy: [ :name | Smalltalk globals includesKey: name ]`;
  const desktopActionsAbsent = `#(loomConversationActionFor: loomActivityDashboardActionFor:) noneSatisfy: [ :selector | GtWorldElement includesSelector: selector ]`;
  assert.deepEqual(await gt(`{ ${desktopPagesAbsent}. ${desktopActionsAbsent}. (LMConversation includesSelector: #open) not }`,
    'cold-start-without-loom-pages'), [true, true, true]);
  const named = await gt("LoomSessions register: 'isolation-check'", 'independent-session');
  assert.equal(named.id, 'isolation-check');
  const description = '隔离测试会话';
  const described = await gt(`LoomSessions describe: 'isolation-check' as: '${description}'`, 'describe-independent-session');
  assert.equal(described.description, description);
  await waitForApplication('projects', 'ready');
  const projectGuide = 'Guide for the alpha project fixture.';
  for (const name of ['alpha', 'beta']) fs.mkdirSync(path.join(fixture, 'projects', name), {recursive: true});
  fs.writeFileSync(path.join(fixture, 'projects', 'alpha', 'GUIDE.md'), projectGuide);
  assert.equal(await gt(`| alpha beta |
   alpha := LMProject id: 'fixture-alpha' name: '项目 Alpha'
    rootDirectory: ExperimentRoot / 'projects' / 'alpha' guide: 'GUIDE.md' sessionIds: #('isolation-check').
   beta := LMProject id: 'fixture-beta' name: '项目 Beta'
    rootDirectory: ExperimentRoot / 'projects' / 'beta' guide: nil sessionIds: #('isolation-check').
   LoomProjects register: beta.
   LoomProjects register: alpha.
   Smalltalk globals at: #LoomTestProjectsAnchor put: { LoomProjects. alpha }.
   true`, 'register-project-fixtures'), true);

  const inspectProjects = `| contexts projects alpha beta |
   contexts := #('conversation' 'mail' 'weixin') collect: [ :source |
    LoomApplications replyContextFor: (Dictionary new at: 'id' put: 'fixture-project-request'; yourself) from: source ].
   projects := contexts first projects.
   alpha := projects projectAt: #'fixture-alpha'.
   beta := projects projectAt: 'fixture-beta'.
   { contexts allSatisfy: [ :context | context projects == LoomProjects ].
    alpha == (LoomProjects projectAt: 'fixture-alpha').
    projects projectAt: 'missing-project'.
    projects list collect: #id.
    (projects projectsForSession: 'isolation-check') collect: #id.
    alpha name. beta name. alpha sessionIds. beta sessionIds.
    alpha rootDirectory = (ExperimentRoot / 'projects' / 'alpha').
    beta rootDirectory = (ExperimentRoot / 'projects' / 'beta').
    alpha guide contents. beta guide }`;
  const expectedProjects = [true, true, null, ['fixture-alpha', 'fixture-beta'], ['fixture-alpha', 'fixture-beta'],
    '项目 Alpha', '项目 Beta', ['isolation-check'], ['isolation-check'], true, true, projectGuide, null];
  assert.deepEqual(await gt(inspectProjects, 'project-reply-context'), expectedProjects);

  const createdAt = '2026-11-22T04:45:00.000Z';
  fs.writeFileSync(input, JSON.stringify({id, sequence: 1, text: "旧记录'内容", createdAt}));
  fs.writeFileSync(path.join(legacy, 'replies', id + '.json'), JSON.stringify({id, ok: true, text: 'old reply'}));
  fs.appendFileSync(path.join(fixture, 'src/runtime/project-registry.st'), "\n.\nLMProject compile: 'reloadFixtureProjectMarker ^ true'.\n");
  await gt('Smalltalk globals at: #LoomTestReload put: LoomApplications reload. true', 'reload-application');
  const reloadDeadline = Date.now() + 30000;
  while (!(await gt('LoomTestReload isTerminated', 'reload-progress'))) {
    if (Date.now() >= reloadDeadline) throw Error('The GT reload did not finish');
    await sleep(100);
  }
  await waitForApplication('conversation', 'ready');
  await waitForApplication('voice', 'ready');
  await waitForApplication('web-conversation', 'ready');
  assert.deepEqual(await gt(`{
    LMProject includesSelector: #reloadFixtureProjectMarker.
    LoomProjects == LoomTestProjectsAnchor first.
    (LoomProjects projectAt: #'fixture-alpha') == LoomTestProjectsAnchor second
   }`, 'project-registry-identity-after-reload'), [true, true, true]);
  const sameCore = read(sessionFile);
  assert.deepEqual([sameCore.pid, sameCore.enginePid, sameCore.codexPid], [core.pid, core.enginePid, core.codexPid]);
  assert.equal(sameCore.status, 'ready');
  const history = await gt("LoomConversation records collect: [ :record | { record at: 'text'. (record at: 'reply') at: 'text' } ]", 'migrated-history');
  assert.deepEqual(history, [["旧记录'内容", 'old reply']]);
  fs.writeFileSync(path.join(fixture, 'fixture.txt'), 'attachment example');
  const attachment = await gt(`| id record reference state waiting queued active after |
   (LoomConversation instVarNamed: #worker) ifNotNil: [ :worker | worker terminate ].
   id := LMWebConversation submitText: '' files: { (ExperimentRoot / 'fixture.txt') fullName }.
   (ExperimentRoot / 'fixture.txt') delete.
   state := LMWebConversation stateWithLimit: 10.
   waiting := ((state at: 'messages') last at: 'queued') and: [ state at: 'busy' ].
   record := LoomConversation nextInput.
   reference := LoomConversation attachment: (record at: 'attachmentIds') first.
   LoomConversation instVarNamed: #currentId put: id.
   [
    active := (LMWebConversation stateWithLimit: 10) at: 'activeMessageId'.
    queued := LMWebConversation submitText: 'queue while the worker is processing' files: #().
   ] ensure: [ LoomConversation instVarNamed: #currentId put: nil ].
   LoomConversation storage: 'reply' options: (Dictionary new at: 'reply' put:
    (Dictionary new at: 'id' put: id; at: 'ok' put: true; at: 'text' put: 'fixture'; yourself); yourself).
   LoomConversation storage: 'reply' options: (Dictionary new at: 'reply' put:
    (Dictionary new at: 'id' put: queued; at: 'ok' put: true; at: 'text' put: 'queued fixture'; yourself); yourself).
   after := LMWebConversation stateWithLimit: 10.
   { reference at: 'name'. (LoomConversation fileForAttachment: reference) contents.
     waiting. queued notNil. active = id. after at: 'busy' }`, 'attachment-and-queued-send-after-reload');
  assert.deepEqual(attachment, ['fixture.txt', 'attachment example', true, true, true, false]);
  fs.writeFileSync(path.join(fixture, 'valid.txt'), 'partial import fixture');
  const rejected = await gt(`[
   LoomConversation storage: 'submit' options: (Dictionary new
    at: 'id' put: UUID new asString; at: 'text' put: ''; at: 'createdAt' put: DateAndTime now asString;
    at: 'files' put: { (ExperimentRoot / 'valid.txt') fullName. (ExperimentRoot / 'absent.txt') fullName }; yourself).
   false
  ] on: Error do: [ :error | true ]`, 'failed-attachment-copy');
  assert.equal(rejected, true);
  assert.equal(fs.readdirSync(path.join(legacy, 'attachments')).length, 1);
  const audio = await gt("Smalltalk compiler evaluate: (ExperimentRoot / 'tests' / 'gt-voice-recovery.st') contents",
    'native-voice-recovery', 60000);
  assert.equal(audio, 'GT voice recovery passed');
  const sessionConversation = "(LoomSessionConversations between: #main and: #'isolation-check')";
  const legacyConversation = "(LoomSessionConversations between: #main and: #'legacy-history-fixture')";
  const legacyMessages = [
    {sequence: 1, sender: 'main', text: 'Legacy question', replyTo: null, sentAt: '2026-11-01T09:00:00Z'},
    {sequence: 2, sender: 'legacy-history-fixture', text: 'Legacy answer', replyTo: 1, sentAt: '2026-11-01T09:01:00Z'},
  ];
  const seedLegacyHistory = `${legacyConversation} instVarNamed: #history put:
    (STONJSON fromString: '${JSON.stringify(legacyMessages)}') asOrderedCollection.`;
  const messageFields = ({sequence, sender, text, replyTo, sentAt}) => [sequence, sender, text, replyTo, sentAt];
  const storedConversationHistory = (first, second) => {
    const database = new DatabaseSync(path.join(fixture, 'state', 'sessions', 'sessions.sqlite'), {readOnly: true});
    try {
      return database.prepare(`SELECT sequence, data FROM session_messages
        WHERE first_session_id=? AND second_session_id=? ORDER BY sequence`).all(first, second)
        .map(row => messageFields({...JSON.parse(row.data), sequence: row.sequence}));
    } finally {
      database.close();
    }
  };
  const rememberedText = `Remember detail ${randomUUID()}`;
  const firstInternalReply = `Remembered ${rememberedText}`;
  const conversationHistory = async (label, conversation = sessionConversation) => {
    const messages = await gt(`${conversation} messages collect: [ :entry |
     { entry at: 'sequence'. entry at: 'sender'. entry at: 'text'. entry at: 'replyTo'.
      (entry at: 'sentAt') ifNotNil: [ :sentAt | sentAt asString ] } ]`, label);
    for (const entry of messages) assert.ok(typeof entry[4] === 'string' && entry[4].length > 0);
    return messages;
  };
  let thread, uncertain, savedConversationHistory;
  if (mockCodex) {
    await verifyModelSettings();

    await gt("LoomApplications load: 'weixin.st'. true", 'load-weixin');
    const weixinReply = await submitModel("LMGtWeixin new answer: (Dictionary new at: 'id' put: 'fixture-id'; at: 'text' put: '微信'; yourself)",
      'weixin-main-session');
    assert.deepEqual(await weixinReply(), {ok: true, value: '微信 reply'});
    const weixinCallCount = "LoomNativeCodexHost registry database: [ :db | (db execute: 'SELECT COUNT(*) FROM calls') first asInteger ]";
    const beforeVoice = await gt(weixinCallCount, 'weixin-before-voice');
    const weixinVoice = await submitModel(`| entry message |
      entry := LMGtWeixin new.
      message := Dictionary new at: 'id' put: 'voice-id';
      at: 'text' put: 'fixture transcript'; at: 'attachments' put: {
        Dictionary new at: 'id' put: 'voice-attachment'; at: 'kind' put: 'voice';
          at: 'transcript' put: 'fixture transcript'; yourself };
      yourself.
      entry replyEnvelope: (entry answer: message) for: 'voice-id'`, 'weixin-voice-one-call');
    assert.deepEqual(await weixinVoice(), {ok: true, value: {
      id: 'voice-id', text: 'fixture transcript voice reply', attachments: [],
      correctedTranscripts: [{id: 'voice-attachment', text: 'corrected fixture transcript'}],
    }});
    assert.equal(await gt(weixinCallCount, 'weixin-after-voice'), beforeVoice + 1);
    const objectCall = await submitModel("(LoomSessions session: 'isolation-check') fixtureCall: '活对象'", 'object-call');
    assert.deepEqual(await objectCall(), {ok: true, value: {session: 'isolation-check', argument: '活对象'}});
    const bound = await gt("LoomSessions show: 'isolation-check'", 'durable-binding');
    thread = bound.threadId;
    assert.match(thread, /^fixture-/);
    assert.equal(bound.threads.length, 1);
    const activity = await gt(`| page |
     page := (LoomNativeCodexHost instVarNamed: #registry)
      activitySummariesBefore: nil limit: 30 session: 'isolation-check' managedOnly: true.
     (page at: 'items') collect: [ :item | { item at: 'type'. item at: 'phase'. item at: 'text' } ]
    `, 'direct-codex-activity');
    assert.deepEqual(activity, [
      ['agentMessage', 'commentary', 'Starting offline'],
      ['agentMessage', 'final_answer', 'Unpublished draft'],
      ['dynamicToolCall', null, '结果　{argument = 活对象，session = isolation-check}'],
      ['agentMessage', 'final_answer', 'object callback completed'],
    ]);
    const browserActivities = await gt("LMWebConversation activityPageFor: 'isolation-check' before: nil", 'web-activities');
    assert.equal(browserActivities.nextBefore, null);
    const inbound = browserActivities.items.filter(item => item.role === 'request');
    assert.equal(inbound.length, 1);
    assert.equal(inbound[0].phase, 'callRequest');
    assert.ok(inbound[0].callId);
    assert.deepEqual(browserActivities.items.filter(item => item !== inbound[0]).map(item => item.type),
      activity.map(row => row[0]).reverse());
    assert.ok(browserActivities.items.every((item, i, rows) => Number.isSafeInteger(item.revision) &&
      (!i || item.seq < rows[i - 1].seq)));
    assert.ok(!JSON.stringify(browserActivities).includes('Unpublished draft'));
    const response = browserActivities.items.find(item => item.role === 'response');
    assert.equal(response?.callId, inbound[0].callId);
    assert.match(response.text, /object callback completed/);
    const progressSeq = browserActivities.items.find(item => item.phase === 'commentary').seq;
    const webProgress = await gt(`LMWebConversation activityDetailFor: 'isolation-check' sequence: ${progressSeq}`, 'web-progress-detail');
    assert.match(webProgress.text, /Starting offline/);
    assert.equal(await gt(`LMWebConversation activityDetailFor: 'main' sequence: ${progressSeq}`, 'web-activity-ownership'), null);
    const toolSeq = browserActivities.items.find(item => item.type === 'dynamicToolCall').seq;
    const webTool = await gt(`LMWebConversation activityDetailFor: 'isolation-check' sequence: ${toolSeq}`, 'web-tool-detail');
    assert.match(webTool.text, /runtime_eval/);
    assert.doesNotMatch(webTool.text, /活对象|loomReturn/);
    const earlier = await gt(`LMWebConversation activityPageFor: 'isolation-check' before: ${toolSeq}`, 'web-activity-cursor');
    assert.deepEqual(earlier.items, browserActivities.items.filter(item => item.seq < toolSeq));
    await waitForApplication('session-conversations', 'ready');
    assert.deepEqual(await gt(`| context conversation |
     context := LoomApplications replyContextFor: (Dictionary new at: 'id' put: 'internal-context'; yourself)
      from: 'conversation'.
     conversation := ${sessionConversation}.
     { context sessionConversations == LoomSessionConversations.
      (context sessionConversations between: #'isolation-check' and: #main) == conversation.
      conversation messages isEmpty }`, 'internal-conversation-identity'), [true, true, true]);
    const firstSend = await submitModel(`${sessionConversation} send: '${rememberedText}' from: #main`, 'first-internal-message');
    assert.deepEqual(await firstSend(), {ok: true, value: firstInternalReply});
    savedConversationHistory = await conversationHistory('internal-history-before-restart');
    assert.deepEqual(savedConversationHistory.map(entry => entry.slice(0, 4)), [
      [1, 'main', rememberedText, null],
      [2, 'isolation-check', firstInternalReply, 1],
    ]);
    assert.deepEqual(storedConversationHistory('isolation-check', 'main'), savedConversationHistory);
    await gt(`| reply |
     reply := ${sessionConversation} messages last.
     reply removeKey: 'sequence'.
     LoomNativeCodexHost registry appendSessionMessage: reply between: 'isolation-check' and: 'main'.
     true`, 'retry-persisted-internal-reply');
    assert.deepEqual(storedConversationHistory('isolation-check', 'main'), savedConversationHistory);
    for (const [scenario,expected] of [
      ['direct',null], ['self',['one-answered','two-answered']], ['A',['A',['B',['C','rollback-followup-answered']]]],
      ['inspect','inner-answered'],
    ]) {
      const run = await submitModel(`(LoomSessions session: 'debate-a') fixtureBusiness: '${scenario}'`,
        'business-'+scenario);
      assert.deepEqual(await run(), {ok:true,value:expected});
    }
    const businessEvents = await gt(`LoomNativeCodexHost registry database: [ :db |
      (db execute: 'SELECT data
        FROM loom_activities WHERE json_extract(data, ''$.requestId'') IS NOT NULL
        AND json_extract(data, ''$.phase'') IN (''subrequest'',''answered'') ORDER BY seq' values: #()) asArray ]`,
      'business-subrequests');
    const events = businessEvents.map(row=>JSON.parse(row));
    assert.deepEqual(events.map(row=>row.phase), [
      'subrequest','answered','subrequest','answered',
      'subrequest','subrequest','answered','answered',
      'subrequest','subrequest','answered','answered',
    ]);
    for (const question of events.filter(row=>row.phase==='subrequest')) {
      const answer = events.find(row=>row.phase==='answered' && row.requestId===question.requestId);
      assert.equal(answer.executionId,question.executionId);
      assert.ok(question.toolCallId && answer.toolCallId);
      assert.notEqual(question.toolCallId,answer.toolCallId);
    }
    assert.notEqual(events[5].executionId,events[4].executionId);
    assert.equal(events[9].parentExecutionId,events[8].executionId);
    const executionDetail = await gt(`| page row entry |
      page := LoomNativeCodexHost registry activitySummariesBefore: nil limit: 40 session: 'debate-a' managedOnly: true.
      row := (page at: 'items') detect: [ :item |
       (item at: 'id') endsWith: '/${events[4].toolCallId}' ].
      entry := (LoomNativeCodexHost registry activityDetailAt: (row at: 'seq')) at: 'data'.
      LMExecutionActivity detailFor: (entry at: 'execution')`, 'execution-activity-detail');
    assert.match(executionDetail, /debate-c 向 debate-a 提问/);
    assert.match(executionDetail, /debate-a 答复　rollback-followup-answered/);
    assert.match(executionDetail, /执行编号/);
    const joke = await submitModel("LoomCodex fixtureBusiness: 'joke-main'", 'cross-session-joke');
    assert.deepEqual(await joke(), {ok: true, value: 'fixture joke from main'});
    const jokeEvents = (await gt(`LoomNativeCodexHost registry database: [ :db |
      (db execute: 'SELECT data FROM loom_activities
        WHERE json_extract(data, ''$.originClientKey'') = ? ORDER BY seq' values: { 'loom.joke-fixture' }) asArray ]`,
      'cross-session-joke-activities')).map(row => JSON.parse(row));
    assert.deepEqual(jokeEvents.map(row => [row.phase, row.clientKey, row.selector]),
      [['subrequest', 'default', 'ask:'], ['answered', 'default', 'ask:']]);
    assert.equal(jokeEvents[0].requestId, jokeEvents[1].requestId);
    assert.equal(jokeEvents[0].question, '请讲一个笑话。');
    assert.equal(jokeEvents[1].answer, 'fixture joke from main');
    const sharedQuestion = await gt(`| page row seq |
     page := LMWebConversation activityPageFor: 'joke-fixture' before: nil.
     row := (page at: 'items') detect: [ :item | (item at: 'title') = '子请求已发出' ].
     seq := row at: 'seq'.
     { LMWebConversation activityDetailFor: 'joke-fixture' sequence: seq.
       LMWebConversation activityDetailFor: 'main' sequence: seq.
       LMWebConversation activityDetailFor: 'isolation-check' sequence: seq }`, 'web-shared-question-scope');
    assert.deepEqual(sharedQuestion[0], sharedQuestion[1]);
    assert.equal(sharedQuestion[2], null);
    assert.match(sharedQuestion[0].text, /joke-fixture 向 main 提问/);
    assert.doesNotMatch(sharedQuestion[0].text, /请讲一个笑话/);

    const recovery = await submitModel(`| session original result receipt |
      session := LoomSessions session: 'recovery-fixture'.
      original := Object new.
      result := session fixtureRecovery: original.
      receipt := session lastResponse.
      { result == original. receipt at: 'threadId'. receipt at: 'id' }`, 'object-recovery');
    const recovered = await recovery();
    assert.equal(recovered.ok, true, JSON.stringify(recovered));
    const [sameObject, recoveryThread, recoveryId] = recovered.value;
    assert.equal(sameObject, true);
    const requestFor = id => read(path.join(ipc, 'codex-requests', id + '.json'));
    const recoveryRequests = await gt(`LoomNativeCodexHost registry database: [ :db |
      (db execute: 'SELECT request_id FROM calls WHERE json_extract(result_json, ''$.threadId'') = ?
        ORDER BY rowid' values: { '${recoveryThread}' }) asArray ]`, 'recovery-attempt-ids');
    assert.equal(recoveryRequests.length, 3);
    assert.equal(recoveryRequests[2], recoveryId);
    assert.ok(recoveryRequests.every(id => requestFor(id).prompt === 'Loom 调用了你'));
    assert.deepEqual(recoveryRequests.map(id => requestFor(id).originalRequestId),
      [undefined, recoveryRequests[0], recoveryRequests[0]]);
    const recoveryReceipts = recoveryRequests.map(id => read(path.join(ipc, 'codex-responses', id + '.json')));
    assert.deepEqual(recoveryReceipts.map(receipt => [receipt.turnStatus, receipt.ok, receipt.needsRecovery]),
      [['failed', false, true], ['completed', false, true], ['completed', true, undefined]]);
    assert.equal(recoveryReceipts[0].turnError.codexErrorInfo, 'fixtureError');
    const partial = await submitModel(`| session result receipt |
      session := LoomSessions session: 'recovery-fixture'.
      result := session fixtureCommitted: nil.
      receipt := session lastResponse.
      { result isNil. receipt at: 'ok'. receipt at: 'turnStatus'. receipt at: 'partialFailure'.
        receipt at: 'error' }`, 'object-partial-failure');
    assert.deepEqual(await partial(), {ok: true, value: [true, true, 'failed', true, 'fixture failure']});
    const interruptedObject = await submitModel(
      "(LoomSessions session: 'recovery-fixture') fixtureInterrupted: true", 'interrupted-object');
    assert.deepEqual(await interruptedObject(), {ok: false, error: 'Codex turn interrupted'});
    const primeHandoff = await submitModel(
      "(LoomSessions session: 'handoff-fixture') fixtureCall: 'prime'", 'handoff-bind-old-session');
    assert.equal((await primeHandoff()).ok, true);
    const handoff = await submitModel(`| session original result |
      session := LoomSessions session: 'handoff-fixture'.
      original := Object new.
      result := session requireThread: session threadId during: [ session fixtureHandoff: original ].
      { result == original. session lastResponse at: 'id'. session threadId }`, 'handoff-original-call');
    async function waitForHandoff() {
      const deadline = Date.now() + 30000;
      for (;;) {
        const record = await gt(`| record current |
          record := LoomSessions show: 'handoff-fixture'.
          current := (LoomNativeCodexHost instVarNamed: #transport) active.
          (current notNil and: [ (current at: 'messages') values anySatisfy: [ :item |
           (item at: 'text' ifAbsent: [ nil ]) = 'Fixture ready for handoff' ] ])
            ifTrue: [ record ]`, 'wait-for-handoff');
        if (record?.call?.canHandoff) return record;
        if (Date.now() >= deadline) throw Error('The handoff fixture did not become ready');
        await sleep(100);
      }
    }
    const oldHandoff = await waitForHandoff();
    assert.match(await gt(`[ LoomSessions recover: 'handoff-fixture' request: 'stale' ]
      on: Error do: [ :error | error messageText ]`, 'reject-stale-handoff'), /当前轮次已变更/);
    const acceptedHandoff = await gt(
      `LoomSessions recover: 'handoff-fixture' request: '${oldHandoff.call.requestId}'`, 'request-handoff');
    assert.equal(acceptedHandoff.call.handoffRequested, true);
    assert.equal(acceptedHandoff.threadId, oldHandoff.threadId);
    assert.equal(acceptedHandoff.threads.length, 1);
    const releaseHandoff = path.join(fixture, 'workspace', 'release-fixture-handoff');
    fs.writeFileSync(releaseHandoff, '');
    const continuation = await handoff();
    fs.unlinkSync(releaseHandoff);
    assert.equal(continuation.ok, true, JSON.stringify(continuation));
    const [sameHandoffObject, replacementId, replacementThread] = continuation.value;
    assert.equal(sameHandoffObject, true);
    assert.notEqual(replacementThread, oldHandoff.threadId);
    const replacementRequest = requestFor(replacementId);
    assert.equal(replacementRequest.originalRequestId, oldHandoff.call.requestId);
    assert.equal(replacementRequest.replacesRequestId, oldHandoff.call.requestId);
    assert.equal(replacementRequest.prompt, 'Loom 调用了你');
    const held = await submitModel(`| session result |
      session := LoomSessions session: 'handoff-fixture'.
      result := session fixtureHeldResult: nil.
      { result isNil. session lastResponse at: 'partialFailure'. session threadId }`, 'handoff-with-saved-result');
    const heldTurn = await waitForHandoff();
    await gt(`LoomSessions recover: 'handoff-fixture' request: '${heldTurn.call.requestId}'`, 'interrupt-saved-result');
    assert.deepEqual(await held(), {ok: true, value: [true, true, replacementThread]});
    const afterHandoff = await gt("LoomSessions show: 'handoff-fixture'", 'handoff-session-history');
    assert.deepEqual(afterHandoff.threads.map(entry => [entry.threadId, entry.current]),
      [[oldHandoff.threadId, false], [replacementThread, true]]);
    const silent = await submitModel(`| session original result receipt |
      session := LoomSessions session: 'handoff-fixture'.
      original := Object new.
      result := session fixtureSilentResult: original.
      receipt := session lastResponse.
      { result == original. receipt at: 'partialFailure'. receipt at: 'releasedAfterSilence'. session threadId }`,
    'release-persisted-result-on-silence');
    const silentTurn = await waitForHandoff();
    assert.equal(await gt(`| transport current |
      transport := LoomNativeCodexHost instVarNamed: #transport.
      current := transport active.
      (current at: 'objectSaved') ifFalse: [ self error: 'Result was not checkpointed' ].
      transport recordTurnSilenceDuring: current at: (current at: 'lastTurnProgress') first - 1.
      ((current includesKey: 'releasedAfterSilence') or: [ current includesKey: 'interruptionSent' ])
        ifTrue: [ self error: 'An older monitor sample interrupted a turn with a saved result' ].
      transport noteTurnProgress: '业务结果已保存，等待轮次结束'
        at: Time millisecondClockValue - 1800000 during: current.
      true`, 'expire-silent-period'), true);
    const interrupt = path.join(fixture, 'workspace', 'fixture-silent-interrupt');
    await until('automatic interrupt written to App Server', () => fs.existsSync(interrupt));
    assert.deepEqual(await silent(), {ok: true, value: [true, true, true, replacementThread]});
    const silentReceipt = path.join(ipc, 'codex-responses', silentTurn.call.requestId + '.json');
    const delivered = read(silentReceipt);
    assert.equal(delivered.turnStatus, undefined);
    assert.equal(delivered.needsRecovery, undefined);
    const silentDetail = await gt(`| registry |
      registry := LoomNativeCodexHost registry.
      registry database: [ :db | registry recoveryDetailFor: '${silentTurn.call.requestId}' summary: '' on: db ]`,
    'silent-result-activity');
    assert.match(silentDetail, /交付时轮次尚未确认结束/);
    assert.deepEqual(fs.readFileSync(interrupt, 'utf8').trim().split('\n'), [replacementThread, silentTurn.call.turnId]);
    const afterSilent = await gt("LoomSessions show: 'handoff-fixture'", 'silent-result-session');
    assert.equal(afterSilent.runState, 'idle');
    assert.deepEqual(afterSilent.threads, afterHandoff.threads);
    const subsequentLabel = 'next-call-after-silent-result';
    const subsequent = await submitModel("(LoomSessions session: 'handoff-fixture') ask: 'following turn'", subsequentLabel);
    const nextDeadline = Date.now() + 30000;
    for (;;) {
      const state = await gt("LoomSessions show: 'handoff-fixture'", 'wait-for-next-turn-to-queue');
      if (state.runState === 'queued') break;
      if (Date.now() >= nextDeadline) throw Error('The following turn was not queued');
      await sleep(100);
    }
    assert.equal(fs.existsSync(path.join(fixture, subsequentLabel + '.json')), false);
    fs.writeFileSync(path.join(fixture, 'workspace', 'release-fixture-silence'), '');
    assert.deepEqual(await subsequent(), {ok: true, value: 'following turn 回执'});
    assert.deepEqual(read(silentReceipt), delivered);
    await gt(`LMNativeCodexTransport compile: 'probeNetworkReachable ^ (Smalltalk globals at: #LoomTestNetworkProbe) value'.
      Smalltalk globals at: #LoomTestNetworkProbe put: [ false ]. true`, 'use-controlled-network-probe');
    async function expireObservation() {
      await gt(`| transport current |
        transport := LoomNativeCodexHost instVarNamed: #transport.
        current := transport active.
        transport noteTurnProgress: 'fixture progress' at: Time millisecondClockValue - 1800000 during: current. true`,
      'expire-observation-window');
    }
    async function waitForGt(source, label) {
      const deadline = Date.now() + 30000;
      do {
        const result = await gt(source, label);
        if (result) return result;
        await sleep(100);
      } while (Date.now() < deadline);
      throw Error(`${label} timed out`);
    }
    const networkHandoff = await submitModel(`| session original result |
      session := LoomSessions session: 'handoff-fixture'.
      original := Object new.
      result := session fixtureHandoff: original usingContext: (LoomApplications
       replyContextFor: (Dictionary new at: 'id' put: 'fixture-source-message';
        at: 'threadId' put: 'fixture-mail-thread'; yourself) from: 'mail').
      { result == original. session threadId }`, 'automatic-handoff-after-network-recovers');
    const networkTurn = await waitForHandoff();
    await expireObservation();
    const networkActivity = `| registry |
      registry := LoomNativeCodexHost registry.
      registry database: [ :db |
       (db execute: 'SELECT data FROM loom_activities WHERE call_id=? AND json_extract(data, ''$.phase'')=?'
        values: { '${networkTurn.call.requestId}'. 'turnNetworkWait' }) collect: [ :line | STONJSON fromString: line ] ]`;
    const waitingNetwork = await waitForGt(`[ ${networkActivity} ] value ifEmpty: [ nil ]`, 'wait-for-network-activity');
    assert.deepEqual(waitingNetwork.map(row => [row.status, row.title]),
      [['inProgress', 'Google 探测失败，正在等待网络恢复']]);
    assert.equal((await gt("LoomSessions show: 'handoff-fixture'", 'network-wait-keeps-old-turn')).call.handoffRequested, false);
    await gt(`| transport current |
      transport := LoomNativeCodexHost instVarNamed: #transport.
      current := transport active.
      (transport turnProgressLockDuring: current) critical: [
       Smalltalk globals at: #LoomTestNetworkProbe put: [ true ].
       (current at: 'networkProbe') at: 'startedAt' put: Time millisecondClockValue - 15000 ]. true`, 'restore-network');
    await waitForGt(`| current |
      current := (LoomNativeCodexHost instVarNamed: #transport) active.
      current at: 'quietSince' ifAbsent: [ nil ]`, 'start-observing-after-network-restored');
    const recoveredNetwork = await gt(networkActivity, 'finished-network-activity');
    assert.deepEqual(recoveredNetwork.map(row => [row.status, row.title]),
      [['completed', 'Google 探测已恢复，继续观察原轮次']]);
    assert.equal(await gt(`| transport current since |
      transport := LoomNativeCodexHost instVarNamed: #transport.
      current := transport active.
      since := current at: 'quietSince'.
      transport recordTurnSilenceDuring: current at: since + 1799999.
      ((current at: 'lastTurnProgress') second = 'fixture progress') and: [
       (current includesKey: 'networkProbe') not and: [ (current includesKey: 'handoffRequested') not ] ]`,
    'observe-original-turn-for-full-window'), true);
    await gt(`| transport current |
      transport := LoomNativeCodexHost instVarNamed: #transport.
      current := transport active.
      (transport turnProgressLockDuring: current) critical: [ current at: 'quietSince' put: Time millisecondClockValue - 1800000 ].
      true`, 'expire-post-restore-observation-window');
    const automatic = await waitForGt(`| record |
      record := LoomSessions show: 'handoff-fixture'.
      ((record at: 'call') at: 'handoffRequested') ifTrue: [ record ]`, 'wait-for-automatic-handoff');
    assert.equal(automatic.call.turnId, networkTurn.call.turnId);
    assert.equal(automatic.threadId, replacementThread);
    assert.equal(fs.existsSync(path.join(fixture, 'automatic-handoff-after-network-recovers.json')), false);
    fs.writeFileSync(releaseHandoff, '');
    const automaticResult = await networkHandoff();
    fs.unlinkSync(releaseHandoff);
    assert.equal(automaticResult.ok, true, JSON.stringify(automaticResult));
    const [sameNetworkObject, automaticThread] = automaticResult.value;
    assert.equal(sameNetworkObject, true);
    assert.notEqual(automaticThread, replacementThread);
    assert.equal(read(path.join(ipc, 'codex-responses', networkTurn.call.requestId + '.json')).replaceCodexSession, true);

    await gt(`| gate |
      gate := Semaphore new.
      Smalltalk globals at: #LoomTestNetworkGate put: gate.
      Smalltalk globals at: #LoomTestNetworkProbe put: [
       Smalltalk globals at: #LoomTestNetworkProbeStarted put: true.
       gate wait. true ]. true`, 'hold-network-probe-open');
    const oldResult = await submitModel(`| session original result |
      session := LoomSessions session: 'handoff-fixture'.
      original := Object new.
      result := session fixtureNetworkResult: original.
      { result == original. session lastResponse at: 'turnStatus'. session threadId }`, 'result-arrives-during-network-probe');
    const recoveringTurn = await waitForHandoff();
    await expireObservation();
    await waitForGt('Smalltalk globals at: #LoomTestNetworkProbeStarted ifAbsent: [ nil ]', 'probe-is-still-running');
    fs.writeFileSync(path.join(fixture, 'workspace', 'release-fixture-network-result'), '');
    assert.deepEqual(await oldResult(), {ok: true, value: [true, 'completed', automaticThread]});
    await gt('LoomTestNetworkGate signal. true', 'deliver-late-network-answer');
    const nextBinding = await gt("LoomSessions show: 'handoff-fixture'", 'keep-binding-despite-late-probe');
    assert.equal(nextBinding.threadId, automaticThread);
    assert.equal(nextBinding.threads.length, 3);
    const recoveredReceipt = read(path.join(ipc, 'codex-responses', recoveringTurn.call.requestId + '.json'));
    assert.equal(recoveredReceipt.handoffRequested, undefined);
    assert.equal(await gt("(LoomSessions session: 'pause-persistence') paused: true", 'pause-before-restart'), true);
    await submitModel("(LoomSessions session: 'isolation-check') ask: 'mock-active'", 'active-at-shutdown');
    const deadline = Date.now() + 90000;
    let running;
    while (!(running?.call?.turnId)) {
      if (Date.now() >= deadline) throw Error('The test turn did not start');
      running = await gt("LoomSessions show: 'isolation-check'", 'model-pending');
      await sleep(200);
    }
    assert.equal(running.runState, 'running');
    assert.equal(await gt('(LoomSessions class includesSelector: #stop:) not', 'no-session-stop-selector'), true);
    const stopError = await gt("[ LoomSessions command: 'stop' for: 'isolation-check' ] on: Error do: [ :error | error messageText ]",
      'obsolete-session-command');
    assert.match(stopError, /Unknown Loom session command/);
    const stillRunning = await gt("LoomSessions show: 'isolation-check'", 'model-still-running');
    assert.equal(stillRunning.call.requestId, running.call.requestId);
    assert.equal(fs.existsSync(path.join(ipc, 'codex-cancel')), false);
    uncertain = randomUUID();
    await gt(`(LoomNativeCodexHost instVarNamed: #registry) beginCall:
     (Dictionary new at: 'id' put: '${uncertain}'; at: 'action' put: 'ask';
      at: 'prompt' put: 'uncertain fixture'; at: 'clientKey' put: 'loom.isolation-check'; yourself).
      true`, 'uncertain-durable-call');
  }

  const migrationReceipt = path.join(fixture, 'state/sessions/codex-home-migrated.json');
  fs.writeFileSync(migrationReceipt, '{"threads":1}');
  await waitForApplication('session-conversations', 'ready');
  await gt(`LoomSessions register: 'legacy-history-fixture'. ${seedLegacyHistory} true`, 'save-legacy-image-conversation');
  assert.deepEqual(storedConversationHistory('legacy-history-fixture', 'main'), []);
  // Keep actual tab and process references across the checkpoint, including one unrelated GT tab.
  const retiredViews = `#(
   (LMSessionManagerUI LoomSessionManagerWindow '会话管理' loomSessionsActionFor: loomSessionManagerEntry)
   (LMActivityOverviewUI LoomActivityOverviewWindow '运行活动' loomActivityOverviewActionFor: loomActivityOverviewEntry)
   (LMConversationUI LoomConversationWindow '织境对话' loomConversationActionFor: loomConversationEntry)
   (LMActivityDashboardUI LoomActivityDashboardWindow '会话活动' loomActivityDashboardActionFor: loomActivityDashboardEntry))`;
  assert.equal(await gt(`| world developer views |
   world := GtWorld new.
   developer := BlSpace new title: 'GT development tool'; yourself.
   developer root addChild: (BrEditor new aptitude: BrGlamorousEditorAptitude new; yourself).
   world showSpace: developer.
   views := OrderedCollection new.
   ${retiredViews} doWithIndex: [ :spec :index | | presentation viewClass view |
    presentation := BlSpace new title: spec third; yourself.
    viewClass := (Object << spec first slots: #(world space poller input draftAttachments); package: 'Loom-Tests') install.
    viewClass compile: 'tab ^ world tabGroup tabs detect: [ :entry | entry model == space ] ifNone: [ nil ]'.
    view := viewClass new.
    view instVarNamed: #world put: world.
    view instVarNamed: #space put: presentation.
    view instVarNamed: #poller put: [ Semaphore new wait ] fork.
    spec second = #LoomConversationWindow ifTrue: [
     view instVarNamed: #input put: (BrEditor new text: 'legacy unsent draft'; yourself).
     view instVarNamed: #draftAttachments put: #('draft-file.txt') ].
    views add: view.
    Smalltalk globals at: spec second put: view.
    GtWorldElement compile: (spec fourth asString, ' action', String lf, '<gtWorldAction>', String lf,
     '^ action explicit priority: ', (35 + index) asString, '; stencil: [ BlElement new id: #',
     (spec at: 5) asString, '; yourself ]').
    world showSpace: presentation ].
   Smalltalk globals at: #LoomTestLegacyDesktop put: {
    world. views collect: #tab. views collect: [ :view | view instVarNamed: #poller ].
    world tabGroup tabs detect: [ :tab | tab model == developer ] }.
   views allSatisfy: [ :view | view tab notNil ]`, 'save-retired-desktop-tabs'), true);
  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  await stoppedAfter(true);
  const sealed = new CheckpointStorage(fixture).verify();
  assert.equal(fs.readdirSync(path.join(fixture, 'state/runtime/checkpoints')).length, 1);
  assert.equal(path.resolve(read(sessionFile).image), sealed.image);
  fs.writeFileSync(path.join(fixture, 'main.changes'), '\n');
  // Reload the conversation source without changing the voice source.
  fs.appendFileSync(path.join(fixture, 'src/runtime/conversation.st'),
    ".\nLMConversation compile: 'restartFixtureMarker ^ true'.\n");
  fs.appendFileSync(path.join(fixture, 'src/runtime/session-conversations.st'), '\n"Reload the legacy conversation migration."\n');
  fs.appendFileSync(path.join(fixture, 'src/runtime/invocation-queue.st'),
    ".\nLMInvocationQueue compile: 'restartPauseFixtureMarker ^ true'.\n");
  await start(core.pid);
  assert.deepEqual(read(migrationReceipt), {threads: 1});
  assert.deepEqual(await gt('{ LoomIPC fullName. LMCodexClient package name asString }', 'restored-runtime-bindings'),
    [ipc, 'Loom-Codex']);
  await waitForApplication('conversation', 'ready');
  await waitForApplication('voice', 'ready');
  // The saved board code must see drafts created by the new voice service.
  assert.deepEqual(await gt(`| voice job |
    voice := Smalltalk globals at: #LoomGtVoice.
    job := voice makeJob: 'new board recording' original: 'original.webm'.
    [ job at: 'source' put: 'board-dictation'; at: 'transcript' put: 'move the table'; at: 'state' put: 'completed'.
      LoomBoardSpace dictation: (job at: 'id') ]
      ensure: [ voice discardDraft: job ]`, 'board-dictation-after-restart'),
    {state: 'completed', text: 'move the table'});
  await waitForApplication('scheduler', 'ready');
  await waitForApplication('projects', 'ready');
  await waitForApplication('session-conversations', 'ready');
  const expectedLegacyHistory = legacyMessages.map(messageFields);
  assert.equal(await gt(`(${legacyConversation} instVarNamed: #history) isNil`, 'legacy-image-history-cleared'), true);
  assert.deepEqual(await conversationHistory('legacy-history-after-restart', legacyConversation), expectedLegacyHistory);
  assert.deepEqual(storedConversationHistory('legacy-history-fixture', 'main'), expectedLegacyHistory);
  assert.equal(await gt(`${seedLegacyHistory} LoomSessionConversations migrateHistories.
   (${legacyConversation} instVarNamed: #history) isNil`, 'retry-legacy-image-conversation-migration'), true);
  assert.deepEqual(storedConversationHistory('legacy-history-fixture', 'main'), expectedLegacyHistory);
  assert.deepEqual(await gt(inspectProjects, 'project-registry-after-image-restart'), expectedProjects);
  assert.equal(await gt('LoomScheduler isRunning and: [ LoomScheduler tasks isEmpty ]', 'restored-empty-scheduler'), true);
  assert.equal(await gt('LMInvocationQueue includesSelector: #restartPauseFixtureMarker', 'queue-source-after-restart'), true);
  assert.equal(await gt('LMConversation includesSelector: #restartFixtureMarker', 'conversation-source-after-restart'), true);
  const restored = await gt(`{
   LoomConversation records size.
   ((LMVoice index at: 'jobs') anySatisfy: [ :job | (job at: 'title') = 'offline.wav' ]).
   (LoomSessions show: 'isolation-check') at: 'id'.
   (LoomSessions show: 'isolation-check') at: 'description'.
   LMConversation comment includesSubstring: 'conversation program'
  }`, 'restored-applications');
  assert.deepEqual(restored, [3, true, 'isolation-check', description, true]);
  const recoveredTabs = await gt(`| fixture world contents tabs before after freshPrompt draft |
   fixture := Smalltalk globals at: #LoomTestLegacyDesktop.
   world := fixture first.
   contents := world instVarNamed: #worldElement.
   tabs := contents childNamed: #'gt-world--tabs'.
   contents userData at: #loomDesktopSession put: 'previous-runtime'.
   contents showShutdownPrompt.
   before := world tabGroup == tabs.
   LoomApplications restoreIn: world.
   after := contents childWithId: GtWorldShutdownPromptId ifFound: [ :prompt | false ] ifNone: [ true ].
   contents showShutdownPrompt.
   LoomApplications restoreIn: world.
   freshPrompt := contents childWithId: GtWorldShutdownPromptId ifFound: [ :prompt | true ] ifNone: [ false ].
   draft := Smalltalk globals at: #LoomRetiredConversationDraft.
   { before. after. world tabGroup == tabs. freshPrompt.
     fixture second allSatisfy: [ :tab | (world tabGroup tabs includes: tab) not ].
     fixture third allSatisfy: #isTerminated.
     world tabGroup tabs includes: fixture fourth.
     (draft at: 'text') = 'legacy unsent draft'. (draft at: 'attachments') = #('draft-file.txt').
     (LMConversation includesSelector: #open) not.
     ${retiredViews} allSatisfy: [ :spec | (GtWorldElement includesSelector: spec fourth) not ].
     ${retiredViews} allSatisfy: [ :spec | (Smalltalk globals includesKey: spec second) not ].
     ${retiredViews} allSatisfy: [ :spec | (Smalltalk globals includesKey: spec first) not ] }
  `, 'tabs-behind-restored-shutdown-prompt');
  assert.deepEqual(recoveredTabs, Array(13).fill(true));
  fs.appendFileSync(path.join(fixture, 'src/runtime/conversation-db.st'), ".\nLMConversationStore compile: 'reloadFixtureMarker ^ 7'.\n");
  await gt(`| changes |
   changes := SourceFiles changesFileStream.
   changes close.
   changes closed ifFalse: [ self error: 'Fixture changes stream is still open' ].
   Smalltalk globals at: #LoomTestReload put: LoomApplications reload.
   true`, 'reload-after-restart-with-closed-changes');
  const markerDeadline = Date.now() + 30000;
  while (!(await gt('LMConversationStore includesSelector: #reloadFixtureMarker', 'reloaded-marker'))) {
    if (Date.now() >= markerDeadline) throw Error('Source changed on disk, but the restored GT did not compile it');
    await sleep(150);
  }
  await waitForApplication('conversation', 'ready');
  assert.equal(await gt('SourceFiles changesFileStream closed not', 'reopened-changes-stream'), true);
  assert.equal(fs.readFileSync(path.join(fixture, 'main.changes'), 'utf8'), '\n');
  if (mockCodex) {
    const interrupted = read(path.join(ipc, 'codex-responses', uncertain + '.json'));
    assert.equal(interrupted.ok, false);
    assert.match(interrupted.error, /uncertain outcome/);
    assert.equal(await gt("(LMWebConversation sessionCallQueues at: 'pause-persistence') at: 'paused'",
      'restored-session-pause'), true);
    assert.equal(await gt("(LoomSessions session: 'pause-persistence') paused: false", 'resume-after-restart'), false);
    const resumed = await submitModel("(LoomSessions session: 'isolation-check') ask: '会话续接'", 'resumed-model-call');
    assert.deepEqual(await resumed(), {ok: true, value: '会话续接 回执'});
    assert.equal((await gt("LoomSessions show: 'isolation-check'", 'resumed-binding')).threadId, thread);
    assert.deepEqual(await conversationHistory('internal-history-after-restart'), savedConversationHistory);
    assert.deepEqual(storedConversationHistory('isolation-check', 'main'), savedConversationHistory);
    const followupText = 'Recall the previous reply.';
    const secondInternalReply = `Earlier reply: ${firstInternalReply}`;
    const secondSend = await submitModel(`${sessionConversation} send: '${followupText}' from: #main`, 'followup-internal-message');
    assert.deepEqual(await secondSend(), {ok: true, value: secondInternalReply});
    const continuedHistory = await conversationHistory('internal-history-after-followup');
    assert.deepEqual(storedConversationHistory('isolation-check', 'main'), continuedHistory);
    assert.deepEqual(continuedHistory.slice(0, 2), savedConversationHistory);
    assert.deepEqual(continuedHistory.slice(2).map(entry => entry.slice(0, 4)), [
      [3, 'main', followupText, null],
      [4, 'isolation-check', secondInternalReply, 3],
    ]);
    assert.deepEqual(await gt(`| context registry |
     context := LoomApplications replyContextFor: (Dictionary new at: 'id' put: 'restart-context'; yourself)
      from: 'conversation'.
     registry := (Smalltalk globals at: #LoomNativeCodexHost) registry.
     { context activities == registry. LMInvocation new activities == registry }`, 'context-registry-after-restart'),
      [true, true]);
    const activityBeforeEcho = await gt(`| page |
     page := (Smalltalk globals at: #LoomNativeCodexHost) registry
      activitySummariesBefore: nil limit: 1 session: LoomSessions mainId managedOnly: false.
     (page at: 'items') ifEmpty: [ 0 ] ifNotEmpty: [ :items | items last at: 'seq' ]`,
    'activity-before-restored-echo');
    await gt("LMWebConversation submitText: 'fixture echo after restart' files: #()", 'send-from-restored-runtime');
    const echoDeadline = Date.now() + 30000;
    for (;;) {
      const messages = await gt(`| messages |
       messages := (LMWebConversation stateWithLimit: 10) at: 'messages'.
       (messages last: 2) collect: [ :item | { item at: 'role'. item at: 'text' } ]`, 'read-echo-and-reply');
      if (messages[1][1] === 'fixture echo after restart reply') {
        assert.deepEqual(messages, [['user', 'fixture echo after restart'], ['assistant', 'fixture echo after restart reply']]);
        break;
      }
      if (Date.now() >= echoDeadline) throw Error('The restored conversation did not echo the message and reply: ' + JSON.stringify(messages));
      await sleep(200);
    }
    const resumedActivity = await gt(`| page |
     page := LoomNativeCodexHost registry activitySummariesBefore: nil limit: 25 session: LoomSessions mainId managedOnly: false.
     (page at: 'items') anySatisfy: [ :item |
       (item at: 'seq') > ${activityBeforeEcho} and: [ (item at: 'type') = 'dynamicToolCall' ] ]`,
    'live-activity-after-restored-echo');
    assert.equal(resumedActivity, true);
    const browserRecording = path.join(fixture, 'browser-recording.webm');
    const voiceAttachment = 'voice-attachment.txt';
    const voiceAttachmentContent = 'Fixture file sent with the recording';
    fs.writeFileSync(path.join(fixture, voiceAttachment), voiceAttachmentContent);
    execFileSync(path.join(fixture, 'runtime/media/ffmpeg.exe'), [
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=0.35',
      '-c:a', 'libopus', browserRecording,
    ], {windowsHide: true});
    const [audioId, messageId, attachmentId] = await gt(`| manager message record job |
     manager := Smalltalk globals at: #LoomGtVoice.
     (manager instVarNamed: #poller) terminate.
     [ message := LMWebConversation submitAudioFile: (ExperimentRoot / 'browser-recording.webm') fullName
        text: '' files: { (ExperimentRoot / '${voiceAttachment}') fullName }.
       record := LoomConversation records detect: [ :item | (item at: 'id') = message ].
       job := manager job: (record at: 'audioId').
       job at: 'state' put: 'processing'; at: 'nextPoll' put: 9999999999999.
       manager save: job ] ensure: [ manager start ].
     { job at: 'id'. message. (record at: 'attachmentIds') first }`,
    'submit-browser-compatible-recording-after-restart', 60000);
    const originalAudio = await gt(`LMWebConversation audioInfo: '${audioId}'`, 'web-audio-original');
    assert.equal(originalAudio.name, 'original.webm');
    assert.deepEqual(fs.readFileSync(originalAudio.path), fs.readFileSync(browserRecording));
    const attachedFile = await gt(`LMWebConversation attachmentInfo: '${attachmentId}'`, 'web-audio-attachment');
    assert.equal(attachedFile.name, voiceAttachment);
    assert.equal(fs.readFileSync(attachedFile.path, 'utf8'), voiceAttachmentContent);
    const webMessagePair = async (id, label) => {
      const {messages, busy} = await gt('LMWebConversation stateWithLimit: 100', label);
      return {busy, user: messages.find(row => row.id === id + '-user'),
        assistant: messages.find(row => row.id === id + '-assistant')};
    };
    const voiceWeb = async (label) => {
      const {user, assistant} = await webMessagePair(messageId, label);
      assert.equal(user.audio.id, audioId);
      assert.equal(user.audio.playable, true);
      assert.deepEqual(user.attachments, [{id: attachmentId, name: voiceAttachment}]);
      return [user.audio.state, user.text, assistant?.text ?? null, Boolean(user.processing)];
    };
    const unexpectedInput = await gt('LoomConversation nextInput', 'pending-audio-waits-for-transcription');
    assert.equal(unexpectedInput, null, 'Unexpected ready message while the recording awaits transcription: ' + JSON.stringify(unexpectedInput));
    const callsBeforeVoice = await mainObjectCalls();
    assert.deepEqual(await voiceWeb('web-audio-processing'), ['processing', '', null, false]);
    await gt(`| manager job |
     manager := Smalltalk globals at: #LoomGtVoice.
     job := manager job: '${audioId}'.
     job at: 'state' put: 'completed'; at: 'transcript' put: 'voice fixture'.
     manager save: job.
     LoomConversation start.
     true`, 'complete-fixture-transcription');
    assert.equal(await until('speech turn begins', () => read(path.join(fixture, 'voice-turn-started.json'))), messageId);
    assert.deepEqual(await voiceWeb('web-audio-correcting'), ['correcting', '', null, true]);
    fs.writeFileSync(path.join(fixture, 'voice-correction-release'), '');
    await until('corrected text before reply', () => read(path.join(fixture, 'state/conversation/corrections', messageId + '.json')));
    assert.deepEqual(await voiceWeb('web-audio-corrected'), ['corrected', 'voice fixture corrected', null, true]);
    fs.writeFileSync(path.join(fixture, 'voice-reply-release'), '');
    const voiceDeadline = Date.now() + 30000;
    for (;;) {
      const result = await gt(`| record reply correction |
       record := LoomConversation records detect: [ :item | (item at: 'id') = '${messageId}' ].
       reply := record at: 'reply' ifAbsent: [ nil ].
       reply ifNotNil: [
        correction := LoomConversation speechCorrectionAt: '${messageId}'.
        { reply at: 'ok'. reply at: 'text'. correction ifNotNil: [
           { correction at: 'ok'. correction at: 'text'.
            (correction at: 'threadId') = ((reply at: 'invocation') at: 'threadId') } ] } ]`,
      'read-corrected-voice-reply');
      if (result) {
        assert.deepEqual(result, [true, 'voice fixture corrected reply', [true, 'voice fixture corrected', true]]);
        assert.equal(await mainObjectCalls(), callsBeforeVoice + 1);
        assert.deepEqual(await voiceWeb('web-audio-final'),
          ['corrected', 'voice fixture corrected', 'voice fixture corrected reply', false]);
        break;
      }
      if (Date.now() >= voiceDeadline) throw Error('The restored conversation did not correct and answer the recording');
      await sleep(200);
    }
    await verifySessionPause();
    await verifyGenericCallQueue();
    const callsBeforePriority = await mainObjectCalls();
    const activeId = await gt("LoomConversation submit: 'priority parent fixture'", 'start-priority-parent');
    await until('parent ready to be steered', () => fs.existsSync(path.join(fixture, 'workspace', 'fixture-priority-parent-ready')));
    const activityPage = await gt("LMWebConversation activityPageFor: 'main' before: nil", 'read-actual-chat-call');
    const requestBubble = activityPage.items.find(item => item.role === 'request' && item.text === 'priority parent fixture');
    assert.ok(requestBubble, 'An incoming chat call should show the published user text');
    const requestContent = await gt(`LMWebConversation activityDetailFor: 'main' sequence: ${requestBubble.seq}`, 'read-actual-chat-detail');
    assert.match(requestContent.text, /priority parent fixture/);
    const queuedId = await gt("LoomConversation submit: 'ordinary queued message'", 'queue-ordinary-chat-message');
    const callQueue = () => webCallQueue('read-main-call-queue');
    const before = await until('ordinary chat message admitted behind the parent', async () => {
      const state = await callQueue();
      return state.waiting[0]?.messageId === queuedId && state;
    });
    assert.equal(before.current.messageId, activeId);
    assert.equal((await webMessagePair(queuedId, 'ordinary-message-awaits-model')).user.queued, true);
    await gt('Smalltalk globals at: #LoomTestQueueOrder put: OrderedCollection new. true', 'track-queue-order');
    const objectDone = await submitModel(`LoomCodex fixtureQueueProbe: 'private-queue-argument'.
      LoomTestQueueOrder add: 'object'. true`, 'queued-independent-object');
    await until('object waits at main entrance', async () => (await callQueue()).waiting[1]?.selector === 'fixtureQueueProbe:');
    const askDone = await submitModel(`LoomCodex ask: 'fixture second model call'.
      LoomTestQueueOrder add: 'ask'. true`, 'queued-independent-ask');
    const admitted = await until('both model calls visible in order', async () => {
      const queue = await callQueue();
      return queue.waiting.length === 3 && queue;
    });
    assert.deepEqual(admitted.waiting.map(item => item.selector), ['replyTo:usingContext:modes:', 'fixtureQueueProbe:', 'ask:']);
    assert.ok(!JSON.stringify(admitted.waiting[1]).includes('private-queue-argument'));
    const mailDone = [];
    for (const subject of ['Travel dates', 'Invoice July']) {
      mailDone.push(await submitModel(`| task | task := Dictionary new at: 'id' put: UUID new asString;
        at: 'subject' put: '${subject}'; at: 'body' put: 'private mail body'; yourself.
        LoomCodex replyToMail: task usingContext: (LoomApplications replyContextFor: task from: 'mail').
        LoomTestQueueOrder add: '${subject}'. true`, 'queued-mail-' + mailDone.length));
      await until('mail arrives in the main queue', async () =>
        (await callQueue()).waiting.at(-1)?.summary.includes(subject));
    }
    const fifo = (await callQueue()).waiting;
    assert.deepEqual(fifo.slice(3).map(item => item.selector), ['replyToMail:usingContext:', 'replyToMail:usingContext:']);
    assert.notEqual(fifo[3].id, fifo[4].id);
    assert.ok(!JSON.stringify(fifo).includes('private mail body'));
    const priorityOne = await gt("LoomConversation submit: 'first priority message'", 'queue-chat-message');
    const priorityTwo = await gt("LoomConversation submit: 'second priority message'", 'queue-next-chat-message');
    for (const id of [priorityTwo, priorityOne, priorityOne]) {
      assert.deepEqual(await gt(`LMWebConversation prioritizeMessage: '${id}'`, 'promote-queued-message'), {ok: true});
    }
    assert.equal((await gt(`LoomConversation prioritizeMessage: '${activeId}'`, 'reject-active-promotion')).ok, false);
    const promotedQueue = await callQueue();
    assert.equal(promotedQueue.current.messageId, activeId);
    assert.deepEqual(promotedQueue.waiting.slice(0, 2).map(item => item.messageId), [priorityOne, priorityTwo]);
    assert.deepEqual(promotedQueue.waiting.slice(2).map(item => item.id), fifo.map(item => item.id));
    fs.writeFileSync(path.join(fixture, 'priority-claim-release'), '');
    assert.equal(await until('priority subrequest opens', () => read(path.join(fixture, 'priority-child-active.json'))),
      priorityOne);
    const priorityState = await gt('LMWebConversation stateWithLimit: 100', 'priority-foreground-state');
    assert.equal(priorityState.activeMessageId, priorityOne);
    assert.equal(priorityState.suspendedMessageId, activeId);
    const nestedQueue = await callQueue();
    assert.equal(nestedQueue.current.messageId, priorityOne);
    assert.equal(nestedQueue.waiting[0].messageId, priorityTwo);
    assert.deepEqual(nestedQueue.waiting.slice(1).map(item => item.id), fifo.map(item => item.id));
    assert.equal(await gt('LoomCodex callQueue suspended queueId', 'chat-parent-suspended'), before.current.id);
    const rowFor = id => priorityState.messages.find(row => row.id === id + '-user');
    assert.equal(rowFor(activeId).waitingToResume, true);
    assert.equal(rowFor(priorityOne).processing, true);
    assert.ok(!rowFor(priorityOne).queued && !rowFor(activeId).queued && rowFor(queuedId).queued);
    assert.equal((await gt(`LoomConversation prioritizeMessage: '${priorityOne}'`,
      'reject-foreground-priority')).ok, false);
    fs.writeFileSync(path.join(fixture, 'priority-child-release'), '');
    await until('two independent replies during the original turn', async () =>
      (await webMessagePair(priorityTwo, 'second-priority-reply')).assistant);
    assert.equal((await webMessagePair(priorityOne, 'first-priority-reply')).assistant.text, 'first priority message reply');
    await until('original message resumes', async () => (await webMessagePair(activeId, 'original-chat-resumed')).user.processing);
    assert.equal((await webMessagePair(queuedId, 'ordinary-still-queued')).assistant, undefined);
    assert.equal(await mainObjectCalls(), callsBeforePriority + 1);

    const [priorityAudio, priorityVoice] = await gt(`| manager job message record |
      manager := LoomGtVoice.
      (manager instVarNamed: #poller) terminate.
      [ message := LMWebConversation submitAudioFile: (ExperimentRoot / 'browser-recording.webm') fullName
          text: '' files: #().
        record := LoomConversation records detect: [ :item | (item at: 'id') = message ].
        job := manager job: (record at: 'audioId').
        job at: 'state' put: 'processing'; at: 'nextPoll' put: 9999999999999.
        manager save: job ] ensure: [ manager start ].
      { job at: 'id'. message }`, 'queue-untranscribed-priority-voice');
    assert.deepEqual(await gt(`LMWebConversation prioritizeMessage: '${priorityVoice}'`,
      'promote-untranscribed-voice'), {ok: true});
    const waitingVoice = await webMessagePair(priorityVoice, 'priority-voice-awaits-transcript');
    assert.ok(waitingVoice.user.queued && waitingVoice.user.priority && !waitingVoice.user.processing);
    const notReady = await callQueue();
    assert.equal(notReady.current.messageId, activeId);
    assert.deepEqual(notReady.waiting.map(item => item.id), fifo.map(item => item.id));
    await gt(`| manager job | manager := LoomGtVoice. job := manager job: '${priorityAudio}'.
      job at: 'state' put: 'completed'; at: 'transcript' put: 'priority voice'.
      manager save: job; wakeConversation. true`, 'finish-priority-voice-transcription');
    await until('priority voice correction published in original turn', () =>
      read(path.join(fixture, 'state/conversation/corrections', priorityVoice + '.json')));
    const correctedVoice = await webMessagePair(priorityVoice, 'priority-voice-before-reply');
    const resumeQueue = await callQueue();
    assert.equal(resumeQueue.current.messageId, priorityVoice);
    assert.deepEqual(resumeQueue.waiting.map(item => item.id), fifo.map(item => item.id));
    assert.equal(await gt('LoomCodex callQueue suspended queueId', 'voice-held-parent'), before.current.id);
    assert.deepEqual([correctedVoice.user.processing, correctedVoice.user.text, correctedVoice.assistant],
      [true, 'priority voice corrected', undefined]);
    fs.writeFileSync(path.join(fixture, 'priority-voice-release'), '');
    await until('independent voice reply', async () => (await webMessagePair(priorityVoice, 'priority-voice-reply')).assistant);
    await until('original resumes after priority voice', async () => {
      const original = await webMessagePair(activeId, 'original-chat-after-voice');
      assert.equal(original.assistant, undefined);
      return original.user.processing;
    });
    assert.equal(await mainObjectCalls(), callsBeforePriority + 1);
    const savedPriorityVoice = await verifySavedPriorityVoice(activeId);
    const repliesInPublicationOrder = await until('chat fixture replies', async () => {
      const rows = await gt(`LoomConversationStore database: [ :db |
       (db execute: 'SELECT json_array(id, json_extract(data, ''$.text'')) FROM replies
         WHERE id IN (?, ?, ?, ?, ?, ?) ORDER BY rowid'
        values: #('${activeId}' '${queuedId}' '${priorityOne}' '${priorityTwo}' '${priorityVoice}' '${savedPriorityVoice}'))
        collect: [ :row | STONJSON fromString: row ] ]`, 'chat-replies-in-publication-order');
      return rows.length === 6 && rows;
    }, 120000);
    assert.deepEqual(repliesInPublicationOrder, [
      [priorityOne, 'first priority message reply'], [priorityTwo, 'second priority message reply'],
      [priorityVoice, 'priority voice corrected reply'], [savedPriorityVoice, 'previously corrected speech reply'],
      [activeId, 'priority parent fixture reply'],
      [queuedId, 'ordinary queued message reply'],
    ]);
    assert.deepEqual(await objectDone(), {ok: true, value: true});
    assert.deepEqual(await askDone(), {ok: true, value: true});
    for (const done of mailDone) assert.deepEqual(await done(), {ok: true, value: true});
    assert.deepEqual(await gt('LoomTestQueueOrder asArray', 'actual-model-call-order'), ['object', 'ask', 'Travel dates', 'Invoice July']);
    // Parent, ordinary queued reply, independent object and text calls, and the two mail replies.
    assert.equal(await mainObjectCalls(), callsBeforePriority + 6);
    await until('no completed calls remain in queue', async () => {
      const queue = await callQueue();
      return queue.current === null && !queue.waiting.length;
    });
    assert.equal((await gt(`LoomConversation prioritizeMessage: '${priorityOne}'`, 'reject-completed-child')).ok, false);
    assert.equal((await gt(`LoomConversation prioritizeMessage: '${queuedId}'`, 'reject-completed-promotion')).ok, false);
    const closeStartedFile = path.join(fixture, 'browser-close-started.json');
    const closeReleaseFile = path.join(fixture, 'browser-close-release');
    for (const variant of ['none', 'keep', 'close', 'close-failed']) {
      const prompt = 'browser fixture ' + variant;
      const action = variant === 'close-failed' ? 'close' : variant;
      const id = await gt(`LoomConversation submit: '${prompt}'`, 'submit-browser-' + variant);
      let originalInvocation;
      if (action === 'close') {
        const started = await until('browser cleanup callback', () => read(closeStartedFile), 30000);
        assert.equal(started[0], 'main');
        originalInvocation = started[1];
        const beforePublish = await gt(`| staged request |
         staged := LoomConversation storage: 'staged-browser-reply' options: (Dictionary new at: 'id' put: '${id}'; yourself).
         request := (LoomConversation instVarNamed: #client) activeRequestId.
         { staged at: 'text'. (staged at: 'invocation') at: 'id'.
           ((Smalltalk globals at: #LoomNativeCodexHost) registry activityAnswerFor: request) includesSubstring: 'Unpublished draft' }`,
        'browser-cleanup-holds-reply');
        assert.deepEqual(beforePublish, [prompt + ' reply', originalInvocation, true]);
        const web = await webMessagePair(id, 'web-browser-cleanup-holds-reply-' + variant);
        assert.deepEqual([web.busy, web.user.text, web.user.processing, web.assistant], [true, prompt, true, undefined]);
        fs.writeFileSync(closeReleaseFile, '');
      }
      const deadline = Date.now() + 30000;
      for (;;) {
        const result = await gt(`| record reply presented |
         record := LoomConversation records detect: [ :item | (item at: 'id') = '${id}' ].
         reply := record at: 'reply' ifAbsent: [ nil ].
         reply ifNotNil: [
          presented := ((LMWebConversation stateWithLimit: 10) at: 'messages') last.
          { reply at: 'ok'. reply at: 'text'. reply at: 'browserAction'. reply at: 'browserClose' ifAbsent: [ nil ].
           (reply at: 'invocation') at: 'id'. presented at: 'text'.
           (LoomConversation storage: 'staged-browser-reply' options: (Dictionary new at: 'id' put: '${id}'; yourself)) isNil } ]`,
        'published-browser-' + variant);
        if (result) {
          const browserClose = variant === 'close' ? {ok: true} : variant === 'close-failed' ?
            {ok: false, error: 'fixture could not close browser'} : null;
          assert.deepEqual(result.slice(0, 4), [true, prompt + ' reply', action, browserClose]);
          if (originalInvocation) assert.equal(result[4], originalInvocation);
          assert.deepEqual(result.slice(5), [prompt + ' reply', true]);
          break;
        }
        if (Date.now() >= deadline) throw Error('The browser fixture reply was not published: ' + variant);
        await sleep(200);
      }
      if (action === 'close') {
        fs.unlinkSync(closeStartedFile);
        fs.unlinkSync(closeReleaseFile);
      } else assert.equal(fs.existsSync(closeStartedFile), false);
    }
    const orphanId = randomUUID();
    await gt(`(LoomConversation instVarNamed: #worker) terminate.
     LoomConversation instVarNamed: #worker put: nil.
     LoomConversation storage: 'submit' options: (Dictionary new at: 'id' put: '${orphanId}';
      at: 'text' put: 'browser fixture interrupted'; at: 'createdAt' put: DateAndTime now asString; yourself).
     LoomConversation storage: 'stage-browser-reply' options: (Dictionary new at: 'reply' put:
      (Dictionary new at: 'id' put: '${orphanId}'; at: 'ok' put: true; at: 'text' put: 'Preserved answer';
       at: 'browserAction' put: 'close'; yourself); yourself).
     LoomConversation start.
     true`, 'recover-browser-reply-without-old-worker');
    const orphanDeadline = Date.now() + 12000;
    for (;;) {
      const reply = await gt(`(LoomConversation records detect: [ :item | (item at: 'id') = '${orphanId}' ])
       at: 'reply' ifAbsent: [ nil ]`, 'recover-staged-browser-reply');
      if (reply) {
        assert.equal(reply.text, 'Preserved answer');
        assert.deepEqual(reply.browserClose, {ok: false, error: '关闭状态待确认'});
        assert.equal(fs.existsSync(closeStartedFile), false);
        break;
      }
      if (Date.now() >= orphanDeadline) throw Error('The saved answer was not recovered after interruption');
      await sleep(150);
    }
  }
  const olderReplyId = randomUUID();
  const newerReplyId = randomUUID();
  const latestReply = await gt(`| reply publishReply state |
   (LoomConversation instVarNamed: #worker) ifNotNil: #terminate.
   LoomConversation instVarNamed: #worker put: nil.
   #('${olderReplyId}' '${newerReplyId}') do: [ :id |
    LoomConversation storage: 'submit' options: (Dictionary new at: 'id' put: id;
     at: 'text' put: 'fixture message'; at: 'createdAt' put: DateAndTime now asString; yourself) ].
   publishReply := [ :id |
    LoomConversation storage: 'reply' options: (Dictionary new at: 'reply' put:
     (Dictionary new at: 'id' put: id; at: 'ok' put: true; at: 'text' put: 'fixture reply'; yourself); yourself) ].
   publishReply value: '${newerReplyId}'.
   reply := (LMWebConversation stateWithLimit: 1) at: 'latestReplyId'.
   publishReply value: '${olderReplyId}'.
   state := LMWebConversation stateWithLimit: 1.
   { reply. state at: 'latestReplyId'. (state at: 'messages') collect: [ :message | message at: 'id' ] }`,
  'web-reply-completion-order');
  assert.deepEqual(latestReply, [newerReplyId, olderReplyId, [`${newerReplyId}-user`, `${newerReplyId}-assistant`]]);
  await gt('[ Smalltalk snapshot: false andQuit: true ] fork. true', 'discard-fixture-runtime');
  await stoppedAfter(false);
  console.log('GT hot reload, fault isolation, attachments, native audio and checkpoint restart passed.');
}

try {
  await run();
} catch (error) {
  for (const name of ['voice-test/test-progress.json', 'logs/supervisor.log', 'logs/codex.stderr.log',
    'logs/runtime.stderr.log', 'logs/runtime.stdout.log', 'PharoDebug.log']) {
    const file = path.join(fixture, name);
    if (fs.existsSync(file)) console.error(fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(-14).join('\n'));
  }
  throw error;
} finally {
  if (child && child.exitCode === null && child.pid) {
    child.kill();
    await until('fixture supervisor exit', () => child.exitCode !== null || child.signalCode !== null, 10000);
  }
  for (const link of [path.join(fixture, 'assets'), ...runtimeLinks.map(name => path.join(fixture, 'runtime', name))]) {
    if (fs.existsSync(link)) fs.unlinkSync(link);
  }
  assert.equal(path.dirname(fixture), temporary);
  fs.rmSync(fixture, {recursive: true, force: true, maxRetries: 4});
}
