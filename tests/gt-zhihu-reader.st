"Durable topic judgments, historical imports and merged reading-stream behavior."
| dir service legacy item rules judge decision feed spec latest before other |
dir := FileLocator temp / ('loom-reader-test-', UUID new asString).
[
 legacy := LoomZhihuRecommendations new source: nil directory: dir; yourself.
 legacy initializeStorage.
 item := Dictionary new at: 'id' put: 'answer-1'; at: 'kind' put: 'answer';
  at: 'url' put: 'https://www.zhihu.com/question/2/answer/1'; at: 'title' put: '旧文章'; yourself.
 legacy saveContent: item text: '旧正文'.
 legacy saveAnalysis: (Dictionary new at: 'summary' put: '旧摘要'; at: 'assessment' put: '旧解读'; yourself) for: 'answer-1' interests: nil.
 service := LMZhihuReader new initializeAt: dir; yourself.
 feed := service feed: '' before: 0.
 self assert: (feed at: 'items') size = 1.
 self assert: ((((feed at: 'items') first at: 'matches') first at: 'reason') = '旧解读').
 self assert: (service pendingContent at: 'text') = '旧正文'.
 rules := service rulesFor: 'answer-1'.
 self assert: rules size = 2.
 judge := [ :criteria :flag | Dictionary new at: 'summary' put: '新解读';
  at: 'decisions' put: (criteria collect: [ :r | Dictionary new at: 'id' put: (r at: 'id');
   at: 'matched' put: flag; at: 'reason' put: '文中证据'; yourself ]); yourself ].
 decision := judge value: rules value: true.
 service saveJudgment: decision for: 'answer-1' rules: rules.
 service saveJudgment: decision for: 'answer-1' rules: rules.
 feed := service feed: '' before: 0.
 self assert: (feed at: 'items') size = 1.
 self assert: (((feed at: 'items') first at: 'matches') size = 3).
 self assert: (service pendingContent isNil).
 self assert: ((service feed: 'ai' before: 0) at: 'items') size = 1.
 spec := rules detect: [:r | (r at:'id') = 'ai'].
 spec := spec copy at: 'enabled' put: false; yourself.
 service saveRule: spec.
 self assert: (service rulesFor: 'answer-1') isEmpty.
 latest := ((service feed: '' before: 0) at: 'rules') detect: [:r | (r at:'id') = 'ai'].
 latest at: 'enabled' put: true; at: 'prompt' put: '新的标准'.
 service saveRule: latest.
 self assert: ([service saveRule: latest. false] on: Error do: [:e | true]).
 rules := service rulesFor: 'answer-1'.
 self assert: rules size = 1.
 service saveJudgment: (judge value: rules value: false) for: 'answer-1' rules: rules.
 self assert: ((service feed: 'ai' before: 0) at: 'items') isEmpty.
 self assert: ((service feed: 'math' before: 0) at: 'items') size = 1.
 other := item copy at: 'id' put: 'answer-2'; yourself.
 service saveContent: other text: '另一篇'.
 rules := service rulesFor: 'answer-2'.
 decision := judge value: rules value: true.
 (decision at:'decisions') last at: 'id' put: 'wrong'.
 self assert: ([ service saveJudgment: decision for:'answer-2' rules:rules. false ] on: Error do: [:e | true]).
 self assert: (service rulesFor:'answer-2') size = 2.
 service saveJudgment: (judge value: rules value:true) for:'answer-2' rules:rules.
 before := (((service feed:'' before:0) at:'items') first at:'cursor').
 self assert: ((((service feed:'' before:before) at:'items') first at:'id') = 'answer-1').
 service := LMZhihuReader new initializeAt: dir; yourself.
 self assert: service wanted not.
 self assert: service pendingContent isNil.
 self assert: ((service contentAt:'answer-2') at:'text') = '另一篇'.
 self assert: ((((service feed:'' before:0) at:'rules') detect:[:r | (r at:'id') = 'ai']) at:'prompt') = '新的标准'.
] ensure: [ dir ensureDeleteAll ].
'知乎归档迁移、规则版本、去重、分页、暂停与重开验证通过'
