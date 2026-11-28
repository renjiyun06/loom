"Offline coverage for Trending analysis storage and Weixin notification retries."
| directory sourceClass source alpha beta metadata job analyst attempts deliveries verify preview firstSend retry final
  mechanism cases links detailedAnalyst stored multipart partial firstPart waitingPart resumedParts resumed sentText |
directory := FileLocator temp / ('loom-github-trending-test-', UUID new asString).
verify := [ :condition :message | condition ifFalse: [ self error: message ] ].
sourceClass := Dictionary newAnonymousSubclass.
sourceClass compile: 'repositoryNames
 (self at: ''offline'' ifAbsent: [ false ]) ifTrue: [ self error: ''Fixture GitHub outage'' ].
 ^ self at: ''names'''.
sourceClass compile: 'repositoryNamed: aName
 ^ ((self at: ''metadata'') at: aName) copy'.
alpha := Dictionary new
 at: 'repositoryId' put: 101; at: 'fullName' put: 'example/alpha';
 at: 'url' put: 'https://github.com/example/alpha'; at: 'stars' put: 100;
 at: 'forks' put: 12; yourself.
beta := Dictionary new
 at: 'repositoryId' put: 202; at: 'fullName' put: 'example/beta';
 at: 'url' put: 'https://github.com/example/beta'; at: 'stars' put: 50;
 at: 'forks' put: 3; yourself.
metadata := Dictionary new at: 'example/alpha' put: alpha;
 at: 'former/alpha' put: alpha; at: 'example/beta' put: beta; yourself.
source := sourceClass new
 at: 'names' put: #('example/alpha' 'example/alpha' 'former/alpha' 'example/beta');
 at: 'metadata' put: metadata; yourself.
attempts := OrderedCollection new.
analyst := [ :repository |
 | id |
 id := repository at: 'repositoryId'.
 attempts add: id.
 Dictionary new
  at: 'repositoryId' put: id;
  at: 'summary' put: 'A small tool for developers to inspect exported data.';
  at: 'problemSolved' put: 'Turns exported records into a readable overview.';
  at: 'howItWorks' put: 'Read a local file and show a table of the records.';
  at: 'useCases' put: #('Inspect a saved dataset before importing it.');
  at: 'limitations' put: 'The example only accepts local files.';
  at: 'sources' put: { repository at: 'url' }; yourself ].

job := LoomGitHubTrending new source: source directory: directory; yourself.
preview := job runWith: analyst limit: 2 notifying: nil.
verify value: ((preview at: 'candidateCount') = 3) value: 'Repeated names must merge before resolving IDs'.
verify value: (attempts asSet = #(101 202) asSet and: [ attempts size = 2 ])
 value: 'The analyst must receive each distinct repository exactly once'.
verify value: ((preview at: 'repositories') size = 2 and: [
 (preview at: 'repositories') allSatisfy: [ :item |
  (item at: 'status') = 'preview' and: [
   ((item at: 'analysis') at: 'repositoryId') = ((item at: 'repository') at: 'repositoryId') ] ] ])
 value: 'Preview must return the analysis for each repository'.

job := LoomGitHubTrending new source: source directory: directory; yourself.
job database: [ :db | db execute: 'UPDATE repositories SET notification_id=?,notification_text=? WHERE id=?'
 values: #('gh-trending-legacy-alpha' 'example/alpha frozen legacy notification' 101) ].
deliveries := Dictionary new.
firstSend := job runWith: analyst limit: 2 notifying: [ :body :id |
 deliveries at: body put: id.
 Dictionary new at: 'id' put: id; at: 'phase' put:
  ((body includesSubstring: 'example/alpha') ifTrue: [ 'missing_context' ] ifFalse: [ 'send_failed' ]); yourself ].
verify value: ((firstSend at: 'repositories') size = 2 and: [
 (firstSend at: 'repositories') allSatisfy: [ :item | (item at: 'status') = 'failed' ] ])
 value: 'A nonaccepted Weixin receipt must leave the notification eligible for retry'.
verify value: (attempts size = 2 and: [ deliveries size = 2 ])
 value: 'A new job instance must reuse the stored analyses and create a per-project notification'.
verify value: ((deliveries at: 'example/alpha frozen legacy notification') = 'gh-trending-legacy-alpha')
 value: 'A pending single-message notification must preserve the ID and body recorded before the upgrade'.

alpha at: 'stars' put: 999.
beta at: 'forks' put: 40.
source at: 'offline' put: true.
job := LoomGitHubTrending new source: source directory: directory; yourself.
retry := job runWith: analyst limit: 2 notifying: [ :body :id |
 | previous |
 previous := deliveries removeKey: body ifAbsent: [ self error: 'Retry changed the notification text' ].
 verify value: ((body includesSubstring: 'example/alpha') = (previous = id))
  value: 'Keep the ID for a missing context and rotate it only after a definitive rejection'.
 Dictionary new at: 'id' put: id; at: 'phase' put: 'accepted';
  at: 'serverReplyId' put: 'fixture-message'; yourself ].
verify value: ((retry at: 'sourceError') = 'Fixture GitHub outage')
 value: 'Retry stored notifications during a GitHub outage and expose the fetch failure'.
verify value: (deliveries isEmpty and: [ (retry at: 'repositories') size = 2 and: [
 (retry at: 'repositories') allSatisfy: [ :item | (item at: 'status') = 'delivered' ] ] ])
 value: 'Accepted retries must mark both repositories delivered'.

source at: 'offline' put: false.
job := LoomGitHubTrending new source: source directory: directory; yourself.
final := job runWith: analyst limit: 2 notifying: [ :body :id | self error: 'A delivered repository was sent again' ].
verify value: ((final at: 'skippedDelivered') = 2 and: [
 (final at: 'repositories') isEmpty and: [ attempts size = 2 ] ])
 value: 'Later runs must exclude delivered repositories from analysis and notification'.

metadata at: 'example/gamma' put: (beta copy
 at: 'repositoryId' put: 303; at: 'fullName' put: 'example/gamma';
 at: 'url' put: 'https://github.com/example/gamma'; yourself).
source at: 'names' put: #('example/gamma').
mechanism := String lf join: {
 '输入文件'.
 (String new: 2100 withAll: $~).
 '  处理过程中的缩进应当原样保留'.
 (String new: 2200 withAll: $^).
 '结果末尾标记' }.
cases := (1 to: 5) collect: [ :index | '适用场景 ', index asString, ' ', (String new: 110 withAll: $z) ].
links := (1 to: 10) collect: [ :index | 'https://github.com/example/gamma#section-', index asString ].
detailedAnalyst := [ :repository |
 (analyst value: repository) at: 'howItWorks' put: mechanism;
  at: 'useCases' put: cases asArray; at: 'sources' put: links asArray; yourself ].
preview := job runWith: detailedAnalyst limit: 1 notifying: nil.
stored := (preview at: 'repositories') first at: 'analysis'.
verify value: ((stored at: 'howItWorks') = mechanism and: [
 (stored at: 'useCases') asArray = cases asArray and: [
  (stored at: 'sources') asArray = links asArray ] ])
 value: 'Store the full analysis, including indentation, long use cases and all sources'.

job := LoomGitHubTrending new source: source directory: directory; yourself.
multipart := OrderedCollection new.
partial := job runWith: detailedAnalyst limit: 1 notifying: [ :body :id |
 multipart add: { body. id }.
 Dictionary new at: 'id' put: id; at: 'phase' put:
  (multipart size = 1 ifTrue: [ 'accepted' ] ifFalse: [ 'delivery_unknown' ]); yourself ].
verify value: (((partial at: 'repositories') first at: 'status') = 'failed')
 value: 'A partially accepted notification cannot mark the repository delivered'.
verify value: (multipart size = 2) value: 'Pause at the first part without an accepted receipt'.
firstPart := multipart first.
waitingPart := multipart second.
verify value: ((firstPart first includesSubstring: '[1/') and: [
 waitingPart first includesSubstring: '[2/' ])
 value: 'Long notifications must show their part numbers'.

source at: 'offline' put: true.
job := LoomGitHubTrending new source: source directory: directory; yourself.
resumedParts := OrderedCollection new.
resumed := job runWith: detailedAnalyst limit: 1 notifying: [ :body :id |
 resumedParts add: { body. id }.
 Dictionary new at: 'id' put: id; at: 'phase' put: 'accepted'; yourself ].
verify value: (resumedParts notEmpty and: [ resumedParts first = waitingPart ])
 value: 'Retry the unconfirmed part with its original text and notification ID'.
verify value: ((resumedParts noneSatisfy: [ :part | part second = firstPart second ]) and: [
 (resumedParts anySatisfy: [ :part | part first includesSubstring: '结果末尾标记' ]) and: [
  (({ firstPart }, resumedParts asArray) allSatisfy: [ :part | part first size <= 1900 ]) ] ])
 value: 'Send every remaining part within the Weixin limit and skip accepted parts'.
sentText := String lf join: (({ firstPart }, resumedParts asArray) collect: #first).
verify value: ((sentText occurrencesOf: $~) = 2100 and: [ (sentText occurrencesOf: $^) = 2200 ])
 value: 'Do not truncate or duplicate any of the analysis when splitting the notification'.
verify value: (((resumed at: 'repositories') first at: 'status') = 'delivered')
 value: 'Mark the repository delivered after the retry receives every receipt'.
source at: 'offline' put: false.
final := job runWith: detailedAnalyst limit: 1 notifying: [ :body :id | self error: 'Resent a delivered report' ].
verify value: ((final at: 'skippedDelivered') = 1 and: [
 (final at: 'repositories') isEmpty and: [ (attempts occurrencesOf: 303) = 1 ] ])
 value: 'Do not analyze or send a completed multipart report again'.
'GT GitHub Trending contract passed'
