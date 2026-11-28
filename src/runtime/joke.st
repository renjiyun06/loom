| joke |
joke := (Object << #LoomJoke slots: #(); package: 'Loom-Application') install.
joke class compile: 'runIn: execution
 "Use this program to exercise callbacks to the main Loom session."
 ^ (LoomCodex session: #main) ask: ''请讲一个笑话。'''.
joke
