"Model tool call for the isolated session-request transport."
| selector input payload receipt retry repeated rejected file result mark |
selector := loomMessage selector.
input := loomMessage arguments first.
mark := [ :name :value |
 file := ExperimentRoot / name.
 file exists ifTrue: [ self error: 'Repeated fixture operation: ', name ].
 LMPlatformTools writeJSON: value to: file ].
selector caseOf: {
 [ #fixtureSubmitSessionRequests: ] -> [
 receipt := LoomSessionRequests submit: 'first' to: #cedar in: loomRun.
 payload := Dictionary new at: 'items' put: { 'second'. 2. false. nil }; yourself.
 retry := LoomSessionRequests submit: payload to: #birch id: input in: loomRun.
 repeated := LoomSessionRequests submit: payload to: #birch id: input in: loomRun.
 (repeated at: 'id') = (retry at: 'id') ifFalse: [ self error: 'Duplicate submission changed request ID' ].
 rejected := [ LoomSessionRequests submit: 'different work' to: #birch id: input in: loomRun. false ]
  on: Error do: [ :error | true ].
 rejected ifFalse: [ self error: 'Conflicting submission replaced original request' ].
 loomReturn value: { receipt. retry. loomRun callId } ].
 [ #fixtureSubmitForRecovery: ] -> [
  loomReturn value: (LoomSessionRequests submit: 'recover target' to: #cedar id: input in: loomRun) ].
 [ #handleSessionRequest: ] -> [
  (input at: 'to') = loomSessionId ifFalse: [ self error: 'Target session ID mismatch' ].
  mark value: (input at: 'id'), '-work.json' value: input.
  (input at: 'request') = 'recover target'
   ifTrue: [
    mark value: 'failed-target-call.json' value: loomRun callId.
    'fail-before-return' ]
   ifFalse: [
    result := Dictionary new at: 'answeredBy' put: loomSessionId; at: 'echo' put: (input at: 'request'); yourself.
    loomReturn value: result.
    loomSessionId = 'birch' ifTrue: [
     LMPlatformTools writeJSON: (loomRun instVarNamed: #checkpointId) to: ExperimentRoot / 'target-return-checkpoint.json' ].
    true ] ].
 [ #recover:after: ] -> [ | previous original failed |
  original := input message.
  original selector = #handleSessionRequest: ifFalse: [ self error: 'Expected target recovery' ].
  failed := loomMessage arguments second.
  previous := failed at: 'id'.
  (failed at: 'turnStatus') = 'failed' ifFalse: [ self error: 'Expected a failed first target turn' ].
  (LMInvocation pendingAt: loomRun callId) class = LMSessionRequestInvocation
   ifFalse: [ self error: 'Recovery lost the session request invocation' ].
  ((LoomSessionRequests at: (original arguments first at: 'id')) at: 'workCallId') = loomRun callId
   ifFalse: [ self error: 'Recovery call was not bound to the durable request' ].
  mark value: 'recovered-target-calls.json' value: { previous. loomRun callId }.
  loomReturn value: (Dictionary new at: 'recovered' put: { true. 2. nil }; yourself) ].
 [ #receiveSessionResponse: ] -> [
  (input at: 'from') = loomSessionId ifFalse: [ self error: 'Wrong return session' ].
  mark value: (input at: 'id'), '-delivery.json' value: input.
  (input at: 'request') = 'recover target' ifTrue: [
   rejected := [ loomReturn value: false. false ] on: Error do: [ :error |
    error messageText includesSubstring: 'true' ].
   rejected ifFalse: [ self error: 'Expected rejection of a false delivery acknowledgment' ] ].
  loomReturn value: true ] }
