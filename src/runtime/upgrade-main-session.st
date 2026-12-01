"Upgrade the built-in session in the saved conversation."
| source |
source := (LMConversation >> #initialize) sourceCode.
(source includesSubstring: 'client := LoomCodex.') ifTrue: [
 LMConversation compile: (source copyReplaceAll: 'client := LoomCodex.' with: 'client := LoomCodex session: #main.') ].
(source includesSubstring: 'LoomCodex session: #conversation') ifTrue: [
 LMConversation compile: (source copyReplaceAll: 'LoomCodex session: #conversation' with: 'LoomCodex session: #main') ].
source := (LMConversation >> #answer:) sourceCode.
(source includesSubstring: '^ client ask: (self preparePrompt: message)') ifTrue: [
 LMConversation compile: (ExperimentRoot / 'src' / 'runtime' / 'conversation-answer.st') contents ].
(source includesSubstring: 'reply := client replyTo:') ifTrue: [
 LMConversation compile: (source copyReplaceAll: 'reply := client replyTo:' with: 'reply := (LoomCodex session: #main) replyTo:') ].
(source includesSubstring: 'LoomCodex session: #conversation') ifTrue: [
 LMConversation compile: (source copyReplaceAll: 'LoomCodex session: #conversation' with: 'LoomCodex session: #main') ].
true
