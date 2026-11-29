"Supervise the optional FRP client alongside the Loom web listener."
| tunnel |
tunnel := (Object << #LMWebTunnel
 slots: #(config control worker child closed retryDelay stableTicks);
 package: 'Loom-Application') install.
tunnel compile: 'config: aFile
 config := aFile.
 control := Mutex new.
 closed := false.
 retryDelay := 2.
 stableTicks := 0'.
tunnel compile: 'start
 (worker notNil and: [ worker isTerminated not ]) ifTrue: [ ^ self ].
 self phase: ''waiting'' error: nil.
 worker := [ self run ] fork.
 worker name: ''Loom FRP client'''.
tunnel compile: 'run
 | interval |
 [ closed ] whileFalse: [
  interval := control critical: [
   closed ifTrue: [ ^ self ].
   [ self tick ] on: Error do: [ :error | self retryAfter: error messageText ] ].
  closed ifFalse: [ (Delay forSeconds: interval) wait ] ]'.
tunnel compile: 'tick
 LoomApplications webListenerReady ifFalse: [
  self stopChild.
  retryDelay := 2.
  self phase: ''waiting'' error: nil.
  ^ 2 ].
 child ifNotNil: [
  child isTerminated ifTrue: [
   child := nil.
   ^ self retryAfter: ''frpc 已退出，请检查 logs/loom-frpc.log'' ].
  stableTicks := stableTicks + 1.
  stableTicks >= 15 ifTrue: [ retryDelay := 2 ].
  ^ 2 ].
 self launch.
 self phase: ''running'' error: nil.
 ^ 2'.
tunnel compile: 'launch
 | executable |
 executable := ExperimentRoot / ''runtime'' / ''frp'' / ''v0.72.0'' / ''frpc.exe''.
 executable isFile ifFalse: [ self error: ''找不到 frpc.exe'' ].
 (ExperimentRoot / ''logs'') ensureCreateDirectory.
 child := (LMPlatformTools builderFor: executable arguments: { ''-c''. config fullName })
  workingDirectory: config parent fullName; nullStdin; nullStdout; nullStderr; spawn.
 child terminateOnShutdown.
 stableTicks := 0'.
tunnel compile: 'retryAfter: message
 | interval |
 interval := retryDelay.
 retryDelay := (retryDelay * 2) min: 60.
 self phase: ''retrying'' error: message.
 ^ interval'.
tunnel compile: 'phase: phase error: message
 | status |
 status := Dictionary new at: ''phase'' put: phase; yourself.
 message ifNotNil: [ status at: ''error'' put: message ].
 LoomApplications statuses at: ''web-tunnel'' put: status'.
tunnel compile: 'stopChild
 child ifNotNil: [
  child isTerminated ifFalse: [ child terminate ].
  child := nil ]'.
tunnel compile: 'close
 control critical: [
  closed := true.
  [ self stopChild ] on: Error do: [ :ignored | nil ] ].
 worker ifNotNil: #terminate.
 self phase: ''stopped'' error: nil'.
tunnel compile: 'retire
 "A restored image does not own the old external process handle."
 closed := true.
 worker ifNotNil: #terminate.
 child := nil'.
tunnel
