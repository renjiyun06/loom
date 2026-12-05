"Project-scoped indexing and source reading shared by all named sessions."
| index |
index := (Object << #LoomMaterialIndex slots: #(); package: 'Loom-Application') install.
index class compile: 'perform: spec forProject: projectId
 "Resolve registered materials here. Sessions share the same local index and parser cache."
 | project request material executable script |
 project := LoomProjects projectAt: projectId.
 project ifNil: [ self error: ''找不到已登记的项目'' ].
 request := spec copy at: ''project'' put: project id; yourself.
 request removeKey: ''session'' ifAbsent: [].
 LMBusinessProcess value ifNotNil: [ :run |
   request at: ''session'' put: (LoomNativeCodexHost registry sessionIdFor: run client) ].
 (#(''outline'' ''ingest'') includes: (request at: ''operation'')) ifTrue: [
   material := project materials detect: [ :item | item id = (request at: ''material'') ]
     ifNone: [ self error: ''找不到本项目的资料 ID'' ].
   request at: ''file'' put: material file fullName ].
 executable := ((OSEnvironment current at: ''PATH'') substrings: '';'' )
   collect: [ :dir | dir asFileReference / ''python.exe'' ].
 executable := executable detect: #isFile ifNone: [ self error: ''资料索引需要 Python 3.11 或以上版本'' ].
 script := ExperimentRoot / ''src'' / ''tools'' / ''material_index.py''.
 ^ STONJSON fromString: (LMPlatformTools run: executable
    arguments: { ''-B''. ''-X''. ''utf8''. script fullName }
    input: (STONJSON toString: request) timeout: 600)'.

LoomBusinessPrograms register: 'material-index' name: '资料索引'
 description: '收录项目 PDF、文本与带出处的笔记，跨会话全文检索并回读原页、题图或行号。'
 receiver: #LoomMaterialIndex selector: #perform:forProject: application: 'material-index'
 instructions: '向 LoomMaterialIndex 发送 perform: spec forProject: 项目ID。spec 为字符串键字典。quota 返回 MinerU 当日高优先级剩余页数和可提交文件数。material 取自项目 materials 的 id。资料条目的 description 指向其「资料说明」，可记录对原资料逐渐积累的认识、用途和原文位置。向项目发送 registerDescription:forMaterial: 登记单文件；多文件用 registerDescription:forMaterial:inDirectory: 登记专用目录中的入口。收录书籍时用 outline 在本地读目录，sections 给出章节标识和原 PDF 起止页（从 1 开始，含两端）。按请求选 section，或给 first、last 指定原页段。无可靠书签时，检查 contentsPages 和 pageLabels，用 outline 加 previewPage 查看目录页、章节首尾的本地预览，核对印刷页与原 PDF 页码。ingest 接受所选 section 或页段，可带 outline 返回的 version。未选范围的多页 PDF 返回 needs_range 和目录；接着选范围。明确要求整本时可传 whole=true，程序按顺序书签分段；只有纸面目录时先核对章节，再逐段用 first、last 收录。PDF 使用云端 MinerU；TXT/Markdown 在本地处理。遇到 status=pending 用相同参数继续，已保存部分会复用。search：query 用 Jieba 分词，所有查询词须在同一条目中命中，英文忽略大小写。词尾 * 表示前缀（例如三角*），limit 可选；结果的 entry 可交 read：operation=read，entry=命中 ID。read 返回资料版本、原文件和本地快照、页/行位置、内容块及图像文件。note：key、title、text、sources（数组，可为空），同一项目同 key 更新；每个来源给 entry（原文条目 ID），可给 blocks（read 显示的从 1 开始的块序号数组）。可引用不同页或不同资料。rebuild 从已保存内容重建本项目 FTS，不上传。使用示例见工作区《业务程序目录》。'.
index
