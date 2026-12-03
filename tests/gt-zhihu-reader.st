"Topic selection, one live round, stale responses, durable history, and both cursor directions."
| dir service legacy cls sourceClass source item makeItem page select start topicRule answer record token next other state stale items reopened |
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
 select value:'history'.
 self assert: (page value at:'items') size = 1.
 self assert: ([start value:'history'. false] on:Error do:[:e|true]).
 select value:'ai'. state := start value:'ai'. token := state at:'runId'.
 self assert:service currentRound=token.
 self assert: ((cls new initializeAt:dir; yourself) currentRound)=token.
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
 select value:'math'. self assert: service currentRound isNil. self assert:(page value at:'items') isEmpty.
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
 service runRound:next.
 self assert: (source at:#closed). self assert:(source at:#reads)=1.
 self assert: service wanted not. self assert:(page value at:'status')='done'.
 self assert: ((page value at:'items') collect:[:r|r at:'id']) asArray = #('answer-30').
 select value:'ai'. self assert:(page value at:'runId')=token.
 self assert:(page value at:'status')='paused'.
 other := (start value:'ai') at:'runId'. self assert: token ~= other. self assert:(page value at:'items') isEmpty.
 self assert:(service ruleFor:'answer-2' round:other) isNil.
 topicRule := ((page value at:'rules') detect:[:r | (r at:'id')='ai']) copy at:'enabled' put:false; yourself.
 service saveRule:topicRule. self assert:service currentRound isNil.
 self assert: (page value at:'topic') = 'history'.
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
 self assert:(page value at:'items') isEmpty.
 select value:'history'. items := page value at:'items'. self assert:items size=20.
 self assert:(items first at:'id')='answer-30'.
 items := (service viewBefore:(items last at:'cursor') after:0) at:'items'.
 self assert:items size=5. self assert:(items last at:'id')='answer-1'.
 self assert:(((items last at:'matches') collect:[:r|r at:'name']) asArray = #('历史推荐')).
 reopened := cls new initializeAt:dir; yourself.
 self assert:((reopened viewBefore:0 after:0) at:'topic')='history'. self assert:reopened wanted not.
 self assert:((reopened contentAt:'answer-1') at:'text')='旧正文'.

 "Use the normal Start path with an isolated feed and a real background process."
 cls removeSelector:#activate.
 source := sourceClass new at:#cards put:({makeItem value:31} asOrderedCollection); at:#reads put:0; yourself.
 service source:source directory:dir.
 select value:'math'. start value:'math'.
 200 timesRepeat:[(source at:#closed ifAbsent:[false]) ifFalse:[(Delay forMilliseconds:20) wait]].
 self assert:(source at:#closed ifAbsent:[false]).
 self assert: (page value at:'status')='done'.
 self assert: ((page value at:'items') collect:[:r|r at:'id']) asArray = #('answer-31').
] ensure:[dir ensureDeleteAll].
'知乎主题互斥、独立筛选、切换与过期回包、来源耗尽、两种分页及刷新恢复通过'
