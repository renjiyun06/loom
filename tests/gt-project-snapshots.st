"Project snapshot regression in disposable conversation and snapshot stores."
| base store project snapshots reopened check collect draft recent turns first second
  fullLength oversizeError invalidError staleError winner other stores merged legacy refreshed |
base := FileLocator temp / ('loom-project-snapshots-test-' , UUID new asString).
store := LMConversationStore new directory: base / 'conversation'; yourself.
snapshots := LoomProjectSnapshots new directory: base / 'snapshots'; yourself.
project := LMProject id: 'alpha' name: 'Alpha' rootDirectory: base guide: nil sessionIds: #().
check := [ :condition :message | condition ifFalse: [ self error: message ] ].
draft := [ :body :sources | Dictionary new at: 'text' put: body;
 at: 'sourceSequences' put: sources; yourself ].

store initializeStorage.
store database: [ :db | db transaction: [
 1 to: 202 do: [ :sequence |
  | id projectId |
  id := 'turn-', sequence asString.
  projectId := sequence = 2 ifTrue: [ 'beta' ] ifFalse: [ 'alpha' ].
  store insertMessage: (Dictionary new at: 'id' put: id; at: 'sequence' put: sequence;
   at: 'text' put: ('Message ', sequence asString);
   at: 'createdAt' put: '2026-11-30T00:00:00Z'; yourself) on: db.
  store insertProjectIds: { projectId } forMessage: id on: db ] ] ].
recent := store recordsForProject: 'alpha' limit: 202.
check value: (recent size = 200 and: [ (recent first at: 'sequence') = 3 ])
 value: 'Recent history keeps its existing cap'.
