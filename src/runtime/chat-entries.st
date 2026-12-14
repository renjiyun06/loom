"An explicitly registered Chat entry owns one conversation and dispatches to its named Codex session."
| registry chat |
(DynamicVariable << #LMWebChatScope slots: #(); package: 'Loom-Conversation') install.
chat := (LMConversation << #LMNamedChatConversation slots: #(chatId chatStore); package: 'Loom-Conversation') install.
chat compile: 'initializeFor: id
 chatId := id.
 client := LoomCodex session: id.
 chatStore := LMConversationStore new directory: self directory; yourself.
 chatStore initializeStorage'.
chat compile: 'chatId ^ chatId'.
chat compile: 'directory ^ ExperimentRoot / ''state'' / ''chat-sessions'' / chatId'.
chat compile: 'store ^ chatStore'.
chat compile: 'webStateFilename ^ ''web-conversation-state-'', chatId, ''.json'''.

registry := (Object << #LMChatEntries slots: #(); package: 'Loom-Conversation') install.
registry class compile: 'ids ^ (Smalltalk globals at: #LoomRegisteredChatIds ifAbsent: [#()]) copy'.
registry class compile: 'at: identifier
 | id |
 id := identifier asString.
 (self ids includes: id) ifFalse: [self error: ''这个会话未注册 Chat 入口。''].
 ^ id = ''main'' ifTrue: [LoomConversation] ifFalse: [(Smalltalk globals at: #LoomNamedChats) at: id]'.
registry class compile: 'conversations ^ self ids collect: [:id | self at: id]'.
registry class compile: 'in: id do: operation
 ^ LMWebChatScope value: (self at: id) during: operation'.

registry class compile: 'forClient: client
 ^ self conversations detect: [:each | each chatClient == client] ifNone: [nil]'.
registry class compile: 'configure
 | file ids entries |
 file := ExperimentRoot / ''config'' / ''chat-entries.json''.
 ids := file exists ifTrue: [STONJSON fromString: file contents] ifFalse: [#(''main'')].
 (ids isArray and: [(ids includes: ''main'') and: [(ids collect: #asLowercase) asSet size = ids size]])
  ifFalse: [self error: ''Chat 入口须含 main，且名称不能重复。''].
 ids do: [:id | LoomNativeCodexHost registry validateSession: id.
  (id endsWith: ''.'') ifTrue: [self error: ''Chat 入口名称不能以点结尾。'']].
 entries := Smalltalk globals at: #LoomNamedChats ifAbsentPut: [Dictionary new].
 ids do: [:id | id = ''main'' ifFalse: [
  entries at: id
   ifPresent: [ :entry | entry store initializeStorage ]
   ifAbsentPut: [LMNamedChatConversation new initializeFor: id; yourself]]].
 Smalltalk globals at: #LoomRegisteredChatIds put: ids asArray'.
registry
