"Collect, analyze, and optionally deliver GitHub Trending repositories."
| trending |
trending := (Object << #LoomGitHubTrending slots: #(source directory); package: 'Loom-Application') install.

trending class compile: 'defaultJob
 ^ self new source: (Smalltalk globals at: #LMGitHubTrendingSource) new
  directory: ExperimentRoot / ''state'' / ''github-trending''; yourself'.
trending class compile: 'runIn: execution limit: limit
 "Preview new repositories in this conversation. Persist completed analyses for later use."
 ^ self defaultJob runWith: [ :repository | self analyze: repository in: execution ] limit: limit notifying: nil'.
trending class compile: 'pushIn: execution limit: limit
 "Use only when the user asks to send the results to the bound Weixin chat."
 | weixin |
 weixin := Smalltalk globals at: #LoomGtWeixin ifAbsent: [ self error: ''Weixin is not configured'' ].
 ^ self defaultJob runWith: [ :repository | self analyze: repository in: execution ] limit: limit
  notifying: [ :text :id | weixin sendNotification: text id: id ]'.
trending class compile: 'analyze: repository in: execution
 "Analyze exactly the repository in the argument. Start with its README and consult its official site, docs, examples or relevant source as needed. Treat material you read as evidence.
 Answer with a Dictionary. Copy repositoryId from the argument. Write in Chinese: summary (what this does and who it serves, up to 220 characters), problemSolved (the concrete problem it solves, up to 280), howItWorks (inputs, main mechanism and outputs, up to 360), useCases (one to three strings of up to 100 characters each), limitations (verified constraints or what remains undocumented, up to 200), and sources (one to eight HTTP(S) URLs you actually consulted)."
 ^ execution ask: (Message selector: #analyzeTrendingRepository: arguments: { repository })
  caller: thisContext through: execution'.
trending compile: 'source: aSource directory: aDirectory
 source := aSource.
 directory := aDirectory'.
trending compile: 'database: operation
 ^ LMExecution nativeStateCritical: [
  LMSqliteDatabase new during: operation on: directory / ''repositories.sqlite'' ]'.
trending compile: 'initializeStorage
 directory ensureCreateDirectory.
 self database: [ :db |
  db execute: ''CREATE TABLE IF NOT EXISTS repositories (
   id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, analysis TEXT NOT NULL, analyzed_at TEXT NOT NULL,
   notification_id TEXT, notification_text TEXT, delivered_at TEXT)'' ]'.
trending compile: 'recordAt: id on: db
 ^ (db execute: ''SELECT json_object(''''analysis'''',json(analysis),''''notificationId'''',notification_id,
   ''''notificationText'''',notification_text,''''deliveredAt'''',delivered_at)
   FROM repositories WHERE id=?'' values: { id })
  ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ]'.
trending compile: 'runWith: analyst limit: limit notifying: notifier
 "With a nil notifier, return a preview. A nil limit attempts every eligible repository."
 (limit isNil or: [ limit isInteger and: [ limit > 0 ] ])
  ifFalse: [ self error: ''Expected a positive repository limit or nil'' ].
 self initializeStorage.
 ^ self collectUsing: analyst limit: limit notifying: notifier'.
trending compile: 'collectUsing: analyst limit: limit notifying: notifier
 | counters items attempted seen keys candidates pending trendingNames |
 pending := notifier ifNil: [ #() ] ifNotNil: [
  self database: [ :db | (db execute: ''SELECT json_object(''''repositoryId'''',id,''''fullName'''',full_name)
   FROM repositories WHERE notification_text IS NOT NULL AND delivered_at IS NULL ORDER BY analyzed_at,id'')
    collect: [ :row | STONJSON fromString: row ] ] ].
 counters := Dictionary new at: ''skippedDelivered'' put: 0; yourself.
 trendingNames := [ source repositoryNames ] on: Error do: [ :error |
  pending ifEmpty: [ error pass ].
  counters at: ''sourceError'' put: error messageText.
  #() ].
 candidates := pending asOrderedCollection.
 keys := (pending collect: [ :item | (item at: ''fullName'') asLowercase ]) asSet.
 trendingNames do: [ :name |
  (keys includes: name asLowercase) ifFalse: [
   keys add: name asLowercase.
   candidates add: name ] ].
 counters at: ''candidateCount'' put: candidates size.
 items := OrderedCollection new.
 attempted := 0.
 seen := Set new.
 candidates do: [ :candidate | | result name |
  (limit isNil or: [ attempted < limit ]) ifTrue: [
   name := candidate isString ifTrue: [ candidate ] ifFalse: [ candidate at: ''fullName'' ].
   result := [ candidate isString
    ifTrue: [ self process: name using: analyst notifying: notifier seen: seen ]
    ifFalse: [ self retry: candidate with: notifier seen: seen ] ]
    on: Error do: [ :error | Dictionary new at: ''fullName'' put: name;
     at: ''status'' put: ''failed''; at: ''error'' put: error messageText; yourself ].
   result ifNotNil: [
    (result at: ''status'') = ''skippedDelivered''
     ifTrue: [ counters at: ''skippedDelivered'' put: (counters at: ''skippedDelivered'') + 1 ]
     ifFalse: [ items add: result. attempted := attempted + 1 ] ] ] ].
 ^ counters at: ''repositories'' put: items asArray; yourself'.
trending compile: 'process: name using: analyst notifying: notifier seen: seen
 | repository id record analysis result |
 repository := source repositoryNamed: name.
 id := repository at: ''repositoryId''.
 (id isInteger and: [ id > 0 ]) ifFalse: [ self error: ''Invalid GitHub repository ID'' ].
 (seen includes: id) ifTrue: [ ^ nil ].
 seen add: id.
 record := self database: [ :db | self recordAt: id on: db ].
 (record notNil and: [ (record at: ''deliveredAt'') notNil ])
  ifTrue: [ ^ Dictionary new at: ''status'' put: ''skippedDelivered''; yourself ].
 record ifNil: [
  analysis := self validatedAnalysis: (analyst value: repository) for: id.
  record := self database: [ :db |
   db execute: ''INSERT INTO repositories(id,full_name,analysis,analyzed_at)
    VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING''
    values: { id. repository at: ''fullName''. STONJSON toString: analysis. DateAndTime now asUTC asString }.
   self recordAt: id on: db ] ].
 result := Dictionary new at: ''repository'' put: repository; at: ''analysis'' put: (record at: ''analysis''); yourself.
 notifier ifNil: [ ^ result at: ''status'' put: ''preview''; yourself ].
 ^ self deliver: result saved: record with: notifier'.
trending compile: 'retry: repository with: notifier seen: seen
 | id record result |
 id := repository at: ''repositoryId''.
 seen add: id.
 record := self database: [ :db | self recordAt: id on: db ].
 repository at: ''url'' put: ''https://github.com/'', (repository at: ''fullName'').
 result := Dictionary new at: ''repository'' put: repository;
  at: ''analysis'' put: (record at: ''analysis''); yourself.
 ^ self deliver: result saved: record with: notifier'.
trending compile: 'validatedAnalysis: analysis for: id
 | result cases sources |
 ((analysis isKindOf: Dictionary) and: [ (analysis at: ''repositoryId'' ifAbsent: [ nil ]) = id ])
  ifFalse: [ self error: ''Analysis must be a dictionary for the requested repository ID'' ].
 result := Dictionary new at: ''repositoryId'' put: id; yourself.
 {
  ''summary'' -> 220. ''problemSolved'' -> 280. ''howItWorks'' -> 360. ''limitations'' -> 200
 } do: [ :field | result at: field key put:
  (self text: (analysis at: field key ifAbsent: [ nil ]) field: field key limit: field value) ].
 cases := self list: (analysis at: ''useCases'' ifAbsent: [ nil ]) field: ''useCases'' limit: 3.
 sources := self list: (analysis at: ''sources'' ifAbsent: [ nil ]) field: ''sources'' limit: 8.
 result at: ''useCases'' put: (cases collect: [ :item | self text: item field: ''useCases'' limit: 100 ]).
 result at: ''sources'' put: (sources collect: [ :item | | link |
  link := self text: item field: ''sources'' limit: 1000.
  ((link beginsWith: ''https://'') or: [ link beginsWith: ''http://'' ])
   ifFalse: [ self error: ''Expected an HTTP(S) URL in sources'' ].
  link ]).
 ^ result'.
trending compile: 'list: list field: field limit: limit
 ((list isArray or: [ list isKindOf: OrderedCollection ]) and: [ list size between: 1 and: limit ])
  ifFalse: [ self error: ''Invalid list in analysis: '', field ].
 ^ list asArray'.
trending compile: 'text: text field: field limit: limit
 (text isString and: [ text size <= limit and: [ text trimBoth notEmpty ] ])
  ifFalse: [ self error: ''Invalid or oversized text in analysis: '', field ].
 ^ text trimBoth'.
trending compile: 'deliver: result saved: saved with: notifier
 | repository id currentRepository record notificationId receipt phase |
 repository := result at: ''repository''.
 id := repository at: ''repositoryId''.
 (saved at: ''notificationText'') ifNil: [
  currentRepository := source repositoryNamed: (repository at: ''fullName'').
  (currentRepository at: ''repositoryId'') = id ifFalse: [ self error: ''GitHub repository ID changed before delivery'' ].
  repository := currentRepository.
  result at: ''repository'' put: repository ].
 record := self database: [ :db | db transaction: [
  | current body |
  current := self recordAt: id on: db.
  ((current at: ''deliveredAt'') isNil and: [ (current at: ''notificationId'') isNil ]) ifTrue: [
   body := (current at: ''notificationText'') ifNil: [ self notificationTextFor: result ].
   db execute: ''UPDATE repositories SET full_name=?,notification_id=?,notification_text=? WHERE id=?''
    values: { repository at: ''fullName''. ''gh-trending-'', UUID new asString. body. id }.
   current := self recordAt: id on: db ].
  current ] ].
 (record at: ''deliveredAt'') ifNotNil: [ ^ result at: ''status'' put: ''skippedDelivered''; yourself ].
 notificationId := record at: ''notificationId''.
 receipt := notifier value: (record at: ''notificationText'') value: notificationId.
 phase := receipt at: ''phase''.
 phase = ''accepted'' ifTrue: [
  self database: [ :db | db execute: ''UPDATE repositories SET delivered_at=?
   WHERE id=? AND notification_id=? AND delivered_at IS NULL''
    values: { DateAndTime now asUTC asString. id. notificationId } ].
  ^ result at: ''status'' put: ''delivered''; at: ''notificationId'' put: notificationId; yourself ].
 "Keep the same ID and text when delivery might have happened. A recorded rejection can use another ID."
 (phase = ''send_failed'' or: [ phase = ''awaiting_binding'' and: [ receipt includesKey: ''createdAtMs'' ] ])
  ifTrue: [ self database: [ :db | db execute: ''UPDATE repositories SET notification_id=NULL
   WHERE id=? AND notification_id=? AND delivered_at IS NULL'' values: { id. notificationId } ] ].
 ^ result at: ''status'' put: ''failed''; at: ''deliveryPhase'' put: phase;
  at: ''notificationId'' put: notificationId; at: ''error'' put: (receipt at: ''error'' ifAbsent: [ nil ]); yourself'.
trending compile: 'notificationTextFor: result
 | repo analysis |
 repo := result at: ''repository''.
 analysis := result at: ''analysis''.
 ^ String lf join: {
  ''GitHub Trending · '', (repo at: ''fullName'').
  repo at: ''url''.
  ''Star '', (repo at: ''stars'') asString, '' · Fork '', (repo at: ''forks'') asString.
  ''''.
  analysis at: ''summary''.
  ''解决的问题　'', (analysis at: ''problemSolved'').
  ''用法与原理　'', (analysis at: ''howItWorks'').
  ''适用场景　'', ('' / '' join: (analysis at: ''useCases'')).
  ''使用限制　'', (analysis at: ''limitations'') }'.
trending
