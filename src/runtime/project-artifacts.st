"Explicit publication of an immutable project delivery from a Loom chat."
| artifacts |
artifacts := (Object << #LoomProjectArtifacts slots: #(); package: 'Loom-Application') install.
artifacts class compile: 'publish: spec for: projectId using: context
 "The caller supplies its actual reply context, including for a priority reply.
  A stable key identifies a series within a project. Repeated delivery from the same message is idempotent."
 | project request source |
 context source = ''conversation'' ifFalse: [ self error: ''交付需要来源对话。'' ].
 project := context projects projectAt: projectId.
 project ifNil: [ self error: ''找不到已登记的项目。'' ].
 source := project rootDirectory resolve: (spec at: ''source'') asFileReference.
 request := spec copy
  at: ''operation'' put: ''publish'';
  at: ''project'' put: project id;
  at: ''source'' put: source fullName;
  at: ''session'' put: context conversation chatId;
  at: ''message'' put: context messageId;
  yourself.
 ^ self execute: request'.
artifacts class compile: 'forProject: projectId
 ^ self execute: (Dictionary new at: ''operation'' put: ''list''; at: ''project'' put: projectId; yourself)'.
artifacts class compile: 'execute: request
 | runtime node script |
 runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
 node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
 script := ExperimentRoot / ''src'' / ''tools'' / ''project-artifacts.mjs''.
 ^ STONJSON fromString: (LMPlatformTools run: node arguments: { script fullName }
  input: (STONJSON toString: request) timeout: 600)'.

LMProject compile: 'artifacts ^ LoomProjectArtifacts forProject: self id'.
LMProject compile: 'gtArtifactsFor: aView
 <gtView>
 ^ aView columnedList title: ''制品''; priority: 22; items: [ self artifacts ];
   column: ''标题'' text: [ :r | r at: ''title'' ];
   column: ''版本'' text: [ :r | (r at: ''version'') asString ];
   column: ''交付会话'' text: [ :r | r at: ''session'' ]'.

LoomBusinessPrograms register: 'project-artifact' name: '交付项目制品'
 description: '将文件或网页应用作为项目制品保存，在项目和来源回复中打开。'
 receiver: #LoomProjectArtifacts selector: #publish:for:using: application: 'project-artifacts'
 instructions: '交付制品时，向 LoomProjectArtifacts 发送 publish: spec for: 项目ID using: 回复上下文。普通对话和插队对话分别使用各自的第二个实参。spec 是字符串键字典，包含 key（同一制品沿用）、title、source（单个文件或构建输出目录，支持项目相对路径），目录可给 entry，默认 index.html。使用相对资源路径。返回版本回执后正常答复，网页自动显示对应版本的制品按钮。'.
artifacts
