"Hide Loom's main window while its Windows tray helper can restore it."
| tray |
tray := (Object << #LMDesktopTray slots: #(); package: 'Loom-Application') install.
tray class compile: 'handleFor: world
 | window |
 window := world hostSpace ifNotNil: #window.
 (window notNil and: [ window isValid ]) ifFalse: [ ^ nil ].
 ^ window hwnd asInteger'.
tray class compile: 'attachTo: world
 Smalltalk os isWindows ifFalse: [ ^ self ].
 world root userData at: #loomDesktopTrayCloseFilter ifAbsentPut: [ | filter |
  filter := BlEventHandler on: BlSpaceCloseRequest do: [ :event |
   (self hideOnClose: event currentTarget) ifTrue: [
    event shouldClose: false; consumed: true ] ].
  world addEventFilter: filter.
  filter ].
 [ [ self startWhenReadyFor: world ] on: Error do: [ :error |
     Smalltalk globals at: #LoomDesktopTrayError put: error messageText ] ] fork'.
tray class compile: 'startWhenReadyFor: world
 | handle deadline mutex |
 deadline := DateAndTime now + 5 seconds.
 [ (handle := self handleFor: world) isNil and: [ DateAndTime now < deadline ] ]
  whileTrue: [ (Delay forMilliseconds: 50) wait ].
 handle ifNil: [ ^ self ].
 mutex := Smalltalk globals at: #LoomDesktopTrayMutex ifAbsentPut: [ Mutex new ].
 mutex critical: [
  world == (Smalltalk globals at: #LoomDesktopWorld ifAbsent: [ nil ]) ifTrue: [ self startFor: handle ] ]'.
tray class compile: 'runningState
 | state |
 state := Smalltalk globals at: #LoomDesktopTrayState ifAbsent: [ ^ nil ].
 ^ ((state at: ''session'') = LoomRuntimeSessionId and: [ (state at: ''process'') isTerminated not ])
  ifTrue: [ state ]'.
tray class compile: 'startFor: handle
 | executable state pid token child icon |
 executable := ExperimentRoot / ''runtime'' / ''desktop-tray'' / ''LoomDesktopTray.exe''.
 executable isFile ifFalse: [ ^ self ].
 state := self runningState.
 state ifNotNil: [
  (state at: ''hwnd'') = handle ifTrue: [ ^ self ].
  (state at: ''process'') terminate ].
 pid := (STONJSON fromString: (LoomIPC / ''runtime-status.json'') contents) at: ''enginePid''.
 token := UUID new asString.
 icon := ExperimentRoot / ''src'' / ''web'' / ''icons'' / ''icon-192.png''.
 child := (LMPlatformTools builderFor: executable arguments:
   { pid asString. handle asString. LoomIPC fullName. token. icon fullName })
  workingDirectory: ExperimentRoot fullName; nullStdin; nullStdout; nullStderr; spawn.
 child terminateOnShutdown.
 Smalltalk globals at: #LoomDesktopTrayState put: (Dictionary new
  at: ''session'' put: LoomRuntimeSessionId; at: ''hwnd'' put: handle; at: ''readyToken'' put: token;
  at: ''process'' put: child; yourself).
 Smalltalk globals removeKey: #LoomDesktopTrayError ifAbsent: [ ]'.
tray class compile: 'isReadyFor: handle
 | state marker |
 state := self runningState.
 (state notNil and: [ (state at: ''hwnd'') = handle ]) ifFalse: [ ^ false ].
 marker := LoomIPC / ''desktop-tray-ready.txt''.
 ^ marker isFile and: [ marker contents = (state at: ''readyToken'') ]'.
tray class compile: 'hideOnClose: world
 | handle |
 world == (Smalltalk globals at: #LoomDesktopWorld ifAbsent: [ nil ]) ifFalse: [ ^ false ].
 ^ [
  handle := self handleFor: world.
  handle notNil and: [ (self isReadyFor: handle) and: [ (self hideWindow: handle) ~= 0 ] ]
 ] on: Error do: [ :error |
  Smalltalk globals at: #LoomDesktopTrayError put: error messageText.
  false ]'.
tray class compile: 'hideWindow: hwnd
 ^ self ffiCall: #(uint32 ShowWindowAsync(uint64 hwnd, uint32 0)) module: ''user32.dll'''.
'Loom desktop tray support installed'
