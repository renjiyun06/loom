"Persist requests and their return deliveries independently of their executing processes."
| store |
store := (Object << #LMSessionRequestStore slots: #(directory); package: 'Loom-Application') install.
store class compile: 'default
 ^ Smalltalk globals at: #LoomSessionRequestStore ifAbsentPut: [
  self new initializeAt: ExperimentRoot / ''state'' / ''session-requests'' ]'.
store compile: 'initializeAt: aDirectory
 directory := aDirectory.
 directory ensureCreateDirectory.
 self database: [ :db |
  db execute: ''PRAGMA journal_mode=WAL''.
  db transaction: [
   db execute: ''CREATE TABLE IF NOT EXISTS session_requests (
    id TEXT PRIMARY KEY NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, request_json TEXT NOT NULL,
    origin_call_id TEXT,
    state TEXT NOT NULL CHECK (state IN (''''pending'''',''''running'''',''''ready'''',''''notifying'''',''''delivered'''',''''notification_unknown'''')),
    claim TEXT, work_call_id TEXT, notification_call_id TEXT, returned_json TEXT,
    outcome TEXT CHECK (outcome IN (''''succeeded'''',''''failed'''',''''interrupted'''')),
    result_json TEXT, error TEXT, notification_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((state IN (''''running'''',''''notifying'''')) = (claim IS NOT NULL)),
    CHECK ((state IN (''''pending'''',''''running'''')) = (outcome IS NULL)))''.
   db execute: ''CREATE INDEX IF NOT EXISTS outstanding_session_requests ON session_requests(state)
    WHERE state NOT IN (''''delivered'''',''''notification_unknown'''')'' ] ].
 ^ self'.
store compile: 'databaseFile ^ directory / ''session-requests.sqlite'''.
store compile: 'database: operation
 ^ LMExecution nativeStateCritical: [ LMSqliteDatabase new during: operation on: self databaseFile ]'.
store compile: 'rowQuery
 ^ ''SELECT json_object(
  ''''id'''',id,''''from'''',sender,''''to'''',recipient,''''request'''',json(request_json),''''originCallId'''',origin_call_id,
  ''''state'''',state,''''claim'''',claim,''''outcome'''',outcome,''''result'''',json(result_json),''''error'''',error,
  ''''workCallId'''',work_call_id,''''notificationCallId'''',notification_call_id,
  ''''callId'''',CASE state WHEN ''''running'''' THEN work_call_id WHEN ''''notifying'''' THEN notification_call_id END,
  ''''hasReturn'''',json(CASE WHEN returned_json IS NULL THEN ''''false'''' ELSE ''''true'''' END),
  ''''returned'''',json(returned_json),''''notificationError'''',notification_error,
  ''''createdAt'''',created_at,''''updatedAt'''',updated_at)
  FROM session_requests'''.
store compile: 'at: id on: db
 ^ (db execute: self rowQuery, '' WHERE id=?'' values: { id })
  ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ]'.
store compile: 'at: id
 ^ self database: [ :db | self at: id on: db ]'.
store compile: 'outstanding
 ^ self database: [ :db |
  (db execute: self rowQuery, '' WHERE state NOT IN (''''delivered'''',''''notification_unknown'''') ORDER BY rowid'')
   collect: [ :json | STONJSON fromString: json ] ]'.
store compile: 'jsonFor: value
 "Copy arrays and maps as JSON data. Shared substructures may occur more than once, cycles cannot."
 ^ STONJSON toString: (self jsonValue: value ancestors: IdentitySet new)'.
store compile: 'jsonValue: value ancestors: ancestors
 | dictionary |
 (value isNil or: [ value == true or: [ value == false ] ]) ifTrue: [ ^ value ].
 (value isString and: [ value isSymbol not ]) ifTrue: [ ^ value asString ].
 (value isInteger or: [ (value isKindOf: Float) and: [ value isFinite ] ]) ifTrue: [ ^ value ].
 dictionary := value isDictionary.
 (dictionary or: [ value isArray ]) ifFalse: [ self error: ''Expected a JSON value'' ].
 (ancestors includes: value) ifTrue: [ self error: ''A session request cannot contain cyclic JSON data'' ].
 ancestors add: value.
 ^ [ dictionary ifTrue: [ | copy |
  copy := Dictionary new.
  value keysAndValuesDo: [ :key :object |
   (key isString and: [ key isSymbol not ]) ifFalse: [ self error: ''JSON object keys must be strings'' ].
   copy at: key asString put: (self jsonValue: object ancestors: ancestors) ].
  copy ] ifFalse: [ value collect: [ :object | self jsonValue: object ancestors: ancestors ] as: Array ] ]
  ensure: [ ancestors remove: value ]'.
store compile: 'submit: id from: sender to: recipient request: request
 ^ self submit: id from: sender to: recipient request: request originCallId: nil'.
store compile: 'submit: id from: sender to: recipient request: request originCallId: originCallId
 "Reusing an ID with the same JSON value returns the existing receipt, including after completion."
 | json timestamp |
 ({ id. sender. recipient } allSatisfy: [ :part |
  part isString and: [ part trimBoth isNotEmpty and: [ (part includes: Character null) not ] ] ])
  ifFalse: [ self error: ''A request requires an ID, a sender and a recipient'' ].
 json := self jsonFor: request.
 timestamp := DateAndTime now asUTC asString.
 ^ self database: [ :db | db transaction: [ | row |
  db execute: ''INSERT INTO session_requests(id,sender,recipient,request_json,origin_call_id,state,created_at,updated_at)
   VALUES(?,?,?,?,?,''''pending'''',?,?) ON CONFLICT(id) DO NOTHING''
   values: { id. sender. recipient. json. originCallId. timestamp. timestamp }.
  row := self at: id on: db.
  ((row at: ''from'') = sender and: [ (row at: ''to'') = recipient and: [
   (row at: ''request'') = (STONJSON fromString: json) ] ]) ifFalse: [
   self error: ''Request ID is already associated with a different submission'' ].
  row ] ]'.
store compile: 'claim: id from: sourceState to: claimedState
 ^ self database: [ :db | db transaction: [
  db execute: ''UPDATE session_requests SET state=?,claim=?,returned_json=NULL,updated_at=? WHERE id=? AND state=?''
   values: { claimedState. UUID new asString. DateAndTime now asUTC asString. id. sourceState }.
  (db execute: ''SELECT changes()'') first = ''1''
   ifTrue: [ self at: id on: db ] ifFalse: [ nil ] ] ]'.
store compile: 'claimWork: id
 ^ self claim: id from: ''pending'' to: ''running'''.
store compile: 'claimNotification: id
 ^ self claim: id from: ''ready'' to: ''notifying'''.
store compile: 'update: row state: expected setting: assignments values: values
 ^ self update: row state: expected setting: assignments values: values guard: '''''.
store compile: 'update: row state: expected setting: assignments values: values guard: guard
 "Assignments are fixed SQL fragments from the store methods. Only the current owner can advance a phase."
 ^ self executeUpdate: ''UPDATE session_requests SET '', assignments, '',updated_at=? WHERE id=? AND state=? AND claim=?'', guard
  values: values, { DateAndTime now asUTC asString. row at: ''id''. expected. row at: ''claim'' }'.
store compile: 'executeUpdate: sql values: values
 ^ self database: [ :db | db transaction: [
  db execute: sql values: values.
  (db execute: ''SELECT changes()'') first = ''1'' ] ]'.
store compile: 'recordCall: callId for: row
 ^ self recordCall: callId replacing: nil for: row'.
store compile: 'recordCall: callId replacing: previousId for: row
 "A restored caller can only advance the recorded call chain from its own predecessor."
 | phase column |
 (callId isString and: [ callId isNotEmpty ]) ifFalse: [ self error: ''Expected a transport call ID'' ].
 phase := row at: ''state''.
 column := phase = ''running'' ifTrue: [ ''work_call_id'' ] ifFalse: [
  phase = ''notifying'' ifFalse: [ ^ false ]. ''notification_call_id'' ].
 ^ self executeUpdate: ''UPDATE session_requests SET '', column, ''=?,updated_at=? WHERE id=? AND state=? AND claim=?
   AND returned_json IS NULL AND ('', column, '' IS ? OR '', column, ''=?)''
  values: { callId. DateAndTime now asUTC asString. row at: ''id''. phase. row at: ''claim''. previousId. callId }'.
store compile: 'stageReturn: result for: row
 "Keep the typed return with its exact work or notification attempt. JSON null is a valid return."
 | state id claim json |
 state := row at: ''state''. id := row at: ''id''. claim := row at: ''claim''.
 (#(''running'' ''notifying'') includes: state) ifFalse: [ ^ false ].
 (state = ''notifying'' and: [ result ~~ true ]) ifTrue: [ self error: ''Expected true to acknowledge delivery'' ].
 json := self jsonFor: result.
 ^ self database: [ :db | db transaction: [ | current |
  db execute: ''UPDATE session_requests SET returned_json=?,updated_at=?
   WHERE id=? AND state=? AND claim=? AND returned_json IS NULL''
   values: { json. DateAndTime now asUTC asString. id. state. claim }.
  (db execute: ''SELECT changes()'') first = ''1'' ifTrue: [ true ] ifFalse: [
   current := self at: id on: db.
   (current notNil and: [ (current at: ''state'') = state and: [ (current at: ''claim'') = claim ] ])
    ifFalse: [ false ] ifTrue: [
     (current at: ''returned'') = (STONJSON fromString: json) ifFalse: [
      self error: ''A different return was already saved for this request attempt'' ].
     true ] ] ] ]'.
store compile: 'retryWork: row
 "Only use after establishing that the target call was never sent."
 ^ self update: row state: ''running''
  setting: ''state=''''pending'''',claim=NULL,work_call_id=NULL'' values: #() guard: '' AND returned_json IS NULL'''.
store compile: 'completeReturned: row
 "Publish the exact saved return, including JSON null, without serializing a second live object."
 | phase assignment |
 phase := row at: ''state''.
 assignment := phase = ''running'' ifTrue: [
  ''state=''''ready'''',claim=NULL,outcome=''''succeeded'''',result_json=returned_json,error=NULL,returned_json=NULL'' ] ifFalse: [
  phase = ''notifying'' ifFalse: [ ^ false ]. ''state=''''delivered'''',claim=NULL,notification_error=NULL'' ].
 ^ self update: row state: phase setting: assignment values: #() guard: '' AND returned_json IS NOT NULL'''.
store compile: 'finish: row outcome: outcome result: result error: reason
 (#(''succeeded'' ''failed'' ''interrupted'') includes: outcome) ifFalse: [
  self error: ''Unknown session request outcome'' ].
 ^ self update: row state: ''running''
  setting: ''state=''''ready'''',claim=NULL,
   outcome=CASE WHEN returned_json IS NULL THEN ? ELSE ''''succeeded'''' END,
   result_json=coalesce(returned_json,?),error=CASE WHEN returned_json IS NULL THEN ? ELSE NULL END,returned_json=NULL''
  values: { outcome. self jsonFor: result. reason }'.
store compile: 'retryNotification: row error: reason
 ^ self update: row state: ''notifying''
  setting: ''state=''''ready'''',claim=NULL,notification_call_id=NULL,notification_error=?'' values: { reason }
  guard: '' AND returned_json IS NULL'''.
store compile: 'unknownNotification: row error: reason
 "The sender may already have received this result. Keep the original outcome available by ID."
 ^ self update: row state: ''notifying''
  setting: ''state=''''notification_unknown'''',claim=NULL,notification_error=?'' values: { reason }
  guard: '' AND returned_json IS NULL'''.
store
