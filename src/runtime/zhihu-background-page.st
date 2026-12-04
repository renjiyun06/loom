"One headed Chromium page per source. Borrowed browsers accept a background
 tab only in an existing window. New windows belong to a private Win32 desktop."
| page |
page := (Object << #LMZhihuBackgroundPage slots: #(socket serial target session privateBrowserPid frameId); package: 'Loom-Application') install.

page class compile: 'lifecycleMutex
 ^ Smalltalk globals at:#LoomZhihuBrowserLifecycleMutex ifAbsentPut:[Mutex new]'.

page compile: 'connectTo: profile
 | file lines port path marker identity processes |
 file := profile / ''DevToolsActivePort''.
 file isFile ifFalse:[^ false].
 lines := file contents lines.
 lines size = 2 ifFalse:[^ false].
 port := lines first asInteger.
 path := lines second.
 ((port notNil and:[port between:1 and:65535]) and:[path matchesRegex:''/devtools/browser/[-0-9a-fA-F]+'']) ifFalse:[^ false].
 socket := [ZnWebSocket to:(''ws://127.0.0.1:'', port asString, path) config:[:client | client timeout:2]]
  on:Error do:[:ignored | ^ false].
 socket stream timeout:15.
 serial := 0.
 marker := profile / ''LoomBackgroundBrowser.json''.
 identity := [marker isFile ifTrue:[STONJSON fromString:marker contents]] on:Error do:[:ignored | nil].
 (identity notNil and:[(identity at:''endpoint'' ifAbsent:[nil])=path]) ifTrue:[
  processes := (self command:''SystemInfo.getProcessInfo'' params:Dictionary new session:nil) at:''processInfo''.
  (processes anySatisfy:[:p | (p at:''type'')=''browser'' and:[(p at:''id'')=(identity at:''pid'')]])
   ifTrue:[privateBrowserPid := identity at:''pid'']].
 ^ true'.

page compile: 'send: method params: params session: sessionId
 | packet |
 serial := serial + 1.
 packet := Dictionary new at:''id'' put:serial; at:''method'' put:method; at:''params'' put:params; yourself.
 sessionId ifNotNil:[packet at:''sessionId'' put:sessionId].
 socket sendMessage:(STONJSON toString:packet).
 ^ serial'.

page compile: 'command: method params: params session: sessionId
 | reply id responseId |
 id := self send:method params:params session:sessionId.
 [reply := STONJSON fromString:socket readMessage. responseId := reply at:''id'' ifAbsent:[nil].
  responseId=frameId ifTrue:[frameId := nil].
  responseId=id] whileFalse.
 reply at:''error'' ifPresent:[:err | self error:(err at:''message'')].
 ^ reply at:''result'''.

page compile: 'open: url profile: profile root: root
 [ self class lifecycleMutex critical:[self attachPageAt:profile root:root].
   self navigate:url ] on:Error do:[:err | self close. err pass]'.

page compile: 'navigate: url
 | reply |
 reply := self command:''Page.navigate'' params:(Dictionary new at:''url'' put:url; yourself) session:session.
 reply at:''errorText'' ifPresent:[:error | self error:error]'.

page compile: 'attachPageAt: profile root: root
 | powershell options |
 (self connectTo:profile) ifFalse:[
    powershell := (OSEnvironment current at:''SystemRoot'') asFileReference / ''System32'' / ''WindowsPowerShell'' / ''v1.0'' / ''powershell.exe''.
    LMPlatformTools run:powershell arguments:{''-NoProfile''. ''-NonInteractive''. ''-WindowStyle''. ''Hidden''. ''-File''.
     (root / ''src'' / ''runtime'' / ''start-zhihu-background-browser.ps1'') fullName. profile fullName} timeout:25.
    (self connectTo:profile) ifFalse:[self error:''知乎后台浏览器未就绪。''] ].
   options := Dictionary new at:''url'' put:''about:blank''; at:''background'' put:true; yourself.
   privateBrowserPid ifNil:[
    self supportsBackgroundTabs ifFalse:[self error:''当前浏览器不支持后台阅读页。'']].
   options at:''newWindow'' put:privateBrowserPid notNil; at:''focus'' put:false.
   target := (self command:''Target.createTarget'' params:options session:nil) at:''targetId''.
   session := (self command:''Target.attachToTarget'' params:(Dictionary new at:''targetId'' put:target; at:''flatten'' put:true; yourself) session:nil) at:''sessionId''.
   self command:''Emulation.setDeviceMetricsOverride'' params:(Dictionary newFrom:{''width''->1280. ''height''->900.
    ''deviceScaleFactor''->1. ''mobile''->false}) session:session'.


page compile: 'supportsBackgroundTabs
 "Older protocols silently ignore unknown parameters. Check before creating a tab in an interactive browser."
 | protocol domain create client |
 client := ZnClient new timeout:5; yourself.
 [protocol := STONJSON fromString:(client get:(''http://127.0.0.1:'', socket stream socket remotePort asString, ''/json/protocol''))]
 ensure:[client close].
 domain := (protocol at:''domains'') detect:[:d | (d at:''domain'')=''Target''] ifNone:[^ false].
 create := (domain at:''commands'') detect:[:c | (c at:''name'')=''createTarget''] ifNone:[^ false].
 ^ #(''background'' ''newWindow'') allSatisfy:[:key | (create at:''parameters'') anySatisfy:[:p | (p at:''name'')=key]]'.

page compile: 'evaluate: expression
 | answer |
 answer := self command:''Runtime.evaluate'' params:(Dictionary new at:''expression'' put:expression;
  at:''returnByValue'' put:true; yourself) session:session.
 (answer includesKey:''exceptionDetails'') ifTrue:[self error:''知乎页面读取失败。''].
 ^ (answer at:''result'') at:''value'' ifAbsent:[nil]'.

page compile: 'paintBackgroundPage
 "Chromium suspends animation frames and intersection observers in background tabs.
  Request a compositor frame for lazy-loaded content. Coalesce outstanding requests and discard
  the one-pixel response asynchronously: an occluded browser can delay the capture acknowledgement."
 (privateBrowserPid isNil and:[frameId isNil]) ifTrue:[
  frameId := self send:''Page.captureScreenshot'' params:(Dictionary newFrom:{
   ''captureBeyondViewport''->false. ''clip''->(Dictionary newFrom:{''x''->0. ''y''->0. ''width''->1. ''height''->1. ''scale''->1})}) session:session]'.

page compile: 'click: selector
 | point params |
 point := self evaluate:(''(() => {
  const button = document.querySelector('', (STONJSON toString:selector), '');
  if (!button) return null;
  button.scrollIntoView({block:"center",behavior:"instant"});
  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  return button.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
 })()'').
 point ifNil:[^ false].
 params := point at:''button'' put:''left''; at:''clickCount'' put:1; yourself.
 #(''mousePressed'' ''mouseReleased'') do:[:type |
  params at:''type'' put:type.
  self command:''Input.dispatchMouseEvent'' params:params session:session].
 ^ true'.

page compile: 'close
 self class lifecycleMutex critical:[self closePage]'.

page compile: 'closePage
 socket ifNil:[^ self].
 [ [target ifNotNil:[self command:''Target.closeTarget'' params:(Dictionary new at:''targetId'' put:target; yourself) session:nil].
    privateBrowserPid ifNotNil:[ | remaining |
     remaining := (self command:''Target.getTargets'' params:Dictionary new session:nil) at:''targetInfos''.
     (remaining noneSatisfy:[:t | (t at:''type'')=''page'']) ifTrue:[
      self command:''Browser.close'' params:Dictionary new session:nil]] ]
   on:Error do:[:ignored | nil] ]
 ensure:[[socket close] on:Error do:[:ignored | nil]. socket := target := session := privateBrowserPid := frameId := nil]'.
page
