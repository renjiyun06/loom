"Collect, analyze, and store GitHub Trending repositories."
| trending |
trending := (Object << #LoomGitHubTrending slots: #(source directory); package: 'Loom-Application') install.

trending class compile: 'defaultJob
 ^ self new source: (Smalltalk globals at: #LMGitHubTrendingSource) new
  directory: ExperimentRoot / ''state'' / ''github-trending''; yourself'.
trending class compile: 'runIn: execution limit: limit
 "Return the repositories and persist completed analyses for later use."
 ^ self defaultJob runWith: [ :repository | self analyze: repository in: execution ] limit: limit'.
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
   id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, analysis TEXT NOT NULL, analyzed_at TEXT NOT NULL)'' ]'.
trending compile: 'analysisAt: id on: db
 ^ (db execute: ''SELECT analysis FROM repositories WHERE id=?'' values: { id })
  ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ]'.
trending compile: 'runWith: analyst limit: limit
 "A nil limit attempts every eligible repository."
 (limit isNil or: [ limit isInteger and: [ limit > 0 ] ])
  ifFalse: [ self error: ''Expected a positive repository limit or nil'' ].
 self initializeStorage.
 ^ self collectUsing: analyst limit: limit'.
trending compile: 'collectUsing: analyst limit: limit
 | items seen keys candidates |
 candidates := OrderedCollection new.
 keys := Set new.
 source repositoryNames do: [ :name |
  (keys includes: name asLowercase) ifFalse: [
   keys add: name asLowercase.
   candidates add: name ] ].
 items := OrderedCollection new.
 seen := Set new.
 candidates do: [ :name | | result |
  (limit isNil or: [ items size < limit ]) ifTrue: [
   result := [ self process: name using: analyst seen: seen ]
    on: Error do: [ :error | Dictionary new at: ''fullName'' put: name;
     at: ''status'' put: ''failed''; at: ''error'' put: error messageText; yourself ].
   result ifNotNil: [ items add: result ] ] ].
 ^ Dictionary new at: ''candidateCount'' put: candidates size;
  at: ''repositories'' put: items asArray; yourself'.
trending compile: 'process: name using: analyst seen: seen
 | repository id analysis |
 repository := source repositoryNamed: name.
 id := repository at: ''repositoryId''.
 (id isInteger and: [ id > 0 ]) ifFalse: [ self error: ''Invalid GitHub repository ID'' ].
 (seen includes: id) ifTrue: [ ^ nil ].
 seen add: id.
 analysis := self database: [ :db | self analysisAt: id on: db ].
 analysis ifNil: [
  analysis := self validatedAnalysis: (analyst value: repository) for: id.
  analysis := self database: [ :db |
   db execute: ''INSERT INTO repositories(id,full_name,analysis,analyzed_at)
    VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING''
    values: { id. repository at: ''fullName''. STONJSON toString: analysis. DateAndTime now asUTC asString }.
   self analysisAt: id on: db ] ].
 ^ Dictionary new at: ''repository'' put: repository; at: ''analysis'' put: analysis;
  at: ''status'' put: ''preview''; yourself'.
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
trending
