"A single structured decision call, shared by named sessions. Keep API credentials in Node."
| jev |
jev := (Object << #LoomJev slots: #(); package: 'Loom-Application') install.
jev class compile: 'decide: spec
 | runtime node script |
 runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
 node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''jev.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: {script fullName}
  input: (STONJSON toString: spec) timeout: 10)'.
LoomBusinessPrograms register: 'jev' name: 'Jev 语义判断'
 description: '用 OpenRouter 的 Jev 对一份材料同时做分类、是非判断或评分，返回结构化结果。'
 receiver: #LoomJev selector: #decide: application: 'jev'
 instructions: '调用 LoomJev decide: 字典。state 是文字或 JSON 数据，questions 是问题名到问题的字典。每个问题写 instructions 和 type。noul 返回是的概率，choice 用 criteria 字典描述各选项，score 用 criteria 数组按从低到高描述等级。结果含 answers、model、elapsedMs 和可选 cost（美元）。仅发送判断所需且允许交给外部服务的材料，勿发送凭据。概率不能代替用户授权。接口出错时不视为否。'.
jev
