"Use a disposable Git repository and a separate on-disk session registry, never the live token."
| base repo check tokenClass open token commit a b c d state changes snapshot empty |
base := ExperimentRoot / 'tests' / 'results' / ('code-token-', UUID new asString).
repo := base / 'repo'.
check := [ :ok :reason | ok ifFalse: [ Error signal: reason ] ].
tokenClass := LMCodeToken newAnonymousSubclass.
tokenClass addSlot: #testRegistry => InstanceVariableSlot.
tokenClass addSlot: #testRoot => InstanceVariableSlot.
tokenClass compile: 'registry ^ testRegistry'.
tokenClass compile: 'repository ^ testRoot'.
tokenClass compile: 'chatIds ^ #(''main'' ''alpha'' ''beta'' ''pool'')'.
tokenClass compile: 'workerIds ^ #(''pool'')'.
open := [ | store |
 store := LMNativeSessionRegistry new initializeAt: base / 'sessions'; yourself.
 tokenClass new instVarNamed: #testRegistry put: store; instVarNamed: #testRoot put: repo; yourself ].
commit := [ :label |
 token git: { '-c'. 'user.name=Loom test'. '-c'. 'user.email=loom@example.invalid'.
  '-c'. 'commit.gpgSign=false'. '-c'. 'core.hooksPath=', (base / 'no-hooks') fullName.
  'commit'. '--quiet'. '--allow-empty'. '-m'. label }.
 token head ].
[
 repo ensureCreateDirectory.
 token := open value.
 token git: #('init' '--quiet').
 empty := tokenClass new instVarNamed: #testRoot put: repo;
  instVarNamed: #testRegistry put: (LMNativeSessionRegistry new initializeAt: base / 'empty'; yourself); yourself.
 empty start.
 check value: ((empty statusFor: 'main') at: 'currentAcquiredCommit') isNil value: 'unborn HEAD'.
 check value: ([ empty transferTo: 'alpha' revision: 0. false ] on: Error do: [ :ex | true ]) value: 'no handoff without HEAD'.
 check value: ((empty overview at: 'holder') = 'main') value: 'retained original owner'.
 a := commit value: 'first'.
 token start.
 state := token overview.
 check value: (state at: 'holder') = 'main' value: 'first holder'.
 check value: (state at: 'revision') = 0 value: 'initial revision'.
 check value: (state at: 'eligibleSessionIds') = #('main' 'alpha' 'beta') value: 'Chat only, no pool'.
 check value: (STONJSON fromString: (STONJSON toString: state)) = state value: 'overview JSON'.
 check value: ((token statusFor: #main) at: 'currentAcquiredCommit') = a value: 'initial SHA'.
 snapshot := token statusFor: 'alpha'.
 check value: (snapshot at: 'isHolder') not value: 'nonholder'.
 #('lastAcquiredCommit' 'lastReleasedCommit' 'currentAcquiredCommit') do: [ :key |
  check value: (snapshot at: key) isNil value: 'no invented history' ].
 #('pool' 'background') do: [ :id |
  check value: ([ token transferTo: id revision: 0. false ] on: Error do: [ :ex | true ]) value: 'ineligible target' ].
 check value: (token transferTo: 'main' revision: 0) = state value: 'same holder no-op'.
 b := commit value: 'main changed'.
 check value: ((token transferTo: 'alpha' revision: 0) at: 'revision') = 1 value: 'first transfer'.
 check value: (token transferTo: 'beta' revision: 0) isNil value: 'stale browser window'.
 state := token statusFor: 'main'.
 check value: (state at: 'lastAcquiredCommit') = a value: 'previous owner last acquired'.
 check value: (state at: 'lastReleasedCommit') = b value: 'previous owner released'.
 check value: (state at: 'currentAcquiredCommit') isNil value: 'not holding'.
 check value: ((token statusFor: 'alpha') at: 'currentAcquiredCommit') = b value: 'same boundary for recipient'.
 c := commit value: 'alpha changed'.
 token transferTo: 'beta' revision: 1.
 d := commit value: 'beta changed'.
 token transferTo: 'main' revision: 2.
 token := open value start.
 state := token statusFor: 'main'.
 check value: (state at: 'isHolder') value: 'reopened holder'.
 check value: (state at: 'revision') = 3 value: 'one row per change'.
 check value: (state at: 'lastAcquiredCommit') = a value: 'previous acquisition'.
 check value: (state at: 'lastReleasedCommit') = b value: 'release'.
 check value: (state at: 'currentAcquiredCommit') = d value: 'reacquired'.
 changes := (token git: { 'log'. '--format=%H'. '--reverse'. b, '..', d }) lines.
 check value: changes asArray = { c. d } value: 'range excludes own work'.
 snapshot := token registry database: [ :db |
  (db execute: 'SELECT json_array(from_session,to_session,transferred_at,commit_id)
   FROM code_token_handoffs WHERE revision=2') first ].
 snapshot := STONJSON fromString: snapshot.
 check value: (snapshot first = 'alpha' and: [snapshot second = 'beta' and: [
   snapshot third isNotEmpty and: [snapshot fourth = c]]]) value: 'persisted handoff'.
 token transferTo: 'alpha' revision: 3.
 token transferTo: 'main' revision: 4.
 state := token statusFor: 'main'.
 check value: (state at: 'lastAcquiredCommit') = d value: 'advance even on unchanged HEAD'.
 check value: (state at: 'lastReleasedCommit') = (state at: 'currentAcquiredCommit') value: 'no new commits'.
 token instVarNamed: #testRoot put: base.
 check value: ([ token transferTo: 'beta' revision: 5. false ] on: Error do: [ :ex | true ]) value: 'missing Git boundary'.
 check value: ((token overview at: 'revision') = 5) value: 'failed read did not transfer'
] ensure: [ base exists ifTrue: [ base deleteAll ] ].
'Code token passed'
