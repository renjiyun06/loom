"Bounded activity history for one dashboard card."
| reader registry |
registry := LMNativeSessionRegistry.
registry compile: 'dashboardActivityWindowFor: session bounds: bounds move: move following: following after: previous
 ^ self database: [ :db | | scope where args range rows items first last older newer |
  scope := self activityScopeFor: session managedOnly: false.
  (previous notNil and: [ (self one: ''SELECT 1'', self activitySource,
   '' WHERE a.change_revision > ?'', scope first, '' LIMIT 1'' values: {previous}, scope second on: db) isNil ])
   ifTrue: [ ^ Dictionary new at: ''revision'' put: revision; yourself ].
  where := self activityVisibility, scope first.
  args := scope second.
  range := move ifNil: [ following ifTrue: [ #(nil nil) ] ifFalse: [ bounds ] ]
   ifNotNil: [ self dashboardActivityRangeFor: move bounds: bounds where: where values: args on: db ].
  rows := self dashboardActivityRowsIn: range where: where values: args on: db.
  first := rows ifEmpty: [ range first ] ifNotEmpty: [ rows first at: ''seq'' ].
  last := rows ifEmpty: [ range second ] ifNotEmpty: [ rows last at: ''seq'' ].
  older := first notNil and: [ (self one: ''SELECT 1'', self activitySource, '' WHERE '', where,
   '' AND a.seq < ? LIMIT 1'' values: args, { first } on: db) notNil ].
  newer := last notNil and: [ (self one: ''SELECT 1'', self activitySource, '' WHERE '', where,
   '' AND a.seq > ? LIMIT 1'' values: args, { last } on: db) notNil ].
  items := rows asArray.
  Dictionary new at: ''items'' put: items; at: ''older'' put: older; at: ''newer'' put: newer;
   at: ''bounds'' put: { range first ifNil: [ first ]. range second ifNil: [ last ] };
   at: ''revision'' put: revision; yourself ]'.
registry compile: 'dashboardActivityRangeFor: move bounds: bounds where: where values: args on: db
 | anchor earlier ordering relation next |
 anchor := move second.
 anchor ifNil: [ ^ bounds ].
 earlier := move first = #older.
 ordering := earlier ifTrue: [ '' DESC'' ] ifFalse: [ '' ASC'' ].
 relation := earlier ifTrue: [ '' < ?'' ] ifFalse: [ '' > ?'' ].
 next := (db execute: ''SELECT a.seq'', self activitySource, '' WHERE '', where,
  '' AND a.seq'', relation, '' ORDER BY a.seq'', ordering, '' LIMIT 50''
  values: args, { anchor }) ifEmpty: [ nil ] ifNotEmpty: [ :rows | rows last asInteger ].
 ^ next ifNil: [ bounds ] ifNotNil: [ earlier ifTrue: [ { next. nil } ] ifFalse: [ { nil. next } ] ]'.
registry compile: 'dashboardActivityRowsIn: bounds where: where values: args on: db
 | predicate values descending rows |
 predicate := where. values := args.
 descending := bounds first isNil.
 bounds first ifNotNil: [ :first | predicate := predicate, '' AND a.seq >= ?''. values := values, { first } ].
 bounds second ifNotNil: [ :last | predicate := predicate, '' AND a.seq <= ?''. values := values, { last } ].
 rows := self activitySummariesWhere: predicate, '' ORDER BY a.seq'',
  (descending ifTrue: [ '' DESC'' ] ifFalse: [ '' ASC'' ]), '' LIMIT 100'' values: values on: db.
 ^ descending ifTrue: [ rows reversed ] ifFalse: [ rows ]'.

reader := (Object << #LMActivityDashboardReader
 slots: #(registry explicitRegistry selection bounds revision wasFollowing acknowledged published);
 package: 'Loom-Interface') install.
reader compile: 'registry: value explicitRegistry := value'.
reader compile: 'pageFor: sessionId request: token following: following
 | source moving forceRead move snapshot |
 source := explicitRegistry ifNil: [ (Smalltalk globals at: #LoomNativeCodexHost) registry ].
 (registry ~~ source or: [ selection ~= sessionId ]) ifTrue: [
  registry := source. selection := sessionId. bounds := #(nil nil). revision := nil.
  wasFollowing := false. acknowledged := nil. published := nil ].
 moving := token notNil and: [ token ~~ acknowledged ].
 forceRead := published isNil or: [ moving or: [ following and: [ wasFollowing not ] ] ].
 (forceRead not and: [ revision = source revision ]) ifTrue: [ wasFollowing := following. ^ published ].
 move := moving ifTrue: [ { token first. self anchorFor: token first } ].
 snapshot := source dashboardActivityWindowFor: sessionId bounds: bounds move: move following: following
  after: (forceRead ifFalse: [ revision ]).
 revision := snapshot at: ''revision''.
 wasFollowing := following and: [ moving not ].
 (snapshot includesKey: ''items'') ifFalse: [ ^ published ].
 bounds := snapshot at: ''bounds''.
 moving ifTrue: [ acknowledged := token ].
 ^ self publish: snapshot'.
reader compile: 'anchorFor: direction
 | earlier items |
 earlier := direction = #older.
 items := published ifNil: [ #() ] ifNotNil: [ published at: ''items'' ].
 ^ items ifEmpty: [ earlier ifTrue: [ bounds first ] ifFalse: [ bounds second ] ]
  ifNotEmpty: [ ((earlier ifTrue: [ items first ] ifFalse: [ items last ]) at: ''seq'') ]'.
reader compile: 'publish: snapshot
 | previous items page |
 previous := Dictionary new.
 published ifNotNil: [ (published at: ''items'') do: [ :row | previous at: (row at: ''seq'') put: row ] ].
 items := (snapshot at: ''items'') collect: [ :row | | old |
  old := previous at: (row at: ''seq'') ifAbsent: [ nil ].
  (old notNil and: [ (old at: ''revision'') = (row at: ''revision'') ]) ifTrue: [ old ] ifFalse: [ row ] ].
 page := Dictionary new at: ''items'' put: items; at: ''older'' put: (snapshot at: ''older'');
  at: ''newer'' put: (snapshot at: ''newer''); at: ''session'' put: selection;
  at: ''request'' put: acknowledged; yourself.
 published = page ifFalse: [ published := page ].
 ^ published'.
'Loom bounded activity dashboard reader installed'