collect := [ snapshots turnsFor: project chatIds: #('main') readFrom: [ :id | store ] ].
turns := collect value.
check value: ((turns collect: [ :turn | turn at: 'sequence' ]) = ({ 1 }, (3 to: 202) asArray))
 value: 'Snapshot history includes every project turn in order and excludes other projects'.

check value: (snapshots latestForId: project id) isNil value: 'A first lookup returns no snapshot'.
first := snapshots refreshProject: project collecting: collect using: [ :input |
 check value: input previous isNil value: 'The first run has no previous snapshot'.
 check value: (input project == project and: [ input turnCount = 201 ])
  value: 'The synthesizer receives the project and full captured history'.
 check value: (((input turnsFrom: 1 limit: 1) first at: 'userText') = 'Message 1' and: [
  (input turnsFrom: 201 limit: 20) size = 1 and: [ (input turnsFrom: 202 limit: 20) isEmpty ] ])
  value: 'The synthesizer can read the oldest turn and the final partial slice'.
 draft value: '# Alpha, first snapshot (#1, #202)' value: #(202 1 1) ].
check value: ((first at: 'turnCount') = 201 and: [ (first at: 'firstSequence') = 1 and: [
 (first at: 'lastSequence') = 202 and: [ (first at: 'sourceSequences') = #(1 202) ] ] ])
 value: 'The stored snapshot records its coverage and normalizes citations'.
reopened := LoomProjectSnapshots new directory: base / 'snapshots'; yourself.
check value: ((reopened latestForId: project id) = first and: [ (reopened latestForId: 'beta') isNil ])
 value: 'A new reader can retrieve the saved snapshot by its project ID'.

store replaceProjectIds: #('beta') forMessage: 'turn-1'.
check value: (LoomProjectSnapshots maximumTextLength = 4000) value: 'The snapshot budget is 4000 characters'.
fullLength := WideString new: 4000 withAll: $字.
second := snapshots refreshProject: project collecting: collect using: [ :input |
 check value: (input previous = first) value: 'A refresh receives the previous saved snapshot'.
 check value: (input turnCount = 200 and: [
  ((input turnsFrom: 1 limit: 1) first at: 'sequence') = 3 and: [
   ((input turnsFrom: 200 limit: 1) first at: 'sequence') = 202 ] ])
  value: 'A refresh rereads earlier project links even when the latest sequence is unchanged'.
 draft value: (String lf, fullLength, String lf) value: #(3) ].
check value: ((second at: 'version') ~= (first at: 'version') and: [
 (reopened latestForId: project id) = second ]) value: 'A successful refresh replaces the current snapshot'.
check value: ((second at: 'text') = fullLength)
 value: 'The full character budget is accepted after trimming surrounding whitespace'.

oversizeError := [
 snapshots refreshProject: project collecting: collect using: [ :input |
  draft value: (fullLength, '字') value: #(3) ].
 nil ] on: Error do: [ :error | error ].
check value: (oversizeError notNil and: [ (reopened latestForId: project id) = second ])
 value: 'An oversize draft is rejected without replacing the current snapshot'.

invalidError := [
 snapshots refreshProject: project collecting: collect using: [ :input |
  draft value: '# Alpha, cites a different project (#2)' value: #(2) ].
 nil ] on: Error do: [ :error | error ].
check value: (invalidError notNil and: [ (reopened latestForId: project id) = second ])
 value: 'A citation from another project is rejected without replacing the current snapshot'.

staleError := [
 snapshots refreshProject: project collecting: collect using: [ :outerInput |
  winner := reopened refreshProject: project collecting: collect using: [ :innerInput |
   draft value: '# Alpha, newer snapshot (#202)' value: #(202) ].
  draft value: '# Alpha, stale snapshot (#3)' value: #(3) ].
 nil ] on: Error do: [ :error | error ].
check value: (staleError notNil and: [ winner notNil and: [
 (reopened latestForId: project id) = winner ] ])
 value: 'A refresh that finishes after another saved version cannot overwrite it'.

"An existing main-only snapshot stays readable until a successful multi-chat refresh."
legacy := winner copy.
legacy removeKey: 'coverageByChat'; removeKey: 'sourceRefs'.
snapshots save: legacy replacing: (winner at: 'version').
other := LMConversationStore new directory: base / 'cedar'; yourself.
other initializeStorage.
other database: [ :db | db transaction: [
 1 to: 3 do: [ :seq |
  | id |
  id := 'cedar-', seq asString.
  other insertMessage: (Dictionary new at: 'id' put: id; at: 'sequence' put: seq;
   at: 'text' put: 'Cedar entry'; at: 'createdAt' put: (seq = 1
    ifTrue: [ '2026-11-30T08:30:00+09:00' ] ifFalse: [ '2026-11-30T00:00:00Z' ]); yourself) on: db.
  other insertProjectIds: { seq = 3 ifTrue: [ 'beta' ] ifFalse: [ 'alpha' ] } forMessage: id on: db ] ] ].
store replaceProjectIds: #('alpha') forMessage: 'turn-1'.
stores := { 'main' -> store. 'cedar' -> other } asDictionary.
collect := [ snapshots turnsFor: project chatIds: #('main' 'cedar') readFrom: [ :id | stores at: id ] ].
merged := collect value.
check value: ((merged first: 3) collect: [ :row | row at: 'sourceRef' ]) = #('cedar#1' 'cedar#2' 'main#1')
 value: 'Merge absolute times, then chat and numeric sequence for ties'.
check value: (merged size = 203 and: [ (merged collect: [ :row | row at: 'sourceRef' ]) asSet size = 203 ])
 value: 'Collect every linked message once even when local sequences overlap'.
refreshed := snapshots refreshProject: project collecting: collect using: [ :input |
 check value: input previous = legacy value: 'Read legacy snapshots without migrating them'.
 { 'text' -> 'Work in main#1 and cedar#1'. 'sourceRefs' -> #('main#1' 'cedar#1' 'main#1') } asDictionary ].
check value: ((refreshed at: 'sourceRefs') = #('cedar#1' 'main#1') and: [
 (refreshed includesKey: 'firstSequence') not and: [
 ((refreshed at: 'coverageByChat') at: 'cedar') = { 'turnCount' -> 2. 'firstSequence' -> 1. 'lastSequence' -> 2 } asDictionary ] ])
 value: 'Keep independent coverage and qualified citations'.
{ { 'sourceRefs' -> #('cedar#3') }. { 'sourceSequences' -> #(1) } } do: [ :fields |
 invalidError := [ snapshots refreshProject: project collecting: collect using: [ :input |
  fields asDictionary at: 'text' put: 'Invalid citation'; yourself ]. nil ] on: Error do: [ :error | error ].
 check value: (invalidError notNil and: [ (reopened latestForId: project id) = refreshed ])
  value: 'Reject a reference outside the project or an ambiguous bare sequence' ].
'GT project snapshots contract passed'
