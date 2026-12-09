"Shared read-only entry point. The transport owns account bindings and validates each query."
| reader |
reader := (Object << #LoomMobiusReader slots: #(); package: 'Loom-Application') install.
reader class compile: 'read: spec
 | executable script |
 executable := (((OSEnvironment current at: ''PATH'') substrings: '';'')
   collect: [ :dir | dir asFileReference / ''python.exe'' ])
   detect: #isFile ifNone: [ self error: ''Möbius 查询需要本机 Python 3'' ].
 script := ExperimentRoot / ''src'' / ''runtime'' / ''mobius_reader.py''.
 ^ STONJSON fromString: (LMPlatformTools run: executable
   arguments: { ''-B''. ''-X''. ''utf8''. script fullName }
   input: (STONJSON toString: spec) timeout: 60)'.
LoomBusinessPrograms register: 'mobius-reader' name: 'Möbius 工作环境'
 description: '按 Klein 或任吉运的账号读取项目及其开放区域中的文档、问题、日志、服务发布与凭据目录。'
 receiver: #LoomMobiusReader selector: #read: application: 'mobius-reader'
 instructions: '向 LoomMobiusReader 发送 read: 字典。account 填 klein 或 renjiyun。operation 可选 identity、projects、project、docs、document、issues、issue、journal、event、publications、credentials。项目操作填 project 的真实 ID，单条操作再填目录中给出的 id。credentials 不指定项目时列本人全局凭据目录，指定项目时列项目凭据名称和元数据。列表支持 query、offset（从 0 开始）和 limit；document 的 offset/limit 按字符。返回 account、operation、source 和 data。遇到绑定缺失或过期，只需给相应账号重新配对。见工作区《业务程序目录》的 Möbius 一节。'.
reader
