"An independently scrollable activity list for one Loom session."
| card |
card := (Object << #LMActivityDashboardCard
 slots: #(sessionId world root header stateDot title modelLabel effortLabel fastLabel contextLabel weeklyLabel emptyLabel list items page pageRequest follow scrollTransition caption runState modelText contextHint descriptorSnapshot expansions detailModes closed);
 package: 'Loom-Interface') install.
card compile: 'initializeFor: id in: aWorld
 sessionId := id.
 world := aWorld.
 caption := id.
 runState := ''idle''.
 modelText := ''—''.
 contextHint := ''暂无上下文用量''.
 items := OrderedCollection new.
 expansions := Dictionary new.
 detailModes := Dictionary new.
 follow := true.
 closed := false.
 self build.
 ^ self'.
card compile: 'element ^ root'.
#(settingsAction: metadataLabel:id: setLabel:text: fitTitle fitModel fitName:preferred:in:width:
 pageSize pageLimit requestOlder scrollTo:anchor:on:) do: [ :selector |
 (card includesSelector: selector) ifTrue: [ card removeSelector: selector ] ].
card compile: 'pageRequest ^ pageRequest'.
card compile: 'isFollowing ^ follow'.
card compile: 'close
 closed := true.
 pageRequest := nil.
 scrollTransition := nil.
 world := nil'.
card compile: 'build
 | spacer rule content viewport |
 root := BrVerticalPane new id: #loomActivityDashboardCard; hMatchParent; vExact: 340;
  padding: (BlInsets top: 5 right: 8 bottom: 5 left: 8); background: Color white;
  border: (BlBorder paint: (Color gray: 0.87) width: 1);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 8); yourself.
 root userData at: #loomSessionId put: sessionId.
 header := BrHorizontalPane new id: #loomActivityDashboardCardHeader; hMatchParent; vExact: 24; alignCenterLeft; yourself.
 stateDot := BrHorizontalPane new id: #loomActivityDashboardSessionState; hExact: 7; vExact: 7;
  geometry: BlEllipseGeometry new; background: self runStateColor; margin: (BlInsets right: 4); yourself.
 stateDot addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: self runStateText size: 12 ]).
 title := self headerLabel: sessionId id: #loomActivityDashboardSessionTitle.
 title margin: (BlInsets right: 8).
 title addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
  LMChatStyle label: caption, '' · '', self runStateText size: 12 ]).
 modelLabel := self headerLabel: modelText id: #loomActivityDashboardSessionModel.
 modelLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: ''模型 '', modelText size: 12 ]).
 effortLabel := self headerLabel: ''—'' id: #loomActivityDashboardSessionEffort.
 effortLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
  LMChatStyle label: ''思考强度 '', effortLabel text asString size: 12 ]).
 fastLabel := self headerLabel: ''Fast'' id: #loomActivityDashboardSessionFast.
 fastLabel visibility: BlVisibility gone.
 fastLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: ''Fast 已开启'' size: 12 ]).
 contextLabel := self headerLabel: '''' id: #loomActivityDashboardSessionContext.
 contextLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: contextHint size: 12 ]).
 weeklyLabel := self headerLabel: '''' id: #loomActivityDashboardSessionWeekly.
 weeklyLabel margin: (BlInsets all: 0).
 weeklyLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
  LMChatStyle label: ''Codex 账户共用的每周额度'' size: 12 ]).
 self setUsage: contextLabel caption: ''上下文 '' value: ''—''.
 self setUsage: weeklyLabel caption: ''周剩余 '' value: ''—''.
 spacer := BrHorizontalPane new hMatchParent; vExact: 1; yourself.
 header addChildren: { stateDot. title. spacer. modelLabel. effortLabel. fastLabel. contextLabel. weeklyLabel }.
 header addEventHandlerOn: BlElementExtentChangedEvent do: [ :event | self fitNames ].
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
  event target == viewport eventDispatcher ifTrue: [ self scrolledBy: event delta y in: viewport ] ].
 viewport addEventHandlerOn: BlMouseWheelEvent do: [ :event | self wheel: event in: viewport ].
 emptyLabel := LMChatStyle label: ''暂无活动'' size: 12.
 emptyLabel constraintsDo: [ :c | c frame horizontal alignCenter. c frame vertical alignCenter ].
 content addChildren: { list. emptyLabel }.
 root addChildren: { header. rule. content }'.
card compile: 'headerLabel: text id: id
 ^ BrLabel new id: id;
  aptitude: (BrGlamorousLabelAptitude new fontName: ''Microsoft YaHei UI'';
   fontSize: 11; foreground: (Color gray: 0.36); yourself);
  text: text; margin: (BlInsets right: 6); yourself'.
card compile: 'setUsage: label caption: caption value: value
 | text |
 text := caption, value.
 label text asString = text ifFalse: [ label text: text ]'.
