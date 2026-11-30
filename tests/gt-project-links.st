"Project attribution regression in a disposable conversation database."
| base store reopened legacy audio text pending attachment source timestamp check
  submit reply counted rows |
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
audio := submit value: 'audio-turn' value: 'Audio caption' value: 'fixture-recording' value: { source fullName }.
store stageBrowserReply: (reply value: audio value: 'First final reply' value: #('alpha' 'beta' 'alpha')).
check value: (store projectIdsForMessage: audio) isEmpty value: 'staging does not publish project links'.
store saveReply: (store stagedBrowserReplyAt: audio).
check value: (store stagedBrowserReplyAt: audio) isNil value: 'final saving consumes the staging entry'.
check value: ((store projectIdsForMessage: audio) asSet = #('alpha' 'beta') asSet) value: 'one turn accepts two projects'.
store saveReply: (reply value: audio value: 'Late replay' value: #('gamma')).
check value: ((store projectIdsForMessage: audio) asSet = #('alpha' 'beta') asSet) value: 'replayed reply cannot change existing links'.

text := submit value: 'newer-turn' value: 'Newer user message' value: nil value: #().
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
'GT project links contract passed'
