"Exercise real registry I/O and message composition without touching the live catalog or sending an RPC."
| base check catalog project registryClass open registry shared other params prompt first saved
  snapshot groups transportClass transport turn sent scope evaluate feedback |
base := ExperimentRoot / 'tests' / 'results' / ('project-reminders-', UUID new asString).
check := [ :ok :reason | ok ifFalse: [ Error signal: reason ] ].
catalog := LMProjectRegistry new.
project := [ :id :sessions | catalog register: (LMProject id: id name: '同名项目'
 rootDirectory: base guide: nil sessionIds: sessions) ].
project value: 'second' value: #('shared').
project value: 'first' value: #('shared' 'other').
project value: 'unused' value: #().
registryClass := LMNativeSessionRegistry newAnonymousSubclass.
registryClass addSlot: #catalog => InstanceVariableSlot.
registryClass compile: 'projectRegistry ^ catalog'.
open := [ registryClass new instVarNamed: #catalog put: catalog; initializeAt: base; yourself ].
[
 registry := open value.
 registry initializeDefault: 'original'.
 shared := (registry register: 'shared') at: 'clientKey'.
 other := (registry register: 'other') at: 'clientKey'.
 prompt := STONJSON fromString: '{"type":"text","text":"继续","text_elements":[]}'.
 params := Dictionary new at: 'threadId' put: 'fixture-thread'; at: 'input' put: {prompt}; yourself.
 check value: (registry turnParams: params withRemindersFor: shared) == params value: 'no extra input on fresh projects'.
 check value: (registry projectRemindersFor: 'missing') isNil value: 'unknown project read'.
 check value: (registry saveProjectReminders: #('invalid') for: 'missing' revision: 0) isNil value: 'unknown project write'.
 first := registry saveProjectReminders: #('甲' '乙') for: 'first' revision: 0.
 check value: ((registry remindersForClient: shared) keys asArray = #('projectReminders')) value: 'project without globals'.
 registry saveProjectReminders: #('丙') for: 'second' revision: 0.
 registry saveProjectReminders: #('待关联') for: 'unused' revision: 0.
 saved := registry saveGlobalReminders: #('全局') revision: 0.
 registry := open value.
 check value: (registry projectRemindersFor: 'first') = first value: 'saved across restart'.
 check value: (registry saveProjectReminders: #('甲' '乙') for: 'first' revision: 0) = first value: 'idempotent retry'.
 check value: (registry saveProjectReminders: #('过期') for: 'first' revision: 0) isNil value: 'stale editor'.
 snapshot := registry remindersForClient: shared.
 groups := snapshot at: 'projectReminders'.
 check value: (groups collect: [ :g | g at: 'projectId' ]) = #('first' 'second') value: 'all linked projects in stable order'.
 check value: (groups first at: 'projectName') = '同名项目' value: 'display name included'.
 check value: (groups first at: 'items') asArray = #('甲' '乙') value: 'preserve order'.
 check value: ((registry remindersForClient: other) at: 'projectReminders') asArray = {groups first} value: 'shared by named sessions'.
 check value: (registry remindersForClient: 'default') keys asArray = #('globalReminders') value: 'no unrelated projects'.
 transportClass := LMNativeCodexTransport newAnonymousSubclass.
 transportClass compile: 'send: message
  "Exercise the same JSON boundary as the real transport before echoing the input."
  STONJSON toString: message.
  pending at: (message at: ''id'') put: (Dictionary new at: ''result'' put: (message at: ''params''); yourself)'.
 transport := transportClass new instVarNamed: #registry put: registry; instVarNamed: #serial put: 0;
  instVarNamed: #pending put: Dictionary new; yourself.
 turn := Dictionary new at: 'threadId' put: 'fixture-thread'; at: 'clientKey' put: shared;
  at: 'objectInvocation' put: false; yourself.
 transport registerTurn: turn.
 sent := (transport rpc: 'turn/start' params: params) at: 'input'.
 check value: (sent size = 3 and: [ sent first == prompt ]) value: 'preserve original prompt'.
 check value: (sent second at: 'text') lines last = '["全局"]' value: 'global reminder preserved'.
 check value: (STONJSON fromString: (sent third at: 'text') lines last) asArray = groups value: 'separate groups in input'.
 registry saveProjectReminders: #() for: 'second' revision: 1.
 sent := (transport rpc: 'turn/steer' params: params) at: 'input'.
 check value: ((STONJSON fromString: (sent third at: 'text') lines last) last at: 'items') isEmpty value: 'explicit clear on steer'.
 check value: (params at: 'input') = {prompt} value: 'continuation does not accumulate inputs'.
 check value: (transport rpc: 'thread/resume' params: params) == params value: 'other RPCs unchanged'.
 project value: 'first' value: #('other').
 project value: 'unused' value: #('shared').
 scope := LMBusinessScope new client: shared call: 'fixture-call' parent: nil events: [ :call :fields | ];
  threadId: 'fixture-thread'; yourself.
 turn at: 'businessScope' put: scope.
 evaluate := [ :source | | responses answer |
  responses := SharedQueue new.
  [ [ responses nextPut: (transport evaluateTool: (Dictionary new at: 'code' put: source; yourself) during: turn) ]
    on: Error do: [ :error | responses nextPut: error messageText ] ] fork.
  answer := responses next.
  answer isString ifTrue: [ Error signal: answer ].
  answer ].
 feedback := evaluate value: ('(LMCodexClient new clientKey: ', shared printString, '; yourself) fixtureOpinion: 20').
 feedback := STONJSON fromString: (STONJSON toString: feedback).
 check value: (feedback at: 'kind') = 'subrequest' value: 'local subrequest'.
 groups := feedback at: 'projectReminders'.
 check value: (groups collect: [ :g | g at: 'projectId' ]) = #('second' 'unused') value: 'latest associations only'.
 check value: (groups last at: 'items') asArray = #('待关联') value: 'setting saved before linking'.
 check value: ((feedback at: 'value') at: 'projectReminders') = groups value: 'subrequest copy'.
 check value: (feedback at: 'globalReminders') asArray = #('全局') value: 'subrequest globals'.
 feedback := evaluate value: ('loomRun answer: ', (feedback at: 'requestId') printString, ' with: 22').
 check value: (feedback at: 'value') = 22 value: 'subrequest resume'.
 project value: 'second' value: #().
 project value: 'unused' value: #().
 check value: ((transport rpc: 'turn/start' params: params) at: 'input') size = 2 value: 'unlinked session receives only globals'.
 check value: registry globalReminders = saved value: 'global settings unchanged'
] ensure: [
 scope ifNotNil: [ scope close ].
 base exists ifTrue: [ base deleteAll ] ].
'Project reminders passed'
