"Run in a ready image. Both conversations and every write are disposable."
| base store other chat check submit save before liked note stale cleared page |
base := LoomIPC / 'temp' / ('reply-feedback-' , UUID new asString).
check := [ :condition :description | condition ifFalse: [ self error: description ] ].
base ensureCreateDirectory.
[
 store := LMConversationStore new directory: base / 'first'; initializeStorage; yourself.
 other := LMConversationStore new directory: base / 'second'; initializeStorage; yourself.
 submit := [ :target :id :status |
  target submit: (Dictionary new at: 'id' put: id; at: 'text' put: 'Question';
    at: 'createdAt' put: '2026-12-14T00:00:00Z'; yourself).
  target saveReply: (Dictionary new at: 'id' put: id; at: 'text' put: 'Answer';
   at: 'ok' put: status ~= #failed; at: 'cancelled' put: status = #cancelled; yourself) ].
 submit value: store value: 'turn' value: #ok.
 submit value: other value: 'turn' value: #ok.
 submit value: store value: 'failed' value: #failed.
 submit value: store value: 'cancelled' value: #cancelled.
 before := store records.
 chat := LMNamedChatConversation new instVarNamed: #chatStore put: store; yourself.
 save := [ :id :json | LMWebChatScope value: chat during: [
  LMWebConversation saveReplyFeedback: (STONJSON fromString: json) forMessage: id ] ].
 #('missing' 'failed' 'cancelled') do: [ :id |
  check value: (save value: id value: '{"revision":0,"liked":true}') isNil value: 'invalid reply accepted' ].
 liked := save value: 'turn' value: '{"revision":0,"liked":true}'.
 check value: ((liked at: 'ok') and: [ (liked at: 'feedback') at: 'liked' ]) value: 'like was not saved'.
 check value: (save value: 'turn' value: '{"revision":0,"liked":true}') = liked value: 'duplicate changed data'.
 note := save value: 'turn' value: '{"revision":1,"text":"  反馈 ''🚲''  "}'.
 check value: ((note at: 'feedback') at: 'text') = '反馈 ''🚲''' value: 'text changed'.
 check value: ((note at: 'feedback') at: 'liked') value: 'note removed like'.
 stale := save value: 'turn' value: '{"revision":1,"text":"old"}'.
 check value: ((stale at: 'ok') not and: [ (stale at: 'feedback') = (note at: 'feedback') ]) value: 'stale update won'.
 check value: (other replyFeedbackFor: 'turn') isNil value: 'crossed chat boundary'.
 store := LMConversationStore new directory: base / 'first'; initializeStorage; yourself.
 chat instVarNamed: #chatStore put: store.
 check value: (store replyFeedbackFor: 'turn') = (note at: 'feedback') value: 'not persisted'.
 page := LMWebChatScope value: chat during: [
  LMWebConversation pageWithLimit: 20 before: nil displayIds: {nil. nil} ].
 check value: (((page at: 'messages') select: [ :m | m includesKey: 'feedback' ]) collect: [ :m | m at: 'feedback' ])
  = { note at: 'feedback' } value: 'only successful final replies should include feedback'.
 save value: 'turn' value: '{"revision":2,"text":"updated"}'.
 save value: 'turn' value: '{"revision":3,"liked":false}'.
 check value: ((store replyFeedbackFor: 'turn') at: 'text') = 'updated' value: 'unlike removed note'.
 cleared := (save value: 'turn' value: '{"revision":4,"text":""}') at: 'feedback'.
 check value: ((cleared at: 'liked') not and: [ (cleared at: 'text') isEmpty and: [
  (cleared at: 'revision') = 5 ] ]) value: 'clear lost revision'.
 check value: store records = before value: 'feedback changed chat history'.
 true
] ensure: [ base ensureDeleteAll ].
