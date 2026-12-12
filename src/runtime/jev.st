"A single structured decision call, shared by named sessions. Keep API credentials in Node."
| jev |
jev := (Object << #LoomJev slots: #(); package: 'Loom-Application') install.
jev class compile: 'decide: spec
 "对 state 里的材料做结构化判断。questions 按问题名给出 instructions 和 type。
 noul 返回是的概率，choice 用 criteria 字典描述选项，score 用 criteria 数组从低到高描述等级。
 返回 answers、model、elapsedMs 和可选 cost（美元）。仅发送允许交给外部服务的必要材料。
 勿发送凭据。概率不能代替用户授权。接口出错时不视为否。"
 | runtime node script |
 runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
 node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''jev.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: {script fullName}
  input: (STONJSON toString: spec) timeout: 10)'.
"Remove the program entry persisted by earlier images."
LoomBusinessPrograms remove: 'jev'.
jev
