"Read public GitHub Trending pages and resolve their repository names through the GitHub REST API."
| source |
source := (Object << #LMGitHubTrendingSource
 slots: #(githubCLI);
 package: 'Loom-Application') install.
source compile: 'repositoryNames
 | names seen |
 names := OrderedCollection new.
 seen := Set new.
 #(''daily'' ''weekly'' ''monthly'') do: [ :period |
  (self repositoryNamesForPeriod: period) do: [ :name |
   (seen includes: name asLowercase) ifFalse: [
    seen add: name asLowercase.
    names add: name ] ] ].
 ^ names asArray'.
source compile: 'repositoryNamesForPeriod: period
 ^ [ self namesFromPage: (self pageForPeriod: period) ]
  on: Error do: [ :error |
   self error: ''GitHub Trending ('', period, ''): '', error messageText ]'.
source compile: 'pageForPeriod: period
 | curl |
 curl := (OSEnvironment current at: ''SystemRoot'') asFileReference / ''System32'' / ''curl.exe''.
 ^ LMPlatformTools run: curl arguments: #(''--disable'' ''--fail'' ''--silent'' ''--show-error''
  ''--location'' ''--max-time'' ''30''), { ''https://github.com/trending?since='', period } timeout: 32'.
source compile: 'namesFromPage: html
 | names rowStart rowEnd |
 "Each public board puts the canonical repository link in the heading of its Box-row article."
 names := OrderedCollection new.
 rowStart := html findString: ''<article class="Box-row">'' startingAt: 1.
 [ rowStart > 0 ] whileTrue: [
  rowEnd := html findString: ''</article>'' startingAt: rowStart.
  rowEnd = 0 ifTrue: [ self error: ''Incomplete repository row'' ].
  names add: (self nameFromRow: (html copyFrom: rowStart to: rowEnd - 1)).
  rowStart := html findString: ''<article class="Box-row">'' startingAt: rowEnd + 10 ].
 names ifEmpty: [ self error: ''No repository rows found in the page'' ].
 ^ names asArray'.
source compile: 'nameFromRow: row
 | headingStart headingEnd heading hrefStart hrefEnd name |
 headingStart := row findString: ''<h2'' startingAt: 1.
 headingStart = 0 ifTrue: [ self error: ''Missing repository heading'' ].
 headingEnd := row findString: ''</h2>'' startingAt: headingStart.
 headingEnd = 0 ifTrue: [ self error: ''Incomplete repository heading'' ].
 heading := row copyFrom: headingStart to: headingEnd - 1.
 hrefStart := heading findString: ''href="/'' startingAt: 1.
 hrefStart = 0 ifTrue: [ self error: ''Missing repository link'' ].
 hrefStart := hrefStart + 7.
 hrefEnd := heading findString: ''"'' startingAt: hrefStart.
 hrefEnd = 0 ifTrue: [ self error: ''Incomplete repository link'' ].
 name := heading copyFrom: hrefStart to: hrefEnd - 1.
 (self isRepositoryName: name) ifFalse: [ self error: ''Invalid repository link'' ].
 ^ name'.
source compile: 'isRepositoryName: name
 ^ name isString and: [
  (name matchesRegex: ''[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+'') and: [
   (name endsWith: ''/.'') not and: [ (name endsWith: ''/..'') not ] ] ]'.
source compile: 'githubCLI
 ^ githubCLI ifNil: [
  | where paths |
  where := (OSEnvironment current at: ''SystemRoot'') asFileReference / ''System32'' / ''where.exe''.
  paths := [ LMPlatformTools run: where arguments: #(''$PATH:gh.exe'') timeout: 5 ]
   on: Error do: [ :error | self error: ''GitHub CLI (gh.exe) is required on PATH for repository metadata'' ].
  githubCLI := paths lines first trimBoth asFileReference ]'.
source compile: 'repositoryNamed: name
 | info id canonicalName stars forks |
 (self isRepositoryName: name) ifFalse: [ self error: ''Expected a GitHub repository in owner/name format'' ].
 info := [ STONJSON fromString: (LMPlatformTools run: self githubCLI arguments:
  #(''api'' ''--hostname'' ''github.com'' ''--method'' ''GET''), { ''repos/'', name },
  #(''--jq'' ''{id, full_name, visibility, description, stargazers_count, forks_count}'')
  timeout: 25) ]
  on: Error do: [ :error | self error: ''GitHub repository '', name, '': '', error messageText ].
 id := info at: ''id''.
 canonicalName := info at: ''full_name''.
 stars := info at: ''stargazers_count''.
 forks := info at: ''forks_count''.
 (info at: ''visibility'') = ''public'' ifFalse: [
  self error: ''GitHub repository is no longer public: '', name ].
 ((id isInteger and: [ id > 0 ]) and: [
  (self isRepositoryName: canonicalName) and: [
   (stars isInteger and: [ stars >= 0 ]) and: [ forks isInteger and: [ forks >= 0 ] ] ] ])
  ifFalse: [ self error: ''Invalid GitHub repository metadata: '', name ].
 ^ Dictionary new
  at: ''repositoryId'' put: id;
  at: ''fullName'' put: canonicalName;
  at: ''url'' put: ''https://github.com/'', canonicalName;
  at: ''description'' put: (info at: ''description'');
  at: ''stars'' put: stars;
  at: ''forks'' put: forks;
  yourself'.
source