card compile: 'fitNames
 | fixed available titlePreferred modelPreferred titleWidth modelWidth |
 header width <= 0 ifTrue: [ ^ self ].
 fixed := { effortLabel. fastLabel. contextLabel. weeklyLabel } reject: [ :label |
  label visibility class = BlVisibility gone class ].
 available := header width - (stateDot width max: 7) - stateDot margin right - title margin right - modelLabel margin right.
 fixed do: [ :label |
  available := available - label margin right - (LMChatStyle measureLabel: label text asString size: 11) ceiling ].
 available := available floor max: 0.
 titlePreferred := (LMChatStyle measureLabel: sessionId size: 11) ceiling.
 modelPreferred := (LMChatStyle measureLabel: modelText size: 11) ceiling.
 titleWidth := titlePreferred min: (available - (modelPreferred min: available // 2)).
 modelWidth := modelPreferred min: available - titleWidth.
 self fitName: sessionId in: title width: titleWidth.
 self fitName: modelText in: modelLabel width: modelWidth'.
card compile: 'fitName: name in: label width: width
 | text |
 label width = width ifFalse: [ label hExact: width ].
 text := width < 12 ifTrue: [ '''' ] ifFalse: [ LMChatStyle ellipsize: name at: width size: 11 ].
 label text asString = text ifFalse: [ label text: text ]'.
card compile: 'runStateColor
 ^ runState = ''running'' ifTrue: [ Color r: 0.18 g: 0.53 b: 0.29 ] ifFalse: [ Color gray: 0.60 ]'.
card compile: 'runStateText
 ^ runState caseOf: {
  [ ''running'' ] -> [ ''运行中'' ].
  [ ''queued'' ] -> [ ''排队中'' ] } otherwise: [ ''空闲'' ]'.
card compile: 'updateSession: descriptor
 | description state |
 (closed or: [ descriptor = descriptorSnapshot ]) ifTrue: [ ^ self ].
 description := (descriptor at: ''description'' ifAbsent: [ nil ]) ifNil: [ '''' ].
 description := ('' '' join: description lines) trimBoth.
 caption := description ifEmpty: [ sessionId ] ifNotEmpty: [ sessionId, '' · '', description ].
 state := descriptor at: ''runState'' ifAbsent: [ ''idle'' ].
 runState = state ifFalse: [ runState := state. stateDot background: self runStateColor ].
 self updateConfigurationFrom: descriptor.
 self updateUsageFrom: descriptor.
 self fitNames.
 descriptorSnapshot := descriptor'.
card compile: 'updateConfigurationFrom: descriptor
 | effort fast |
 modelText := (descriptor at: ''modelLabel'' ifAbsent: [ nil ]) ifNil: [
  (descriptor at: ''model'' ifAbsent: [ nil ]) ifNil: [ ''—'' ] ].
 effort := (descriptor at: ''effort'' ifAbsent: [ nil ]) ifNil: [ ''—'' ].
 effort := effort capitalized.
 effortLabel text asString = effort ifFalse: [ effortLabel text: effort ].
 fast := descriptor at: ''fast'' ifAbsent: [ nil ].
 fastLabel visibility: (fast = true ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ])'.
card compile: 'updateUsageFrom: descriptor
 | used window remaining context |
 used := descriptor at: ''contextUsed'' ifAbsent: [ nil ].
 window := descriptor at: ''contextWindow'' ifAbsent: [ nil ].
 (used isNumber and: [ window isNumber and: [ window > 0 ] ])
  ifTrue: [
   context := ((((used * 100 / window) max: 0) min: 100) rounded asString), ''%''.
   contextHint := used asString, '' / '', window asString, '' tokens'' ]
  ifFalse: [ context := ''—''. contextHint := ''暂无上下文用量'' ].
 self setUsage: contextLabel caption: ''上下文 '' value: context.
 remaining := descriptor at: ''weeklyRemainingPercent'' ifAbsent: [ nil ].
 self setUsage: weeklyLabel caption: ''周剩余 '' value: (remaining ifNil: [ ''—'' ] ifNotNil: [ remaining rounded asString, ''%'' ])'.
card compile: 'defer: block
 (closed or: [ world isNil ]) ifTrue: [ ^ self ].
 world enqueueTask: (BlTaskAction new action: [
  (closed not and: [ root parent notNil ]) ifTrue: [ block value ] ]; yourself)'.
card compile: 'scrolledBy: delta in: viewport
 (closed or: [ scrollTransition notNil ]) ifTrue: [ ^ self ].
 delta < 0 ifTrue: [
  follow := false.
  viewport canScrollUp ifFalse: [ self requestPage: #older ] ].
 (delta > 0 and: [ viewport canScrollDown not ]) ifTrue: [ self reachedBottom ]'.
card compile: 'wheel: event in: viewport
 (closed or: [ scrollTransition notNil ]) ifTrue: [ ^ self ].
 event isScrollUp ifTrue: [
  viewport canScrollUp ifTrue: [ follow := false ] ifFalse: [
   (self requestPage: #older) ifTrue: [ event consumed: true ] ] ].
 (event isScrollDown and: [ viewport canScrollDown not ]) ifTrue: [
  self reachedBottom ifTrue: [ event consumed: true ] ]'.
card compile: 'requestPage: direction
 (page notNil and: [ page at: direction asString ]) ifFalse: [ ^ false ].
 pageRequest ifNotNil: [ ^ pageRequest first = direction ].
 follow := false.
 pageRequest := { direction. Object new }.
 ^ true'.
card compile: 'reachedBottom
 page ifNil: [ ^ false ].
 pageRequest ifNotNil: [ ^ pageRequest first = #newer ].
 (page at: ''newer'') ifTrue: [ ^ self requestPage: #newer ].
 follow := true.
 ^ false'.
card compile: 'visibleAnchor
 | viewport child index |
 viewport := list childNamed: #scrollable.
 child := viewport layout findFirstVisibleChildClosestToStartCompletelyVisible: false acceptPartiallyVisible: true.
 child ifNil: [ ^ nil ].
 index := (viewport elementHolderOf: child) layoutPosition.
 (index between: 1 and: items size) ifFalse: [ ^ nil ].
 ^ { (items at: index) at: ''id''. child boundsInParent top }'.
card compile: 'applyPage: incomingPage
 | incoming anchor transition previousTransition changed |
 (closed or: [ incomingPage == page ]) ifTrue: [ ^ self ].
 (incomingPage at: ''session'') = sessionId ifFalse: [ ^ self ].
 pageRequest ifNotNil: [
  (incomingPage at: ''request'') == pageRequest ifFalse: [ ^ self ].
  pageRequest := nil ].
 incoming := incomingPage at: ''items''.
 previousTransition := scrollTransition.
 follow ifFalse: [
  anchor := previousTransition ifNotNil: #first.
  anchor ifNil: [ anchor := self readingAnchor ] ].
 transition := { anchor }.
 scrollTransition := transition.
 changed := LMChatStyle syncActivities: list collection: items with: incoming.
 page := incomingPage.
 changed ifFalse: [ scrollTransition := previousTransition. ^ self ].
 self pruneDetailState.
 emptyLabel visibility: (items ifEmpty: [ BlVisibility visible ] ifNotEmpty: [ BlVisibility gone ]).
 self restoreScrollFor: transition'.
card compile: 'readingAnchor
 | anchor row |
 anchor := self visibleAnchor.
 anchor ifNil: [ ^ nil ].
 row := items detect: [ :item | (item at: ''id'') = anchor first ] ifNone: [ ^ nil ].
 ^ { anchor first. anchor second. row at: ''seq'' }'.
card compile: 'restoreScrollFor: transition
 | viewport |
 viewport := list childNamed: #scrollable.
 viewport enqueueTask: (BlDelayedTaskAction new delay: 40 milliSeconds; action: [
  (closed not and: [ scrollTransition == transition ]) ifTrue: [
   [ items ifNotEmpty: [
     follow ifTrue: [ list scrollToIndex: items size ] ifFalse: [
      transition first ifNotNil: [ :anchor | self scrollToAnchor: anchor ] ] ] ] ensure: [
    viewport enqueueTask: (BlDelayedTaskAction new delay: 40 milliSeconds; action: [
     scrollTransition == transition ifTrue: [ scrollTransition := nil ] ]; yourself) ] ] ]; yourself)'.
card compile: 'scrollToAnchor: anchor
 | index |
 index := items findFirst: [ :item | (item at: ''id'') = anchor first ].
 index > 0 ifTrue: [ ^ list scrollToIndex: index offset: anchor second ].
 index := items findFirst: [ :item | (item at: ''seq'') >= anchor third ].
 list scrollToIndex: (index = 0 ifTrue: [ items size ] ifFalse: [ index ])'.
card compile: 'pruneDetailState
 | retained |
 (expansions isEmpty and: [ detailModes isEmpty ]) ifTrue: [ ^ self ].
 retained := (items collect: [ :item | item at: ''id'' ]) asSet.
 expansions keys do: [ :id | (retained includes: id) ifFalse: [ expansions removeKey: id ] ].
 detailModes keys do: [ :id | (retained includes: id) ifFalse: [ detailModes removeKey: id ] ]'.
card compile: 'includesActivity: id
 ^ items anySatisfy: [ :item | (item at: ''id'') = id ]'.
card compile: 'activityExpandedFor: id ^ expansions at: id ifAbsent: [ false ]'.
card compile: 'activityExpanded: value for: id
 value ifFalse: [ ^ expansions removeKey: id ifAbsent: [ ] ].
 (self includesActivity: id) ifTrue: [ expansions at: id put: true ]'.
card compile: 'activityDetailModeFor: id ^ detailModes at: id ifAbsent: [ nil ]'.
card compile: 'activityDetailMode: value for: id
 (self includesActivity: id) ifTrue: [ detailModes at: id put: value ]'.
'Loom session activity card installed'
