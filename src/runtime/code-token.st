"A handoff records one Git boundary for both parties. Only the user's transfer changes the holder."
| service |
service := (Object << #LMCodeToken slots: #(); package: 'Loom-Application') install.
service comment: 'Use LoomCodeToken statusFor: loomSessionId before editing Loom. The user transfers ownership via the web UI. Token revisions are independent of Codex threads, calls and Git commits.'.
service compile: 'registry
 "The native host is replaced on image restore."
 ^ (Smalltalk globals at: #LoomNativeCodexHost) registry'.
service compile: 'chatIds
 ^ LMChatEntries ids'.
service compile: 'workerIds
 "Include draining and retired slots, even while the dispatcher is idle."
 ^ (Smalltalk globals at: #LoomWorldText ifAbsent: [ nil ])
  ifNil: [ #() ]
  ifNotNil: [ :pool | pool database: [ :db | db execute: ''SELECT id FROM workers'' ] ]'.
service compile: 'eligibleSessionIds
 | workers |
 workers := self workerIds.
 ^ self chatIds reject: [ :id | workers includes: id ]'.
service compile: 'repository
 ^ ExperimentRoot'.
service compile: 'git: arguments
 | candidates executable |
 candidates := ((OSEnvironment current at: ''PATH'') substrings: '';'')
  collect: [ :dir | dir asFileReference / ''git.exe'' ].
 executable := candidates detect: [ :file | file isAbsolute and: [ file isFile ] ]
  ifNone: [ self error: ''未找到 Git，无法记录令牌交接版本。'' ].
 ^ (LMPlatformTools run: executable arguments: { ''-C''. self repository fullName }, arguments timeout: 10) trimBoth'.
service compile: 'headIfPresent
 "A freshly initialized test repository or source-only installation can lack an initial commit."
 | sha |
 (self repository / ''.git'') exists ifFalse: [ ^ nil ].
 sha := self git: #(''rev-parse'' ''--revs-only'' ''--no-flags'' ''HEAD^{commit}'').
 (sha isEmpty and: [ (self git: #(''rev-list'' ''--max-count=1'' ''--all'')) isEmpty ]) ifTrue: [ ^ nil ].
 ((#(40 64) includes: sha size) and: [ sha allSatisfy: [ :c | ''0123456789abcdef'' includes: c ] ])
  ifFalse: [ self error: ''无法读取 Loom 的 Git 提交号。'' ].
 ^ sha'.
service compile: 'head
 ^ self headIfPresent ifNil: [ self error: ''无法读取 Loom 的 Git 提交号，未转交代码修改权。'' ]'.
service compile: 'start
 | empty initial |
 empty := self registry database: [ :db | db transaction: [
  db execute: ''CREATE TABLE IF NOT EXISTS code_token_handoffs(
    revision INTEGER PRIMARY KEY, from_session TEXT, to_session TEXT NOT NULL,
    transferred_at TEXT NOT NULL, commit_id TEXT,
    CHECK (revision=0 OR (from_session IS NOT NULL AND from_session<>to_session AND commit_id IS NOT NULL)))''.
  (db execute: ''SELECT revision FROM code_token_handoffs LIMIT 1'') isEmpty ] ].
 empty ifTrue: [
  initial := self headIfPresent.
  self registry database: [ :db | db transaction: [
   db execute: ''INSERT OR IGNORE INTO code_token_handoffs(revision,to_session,transferred_at,commit_id)
    VALUES(0,?,?,?)'' values: { LoomSessions mainId. DateAndTime now asUTC printString. initial } ] ] ].
 ^ self'.
service compile: 'overviewOn: db eligible: ids
 | result |
 result := STONJSON fromString: (db execute: ''SELECT json_object(''''holder'''',to_session,''''revision'''',revision)
   FROM code_token_handoffs ORDER BY revision DESC LIMIT 1'') first.
 ^ result at: ''eligibleSessionIds'' put: ids; yourself'.
service compile: 'overview
 | ids |
 ids := self eligibleSessionIds.
 ^ self registry database: [ :db | self overviewOn: db eligible: ids ]'.
service compile: 'transferTo: identifier revision: expected
 "Only a user operation in the web UI may request a transfer. Codex sessions use statusFor:.
  Compare and append in one transaction. Do not run Git under the session registry lock."
 | target ids sha |
 target := LoomSessions normalizedId: identifier.
 ids := self eligibleSessionIds.
 (ids includes: target) ifFalse: [ self error: ''只能转交给已登记 Chat 入口的非模型池会话。'' ].
 (expected isInteger and: [ expected >= 0 ]) ifFalse: [ self error: ''令牌交接版本无效。'' ].
 sha := self head.
 ^ self registry database: [ :db | db transaction: [ | current |
  current := self overviewOn: db eligible: ids.
  (current at: ''revision'') = expected ifTrue: [
   (current at: ''holder'') = target ifTrue: [ current ] ifFalse: [
    db execute: ''INSERT INTO code_token_handoffs(revision,from_session,to_session,transferred_at,commit_id)
      VALUES(?,?,?,?,?)'' values: { expected + 1. current at: ''holder''. target. DateAndTime now asUTC printString. sha }.
    self overviewOn: db eligible: ids ] ] ] ]'.
service compile: 'statusFor: identifier
 "Read only. Compare lastReleasedCommit..currentAcquiredCommit for changes during absence.
  The most recent prior acquisition also covers work done before releasing the token."
 | id result |
 id := LoomSessions normalizedId: identifier.
 result := self registry database: [ :db | STONJSON fromString: (db execute:
  ''SELECT json_object(
    ''''holder'''', h.to_session, ''''revision'''', h.revision,
    ''''lastAcquiredCommit'''', (SELECT commit_id FROM code_token_handoffs
      WHERE to_session=? AND revision<h.revision ORDER BY revision DESC LIMIT 1),
    ''''lastReleasedCommit'''', (SELECT commit_id FROM code_token_handoffs
      WHERE from_session=? ORDER BY revision DESC LIMIT 1),
    ''''currentAcquiredCommit'''', CASE WHEN h.to_session=? THEN h.commit_id END)
   FROM code_token_handoffs h ORDER BY h.revision DESC LIMIT 1''
    values: { id. id. id }) first ].
 ^ result at: ''sessionId'' put: id; at: ''isHolder'' put: (result at: ''holder'') = id; yourself'.
Smalltalk globals at: #LoomCodeToken ifAbsentPut: [ service new ].
'Loom code token installed'
