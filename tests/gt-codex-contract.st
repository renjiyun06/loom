"Native session registry, activity, and settings checks. The test root is disposable."
| base registry request receipt binding verify page older protected requestId data roster
  reader previous change sequence detail savedText progress restored answer |
base := ExperimentRoot / 'codex-contract'.
verify := [ :condition :message | condition ifFalse: [ self error: message ] ].
registry := LMNativeSessionRegistry new initializeAt: base / 'registry'; yourself.
registry initializeDefault: 'original-thread'.
[
 | prompt params saved reopened |
 prompt := STONJSON fromString: '{"type":"text","text":"继续","text_elements":[]}'.
 params := Dictionary new at: 'input' put: {prompt}; yourself.
 verify value: (registry turnParamsWithGlobalReminders: params) == params value: 'fresh installs keep the original wake input'.
 saved := registry saveGlobalReminders: #('提醒一' '提醒二') revision: 0.
 verify value: (saved at: 'revision') = 1 value: 'multiple reminders saved'.
 reopened := LMNativeSessionRegistry new initializeAt: base / 'registry'; yourself.
 verify value: reopened globalReminders = saved value: 'reminders survive reopening the registry'.
 verify value: (reopened saveGlobalReminders: #('过期') revision: 0) isNil value: 'a stale editor cannot replace reminders'.
 verify value: (reopened saveGlobalReminders: #('提醒一' '提醒二') revision: 0) = saved value: 'retry after a lost response is idempotent'.
 verify value: (((reopened turnParamsWithGlobalReminders: params) at: 'input') last at: 'text') lines last = '["提醒一","提醒二"]'
  value: 'turn input includes the saved list in order'.
 verify value: (params at: 'input') = {prompt} value: 'stored continuation parameters are reusable'.
 reopened saveGlobalReminders: #() revision: 1.
 verify value: (((registry turnParamsWithGlobalReminders: params) at: 'input') last at: 'text') lines last = '[]'
  value: 'clearing reminders explicitly replaces the previous list on existing threads'.
] value.
verify value: ((registry initializeDefault: 'stale-image-cache') at: 'threadId') = 'original-thread'
 value: 'the saved image cannot replace a durable binding'.
roster := registry register: 'Fixture-1'.
verify value: (roster at: 'state') = 'unbound' value: 'a named session starts unbound'.
requestId := UUID new asString.
registry beginCreate: (roster at: 'clientKey') request: requestId.
verify value: ([ registry beginCreate: (roster at: 'clientKey') request: UUID new asString. false ]
 on: Error do: [ :error | true ]) value: 'pending creation cannot be sent twice'.
registry bind: 'fixture-thread' key: (roster at: 'clientKey') request: requestId.
verify value: ((registry session: 'Fixture-1') at: 'threadId') = 'fixture-thread' value: 'thread is committed before use'.
request := Dictionary new at: 'id' put: requestId; at: 'action' put: 'ask'; at: 'clientKey' put: (roster at: 'clientKey'); yourself.
registry beginCall: request.
verify value: (((registry callResult: requestId) at: 'error') includesSubstring: 'uncertain outcome')
 value: 'a started call is not replayed'.
receipt := Dictionary new at: 'ok' put: true; at: 'threadId' put: 'fixture-thread'; at: 'turnId' put: 'old-turn';
 at: 'startedAt' put: '2026-11-01T10:00:00Z'; at: 'completedAt' put: '2026-11-01T10:01:00Z'; yourself.
registry completeCall: requestId result: receipt.
verify value: (registry callResult: requestId) = receipt value: 'completed receipt is durable'.
data := STONJSON fromString: '{"method":"item/completed","params":{"item":{"id":"progress","type":"agentMessage","phase":"commentary","text":"Live activity"}}}'.
registry acceptActivity: data call: requestId.
registry acceptActivity: data call: requestId.
reader := LMActivityReader new registry: registry; channel: 'overview'; yourself.
page := reader pageOf: 1 session: 'Fixture-1'.
verify value: (((page at: 'items') first at: 'text') = 'Live activity' and: [ page at: 'older' ])
 value: 'latest activity page retains older history'.
older := reader pageOf: 2 session: 'Fixture-1'.
verify value: ((older at: 'items') size = 2 and: [ (older at: 'older') not ])
 value: 'duplicate events update one activity and paginate by session'.
progress := (older at: 'items') last.
previous := registry revision.
data := STONJSON fromString: '{"method":"item/tool/call","params":{"callId":"tool-1","tool":"runtime_eval","arguments":{"code":"1+1"}}}'.
registry acceptActivity: data call: requestId.
page := reader pageOf: 2 session: 'Fixture-1'.
verify value: (((page at: 'items') at: 2) == progress and: [ (page at: 'items') size = 3 ])
 value: 'appending a tool reuses the earlier published entries'.
sequence := (page at: 'items') last at: 'seq'.
savedText := String new: 30000 withAll: $x.
registry completeToolActivity: 'tool-1' call: requestId
 result: (Dictionary new at: 'ok' put: true; at: 'value' put: savedText; yourself).
change := (registry activityChangesAfter: previous from: nil session: 'Fixture-1' managedOnly: true) second.
verify value: (change size = 1 and: [ (change first at: 'seq') = sequence
 and: [ (change first at: 'status') = 'completed' ] ])
 value: 'a tool completion replaces the pending update at the same sequence'.
verify value: ((change first keys includesAny: #('arguments' 'result' 'contentItems' 'aggregatedOutput')) not)
 value: 'the summary does not carry full tool data'.
detail := (registry activityDetailAt: sequence) at: 'data'.
verify value: ((detail at: 'durationMs') isInteger and: [ (detail at: 'durationMs') >= 0 ])
 value: 'a dynamic tool without a native duration records its observed elapsed time'.
verify value: ((detail at: 'result') at: 'value') = savedText value: 'selected detail includes the full saved result'.
older := reader pageOf: 2 session: 'Fixture-1'.
verify value: (((older at: 'items') at: 2) == progress and: [ ((older at: 'items') last at: 'status') = 'completed' ])
 value: 'an incremental update keeps the order and identity of unchanged entries'.
data := STONJSON fromString: '{"method":"item/started","params":{"item":{"id":"answer","type":"agentMessage","phase":"final_answer"}}}'.
registry acceptActivity: data call: requestId.
verify value: (reader pageOf: 2 session: 'Fixture-1') == older
 value: 'the final answer appears once it has text'.
data := STONJSON fromString: '{"method":"item/agentMessage/delta","params":{"itemId":"answer","delta":"原样流式正文"}}'.
registry acceptActivity: data call: requestId.
verify value: (reader streamedReplyFor: requestId) = '原样流式正文' value: 'final text is still available through the reply lookup'.
page := reader pageOf: 2 session: 'Fixture-1'.
answer := (page at: 'items') last.
verify value: ((answer at: 'text') = '原样流式正文' and: [ (answer at: 'phase') = 'final_answer' ])
 value: 'the final answer is visible while streaming'.
data := STONJSON fromString: '{"method":"item/completed","params":{"item":{"id":"answer","type":"agentMessage","phase":"final_answer","text":"完整最终回复"}}}'.
registry acceptActivity: data call: requestId.
page := reader pageOf: 2 session: 'Fixture-1'.
verify value: (((page at: 'items') size = 4) and: [
 ((page at: 'items') last at: 'seq') = (answer at: 'seq') and: [
 ((page at: 'items') last at: 'text') = '完整最终回复' ] ])
 value: 'completion updates the streaming activity in place'.
data := STONJSON fromString: '{"method":"item/completed","params":{"item":{"id":"progress","type":"agentMessage","phase":"final_answer","text":"reclassified"}}}'.
registry acceptActivity: data call: requestId.
page := reader pageOf: 2 session: 'Fixture-1'.
verify value: ((page at: 'items') anySatisfy: [ :entry |
 (entry at: 'seq') = (progress at: 'seq') and: [ (entry at: 'phase') = 'final_answer' ] ])
 value: 'an activity that becomes a final answer stays visible'.
registry database: [ :db |
 db execute: 'UPDATE loom_activities SET visible=0 WHERE seq=?' values: { answer at: 'seq' }.
 db execute: 'PRAGMA user_version=5' ].
previous := registry revision.
registry upgradeActivityTracking.
change := (registry activityChangesAfter: previous from: nil session: 'Fixture-1' managedOnly: true) second.
verify value: (change size = 1 and: [
 (change first at: 'seq') = (answer at: 'seq') and: [ (change first at: 'visible') = 1 ] ])
 value: 'an upgrade restores saved final answers at their original sequence'.
restored := LMActivityReader new.
restored instVarNamed: #registry put: registry.
restored instVarNamed: #published put: page.
restored instVarNamed: #selection put: 'Fixture-1'.
restored instVarNamed: #loadedLimit put: 2.
restored instVarNamed: #revision put: registry revision.
verify value: (((restored pageOf: 2 session: 'Fixture-1') at: 'items') isEmpty
 and: [ restored registry == LoomNativeCodexHost registry ])
 value: 'a restored reader discards pages cached under a previous registry'.
request := Dictionary new at: 'id' put: UUID new asString; at: 'action' put: 'newConversation'; at: 'clientKey' put: 'default'; yourself.
receipt := registry reset: request.
verify value: (registry reset: request) = receipt value: 'replaying a completed reset is idempotent'.
binding := registry initializeDefault: 'old-thread'.
verify value: ((binding at: 'state') = 'unbound' and: [ (binding at: 'generation') = 1 ])
 value: 'reset survives old image state'.
[ | directory store legacy firstThread secondThread target key description edited listed reopened |
 directory := base / 'session-descriptions'.
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 store initializeDefault: 'description-main-thread'.
 target := 'Description-project'.
 legacy := store register: target.
 key := legacy at: 'clientKey'.
 firstThread := UUID new asString.
 store beginCreate: key request: firstThread.
 store bind: 'description-old-thread' key: key request: firstThread.
 store database: [ :db | db transaction: [
  db execute: 'CREATE TABLE loom_sessions_v9(id TEXT PRIMARY KEY,client_key TEXT NOT NULL UNIQUE REFERENCES bindings(client_key),created_at TEXT NOT NULL)'.
  db execute: 'INSERT INTO loom_sessions_v9 SELECT id,client_key,created_at FROM loom_sessions'.
  db execute: 'DROP TABLE loom_sessions'.
  db execute: 'ALTER TABLE loom_sessions_v9 RENAME TO loom_sessions'.
  db execute: 'PRAGMA user_version=9' ] ].
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 edited := store session: target.
 verify value: ((edited at: 'description') isNil and: [
  (edited at: 'clientKey') = key and: [ (edited at: 'createdAt') = (legacy at: 'createdAt') and: [
   (edited at: 'threadId') = 'description-old-thread' ] ] ])
  value: 'migration gives a legacy session a nullable description and preserves its identity and binding'.
 verify value: ((store register: 'Description-new') at: 'description') isNil
  value: 'newly registered sessions start without a description'.
 store describe: target as: '初稿'.
 description := '项目 A 的调研与验证', String lf, '交付调研笔记。'.
 edited := store describe: target as: description.
 listed := store sessions detect: [ :session | (session at: 'id') = target ].
 verify value: ((edited at: 'description') = description and: [
  (listed at: 'description') = description and: [ ((store register: target) at: 'description') = description ] ])
  value: 'the edited description appears in listings and survives registering the same session again'.
 verify value: (((store session: 'main') at: 'description') isNil)
  value: 'editing a named session leaves the description of main alone'.
 store reset: (Dictionary new at: 'id' put: UUID new asString; at: 'action' put: 'newConversation';
  at: 'clientKey' put: key; yourself).
 secondThread := UUID new asString.
 store beginCreate: key request: secondThread.
 store bind: 'description-new-thread' key: key request: secondThread.
 reopened := LMNativeSessionRegistry new initializeAt: directory; yourself.
 edited := reopened session: target.
 verify value: ((edited at: 'threadId') = 'description-new-thread' and: [ (edited at: 'description') = description ])
  value: 'the description remains with the Loom session after native-thread rotation and reopening'.
 verify value: ((reopened describe: target as: nil) at: 'description') isNil
  value: 'a session description can be cleared'.
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 verify value: (((store session: target) at: 'description') isNil)
  value: 'clearing the description persists across reopen'
] value.
[ | usage reopened account snapshot |
 usage := LMCodexUsage new initializeWith: nil registry: registry; yourself.
 usage acceptTokenUsage: (STONJSON fromString:
  '{"threadId":"fixture-thread","tokenUsage":{"last":{"totalTokens":80},"total":{"totalTokens":900},"modelContextWindow":200}}').
 reopened := LMCodexUsage new initializeWith: nil registry: registry; yourself.
 verify value: ((reopened threadSnapshot: 'fixture-thread') = (usage threadSnapshot: 'fixture-thread'))
  value: 'the thread usage snapshot survives a transport restart'.
 account := usage instVarNamed: 'account'.
 account at: 'account/rateLimits/read' put: (STONJSON fromString:
  '{"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":5,"windowDurationMins":10080},"secondary":null}}}').
 (usage instVarNamed: 'nextRead') at: 'account/rateLimits/read' put: DateAndTime now + 60 seconds.
 snapshot := usage snapshotFor: nil.
 verify value: ((snapshot at: 'context') isNil and: [ ((snapshot at: 'weekly') at: 'usedPercent') = 5 ])
  value: 'changing threads clears context usage while retaining the account quota'.
 usage resetAccount.
 verify value: (account ~~ (usage instVarNamed: 'account') and: [ (usage threadSnapshot: 'fixture-thread') notNil ])
  value: 'changing accounts clears quota without replacing thread usage' ] value.
[ | directory store file settings catalog defaults updatedDefaults override owner other ownerKey otherKey
    bindThread effective requestFor options original interrupted retry |
 directory := base / 'thread-settings-registry'.
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 store initializeDefault: 'legacy-settings-thread'.
 store database: [ :db |
  db execute: 'DROP TABLE thread_settings'.
  db execute: 'PRAGMA user_version=8' ].
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 file := base / 'codex.json'.
 defaults := STONJSON fromString: '{"model":"fixture","effort":"medium","fast":false}'.
 updatedDefaults := STONJSON fromString: '{"model":"fixture","effort":"high","fast":false}'.
 override := STONJSON fromString: '{"model":"fixture-alternate","effort":"high","fast":true}'.
 catalog := STONJSON fromString: '[{"model":"fixture","displayName":"Fixture","supportedReasoningEfforts":[{"reasoningEffort":"medium"},{"reasoningEffort":"high"}]},
  {"model":"fixture-alternate","displayName":"Fixture alternate","supportedReasoningEfforts":[{"reasoningEffort":"high"}],"serviceTiers":[{"id":"priority"}]}]'.
 LMPlatformTools writeJSON: defaults to: file.
 settings := LMNativeCodexSettings new initializeAt: file; registry: store; models: catalog; yourself.
 effective := [ :thread | | params |
  params := settings turnParamsForThread: thread.
  { params at: 'model'. params at: 'effort'. params at: 'serviceTier' } ].
 verify value: (((store session: 'main') at: 'threadId') = 'legacy-settings-thread' and: [
  (effective value: 'legacy-settings-thread') = #('fixture' 'medium' 'default') ])
  value: 'a pre-upgrade thread retains its binding and uses the installation defaults'.

 owner := store register: 'Settings-owner'.
 other := store register: 'Settings-other'.
 ownerKey := owner at: 'clientKey'.
 otherKey := other at: 'clientKey'.
 settings save: override forClient: ownerKey thread: nil.
 verify value: (((settings optionsForClient: ownerKey) at: 'current') = override and: [
  ((settings optionsForClient: otherKey) at: 'current') = defaults ])
  value: 'a registered session can be configured before its first Codex thread'.
 bindThread := [ :key :thread | | id |
  id := UUID new asString.
  store beginCreate: key request: id.
  store bind: thread key: key request: id ].
 bindThread value: ownerKey value: 'owner-settings-thread'.
 bindThread value: otherKey value: 'other-settings-thread'.
 verify value: ((effective value: 'owner-settings-thread') = #('fixture-alternate' 'high' 'priority'))
  value: 'first bind uses the saved Loom session preference'.
 settings save: override forClient: ownerKey thread: 'owner-settings-thread'.
 options := settings optionsForThread: 'owner-settings-thread'.
 verify value: ((options at: 'threadId') = 'owner-settings-thread' and: [
  (options at: 'current') = override and: [ (options at: 'models') isNotEmpty ] ])
  value: 'the settings panel receives the selected native thread and its current values'.
 verify value: ((effective value: 'owner-settings-thread') = #('fixture-alternate' 'high' 'priority') and: [
  (effective value: 'other-settings-thread') = #('fixture' 'medium' 'default') and: [ settings current = defaults ] ])
  value: 'a thread override selects the requested model, effort and tier for that thread alone'.
 verify value: ([ settings save: override forClient: otherKey thread: 'owner-settings-thread'. false ]
  on: Error do: [ :error | true ]) value: 'a settings save checks the selected client as well as the native thread'.

 store database: [:db |
  db execute: 'DROP TABLE session_settings'.
  db execute: 'INSERT INTO thread_settings VALUES (?,?)' values: {'retired-thread'. STONJSON toString: override}.
  db execute: 'PRAGMA user_version=12'].
 store := LMNativeSessionRegistry new initializeAt: directory; yourself.
 settings := LMNativeCodexSettings new initializeAt: file; registry: store; models: catalog; yourself.
 verify value: ((effective value: 'owner-settings-thread') = #('fixture-alternate' 'high' 'priority') and: [
  (store threadSettingsAt: 'owner-settings-thread') notNil ]) value: 'thread settings survive reopening the registry'.
 verify value: ((store database: [:db | db execute: 'SELECT session_id FROM session_settings']) asArray = #('Settings-owner'))
  value: 'migration imports only explicitly configured currently bound threads'.
 settings save: updatedDefaults.
 verify value: (((settings optionsForThread: nil) at: 'current') = updatedDefaults and: [
  (effective value: 'owner-settings-thread') = #('fixture-alternate' 'high' 'priority') ])
  value: 'changing global defaults preserves a configured thread'.
 verify value: (((settings optionsForThread: nil) at: 'threadId') isNil)
  value: 'unbound settings identify that only the defaults are available'.

 requestFor := [ :action | Dictionary new at: 'id' put: UUID new asString;
  at: 'action' put: action; at: 'clientKey' put: ownerKey; yourself ].
 store reset: (requestFor value: 'newConversation').
 verify value: (((settings optionsForClient: ownerKey) at: 'current') = override)
  value: 'reset preserves settings while the new native thread is still unbound'.
 bindThread value: ownerKey value: 'rotated-settings-thread'.
 verify value: ([ settings save: override forClient: ownerKey thread: 'owner-settings-thread'. false ]
  on: Error do: [ :error | true ]) value: 'saving a panel opened before rotation cannot overwrite the replacement'.
 verify value: ((effective value: 'rotated-settings-thread') = #('fixture-alternate' 'high' 'priority'))
  value: 'rotation gives the same Loom session a new thread with its own saved settings'.

 settings save: override forClient: ownerKey thread: 'rotated-settings-thread'.
 original := (requestFor value: 'ask') at: 'objectInvocation' put: true; yourself.
 store beginCall: original.
 interrupted := STONJSON fromString: '{"ok":false,"needsRecovery":true,"replaceCodexSession":true,
  "turnStatus":"interrupted","threadId":"rotated-settings-thread","error":"fixture interruption"}'.
 store completeCall: (original at: 'id') result: interrupted.
 retry := (requestFor value: 'ask') at: 'objectInvocation' put: true;
  at: 'originalRequestId' put: (original at: 'id'); at: 'replacesRequestId' put: (original at: 'id'); yourself.
 store beginCall: retry.
 store beginCreate: ownerKey request: (retry at: 'id').
 store bind: 'recovered-settings-thread' key: ownerKey request: (retry at: 'id').
 verify value: ((effective value: 'recovered-settings-thread') = #('fixture-alternate' 'high' 'priority'))
  value: 'recovery starts a replacement thread with the saved session settings'.
 settings save: nil forSession: owner.
 verify value: ((effective value: 'recovered-settings-thread') = #('fixture' 'high' 'default') and: [
  (store threadSettingsAt: 'recovered-settings-thread') isNil ])
  value: 'clearing the session setting restores the latest global defaults'
] value.
protected := base / 'missing-registry'.
LMPlatformTools writeJSON: (Dictionary new at: 'installationId' put: 'stale'; yourself) to: protected / 'registry.json'.
verify value: ([ LMNativeSessionRegistry new initializeAt: protected. false ] on: Error do: [ :error | true ])
 value: 'a missing known database cannot silently create sessions'.
[ | primary retry partial abandoned activeRequest makeRequest failure summary running completed warning reopened rows |
 makeRequest := [ :id | Dictionary new at: 'id' put: id; at: 'clientKey' put: (roster at: 'clientKey');
  at: 'action' put: 'ask'; at: 'objectInvocation' put: true; yourself ].
 primary := UUID new asString.
 retry := UUID new asString.
 failure := Dictionary new at: 'ok' put: false; at: 'error' put: 'fixture failure';
  at: 'turnStatus' put: 'failed'; at: 'needsRecovery' put: true; yourself.
 registry beginCall: (makeRequest value: primary).
 registry completeCall: primary result: failure.
 summary := ((registry activitySummariesBefore: nil limit: 1 session: 'Fixture-1' managedOnly: true) at: 'items') first.
 verify value: (summary at: 'title') = 'Codex 轮次失败，等待恢复' value: 'failure appears before the next attempt starts'.
 registry beginCall: ((makeRequest value: retry) at: 'originalRequestId' put: primary; yourself).
 running := ((registry activityChangesAfter: (summary at: 'revision') from: nil session: 'Fixture-1' managedOnly: true) second) first.
 verify value: ((running at: 'title') = 'Codex 轮次失败，正在恢复' and: [
  (running at: 'seq') = (summary at: 'seq') and: [ (running at: 'text') beginsWith: '恢复 1 次' ] ])
  value: 'starting a retry updates one activity and its attempt count'.
 registry completeCall: retry result: (Dictionary new at: 'ok' put: true; at: 'turnStatus' put: 'completed'; yourself).
 completed := ((registry activityChangesAfter: (running at: 'revision') from: nil session: 'Fixture-1' managedOnly: true) second) first.
 verify value: ((completed at: 'title') = 'Codex 调用已恢复' and: [ (completed at: 'seq') = (summary at: 'seq') ])
  value: 'the original activity shows final recovery with stable identity'.
 partial := UUID new asString.
 registry beginCall: (makeRequest value: partial).
 registry completeCall: partial result: (failure copy at: 'ok' put: true; at: 'needsRecovery' put: false;
  at: 'partialFailure' put: true; yourself).
 warning := ((registry activitySummariesBefore: nil limit: 1 session: 'Fixture-1' managedOnly: true) at: 'items') first.
 verify value: ((warning at: 'title') = 'Codex 轮次异常，结果已交回' and: [
  (warning at: 'status') = 'warning' ])
  value: 'a saved result with a failed turn has a warning activity'.
 abandoned := UUID new asString.
 activeRequest := UUID new asString.
 registry beginCall: (makeRequest value: abandoned).
 registry completeCall: abandoned result: failure.
 registry beginCall: ((makeRequest value: activeRequest) at: 'originalRequestId' put: abandoned; yourself).
 reopened := LMNativeSessionRegistry new initializeAt: base / 'registry'; yourself.
 reopened recoverActivities.
 rows := (reopened activitySummariesBefore: nil limit: 3 session: 'Fixture-1' managedOnly: true) at: 'items'.
 verify value: ((rows collect: [ :item | item at: 'status' ]) = #('completed' 'warning' 'failed'))
  value: 'reopening preserves completed alerts and settles the interrupted recovery'.
 detail := ((reopened activityDetailAt: (completed at: 'seq')) at: 'data') at: 'text'.
 verify value: ((detail includesSubstring: primary) and: [
  (detail includesSubstring: retry) and: [ detail includesSubstring: 'fixture failure' ] ])
  value: 'persisted details contain the linked request IDs and failure reason'
] value.
[ | transport current call event progress summaries first second reopened |
 transport := LMNativeCodexTransport new.
 transport instVarNamed: #registry put: registry.
 call := UUID new asString.
 registry beginCall: (Dictionary new at: 'id' put: call; at: 'clientKey' put: (roster at: 'clientKey');
  at: 'action' put: 'ask'; yourself).
 current := Dictionary new at: 'requestId' put: call; at: 'threadId' put: 'fixture-thread';
  at: 'turnId' put: 'silent-turn'; at: 'messages' put: OrderedDictionary new; yourself.
 transport instVarNamed: #active put: current.
 summaries := [ :store | ((store activitySummariesBefore: nil limit: 30 session: 'Fixture-1' managedOnly: true)
  at: 'items') select: [ :item | (item at: 'phase') = 'turnSilence' ] ].
 transport noteTurnProgress: '轮次已开始' at: 100 during: current.
 event := STONJSON fromString: '{"method":"item/started","params":{"threadId":"fixture-thread","turnId":"silent-turn","item":{"id":"thinking","type":"reasoning"}}}'.
 transport receive: event.
 progress := current at: 'lastTurnProgress'.
 transport receive: event.
 transport receive: (STONJSON fromString: '{"method":"item/agentMessage/delta","params":{"threadId":"fixture-thread","turnId":"other-turn","delta":"unrelated"}}').
 transport receive: (STONJSON fromString: '{"method":"item/commandExecution/outputDelta","params":{"threadId":"fixture-thread","turnId":"silent-turn","delta":"tool log"}}').
 verify value: ((current at: 'lastTurnProgress') == progress and: [ progress second = '思考中' ])
  value: 'duplicate, unrelated, and tool output events do not reset the turn clock'.
 transport recordTurnSilenceDuring: current at: progress first - 1.
 verify value: ((summaries value: registry) isEmpty and: [ (current includesKey: 'networkProbe') not ])
  value: 'a sample taken before the latest progress cannot start a silence period'.
 current at: 'quietSince' put: progress first + 1800000.
 transport recordTurnSilenceDuring: current at: progress first + 1799999.
 current removeKey: 'quietSince'.
 verify value: (summaries value: registry) isEmpty value: 'a sample predating a restarted observation window is ignored'.
 verify value: (transport elapsedMillisecondsAt: 1799000 since: SmallInteger maxVal - 1000) = 1800000
  value: 'forward elapsed time survives a clock rollover'.
 transport recordTurnSilenceDuring: current at: progress first + 1799999.
 verify value: (summaries value: registry) isEmpty value: 'no silence event is logged before thirty minutes'.
 transport recordTurnSilenceDuring: current at: progress first + 1800000.
 transport recordTurnSilenceDuring: current at: progress first + 3600000.
 first := (summaries value: registry) first.
 verify value: ((summaries value: registry) size = 1 and: [ (first at: 'text') = '最后观察到「思考中」' ])
  value: 'one historical event reports the last observed stage for each quiet period'.
 verify value: ((current includesKey: 'interruptionSent') not and: [ (current includesKey: 'releasedAfterSilence') not ])
  value: 'a silent turn without a saved result continues waiting'.
 transport receive: (STONJSON fromString: '{"method":"item/agentMessage/delta","params":{"threadId":"fixture-thread","turnId":"silent-turn","itemId":"body","delta":"actual progress"}}').
 progress := current at: 'lastTurnProgress'.
 transport recordTurnSilenceDuring: current at: progress first + 1800000.
 second := (summaries value: registry) last.
 verify value: ((second at: 'text') = '最后观察到「正在输出文字」' and: [ (second at: 'seq') > (first at: 'seq') ])
  value: 'new progress starts another quiet period and keeps the original history'.
 transport receive: (STONJSON fromString: '{"method":"turn/completed","params":{"threadId":"fixture-thread","turn":{"id":"silent-turn","status":"completed"}}}').
 transport noteTurnProgress: '不应记录' at: 100 during: current.
 transport recordTurnSilenceDuring: current at: progress first + 3600000.
 reopened := LMNativeSessionRegistry new initializeAt: base / 'registry'; yourself.
 verify value: ((summaries value: reopened) size = 2)
  value: 'turn completion stops tracking and both silence events persist across a reopen'
] value.
[ | anotherCall recent prior |
 anotherCall := UUID new asString.
 registry beginCall: (Dictionary new at: 'id' put: anotherCall; at: 'clientKey' put: (roster at: 'clientKey');
  at: 'action' put: 'ask'; yourself).
 registry acceptActivity: (STONJSON fromString:
  '{"method":"item/tool/call","params":{"callId":"tool-1","tool":"runtime_eval","arguments":{"code":"an unrelated call"}}}')
  call: anotherCall.
 recent := registry activitySummariesForCall: requestId before: nil limit: 1.
 verify value: ((recent at: 'older') and: [ ((recent at: 'items') first at: 'seq') = (answer at: 'seq') ])
  value: 'request-scoped activities skip later entries from the same session'.
 prior := registry activitySummariesForCall: requestId before: ((recent at: 'items') first at: 'seq') limit: 1.
 verify value: (((prior at: 'items') first at: 'seq') = sequence)
  value: 'request-scoped paging retains the cursor for stored tool details'
] value.
[ | call current transport entries reasoning savedRevision migrated compacting compacted reopened |
 call := UUID new asString.
 registry beginCall: (Dictionary new at: 'id' put: call; at: 'clientKey' put: (roster at: 'clientKey');
  at: 'action' put: 'ask'; yourself).
 current := Dictionary new at: 'requestId' put: call; at: 'threadId' put: 'fixture-thread';
  at: 'turnId' put: 'activity-turn'; at: 'messages' put: OrderedDictionary new; yourself.
 transport := LMNativeCodexTransport new.
 transport instVarNamed: #registry put: registry; instVarNamed: #active put: current.
 entries := [ :store | (store activitySummariesForCall: call before: nil limit: 10) at: 'items' ].
 transport receive: (STONJSON fromString: '{"method":"item/started","params":{"threadId":"fixture-thread","turnId":"activity-turn","item":{"id":"thinking","type":"reasoning","summary":[],"content":["private reasoning"]}}}').
 reasoning := (entries value: registry) first.
 verify value: ((reasoning at: 'visible') = 1 and: [ (reasoning at: 'text') isEmpty and: [
  (reasoning at: 'status') = 'inProgress' ] ]) value: 'empty reasoning is visible while in progress'.
 transport receive: (STONJSON fromString: '{"method":"item/completed","params":{"threadId":"fixture-thread","turnId":"activity-turn","item":{"id":"thinking","type":"reasoning","summary":[],"content":["private reasoning"]}}}').
 verify value: (((entries value: registry) first at: 'status') = 'completed') value: 'an empty completed reasoning row retains its status'.
 verify value: ((((registry activityDetailAt: (reasoning at: 'seq')) at: 'data') includesKey: 'content') not)
  value: 'reasoning internals are not copied into activity storage'.
 registry database: [ :db |
  db execute: 'UPDATE loom_activities SET visible=0 WHERE seq=?' values: { reasoning at: 'seq' }.
  db execute: 'PRAGMA user_version=6' ].
 savedRevision := registry revision.
 registry upgradeActivityTracking.
 migrated := (registry activityChangesAfter: savedRevision from: nil session: 'Fixture-1' managedOnly: true) second first.
 verify value: ((migrated at: 'seq') = (reasoning at: 'seq') and: [ (migrated at: 'visible') = 1 ])
  value: 'schema upgrade reveals an old empty reasoning row at its original sequence'.
 transport receive: (STONJSON fromString: '{"method":"item/started","params":{"threadId":"fixture-thread","turnId":"activity-turn","item":{"id":"compaction","type":"contextCompaction"}}}').
 compacting := (entries value: registry) last.
 verify value: ((compacting at: 'status') = 'inProgress' and: [ (compacting at: 'visible') = 1 ])
  value: 'a compaction start is visible and in progress'.
 transport receive: (STONJSON fromString: '{"method":"item/completed","params":{"threadId":"fixture-thread","turnId":"activity-turn","item":{"id":"compaction","type":"contextCompaction"}}}').
 reopened := LMNativeSessionRegistry new initializeAt: base / 'registry'; yourself.
 compacted := (entries value: reopened) last.
 verify value: ((entries value: reopened) size = 2 and: [ (compacted at: 'seq') = (compacting at: 'seq') and: [
  (compacted at: 'status') = 'completed' ] ])
  value: 'the same compaction row shows completion after reopening the activity store'
] value.
[ | scope other client original feedback id log newScope displayClass transport textTurn evaluateTool |
 log := OrderedCollection new.
 newScope := [ LMBusinessScope new client: 'fixture' call: 'root' parent: nil
   events: [ :ignored :event | log add: event ]; threadId: 'fixture-thread'; yourself ].
 scope := newScope value. other := newScope value. original := Object new.
 client := LMCodexClient new clientKey: 'fixture'; yourself.
 displayClass := (Object << #LMBusinessDisplayFixture slots: #(client); package: 'Loom-Tests') install.
 displayClass compile: 'client: aClient client := aClient'.
 displayClass compile: 'printOn: stream stream nextPutAll: (client fixtureOpinion: ''display'')'.
 displayClass compile: 'stonOn: writer writer writeString: self printString'.
 [
  feedback := scope evaluate: [ :run | client requireThread: 'fixture-thread' during: [ client fixtureOpinion: original ] ].
  id := feedback at: 'requestId'.
  verify value: ((scope evaluate: [ :run | (run request: id) message arguments first == original ]) at: 'value')
   value: 'inspection retains live input'.
  verify value: (((other evaluate: [ :run | run answer: id with: nil ]) at: 'kind') = 'failed') value: 'different scope cannot answer'.
  verify value: (((scope evaluate: [ :run | scope assertCanReturnFrom: run ]) at: 'kind') = 'failed') value: 'pending outer result is protected'.
  verify value: (((scope evaluate: [ :run | run answer: id with: nil. Error signal: 'after staging' ]) at: 'kind') = 'failed')
   value: 'a failed answer computation leaves the question pending'.
  feedback := scope evaluate: [ :run | run answer: id with: original ].
  verify value: ((feedback at: 'valueClass') = 'Object' and: [ scope result == original ]) value: 'result retains identity'.
  verify value: (((scope evaluate: [ :run | run answer: id with: nil ]) at: 'kind') = 'failed') value: 'one answer per question'.
  verify value: (((scope evaluate: [ :run | nil ]) at: 'value') isNil) value: 'nil is a completed value'.
  verify value: (LMBusinessRun canUnderstand: #start:) not value: 'tool runs expose no explicit start'.
  scope evaluate: [ :run | original ].
  verify value: ((scope evaluate: [ :run | run result == original ]) at: 'value')
   value: 'the next evaluation can retrieve the original live result'.
  feedback := scope evaluate: [ :run | displayClass new client: client; yourself ].
  id := feedback at: 'requestId'.
  feedback := scope evaluate: [ :run | run answer: id with: 'serialized' ].
  verify value: ((feedback at: 'value') = 'serialized') value: 'serialization can call a session within the same execution'.
  transport := LMNativeCodexTransport new instVarNamed: #registry put: registry; yourself.
  textTurn := Dictionary new at: 'objectInvocation' put: false; at: 'businessScope' put: other; yourself.
  Processor activeProcess == LoomMailboxProcess ifTrue: [
   verify value: ([ transport evaluateTool: nil during: nil. false ] on: Error do: [ :error |
    error messageText = 'Run runtime_eval in a separate runtime Process' ])
    value: 'the mailbox rejects synchronous tool evaluation before starting a scope' ].
  evaluateTool := [ :source | | responses answer |
   responses := SharedQueue new.
   [ [ responses nextPut: { true. transport evaluateTool: (Dictionary new at: 'code' put: source; yourself) during: textTurn } ]
    on: Error do: [ :error | responses nextPut: { false. error messageText } ] ] fork.
   answer := responses next.
   answer first ifFalse: [ Error signal: answer second ].
   answer second ].
  feedback := evaluateTool value: '(LMCodexClient new clientKey: ''fixture''; yourself) fixtureOpinion: 20'.
  verify value: (feedback at: 'globalReminders') isEmpty value: 'same-turn subrequests receive the current reminder list'.
  id := feedback at: 'requestId'.
  feedback := evaluateTool value: ('loomRun answer: ''', id, ''' with: 22').
  verify value: ((feedback at: 'ok') and: [ (feedback at: 'value') = 22 ]) value: 'plain text turns can suspend and resume'.
  feedback := evaluateTool value: 'Dictionary new at: ''kind'' put: ''subrequest''; yourself'.
  verify value: ((feedback at: 'kind') = 'completed' and: [ ((feedback at: 'value') at: 'kind') = 'subrequest' ])
   value: 'user dictionaries cannot be mistaken for runtime events'.
  feedback := scope evaluate: [ :run | client fixtureOpinion: 1 ].
  scope evaluate: [ :run | client fixtureOpinion: 2 ].
  scope close.
  verify value: ((log count: [ :entry | (entry at: 'phase') = 'cancelled' ]) = 2) value: 'closing a turn accounts for suspended evaluations'.
  verify value: ((log count: [ :entry | (entry at: 'phase') = 'started' ]) =
    (log count: [ :entry | #('done' 'failed' 'cancelled') includes: (entry at: 'phase') ])) value: 'all evaluations have paired activity'
 ] ensure: [ scope close. other close ]
] value.
[ | history call tool runId checkpoint event read visible before run |
 history := LMNativeSessionRegistry new initializeAt: base / 'execution-history'; yourself.
 call := 'archived-call'. tool := 'checkpoint-tool'. runId := UUID new asString. checkpoint := UUID new asString.
 history acceptActivity: (STONJSON fromString: '{"method":"item/tool/call","params":{"callId":"checkpoint-tool","tool":"runtime_eval","arguments":{"code":"LMExecution checkpoint"}}}') call: call.
 history completeToolActivity: tool call: call result: (Dictionary new at: 'ok' put: true; at: 'executionId' put: runId; at: 'value' put: checkpoint; yourself).
 visible := [ history database: [ :db | db execute: 'SELECT seq FROM loom_activities WHERE visible=1 ORDER BY seq' ] ].
 before := visible value.
 event := Dictionary new at: 'type' put: 'loomActivity'; at: 'status' put: 'completed'; at: 'text' put: '';
  at: 'toolCallId' put: tool; at: 'executionId' put: runId; yourself.
 history database: [ :db |
  db execute: 'PRAGMA user_version=7'.
  #('started' 'done') with: #('2026-11-01T10:00:00Z' '2026-11-01T10:00:02Z') do: [ :phase :at |
   event at: 'phase' put: phase; at: 'at' put: at.
   db execute: 'INSERT INTO loom_activities(call_id,item_id,visible,data) VALUES(?,?,1,?)' values: {call. phase. STONJSON toString: event} ] ].
 history upgradeActivityTracking.
 read := [ history database: [ :db | history record: 'SELECT data FROM loom_activities WHERE item_id=?' values: {tool} on: db ] ].
 run := read value at: 'execution'.
 verify value: (visible value = before and: [ (run at: 'title') = '检查点已保存' and: [
  (run at: 'checkpointId') = checkpoint and: [ (run at: 'durationMs') = 2000 ] ] ]) value: 'migration folds the recorded checkpoint into the original tool row'.
 verify value: ((read value at: 'result') at: 'value') = checkpoint value: 'the original tool payload survives migration'.
 history upgradeActivityTracking.
 verify value: (visible value = before and: [ (read value at: 'execution') = run ]) value: 'reopening the migrated history is idempotent'
] value.
[ | history scope read waiting run |
 history := LMNativeSessionRegistry new initializeAt: base / 'execution-outcomes'; yourself.
 scope := LMBusinessScope new client: 'fixture' call: 'outcomes' parent: nil
  events: [ :call :fields | history recordBusinessEvent: fields call: call ]; yourself.
 read := [ :id | history database: [ :db | history record:
  'SELECT json_extract(data,''$.execution'') FROM loom_activities WHERE json_extract(data,''$.execution.id'')=? AND visible=1'
  values: {id} on: db ] ].
 [
  run := read value: ((scope evaluate: [ :job | Error signal: 'fixture error' ]) at: 'executionId').
  verify value: ((run at: 'status') = 'failed' and: [ (run at: 'summary') includesSubstring: 'fixture error' ]) value: 'a failed evaluation retains its error'.
  waiting := scope evaluate: [ :job | job ask: (Message selector: #review: arguments: {'核对回执'}) caller: thisContext through: job ].
  run := read value: (waiting at: 'executionId').
  verify value: ((run at: 'status') = 'pending' and: [ ((run at: 'questions') first at: 'question') = '核对回执' ]) value: 'a waiting execution retains its question'.
 ] ensure: [ scope close ].
 run := read value: (waiting at: 'executionId').
 verify value: ((run at: 'phase') = 'cancelled' and: [ (run at: 'summary') includesSubstring: 'review:' ]) value: 'a cancelled evaluation names the outstanding question'
] value.
[ | scope phases waiting reply joke inspection |
 phases := OrderedCollection new.
 scope := LMBusinessScope new client: 'default' call: 'joke-main-call' parent: nil
  events: [ :call :event | phases add: (event at: 'phase') ]; yourself.
 [
  waiting := scope evaluate: [ :run | LoomJoke runIn: run ].
  verify value: ((waiting at: 'kind') = 'subrequest' and: [ (waiting at: 'originExecutionId') = (waiting at: 'executionId') ])
   value: 'the joke program called from main asks main'.
  inspection := scope evaluate: [ :run | | question |
   question := run request: (waiting at: 'requestId').
   {question message selector asString. question message arguments first. question caller method = (LoomJoke class >> #runIn:)} ].
  verify value: (inspection at: 'value') = {'ask:'. '请讲一个笑话。'. true} value: 'the question points back to the joke program'.
  joke := '这是一条用于核对返回值的答复。'.
  reply := scope evaluate: [ :run | run answer: (waiting at: 'requestId') with: joke ].
  verify value: ((reply at: 'kind') = 'completed' and: [ (reply at: 'executionId') = (waiting at: 'executionId') and: [
   scope result == joke and: [ (phases occurrencesOf: 'subrequest') = 1 and: [ (phases occurrencesOf: 'answered') = 1 ] ] ] ])
   value: 'one answer resumes the original program and returns the same joke'
 ] ensure: [ scope close ]
] value.
[ | mainScope childScope mainEvents childEvents waiting childReply reply asked answered route joke |
 mainEvents := OrderedCollection new.
 childEvents := OrderedCollection new.
 mainScope := LMBusinessScope new client: 'default' call: 'joke-main-parent' parent: nil
  events: [ :call :event | mainEvents add: event ]; yourself.
 [
  waiting := mainScope evaluate: [ :main |
   childScope := LMBusinessScope new client: 'loom.session-check' call: 'joke-child' parent: main
    events: [ :call :event | childEvents add: event ]; yourself.
   childReply := childScope evaluate: [ :child | LoomJoke runIn: child ].
   childReply at: 'value' ].
  verify value: ((waiting at: 'kind') = 'subrequest' and: [
   (waiting at: 'originExecutionId') = (childEvents first at: 'executionId') ])
   value: 'the joke program in session-check yields its question to the waiting main execution'.
  asked := mainEvents detect: [ :event | (event at: 'phase') = 'subrequest' ].
  route := [ :event | { event at: 'clientKey'. event at: 'originClientKey'.
   event at: 'executionId'. event at: 'originExecutionId'. event at: 'requestId' } ].
  verify value: (route value: asked) = {'default'. 'loom.session-check'. waiting at: 'executionId'.
   waiting at: 'originExecutionId'. waiting at: 'requestId'}
   value: 'the child remains the question origin and main is the destination'.
  joke := '这条笑话由主会话答复。'.
  reply := mainScope evaluate: [ :main | main answer: (waiting at: 'requestId') with: joke ].
  answered := mainEvents detect: [ :event | (event at: 'phase') = 'answered' ].
  verify value: ((route value: answered) = (route value: asked) and: [ (answered at: 'answer') = joke ])
   value: 'main answers the same cross-session request'.
  verify value: ((childReply at: 'kind') = 'completed' and: [
   (childReply at: 'executionId') = (waiting at: 'originExecutionId') and: [
    (reply at: 'kind') = 'completed' and: [ (reply at: 'executionId') = (waiting at: 'executionId') and: [
     childScope result == joke and: [ mainScope result = joke ] ] ] ] ])
   value: 'the child program receives the original object and returns identical text to main'
 ] ensure: [ mainScope close. childScope ifNotNil: [ childScope close ] ]
] value.
[ | history client call archived rows display |
 history := LMNativeSessionRegistry new initializeAt: base / 'historical-activity-labels'; yourself.
 client := (history register: 'Old-labels') at: 'clientKey'. call := UUID new asString.
 history beginCall: (Dictionary new at: 'id' put: call; at: 'clientKey' put: client; at: 'action' put: 'ask';
  at: 'activityDescription' put: (Dictionary new at: 'summary' put: '2 个参数 · Dictionary, Array'; yourself); yourself).
 archived := STONJSON fromString: '{"type":"dynamicToolCall","status":"completed","execution":{"action":"读取资料","phase":"done","title":"读取资料 · 已完成","status":"completed"}}'.
 history database: [ :db | history putActivity: archived call: call item: 'old-run' on: db ].
 rows := history database: [ :db | history activitySummariesWhere: 'a.call_id=? ORDER BY a.seq' values: {call} on: db ].
 display := rows detect: [ :row | (row at: 'id') endsWith: '/old-run' ].
 verify value: ((display at: 'title') = '读取资料' and: [(display at: 'status') = 'completed'])
  value: 'historical run title and status are projected independently'.
 verify value: ((((history activityDetailAt: (display at: 'seq')) at: 'data') at: 'execution') at: 'title') = '读取资料'
  value: 'expanded run uses the same label as history'.
 verify value: (((rows detect: [ :row | (row at: 'phase') = 'callRequest' ]) at: 'text') = '2 个参数（Dictionary, Array）')
  value: 'historical generated argument summaries follow current formatting'.
 verify value: (LMCallQueueView displayArgumentSummary: '参考资料 · 原文') = '参考资料 · 原文'
  value: 'other content is preserved'
] value.
[ | history client call scope initial revision waiting pending reply visible selected rawIds reopened eventRows eventReader |
 history := LMNativeSessionRegistry new initializeAt: base / 'business-event-history'; yourself.
 client := (history register: 'Activity-events') at: 'clientKey'.
 call := UUID new asString.
 history beginCall: (Dictionary new at: 'id' put: call; at: 'clientKey' put: client;
  at: 'action' put: 'ask'; yourself).
 scope := LMBusinessScope new client: client call: call parent: nil
  events: [ :request :event | history recordBusinessEvent: event call: request ]; yourself.
 eventRows := [ :rows | rows select: [ :row |
  (row at: 'visible') = 1 and: [ (row at: 'type') = 'loomActivity' and: [
   #('subrequest' 'answered' 'done' 'failed' 'cancelled') includes: (row at: 'phase') ] ] ] ].
 [
  initial := scope evaluate: [ :run | 2 + 2 ].
  eventReader := LMActivityReader new registry: history; channel: 'overview'; yourself.
  eventReader pageOf: 20 session: 'Activity-events'.
  revision := history revision.
  waiting := scope evaluate: [ :run | | decision |
   decision := run ask: (Message selector: #review: arguments: { 'fixture event question' })
    caller: thisContext through: run.
   'fixture execution finished with ', decision ].
  pending := eventRows value: (history activityChangesAfter: revision from: nil session: 'Activity-events' managedOnly: true) second.
  verify value: (pending size = 1 and: [
   (pending first at: 'phase') = 'subrequest' and: [ (pending first at: 'visible') = 1 ] ])
   value: 'a new question appears as its own activity in the incremental feed'.
  verify value: (((eventRows value: ((eventReader pageOf: 20 session: 'Activity-events') at: 'items')) first at: 'id') = (pending first at: 'id'))
   value: 'the shared activity reader appends the question to a previously loaded page'.
  revision := history revision.
  reply := scope evaluate: [ :run | run answer: (waiting at: 'requestId') with: 'fixture event answer' ].
  verify value: ((reply at: 'kind') = 'completed') value: 'the original execution completes after answering'.
  selected := eventRows value: (history activityChangesAfter: revision from: (pending first at: 'seq')
   session: 'Activity-events' managedOnly: true) second.
  verify value: ((selected collect: [ :row | row at: 'phase' ]) asArray = #('answered' 'done') and: [
   selected allSatisfy: [ :row | (row at: 'visible') = 1 ] ])
   value: 'answer and business completion append two independent visible activities'.
 ] ensure: [ scope close ].
 visible := eventRows value: ((history activitySummariesBefore: nil limit: 20 session: 'Activity-events' managedOnly: true) at: 'items').
 verify value: ((visible collect: [ :row | row at: 'phase' ]) asArray = #('subrequest' 'answered' 'done'))
  value: 'the timeline keeps chronological business events and omits ordinary evaluation completions'.
 verify value: (visible allSatisfy: [ :row |
  (row at: 'executionId') = (waiting at: 'executionId') and: [
   (row at: 'executionId') ~= (initial at: 'executionId') and: [
    (row at: 'title') notEmpty and: [ (row at: 'text') notEmpty ] ] ] ])
  value: 'all event rows identify the original execution and have readable labels'.
 verify value: ((visible first at: 'requestId') = (waiting at: 'requestId') and: [
  (visible second at: 'requestId') = (waiting at: 'requestId') ])
  value: 'the question and answer retain the same request identifier'.
 rawIds := (visible collect: [ :row | { row at: 'id'. row at: 'seq' } ]) asArray.
 verify value: (rawIds asSet size = 3 and: [
  (visible first at: 'id') = (pending first at: 'id') ])
  value: 'each event owns a stable row identity and sequence number'.
 visible with: #('fixture event question' 'fixture event answer' 'fixture execution finished')
  do: [ :row :phrase | | details |
   details := (history activityDetailAt: (row at: 'seq')) at: 'data'.
   verify value: ((details at: 'text') includesSubstring: phrase)
    value: 'the stored activity detail contains its question, answer, or result' ].
 reopened := LMNativeSessionRegistry new initializeAt: base / 'business-event-history'; yourself.
 visible := eventRows value: ((reopened activitySummariesBefore: nil limit: 20 session: 'Activity-events' managedOnly: true) at: 'items').
 verify value: (((visible collect: [ :row | { row at: 'id'. row at: 'seq' } ]) asArray) = rawIds)
  value: 'the separate activity rows keep their identifiers and order after reopening'
] value.
[
 | store session callId append reader read items latest paused older token live |
 store := LMNativeSessionRegistry new initializeAt: base / 'dashboard-window'; yourself.
 session := store register: 'Dashboard-window'.
 callId := UUID new asString.
 store beginCall: (Dictionary new at: 'id' put: callId; at: 'action' put: 'ask';
  at: 'clientKey' put: (session at: 'clientKey'); yourself).
 append := [ :from :to |
  store database: [ :db | db transaction: [ from to: to do: [ :index |
   store putActivity: (Dictionary new at: 'type' put: 'loomActivity'; at: 'title' put: index asString;
    at: 'text' put: ''; at: 'status' put: 'completed'; at: 'at' put: store now; yourself)
    call: callId item: index asString on: db ] ] ] ].
 append value: 1 value: 180.
 reader := LMActivityDashboardReader new registry: store; yourself.
 read := [ :requestToken :follow | reader pageFor: 'Dashboard-window' request: requestToken following: follow ].
 items := [ :page | (page at: 'items') collect: [ :row | row at: 'title' ] ].
 latest := read value: nil value: true.
 verify value: ((items value: latest) = ((81 to: 180) collect: #asString) asArray and: [
  (latest at: 'older') and: [ (latest at: 'newer') not ] ]) value: 'a fresh dashboard loads only the latest hundred rows'.
 read value: nil value: false.
 append value: 181 value: 185.
 paused := read value: nil value: false.
 verify value: ((paused at: 'newer') and: [ (items value: paused) = (items value: latest) ])
  value: 'new activity leaves a paused dashboard window in place'.
 token := { #older. Object new }.
 older := read value: token value: false.
 verify value: ((items value: older) = ((31 to: 130) collect: #asString) asArray and: [
  (older at: 'request') == token and: [ (read value: token value: false) == older ] ])
  value: 'a single upward request replaces fifty rows and can be retried without shifting twice'.
 live := read value: nil value: true.
 verify value: ((items value: live) = ((86 to: 185) collect: #asString) asArray and: [ (live at: 'newer') not ])
  value: 'resuming live mode reads the latest bounded window'.
 append value: 186 value: 235.
 live := read value: nil value: true.
 verify value: ((items value: live) = ((136 to: 235) collect: #asString) asArray and: [
  ((store activitySummariesBefore: nil limit: 300 session: 'Dashboard-window' managedOnly: false) at: 'items') size = 235 ])
  value: 'live activity evicts old summaries from memory while the registry keeps all rows'
] value.
[
 | store session key call request current queued running progress latest finished nextCall |
 store := LMNativeSessionRegistry new initializeAt: base / 'web-overview'; yourself.
 session := store register: 'Overview-order'.
 key := session at: 'clientKey'.
 current := [ store database: [ :db |
  store record: 'SELECT json_object(''seq'',seq,''state'',state,''summary'',summary)
   FROM loom_web_overview WHERE session_id=?' values: { 'Overview-order' } on: db ] ].
 call := UUID new asString.
 request := Dictionary new at: 'id' put: call; at: 'action' put: 'ask'; at: 'clientKey' put: key; yourself.
 store queueWebOverview: request.
 queued := current value.
 store beginCall: request.
 running := current value.
 verify value: ((queued at: 'state') = 'queued' and: [ (running at: 'state') = 'running' and: [
  (running at: 'seq') > (queued at: 'seq') ] ]) value: 'overview sequences advance from queued to running'.
 store beginCreate: key request: call.
 store bind: 'overview-thread' key: key request: call.
 progress := STONJSON fromString: '{"method":"item/started","params":{"item":{"id":"first","type":"reasoning"}}}'.
 store acceptActivity: progress call: call.
 store acceptActivity: (STONJSON fromString: '{"method":"item/started","params":{"item":{"id":"second","type":"agentMessage","phase":"final_answer"}}}') call: call.
 latest := current value.
 store acceptActivity: progress call: call.
 verify value: (current value = latest) value: 'an old item start does not replace the latest overview activity'.
 store completeCall: call result: (Dictionary new at: 'ok' put: true; yourself).
 finished := current value.
 verify value: ((finished at: 'state') = 'idle' and: [ (finished at: 'seq') > (latest at: 'seq') ])
  value: 'completion advances the overview sequence'.
 nextCall := UUID new asString.
 store beginCall: (request copy at: 'id' put: nextCall; yourself).
 latest := current value.
 store acceptActivity: (STONJSON fromString: '{"method":"item/started","params":{"item":{"id":"late","type":"plan"}}}') call: call.
 verify value: (current value = latest) value: 'a late event for an older call cannot publish a new overview sequence'.
] value.
[ | store transport call current receive read states before releaseReply |
 store := LMNativeSessionRegistry new initializeAt: base / 'chat-wire-items'; yourself.
 store initializeDefault: 'wire-thread'.
 call := UUID new asString.
 store beginCall: (Dictionary new at: 'id' put: call; at: 'clientKey' put: 'default';
  at: 'action' put: 'ask'; at: 'prompt' put: 'original input'; yourself).
 current := Dictionary new at: 'requestId' put: call; at: 'threadId' put: 'wire-thread';
  at: 'turnId' put: 'wire-turn'; at: 'messages' put: OrderedDictionary new; yourself.
 transport := LMNativeCodexTransport new.
 transport instVarNamed: #registry put: store; instVarNamed: #active put: current.
 receive := [ :method :item | transport receive: (Dictionary new at: 'method' put: method;
  at: 'params' put: (Dictionary new at: 'threadId' put: 'wire-thread'; at: 'turnId' put: 'wire-turn';
   at: 'item' put: (STONJSON fromString: item); yourself); yourself) ].
 read := [ :item | store database: [ :db | store record: 'SELECT json_object(''data'',json(data),''visible'',visible,
   ''revision'',change_revision,''seq'',seq) FROM loom_activities WHERE call_id=? AND item_id=?'
   values: {call. item} on: db ] ].
 receive value: 'item/completed' value: '{"id":"partial","type":"agentMessage","phase":"partial_answer","text":"Partial reply"}'.
 verify value: ((read value: 'partial') at: 'visible') = 1 value: 'partial assistant replies are visible'.
 receive value: 'item/started' value: '{"id":"agent","type":"collabAgentToolCall","tool":"spawnAgent","prompt":"private"}'.
 before := read value: 'agent'.
 current at: 'steerPrompts' put: (Dictionary new at: 7 put: (Dictionary new at: 'text' put: 'actual steer'; yourself); yourself).
 transport instVarNamed: #pending put: (Dictionary new at: 7 put: nil; yourself).
 2 timesRepeat: [ transport receive: (STONJSON fromString: '{"id":7,"result":{"turnId":"wire-turn"}}') ].
 verify value: (store database: [ :db | (db execute: 'SELECT json_extract(data,''$.text'') FROM loom_activities
  WHERE call_id=? AND json_extract(data,''$.phase'')=''callSteer''' values: {call}) asArray = #('actual steer') ])
  value: 'a confirmed steer carries the exact text sent to the active turn'.
 current at: 'releasedAfterSilence' put: true.
 receive value: 'item/completed' value: '{"id":"agent","type":"collabAgentToolCall","status":"completed","tool":"spawnAgent"}'.
 states := read value: 'agent'.
 verify value: ((states at: 'seq') = (before at: 'seq') and: [ ((states at: 'data') at: 'status') = 'completed' and: [
  ((states at: 'data') includesKey: 'prompt') not ] ]) value: 'late tool completions update the same record after early return'.
 releaseReply := STONJSON fromString: '{"method":"turn/completed","params":{"threadId":"wire-thread","turn":{"id":"wire-turn","status":"completed","items":[{"id":"partial","type":"agentMessage","phase":"partial_answer","text":"Partial reply"},{"id":"snapshot-only","type":"futureTool","result":"private"},{"id":"sleep","type":"sleep","durationMs":3000},{"id":"agent","type":"collabAgentToolCall","status":"completed","tool":"spawnAgent"},{"id":"result","type":"agentMessage","phase":"final_answer","text":"Final reply"}]}}}'.
 transport receive: releaseReply.
 states := read value: 'snapshot-only'.
 verify value: (transport active isNil and: [ (states at: 'seq') < ((read value: 'result') at: 'seq') and: [
  ((states at: 'data') includesKey: 'result') not ] ]) value: 'terminal-only items retain their identity without copying unknown payloads'.
 verify value: (((states at: 'data') at: 'beforeSeq') = ((read value: 'agent') at: 'seq') and: [
   (((read value: 'sleep') at: 'data') at: 'beforeSeq') = ((read value: 'agent') at: 'seq') and: [
    ((states at: 'data') at: 'snapshotOrder') < (((read value: 'sleep') at: 'data') at: 'snapshotOrder') ] ])
  value: 'missing items keep their native order before a previously streamed item'.
 before := store revision.
 store acceptActivity: releaseReply call: call.
 verify value: store revision = before value: 'a repeated terminal snapshot preserves all row identities and positions'.
 before := store revision.
 store completeCall: call result: (Dictionary new at: 'ok' put: true; at: 'text' put: 'Final reply'; yourself).
 verify value: (((read value: 'web-call-request') at: 'revision') > before and: [
  ((read value: 'result') at: 'revision') > before ]) value: 'a receipt wakes readers of both the request and the final reply'.
] value.
[ | store transportClass transport queueId id key current rpc response request tool |
 store := LMNativeSessionRegistry new initializeAt: base / 'cancelled-calls'; yourself.
 transportClass := (LMNativeCodexTransport << #LMTransportCancellationFixture
  slots: #(writes); package: 'Loom-Tests') install.
 transportClass compile: 'writes ^ writes ifNil: [ writes := OrderedCollection new ]'.
 transportClass compile: 'send: message self writes add: message'.
 transport := transportClass new.
 transport instVarNamed: #registry put: store; instVarNamed: #serial put: 0.
 key := 'cancel-client'. id := UUID new asString. queueId := UUID new asString.
 request := Dictionary new at: 'clientKey' put: key; at: 'id' put: id; at: 'queueId' put: queueId;
  at: 'action' put: 'ask'; at: 'prompt' put: 'cancel fixture'; yourself.
 store beginCall: request.
 store recordCancellationOf: queueId request: id client: key.
 store := LMNativeSessionRegistry new initializeAt: base / 'cancelled-calls'; yourself.
 transport instVarNamed: #registry put: store.
 verify value: (store cancelledInvocation: queueId request: UUID new asString client: key)
  value: 'the original queue id remains cancelled across recovery attempts and a registry reopen'.
 verify value: (store cancelledInvocation: queueId request: id client: 'different-client') not
  value: 'a different client cannot use the cancellation'.
 verify value: ((store cancelledInvocation: UUID new asString request: id client: key) not and: [
  store cancelledInvocation: nil request: id client: key ])
  value: 'only legacy requests without queue ids fall back to the stored request id'.
 store recoverActivities.
 verify value: (store database: [ :db |
  (db execute: 'SELECT state FROM calls WHERE request_id=?' values: {id}) first = 'completed' and: [
  (db execute: 'SELECT json_extract(data,''$.status'') FROM loom_activities WHERE call_id=? AND item_id=''summary''' values: {id}) first = 'cancelled' ] ])
  value: 'interrupted delivery becomes a durable cancelled receipt and activity on restart'.
 response := transport ask: request settings: nil workspace: nil.
 verify value: ((response at: 'turnStatus') = 'cancelled' and: [ transport writes isEmpty and: [ transport active isNil ] ])
  value: 'a previously cancelled request can never issue turn/start after a restart'.
 current := Dictionary new at: 'queueId' put: queueId; at: 'requestId' put: id; at: 'clientKey' put: key;
  at: 'threadId' put: 'thread'; at: 'turnId' put: nil; at: 'startRpcId' put: 2;
  at: 'earlyTurnEvents' put: OrderedCollection new; yourself.
 transport registerTurn: current.
 transport instVarNamed: #pending put: (Dictionary new at: 2 put: nil; yourself).
 transport cancelInvocation: 'different-queue-id' request: id client: key.
 verify value: (current includesKey: 'cancelRequested') not value: 'a stale queue handle cannot cancel another turn'.
 transport cancelInvocation: queueId request: id client: key.
 verify value: (transport writes isEmpty and: [ current at: 'cancelRequested' ])
  value: 'the interrupt waits for the exact turn/start reply'.
 transport receive: (STONJSON fromString: '{"id":2,"result":{"turn":{"id":"turn"}}}').
 transport cancelInvocation: queueId request: id client: key.
 rpc := transport writes first.
 verify value: (transport writes size = 1 and: [ (rpc at: 'method') = 'turn/interrupt' and: [
  (rpc at: 'params') = (STONJSON fromString: '{"threadId":"thread","turnId":"turn"}') ] ])
  value: 'a cancel during turn/start sends one interrupt for the exact acknowledged turn'.
 tool := STONJSON fromString: '{"threadId":"thread","turnId":"turn","tool":"runtime_eval"}'.
 verify value: (transport permitsTool: tool during: current) not value: 'a cancelled turn cannot execute a late tool'.
 transport receive: (STONJSON fromString: '{"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"older-turn","status":"interrupted"}}}').
 verify value: (transport active == current) value: 'an unrelated terminal event cannot release the current turn'.
 transport receive: (STONJSON fromString: '{"method":"turn/completed","params":{"threadId":"thread","turn":{"id":"turn","status":"interrupted"}}}').
 verify value: transport active isNil value: 'the cancelled turn releases its physical slot after its own terminal event'.
] value.
'GT Codex contract passed'
