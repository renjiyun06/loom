"An independently scrollable activity list for one Loom session."
| card |
card := (Object << #LMActivityDashboardCard
 slots: #(sessionId world root title stateLabel modelLabel effortLabel fastLabel contextLabel weeklyLabel emptyLabel list items page limit follow caption runState modelText effortText contextHint settingsAction expansions detailModes closed);
 package: 'Loom-Interface') install.
card compile: 'initializeFor: id in: aWorld
 sessionId := id.
 world := aWorld.
 caption := id.
 runState := ''idle''.
 modelText := ''—''.
 effortText := ''—''.
 contextHint := ''暂无上下文用量''.
 items := OrderedCollection new.
 expansions := Dictionary new.
 detailModes := Dictionary new.
 limit := self pageSize.
 follow := true.
 closed := false.
 self build.
 ^ self'.
card compile: 'element ^ root'.
card compile: 'settingsAction: aBlock settingsAction := aBlock'.
card compile: 'pageSize ^ 100'.
card compile: 'pageLimit ^ limit'.
card compile: 'close
 closed := true.
 world := nil'.
card compile: 'build
 | header settings rule content viewport |
 root := BrVerticalPane new id: #loomActivityDashboardCard; hMatchParent; vExact: 340;
  padding: (BlInsets top: 5 right: 8 bottom: 5 left: 8); background: Color white;
  border: (BlBorder paint: (Color gray: 0.87) width: 1);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 8); yourself.
 root userData at: #loomSessionId put: sessionId.
 header := BrHorizontalPane new id: #loomActivityDashboardCardHeader; hMatchParent; vExact: 24; alignCenterLeft; yourself.
 stateLabel := BrHorizontalPane new id: #loomActivityDashboardSessionState; hExact: 7; vExact: 7;
  geometry: BlEllipseGeometry new; background: self runStateColor; margin: (BlInsets right: 4); yourself.
 stateLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: self runStateText size: 12 ]).
 title := (LMChatStyle label: sessionId size: 12) id: #loomActivityDashboardSessionTitle;
  hMatchParent; margin: (BlInsets right: 4); yourself.
 title addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
  LMChatStyle label: caption, '' · '', self runStateText size: 12 ]).
 title addEventHandlerOn: BlElementExtentChangedEvent do: [ :event | self fitTitle ].
 modelLabel := self metadataLabel: modelText id: #loomActivityDashboardSessionModel.
 modelLabel hMatchParent.
 modelLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: ''模型 '', modelText size: 12 ]).
 modelLabel addEventHandlerOn: BlElementExtentChangedEvent do: [ :event | self fitModel ].
 effortLabel := self metadataLabel: effortText id: #loomActivityDashboardSessionEffort.
 effortLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: ''思考强度 '', effortText size: 12 ]).
 fastLabel := self metadataLabel: ''Fast —'' id: #loomActivityDashboardSessionFast.
 contextLabel := self metadataLabel: ''上下文 —'' id: #loomActivityDashboardSessionContext.
 contextLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: contextHint size: 12 ]).
 weeklyLabel := self metadataLabel: ''周余 —'' id: #loomActivityDashboardSessionWeekly.
 weeklyLabel addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
  LMChatStyle label: ''Codex 账户共用的每周额度'' size: 12 ]).
 settings := LMChatStyle replyAction: #loomActivityDashboardSessionSettings icon: ''settings'' action: [
  settingsAction ifNotNil: [ settingsAction cull: sessionId ] ].
 settings hExact: 22; vExact: 22.
 settings addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ LMChatStyle label: ''会话设置'' size: 12 ]).
 header addChildren: { stateLabel. title. modelLabel. effortLabel. fastLabel. contextLabel. weeklyLabel. settings }.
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
card compile: 'metadataLabel: text id: id
 | label |
 label := (LMChatStyle label: text size: 11) id: id; margin: (BlInsets right: 4); yourself.
 label aptitude foreground: (Color gray: 0.42).
 ^ label'.
