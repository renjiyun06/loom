"Start one mailbox reader after its predecessor has stopped. Retain evaluated
 responses until publication and removal of the command file both succeed."
| inbox outbox session pollGate |
inbox := LoomIPC / 'mailbox'. inbox ensureCreateDirectory.
outbox := LoomIPC / 'results'. outbox ensureCreateDirectory.
session := SessionManager default currentSession.
pollGate := Smalltalk globals at: #LoomMailboxPollGate ifAbsentPut: [ Semaphore forMutualExclusion ].
Smalltalk globals at: #LoomMailboxProcess put: ([ | pending poll |
 pending := Dictionary new.
 poll := [
  (inbox files select: [ :file | file extension = 'st' ]) sorted do: [ :file |
   | code json |
   (pending includesKey: file) ifFalse: [
    code := [ file contents ] on: Error do: [ :error | nil ].
    code ifNotNil: [
     json := [ | result |
      result := Smalltalk compiler evaluate: code.
      STONJSON toString: (Dictionary new at: 'ok' put: true; at: 'value' put: result; yourself)
     ] on: Error do: [ :error |
      STONJSON toString: (Dictionary new
       at: 'ok' put: false; at: 'error' put: error class name;
       at: 'message' put: error messageText; at: 'stack' put: error signalerContext printString; yourself) ].
     pending at: file put: json ] ].
   (pending includesKey: file) ifTrue: [
    (pending at: file) ifNotNil: [ :response |
     [ (outbox / (file basenameWithoutExtension, '.json')) writeStreamDo: [ :s | s nextPutAll: response ].
       pending at: file put: nil ] on: Error do: [ :error | nil ] ].
    (pending at: file) ifNil: [
     [ file ensureDelete. pending removeKey: file ] on: Error do: [ :error | nil ] ] ] ] ].
 [ (Smalltalk globals at: #ExperimentRunning) and: [ session == SessionManager default currentSession ] ] whileTrue: [
  "The snapshot writer releases the gate after startup. Only the new reader may claim work then."
  pollGate critical: [ session == SessionManager default currentSession ifTrue: poll ].
  (Delay forMilliseconds: 30) wait ]
] fork).
'Runtime mailbox started'
