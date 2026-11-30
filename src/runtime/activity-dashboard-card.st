"An independently scrollable activity list for one Loom session."
| card |
card := (Object << #LMActivityDashboardCard
 slots: #(sessionId world root title stateLabel emptyLabel list items page limit follow caption expansions detailModes closed);
 package: 'Loom-Interface') install.
card compile: 'initializeFor: id in: aWorld
 sessionId := id.
 world := aWorld.
 caption := id.
 items := OrderedCollection new.
 expansions := Dictionary new.
 detailModes := Dictionary new.
 limit := self pageSize.
 follow := true.
 closed := false.
 self build.
 ^ self'.
card compile: 'element ^ root'.
card compile: 'pageSize ^ 100'.
card compile: 'pageLimit ^ limit'.
card compile: 'close
 closed := true.
 world := nil'.
card compile: 'build
 | header rule content viewport |
 root := BrVerticalPane new id: #loomActivityDashboardCard; hMatchParent; vExact: 340;
  padding: (BlInsets all: 12); background: Color white;
  border: (BlBorder paint: (Color gray: 0.87) width: 1);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 8); yourself.
 root userData at: #loomSessionId put: sessionId.
 root layout cellSpacing: 5.
 header := BrHorizontalPane new hMatchParent; vExact: 28; alignCenterLeft; yourself.
 header layout cellSpacing: 8.
 title := (LMChatStyle label: sessionId size: 14) id: #loomActivityDashboardSessionTitle;
  hMatchParent; yourself.
 title addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: caption size: 12 ]).
 title addEventHandlerOn: BlElementExtentChangedEvent do: [ :event | self fitTitle ].
 stateLabel := (LMChatStyle label: ''空闲'' size: 12) id: #loomActivityDashboardSessionState;
  hExact: 44; yourself.
 header addChildren: { title. stateLabel }.
 rule := BrHorizontalPane new hMatchParent; vExact: 1; background: (Color gray: 0.91); yourself.
 content := BlElement new layout: BlFrameLayout new;
  constraintsDo: [ :c | c horizontal matchParent. c vertical matchParent ]; yourself.
 list := BrSimpleList new id: #loomActivityDashboardCardList; matchParent;
  itemType: [ :factory :item :index | LMConversationActivityView ];
  itemStencil: [ LMConversationActivityView new controller: self; yourself ];
  itemDataBinder: [ :row :item :index |
   [ row descriptor: item ] on: Error do: [ :error | row showRenderingError: error descriptor: item ] ];
  items: items; yourself.
 viewport := list childNamed: #scrollable.
 viewport addEventHandlerOn: BlElementScrolledEvent do: [ :event |
  (event target == viewport eventDispatcher and: [ event delta y isZero not ]) ifTrue: [
   follow := viewport canScrollDown not.
   (event delta y < 0 and: [ viewport canScrollUp not ]) ifTrue: [ self requestOlder ] ] ].
 viewport addEventHandlerOn: BlMouseWheelEvent do: [ :event |
  (event isScrollUp and: [ viewport canScrollUp not ]) ifTrue: [ self requestOlder ] ].
 emptyLabel := LMChatStyle label: ''暂无活动'' size: 12.
 emptyLabel constraintsDo: [ :c | c frame horizontal alignCenter. c frame vertical alignCenter ].
 content addChildren: { list. emptyLabel }.
 root addChildren: { header. rule. content }'.
card compile: 'fitTitle
 | value |
 value := LMChatStyle ellipsize: caption at: title width size: 14.
 title text asString = value ifFalse: [ title text: value ]'.
card compile: 'updateSession: descriptor
 | description header state |
 closed ifTrue: [ ^ self ].
 description := (descriptor at: ''description'' ifAbsent: [ nil ]) ifNil: [ '''' ].
 description := ('' '' join: description lines) trimBoth.
 description size > 100 ifTrue: [ description := (description first: 100), ''…'' ].
 header := description ifEmpty: [ sessionId ] ifNotEmpty: [ sessionId, '' · '', description ].
 caption = header ifFalse: [ caption := header. self fitTitle ].
 state := (descriptor at: ''runState'' ifAbsent: [ ''idle'' ]) caseOf: {
  [ ''running'' ] -> [ ''运行中'' ].
  [ ''queued'' ] -> [ ''排队中'' ] } otherwise: [ ''空闲'' ].
 stateLabel text asString = state ifFalse: [ stateLabel text: state ]'.
card compile: 'defer: block
 (closed or: [ world isNil ]) ifTrue: [ ^ self ].
 world enqueueTask: (BlTaskAction new action: [
  (closed not and: [ root parent notNil ]) ifTrue: [ block value ] ]; yourself)'.
card compile: 'requestOlder
 (page notNil and: [ (page at: ''older'') and: [ (page at: ''limit'') = limit ] ]) ifTrue: [
  follow := false.
  limit := limit + self pageSize ]'.
card compile: 'visibleAnchor
 | viewport child index |
 viewport := list childNamed: #scrollable.
 child := viewport layout findFirstVisibleChildClosestToStartCompletelyVisible: false acceptPartiallyVisible: true.
 child ifNil: [ ^ nil ].
 index := (viewport elementHolderOf: child) layoutPosition.
 (index between: 1 and: items size) ifFalse: [ ^ nil ].
 ^ { (items at: index) at: ''id''. child boundsInParent top }'.
card compile: 'applyPage: incomingPage
 | incoming previousTail anchor index |
 (closed or: [ incomingPage == page ]) ifTrue: [ ^ self ].
 (incomingPage at: ''session'') = sessionId ifFalse: [ ^ self ].
 incoming := incomingPage at: ''items''.
 previousTail := items ifEmpty: [ nil ] ifNotEmpty: [ items last at: ''id'' ].
 (follow not and: [ items notEmpty and: [ incoming notEmpty and: [
  (items first at: ''id'') ~= (incoming first at: ''id'') ] ] ]) ifTrue: [ anchor := self visibleAnchor ].
 LMChatStyle syncActivities: list collection: items with: incoming.
 page := incomingPage.
 emptyLabel visibility: (items ifEmpty: [ BlVisibility visible ] ifNotEmpty: [ BlVisibility gone ]).
 items ifEmpty: [ ^ self ].
 index := anchor
  ifNotNil: [ incoming findFirst: [ :item | (item at: ''id'') = anchor first ] ]
  ifNil: [ (follow and: [ (items last at: ''id'') ~= previousTail ]) ifTrue: [ items size ] ifFalse: [ 0 ] ].
 index > 0 ifTrue: [ self scrollTo: index anchor: anchor on: incomingPage ]'.
card compile: 'scrollTo: index anchor: anchor on: incomingPage
 (list childNamed: #scrollable) enqueueTask: (BlDelayedTaskAction new delay: 40 milliSeconds; action: [
  (closed not and: [ page == incomingPage ]) ifTrue: [
   anchor ifNotNil: [ follow ifFalse: [ list scrollToIndex: index offset: anchor second ] ]
    ifNil: [ follow ifTrue: [ list scrollToIndex: index ] ] ] ]; yourself)'.
card compile: 'activityExpandedFor: id ^ expansions at: id ifAbsent: [ false ]'.
card compile: 'activityExpanded: value for: id
 value ifTrue: [ expansions at: id put: true ] ifFalse: [ expansions removeKey: id ifAbsent: [ ] ]'.
card compile: 'activityDetailModeFor: id ^ detailModes at: id ifAbsent: [ nil ]'.
card compile: 'activityDetailMode: value for: id detailModes at: id put: value'.
'Loom session activity card installed'
