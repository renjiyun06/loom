"Model settings owned by Loom."
| settings |
settings := (Object << #LMNativeCodexSettings slots: #(#file #catalog #registry); package: 'Loom-Codex') install.
(settings includesSelector: #initializeAt:cache:) ifTrue: [ settings removeSelector: #initializeAt:cache: ].
settings compile: 'initializeAt: configuration
 file := configuration. catalog := #()'.
settings compile: 'registry: sessionRegistry
 registry := sessionRegistry'.
settings compile: 'models: models
 catalog := models.
 self publishWebModelOptions'.
settings compile: 'publishWebModelOptions
 registry ifNotNil: [ registry saveWebModelOptions: self options ]'.
settings compile: 'current
 ^ STONJSON fromString: file contents'.
settings compile: 'currentForThread: thread
 ^ (thread ifNotNil: [ registry threadSettingsAt: thread ]) ifNil: [ self current ]'.
settings compile: 'options
 ^ self optionsWithCurrent: self current'.
settings compile: 'optionsForThread: thread
 ^ (self optionsWithCurrent: (self currentForThread: thread)) at: ''threadId'' put: thread; yourself'.
settings compile: 'optionsForClient: key
 | binding current |
 binding := (registry modelConfigurationForClient: key) ifNil: [Dictionary new].
 current := (binding at: ''settings'' ifAbsent: [nil]) ifNil: [self current].
 ^ (self optionsWithCurrent: current) at: ''threadId'' put: (binding at: ''threadId'' ifAbsent: [nil]); yourself'.
settings compile: 'save: values forSession: session
 | selected |
 selected := values ifNotNil: [self validated: values against:
  ((self optionsForClient: (session at: ''clientKey'')) at: ''current'')].
 ^ registry saveModelSettings: selected forSession: (session at: ''id'')'.
settings compile: 'optionsWithCurrent: current
 | models |
models := (catalog reject: [ :model | model at: ''hidden'' ifAbsent: [ false ] ]) collect: [ :model |
 | tiers efforts |
 tiers := model at: ''serviceTiers'' ifAbsent: [ #() ].
 efforts := (model at: ''supportedReasoningEfforts'' ifAbsent: [ #() ]) collect: [ :level | level at: ''reasoningEffort'' ].
 Dictionary new at: ''id'' put: (model at: ''model''); at: ''label'' put: (model at: ''displayName'');
  at: ''efforts'' put: efforts; at: ''defaultEffort'' put: (model at: ''defaultReasoningEffort'' ifAbsent: [ nil ]);
  at: ''fast'' put: ((tiers anySatisfy: [ :tier | (tier at: ''id'') = ''priority'' ]) or: [
   (model at: ''additionalSpeedTiers'' ifAbsent: [ #() ]) includes: ''fast'' ]); yourself ].
(models anySatisfy: [ :model | (model at: ''id'') = (current at: ''model'') ]) ifFalse: [
 models := { Dictionary new at: ''id'' put: (current at: ''model''); at: ''label'' put: (current at: ''model'');
  at: ''efforts'' put: { current at: ''effort'' }; at: ''defaultEffort'' put: (current at: ''effort'');
  at: ''fast'' put: (current at: ''fast''); yourself }, models ].
^ Dictionary new at: ''models'' put: models; at: ''current'' put: current; yourself'.
settings compile: 'save: value
 LMPlatformTools writeJSON: (self validated: value against: self current) to: file.
 self publishWebModelOptions.
 ^ self options'.
settings compile: 'save: value forClient: key thread: thread
 | selected |
 selected := self validated: value against: ((self optionsForClient: key) at: ''current'').
 registry saveThreadSettings: selected forClient: key thread: thread.
 ^ self optionsForClient: key'.
settings compile: 'validated: value against: current
 | model fast |
fast := value at: ''fast'' ifAbsent: [ nil ].
model := ((self optionsWithCurrent: current) at: ''models'')
 detect: [ :entry | (entry at: ''id'') = (value at: ''model'' ifAbsent: [ nil ]) ] ifNone: [ nil ].
(model notNil and: [ (fast = true or: [ fast = false ]) and: [
 ((model at: ''efforts'') includes: (value at: ''effort'' ifAbsent: [ nil ])) and: [
  fast not or: [ model at: ''fast'' ] ] ] ])
 ifFalse: [ self error: ''此模型、思考强度与 Fast 的组合不可用'' ].
^ Dictionary new at: ''model'' put: (value at: ''model'');
 at: ''effort'' put: (value at: ''effort''); at: ''fast'' put: fast; yourself'.
settings compile: 'turnParams
 ^ self turnParamsFrom: self current'.
settings compile: 'turnParamsForThread: thread
 ^ self turnParamsFrom: (self currentForThread: thread)'.
settings compile: 'turnParamsFrom: current
 | model effort fast |
model := current at: ''model''.
effort := current at: ''effort''.
fast := current at: ''fast''.
(model isString and: [ model isNotEmpty and: [ effort isString and: [ effort isNotEmpty and: [ fast = true or: [ fast = false ] ] ] ] ])
 ifFalse: [ self error: ''Loom Codex 配置格式无效'' ].
^ Dictionary new at: ''model'' put: model; at: ''effort'' put: effort;
 at: ''serviceTier'' put: (fast ifTrue: [ ''priority'' ] ifFalse: [ ''default'' ]); yourself'.
'GT Codex settings installed'
