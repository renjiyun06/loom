| joke runs |
joke := (Object << #LoomJoke slots: #(); package: 'Loom-Application') install.
joke class compile: 'runIn: execution
 "Use this program to exercise callbacks to the main Loom session."
 ^ (LoomCodex session: #main) ask: ''请讲一个笑话。'''.
runs := (Object << #LMCanvasJokeRuns slots: #(file mutex worker activeId); package: 'Loom-Application') install.
runs compile: 'initializeAt: directory
 directory ensureCreateDirectory.
 file := directory / ''runs.sqlite''.
 mutex := Mutex new.
 self database: [ :db |
  db execute: ''CREATE TABLE IF NOT EXISTS joke_runs(
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, status TEXT NOT NULL, text TEXT, error TEXT)''.
  db execute: ''CREATE UNIQUE INDEX IF NOT EXISTS one_running_joke ON joke_runs(status) WHERE status=''''running'''''' ]'.
runs compile: 'database: operation
 ^ mutex critical: [
  LMExecution nativeStateCritical: [ LMSqliteDatabase new during: operation on: file ] ]'.
runs compile: 'reconcileOn: db
 "A checkpoint may predate a run that is already present on disk."
 | liveId |
 liveId := (worker notNil and: [ worker isTerminated not ]) ifTrue: [ activeId ].
 db execute: ''UPDATE joke_runs SET status=''''failed'''',error=? WHERE status=''''running'''' AND id IS NOT ?''
  values: { ''运行已中断，可以重新播放。''. liveId }'.
runs compile: 'query
 ^ ''SELECT json_object(''''id'''',id,''''startedAt'''',started_at,''''status'''',status,''''text'''',text,''''error'''',error) FROM joke_runs'''.
runs compile: 'recent
 ^ self database: [ :db |
  self reconcileOn: db.
  (db execute: self query, '' ORDER BY rowid DESC LIMIT 8'') collect: [ :json | STONJSON fromString: json ] ]'.
runs compile: 'start: id
 ^ self database: [ :db | | existing run |
  self reconcileOn: db.
  existing := db execute: self query, '' WHERE id=? OR status=''''running'''' ORDER BY (id=?) DESC LIMIT 1'' values: { id. id }.
  existing ifNotEmpty: [ STONJSON fromString: existing first ] ifEmpty: [
   run := Dictionary new at: ''id'' put: id; at: ''startedAt'' put: DateAndTime now asString; at: ''status'' put: ''running''; yourself.
   db execute: ''INSERT INTO joke_runs(id,started_at,status) VALUES (?,?,?)'' values: { id. run at: ''startedAt''. ''running'' }.
   activeId := id.
   worker := [ self execute: run ] newProcess.
   worker name: ''LoomJoke canvas run''; resume.
   run ] ]'.
runs compile: 'execute: run
 | text failure fields |
 fields := Dictionary new at: ''source'' put: ''业务画布''; at: ''title'' put: ''LoomJoke 讲个笑话'';
  at: ''businessType'' put: ''joke''; at: ''businessId'' put: (run at: ''id''); yourself.
 [ text := LMCallDescription value: fields during: [ LoomJoke runIn: run ].
   (text isString and: [ text trimBoth isNotEmpty ]) ifFalse: [ self error: ''程序没有返回笑话正文。'' ] ]
  on: Error do: [ :error | failure := error messageText truncateTo: 300. text := nil ].
 self database: [ :db |
  db execute: ''UPDATE joke_runs SET status=?,text=?,error=? WHERE id=? AND status=''''running''''''
   values: { failure ifNil: [ ''completed'' ] ifNotNil: [ ''failed'' ]. text. failure. run at: ''id'' } ]'.
Smalltalk globals at: #LoomCanvasJokeRuns ifAbsentPut: [
 runs new initializeAt: ExperimentRoot / 'state' / 'joke'; yourself ].
joke
