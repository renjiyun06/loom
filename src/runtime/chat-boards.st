"Shared editable boards are scoped to a chat. Editing one does not enqueue a message."
| boards |
(DynamicVariable << #LoomChatBoardInput slots: #(); package: 'Loom-Application') install.
boards := (Object << #LoomChatBoards slots: #(); package: 'Loom-Application') install.
boards class compile: 'perform: operation spec: spec using: context
 | request runtime node script |
 context source = ''conversation'' ifFalse: [ self error: ''画板需要来源对话。'' ].
 request := spec copy at: ''operation'' put: operation; at: ''chat'' put: context conversation chatId;
  at: ''message'' put: context messageId; yourself.
 runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
 node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''chat-boards.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: {script fullName}
  input: (STONJSON toString: request) timeout: 30)'.
LoomBusinessPrograms register: 'chat-board' name: '会话共享画板'
 description: '在回复里嵌入可持续编辑的画板，在下一条文字或语音中读取用户选中及修改的对象。'
 receiver: #LoomChatBoards selector: #perform:spec:using: application: 'chat-boards'
 instructions: '调用 LoomChatBoards perform: 操作字符串 spec: 字典 using: 当前回复的第二个实参。create 需要 key，可用 preset=altitudes 或 blank，或直接给 document。read 接收 id 和可选 revision、selected；返回 document、selected 和 userChanges（相对最近助手版本的 added/modified/removed 对象 ID）。多选时 selectedIds 列出本画板的全部所选对象，selected 是最后聚焦的对象。对也选中的画板 alsoSelected 和其他有改动的画板 alsoChanged，逐项按其版本 read。省略 revision 读最新版。save 使用同一 id、baseRevision 和完整 document；遇到冲突先重读并合并用户修改。document 有 title、geometry、marks。纯白板创建时可省略 geometry。geometry={version:1,nextId:整数,nodes:[{id:g1,type:point,parents:[],x:0,y:0,label:A}]}，节点按依赖顺序排列；支持 point、segment、line、circle、midpoint、parallel、perpendicular、intersection。marks 可存 {id:m...,type:text,x,y,text,appearance} 和 {id:m...,type:stroke,points:[[x,y],...]}、节点 {id:m...,type:shape,shape:rectangle 或 ellipse 或 diamond,x,y,width,height,label,appearance} 和箭头 {id:m...,type:connector,from:起点节点ID,to:终点节点ID,appearance}。x、y 是中心的世界坐标，y 向上，宽高为正数。appearance 可选 clean（规整）或 sketch（手绘）。手绘节点标签和文字批注均支持中英文手写字形。节点移动时箭头跟随。会话可按画面内容选用 #RRGGBB 颜色。geometry.nodes 和 marks 均可加 color 设置点、线、轮廓或文字颜色；shape 和至少三个点的 stroke 可加 fill 设置填色，填色笔迹会自动闭合。图形标签会按底色自动选择黑或白。未指定颜色沿用画板默认样式。回复正文用独占一行的三反引号 loom-board 围栏，下一行只放返回的 id，再下一行结束围栏；可随文或独立使用。中间回复也可投射画板。当前步骤适合用图说明时，把同样的围栏随文字或单独传给 context postAssistantMessage:，图就会出现在原问题下。继续处理本轮，后续修改沿用同一画板 id。所有首版有内容的画板都支持回放，包括架构图、手绘画和几何图。create 时提供完整的第一版图，笔迹按 marks 的顺序绘制，几何父对象和箭头端点先出现。需要自定义分步或绘制顺序时，可用 replay 登记第一版的专用步骤。spec 包含 id、revision=1 和 steps；steps 是依次播放的字典数组，每步有 caption（会被朗读的一句自然语言，讲这一步画了什么或为什么这样画）和 objects（按绘制顺序出现的对象 ID 数组）。objects 只列本步新绘制的对象，每个首版对象绘制一次，依赖对象先画。讲解已出场的对象时可省略 objects。可选 effects 是本步的临时显示状态数组，例如 [{targets:[m1,m2],scale:1.3,highlight:true},{targets:[m3],opacity:0.3}]。同一步内每个对象只属于一项效果，后续步骤可反复引用。scale 为倍率（0.1–5），rotate 为顺时针角度（−360–360），opacity 为透明度（0–1），highlight 为布尔值。进入本步会从上一步状态过渡，本步省略的效果恢复原状；只有 caption 的步骤可用于恢复全图。可选 durationMs（100–120000 毫秒）规定该步最短时长，启用语音时也等待讲解结束。transitionMs（0–120000 毫秒）控制入场过渡，默认 320 毫秒，最长为本步时长，0 表示立即切换。效果只作用于回放。回复只嵌入 loom-board 围栏。聊天正文中的画板在同一浏览器首次进入视野时自动播放，画面只展示绘图过程。每张画板在同一浏览器首次播放默认朗读步骤说明，后续重播默认静音，可在回放控件中切换讲解。浏览器限制自动出声时，点扬声器开启。画板列表直接显示最新版，点击工具栏的「回放第一版」才开始播放。正文也可用此按钮再次观看。播放完成或退出后返回最新可编辑版本。后续版本可以编辑、用文字讲解，回放始终使用第一版。'.
boards
