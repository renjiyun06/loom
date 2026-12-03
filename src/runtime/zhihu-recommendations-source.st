"Read Zhihu's recommendation page using the browser profile of the Loom session."
| source |
source := (Object << #LMZhihuRecommendationSource
 slots: #(root profile browserSession browserCLI pageScript started exhausted seen candidates);
 package: 'Loom-Application') install.

source compile: 'root: installationRoot session: sessionId
 | name |
 name := sessionId asString.
 ((name matchesRegex: ''[A-Za-z0-9][A-Za-z0-9._-]*'') and: [
  name size <= 96 and: [ (name endsWith: ''.'') not ] ])
  ifFalse: [ self error: ''Invalid Loom browser session ID'' ].
 root := installationRoot.
 profile := root / ''state'' / ''browser-profiles'' / name.
 browserSession := ''loom-zhihu-'', UUID new asString.
 started := false.
 exhausted := false.
 seen := Set new.
 candidates := OrderedCollection new'.
source compile: 'findBrowserCLI
 | where paths |
 where := (OSEnvironment current at: ''SystemRoot'') asFileReference / ''System32'' / ''where.exe''.
 #(''agent-browser.exe'' ''agent-browser.cmd'') do: [ :name |
  paths := [ LMPlatformTools run: where arguments: { ''$PATH:'', name } timeout: 5 ]
   on: Error do: [ :error | '''' ].
  paths lines do: [ :path | | executable |
   path trimBoth ifNotEmpty: [
    executable := path trimBoth asFileReference.
    name = ''agent-browser.cmd'' ifTrue: [
     executable := executable parent / ''node_modules'' / ''agent-browser'' / ''bin'' / ''agent-browser-win32-x64.exe'' ].
    executable isFile ifTrue: [ ^ executable ] ] ] ].
 self error: ''agent-browser executable is unavailable on PATH'''.
source compile: 'start
 started ifTrue: [ ^ self ].
 self requireExactProfile.
 browserCLI := self findBrowserCLI.
 pageScript := (root / ''src'' / ''runtime'' / ''zhihu-recommendations-page.js'') contents.
 started := true.
 self browser: { ''open''. ''https://www.zhihu.com/'' } timeout: 40.
 12 timesRepeat: [
  (self enqueueCurrentCards) ifTrue: [ ^ self ].
  (Delay forMilliseconds: 300) wait ].
 self error: ''The Zhihu recommendation feed did not load'''.
source compile: 'requireExactProfile
 | name exact |
 "Loom session IDs can differ only by case, while Windows paths usually cannot."
 name := profile basename.
 exact := profile parent isDirectory ifTrue: [
  profile parent children detect: [ :entry | entry basename = name ] ifNone: [ nil ] ].
 (exact notNil and: [ exact isDirectory ]) ifFalse: [
  self error: ''This Loom session has no browser profile. Open Zhihu and sign in first.'' ].
 profile := exact'.
source compile: 'browserOptions
 ^ { ''--session''. browserSession. ''--profile''. profile fullName. ''--no-webmcp''. ''--json'' }'.
source compile: 'browser: arguments timeout: seconds
 | options payload |
 options := self browserOptions.
 payload := STONJSON fromString: (LMPlatformTools run: browserCLI
  arguments: options, arguments timeout: seconds).
 (payload at: ''success'' ifAbsent: [ false ]) ifFalse: [
  self error: ''Zhihu browser command failed: '', (payload at: ''error'' ifAbsent: [ ''unknown error'' ]) asString ].
 ^ payload at: ''data'''.
source compile: 'page: request
 | script reply |
 script := ''('', pageScript, '')('', (STONJSON toString: request), '')''.
 reply := (self browser: { ''eval''. ''-b''. ZnBase64Encoder new encode: script utf8Encoded } timeout: 15)
  at: ''result''.
 (reply at: ''state'') = ''pageError'' ifTrue: [ self error: (reply at: ''message'') ].
 ^ reply'.
source compile: 'enqueueCurrentCards
 | reply |
 reply := self page: (Dictionary new at: ''command'' put: ''list''; yourself).
 (reply at: ''candidates'') do: [ :candidate | | id |
  id := candidate at: ''id''.
  (seen includes: id) ifFalse: [ seen add: id. candidates addLast: candidate ] ].
 ^ (reply at: ''state'') = ''ok'''.
source compile: 'nextCandidate
 exhausted ifTrue: [ ^ nil ].
 self start.
 candidates ifNotEmpty: [ ^ candidates removeFirst ].
 3 timesRepeat: [
  self page: (Dictionary new at: ''command'' put: ''scroll''; yourself).
  8 timesRepeat: [
   (Delay forMilliseconds: 450) wait.
   self enqueueCurrentCards.
   candidates ifNotEmpty: [ ^ candidates removeFirst ] ] ].
 exhausted := true.
 ^ nil'.
source compile: 'read: candidate
 | request reply |
 request := Dictionary new at: ''command'' put: ''expand''; at: ''id'' put: (candidate at: ''id''); yourself.
 reply := self page: request.
 (reply at: ''state'') = ''ok'' ifTrue: [ ^ reply at: ''text'' ].
 (reply at: ''state'') = ''unavailable'' ifTrue: [ ^ nil ].
 (reply at: ''state'') = ''expand'' ifTrue: [
  self browser: { ''click''. reply at: ''selector'' } timeout: 15 ].
 request at: ''command'' put: ''read''.
 request at: ''previousLength'' put: (reply at: ''previousLength'' ifAbsent: [ nil ]).
 12 timesRepeat: [
  (Delay forMilliseconds: 300) wait.
  reply := self page: request.
  (reply at: ''state'') = ''ok'' ifTrue: [ ^ reply at: ''text'' ].
  (reply at: ''state'') = ''unavailable'' ifTrue: [ ^ nil ] ].
 ^ nil'.
source compile: 'close
 started ifFalse: [ ^ self ].
 started := false.
 exhausted := true.
 LMPlatformTools run: browserCLI arguments: { ''--session''. browserSession. ''close'' } timeout: 15'.
source
