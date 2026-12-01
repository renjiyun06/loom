"Start one mailbox reader after its predecessor has stopped. Retain evaluated
 responses until publication and removal of the command file both succeed."
| inbox outbox |
inbox := LoomIPC / 'mailbox'. inbox ensureCreateDirectory.
outbox := LoomIPC / 'results'. outbox ensureCreateDirectory.
Smalltalk globals at: #LoomMailboxProcess put: ([ | pending |
 pending := Dictionary new.
 [ Smalltalk globals at: #ExperimentRunning ] whileTrue: [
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
     [ file ensureDelete. pending removeKey: file ] on: Error do: [ :error | nil ] ] ] ].
  (Delay forMilliseconds: 30) wait ]
] fork).
'Runtime mailbox started'
