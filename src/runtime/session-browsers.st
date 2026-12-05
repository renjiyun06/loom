"Loom's named-session Chrome launcher and persistent port registry."
| browsers |
browsers := (Object << #LoomSessionBrowsers slots: #(); package: 'Loom-Application') install.
browsers class compile: 'open: sessionId
 ^ self runWith: { ''open''. sessionId asString }'.
browsers class compile: 'existing: sessionId
 ^ self runWith: { ''existing''. sessionId asString }'.
browsers class compile: 'list
 ^ self runWith: { ''list'' }'.
browsers class compile: 'runWith: arguments
 | runtime node script |
 runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
 node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''session-browser.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: { script fullName }, arguments timeout: 90)'.

LoomBusinessPrograms register: 'session-browser' name: '会话浏览器'
 description: '为命名会话分配本机调试端口，在专用用户目录启动或接续 Chrome。'
 receiver: #LoomSessionBrowsers selector: #open: application: 'session-browsers'
 instructions: '用 LoomSessionBrowsers open: loomSessionId 打开或接续会话浏览器，existing: 连接已打开的实例，list 查看已登记的会话、用户目录和端口。Browser Harness 通过同一启动程序获取连接。'.
browsers
