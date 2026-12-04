"Read Zhihu's recommendation page using the browser profile of the Loom session."
| source |
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'zhihu-background-page.st') contents.
Smalltalk globals at:#LMZhihuReaderSource ifPresent:[:previous |
 #(root:session: start browser:timeout: browserOptions close) do:[:selector |
  (previous includesSelector:selector) ifTrue:[previous removeSelector:selector]]].
source := (Object << #LMZhihuRecommendationSource
 slots: #(root profile backgroundPage pageScript started exhausted seen candidates);
 package: 'Loom-Application') install.

source compile: 'root: installationRoot session: sessionId
 | name |
 name := sessionId asString.
 ((name matchesRegex: ''[A-Za-z0-9][A-Za-z0-9._-]*'') and: [
  name size <= 96 and: [ (name endsWith: ''.'') not ] ])
  ifFalse: [ self error: ''Invalid Loom browser session ID'' ].
 root := installationRoot.
 profile := root / ''state'' / ''browser-profiles'' / name.
 started := false.
 exhausted := false.
 seen := Set new.
 candidates := OrderedCollection new'.
source compile: 'start
 started ifTrue:[^ self].
 self requireExactProfile.
 pageScript := (root / ''src'' / ''runtime'' / ''zhihu-recommendations-page.js'') contents.
 backgroundPage := LMZhihuBackgroundPage new.
 backgroundPage open:''https://www.zhihu.com/'' profile:profile root:root.
 started := true. self waitForFeed'.

source compile: 'refreshFeed
 backgroundPage navigate:''https://www.zhihu.com/''.
 candidates removeAll. seen removeAll. exhausted := false.
 self waitForFeed'.

source compile: 'waitForFeed
 20 timesRepeat:[
  self enqueueCurrentCards ifTrue:[^ self].
  (Delay forMilliseconds:300) wait].
 self error:''知乎推荐页未能加载。'''.
source compile: 'requireExactProfile
 | name exact |
 "Loom session IDs can differ only by case, while Windows paths usually cannot."
 name := profile basename.
 exact := profile parent isDirectory ifTrue: [
  profile parent children detect: [ :entry | entry basename = name ] ifNone: [ nil ] ].
 (exact notNil and: [ exact isDirectory ]) ifFalse: [
  self error: ''This Loom session has no browser profile. Open Zhihu and sign in first.'' ].
 profile := exact'.
source compile: 'page: request
 | script reply |
 backgroundPage paintBackgroundPage.
 script := ''('', pageScript, '')('', (STONJSON toString:request), '')''.
 reply := backgroundPage evaluate:script.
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
  (backgroundPage click:(reply at:''selector'')) ifFalse:[^ nil] ].
 request at: ''command'' put: ''read''.
 request at: ''previousLength'' put: (reply at: ''previousLength'' ifAbsent: [ nil ]).
 12 timesRepeat: [
  (Delay forMilliseconds: 300) wait.
  reply := self page: request.
  (reply at: ''state'') = ''ok'' ifTrue: [ ^ reply at: ''text'' ].
  (reply at: ''state'') = ''unavailable'' ifTrue: [ ^ nil ] ].
 ^ nil'.
source compile: 'close
 backgroundPage ifNotNil:[backgroundPage close. backgroundPage := nil].
 started := false. exhausted := true'.
#(findBrowserCLI browserOptions browser:timeout:) do:[:selector |
 (source includesSelector:selector) ifTrue:[source removeSelector:selector]].
source
