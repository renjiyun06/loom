"Codex thread context snapshots and account usage for the conversation toolbar."
| usage registry |
registry := LMNativeSessionRegistry.
registry compile: 'initializeUsageStorage
 self database: [ :db |
  db execute: ''CREATE TABLE IF NOT EXISTS loom_thread_usage (thread_id TEXT PRIMARY KEY, data TEXT NOT NULL)''.
  db execute: ''CREATE INDEX IF NOT EXISTS loom_bindings_by_thread ON bindings(thread_id) WHERE thread_id IS NOT NULL'' ]'.
registry compile: 'tokenUsageAt: thread
 ^ self database: [ :db | self record: ''SELECT data FROM loom_thread_usage WHERE thread_id=?'' values: { thread } on: db ]'.
registry compile: 'saveTokenUsage: snapshot for: thread
 self database: [ :db | db transaction: [ | previous |
  previous := self record: ''SELECT data FROM loom_thread_usage WHERE thread_id=?'' values: {thread} on: db.
  db execute: ''INSERT INTO loom_thread_usage(thread_id,data) VALUES (?,?)
   ON CONFLICT(thread_id) DO UPDATE SET data=excluded.data'' values: { thread. STONJSON toString: snapshot }.
  (previous isNil or: [ (previous at: ''recent'' ifAbsent: [ nil ]) ~= (snapshot at: ''recent'' ifAbsent: [ nil ]) or: [
   (previous at: ''window'' ifAbsent: [ nil ]) ~= (snapshot at: ''window'' ifAbsent: [ nil ]) ] ]) ifTrue: [
    self touchWebOverviewWhere: ''session_id IN (SELECT s.id FROM bindings b JOIN loom_sessions s
     ON s.client_key=b.client_key WHERE b.thread_id=?)'' values: {thread} on: db ] ] ]'.
usage := (Object << #LMCodexUsage slots: #(transport registry threads account nextRead generation); package: 'Loom-Codex') install.
#(refreshDaily refresh:every: recentDays:) do: [ :selector |
 (usage includesSelector: selector) ifTrue: [ usage removeSelector: selector ] ].
usage compile: 'initializeWith: connection registry: storage
 transport := connection. registry := storage.
 registry initializeUsageStorage.
 threads := Dictionary new.
 generation := 0.
 account := Dictionary new. nextRead := Dictionary new'.
usage compile: 'acceptTokenUsage: event
 | thread info last total window recent cumulative snapshot |
 thread := event at: ''threadId'' ifAbsent: [ nil ].
 info := event at: ''tokenUsage'' ifAbsent: [ ^ self ].
 (thread isString and: [ info isDictionary ]) ifFalse: [ ^ self ].
 last := info at: ''last'' ifAbsent: [ ^ self ].
 total := info at: ''total'' ifAbsent: [ ^ self ].
 window := info at: ''modelContextWindow'' ifAbsent: [ nil ].
 recent := last at: ''totalTokens'' ifAbsent: [ nil ].
 cumulative := total at: ''totalTokens'' ifAbsent: [ nil ].
 (recent isInteger and: [ cumulative isInteger and: [ recent >= 0 and: [ cumulative >= 0 ] ] ]) ifFalse: [ ^ self ].
 snapshot := Dictionary new at: ''recent'' put: recent; at: ''total'' put: cumulative;
  at: ''window'' put: ((window isInteger and: [ window > 0 ]) ifTrue: [ window ] ifFalse: [ nil ]); yourself.
 (threads at: thread ifAbsent: [ nil ]) = snapshot ifTrue: [ ^ self ].
 registry saveTokenUsage: snapshot for: thread.
 threads at: thread put: snapshot'.
usage compile: 'threadSnapshot: thread
 ^ thread ifNotNil: [ threads at: thread ifAbsentPut: [ registry tokenUsageAt: thread ] ]'.
usage compile: 'resetAccount
 generation := generation + 1.
 account := Dictionary new. nextRead := Dictionary new'.
usage compile: 'refreshRates
 | method now observed |
 method := ''account/rateLimits/read''.
 now := DateAndTime now.
 (now < (nextRead at: method ifAbsent: [ now ])) ifTrue: [ ^ self ].
 nextRead at: method put: now + 60 seconds.
 observed := generation.
 [ | result |
  result := [ transport rpc: method params: nil timeout: 10 ] on: Error do: [ :error | nil ].
  observed = generation ifTrue: [
   result ifNil: [ nextRead at: method put: DateAndTime now + 30 seconds ]
    ifNotNil: [ account at: method put: result ] ] ] fork'.
usage compile: 'meteredLimits: rates
 | buckets |
 rates ifNil: [ ^ Dictionary new ].
 buckets := rates at: ''rateLimitsByLimitId'' ifAbsent: [ nil ].
 ^ (buckets ifNotNil: [ buckets at: ''codex'' ifAbsent: [ nil ] ])
  ifNil: [ rates at: ''rateLimits'' ifAbsent: [ Dictionary new ] ]'.
usage compile: 'snapshotFor: thread
 | limits windows |
 self refreshRates.
 limits := self meteredLimits: (account at: ''account/rateLimits/read'' ifAbsent: [ nil ]).
 windows := (#(''primary'' ''secondary'') collect: [ :field | limits at: field ifAbsent: [ nil ] ]) reject: #isNil.
 ^ Dictionary new at: ''context'' put: (self threadSnapshot: thread);
  at: ''weekly'' put: (windows detect: [ :each | (each at: ''windowDurationMins'' ifAbsent: [ nil ]) = 10080 ] ifNone: [ nil ]);
  yourself'.
usage
