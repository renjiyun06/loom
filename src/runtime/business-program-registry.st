"Business programs available to Loom sessions and to the business canvas."
| registry |
registry := (Object << #LMBusinessProgramRegistry slots: #(programs mutex); package: 'Loom-Application') install.
registry comment: 'The LoomBusinessPrograms instance indexes descriptions and live entry points by stable program ID. Its contents are saved with the image.'.
registry compile: 'initialize
 super initialize.
 programs := Dictionary new.
 mutex := Mutex new'.
registry compile: 'register: identifier name: title description: purpose receiver: globalName selector: messageName application: application instructions: usage
 "Replace the entire registration for this ID. Only metadata is stored, so registration can precede loading the implementation."
 | id entry |
 { identifier. title. purpose. globalName. messageName } do: [ :field |
  (field isString and: [ field trimBoth isNotEmpty ]) ifFalse: [ self error: ''程序标识、名称、用途和入口必须是非空文字'' ] ].
 messageName asString isValidSelector ifFalse: [ self error: ''请输入有效的 Smalltalk 消息名'' ].
 (application isNil or: [ application isString and: [ application trimBoth isNotEmpty ] ])
  ifFalse: [ self error: ''应用标识应为非空文字或 nil'' ].
 usage isString ifFalse: [ self error: ''使用说明应为文字'' ].
 id := identifier asString trimBoth copy.
 entry := Dictionary new
  at: ''id'' put: id; at: ''name'' put: title asString trimBoth copy; at: ''description'' put: purpose asString trimBoth copy;
  at: ''receiver'' put: globalName asString trimBoth asSymbol; at: ''selector'' put: messageName asSymbol;
  at: ''application'' put: (application ifNotNil: [ application asString trimBoth copy ]);
  at: ''instructions'' put: usage asString copy; yourself.
 mutex critical: [ programs at: id put: entry ].
 ^ entry deepCopy'.
registry compile: 'at: identifier
 ^ (mutex critical: [ programs at: identifier asString trimBoth ifAbsent: [ nil ] ]) ifNotNil: #deepCopy'.
registry compile: 'list
 | entries |
 entries := mutex critical: [ programs values asArray ].
 ^ (entries sorted: [ :a :b | (a at: ''id'') < (b at: ''id'') ]) collect: #deepCopy'.
registry compile: 'remove: identifier
 ^ (mutex critical: [ programs removeKey: identifier asString trimBoth ifAbsent: [ nil ] ]) ifNotNil: #deepCopy'.

Smalltalk globals at: #LoomBusinessPrograms ifAbsentPut: [ | catalog |
 catalog := registry new.
 catalog register: 'joke' name: 'LoomJoke 讲个笑话' description: '向主会话请求一个笑话，把正文交回调用方。'
  receiver: #LoomJoke selector: #runIn: application: 'conversation-model'
  instructions: '用户说「讲个笑话」「来个程序员笑话」时运行 LoomJoke runIn: loomRun。答复 main 的子请求，把程序交回的正文发给用户。'.
 catalog register: 'github-trending' name: 'GitHub Trending' description: '汇总 GitHub 热门仓库，并保存逐个仓库的分析。'
  receiver: #LoomGitHubTrending selector: #runIn:limit: application: 'github-trending'
  instructions: '「跑一下 Trending」时用 LoomGitHubTrending runIn: loomRun limit: 3。日、周、月榜按仓库去重。默认最多 3 个，指定数量传正整数，全部传 nil。逐项答复 analyzeTrendingRepository:，结果存入 repositories.sqlite 并在当前对话展示。只问具体链接时分析该仓库。定时配置看 LoomScheduler tasks。'.
 catalog register: 'zhihu-recommendations' name: '知乎推荐' description: '按会话读取知乎推荐，并保存推荐内容和分析。'
  receiver: #LoomZhihuRecommendations selector: #runIn:session:options: application: 'zhihu-recommendations'
  instructions: '「看看我的知乎推荐」时用 LoomZhihuRecommendations runIn: loomRun session: loomSessionId options: options。options 是字典，scanLimit 默认 10，targetMatches、interests 可选。用本会话登录状态读取推荐，逐项答复 evaluateZhihuRecommendation:forInterests:。正文和分析存入 recommendations.sqlite，在对话返回入选条目和扫描、读到、命中数及停止原因。'.
 catalog register: 'project-snapshot' name: '生成项目快照' description: '根据项目的归属对话生成并保存最新快照。'
  receiver: #LoomProjectSnapshots selector: #refresh:in: application: 'project-snapshot'
  instructions: '「刷新项目快照」用 LoomProjectSnapshots refresh: projectId in: loomRun，传已登记项目 ID，答复 synthesizeProjectSnapshot:。最多 4000 字的快照涵盖目标、现状、决策和待办，和引用一起存入 snapshots.sqlite。「看上次快照」用 LoomProjectSnapshots latestFor: projectId。'.
 catalog register: 'session-requests' name: '跨会话交办' description: '把请求交给指定会话办理，并将结果送回发起会话。'
  receiver: #LoomSessionRequests selector: #submit:to:in: application: 'session-requests'
  instructions: '「交给另一个会话办理」用 LoomSessionRequests submit: request to: target in: loomRun。target 为已登记会话，提交后得到委托编号，可用 LoomSessionRequests at: id 查询。完成后回送发起会话。'.
 catalog register: 'post-message' name: '主动发送网页消息' description: '把业务结果发到网页主对话，并随对话保存。'
  receiver: #LoomConversation selector: #postAssistantMessage: application: 'conversation'
  instructions: '「把结果发到网页主对话」用 LoomConversation postAssistantMessage: text。会新增一条用户可见的助手消息并写入对话历史。'.
 catalog register: 'voice' name: '录音转录' description: '将主对话中的录音转成文字，供会话校对和答复。'
  receiver: #LoomGtVoice selector: #submit:message: application: 'voice'
  instructions: '用户在主对话提交录音后自动进入转录队列。录音识别完成后交给主会话发布纠正稿，并在同一次调用答复。'.
 catalog ].