card compile: 'setLabel: label text: text
 label text asString = text ifFalse: [ label text: text ]'.
card compile: 'fitTitle
 self setLabel: title text: (LMChatStyle ellipsize: caption at: title width size: 12)'.
card compile: 'fitModel
 self setLabel: modelLabel text: (LMChatStyle ellipsize: modelText at: modelLabel width size: 11)'.
card compile: 'runStateColor
 ^ runState caseOf: {
  [ ''running'' ] -> [ Color r: 0.18 g: 0.53 b: 0.29 ].
  [ ''queued'' ] -> [ Color r: 0.68 g: 0.43 b: 0.14 ] } otherwise: [ Color gray: 0.60 ]'.
card compile: 'runStateText
 ^ runState caseOf: {
  [ ''running'' ] -> [ ''运行中'' ].
  [ ''queued'' ] -> [ ''排队中'' ] } otherwise: [ ''空闲'' ]'.
card compile: 'updateSession: descriptor
 | description header state |
 closed ifTrue: [ ^ self ].
 description := (descriptor at: ''description'' ifAbsent: [ nil ]) ifNil: [ '''' ].
 description := ('' '' join: description lines) trimBoth.
 header := description ifEmpty: [ sessionId ] ifNotEmpty: [ sessionId, '' · '', description ].
 caption = header ifFalse: [ caption := header. self fitTitle ].
 state := descriptor at: ''runState'' ifAbsent: [ ''idle'' ].
 runState = state ifFalse: [ runState := state. stateLabel background: self runStateColor ].
 self updateConfigurationFrom: descriptor.
 self updateUsageFrom: descriptor'.
card compile: 'updateConfigurationFrom: descriptor
 | model effort fast |
 model := (descriptor at: ''model'' ifAbsent: [ nil ]) ifNil: [ ''—'' ].
 modelText = model ifFalse: [ modelText := model. self fitModel ].
 effort := (descriptor at: ''effort'' ifAbsent: [ nil ]) ifNil: [ ''—'' ].
 effortText := effort caseOf: {
  [ ''none'' ] -> [ ''关闭'' ].
  [ ''minimal'' ] -> [ ''极低'' ].
  [ ''low'' ] -> [ ''低'' ].
  [ ''medium'' ] -> [ ''中'' ].
  [ ''high'' ] -> [ ''高'' ].
  [ ''xhigh'' ] -> [ ''极高'' ].
  [ ''ultra'' ] -> [ ''超高'' ].
  [ ''max'' ] -> [ ''最高'' ] } otherwise: [ effort ].
 self setLabel: effortLabel text: (LMChatStyle ellipsize: effortText at: 25 size: 11).
 fast := descriptor at: ''fast'' ifAbsent: [ nil ].
 self setLabel: fastLabel text: ''Fast '', (fast ifNil: [ ''—'' ] ifNotNil: [ fast ifTrue: [ ''开'' ] ifFalse: [ ''关'' ] ])'.
card compile: 'updateUsageFrom: descriptor
 | used window remaining context |
 used := descriptor at: ''contextUsed'' ifAbsent: [ nil ].
 window := descriptor at: ''contextWindow'' ifAbsent: [ nil ].
 (used isNumber and: [ window isNumber and: [ window > 0 ] ])
  ifTrue: [
   context := ((used * 100 / window) rounded asString), ''%''.
   contextHint := used asString, '' / '', window asString, '' tokens'' ]
  ifFalse: [ context := ''—''. contextHint := ''暂无上下文用量'' ].
 self setLabel: contextLabel text: ''上下文 '', context.
 remaining := descriptor at: ''weeklyRemainingPercent'' ifAbsent: [ nil ].
 self setLabel: weeklyLabel text: ''周余 '', (remaining ifNil: [ ''—'' ] ifNotNil: [ remaining rounded asString, ''%'' ])'.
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
