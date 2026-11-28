"Offline coverage for Zhihu recommendation selection and Weixin delivery."
| directory sourceClass candidate freshSource feed options analyst judged verify preview bounded plain firstDelivery retryDelivery
  afterDelivery firstNotice retriedNotice noNotice pushFeed unavailable |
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
noNotice := [ :body :id | self error: 'A preview must not send a notification' ].
judged := OrderedCollection new.
analyst := [ :entry :interests |
 | body |
 verify value: (interests = (options at: 'interests')) value: 'Pass the requested interests to the analyst'.
 body := entry at: 'text'.
 judged add: (entry at: 'id').
 Dictionary new at: 'matched' put: (body includesSubstring: 'worked example');
  at: 'reason' put: 'The decision was based on the article body.'; yourself ].

unavailable := freshSource value: feed.
preview := (LoomZhihuRecommendations new source: unavailable directory: directory; yourself)
 runWith: options evaluating: analyst notifying: noNotice.
verify value: ((preview at: 'stopReason') = 'targetReached' and: [
 ((preview at: 'items') collect: [ :item | item at: 'id' ]) asArray = #('article-3' 'answer-4') ])
 value: 'Stop as soon as the requested number of items match and retain feed order'.
verify value: ((preview at: 'scanned') = 4 and: [ (preview at: 'read') = 3 and: [
 (preview at: 'unreadable') = 1 and: [ (preview at: 'matched') = 2 ] ] ])
 value: 'Count unreadable items toward the scan budget and skip duplicates and videos'.
verify value: ((unavailable at: 'attempts') asArray = #('answer-1' 'article-2' 'article-3' 'answer-4') and: [
 judged asArray = #('answer-1' 'article-3' 'answer-4') ])
 value: 'Read each eligible body once and judge only readable content'.

bounded := (LoomZhihuRecommendations new source: (freshSource value: feed) directory: directory; yourself)
 runWith: (options copy at: 'scanLimit' put: 2; yourself) evaluating: analyst notifying: noNotice.
verify value: ((bounded at: 'stopReason') = 'scanLimitReached' and: [
 (bounded at: 'scanned') = 2 and: [ (bounded at: 'matched') = 0 ] ])
 value: 'The scan limit takes effect even while more matches are needed'.

plain := (LoomZhihuRecommendations new source: (freshSource value: { feed second }) directory: directory; yourself)
 runWith: (Dictionary new at: 'scanLimit' put: 3; yourself)
 evaluating: [ :entry :interests | self error: 'No analysis needed for an unfiltered preview' ] notifying: noNotice.
verify value: ((plain at: 'stopReason') = 'feedExhausted' and: [
 ((plain at: 'items') collect: [ :item | item at: 'id' ]) asArray = #('answer-1') ])
 value: 'Without interests, return the readable items and report when the feed ends'.

pushFeed := { feed fifth }.
options at: 'pushToWeixin' put: true; at: 'targetMatches' put: 1.
firstDelivery := (LoomZhihuRecommendations new source: (freshSource value: pushFeed) directory: directory; yourself)
 runWith: options evaluating: analyst notifying: [ :body :id |
  verify value: firstNotice isNil value: 'Prepare one notification for a matched item'.
  firstNotice := { body. id }.
  Dictionary new at: 'id' put: id; at: 'phase' put: 'delivery_unknown'; yourself ].
verify value: (firstNotice notNil and: [
 (firstNotice first includesSubstring: 'https://zhuanlan.zhihu.com/p/3') and: [
 (firstDelivery at: 'matched') = 1 ] ])
 value: 'Send the matched recommendation with its original link'.
retryDelivery := (LoomZhihuRecommendations new source: (freshSource value: pushFeed) directory: directory; yourself)
 runWith: options evaluating: analyst notifying: [ :body :id |
  verify value: retriedNotice isNil value: 'Retry the pending notification once'.
  retriedNotice := { body. id }.
  Dictionary new at: 'id' put: id; at: 'phase' put: 'accepted'; yourself ].
verify value: (retriedNotice = firstNotice and: [ (retryDelivery at: 'matched') = 1 ])
 value: 'An uncertain receipt must reuse the original notification ID and payload'.
afterDelivery := (LoomZhihuRecommendations new source: (freshSource value: pushFeed) directory: directory; yourself)
 runWith: options evaluating: analyst notifying: [ :body :id | self error: 'Resent an accepted notification' ].
verify value: ((afterDelivery at: 'scanned') = 0 and: [ (afterDelivery at: 'items') isEmpty ])
 value: 'The next job must skip a delivered item before counting or sending it'.
'GT Zhihu Recommendations contract passed'
