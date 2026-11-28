"Offline coverage for Zhihu recommendation selection and local analysis storage."
| directory sourceClass candidate freshSource feed options analysis analyst judged verify preview
  bounded plain alternate originalSource reusedSource reopened item failed |
directory := FileLocator temp / ('loom-zhihu-recommendations-test-', UUID new asString).
verify := [ :condition :message | condition ifFalse: [ self error: message ] ].
sourceClass := Dictionary newAnonymousSubclass.
sourceClass compile: 'nextCandidate
 | index candidates |
 index := (self at: ''index'') + 1.
 self at: ''index'' put: index.
 candidates := self at: ''candidates''.
 ^ index > candidates size ifTrue: [ nil ] ifFalse: [ (candidates at: index) copy ]'.
sourceClass compile: 'read: candidate
 | id |
 id := candidate at: ''id''.
 (self at: ''attempts'') add: id.
 ^ (self at: ''bodies'') at: id ifAbsent: [ nil ]'.
candidate := [ :id :kind :url |
 Dictionary new at: 'id' put: id; at: 'kind' put: kind;
  at: 'title' put: 'Fixture ', id; at: 'url' put: url; yourself ].
feed := {
 candidate value: 'video-1' value: 'video' value: 'https://www.zhihu.com/zvideo/1'.
 candidate value: 'answer-1' value: 'answer' value: 'https://www.zhihu.com/question/1/answer/1'.
 candidate value: 'answer-1' value: 'answer' value: 'https://www.zhihu.com/question/1/answer/1'.
 candidate value: 'article-2' value: 'article' value: 'https://zhuanlan.zhihu.com/p/2'.
 candidate value: 'article-3' value: 'article' value: 'https://zhuanlan.zhihu.com/p/3'.
 candidate value: 'answer-4' value: 'answer' value: 'https://www.zhihu.com/question/1/answer/4'.
 candidate value: 'article-5' value: 'article' value: 'https://zhuanlan.zhihu.com/p/5' }.
freshSource := [ :candidates |
 sourceClass new at: 'index' put: 0; at: 'candidates' put: candidates;
  at: 'attempts' put: OrderedCollection new;
  at: 'bodies' put: (Dictionary new
   at: 'answer-1' put: 'An announcement without a working example.';
   at: 'article-3' put: 'A worked example for a software team.';
   at: 'answer-4' put: 'A worked example with measurable results.'; yourself); yourself ].
options := Dictionary new at: 'scanLimit' put: 6; at: 'targetMatches' put: 2;
 at: 'interests' put: 'Look for worked examples.'; yourself.
judged := OrderedCollection new.
analysis := [ :entry |
 Dictionary new at: 'summary' put: '正文概述：', (entry at: 'id');
  at: 'keyPoints' put: #('逐条提炼了正文的要点');
  at: 'assessment' put: '判断依据来自文章正文。'; yourself ].
analyst := [ :entry :interests |
 | body |
 verify value: (interests = (options at: 'interests')) value: 'Pass the requested interests to the analyst'.
 body := entry at: 'text'.
 judged add: (entry at: 'id').
 (analysis value: entry) at: 'matched' put: (body includesSubstring: 'worked example');
  at: 'reason' put: '兴趣判断以正文为依据。'; yourself ].

originalSource := freshSource value: feed.
preview := (LoomZhihuRecommendations new source: originalSource directory: directory; yourself)
 runWith: options evaluating: analyst.
