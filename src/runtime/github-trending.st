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
 "Analyze exactly the repository in the argument. Start with its README, then consult the official site, documentation, examples or relevant source to substantiate how the project works and where its limits lie. Distinguish what you can verify from what you infer or could not confirm.
 Answer with a Dictionary and copy repositoryId from the argument. Write in Chinese: summary (what the project does and who it serves), problemSolved (the concrete problem and how the user workflow changes), howItWorks (the inputs, main components, their interactions and the resulting output), useCases (an array of concrete scenarios supported by the evidence), limitations (verified prerequisites, tradeoffs and gaps in the documentation), and sources (an array of HTTP(S) URLs you actually consulted).
 Explain the details needed to understand this project. Let the complexity and available evidence determine how far to develop each dimension. Connect significant claims to the relevant documentation, examples or source."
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
   notification_id TEXT, notification_text TEXT, delivered_at TEXT)''.
  db execute: ''CREATE TABLE IF NOT EXISTS repository_notification_parts (
   repository_id INTEGER NOT NULL REFERENCES repositories(id), part_number INTEGER NOT NULL,
   notification_id TEXT NOT NULL, body TEXT NOT NULL, accepted_at TEXT,
   PRIMARY KEY(repository_id,part_number))'' ]'.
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
 #(''summary'' ''problemSolved'' ''howItWorks'' ''limitations'') do: [ :field |
  result at: field put: (self text: (analysis at: field ifAbsent: [ nil ]) field: field) ].
 cases := self list: (analysis at: ''useCases'' ifAbsent: [ nil ]) field: ''useCases''.
 sources := self list: (analysis at: ''sources'' ifAbsent: [ nil ]) field: ''sources''.
 result at: ''useCases'' put: (cases collect: [ :item | self text: item field: ''useCases'' ]).
 result at: ''sources'' put: (sources collect: [ :item | | link |
  link := self text: item field: ''sources''.
  ((link beginsWith: ''https://'') or: [ link beginsWith: ''http://'' ])
   ifFalse: [ self error: ''Expected an HTTP(S) URL in sources'' ].
  link ]).
 ^ result'.
trending compile: 'list: list field: field
 ((list isArray or: [ list isKindOf: OrderedCollection ]) and: [ list notEmpty ])
  ifFalse: [ self error: ''Invalid list in analysis: '', field ].
 ^ list asArray'.
trending compile: 'text: text field: field
 (text isString and: [ text trimBoth notEmpty ])
  ifFalse: [ self error: ''Expected nonblank text in analysis: '', field ].
 ^ text trimBoth'.
trending compile: 'deliver: result saved: saved with: notifier
 | repository id currentRepository parts |
 repository := result at: ''repository''.
 id := repository at: ''repositoryId''.
 (saved at: ''notificationText'') ifNil: [
  currentRepository := source repositoryNamed: (repository at: ''fullName'').
  (currentRepository at: ''repositoryId'') = id ifFalse: [ self error: ''GitHub repository ID changed before delivery'' ].
  repository := currentRepository.
  result at: ''repository'' put: repository ].
 parts := self database: [ :db | db transaction: [ self prepareNotificationFor: result on: db ] ].
 parts ifNil: [ ^ result at: ''status'' put: ''skippedDelivered''; yourself ].
 parts do: [ :part |
  (part at: ''acceptedAt'') ifNil: [ | receipt |
   receipt := self sendPart: part for: id with: notifier.
   (receipt at: ''phase'') = ''accepted'' ifFalse: [
    ^ result at: ''status'' put: ''failed''; at: ''deliveryPhase'' put: (receipt at: ''phase'');
     at: ''notificationId'' put: (part at: ''notificationId'');
     at: ''acceptedParts'' put: (part at: ''number'') - 1; at: ''partCount'' put: parts size;
     at: ''error'' put: (receipt at: ''error'' ifAbsent: [ nil ]); yourself ] ] ].
 self database: [ :db | db execute: ''UPDATE repositories SET notification_id=?,delivered_at=?
  WHERE id=? AND delivered_at IS NULL AND NOT EXISTS
   (SELECT 1 FROM repository_notification_parts WHERE repository_id=? AND accepted_at IS NULL)''
  values: { parts first at: ''notificationId''. DateAndTime now asUTC asString. id. id } ].
 ^ result at: ''status'' put: ''delivered''; at: ''notificationId'' put: (parts first at: ''notificationId'');
  at: ''notificationIds'' put: (parts collect: [ :part | part at: ''notificationId'' ]); yourself'.
trending compile: 'prepareNotificationFor: result on: db
 | repository id current body parts |
 repository := result at: ''repository''.
 id := repository at: ''repositoryId''.
 current := self recordAt: id on: db.
 (current at: ''deliveredAt'') ifNotNil: [ ^ nil ].
 parts := self notificationPartsAt: id on: db.
 parts ifNotEmpty: [ ^ parts ].
 body := current at: ''notificationText''.
 body ifNil: [
  body := self notificationTextFor: result.
  db execute: ''UPDATE repositories SET full_name=?,notification_text=? WHERE id=?''
   values: { repository at: ''fullName''. body. id } ].
 (self notificationBodiesFor: body) withIndexDo: [ :text :number | | notificationId |
  notificationId := number = 1 ifTrue: [ current at: ''notificationId'' ] ifFalse: [ nil ].
  db execute: ''INSERT INTO repository_notification_parts(repository_id,part_number,notification_id,body)
   VALUES(?,?,?,?)'' values: { id. number. notificationId ifNil: [ self newNotificationId ]. text } ].
 ^ self notificationPartsAt: id on: db'.
trending compile: 'notificationPartsAt: id on: db
 ^ (db execute: ''SELECT json_object(''''number'''',part_number,''''body'''',body,
  ''''notificationId'''',notification_id,''''acceptedAt'''',accepted_at)
  FROM repository_notification_parts WHERE repository_id=? ORDER BY part_number'' values: { id })
  collect: [ :row | STONJSON fromString: row ]'.
trending compile: 'newNotificationId
 ^ ''gh-trending-'', UUID new asString'.
trending compile: 'sendPart: part for: id with: notifier
 | receipt phase identity |
 receipt := notifier value: (part at: ''body'') value: (part at: ''notificationId'').
 phase := receipt at: ''phase''.
 identity := { id. part at: ''number''. part at: ''notificationId'' }.
 phase = ''accepted'' ifTrue: [
  self database: [ :db | db execute: ''UPDATE repository_notification_parts SET accepted_at=?
   WHERE repository_id=? AND part_number=? AND notification_id=? AND accepted_at IS NULL''
   values: { DateAndTime now asUTC asString }, identity ].
  ^ receipt ].
 "Change the ID only after a definite rejection of this part. Replaying an uncertain ID checks the same receipt."
 (phase = ''send_failed'' or: [ phase = ''awaiting_binding'' and: [ receipt includesKey: ''createdAtMs'' ] ])
  ifTrue: [ self database: [ :db | db execute: ''UPDATE repository_notification_parts SET notification_id=?
   WHERE repository_id=? AND part_number=? AND notification_id=? AND accepted_at IS NULL''
   values: { self newNotificationId }, identity ] ].
 ^ receipt'.
trending compile: 'notificationBodiesFor: text
 "The Weixin gateway accepts 1900 characters per message. Leave space for part numbering."
 | chunks start finish lineEnd |
 text size <= 1900 ifTrue: [ ^ { text } ].
 chunks := OrderedCollection new.
 start := 1.
 [ start <= text size ] whileTrue: [
  finish := (start + 1799) min: text size.
  finish < text size ifTrue: [
   lineEnd := text lastIndexOf: Character lf startingAt: finish ifAbsent: [ 0 ].
   lineEnd >= (start + 900) ifTrue: [ finish := lineEnd ] ].
  chunks add: (text copyFrom: start to: finish).
  start := finish + 1 ].
 ^ (1 to: chunks size) collect: [ :number |
  ''['', number asString, ''/'', chunks size asString, ''] '', (chunks at: number) ]'.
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
  ''适用场景''.
  String lf join: ((analysis at: ''useCases'') collect: [ :example | ''- '', example ]).
  ''使用限制　'', (analysis at: ''limitations'').
  ''''.
  ''参考资料''.
  String lf join: (analysis at: ''sources'') }'.
trending
