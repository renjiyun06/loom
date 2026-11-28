"Conversations between named Loom sessions, retained in the image."
| conversation registry |
conversation := (Object << #LMSessionConversation
 slots: #(firstSessionId secondSessionId history historyLock sendLock);
 package: 'Loom-Application') install.
conversation comment: 'A conversation keeps the messages between two stable Loom session IDs in order. Each entry has a sequence, sender ID, original text, optional reply-to sequence and UTC sent time. The conversation belongs to the two Loom sessions and survives changes of their underlying Codex threads.'.
conversation compile: 'initializeFirst: firstId second: secondId
 firstSessionId := firstId copy.
 secondSessionId := secondId copy.
 history := OrderedCollection new.
 historyLock := Mutex new.
 sendLock := Mutex new.
 ^ self'.
conversation compile: 'messages
 ^ historyLock critical: [ (history collect: [ :each | self snapshotOf: each ]) asArray ]'.
conversation compile: 'snapshotOf: entry
 | snapshot |
 snapshot := Dictionary new.
 entry keysAndValuesDo: [ :key :value |
  snapshot at: key put: (value isString ifTrue: [ value copy ] ifFalse: [ value ]) ].
 ^ snapshot'.
conversation compile: 'append: text from: sender replyingTo: sequence
 ^ historyLock critical: [ | entry |
  entry := Dictionary new at: ''sequence'' put: history size + 1;
   at: ''sender'' put: sender copy; at: ''text'' put: text copy;
   at: ''replyTo'' put: sequence; at: ''sentAt'' put: DateAndTime now asUTC asString; yourself.
  history add: entry.
  entry ]'.
conversation compile: 'send: text from: identifier
 "Send from an independent GT process. Keep an outgoing entry even if delivery fails."
 | sender receiver client |
 (text isString and: [ text trimBoth isNotEmpty ]) ifFalse: [ self error: ''会话消息不能为空'' ].
 sender := LoomSessions normalizedId: identifier.
 (sender = firstSessionId or: [ sender = secondSessionId ]) ifFalse: [ self error: ''发送者不属于这段会话'' ].
 receiver := sender = firstSessionId ifTrue: [ secondSessionId ] ifFalse: [ firstSessionId ].
 client := LoomCodex session: receiver.
 client assertIndependentProcess.
 ^ sendLock critical: [ | outgoing reply |
  outgoing := self append: text from: sender replyingTo: nil.
  reply := [
   self deliver: (self snapshotOf: outgoing) to: client
  ] on: Error do: [ :error |
   historyLock critical: [ outgoing at: ''error'' put: error messageText ].
   error pass ].
  self append: reply from: receiver replyingTo: (outgoing at: ''sequence'').
  LMExecution checkpoint.
  reply ]'.
conversation compile: 'deliver: entry to: client
 "For replyToSessionMessage:usingConversation:, the first argument is the incoming message Dictionary. Read its sender and text. The second argument is the live Loom conversation. Read its messages to recover relevant earlier messages and replies, even on a new Codex thread. Reply to this incoming message in the conversation and return the reply text as a nonempty Smalltalk String through loomReturn. The caller will save and deliver your reply."
 | reply |
 reply := client replyToSessionMessage: entry usingConversation: self.
 (reply isString and: [ reply trimBoth isNotEmpty ]) ifFalse: [ self error: ''会话回复必须为非空文字'' ].
 ^ reply'.

registry := (Object << #LMSessionConversationRegistry slots: #(conversations mutex); package: 'Loom-Application') install.
registry comment: 'LoomSessionConversations keeps a single conversation for each pair of named Loom sessions. Looking up the pair in either order returns the same conversation.'.
registry compile: 'initialize
 super initialize.
 conversations := Dictionary new.
 mutex := Mutex new'.
registry compile: 'between: first and: second
 | firstId secondId key |
 firstId := LoomSessions normalizedId: first.
 secondId := LoomSessions normalizedId: second.
 firstId = secondId ifTrue: [ self error: ''会话双方必须不同'' ].
 key := { firstId copy. secondId copy } sorted.
 ^ mutex critical: [ conversations at: key ifAbsentPut: [
  LMSessionConversation new initializeFirst: key first second: key second ] ]'.

Smalltalk globals at: #LoomSessionConversations ifAbsentPut: [ registry new ].
'Loom session conversations installed'
