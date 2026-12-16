"Use a fresh client for each call. No live Chat, board edits or model calls."
| space client turn first second verify plain speech context ref retry |
verify := [ :ok :why | ok ifFalse: [ self error: why ] ].
space := LoomBoardSpace newAnonymousSubclass.
space class compile: 'dictation: id
 id = ''lost'' ifTrue: [ ^ {''state'' -> ''failed''} asDictionary ].
 id = ''audio'' ifFalse: [ self error: ''wrong audio'' ].
 ^ {''state'' -> ''completed''. ''text'' -> ''云西 2 号''} asDictionary'.
space class compile: 'request: spec
 (spec at: ''operation'') = ''context'' ifTrue: [ ^ spec ].
 (spec at: ''operation'') = ''transcribe'' ifTrue: [
   ((spec at: ''token'') = ''spoken'' and: [ (spec at: ''text'') = ''云西 2 号'' ])
     ifFalse: [ self error: ''wrong transcription'' ].
   ^ {''instruction'' -> (spec at: ''text''). ''speechFragments'' -> {spec at: ''text''}} asDictionary ].
 ((spec at: ''operation'') = ''correct'' and: [ (spec at: ''token'') = ''spoken'' and: [
   (spec at: ''corrections'') = #(''云汐 2 号'') ] ]) ifFalse: [ self error: ''wrong correction'' ].
 ^ {''instruction'' -> ''云汐 2 号''} asDictionary'.
client := Object newAnonymousSubclass.
client compile: 'reviseBoard: input usingContext: context
 ^ context'.
client compile: 'correctAndReviseBoard: input usingContext: context publishCorrection: publish
 | query |
 query := context searchChat: ''角柜'' before: 7.
 (query at: ''lookup'') = ''search'' ifFalse: [ self error: ''missing pre-correction history'' ].
 publish value: #(''云汐 2 号'').
 ^ context'.
turn := {'session' -> 'main'. 'id' -> 'board'} asDictionary.
space resolveSpeech: turn token: 'plain'.
first := space revise: turn using: client new token: 'plain'.
plain := first linkedChat.
verify value: ((plain at: 'lookup') = 'linked' and: [ (plain at: 'token') = 'plain' ]) value: 'plain history'.
verify value: ([ space resolveSpeech: {'dictationId' -> 'lost'} asDictionary token: 'lost'. false ]
 on: Error do: [ :e | e messageText = '画板录音转写未完成。' ]) value: 'failed recording must not be submitted as a blank turn'.
turn at: 'dictationId' put: 'audio'.
space resolveSpeech: turn token: 'spoken'.
verify value: ((turn includesKey: 'dictationId') not and: [ (turn at: 'speechFragments') = #('云西 2 号') ])
 value: 'missing background transcript'.
second := space revise: turn using: client new token: 'spoken'.
speech := second searchChat: '角柜' before: 7.
verify value: (first ~~ second and: [ (speech at: 'token') = 'spoken' ]) value: 'reused context'.
verify value: ((speech at: 'session') = 'main' and: [ (speech at: 'id') = 'board' ]) value: 'wrong owner'.
verify value: ((speech at: 'before') = 7 and: [ (speech at: 'query') = '角柜' ]) value: 'search cursor'.
verify value: ((turn at: 'instruction') = '云汐 2 号' and: [ (turn at: 'originalInstruction') = '云西 2 号' ])
 value: 'lost correction'.
verify value: ((turn includesKey: 'token') not and: [ (turn includesKey: 'context') not ]) value: 'turn payload leaked history'.
verify value: (((second readChat: 'message') at: 'query') = 'message') value: 'read message'.
verify value: ((second boardHistory at: 'ref') = {'source' -> 'space'. 'id' -> 'board'} asDictionary)
 value: 'board reference'.
verify value: (((second readBoardRevision: 2) at: 'revision') = 2) value: 'board revision'.
context := LMReplyContext newAnonymousSubclass.
context compile: 'boardRequest: action spec: spec
 ^ spec copy at: ''action'' put: action; yourself'.
context := context new.
ref := {'session' -> 'main'. 'id' -> 'board'. 'source' -> 'space'. 'revision' -> 1} asDictionary.
verify value: ((context archiveBoard: ref) = {'action' -> 'archive'. 'ref' -> ref} asDictionary) value: 'archive target'.
verify value: ((context restoreBoard: ref) = {'action' -> 'restore'. 'ref' -> ref} asDictionary) value: 'restore target'.
verify value: (((context searchArchivedBoards: '') at: 'offset') = 0) value: 'first archive page'.
verify value: ((context searchArchivedBoards: '书桌' offset: 30) =
 {'action' -> 'archived'. 'query' -> '书桌'. 'offset' -> 30} asDictionary) value: 'archive query and cursor'.
"Exercise the worker boundary with a local receipt in place of a live token and model."
space class compile: 'workspace: kind token: fixture document: unused
 kind = ''claim'' ifFalse: [ self error: ''mock turn failed'' ].
 ^ fixture at: ''turn'''.
space class compile: 'revise: input using: unused token: fixture
 (fixture at: ''archive'') ifTrue: [ input at: ''archive'' put: true ].
 ^ input at: ''document'''.
space class compile: 'request: spec
 (spec at: ''token'') at: ''result'' put: (spec at: ''archive'').
 ^ Dictionary new'.
#(false true) do: [ :flag | | fixture |
 fixture := { 'archive' -> flag. 'turn' -> (ref copy at: 'title' put: '测试'; at: 'document' put: Dictionary new; yourself) } asDictionary.
 space processTurn: fixture.
 verify value: ((fixture at: 'result') = flag) value: 'worker archive flag' ].
"A dialog reply is separate from both the returned document and Chat."
space class compile: 'revise: input using: unused token: fixture
 input at: ''dialogReply'' put: ''框内回复''.
 ^ input at: ''document'''.
space class compile: 'request: spec
 (spec at: ''token'') at: ''response'' put: (spec at: ''dialogReply'').
 ^ Dictionary new'.
retry := { 'turn' -> (ref copy at: 'title' put: '对话'; at: 'document' put: Dictionary new; yourself) } asDictionary.
space processTurn: retry.
verify value: ((retry at: 'response') = '框内回复') value: 'missing board dialog reply'.
"One repair on the same claim, after the corrected dictation has been published."
space class compile: 'revise: input using: unused token: fixture
 (input includesKey: ''sizeError'') ifFalse: [
   input at: ''instruction'' put: ''宽400''.
   ^ ''first answer'' ].
 ((input at: ''instruction'') = ''宽400'' and: [
   (input at: ''rejectedDocument'') = ''first answer'' and: [
   (input includesKey: ''speechFragments'') not ] ]) ifFalse: [ self error: ''lost size correction'' ].
 ^ ''fixed answer'''.
space class compile: 'request: spec
 | fixture |
 fixture := spec at: ''token''.
 (spec at: ''allowCorrection'') ifTrue: [
   (fixture includesKey: ''rejected'') ifTrue: [ self error: ''duplicate correction'' ].
   fixture at: ''rejected'' put: (spec at: ''document'').
   ^ {''sizeError'' -> ''wrong width''} asDictionary ].
 fixture at: ''result'' put: (spec at: ''document'').
 ^ Dictionary new'.
retry := { 'turn' -> (ref copy at: 'title' put: '修正'; at: 'speechFragments' put: #('宽四百'); yourself) } asDictionary.
space processTurn: retry.
verify value: ((retry at: 'rejected') = 'first answer' and: [ (retry at: 'result') = 'fixed answer' ])
 value: 'retry must replace only the invalid answer'.
'OK: independent board contexts, history scope, background speech, correction callback, archive and size repair'
