"Project attribution regression in a disposable conversation database."
| base store reopened legacy audio text pending attachment source secondSource timestamp check
  submit reply counted rows linked materialStore materialA materialB entries materials stableIds projectClass project |
base := LoomIPC / 'temp' / ('project-links-test-' , UUID new asString).
base ensureCreateDirectory.
store := LMConversationStore new directory: base; yourself.
check := [ :condition :description | condition ifFalse: [ self error: description ] ].
timestamp := '2026-11-30T00:00:00Z'.

"Start with an existing database that predates project attribution."
legacy := 'legacy-turn'.
store database: [ :db |
 db execute: 'CREATE TABLE messages(id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, audio_id TEXT UNIQUE, data TEXT NOT NULL)'.
 db execute: 'CREATE TABLE replies(id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL)'.
 store insertMessage: (Dictionary new at: 'id' put: legacy; at: 'sequence' put: 1;
  at: 'text' put: 'Old user message'; at: 'createdAt' put: timestamp; yourself) on: db.
 db execute: 'INSERT INTO replies VALUES (?,?)' values: { legacy.
  STONJSON toString: (Dictionary new at: 'id' put: legacy; at: 'text' put: 'Old reply'; at: 'ok' put: true; yourself) } ].
store initializeStorage.
store initializeProjectLinks.
check value: (store projectIdsForMessage: legacy) isEmpty value: 'old replies load without project metadata'.
check value: (((store records first at: 'reply') at: 'text') = 'Old reply') value: 'old reply body survives additive migration'.

submit := [ :id :body :audioId :files | store submit: (Dictionary new
 at: 'id' put: id; at: 'text' put: body; at: 'audioId' put: audioId;
 at: 'files' put: files; at: 'createdAt' put: timestamp; yourself) ].
reply := [ :id :body :projects | Dictionary new at: 'id' put: id;
  at: 'text' put: body; at: 'ok' put: true; at: 'projectIds' put: projects; yourself ].
