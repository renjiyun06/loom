"Project-scoped access to directly registered material and source conversations."
| material store |
material := (Object << #LMProjectMaterial
 slots: #(id name file sourceFile messageId messageSequence); package: 'Loom-Application') install.
material comment: '项目资料通过稳定 ID 定位。description 返回可选的资料说明入口，供会话读取对原资料逐步积累的认识、用途与出处。向所属项目发送 registerDescription:forMaterial:，多文件说明使用 registerDescription:forMaterial:inDirectory:。详见工作区《业务程序目录》的「资料说明」。'.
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
material compile: 'description
 "An optional live entry file, shared by all references to this material ID."
 ^ LoomProjectMaterials defaultJob descriptionFor: self id'.

store := (Object << #LoomProjectMaterials slots: #(directory); package: 'Loom-Application') install.
store class compile: 'defaultJob
 ^ self new directory: ExperimentRoot / ''state'' / ''project-materials''; yourself'.
store compile: 'directory: aDirectory directory := aDirectory'.
store compile: 'databaseFile ^ directory / ''materials.sqlite'''.
store compile: 'database: operation
 ^ LMExecution nativeStateCritical: [ LMSqliteDatabase new during: operation on: self databaseFile ]'.
store compile: 'descriptionFor: materialId
 self databaseFile exists ifFalse: [ ^ nil ].
 ^ self database: [ :db |
  (db execute: ''SELECT 1 FROM sqlite_master WHERE type=''''table'''' AND name=''''material_descriptions'''''')
   ifEmpty: [ nil ] ifNotEmpty: [
    (db execute: ''SELECT data FROM material_descriptions WHERE material_id=?'' values: { materialId })
     ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ] ] ]'.
store compile: 'saveDescription: reference forMaterial: materialId
 directory ensureCreateDirectory.
 self database: [ :db | db transaction: [
  db execute: ''CREATE TABLE IF NOT EXISTS material_descriptions (material_id TEXT PRIMARY KEY, data TEXT NOT NULL)''.
  db execute: ''INSERT INTO material_descriptions(material_id,data) VALUES (?,?)
   ON CONFLICT(material_id) DO UPDATE SET data=excluded.data'' values: { materialId. STONJSON toString: reference } ] ].
 ^ reference'.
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
LMProject compile: 'materialStore ^ LoomProjectMaterials defaultJob'.
LMProject compile: 'registerMaterialFiles: entries
 ^ self materialStore registerFiles: entries forProject: self id'.
LMProject compile: 'registerDescription: entry forMaterial: materialId
 ^ self registerDescription: entry forMaterial: materialId inDirectory: nil'.
LMProject compile: 'registerDescription: entry forMaterial: materialId inDirectory: folder
 "A single file, or an entry relative to a dedicated directory whose files can be opened by readers."
 | base file reference |
 (self materials anySatisfy: [ :each | each id = materialId ]) ifFalse: [ self error: ''找不到本项目的资料 ID'' ].
 base := folder ifNil: [ self rootDirectory ] ifNotNil: [ self rootDirectory resolve: folder asFileReference path ].
 file := base resolve: entry asFileReference path.
 file := file canonicalize.
 file isFile ifFalse: [ self error: ''找不到资料说明入口文件'' ].
 reference := Dictionary new at: ''file'' put: file fullName; yourself.
 folder ifNotNil: [
  (base canonicalize containsReference: file) ifFalse: [ self error: ''资料说明入口必须位于所选目录中'' ].
  reference at: ''directory'' put: base canonicalize fullName ].
 ^ self materialStore saveDescription: reference forMaterial: materialId'.
LMProject compile: 'materials
 | registered attachments |
 registered := self materialStore materialsForProject: self id.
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
