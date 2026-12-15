"Use a fresh client for each call. No live Chat, board edits or model calls."
| space client turn first second verify plain speech |
verify := [ :ok :why | ok ifFalse: [ self error: why ] ].
space := LoomBoardSpace newAnonymousSubclass.
space class compile: 'request: spec
 (spec at: ''operation'') = ''context'' ifTrue: [ ^ spec ].
 ((spec at: ''operation'') = ''correct'' and: [ (spec at: ''token'') = ''spoken'' and: [
   (spec at: ''corrections'') = #(''云汐'') ] ]) ifFalse: [ self error: ''wrong correction'' ].
 ^ {''instruction'' -> ''云汐 2 号''} asDictionary'.
client := Object newAnonymousSubclass.
client compile: 'reviseBoard: input usingContext: context
 ^ context'.
client compile: 'correctAndReviseBoard: input usingContext: context publishCorrection: publish
 | query |
 query := context searchChat: ''角柜'' before: 7.
 (query at: ''lookup'') = ''search'' ifFalse: [ self error: ''missing pre-correction history'' ].
 publish value: #(''云汐'').
 ^ context'.
turn := {'session' -> 'main'. 'id' -> 'board'} asDictionary.
first := space revise: turn using: client new token: 'plain'.
plain := first linkedChat.
verify value: ((plain at: 'lookup') = 'linked' and: [ (plain at: 'token') = 'plain' ]) value: 'plain history'.
turn at: 'instruction' put: '云西 2 号'; at: 'speechFragments' put: #('云西').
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
'OK: independent board contexts, history scope, voice correction callback'
