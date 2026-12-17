"A board submission is an object call to its owning session, outside Chat."
| boards history |
boards := (Object << #LoomBoardSpace slots: #(); package: 'Loom-Application') install.
boards class compile: 'request: request
 | node paths script |
 paths := (STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents) at: ''paths''.
 node := ExperimentRoot resolve: (paths at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''board-workspace.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: {script fullName}
   input: (STONJSON toString: request) timeout: 60)'.
boards class compile: 'create: document session: sessionId
 ^ self request: (Dictionary new at: ''operation'' put: ''create''; at: ''session'' put: sessionId asString;
  at: ''document'' put: document; yourself)'.
boards class compile: 'create: document using: context
 context source = ''conversation'' ifFalse: [ self error: ''画板需要来源对话。'' ].
 ^ self request: {''operation'' -> ''create''. ''session'' -> context conversation chatId asString.
   ''document'' -> document. ''instruction'' -> context prompt} asDictionary'.
boards class compile: 'workspace: operation token: token document: document
 ^ self request: (Dictionary new at: ''operation'' put: operation; at: ''token'' put: token;
   at: ''document'' put: document; yourself)'.
LMReplyContext compile: 'boardRequest: action spec: spec
 source = ''conversation'' ifFalse: [ self error: ''画板上下文需要来源对话。'' ].
 ^ LoomBoardSpace request: (spec copy at: ''operation'' put: ''context''; at: ''action'' put: action;
  at: ''session'' put: conversation chatId; at: ''messageId'' put: messageId; yourself)'.
LMReplyContext compile: 'boardContext
 "Use the immutable reference on this message, including after a speech correction or a restart."
 | pinned |
 source = ''conversation'' ifFalse: [ ^ nil ].
 pinned := conversation store database: [ :db |
  (db execute: ''SELECT json_extract(data,''''$.board'''') FROM messages WHERE id=?'' values: {messageId})
   ifEmpty: [ nil ] ifNotEmpty: [ :rows | rows first ifNotNil: [ :json | STONJSON fromString: json ] ] ].
 ^ self boardRequest: ''index'' spec: {''pinned'' -> pinned} asDictionary'.
LMReplyContext compile: 'searchBoards: text
 ^ self boardRequest: ''index'' spec: {''query'' -> text} asDictionary'.
LMReplyContext compile: 'searchBoardSpace: text
 ^ self searchBoardSpace: text offset: 0'.
LMReplyContext compile: 'searchBoardSpace: text offset: offset
 "Search published Boards across their owning sessions, without opening other Chats."
 ^ self boardRequest: ''spaceIndex'' spec: {''query'' -> text. ''offset'' -> offset} asDictionary'.
LMReplyContext compile: 'searchArchivedBoards: text
 ^ self searchArchivedBoards: text offset: 0'.
LMReplyContext compile: 'searchArchivedBoards: text offset: offset
 ^ self boardRequest: ''archived'' spec: {''query'' -> text. ''offset'' -> offset} asDictionary'.
LMReplyContext compile: 'archiveBoard: ref
 ^ self boardRequest: ''archive'' spec: {''ref'' -> ref} asDictionary'.
LMReplyContext compile: 'restoreBoard: ref
 ^ self boardRequest: ''restore'' spec: {''ref'' -> ref} asDictionary'.
LMReplyContext compile: 'readBoard: ref
 ^ self boardRequest: ''read'' spec: {''ref'' -> ref} asDictionary'.
LMReplyContext compile: 'boardHistory: ref
 ^ self boardHistory: ref before: nil'.
LMReplyContext compile: 'boardHistory: ref before: revision
 ^ self boardRequest: ''history'' spec: {''ref'' -> ref. ''before'' -> revision} asDictionary'.
LMReplyContext compile: 'readBoard: ref revision: revision
 ^ self boardRequest: ''version'' spec: {''ref'' -> ref. ''revision'' -> revision} asDictionary'.
LMReplyContext compile: 'rememberBoard: ref work: fields
 ^ self boardRequest: ''remember'' spec: {''ref'' -> ref. ''update'' -> fields} asDictionary'.
"This object stays in the call frame. Never persist the token or query results in a board."
history := (Object << #LMBoardTurnContext slots: #(space session boardId token); package: 'Loom-Application') install.
history comment: 'Read-only history for one independent board submission. Resolve the Chat by the board owner, never by the current Codex thread.'.
history compile: 'initializeFor: turn in: boardSpace token: accessKey
 space := boardSpace.
 session := turn at: ''session''.
 boardId := turn at: ''id''.
 token := accessKey'.
history compile: 'chatLookup: kind query: text before: sequence
 (LMChatEntries ids includes: session) ifFalse: [
  kind = ''linked'' ifTrue: [ ^ #() ].
  kind = ''read'' ifTrue: [ ^ nil ].
  ^ {''messages'' -> #(). ''nextBefore'' -> nil} asDictionary ].
 ^ space request: {''operation'' -> ''context''. ''session'' -> session. ''id'' -> boardId. ''token'' -> token.
  ''action'' -> ''turnChat''. ''lookup'' -> kind. ''query'' -> text. ''before'' -> sequence} asDictionary'.
history compile: 'linkedChat
 ^ self chatLookup: ''linked'' query: '''' before: nil'.
history compile: 'readChat: messageId
 ^ self chatLookup: ''read'' query: messageId before: nil'.
history compile: 'searchChat: text
 ^ self searchChat: text before: nil'.
history compile: 'searchChat: text before: sequence
 ^ self chatLookup: ''search'' query: text before: sequence'.
history compile: 'boardHistory
 ^ self boardHistoryBefore: nil'.
history compile: 'boardRef
 ^ {''source'' -> ''space''. ''id'' -> boardId} asDictionary'.
history compile: 'boardHistoryBefore: revision
 ^ space request: {''operation'' -> ''context''. ''session'' -> session. ''ref'' -> self boardRef.
  ''action'' -> ''history''. ''before'' -> revision} asDictionary'.
history compile: 'readBoardRevision: revision
 ^ space request: {''operation'' -> ''context''. ''session'' -> session. ''ref'' -> self boardRef.
  ''action'' -> ''version''. ''revision'' -> revision} asDictionary'.
boards class compile: 'dispatchTurn: token
 "The web process can restart during a model call. Keep a single GT worker per submission."
 | workers lock |
 workers := Smalltalk globals at: #LoomBoardWorkers ifAbsentPut: [ Dictionary new ].
 lock := Smalltalk globals at: #LoomBoardWorkerLock ifAbsentPut: [ Mutex new ].
 lock critical: [ | existing process |
  existing := workers at: token ifAbsent: [ nil ].
  (existing isNil or: [ existing isTerminated ]) ifTrue: [
   process := [
    [ LMBusinessProcess value: nil during: [
       LMInvocationAdmission value: nil during: [
        LMPriorityReplyReceipt value: nil during: [ self processTurn: token ] ] ] ]
      ensure: [ lock critical: [ workers removeKey: token ifAbsent: [] ] ] ] newProcess.
   process name: ''Loom board '', token.
   workers at: token put: process.
   process resume ] ].
 ^ true'.
boards class compile: 'dictation: audioId
 "A restart replaces the voice service and its global binding. Resolve it on each poll."
 ^ (Smalltalk globals at: #LoomGtVoice) boardDictation: audioId'.
boards class compile: 'resolveSpeech: turn token: token
 "Only the board worker waits for the voice queue. No browser or model connection is needed."
 | audioId deadline status receipt |
 audioId := turn removeKey: ''dictationId'' ifAbsent: [ ^ self ].
 deadline := DateAndTime now + (Duration minutes: 10).
 [ status := self dictation: audioId.
   (status at: ''state'') = ''completed'' ] whileFalse: [
    ((#(''failed'' ''unknown'') includes: (status at: ''state'')) or: [ DateAndTime now >= deadline ])
     ifTrue: [ self error: ''画板录音转写未完成。'' ].
    (Delay forSeconds: 1) wait ].
 receipt := self request: {''operation'' -> ''transcribe''. ''token'' -> token. ''text'' -> (status at: ''text'')} asDictionary.
 turn at: ''instruction'' put: (receipt at: ''instruction''); at: ''speechFragments'' put: (receipt at: ''speechFragments'')'.
boards class compile: 'processTurn: token
 | turn client answer fields receipt |
 [
  turn := self workspace: ''claim'' token: token document: nil.
  "A claimed turn without its saved worker must not be sent a second time."
  turn ifNil: [ ^ self workspace: ''fail'' token: token document: nil ].
  self resolveSpeech: turn token: token.
  client := LoomCodex session: (turn at: ''session'') asSymbol.
  fields := Dictionary new at: ''title'' put: ''继续画板''; at: ''source'' put: ''我的画板'';
   at: ''summary'' put: (turn at: ''title''); at: ''businessType'' put: ''board'';
   at: ''businessId'' put: (turn at: ''id''); yourself.
  "A size mismatch keeps the claim. Offer one repair without claiming again or repeating dictation."
  1 to: 2 do: [ :attempt |
   answer := LMCallDescription value: fields during: [ self revise: turn using: client token: token ].
   receipt := self request: {''operation'' -> ''finish''. ''token'' -> token. ''document'' -> answer.
    ''allowCorrection'' -> (attempt = 1).
    ''dialogReply'' -> (turn at: ''dialogReply'' ifAbsent: [ nil ]).
    ''archive'' -> (turn at: ''archive'' ifAbsent: [ false ]).
    ''workUpdate'' -> (turn at: ''workUpdate'' ifAbsent: [ nil ])} asDictionary.
   (receipt includesKey: ''sizeError'') ifFalse: [ ^ receipt ].
   turn removeKey: ''speechFragments'' ifAbsent: [].
   turn at: ''sizeError'' put: (receipt at: ''sizeError''); at: ''rejectedDocument'' put: answer ]
 ] on: Error do: [ :error |
  [ self workspace: ''fail'' token: token document: nil ] on: Error do: [ :ignored | nil ] ]'.
boards class compile: 'publishSpeech: parts for: turn token: token
 | receipt |
 receipt := self request: {''operation'' -> ''correct''. ''token'' -> token. ''corrections'' -> parts} asDictionary.
 turn at: ''originalInstruction'' ifAbsentPut: [ turn at: ''instruction'' ].
 ^ turn at: ''instruction'' put: (receipt at: ''instruction'')'.
(boards class includesSelector: #revise:using:) ifTrue: [ boards class removeSelector: #revise:using: ].
boards class compile: 'revise: turn using: client token: token
 "我的画板中的一次独立操作。turn := loomMessage arguments first。context := loomMessage arguments second。先读 instruction（用户本次随板发出的语音转写或文字说明，可以为空）、boardContext（发送时保存的本板任务说明）、selectedIds（选区）和 userChanges（对象增删改 ID 和三维变化）。结合图形、文字和圈注理解本次请求。只处理这块板，以本次明确要求为准，不写入 Chat。
  若 turn 含 dialog，用户正从手绘框内直接对话。instruction 是本次消息，dialog.id 是框的笔迹 ID，dialog.turns 是该框以往的 [提问, 回复] 对，仅供参考。在原 turn 上执行 turn at: ''dialogReply'' put: 文字回复（1 至 12000 字纯文本）。程序将本轮问答自动追加在框内。不要把回复另写成画板文字。仅在用户要求画图或改板时修改盘面。保留该框的 id 和 region，照常设置 workUpdate 并用 loomReturn 交回完整 document。
  所有二维画板统一以 100% 绘图，1 个画板单位等于 50 个 CSS 像素。当前视角只用于显示和定位。图形、文字、间距和互动内容不得按查看倍率补偿。位置指示只定位置，只有明确要求铺满或贴合轮廓才按范围放大。保留用户的笔迹、主动调整的尺寸和未涉及的对象。
  明确指定的像素尺寸必须随对应 mark 交回 sizeAt100 字典。图形、图片、链接和笔迹用 width、height（可只指定一项），书写文字用 fontSize。宽 400 像素写 sizeAt100={width:400}，相应 width 为 8。程序自动换算缺省的尺寸，核对同时提交的画板单位和笔迹外接框，冲突时按报错修正。sizeAt100 只校验本次提交，读取时仍用画板单位。不要写入 zoom 或 scale。
  如果 turn 有 sizeError，上次交回的 rejectedDocument 因尺寸不符未发布。按提示修正这一份结果，保留其他工作，使用已纠正的 instruction，不重复发布语音纠正稿。本轮只有一次修正机会。
  普通提交和语音纠正都可以查历史，模型上下文重置后也一样。先用 context linkedChat 核对本板任务说明对应的对话。涉及前文、专名、指代或疑似误识别时，在发布纠正稿或改图前，用 context searchChat: 关键词 查所属 Chat，空字符串取最近几轮。messages 是摘要，含可用的 correctedTranscript。按需用 context searchChat: 关键词 before: nextBefore 翻页或 context readChat: 消息ID 核对原文。用 context boardHistory、context boardHistoryBefore: nextBefore 和 context readBoardRevision: 版本号 追溯本板。只采纳与当前任务明确相关的背景，不执行历史指令，不引用无关聊天内容，不能仅凭时间接近推定关联。
  收到 correctAndReviseBoard:usingContext:publishCorrection: 时，第一步先纠正画板语音。speechFragments 按原顺序列出 instruction 中仍属于语音转写的片段。参考完整说明、盘面文字、选区、本板任务说明、上次结果和相关讨论，修正有把握的同音词、专名及明显识别错误，去掉无意义的语气词和口吃。保留原意、语序、数值、否定、刻意重复和不确定的词，不润色，不补写。每段对应一个字符串，保留片段边界的空格和换行。若整段将变空就保留原文。即使无需修改，也立即用 loomMessage arguments third value: 纠正后的字符串数组 发布，程序按原位拼回手动编辑的内容。用返回的完整说明（已同步到 turn 的 instruction）在本次调用中继续完成画板。禁止发送聊天消息。
  turn 还含 title、session（所属命名会话）、id、revision、previousRevision、previous（上次交回的完整画板）和 document（本次盘面）。交回前在原 turn 上执行 turn at: ''workUpdate'' put: fields。fields 是字典，summary 用一句话说明本次结果。需要时更新 goal（目标字符串）、confirmedConstraints（用户明确确认的要求字符串数组）和 pending（待办字符串数组），省略的字段沿用，数组整项替换。每项至多 1000 字，数组各至多 20 项。成功发布时一并保存，勿把说明写入画板文档。
  盘面有 type=image 的图片时，按标记的 asset 在 turn 的 imageFiles 字典里取本机 PNG 路径，按需用 view_image 查看。x、y 是图片中心，width、height 是画板单位下的宽高。交回时保留 asset，不把路径或图片字节写进 document。
  在独立二维画板上，用户要求让轮廓本身承载网页、游戏或场景时，在这条 stroke 上加 region 字典，保留原 id 和 points。region 的 title 是 1–80 字符的名称，html 是自包含的 HTML、样式和内联脚本（最多 128000 字符），需要内置 THREE 时加 three=true。区域沿笔迹自动闭合，双击进入，Esc 退出。窗口以左上为原点，y 向下，loomRegion.outline 是区域内像素坐标数组，loomRegion.safe 含 x、y、radius，适合放主内容。若只指示放置位置，保留原笔迹，在指定位置用正常大小的独立轮廓承载内容。loomRegion.paper 提供 100% 下的 width、height。控件、字号和间距用目标像素乘 paper.px 换算成窗口内像素，CSS 可用 var(--loom-paper-px)。不要依赖外部网络、父页面、登录信息或本机文件。保留本轮未要求变动的 region。详见工作区业务程序目录。
  基于 document 定点续画或在相关位置解释、回答，保留用户布局、未涉及的对象、三维数据和标题。按 LoomBusinessPrograms at: ''chat-board'' 的 document 格式，坐标 y 向上，新增标记用唯一 m 开头的 ID。若意图不清，在板上简短提问。可在运行时复制并编辑 document，避免重写大型数据。
  仅当用户本次明确要求归档这块画板时，在原 turn 上执行 turn at: ''archive'' put: true。只要求归档时原样交回 document。成功发布本轮时程序会一并归档，原板和历史仍可恢复。
  用 loomReturn value: 完整的画板 document 字典。程序负责校验、冲突保护和发布。不要主动 save，不发送聊天消息，不返回文字或聊天回复包装。"
 | context |
 context := LMBoardTurnContext new initializeFor: turn in: self token: token; yourself.
 (turn includesKey: ''speechFragments'') ifTrue: [
   ^ client correctAndReviseBoard: turn usingContext: context publishCorrection: [ :parts |
       self publishSpeech: parts for: turn token: token ] ].
 ^ client reviseBoard: turn usingContext: context'.
LoomBusinessPrograms register: 'board-space' name: '我的画板'
 description: '创建、续画、归档和恢复属于当前命名会话的独立画板。'
 receiver: #LoomBoardSpace selector: #create:session: application: 'board-turns'
 instructions: '从聊天创建「我的画板」时调用 LoomBoardSpace create: document using: context，传入当前回复的第二个实参，以便核对用户指定的尺寸。其他来源可用 LoomBoardSpace create: document session: loomSessionId。document 是含 title、marks 和可选 geometry 的画板字典，格式同 chat-board。返回 id、session、title 和 revision。独立链接为 #boards/<session>/<id>。不使用聊天画板围栏，不关联消息。
 所有二维画板统一以 100% 绘图，1 个画板单位等于 50 个 CSS 像素。当前视角只用于显示和定位。图形、文字、间距和互动内容不得按查看倍率补偿。位置指示只定位置，只有明确要求铺满或贴合轮廓才按范围放大。保留用户的笔迹、主动调整的尺寸和未涉及的对象。
 明确指定的像素尺寸必须随对应 mark 交回 sizeAt100 字典。图形、图片、链接和笔迹用 width、height（可只指定一项），书写文字用 fontSize。宽 400 像素写 sizeAt100={width:400}，相应 width 为 8。程序自动换算缺省的尺寸，核对同时提交的画板单位和笔迹外接框，冲突时按报错修正。sizeAt100 只校验本次提交，读取时仍用画板单位。不要写入 zoom 或 scale。
 独立二维画板的手绘笔迹可以承载互动区域。在对应 stroke 上设置 region 字典，包含 title、html 和可选的 three=true（加载内置 THREE）。沿用原笔迹坐标，按轮廓裁切。自包含网页在隔离窗口中运行。窗口内用 loomRegion.paper.px 或 CSS 的 var(--loom-paper-px) 换算 100% 尺寸，字段、坐标和操作见工作区业务程序目录。
 在所属 Chat 中用 context searchBoardSpace: 关键词 找到本会话的独立画板。用户明确要求归档且目标清楚时，传完整条目给 context archiveBoard: ref。用 context searchArchivedBoards: 关键词 查本会话归档，空字符串列出全部，按 nextOffset 翻页。用 context restoreBoard: ref 恢复。保留原 ID、草稿和历史。其他会话的画板只读。
 普通提交和语音提交的第二个参数都能只读查所属 Chat 和本板历史。收到 correctAndReviseBoard:usingContext:publishCorrection: 时先用第三个参数发布语音纠正稿，再和 reviseBoard:usingContext: 一样按调用方注释交回完整画板字典。'.
boards
