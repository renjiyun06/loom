"Display data is optional. The selector, arguments and caller of the invocation
 remain available regardless of the description a program chooses to provide."
| view |
(DynamicVariable << #LMCallDescription slots: #(); package: 'Loom-Codex') install.
view := (Object << #LMCallQueueView slots: #(); package: 'Loom-Codex') install.
view class compile: 'argumentSummary: args
 | classes brief |
 args ifEmpty: [ ^ ''无参数'' ].
 classes := (args first: (args size min: 3)) collect: [ :arg | | name |
  name := arg class name asString. name first: (name size min: 48) ].
 brief := '', '' join: classes.
 args size > 3 ifTrue: [ brief := brief, '', …'' ].
 ^ args size asString, '' 个参数（'', brief, ''）'''.
view class compile: 'displayArgumentSummary: text
 "Older call-request rows store the renderer output instead of separate count and class fields."
 | divider |
 text ifNil: [ ^ nil ].
 divider := '' 个参数 · ''.
 (text includesSubstring: divider) ifFalse: [ ^ text ].
 (text matchesRegex: ''[0-9]+ 个参数 · [A-Za-z][A-Za-z0-9_]*(, [A-Za-z][A-Za-z0-9_]*)*(, …)?'') ifFalse: [ ^ text ].
 ^ (text copyReplaceAll: divider with: '' 个参数（''), ''）'''.
view class compile: 'apply: fields keys: keys to: row
 fields isDictionary ifFalse: [ ^ self ].
 keys do: [ :key |
  fields at: key ifPresent: [ :value |
   (value isString and: [ value isNotEmpty ]) ifTrue: [
    row at: key put: (value first: (value size min: 240)) ] ] ]'.
view class compile: 'descriptorFor: message caller: caller id: id
 | selector args source row provider keys |
 selector := message selector. args := message arguments.
 source := caller ifNil: [ ''业务程序'' ] ifNotNil: [ caller method methodClass name asString ].
 row := Dictionary new at: ''id'' put: id; at: ''selector'' put: selector asString;
  at: ''source'' put: source; at: ''title'' put: selector asString;
  at: ''summary'' put: (self argumentSummary: args); yourself.
 selector = #ask: ifTrue: [ row at: ''title'' put: ''文本提问''.
  args first isString ifTrue: [ row at: ''summary'' put: ''提问共 '', args first size asString, '' 字符'' ] ].
 selector = #newConversation ifTrue: [ row at: ''title'' put: ''重置模型上下文'' ].
 selector = #configure: ifTrue: [ row at: ''title'' put: ''更新模型设置'' ].
 keys := #(''source'' ''title'' ''summary'' ''businessType'' ''businessId'' ''messageId'').
 provider := args detect: [ :arg | arg class canUnderstand: #loomCallDescriptionFor: ] ifNone: [ nil ].
 provider ifNotNil: [
  self apply: ([ provider loomCallDescriptionFor: message ] on: Error do: [ :error | nil ]) keys: keys to: row ].
 self apply: LMCallDescription value keys: keys to: row.
 ^ row'.
'Loom call presentation installed'
