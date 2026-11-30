"Project-scoped access to directly registered material and source conversations."
| material store |
material := (Object << #LMProjectMaterial
 slots: #(id name file sourceFile messageId messageSequence); package: 'Loom-Application') install.
material class compile: 'fromRecord: record
 ^ self new initializeFrom: record'.
material compile: 'initializeFrom: record
 id := record at: ''id''.
 name := record at: ''name''.
 file := (record at: ''file'') asFileReference.
 sourceFile := (record at: ''sourceFile'' ifAbsent: [ nil ]) ifNotNil: [ :path | path asFileReference ].
 messageId := record at: ''messageId'' ifAbsent: [ nil ].
 messageSequence := record at: ''messageSequence'' ifAbsent: [ nil ].
 ^ self'.
material compile: 'id ^ id'.
material compile: 'name ^ name'.
material compile: 'file ^ file'.
material compile: 'sourceFile ^ sourceFile'.
material compile: 'messageId ^ messageId'.
material compile: 'messageSequence ^ messageSequence'.

store := (Object << #LoomProjectMaterials slots: #(directory); package: 'Loom-Application') install.
store class compile: 'defaultJob
 ^ self new directory: ExperimentRoot / ''state'' / ''project-materials''; yourself'.
store compile: 'directory: aDirectory directory := aDirectory'.
store compile: 'databaseFile ^ directory / ''materials.sqlite'''.
store compile: 'database: operation
 ^ LMExecution nativeStateCritical: [ LMSqliteDatabase new during: operation on: self databaseFile ]'.
store compile: 'materialsForProject: projectId
 self databaseFile exists ifFalse: [ ^ #() ].
 ^ self database: [ :db |
  (db execute: ''SELECT 1 FROM sqlite_master WHERE type=''''table'''' AND name=''''project_materials'''''')
   ifEmpty: [ #() ] ifNotEmpty: [ self materialsForProject: projectId on: db ] ]'.
store compile: 'materialsForProject: projectId on: db
 ^ (db execute: ''SELECT data FROM project_materials WHERE project_id=? ORDER BY file''
   values: { projectId }) collect: [ :json | LMProjectMaterial fromRecord: (STONJSON fromString: json) ]'.
store compile: 'registerFiles: entries forProject: projectId
 "Register existing file references atomically, preserving the identity of previously registered paths."
 | records |
 records := entries collect: [ :entry | | file source |
  file := (entry at: ''file'') asFileReference asAbsolute.
  file isFile ifFalse: [ self error: ''找不到项目资料文件 '', file fullName ].
  source := (entry at: ''sourceFile'' ifAbsent: [ nil ])
   ifNotNil: [ :path | path asFileReference asAbsolute fullName ].
  Dictionary new
   at: ''id'' put: UUID new asString;
   at: ''name'' put: file basename;
   at: ''file'' put: file fullName;
   at: ''sourceFile'' put: source;
   yourself ].
 records ifEmpty: [ ^ self materialsForProject: projectId ].
 directory ensureCreateDirectory.
 ^ self database: [ :db | db transaction: [
  db execute: ''CREATE TABLE IF NOT EXISTS project_materials (
   project_id TEXT NOT NULL, file TEXT NOT NULL COLLATE NOCASE, data TEXT NOT NULL, PRIMARY KEY(project_id,file))''.
  records do: [ :record |
   db execute: ''INSERT INTO project_materials(project_id,file,data) VALUES (?,?,?)
    ON CONFLICT(project_id,file) DO NOTHING''
    values: { projectId. record at: ''file''. STONJSON toString: record } ].
  self materialsForProject: projectId on: db ] ]'.

LMProject compile: 'recentMessages: limit
 ^ LoomConversation recordsForProject: self id limit: limit'.
LMProject compile: 'registerMaterialFiles: entries
 ^ LoomProjectMaterials defaultJob registerFiles: entries forProject: self id'.
LMProject compile: 'materials
 | registered attachments |
 registered := LoomProjectMaterials defaultJob materialsForProject: self id.
 attachments := (LoomConversation attachmentsForProject: self id) collect: [ :attachment |
  LMProjectMaterial fromRecord: (attachment copy
   at: ''file'' put: (LoomConversation fileForAttachment: attachment) fullName;
   yourself) ].
 ^ registered, attachments'.
LMProject compile: 'gtMaterialsFor: aView
 <gtView>
 ^ aView columnedList
  title: ''资料'';
  priority: 20;
  items: [ self materials ];
  column: ''名称'' text: [ :entry | entry name ];
  column: ''文件'' text: [ :entry | entry file fullName ]'.
LMProject compile: 'gtRecentMessagesFor: aView
 <gtView>
 ^ aView columnedList
  title: ''最近对话'';
  priority: 25;
  items: [ self recentMessages: 30 ];
  column: ''消息序号'' text: [ :message | (message at: ''sequence'') asString ];
  column: ''消息'' text: [ :message |
   (message at: ''correctedTranscript'' ifAbsent: [ message at: ''text'' ifAbsent: [ '''' ] ]) truncateTo: 160 ]'.

store
