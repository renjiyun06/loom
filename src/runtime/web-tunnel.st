"Supervise the optional public relay alongside the Loom web listener."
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
tunnel compile: 'usesConfig: aFile
 ^ config = aFile'.
tunnel compile: 'usesSsh
 ^ config basename = ''relay.json'''.
tunnel compile: 'start
 (worker notNil and: [ worker isTerminated not ]) ifTrue: [ ^ self ].
 self phase: ''waiting'' error: nil.
 worker := [ self run ] fork.
 worker name: (self usesSsh ifTrue: [ ''Loom SSH relay'' ] ifFalse: [ ''Loom FRP client'' ])'.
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
   ^ self retryAfter: (self usesSsh
    ifTrue: [ ''SSH 回连已退出，请检查 logs/loom-ssh-relay.log'' ]
    ifFalse: [ ''frpc 已退出，请检查 logs/loom-frpc.log'' ]) ].
  stableTicks := stableTicks + 1.
  stableTicks >= 15 ifTrue: [ retryDelay := 2 ].
  ^ 2 ].
 self launch.
 self phase: (self usesSsh ifTrue: [ ''process-running'' ] ifFalse: [ ''running'' ]) error: nil.
 ^ 2'.
tunnel compile: 'launch
 (ExperimentRoot / ''logs'') ensureCreateDirectory.
 self usesSsh ifTrue: [ self launchSsh ] ifFalse: [ self launchFrp ].
 child terminateOnShutdown.
 stableTicks := 0'.
tunnel compile: 'launchFrp
 | executable |
 executable := ExperimentRoot / ''runtime'' / ''frp'' / ''v0.72.0'' / ''frpc.exe''.
 executable isFile ifFalse: [ self error: ''找不到 frpc.exe'' ].
 child := (LMPlatformTools builderFor: executable arguments: { ''-c''. config fullName })
  workingDirectory: config parent fullName; nullStdin; nullStdout; nullStderr; spawn'.
tunnel compile: 'launchSsh
 | executable key knownHosts relay web host user remotePort bindAddress listenAddress localPort forward log arguments |
 executable := (OSEnvironment current at: ''SystemRoot'') asFileReference / ''System32'' / ''OpenSSH'' / ''ssh.exe''.
 executable isFile ifFalse: [ self error: ''找不到 Windows OpenSSH 客户端'' ].
 key := config parent / ''id_ed25519''.
 knownHosts := config parent / ''known_hosts''.
 (key isFile and: [ knownHosts isFile ]) ifFalse: [ self error: ''SSH 回连缺少私钥或已核验的主机密钥'' ].
 relay := STONJSON fromString: config contents.
 web := STONJSON fromString: (ExperimentRoot / ''config'' / ''web.local.json'') contents.
 host := relay at: ''host'' ifAbsent: [ nil ].
 user := relay at: ''user'' ifAbsent: [ nil ].
 remotePort := relay at: ''remotePort'' ifAbsent: [ nil ].
 bindAddress := relay at: ''bindAddress'' ifAbsent: [ nil ].
 listenAddress := web at: ''listenAddress'' ifAbsent: [ nil ].
 localPort := web at: ''port'' ifAbsent: [ nil ].
 ((host isString and: [ host matchesRegex: ''[A-Za-z0-9][A-Za-z0-9.-]*'' ]) and: [
  (user isString and: [ user matchesRegex: ''[A-Za-z_][A-Za-z0-9_.-]*'' ]) and: [
  (self validPort: remotePort) and: [ (self validPort: localPort) and: [
  (self validIPv4: bindAddress) and: [ self validIPv4: listenAddress ] ] ] ] ]) ifFalse: [
   self error: ''SSH 回连或网页监听配置无效'' ].
 forward := ''127.0.0.1:'', remotePort asString, '':'', listenAddress, '':'', localPort asString.
 log := ExperimentRoot / ''logs'' / ''loom-ssh-relay.log''.
 arguments := #(''-F'' ''NUL'' ''-N'' ''-T''
  ''-o'' ''BatchMode=yes'' ''-o'' ''ExitOnForwardFailure=yes'' ''-o'' ''ConnectTimeout=8''
  ''-o'' ''ServerAliveInterval=10'' ''-o'' ''ServerAliveCountMax=3''
  ''-o'' ''StrictHostKeyChecking=yes'' ''-o'' ''GlobalKnownHostsFile=NUL''),
  { ''-o''. ''UserKnownHostsFile='', knownHosts fullName },
  #(''-o'' ''IdentitiesOnly=yes'' ''-o'' ''IdentityAgent=none''),
  { ''-E''. log fullName. ''-i''. key fullName. ''-b''. bindAddress.
    ''-R''. forward. ''-l''. user. host }.
 child := (LMPlatformTools builderFor: executable arguments: arguments)
  workingDirectory: config parent fullName; nullStdin; nullStdout; nullStderr; spawn'.
tunnel compile: 'validPort: value
 ^ value isInteger and: [ value between: 1 and: 65535 ]'.
tunnel compile: 'validIPv4: value
 | parts |
 value isString ifFalse: [ ^ false ].
 parts := value splitOn: $..
 ^ parts size = 4 and: [ parts allSatisfy: [ :part |
  (part size between: 1 and: 3) and: [
   (part allSatisfy: [ :character | ''0123456789'' includes: character ]) and: [ part asInteger <= 255 ] ] ] ]'.
tunnel compile: 'retryAfter: message
 | interval |
 interval := retryDelay.
 retryDelay := (retryDelay * 2) min: 60.
 self phase: ''retrying'' error: message.
 ^ interval'.
tunnel compile: 'phase: phase error: message
 | status |
 status := Dictionary new at: ''phase'' put: phase; yourself.
 self usesSsh ifTrue: [ status at: ''transport'' put: ''ssh'' ].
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
