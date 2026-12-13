"Durable Loom sessions and calls, shared with earlier versions of the runtime."
| registry |
registry := (Object << #LMNativeSessionRegistry slots: #(#directory #mutex #revision); package: 'Loom-Codex') install.
registry compile: 'initializeAt: path
 | marker exists id data |
directory := path.
directory ensureCreateDirectory.
mutex := Mutex new.
revision := 0.
marker := directory / ''registry.json''.
exists := self databaseFile exists.
(marker exists and: [ exists not ]) ifTrue: [ self error: ''Session registry is missing; refusing to create replacement conversations'' ].
self database: [ :db |
 db execute: ''PRAGMA journal_mode=WAL''.
 db transaction: [
  self upgrade: db create: exists not.
  self seedWebOverviewOn: db running: #() ].
 revision := (db execute: ''SELECT COALESCE(MAX(change_revision),0) FROM loom_activities'') first asInteger.
 id := (db execute: ''SELECT value FROM meta WHERE key=''''installation_id'''''') first.
 db execute: ''SELECT client_key FROM bindings LIMIT 1'' ].
marker exists ifTrue: [
 data := STONJSON fromString: marker contents.
 (data at: ''installationId'') = id ifFalse: [ self error: ''Session registry identity mismatch'' ]
] ifFalse: [
 LMPlatformTools writeJSON: (Dictionary new at: ''version'' put: 1; at: ''installationId'' put: id; yourself) to: marker ]'.
registry compile: 'databaseFile
 "For custom read-only activity queries. loom_activities.call_id joins calls.request_id. A recovery call keeps the first request id in request_json under originalRequestId. The activity payload is in loom_activities.data as JSON."
 ^ directory / ''sessions.sqlite'''.
registry compile: 'database: block
 ^ mutex critical: [
 LMExecution nativeStateCritical: [ LMSqliteDatabase new during: block on: self databaseFile ] ]'.
registry compile: 'remindersAt: key on: db
 | saved |
 saved := self one: ''SELECT value FROM meta WHERE key=?'' values: {key} on: db.
 ^ saved ifNil: [ Dictionary new at: ''revision'' put: 0; at: ''items'' put: #(); yourself ]
  ifNotNil: [ STONJSON fromString: saved ]'.
registry compile: 'globalRemindersOn: db
 ^ self remindersAt: ''global-reminders'' on: db'.
registry compile: 'globalReminders
 ^ self database: [ :db | self globalRemindersOn: db ]'.
registry compile: 'saveGlobalReminders: items revision: revision
 ^ self saveReminders: items at: ''global-reminders'' revision: revision'.
registry compile: 'saveReminders: items at: key revision: revision
 "Compare and replace in one transaction. A stale editor must review the current list."
 ^ self database: [ :db | db transaction: [
  | current next |
  current := self remindersAt: key on: db.
  (current at: ''items'') asArray = items asArray ifTrue: [ current ] ifFalse: [
   (current at: ''revision'') = revision ifFalse: [ nil ] ifTrue: [
    next := Dictionary new at: ''revision'' put: revision + 1; at: ''items'' put: items; yourself.
    db execute: ''INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)''
     values: { key. STONJSON toString: next }.
    next ] ] ] ]'.
registry compile: 'projectRegistry
 "The Codex host may start before the project registry is installed."
 ^ Smalltalk globals at: #LoomProjects ifAbsent: [ nil ]'.
registry compile: 'projectRemindersFor: projectId
 | project |
 project := self projectRegistry ifNotNil: [ :projects | projects projectAt: projectId ].
 project ifNil: [ ^ nil ].
 ^ self database: [ :db | self remindersAt: ''project-reminders:'', project id on: db ]'.
registry compile: 'saveProjectReminders: items for: projectId revision: revision
 | project |
 project := self projectRegistry ifNotNil: [ :projects | projects projectAt: projectId ].
 project ifNil: [ ^ nil ].
 ^ self saveReminders: items at: ''project-reminders:'', project id revision: revision'.
registry compile: 'remindersForClient: key
 "Look up the named recipient afresh, independently of the thread or message classification."
 | sessionId projects |
 sessionId := key ifNotNil: [ self sessionIdFor: key ].
 projects := sessionId ifNil: [ #() ] ifNotNil: [
  self projectRegistry ifNil: [ #() ] ifNotNil: [ :catalog | catalog projectsForSession: sessionId ] ].
 ^ self database: [ :db |
  | result global groups |
  result := Dictionary new.
  global := self globalRemindersOn: db.
  (global at: ''revision'') > 0 ifTrue: [ result at: ''globalReminders'' put: (global at: ''items'') ].
  groups := OrderedCollection new.
  projects do: [ :project | | saved |
   saved := self remindersAt: ''project-reminders:'', project id on: db.
   (saved at: ''revision'') > 0 ifTrue: [
    groups add: (Dictionary new at: ''projectId'' put: project id; at: ''projectName'' put: project name;
     at: ''items'' put: (saved at: ''items''); yourself) ] ].
  groups ifNotEmpty: [ result at: ''projectReminders'' put: groups asArray ].
  result ]'.
registry compile: 'turnParamsWithGlobalReminders: params
 ^ self turnParams: params withRemindersFor: nil'.
registry compile: 'turnParams: params withRemindersFor: key
 | snapshot input append |
 snapshot := self remindersForClient: key.
 snapshot ifEmpty: [ ^ params ].
 input := OrderedCollection withAll: (params at: ''input'').
 "STONJSON rejects shared references. Give each reminder block its own empty array."
 append := [ :title :items | input add: (Dictionary new at: ''type'' put: ''text'';
  at: ''text'' put: (title, String lf, (STONJSON toString: items)); at: ''text_elements'' put: Array new; yourself) ].
 snapshot at: ''globalReminders'' ifPresent: [ :items |
  append value: ''Business 中用户保存的全局提醒，以当前列表为准。'' value: items ].
 snapshot at: ''projectReminders'' ifPresent: [ :groups |
  append value: ''Business 中用户保存的项目提醒。只在处理对应项目时采用，以本次列表为准。'' value: groups ].
 ^ params copy at: ''input'' put: input asArray; yourself'.
registry compile: 'upgrade: db create: create
 | version |
create ifTrue: [
 #(''CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)''
   ''CREATE TABLE bindings(client_key TEXT PRIMARY KEY,generation INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN (''''unbound'''',''''creating'''',''''bound'''')),thread_id TEXT,request_id TEXT,updated_at TEXT NOT NULL)''
   ''CREATE TABLE events(id INTEGER PRIMARY KEY,client_key TEXT NOT NULL,event TEXT NOT NULL,generation INTEGER NOT NULL,thread_id TEXT,request_id TEXT,created_at TEXT NOT NULL)''
   ''PRAGMA user_version=1'') do: [ :sql | db execute: sql ].
 db execute: ''INSERT INTO meta VALUES (?,?)'' values: {''installation_id''. UUID new asString} ].
version := (db execute: ''PRAGMA user_version'') first asNumber.
(#(1 2 3 4 5 6 7 8 9 10 11 12 13) includes: version) ifFalse: [ self error: ''Invalid session registry schema; recovery is required'' ].
version < 2 ifTrue: [
 db execute: ''CREATE TABLE calls(request_id TEXT PRIMARY KEY,state TEXT NOT NULL,request_json TEXT NOT NULL,result_json TEXT)'' ].
version < 3 ifTrue: [
 db execute: ''CREATE TABLE loom_sessions(id TEXT PRIMARY KEY,client_key TEXT NOT NULL UNIQUE REFERENCES bindings(client_key),created_at TEXT NOT NULL)''.
 db execute: ''INSERT INTO loom_sessions(id,client_key,created_at) SELECT ''''conversation'''',client_key,COALESCE((SELECT created_at FROM events WHERE client_key=''''default'''' AND event=''''initialize'''' ORDER BY id LIMIT 1),updated_at) FROM bindings WHERE client_key=''''default'''''' ].
version < 4 ifTrue: [
 db execute: ''UPDATE loom_sessions SET id=''''main'''' WHERE id=''''conversation'''' AND client_key=''''default''''''.
 db execute: ''PRAGMA user_version=4'' ].
self ensureWebSessionOverviewIndexOn: db.
db execute: ''CREATE TABLE IF NOT EXISTS loom_activities(seq INTEGER PRIMARY KEY,call_id TEXT NOT NULL,item_id TEXT NOT NULL,visible INTEGER NOT NULL CHECK(visible IN (0,1)),data TEXT NOT NULL,UNIQUE(call_id,item_id))''.
db execute: ''CREATE INDEX IF NOT EXISTS loom_activity_visible ON loom_activities(seq) WHERE visible=1''.
version < 5 ifTrue: [
 db execute: ''ALTER TABLE loom_activities ADD COLUMN change_revision INTEGER NOT NULL DEFAULT 0''.
 db execute: ''CREATE INDEX loom_activity_revision ON loom_activities(change_revision)''.
 db execute: ''PRAGMA user_version=5'' ].
version < 6 ifTrue: [
 | next |
 next := (db execute: ''SELECT COALESCE(MAX(change_revision),0) FROM loom_activities'') first asInteger + 1.
 db execute: ''UPDATE loom_activities SET visible=1,change_revision=? WHERE visible=0
  AND json_extract(data,''''$.type'''')=''''agentMessage'''' AND json_extract(data,''''$.phase'''')=''''final_answer''''
  AND length(json_extract(data,''''$.text'''')) > 0'' values: { next }.
 db execute: ''PRAGMA user_version=6'' ].
version < 7 ifTrue: [
 | next |
 next := (db execute: ''SELECT COALESCE(MAX(change_revision),0) FROM loom_activities'') first asInteger + 1.
 db execute: ''UPDATE loom_activities SET visible=1,change_revision=? WHERE visible=0
  AND json_extract(data,''''$.type'''')=''''reasoning'''''' values: { next }.
 db execute: ''PRAGMA user_version=7'' ].
version < 8 ifTrue: [
 self upgradeExecutionActivitiesOn: db.
 db execute: ''PRAGMA user_version=8'' ].
version < 9 ifTrue: [
 db execute: ''CREATE TABLE IF NOT EXISTS thread_settings(thread_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL)''.
 db execute: ''PRAGMA user_version=9'' ].
version < 10 ifTrue: [
 ((db execute: ''SELECT name FROM pragma_table_info(''''loom_sessions'''')'') includes: ''description'') ifFalse: [
  db execute: ''ALTER TABLE loom_sessions ADD COLUMN description TEXT'' ].
 db execute: ''PRAGMA user_version=10'' ].
version < 11 ifTrue: [
 db execute: ''CREATE TABLE IF NOT EXISTS session_messages(
  first_session_id TEXT NOT NULL, second_session_id TEXT NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(first_session_id,second_session_id,sequence))''.
 db execute: ''PRAGMA user_version=11'' ].
version < 12 ifTrue: [
 self ensureInvocationCancellationsOn: db.
 db execute: ''PRAGMA user_version=12'' ].
version < 13 ifTrue: [
 db execute: ''CREATE TABLE IF NOT EXISTS session_settings(session_id TEXT PRIMARY KEY REFERENCES loom_sessions(id), settings_json TEXT NOT NULL)''.
 db execute: ''INSERT OR IGNORE INTO session_settings(session_id,settings_json)
  SELECT s.id,t.settings_json FROM loom_sessions s JOIN bindings b USING(client_key)
  JOIN thread_settings t ON t.thread_id=b.thread_id WHERE b.state=''''bound''''''.
 db execute: ''PRAGMA user_version=13'' ].
 self ensureWebOverviewOn: db'.
registry compile: 'ensureInvocationCancellationsOn: db
 db execute: ''CREATE TABLE IF NOT EXISTS invocation_cancellations(
  queue_id TEXT PRIMARY KEY, client_key TEXT NOT NULL, request_id TEXT, created_at TEXT NOT NULL)''.
 db execute: ''CREATE INDEX IF NOT EXISTS loom_cancelled_request ON invocation_cancellations(request_id) WHERE request_id IS NOT NULL'''.
registry compile: 'recordCancellationOf: queueId request: id client: key
 self database: [ :db |
  db execute: ''INSERT OR IGNORE INTO invocation_cancellations(queue_id,client_key,request_id,created_at) VALUES(?,?,?,?)''
   values: {queueId. key. id. self now} ]'.
registry compile: 'cancelledInvocation: queueId request: id client: key
 ^ self database: [ :db | self cancelledInvocation: queueId request: id client: key on: db ]'.
registry compile: 'cancelledInvocation: queueId request: id client: key on: db
 queueId ifNotNil: [ ^ (db execute: ''SELECT 1 FROM invocation_cancellations WHERE queue_id=? AND client_key=?''
  values: {queueId. key}) notEmpty ].
 ^ id notNil and: [ (db execute: ''SELECT 1 FROM invocation_cancellations WHERE request_id=? AND client_key=? LIMIT 1''
  values: {id. key}) notEmpty ]'.
registry compile: 'cancelledReceiptFor: id
 ^ Dictionary new at: ''ok'' put: false; at: ''id'' put: id;
  at: ''turnStatus'' put: ''cancelled''; at: ''error'' put: ''调用已取消''; yourself'.
registry compile: 'ensureWebSessionOverviewIndexOn: db
 db execute: ''CREATE INDEX IF NOT EXISTS loom_calls_by_client
  ON calls(CAST(json_extract(request_json,''''$.clientKey'''') AS TEXT))'''.
registry compile: 'ensureWebOverviewOn: db
 | migrate |
 db execute: ''CREATE TABLE IF NOT EXISTS loom_web_overview(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL, summary TEXT)''.
 db execute: ''CREATE TABLE IF NOT EXISTS loom_web_recent(
  session_id TEXT NOT NULL,seq INTEGER NOT NULL,summary TEXT NOT NULL,PRIMARY KEY(session_id,seq)) WITHOUT ROWID''.
 migrate := (db execute: ''SELECT name FROM pragma_table_info(''''loom_web_overview'''')'') includes: ''kind''.
 migrate := migrate not.
 migrate ifTrue: [
  db execute: ''DROP TRIGGER IF EXISTS loom_web_recent_after_insert''.
  db execute: ''ALTER TABLE loom_web_overview ADD COLUMN kind TEXT NOT NULL DEFAULT ''''status''''''.
  db execute: ''ALTER TABLE loom_web_overview ADD COLUMN tool TEXT''.
  db execute: ''ALTER TABLE loom_web_overview ADD COLUMN activity_seq INTEGER''.
  db execute: ''ALTER TABLE loom_web_recent ADD COLUMN kind TEXT NOT NULL DEFAULT ''''status''''''.
  db execute: ''ALTER TABLE loom_web_recent ADD COLUMN tool TEXT'' ].
 db execute: ''CREATE TABLE IF NOT EXISTS loom_web_model_options(
  id INTEGER PRIMARY KEY CHECK(id=1),defaults TEXT NOT NULL,labels TEXT NOT NULL)''.
 db execute: ''CREATE TRIGGER IF NOT EXISTS loom_web_recent_after_insert AFTER INSERT ON loom_web_overview
  WHEN NEW.summary IS NOT NULL AND NEW.activity_seq IS NULL BEGIN
   INSERT INTO loom_web_recent(session_id,seq,summary,kind,tool) VALUES(NEW.session_id,NEW.seq,NEW.summary,NEW.kind,NEW.tool);
   DELETE FROM loom_web_recent WHERE session_id=NEW.session_id AND seq<=(
    SELECT seq FROM loom_web_recent WHERE session_id=NEW.session_id ORDER BY seq DESC LIMIT 1 OFFSET 3);
  END''.
 db execute: ''INSERT OR IGNORE INTO loom_web_recent(session_id,seq,summary,kind,tool)
  SELECT session_id,seq,summary,kind,tool FROM loom_web_overview WHERE summary IS NOT NULL AND activity_seq IS NULL''.
 db execute: ''DELETE FROM loom_web_overview
  WHERE session_id NOT IN (SELECT id FROM loom_sessions)''.
 db execute: ''DELETE FROM loom_web_recent WHERE session_id NOT IN (SELECT id FROM loom_sessions)''.
 self ensureWebActivityIndexOn: db.
 migrate ifTrue: [ self seedRecentWebActivitiesOn: db ]'.
registry compile: 'activityOwnerClientKey
 ^ ''COALESCE(json_extract(c.request_json,''''$.clientKey''''),
  (SELECT e.client_key FROM events e WHERE e.event=''''explicit-new-conversation''''
   AND (e.request_id=a.call_id OR ''''legacy-switch-''''||e.id=a.call_id) ORDER BY e.id LIMIT 1),
  (SELECT e.client_key FROM events e WHERE e.event IN (''''initialize'''',''''bound'''')
   AND e.thread_id=json_extract(c.result_json,''''$.threadId'''') ORDER BY e.id LIMIT 1))'''.
registry compile: 'ensureWebActivityIndexOn: db
 | source |
 (self one: ''SELECT 1 FROM sqlite_schema WHERE name=''''loom_web_activity_owner_insert'''''' values: #() on: db)
  ifNotNil: [ ^ self ].
 source := '' FROM loom_activities a LEFT JOIN calls c ON c.request_id=a.call_id''.
 db execute: ''CREATE TABLE IF NOT EXISTS loom_web_activity_owner(
  client_key TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(client_key,seq)) WITHOUT ROWID''.
 db execute: ''CREATE INDEX IF NOT EXISTS loom_activity_web_origin ON loom_activities(
  json_extract(data,''''$.originClientKey''''),seq) WHERE visible=0''.
 db execute: ''INSERT OR IGNORE INTO loom_web_activity_owner SELECT '', self activityOwnerClientKey, '',a.seq'', source.
 db execute: ''CREATE TRIGGER loom_web_activity_owner_insert AFTER INSERT ON loom_activities BEGIN
  INSERT OR IGNORE INTO loom_web_activity_owner SELECT '', self activityOwnerClientKey, '',a.seq'', source,
  '' WHERE a.seq=NEW.seq; END'''.
registry compile: 'seedRecentWebActivitiesOn: db
 "Give existing inactive cards a recent history too. The overview readers observe only the committed snapshot."
 (db execute: ''SELECT json_object(''''id'''',s.id,''''key'''',s.client_key,''''state'''',o.state,''''last'''',o.summary)
  FROM loom_sessions s JOIN loom_web_overview o ON o.session_id=s.id WHERE o.summary IS NOT NULL'') do: [ :line |
  | session events summaries latest lastKind lastTool write |
  session := STONJSON fromString: line. latest := session at: ''last''.
  lastKind := self overviewStateKindFor: latest.
  events := db execute: ''SELECT json_object(''''type'''',json_extract(a.data,''''$.type''''),
   ''''phase'''',json_extract(a.data,''''$.phase''''),''''tool'''',json_extract(a.data,''''$.tool''''),
   ''''text'''',CASE WHEN json_extract(a.data,''''$.phase'''')=''''commentary'''' THEN substr(json_extract(a.data,''''$.text''''),1,160) ELSE '''''''' END)
   FROM loom_web_activity_owner o CROSS JOIN loom_activities a ON a.seq=o.seq
   WHERE o.client_key=? AND a.visible=1 ORDER BY o.seq DESC LIMIT 8'' values: {session at: ''key''}.
  summaries := OrderedCollection new.
  events reverseDo: [ :event | | row |
   row := STONJSON fromString: event.
   (self webOverviewSummaryFor: row) ifNotNil: [ :brief | | entry |
    entry := {brief. self webActivityKindFor: row. self webToolFor: row}.
    brief = latest ifTrue: [ lastKind := entry second. lastTool := entry third ]
     ifFalse: [ (summaries isEmpty or: [ summaries last ~= entry ]) ifTrue: [ summaries add: entry ] ] ] ].
  write := [ :entry | self writeWebOverview: (session at: ''id'') state: (session at: ''state'')
   summary: entry first kind: entry second tool: entry third on: db ].
  (summaries last: (2 min: summaries size)) do: write.
  write value: {latest. lastKind. lastTool} ]'.
registry compile: 'prepareWebOverviewForRunning: requests
 self database: [ :db | db transaction: [
  self ensureWebOverviewOn: db.
  self seedWebOverviewOn: db running: requests ] ]'.
registry compile: 'writeWebOverview: id state: state summary: summary on: db
 self writeWebOverview: id state: state summary: summary kind: (self overviewStateKindFor: summary) tool: nil on: db'.
registry compile: 'overviewStateKindFor: summary
 (#(''处理完成'' ''已交回结果'') includes: summary) ifTrue: [ ^ ''response'' ].
 (#(''处理未完成'' ''处理已中断'' ''等待恢复'') includes: summary) ifTrue: [ ^ ''error'' ].
 ^ ''status'''.
registry compile: 'writeWebOverview: id state: state summary: summary kind: kind tool: tool on: db
 db execute: ''INSERT OR REPLACE INTO loom_web_overview(session_id,state,summary,kind,tool)
  SELECT ?,?,?,?,? WHERE NOT EXISTS (
   SELECT 1 FROM loom_web_overview WHERE session_id=? AND state=? AND summary IS ? AND kind=? AND tool IS ?)''
  values: {id. state. summary. kind. tool. id. state. summary. kind. tool}'.
registry compile: 'touchWebOverviewWhere: predicate values: values on: db
 "Publish a new SSE cursor, keeping the most recent real activity unchanged."
 db execute: ''INSERT OR REPLACE INTO loom_web_overview(session_id,state,summary,kind,tool,activity_seq)
  SELECT session_id,state,summary,kind,tool,COALESCE(activity_seq,seq) FROM loom_web_overview WHERE '', predicate
  values: values'.
registry compile: 'saveWebModelOptions: options
 | labels defaults |
 labels := Dictionary new.
 (options at: ''models'') do: [ :model | labels at: (model at: ''id'') put: (model at: ''label'') ].
 defaults := options at: ''current''.
 self database: [ :db | db transaction: [ | previous |
  previous := self record: ''SELECT json_object(''''defaults'''',json(defaults),''''labels'''',json(labels))
   FROM loom_web_model_options WHERE id=1'' values: #() on: db.
  (previous isNil or: [ (previous at: ''defaults'') ~= defaults or: [ (previous at: ''labels'') ~= labels ] ]) ifTrue: [
   db execute: ''INSERT OR REPLACE INTO loom_web_model_options VALUES(1,?,?)'' values:
    {STONJSON toString: defaults. STONJSON toString: labels}.
   self touchWebOverviewWhere: ''1'' values: #() on: db ] ] ]'.
registry compile: 'webOverviewLatestCallFor: key
 ^ ''SELECT recent.rowid FROM calls recent
  WHERE CAST(json_extract(recent.request_json,''''$.clientKey'''') AS TEXT)='', key,
  '' ORDER BY recent.rowid DESC LIMIT 1'''.
registry compile: 'webOverviewBaseStateFor: bindingState
 ^ bindingState = ''bound'' ifTrue: [ ''idle'' ] ifFalse: [ ''unbound'' ]'.
registry compile: 'webOverviewTerminalSummary: result
 (result at: ''needsRecovery'' ifAbsent: [ false ]) ifTrue: [ ^ ''等待恢复'' ].
 (result at: ''partialFailure'' ifAbsent: [ false ]) ifTrue: [ ^ ''已交回结果'' ].
 (result at: ''ok'' ifAbsent: [ false ]) ifTrue: [ ^ ''处理完成'' ].
 (result at: ''turnStatus'' ifAbsent: [ nil ]) = ''cancelled'' ifTrue: [ ^ ''调用已取消'' ].
 (result at: ''turnStatus'' ifAbsent: [ nil ]) = ''interrupted'' ifTrue: [ ^ ''处理已中断'' ].
 ^ ''处理未完成'''.
registry compile: 'seedWebOverviewOn: db running: requests
 | rows |
 rows := db execute: ''SELECT json_object(
  ''''id'''',s.id,''''binding'''',b.state,''''requestId'''',c.request_id,''''callState'''',c.state,
  ''''action'''',json_extract(c.request_json,''''$.action''''),
  ''''ok'''',json_extract(c.result_json,''''$.ok''''),
  ''''needsRecovery'''',json_extract(c.result_json,''''$.needsRecovery''''),
  ''''partialFailure'''',json_extract(c.result_json,''''$.partialFailure''''),
  ''''turnStatus'''',json_extract(c.result_json,''''$.turnStatus''''))
 FROM loom_sessions s JOIN bindings b ON b.client_key=s.client_key
 LEFT JOIN calls c ON c.rowid=('', (self webOverviewLatestCallFor: ''s.client_key''), '')
 ORDER BY s.id''.
 rows do: [ :line |
  | row state summary |
  row := STONJSON fromString: line.
  state := self webOverviewBaseStateFor: (row at: ''binding'').
  (row at: ''requestId'') ifNotNil: [ :requestId |
   summary := (row at: ''action'') = ''newConversation''
    ifTrue: [ ''已重置模型上下文'' ]
    ifFalse: [ (row at: ''callState'') = ''started''
     ifTrue: [
      (requests includes: requestId)
       ifTrue: [ state := ''running''. ''正在处理消息'' ]
       ifFalse: [ ''处理未完成'' ] ]
     ifFalse: [
      self webOverviewTerminalSummary: (Dictionary new
       at: ''ok'' put: (row at: ''ok'') = 1;
       at: ''partialFailure'' put: (row at: ''partialFailure'') = 1;
       at: ''needsRecovery'' put: (row at: ''needsRecovery'') = 1;
       at: ''turnStatus'' put: (row at: ''turnStatus''); yourself) ] ] ].
  self writeWebOverview: (row at: ''id'') state: state summary: summary on: db ]'.
registry compile: 'webOverviewSessionForCall: id state: callState on: db
 ^ self record: ''SELECT json_object(''''id'''',s.id,''''binding'''',b.state)
  FROM calls c JOIN loom_sessions s ON s.client_key=CAST(json_extract(c.request_json,''''$.clientKey'''') AS TEXT)
  JOIN bindings b ON b.client_key=s.client_key
  WHERE c.request_id=? AND c.state=? AND c.rowid=('',
  (self webOverviewLatestCallFor: ''s.client_key''), '')'' values: { id. callState } on: db'.
registry compile: 'queueWebOverview: request
 | id key |
 id := request at: ''id''.
 key := request at: ''clientKey''.
 self database: [ :db | db transaction: [
  (self one: ''SELECT s.id FROM loom_sessions s
   WHERE s.client_key=? AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.request_id=?)
   AND NOT EXISTS (SELECT 1 FROM loom_web_overview o WHERE o.session_id=s.id AND o.state=''''running'''')''
   values: { key. id } on: db) ifNotNil: [ :sessionId |
    self writeWebOverview: sessionId state: ''queued'' summary: ''等待处理'' on: db ] ] ]'.
registry compile: 'beginWebOverview: request on: db
 | summary description row prompt |
 description := request at: ''activityDescription'' ifAbsent: [ Dictionary new ].
 summary := description at: ''title'' ifAbsent: [ (request includesKey: ''originalRequestId'')
  ifTrue: [ ''正在恢复任务'' ] ifFalse: [ ''收到 Loom 调用'' ] ].
 (request at: ''action'' ifAbsent: [ nil ]) = ''ask'' ifTrue: [
  prompt := description at: ''summary'' ifAbsent: [
   (request at: ''objectInvocation'' ifAbsent: [ false ])
    ifTrue: [ '''' ] ifFalse: [ ''文本提问，共 '', (request at: ''prompt'' ifAbsent: [ '''' ]) size asString, '' 字符'' ] ].
  row := Dictionary new at: ''type'' put: ''loomActivity''; at: ''phase'' put: ''callRequest'';
   at: ''title'' put: summary; at: ''text'' put: prompt; at: ''status'' put: ''completed'';
   at: ''at'' put: self now; yourself.
  description at: ''selector'' ifPresent: [ :name | row at: ''selector'' put: name ].
  self putActivity: row call: (request at: ''id'') item: ''web-call-request'' on: db ].
 self updateRunningWebOverview: (request at: ''id'') summary: summary kind: ''request'' tool: nil on: db'.
registry compile: 'updateRunningWebOverview: call summary: summary on: db
 self updateRunningWebOverview: call summary: summary kind: ''status'' tool: nil on: db'.
registry compile: 'updateRunningWebOverview: call summary: summary kind: kind tool: tool on: db
 (self webOverviewSessionForCall: call state: ''started'' on: db) ifNotNil: [ :session |
  self writeWebOverview: (session at: ''id'') state: ''running'' summary: summary kind: kind tool: tool on: db ]'.
registry compile: 'completeWebOverview: id result: result on: db
 (self webOverviewSessionForCall: id state: ''completed'' on: db) ifNotNil: [ :session |
  self writeWebOverview: (session at: ''id'')
   state: (self webOverviewBaseStateFor: (session at: ''binding''))
   summary: (self webOverviewTerminalSummary: result) on: db ]'.
registry compile: 'webOverviewSummaryFor: row
 | summary |
 summary := (row at: ''type'') caseOf: {
  [ ''reasoning'' ] -> [ ''正在思考'' ].
  [ ''agentMessage'' ] -> [ (row at: ''phase'' ifAbsent: [ nil ]) = ''commentary''
   ifTrue: [ (row at: ''text'') trimBoth lines ifEmpty: [ nil ] ifNotEmpty: [ :lines | lines first ] ]
   ifFalse: [ ''正在整理回复'' ] ].
  [ ''plan'' ] -> [ ''正在规划'' ].
  [ ''dynamicToolCall'' ] -> [ ''调用工具 '', ((row at: ''tool'' ifAbsent: [ '''' ]) ifNil: [ '''' ]) ].
  [ ''mcpToolCall'' ] -> [ ''调用工具 '', ((row at: ''tool'' ifAbsent: [ '''' ]) ifNil: [ '''' ]) ].
  [ ''commandExecution'' ] -> [ ''正在运行命令'' ].
  [ ''fileChange'' ] -> [ ''正在更新文件'' ].
  [ ''webSearch'' ] -> [ ''正在检索资料'' ].
  [ ''contextCompaction'' ] -> [ ''正在整理上下文'' ] }
  otherwise: [ nil ].
 ^ summary ifNotNil: [ summary trimRight truncateTo: 160 ]'.
registry compile: 'webToolFor: row
 | name |
 name := row at: ''tool'' ifAbsent: [ nil ].
 ^ (name isString and: [ name isNotEmpty ]) ifTrue: [ name truncateTo: 160 ]'.
registry compile: 'webActivityKindFor: row
 | type phase |
 type := row at: ''type''. phase := row at: ''phase'' ifAbsent: [ nil ].
 ^ type caseOf: {
  [ ''agentMessage'' ] -> [ phase = ''final_answer'' ifTrue: [ ''response'' ] ifFalse: [ ''message'' ] ].
  [ ''reasoning'' ] -> [ ''thinking'' ]. [ ''plan'' ] -> [ ''plan'' ].
  [ ''dynamicToolCall'' ] -> [ ''tool'' ]. [ ''mcpToolCall'' ] -> [ ''tool'' ].
  [ ''fileChange'' ] -> [ ''file'' ]. [ ''webSearch'' ] -> [ ''search'' ]. [ ''commandExecution'' ] -> [ ''command'' ].
  [ ''loomActivity'' ] -> [ (#(''callRequest'' ''subrequest'') includes: phase) ifTrue: [ ''request'' ]
   ifFalse: [ phase = ''answered'' ifTrue: [ ''response'' ] ifFalse: [ ''status'' ] ] ] }
  otherwise: [ ''status'' ]'.
registry compile: 'updateWebOverviewFor: row call: call on: db
 (self webOverviewSummaryFor: row) ifNotNil: [ :brief | self updateRunningWebOverview: call summary: brief
  kind: (self webActivityKindFor: row) tool: (self webToolFor: row) on: db ]'.
registry compile: 'upgradeActivityTracking
 self database: [ :db |
  db transaction: [ self upgrade: db create: false ].
  revision := revision max: (db execute: ''SELECT COALESCE(MAX(change_revision),0) FROM loom_activities'') first asInteger ]'.
registry compile: 'now
 ^ DateAndTime now asUTC asString'.
registry compile: 'revision
 ^ revision'.
registry compile: 'one: sql values: values on: db
 ^ (db execute: sql values: values) ifEmpty: [ nil ] ifNotEmpty: [ :rows | rows first ]'.
registry compile: 'record: sql values: args on: db
 ^ (self one: sql values: args on: db) ifNotNil: [ :json | STONJSON fromString: json ]'.
registry compile: 'validate: key max: maximum
 (key isString and: [ key isNotEmpty and: [ key size <= maximum and: [
 key allSatisfy: [ :c | ''abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-'' includes: c ] ] ] ])
 ifFalse: [ self error: ''Invalid conversation or session identifier'' ]'.
registry compile: 'validateSession: id
 self validate: id max: 96.
id first isAlphaNumeric ifFalse: [ self error: ''Invalid Loom session ID'' ]'.
registry compile: 'binding: key on: db
 | data |
self validate: key max: 128.
data := self record: ''SELECT json_object(''''clientKey'''',client_key,''''generation'''',generation,''''state'''',state,''''threadId'''',thread_id,''''requestId'''',request_id) FROM bindings WHERE client_key=?'' values: {key} on: db.
(data notNil and: [ (data at: ''state'') = ''bound'' and: [
 (data at: ''threadId'') isNil or: [ (data at: ''threadId'') isEmpty ] ] ])
 ifTrue: [ self error: ''Session binding is invalid; recovery is required'' ].
^ data'.
registry compile: 'addBinding: key thread: thread on: db
 db execute: ''INSERT INTO bindings VALUES (?,?,?,?,?,?)'' values:
 {key. 0. thread ifNil: [ ''unbound'' ] ifNotNil: [ ''bound'' ]. thread. nil. self now}.
self log: key event: ''initialize'' generation: 0 thread: thread request: nil on: db.
^ self binding: key on: db'.
registry compile: 'ensureClient: key on: db
 ^ (self binding: key on: db) ifNil: [
 key = ''default'' ifTrue: [ self error: ''Default conversation binding is missing'' ].
 self addBinding: key thread: nil on: db ]'.
registry compile: 'ensureClient: key
 ^ self database: [ :db | db transaction: [ self ensureClient: key on: db ] ]'.
registry compile: 'pausedSessionIds
 ^ self database: [ :db | db execute:
  ''SELECT s.id FROM loom_sessions s JOIN meta m ON m.key= ''''paused-session/'''' || s.client_key'' ]'.
registry compile: 'sessionPausedFor: key
 ^ self database: [ :db |
  (self one: ''SELECT 1 FROM meta WHERE key=?'' values: {''paused-session/'', key} on: db) notNil ]'.
registry compile: 'sessionPaused: flag for: key
 ^ self database: [ :db | | name |
  name := ''paused-session/'', key.
  flag ifTrue: [ db execute: ''INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)'' values: {name. ''1''} ]
   ifFalse: [ db execute: ''DELETE FROM meta WHERE key=?'' values: {name} ] ]'.
registry compile: 'initializeDefault: legacy
 ^ self database: [ :db | db transaction: [
 (self binding: ''default'' on: db) ifNil: [
  (db execute: ''SELECT 1 FROM meta WHERE key=''''default_initialized'''''') ifNotEmpty: [
   self error: ''Default conversation binding disappeared; refusing replacement'' ].
  self addBinding: ''default'' thread: legacy on: db.
  db execute: ''INSERT INTO meta VALUES (''''default_initialized'''',''''1'''')''.
  db execute: ''INSERT INTO loom_sessions(id,client_key,created_at) VALUES (?,?,?)'' values: {''main''. ''default''. self now}.
  self writeWebOverview: ''main'' state: (legacy ifNil: [ ''unbound'' ] ifNotNil: [ ''idle'' ])
   summary: nil on: db.
  self binding: ''default'' on: db ] ] ]'.
registry compile: 'log: key event: event generation: generation thread: threadId request: requestId on: db
 db execute: ''INSERT INTO events(client_key,event,generation,thread_id,request_id,created_at) VALUES (?,?,?,?,?,?)'' values:
 {key. event. generation. threadId. requestId. self now}'.
registry compile: 'sessionIdFor: key
 ^ self database: [ :db | self one: ''SELECT id FROM loom_sessions WHERE client_key=?'' values: {key} on: db ]'.
registry compile: 'session: id on: db
 | data binding threads |
self validateSession: id.
data := self record: ''SELECT json_object(''''id'''',id,''''clientKey'''',client_key,''''createdAt'''',created_at,''''description'''',description,
 ''''modelSettings'''',json(p.settings_json)) FROM loom_sessions s LEFT JOIN session_settings p ON p.session_id=s.id WHERE s.id=?'' values: {id} on: db.
data ifNil: [ ^ nil ].
binding := self binding: (data at: ''clientKey'') on: db.
binding keysAndValuesDo: [ :key :value | data at: key put: value ].
threads := (db execute: ''SELECT json_object(''''generation'''',generation,''''threadId'''',thread_id,''''startedAt'''',created_at) FROM events WHERE client_key=? AND event IN (''''bound'''',''''initialize'''') AND thread_id IS NOT NULL ORDER BY id''
 values: { data at: ''clientKey'' }) collect: [ :json |
 | entry |
 entry := STONJSON fromString: json.
 entry at: ''current'' put: ((entry at: ''generation'') = (data at: ''generation'') and: [ (entry at: ''threadId'') = (data at: ''threadId'') ]).
 entry ].
^ data at: ''threads'' put: threads; yourself'.
registry compile: 'session: id
 ^ self database: [ :db | self session: id on: db ]'.
registry compile: 'describe: id as: description
 | text |
 self validateSession: id.
 (description isNil or: [ description isString ]) ifFalse: [ self error: ''会话说明必须为文字'' ].
 text := description ifNotNil: [ description trimBoth ifEmpty: [ nil ] ifNotEmpty: [ description ] ].
 (text notNil and: [ text includes: (Character value: 0) ]) ifTrue: [ self error: ''会话说明包含无效字符'' ].
 ^ self database: [ :db | db transaction: [
  db execute: ''UPDATE loom_sessions SET description=? WHERE id=?'' values: { text. id }.
  (self session: id on: db) ifNil: [ self error: ''找不到 Loom 会话：'', id ] ] ]'.
registry compile: 'sessionMessagesBetween: first and: second
 ^ self database: [ :db |
  (db execute: ''SELECT data FROM session_messages WHERE first_session_id=? AND second_session_id=? ORDER BY sequence''
   values: { first. second }) collect: [ :json | STONJSON fromString: json ] ]'.
registry compile: 'insertSessionMessage: entry between: first and: second on: db
 db execute: ''INSERT INTO session_messages(first_session_id,second_session_id,sequence,data) VALUES (?,?,?,?)''
  values: { first. second. entry at: ''sequence''. STONJSON toString: entry }.
 ^ entry'.
registry compile: 'appendSessionMessage: entry between: first and: second
 ^ self database: [ :db | db transaction: [
  | replyTo previous |
  replyTo := entry at: ''replyTo'' ifAbsent: [ nil ].
  previous := replyTo ifNotNil: [
   self record: ''SELECT data FROM session_messages WHERE first_session_id=? AND second_session_id=?
    AND json_extract(data,''''$.replyTo'''')=CAST(? AS INTEGER) ORDER BY sequence LIMIT 1''
    values: { first. second. replyTo } on: db ].
  previous ifNil: [ | next |
   next := (self one: ''SELECT COALESCE(MAX(sequence),0)+1 FROM session_messages
    WHERE first_session_id=? AND second_session_id=?'' values: { first. second } on: db) asInteger.
   self insertSessionMessage: (entry copy at: ''sequence'' put: next; yourself)
    between: first and: second on: db ] ] ]'.
registry compile: 'importSessionMessages: entries between: first and: second
 ^ self database: [ :db | db transaction: [
  entries do: [ :entry | | sequence previous |
   sequence := entry at: ''sequence''.
   previous := self record: ''SELECT data FROM session_messages
    WHERE first_session_id=? AND second_session_id=? AND sequence=?'' values: { first. second. sequence } on: db.
   previous
    ifNil: [ self insertSessionMessage: entry between: first and: second on: db ]
    ifNotNil: [
     (#(''sender'' ''text'' ''replyTo'' ''sentAt'') allSatisfy: [ :key |
      (previous at: key ifAbsent: [ nil ]) = (entry at: key ifAbsent: [ nil ]) ])
       ifFalse: [ self error: ''会话消息迁移冲突：'', first, '' / '', second, '' #'', sequence asString ] ] ] ] ]'.
registry compile: 'recordSessionMessageError: reason at: sequence between: first and: second
 ^ self database: [ :db |
  db execute: ''UPDATE session_messages SET data=json_set(data,''''$.error'''',json(?))
   WHERE first_session_id=? AND second_session_id=? AND sequence=?''
   values: { STONJSON toString: reason. first. second. sequence } ]'.
registry compile: 'threadSettingsAt: thread
 ^ self database: [ :db |
  self record: ''SELECT settings_json FROM thread_settings WHERE thread_id=?'' values: { thread } on: db ]'.
registry compile: 'modelConfigurationForClient: key
 ^ self database: [:db |
  self record: ''SELECT json_object(''''threadId'''',b.thread_id,''''settings'''',json(COALESCE(t.settings_json,p.settings_json)))
   FROM bindings b LEFT JOIN loom_sessions s USING(client_key)
   LEFT JOIN session_settings p ON p.session_id=s.id LEFT JOIN thread_settings t ON t.thread_id=b.thread_id
   WHERE b.client_key=?'' values: {key} on: db]'.
registry compile: 'saveModelSettings: value forSession: id
 ^ self database: [:db | db transaction: [ | key binding |
  key := self one: ''SELECT client_key FROM loom_sessions WHERE id=?'' values: {id} on: db.
  key ifNil: [self error: ''Loom 会话尚未登记''].
  binding := self binding: key on: db.
  self writeModelSettings: value forSession: id thread: (binding at: ''threadId'') on: db]]'.
registry compile: 'saveThreadSettings: value forClient: key thread: thread
 ^ self database: [ :db | db transaction: [
  | binding id |
  binding := self binding: key on: db.
  id := self one: ''SELECT id FROM loom_sessions WHERE client_key=?'' values: {key} on: db.
  (binding notNil and: [(binding at: ''threadId'') = thread and: [
   thread notNil or: [id notNil and: [(binding at: ''state'') = ''unbound'']]]]) ifFalse: [
    self error: ''当前 Codex 会话已切换或尚未建立，请重新打开设置'' ].
  self writeModelSettings: value forSession: id thread: thread on: db ] ]'.
registry compile: 'writeModelSettings: value forSession: id thread: thread on: db
 | json |
 json := value ifNotNil: [STONJSON toString: value].
 id ifNotNil: [
  value ifNil: [db execute: ''DELETE FROM session_settings WHERE session_id=?'' values: {id}]
   ifNotNil: [db execute: ''INSERT INTO session_settings(session_id,settings_json) VALUES (?,?)
    ON CONFLICT(session_id) DO UPDATE SET settings_json=excluded.settings_json'' values: {id. json}].
  self touchWebOverviewWhere: ''session_id=?'' values: {id} on: db].
 thread ifNotNil: [
  value ifNil: [db execute: ''DELETE FROM thread_settings WHERE thread_id=?'' values: {thread}]
   ifNotNil: [db execute: ''INSERT INTO thread_settings(thread_id,settings_json) VALUES (?,?)
    ON CONFLICT(thread_id) DO UPDATE SET settings_json=excluded.settings_json'' values: {thread. json}]].
 ^ value'.
registry compile: 'sessions
 ^ self database: [ :db |
 (db execute: ''SELECT id FROM loom_sessions ORDER BY (id=''''main'''') DESC, id'') collect: [ :id | self session: id on: db ] ]'.
registry compile: 'register: id
 ^ self database: [ :db | db transaction: [
 (self session: id on: db) ifNil: [ | key |
  id = ''main'' ifTrue: [ self error: ''Default conversation binding is missing'' ].
  key := ''loom.'', id.
  self ensureClient: key on: db.
  db execute: ''INSERT INTO loom_sessions(id,client_key,created_at) VALUES (?,?,?)'' values: {id. key. self now}.
  self writeWebOverview: id state: ''unbound'' summary: nil on: db.
  self session: id on: db ] ] ]'.
registry compile: 'beginCreate: key request: id
 self database: [ :db | db transaction: [
 | binding |
 binding := self binding: key on: db.
 (binding notNil and: [ (binding at: ''state'') = ''unbound'' ])
  ifFalse: [ self error: ''A conversation already exists or creation is unresolved; refusing a new conversation'' ].
 db execute: ''UPDATE bindings SET state=''''creating'''',request_id=?,updated_at=? WHERE client_key=?'' values: {id. self now. key}.
 self log: key event: ''creation-started'' generation: (binding at: ''generation'') thread: nil request: id on: db ] ]'.
registry compile: 'bind: thread key: key request: id
 self database: [ :db | db transaction: [
 | binding |
 binding := self binding: key on: db.
 (binding notNil and: [
  (binding at: ''state'') = ''creating'' and: [ (binding at: ''requestId'') = id and: [ thread isString and: [ thread isNotEmpty ] ] ] ])
  ifFalse: [ self error: ''Unexpected conversation creation result'' ].
 db execute: ''UPDATE bindings SET state=''''bound'''',thread_id=?,updated_at=? WHERE client_key=?'' values: {thread. self now. key}.
 db execute: ''INSERT INTO thread_settings(thread_id,settings_json)
  SELECT ?,p.settings_json FROM session_settings p JOIN loom_sessions s ON s.id=p.session_id WHERE s.client_key=?
  ON CONFLICT(thread_id) DO UPDATE SET settings_json=excluded.settings_json'' values: {thread. key}.
 self log: key event: ''bound'' generation: (binding at: ''generation'') thread: thread request: id on: db ] ]'.
registry compile: 'callResult: id on: db
 | result info request binding |
info := self record: ''SELECT json_object(''''result'''',result_json,''''request'''',request_json) FROM calls WHERE request_id=?'' values: {id} on: db.
info ifNil: [ ^ nil ].
result := info at: ''result''.
result ifNotNil: [ ^ STONJSON fromString: result ].
request := STONJSON fromString: (info at: ''request'').
(self cancelledInvocation: (request at: ''queueId'' ifAbsent: [ nil ]) request: id client: (request at: ''clientKey'') on: db)
 ifTrue: [ ^ self cancelledReceiptFor: id ].
binding := self binding: (request at: ''clientKey'') on: db.
^ Dictionary new at: ''ok'' put: false; at: ''id'' put: id;
 at: ''threadId'' put: (binding ifNotNil: [ binding at: ''threadId'' ]);
 at: ''error'' put: ''The previous invocation was interrupted with an uncertain outcome; it was not sent again''; yourself'.
registry compile: 'callResult: id
 ^ self database: [ :db | self callResult: id on: db ]'.
registry compile: 'recoveredCalls
 ^ self recoveredCallsExcept: Set new'.
registry compile: 'recoveredCallsExcept: receipts
 "An atomic reply already on disk is reusable. Reconcile unfinished calls
  regardless of the last process''s files and recreate any missing receipt."
 ^ self database: [ :db |
 | ids |
 ids := (db execute: ''SELECT request_id FROM calls WHERE state=''''completed'''''')
  reject: [ :id | receipts includes: id, ''.json'' ].
 (ids, (db execute: ''SELECT request_id FROM calls WHERE state<>''''completed''''''))
  collect: [ :id | id -> (self callResult: id on: db) ] ]'.
registry compile: 'beginCall: request
 self database: [ :db |
 db transaction: [
  db execute: ''INSERT INTO calls VALUES (?,''''started'''',?,NULL)'' values: {request at: ''id''. STONJSON toString: request}.
  request at: ''replacesRequestId'' ifPresent: [ :id | self prepareHandoffFrom: id for: request on: db ].
  request at: ''originalRequestId'' ifPresent: [ :original |
   self beginRecoveryActivity: original switching: (request includesKey: ''replacesRequestId'') on: db ].
  self beginWebOverview: request on: db ] ]'.
registry compile: 'recordHandoffRequest: id turn: turn key: key thread: thread automatic: automatic
 self database: [ :db | db transaction: [
  | request binding row original |
  request := self record: ''SELECT request_json FROM calls WHERE request_id=? AND state=?''
   values: { id. ''started'' } on: db.
  binding := self binding: key on: db.
  (request notNil and: [ binding notNil and: [ (request at: ''clientKey'') = key and: [
   (binding at: ''threadId'') = thread ] ] ]) ifFalse: [ self error: ''当前调用或 Codex 会话已变更'' ].
  self log: key event: (automatic ifTrue: [ ''stall-handoff-automatic'' ] ifFalse: [ ''stall-handoff-requested'' ])
   generation: (binding at: ''generation'') thread: thread request: id on: db.
  original := request at: ''originalRequestId'' ifAbsent: [ id ].
  row := self recoveryRowFor: original on: db.
  row at: ''lastError'' put: ((automatic
   ifTrue: [ ''轮次静默且 Google 探测可达，已自动请求中断旧轮次 '' ]
   ifFalse: [ ''已请求中断旧轮次 '' ]), turn).
  self putRecoveryActivity: row title: ''等待旧轮次结束后接手'' status: ''recovering'' call: original on: db ] ]'.
registry compile: 'prepareHandoffFrom: previous for: request on: db
 | old receipt binding key original generation |
 old := self record: ''SELECT request_json FROM calls WHERE request_id=? AND state=?''
  values: { previous. ''completed'' } on: db.
 receipt := self callResult: previous on: db.
 key := request at: ''clientKey''.
 original := request at: ''originalRequestId''.
 binding := self binding: key on: db.
 (old notNil and: [ receipt notNil and: [ binding notNil and: [
  (receipt at: ''replaceCodexSession'' ifAbsent: [ false ]) and: [
  (old at: ''clientKey'') = key and: [
  (old at: ''originalRequestId'' ifAbsent: [ previous ]) = original and: [
  (binding at: ''state'') = ''bound'' and: [ (binding at: ''threadId'') = (receipt at: ''threadId'') ] ] ] ] ] ] ])
  ifFalse: [ self error: ''旧轮次未确认结束或 Codex 会话已变更，无法接手'' ].
 generation := (binding at: ''generation'') + 1.
 self log: key event: ''stall-handoff-retired'' generation: generation
  thread: (binding at: ''threadId'') request: (request at: ''id'') on: db.
 db execute: ''UPDATE bindings SET generation=?,state=''''unbound'''',thread_id=NULL,request_id=?,updated_at=? WHERE client_key=?''
  values: { generation. request at: ''id''. self now. key }'.
registry compile: 'completeCall: id result: result
 self database: [ :db | db transaction: [ self completeCall: id result: result on: db ] ]'.
registry compile: 'completeCall: id result: result on: db
 db execute: ''UPDATE calls SET state=''''completed'''',result_json=? WHERE request_id=?'' values: {STONJSON toString: result. id}.
 self revisePublishedActivitiesFor: id on: db.
 self finishCallActivity: id result: result on: db.
 self completeWebOverview: id result: result on: db'.
registry compile: 'reset: request
 | key id |
key := request at: ''clientKey''.
id := request at: ''id''.
^ self database: [ :db | db transaction: [
 (self callResult: id on: db) ifNil: [
  | previous generation result |
  previous := self ensureClient: key on: db.
  generation := (previous at: ''generation'') + 1.
  self log: key event: ''explicit-new-conversation'' generation: generation thread: (previous at: ''threadId'') request: id on: db.
  db execute: ''UPDATE bindings SET generation=?,state=''''unbound'''',thread_id=NULL,request_id=?,updated_at=? WHERE client_key=?'' values: {generation. id. self now. key}.
  result := Dictionary new at: ''ok'' put: true; at: ''id'' put: id; at: ''text'' put: '''';
   at: ''threadId'' put: nil; at: ''generation'' put: generation; at: ''state'' put: ''unbound''; yourself.
  db execute: ''INSERT INTO calls VALUES (?,''''completed'''',?,?)'' values: {id. STONJSON toString: request. STONJSON toString: result}.
  self recordActivity: id title: ''已重置模型上下文'' on: db.
  (self one: ''SELECT id FROM loom_sessions WHERE client_key=?'' values: { key } on: db) ifNotNil: [ :sessionId |
   self writeWebOverview: sessionId state: ''unbound'' summary: ''已重置模型上下文'' on: db ].
  result ] ] ]'.
'GT session registry installed'
