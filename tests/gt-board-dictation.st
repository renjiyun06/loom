"Offline. Use the real WebM -> probe -> FLAC pipeline with a local provider double."
| folder fake manager audio verify id job |
folder := ExperimentRoot / 'workspace' / 'tmp' / ('board-dictation-', UUID new asString).
folder ensureCreateDirectory.
verify := [ :ok :why | ok ifFalse: [ self error: why ] ].
fake := LMXfyun newAnonymousSubclass.
fake compile: 'configured ^ true'.
fake compile: 'configuration ^ Dictionary new'.
fake compile: 'upload: file signature: nonce
 file size > 0 ifFalse: [ self error: ''empty FLAC'' ].
 ^ {''orderId'' -> ''offline''} asDictionary'.
fake compile: 'query: order signature: nonce
 ^ {''orderInfo'' -> {''status'' -> 4} asDictionary. ''orderResult'' -> ''offline''} asDictionary'.
fake compile: 'parseTranscript: text
 ^ {''text'' -> ''只移动桌子''. ''segments'' -> #()} asDictionary'.
manager := LMGtVoice new initializeAt: folder forSession: LoomRuntimeSessionId; yourself.
manager instVarNamed: 'media' put: ExperimentRoot / 'runtime' / 'media'.
manager provider: fake new.
audio := folder / 'live.webm'.
[
 LMPlatformTools run: ExperimentRoot / 'runtime' / 'media' / 'ffmpeg.exe'
  arguments: #('-nostdin' '-v' 'error' '-f' 'lavfi' '-i' 'sine=frequency=440:sample_rate=48000'
   '-t' '0.43' '-c:a' 'libopus' '-f' 'webm' '-live' '1'), {audio fullName} timeout: 15.
 id := (manager startBoardDictation: audio fullName) at: 'audioId'.
 job := manager job: id.
 verify value: ((job at: 'state') = 'queued' and: [ (job includesKey: 'messageId') not ]) value: 'unexpected message'.
 verify value: (manager index at: 'jobs') isEmpty value: 'dictation leaked into chat audio'.
 manager transcribe: job.
 verify value: ((job at: 'state') = 'processing') value: 'transcription not started'.
 manager query: job.
 verify value: (((manager boardDictation: id) at: 'text') = '只移动桌子') value: 'wrong transcript'.
 manager expireBoardDictation: job.
 verify value: ((manager job: id) == job) value: 'premature cleanup'.
 job at: 'expires' put: 0.
 manager expireBoardDictation: job.
 verify value: (folder / 'state' / 'audio' / id) exists not value: 'draft not removed'.
] ensure: [ audio ensureDelete ].
(folder / 'state' / 'audio') ensureDelete.
(folder / 'state') ensureDelete.
folder ensureDelete.
'OK: board voice draft, offline transcription and expiry'