verify value: ((preview at: 'stopReason') = 'targetReached' and: [
 ((preview at: 'items') collect: [ :item | item at: 'id' ]) asArray = #('article-3' 'answer-4') ])
 value: 'Stop as soon as the requested number of items match and retain feed order'.
verify value: ((preview at: 'scanned') = 4 and: [ (preview at: 'read') = 3 and: [
 (preview at: 'unreadable') = 1 and: [ (preview at: 'matched') = 2 and: [
 (preview at: 'analyzed') = 3 ] ] ] ])
 value: 'Count unreadable items toward the scan budget and skip duplicates and videos'.
verify value: ((originalSource at: 'attempts') asArray = #('answer-1' 'article-2' 'article-3' 'answer-4') and: [
 judged asArray = #('answer-1' 'article-3' 'answer-4') ])
 value: 'Read each eligible body once and analyze readable content'.
verify value: (((((preview at: 'items') first at: 'analysis') at: 'keyPoints') first) = '逐条提炼了正文的要点')
 value: 'Return the substantive analysis alongside the matching item'.

reusedSource := freshSource value: feed.
reopened := LoomZhihuRecommendations new source: reusedSource directory: directory; yourself.
item := reopened contentAt: 'answer-1'.
verify value: ((item at: 'kind') = 'answer' and: [
 (item at: 'url') = 'https://www.zhihu.com/question/1/answer/1' and: [
 (item at: 'text') = 'An announcement without a working example.' ] ])
 value: 'A nonmatching item must still retain its actual body and metadata after reopening'.
verify value: (((reopened analysisAt: 'answer-1' interests: (options at: 'interests')) at: 'matched') = false)
 value: 'Persist the analysis of nonmatching content'.
bounded := reopened
 runWith: (options copy at: 'scanLimit' put: 2; at: 'interests' put: '  Look for worked examples.  '; yourself)
 evaluating: [ :entry :interests | self error: 'A matching saved analysis should be reused' ].
verify value: ((bounded at: 'stopReason') = 'scanLimitReached' and: [
 (bounded at: 'scanned') = 2 and: [ (bounded at: 'matched') = 0 and: [
 (bounded at: 'reused') = 1 ] ] ])
 value: 'The scan limit takes effect even while more matches are needed'.
verify value: ((reusedSource at: 'attempts') asArray = #('article-2'))
 value: 'Reuse stored readable bodies while allowing previously unreadable items to be tried again'.

alternate := (LoomZhihuRecommendations new source: (freshSource value: { feed second }) directory: directory; yourself)
 runWith: (options copy at: 'targetMatches' put: 1; at: 'interests' put: 'Look for announcements.'; yourself)
 evaluating: [ :entry :interests |
  verify value: (interests = 'Look for announcements.') value: 'Evaluate the current interests'.
  (analysis value: entry) at: 'matched' put: true; at: 'reason' put: '这篇正文是发布公告。'; yourself ].
verify value: (((alternate at: 'items') size = 1) and: [
 ((reopened analysisAt: 'answer-1' interests: 'Look for announcements.') at: 'matched') = true and: [
 ((reopened analysisAt: 'answer-1' interests: (options at: 'interests')) at: 'matched') = false ] ])
 value: 'Save a separate judgment for each interest without overwriting prior judgments'.

plain := (LoomZhihuRecommendations new source: (freshSource value: { feed second }) directory: directory; yourself)
 runWith: (Dictionary new at: 'scanLimit' put: 3; yourself)
 evaluating: [ :entry :interests |
  verify value: interests isNil value: 'Pass nil for an unfiltered analysis'.
  analysis value: entry ].
verify value: ((plain at: 'stopReason') = 'feedExhausted' and: [
 (plain at: 'analyzed') = 1 and: [
 ((plain at: 'items') collect: [ :result | result at: 'id' ]) asArray = #('answer-1') ] ])
 value: 'Analyze readable items without interests and report when the feed ends'.
verify value: (((reopened analysisAt: 'answer-1' interests: nil) at: 'summary') = '正文概述：answer-1')
 value: 'Persist the unfiltered substantive analysis'.

failed := (LoomZhihuRecommendations new source: (freshSource value: { feed fifth }) directory: directory; yourself)
 runWith: options copy evaluating: [ :entry :interests | Dictionary new ].
verify value: ((failed at: 'reused') = 1 and: [ (failed at: 'stopReason') = 'feedExhausted' ])
 value: 'A saved complete analysis does not call the evaluator again'.
failed := (LoomZhihuRecommendations new source: (freshSource value: { feed fifth }) directory: directory; yourself)
 runWith: (options copy at: 'interests' put: 'Unseen criteria'; yourself)
 evaluating: [ :entry :interests | Dictionary new ].
verify value: ((failed at: 'stopReason') = 'analysisError' and: [
 (reopened contentAt: 'article-3') notNil and: [
 (reopened analysisAt: 'article-3' interests: 'Unseen criteria') isNil ] ])
 value: 'A malformed analysis leaves the readable body and existing analyses available for a retry'.
'GT Zhihu Recommendations contract passed'
