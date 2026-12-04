"Persistent topic streams, independent selection, renewal, and targeted cancellation."
| dir service legacy cls sourceClass source item makeItem page select start topicRule answer record token next other state stale items reopened client mock call secondSource |
dir := FileLocator temp / ('loom-reader-test-', UUID new asString).
[
 makeItem := [:n | Dictionary new at:'id' put:('answer-',n asString); at:'kind' put:'answer';
  at:'url' put:('https://www.zhihu.com/question/1/answer/',n asString); at:'title' put:('推荐',n asString); yourself].
 legacy := LoomZhihuRecommendations new source:nil directory:dir; yourself.
 legacy initializeStorage.
 item := makeItem value:1.
 legacy saveContent:item text:'旧正文'.
 legacy saveAnalysis:(Dictionary new at:'summary' put:'旧摘要'; at:'assessment' put:'旧解读'; yourself) for:'answer-1' interests:nil.
 cls := LMZhihuReader newAnonymousSubclass.
 cls compile:'activate ^ self'.
 cls compile:'waitSeconds: n round: token ^ self'.
 cls compile:'judge: item rules: rules
  self assert: rules size = 1.
  ^ Dictionary new at: ''summary'' put: ''测试解读''; at: ''decisions'' put: { Dictionary new
   at: ''id'' put: (rules first at: ''id''); at: ''matched'' put: ((item at: ''id'') ~= ''answer-9''); at: ''reason'' put: ''测试依据''; yourself }; yourself'.
 service := cls new initializeAt:dir; yourself.
 page := [service viewBefore:0 after:0].
 select := [:topic | service selectTopic:topic revision:(page value at:'revision')].
 start := [:topic | service running:true topic:topic revision:(page value at:'revision')].
 self assert: (page value at:'topic') = 'ai'. self assert:(page value at:'items') isEmpty.
 self assert:((service feed:'' before:0) at:'items') size=1.
 self assert:([select value:'history'. false] on:Error do:[:e|true]).
 state := start value:'ai'. token := state at:'runId'.
 self assert:service currentRound=token.
 "An existing installation stores the active rule in reader_view before migration."
 service database:[:db | db execute:'ALTER TABLE reader_control DROP COLUMN active_topic'].
 reopened := cls new initializeAt:dir; yourself.
 self assert:reopened currentRound=token. self assert:(page value at:'activeTopic')='ai'.
 topicRule := service ruleFor:'answer-1' round:token.
 self assert:(topicRule at:'id')='ai'.
 answer := [:rule | Dictionary new at:'summary' put:'新摘要'; at:'decisions' put:{ Dictionary new at:'id' put:(rule at:'id'); at:'reason' put:'实验记录'; at:'matched' put:true; yourself }; yourself].
 record := [:candidate :round | | id rule |
  id := candidate at:'id'. service saveContent:candidate text:'正文'.
  rule := service ruleFor:id round:round.
  service recordJudgment:(answer value:rule) for:id rule:rule round:round].
 2 to:24 do:[:n | record value:(makeItem value:n) value:token].
 state := page value. items := state at:'items'.
 self assert:items size=20. self assert:(items first at:'id')='answer-2'. self assert:(state at:'more').
 self assert:(((service viewBefore:0 after:(items last at:'cursor')) at:'items') size=3).
 self assert:(service ruleFor:'answer-2' round:token) isNil.
 stale := page value at:'revision'.
 select value:'math'. self assert: service currentRound=token. self assert:(page value at:'items') isEmpty.
 self assert: ([service running:true topic:'ai' revision:stale. false] on:Error do:[:err | true]).
 next := (start value:'math') at:'runId'.
 service recordJudgment:(answer value:topicRule) for:'answer-1' rule:topicRule round:token.
 service finishRound:token status:'error' notice:'迟到的错误'.
 self assert: service currentRound=next. self assert:(page value at:'notice') isEmpty.
 sourceClass := Dictionary newAnonymousSubclass.
 sourceClass compile:'nextCandidate ^ (self at: #cards) ifEmpty:[nil] ifNotEmpty:[:cards | cards removeFirst]'.
 sourceClass compile:'read: candidate self at: #reads put:(self at:#reads)+1. ^ ''网页正文'''.
 sourceClass compile:'close self at: #closed put:true'.
 source := sourceClass new at:#cards put:({makeItem value:9. makeItem value:30. makeItem value:30} asOrderedCollection); at:#reads put:0; yourself.
 service source:source directory:dir.
 4 timesRepeat:[service stepRound:next].
 self assert: (source at:#closed). self assert:(source at:#reads)=1.
 self assert:service currentRound=next. self assert:(page value at:'status')='running'.
 self assert: ((page value at:'items') collect:[:r|r at:'id']) asArray = #('answer-30').
 select value:'ai'. self assert:(page value at:'runId')=token.
 self assert:(page value at:'status')='paused'.
 other := (start value:'ai') at:'runId'. self assert: token ~= other. self assert:(page value at:'items') size=20.
 self assert:(service ruleFor:'answer-2' round:other) isNil.
 topicRule := ((page value at:'rules') detect:[:r | (r at:'id')='ai']) copy at:'enabled' put:false; yourself.
 service saveRule:topicRule. self assert:service currentRound isNil.
 self assert: (page value at:'topic') = 'math'.
 self assert: ((page value at:'rules') collect:[:r | r at:'id']) asArray = #('math').
 self assert: ([select value:'ai'. false] on:Error do:[:err|true]).
 self assert: ([start value:'ai'. false] on:Error do:[:err|true]).
 self assert: ([service saveRule:topicRule. false] on:Error do:[:err|true]).
 topicRule := (((service feed:'' before:0) at:'rules') detect:[:r | (r at:'id')='ai']) copy.
 topicRule at:'enabled' put:true; at:'prompt' put:'只收可复现的实测'.
 service saveRule:topicRule.
 select value:'ai'.
 other := (start value:'ai') at:'runId'.
 topicRule := service ruleFor:'answer-2' round:other.
 self assert:(topicRule at:'criteriaVersion')=2.
 state := answer value:topicRule.
 (state at:'decisions') first at:'id' put:'math'.
 self assert: ([service recordJudgment:state for:'answer-2' rule:topicRule round:other. false] on:Error do:[:err|true]).
 state := answer value:topicRule.
 (state at:'decisions') first at:'matched' put:false.
 service recordJudgment:state for:'answer-2' rule:topicRule round:other.
 self assert:((page value at:'items') first at:'id')='answer-2'.
 record value:(makeItem value:3) value:other.
 self assert:(((service viewBefore:0 after:((page value at:'items') last at:'cursor')) at:'items') size=3).
 service running:false.
 items := (service feed:'' before:0) at:'items'.
 self assert:(items first at:'id')='answer-30'.
 items := (service feed:'' before:(items last at:'cursor')) at:'items'.
 self assert:items size=5. self assert:(items last at:'id')='answer-1'.
 reopened := cls new initializeAt:dir; yourself.
 self assert:((reopened viewBefore:0 after:0) at:'topic')='ai'. self assert:reopened wanted not.
 self assert:((reopened contentAt:'answer-1') at:'text')='旧正文'.

 "Resume the same stream with a fresh source and hold its second model judgment inside the real invocation queue."
 mock := LMCodexClient newAnonymousSubclass.
 mock compile:'cancelTransportFor: invocation invocation message arguments last signal'.
 client := mock new.
 cls compile:'judge: item rules: rules
  | call feed client |
  feed := source. client := feed at:#client.
  call := LMInvocation new message:(Message selector:#judge:rules:interrupt: arguments:{item. rules. feed at:#release}) caller:thisContext; yourself.
  ^ client schedule:call kind:#object requiredThread:nil during:[
   feed at:#call put:call. (feed at:#entered) signal. (feed at:#release) wait.
   feed at:#lateAnswer ]'.
 cls compile:'waitSeconds: count round: token (Delay forMilliseconds:5) wait'.

 source := sourceClass new at:#cards put:OrderedCollection new; yourself.
 secondSource := sourceClass new at:#cards put:({makeItem value:31} asOrderedCollection); at:#reads put:0;
  at:#client put:client; at:#entered put:Semaphore new; at:#release put:Semaphore new; at:#lateAnswer put:(answer value:topicRule); yourself.
 source at:#next put:secondSource.
 cls compile:'closeSource | next | next := source ifNotNil:[source at:#next ifAbsent:[nil]]. super closeSource. source := next'.
 cls removeSelector:#activate.
 service source:source directory:dir.
 select value:'math'. start value:'math'.
 [
  self assert:((secondSource at:#entered) waitTimeoutSeconds:5) not.
  call := secondSource at:#call.
  self assert:(source at:#closed). self assert:call canCancel.
  select value:'ai'. self assert:call canCancel.
  select value:'math'. service running:false topic:'math' revision:(page value at:'revision').
  self assert:call isCancellationRequested.
  250 timesRepeat:[(secondSource at:#closed ifAbsent:[false]) ifFalse:[(Delay forMilliseconds:10) wait]].
  self assert:(secondSource at:#closed ifAbsent:[false]).
 ] ensure:[service running:false. (secondSource at:#release) signal].
 self assert:((page value at:'items') collect:[:r|r at:'id']) asArray = #('answer-30').
] ensure:[dir ensureDeleteAll].
'知乎过滤流续读、分页、跨批次去重、暂停中断与过期回包验证通过'