source := base / 'source.txt'.
source writeStreamDo: [ :stream | stream nextPutAll: 'attachment contents' ].
secondSource := base / 'another.txt'.
secondSource writeStreamDo: [ :stream | stream nextPutAll: 'another attachment' ].
audio := submit value: 'audio-turn' value: 'Audio caption' value: 'fixture-recording' value: { source fullName }.
store stageBrowserReply: (reply value: audio value: 'First final reply' value: #('alpha' 'beta' 'alpha')).
check value: (store projectIdsForMessage: audio) isEmpty value: 'staging does not publish project links'.
store saveReply: (store stagedBrowserReplyAt: audio).
check value: (store stagedBrowserReplyAt: audio) isNil value: 'final saving consumes the staging entry'.
check value: ((store projectIdsForMessage: audio) asSet = #('alpha' 'beta') asSet) value: 'one turn accepts two projects'.
store saveReply: (reply value: audio value: 'Late replay' value: #('gamma')).
check value: ((store projectIdsForMessage: audio) asSet = #('alpha' 'beta') asSet) value: 'replayed reply cannot change existing links'.

text := submit value: 'newer-turn' value: 'Newer user message' value: nil
 value: { secondSource fullName. source fullName }.
store saveReply: (reply value: text value: 'Newer reply' value: #('alpha')).
rows := store recordsForProject: 'alpha' limit: 2.
check value: ((rows collect: [ :each | each at: 'id' ]) asArray = { audio. text })
 value: 'project lookup returns pairs in chronology'.
check value: ((((store recordsForProject: 'alpha' limit: 1) first) at: 'id') = text)
 value: 'project lookup limits to the most recent turns'.
check value: ((rows first at: 'audioId') = 'fixture-recording' and: [
 (rows first at: 'text') = 'Audio caption' and: [
 ((rows first at: 'reply') at: 'text') = 'First final reply' ] ])
 value: 'project lookup preserves original audio metadata and reply body'.
check value: (((rows first at: 'projectIds') asSet) = #('alpha' 'beta') asSet)
 value: 'project lookup includes the projects of the whole turn'.
attachment := (rows first at: 'attachments') first.
check value: ((attachment at: 'name') = 'source.txt' and: [
 (base resolve: (attachment at: 'relativePath')) contents = 'attachment contents' ])
 value: 'project lookup resolves the attached file without cloning it'.

linked := store attachmentsForProject: 'alpha'.
check value: ((linked collect: [ :entry | entry at: 'name' ]) asArray = #('source.txt' 'another.txt' 'source.txt'))
 value: 'project attachments preserve message order and the order within each message'.
check value: ((linked collect: [ :entry | entry at: 'messageId' ]) asArray = { audio. text. text })
 value: 'project attachments retain source message identity'.
check value: ((linked collect: [ :entry | entry at: 'messageSequence' ]) asArray = {
 (rows first at: 'sequence'). (rows second at: 'sequence'). (rows second at: 'sequence') })
 value: 'project attachments retain source message sequences'.
check value: (((store attachmentsForProject: 'beta') collect: [ :entry | entry at: 'id' ]) asArray =
 { attachment at: 'id' })
 value: 'project attachments reuse the attachment identifier and filter by project'.

store replaceProjectIds: #('beta') forMessage: audio.
check value: ((store projectIdsForMessage: audio) asArray = #('beta'))
 value: 'correction keeps only the selected project'.
store saveReply: (reply value: audio value: 'Another replay' value: #('alpha')).
check value: (((store recordsForProject: 'alpha' limit: 2) collect: [ :each | each at: 'id' ]) asArray = { text })
 value: 'reply replay cannot undo a correction'.
check value: ((((store recordsForProject: 'beta' limit: 2) first at: 'reply') at: 'text') = 'First final reply')
 value: 'correction and replay preserve original reply'.
store replaceProjectIds: #() forMessage: audio.
check value: ((store projectIdsForMessage: audio) isEmpty and: [ (store recordsForProject: 'beta' limit: 2) isEmpty ])
 value: 'correction can remove all project associations'.
check value: (store attachmentsForProject: 'beta') isEmpty
 value: 'removing a project association removes its attachments from project lookup'.
check value: ([ store replaceProjectIds: #('alpha') forMessage: 'missing-turn'. false ] on: Error do: [ :error | true ])
 value: 'correction rejects missing source turn'.

pending := submit value: 'in-progress-turn' value: 'Pending user message' value: nil value: #().
store replaceProjectIds: #('beta') forMessage: pending.
store saveReply: (Dictionary new at: 'id' put: pending; at: 'text' put: 'Old in-flight reply'; yourself).
check value: ((store projectIdsForMessage: pending) asArray = #('beta'))
 value: 'an in-flight reply using the old contract preserves an assigned project'.
store replaceProjectIds: #() forMessage: pending.

reopened := LMConversationStore new directory: base; yourself.
reopened initializeStorage.
counted := reopened database: [ :db | (db execute: 'SELECT count(*) FROM message_projects') first asInteger ].
check value: (counted = 1 and: [ (reopened projectIdsForMessage: text) asArray = #('alpha') ])
 value: 'associations persist across reopening without duplicating rows'.
check value: ((reopened records collect: [ :each | each at: 'id' ]) asArray = { legacy. audio. text. pending })
 value: 'project attribution does not duplicate or reorder the original conversation'.

materialStore := LoomProjectMaterials new directory: base / 'project-materials'; yourself.
materialA := base / 'books-a' / 'same-name.pdf'.
materialB := base / 'books-b' / 'same-name.pdf'.
{ materialA. materialB } do: [ :file |
 file parent ensureCreateDirectory.
 file writeStreamDo: [ :stream | stream nextPutAll: file parent basename ] ].
entries := {
 Dictionary new at: 'file' put: materialA fullName; at: 'sourceFile' put: source fullName; yourself.
 Dictionary new at: 'file' put: materialB fullName; yourself }.
materialStore registerFiles: entries forProject: 'alpha'.
materials := materialStore materialsForProject: 'alpha'.
check value: (((materials collect: [ :each | each file fullName ]) asSet) = { materialA fullName. materialB fullName } asSet
 and: [ materials allSatisfy: [ :each | each name = 'same-name.pdf' ] ])
 value: 'independent files with the same basename remain separate materials'.
check value: (((materials detect: [ :each | each file fullName = materialA fullName ]) sourceFile fullName) = source fullName)
 value: 'a registered material preserves its original file reference'.
check value: (materialStore materialsForProject: 'beta') isEmpty
 value: 'materials are isolated by project'.
stableIds := (materials collect: [ :each | each id ]) asSet.
materialStore registerFiles: entries forProject: 'alpha'.
check value: (((materialStore materialsForProject: 'alpha') collect: [ :each | each id ]) asSet = stableIds)
 value: 'repeated registration preserves the material identifiers'.
check value: ([
 materialStore registerFiles: { entries first. Dictionary new at: 'file' put: (base / 'missing.pdf') fullName; yourself }
  forProject: 'beta'.
 false ] on: Error do: [ :error | true ])
 value: 'material registration rejects a missing file'.
check value: (materialStore materialsForProject: 'beta') isEmpty
 value: 'a failed material batch leaves no partial registrations'.
check value: (materialStore descriptionFor: materials first id) isNil value: 'legacy materials have no description'.
projectClass := LMProject newAnonymousSubclass.
projectClass compile: 'materialStore ^ LoomProjectMaterials new directory: ', materialStore databaseFile parent fullName storeString, ' asFileReference; yourself'.
project := projectClass id: 'alpha' name: '测试' rootDirectory: base guide: nil sessionIds: #().
project registerDescription: materialA fullName forMaterial: materials first id.
check value: ((materialStore descriptionFor: materials first id) includesKey: 'directory') not value: 'a single entry grants just the file'.
project registerDescription: materialB basename forMaterial: materials first id inDirectory: materialB parent fullName.
check value: ((materialStore descriptionFor: materials first id) at: 'directory') = materialB parent fullName value: 'a directory registration includes its scope'.
check value: ([project registerDescription: materialB fullName forMaterial: materials first id inDirectory: materialA parent fullName. false]
 on: Error do: [:error | true]) value: 'reject entries outside the selected directory'.
check value: (((LoomProjectMaterials new directory: materialStore databaseFile parent; yourself)
 descriptionFor: materials first id) at: 'file') = materialB fullName value: 'description replacement survives reopening the store'.
check value: (materialStore descriptionFor: materials last id) isNil value: 'descriptions belong to one material ID'.
'GT project links contract passed'
