"Offline coverage for Trending selection, analysis storage, and legacy library compatibility."
| directory sourceClass source alpha beta metadata job analyst attempts verify preview cached
  legacyDirectory legacyJob legacyAnalysis legacyResult mechanism cases links detailedAnalyst stored |
directory := FileLocator temp / ('loom-github-trending-test-', UUID new asString).
verify := [ :condition :message | condition ifFalse: [ self error: message ] ].
sourceClass := Dictionary newAnonymousSubclass.
sourceClass compile: 'repositoryNames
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
 at: 'names' put: #('example/alpha' 'EXAMPLE/ALPHA' 'former/alpha' 'example/beta');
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
preview := job runWith: analyst limit: 2.
verify value: ((preview at: 'candidateCount') = 3) value: 'Repeated names must merge before resolving IDs'.
verify value: (attempts asSet = #(101 202) asSet and: [ attempts size = 2 ])
 value: 'The analyst must receive each distinct repository exactly once'.
verify value: ((preview at: 'repositories') size = 2 and: [
 (preview at: 'repositories') allSatisfy: [ :item |
  (item at: 'status') = 'preview' and: [
   ((item at: 'analysis') at: 'repositoryId') = ((item at: 'repository') at: 'repositoryId') ] ] ])
 value: 'Preview must return the analysis for each repository'.

alpha at: 'stars' put: 999.
job := LoomGitHubTrending new source: source directory: directory; yourself.
cached := job runWith: analyst limit: 1.
verify value: ((cached at: 'repositories') size = 1 and: [
 (((cached at: 'repositories') first at: 'repository') at: 'stars') = 999 and: [
  ((cached at: 'repositories') first at: 'analysis') = ((preview at: 'repositories') first at: 'analysis') and: [
   attempts size = 2 ] ] ])
 value: 'A new job must respect the limit and pair the current metadata with the stored analysis'.

legacyDirectory := FileLocator temp / ('loom-github-trending-legacy-test-', UUID new asString).
legacyDirectory ensureCreateDirectory.
legacyJob := LoomGitHubTrending new source: source directory: legacyDirectory; yourself.
legacyAnalysis := (preview at: 'repositories') first at: 'analysis'.
legacyJob database: [ :db |
 db execute: 'CREATE TABLE repositories (
  id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, analysis TEXT NOT NULL, analyzed_at TEXT NOT NULL,
  notification_id TEXT, notification_text TEXT, delivered_at TEXT)'.
 db execute: 'CREATE TABLE repository_notification_parts (
  repository_id INTEGER NOT NULL REFERENCES repositories(id), part_number INTEGER NOT NULL,
  notification_id TEXT NOT NULL, body TEXT NOT NULL, accepted_at TEXT,
  PRIMARY KEY(repository_id,part_number))'.
 db execute: 'INSERT INTO repositories (id,full_name,analysis,analyzed_at,notification_id,delivered_at) VALUES(?,?,?,?,?,?)'
  values: { 101. 'example/alpha'. STONJSON toString: legacyAnalysis. 'saved'. 'legacy-notice'. 'accepted' }.
 db execute: 'INSERT INTO repository_notification_parts
  (repository_id,part_number,notification_id,body,accepted_at) VALUES(?,?,?,?,?)'
  values: #(101 1 'legacy-notice' 'frozen text' 'accepted') ].
legacyResult := legacyJob runWith: analyst limit: nil.
verify value: ((legacyResult at: 'repositories') size = 2 and: [
 ((legacyResult at: 'repositories') first at: 'analysis') = legacyAnalysis and: [
  ((legacyResult at: 'repositories') first at: 'status') = 'preview' and: [
   (attempts occurrencesOf: 101) = 1 ] ] ])
 value: 'A repository from an earlier database must still appear with its stored analysis'.
verify value: (legacyJob database: [ :db |
 (db execute: 'SELECT delivered_at FROM repositories WHERE id=101') first = 'accepted' and: [
  (db execute: 'SELECT body FROM repository_notification_parts WHERE repository_id=101') first = 'frozen text' ] ])
 value: 'Opening the library does not modify historical receipt data'.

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
preview := job runWith: detailedAnalyst limit: 1.
stored := (preview at: 'repositories') first at: 'analysis'.
verify value: ((stored at: 'howItWorks') = mechanism and: [
 (stored at: 'useCases') asArray = cases asArray and: [
  (stored at: 'sources') asArray = links asArray ] ])
 value: 'Store the full analysis, including indentation, long use cases and all sources'.

job := LoomGitHubTrending new source: source directory: directory; yourself.
cached := job runWith: detailedAnalyst limit: nil.
verify value: (((cached at: 'repositories') first at: 'analysis') = stored and: [
 (attempts occurrencesOf: 303) = 1 ])
 value: 'Reopen and reuse the full stored analysis'.
'GT GitHub Trending contract passed'
