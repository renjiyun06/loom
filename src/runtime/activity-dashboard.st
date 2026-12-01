"A native board with independent activity timelines for Loom sessions."
| ui |
(Smalltalk globals at: #LMActivityDashboardUI ifAbsent: [ nil ]) ifNotNil: [ :previous |
 (previous includesSelector: #showSettingsFor:) ifTrue: [ previous removeSelector: #showSettingsFor: ] ].
ui := (Object << #LMActivityDashboardUI
 slots: #(space world board viewport status cards sessionIds layoutIds columns poller refreshGeneration refreshQueued);
 package: 'Loom-Interface') install.
ui class compile: 'activityIcon
 ^ LMIcons iconNamed: ''activity'''.
ui class compile: 'open
 | view target |
 (Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ]) ifFalse: [ self error: ''请先打开 GT 主界面'' ].
 target := Smalltalk globals at: #LoomDesktopWorld ifAbsent: [ self error: ''请先打开 GT 主界面'' ].
 view := Smalltalk globals at: #LoomActivityDashboardWindow ifAbsentPut: [ self new ].
 ^ view showIn: target'.
ui compile: 'tab
 (world isNil or: [ space isNil ]) ifTrue: [ ^ nil ].
 ^ world tabGroup tabs detect: [ :entry | entry model == space ] ifNone: [ nil ]'.
ui compile: 'configureTab: model
 | worldElement |
 worldElement := world instVarNamed: #worldElement.
 (model findActor: BrIconModel) icon: self class activityIcon.
 model tabLabel text: ''''.
 model widgetDo: [ :widget | (widget childNamed: #label) visibility: BlVisibility gone ].
 model actionbarStencil: [ :tabModel | BrToolbar new
  aptitude: (BrGlamorousToolbarAptitude new spacing: 0);
  margin: (BlInsets left: 6);
  addItems: { worldElement closeButtonFor: tabModel };
  yourself ]'.
ui compile: 'showIn: target
 world == target ifFalse: [ self stopRefreshing. world := target ].
 self tab ifNil: [
  self stopRefreshing.
  space := nil.
  self build.
  world showSpace: space.
  self configureTab: self tab ].
 self tab select.
 world requestNextPulse; toFront.
 self startRefreshing.
 ^ self'.
ui compile: 'restoreIn: target
 self stopRefreshing.
 world := target.
 self tab
  ifNil: [ self releaseCards. space := nil. board := nil. viewport := nil. status := nil ]
  ifNotNil: [ :model | self build. self configureTab: model. self startRefreshing ]'.
ui compile: 'build
 | root label spinner |
 space ifNil: [ space := BlSpace new title: ''会话活动''; yourself ].
 self releaseCards.
 cards := Dictionary new.
 sessionIds := #().
 layoutIds := nil.
 columns := nil.
 root := BrVerticalPane new id: #loomActivityDashboard; matchParent;
  background: (Color gray: 0.976); yourself.
 label := (LMChatStyle label: ''正在读取会话活动…'' size: 13) id: #loomActivityDashboardStatus; yourself.
 label aptitude foreground: (Color gray: 0.43).
 spinner := LMIcons loadingSize: 15 color: (Color gray: 0.43).
 status := BrHorizontalPane new fitContent; alignCenterLeft; margin: (BlInsets top: 14 left: 14); yourself.
 status layout cellSpacing: 5.
 status addChildren: { spinner. label }.
 status userData at: #noticeLabel put: label; at: #initialSpinner put: spinner.
 board := BrVerticalPane new id: #loomActivityDashboardBoard; hMatchParent; vFitContent;
  padding: (BlInsets all: 14); yourself.
 viewport := BrScrollPane new id: #loomActivityDashboardScroll; matchParent;
  aptitude: BrScrollPaneAptitude new + BrGlamorousWithVerticalScrollbarAptitude new;
  content: board; yourself.
 viewport addEventHandlerOn: BlElementExtentChangedEvent do: [ :event |
  self layoutForWidth: viewport width ].
 root addChildren: { status. viewport }.
 space root removeChildren; addChild: root'.
ui compile: 'columnsForWidth: width
 ^ (((width - 16) // 312) max: 1) min: 3'.
ui compile: 'layoutForWidth: availableWidth
 | width newColumns cardWidth row |
 board ifNil: [ ^ self ].
 width := availableWidth > 0 ifTrue: [ availableWidth ] ifFalse: [ 760 ].
 newColumns := self columnsForWidth: width.
 cardWidth := (((width - 28 - ((newColumns - 1) * 12)) / newColumns) floor max: 1).
 sessionIds do: [ :id | | element |
  element := (cards at: id) element.
  (element userData at: #loomActivityDashboardWidth ifAbsent: [ nil ]) = cardWidth ifFalse: [
   element hExact: cardWidth.
   element userData at: #loomActivityDashboardWidth put: cardWidth ] ].
 (columns = newColumns and: [ layoutIds = sessionIds ]) ifTrue: [ ^ self ].
 columns := newColumns.
 layoutIds := sessionIds.
 cards valuesDo: [ :card | card element removeFromParent ].
 board removeChildren.
 sessionIds withIndexDo: [ :id :index | | offset element |
  offset := (index - 1) \\ columns.
  offset = 0 ifTrue: [
   row := BrHorizontalPane new hMatchParent; vFitContent; alignTopLeft; yourself.
   index + columns <= sessionIds size ifTrue: [ row margin: (BlInsets bottom: 12) ].
   board addChild: row ].
  element := (cards at: id) element.
  element margin: (BlInsets left: (offset = 0 ifTrue: [ 0 ] ifFalse: [ 12 ])).
  row addChild: element ]'.
ui compile: 'releaseCards
 cards ifNotNil: [ cards valuesDo: #close ].
 cards := nil'.
ui compile: 'setStatus: message
 | label |
 label := status userData at: #noticeLabel ifAbsent: [ status ].
 (status userData removeKey: #initialSpinner ifAbsent: [ nil ]) ifNotNil: #removeFromParent.
 label text asString = message ifFalse: [ label text: message ].
 status visibility: (message isEmpty ifTrue: [ BlVisibility gone ] ifFalse: [ BlVisibility visible ])'.
ui compile: 'sessionDescriptors
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ self error: ''会话服务尚未就绪'' ].
 ^ LMActivityDashboardSession descriptorsFor: host'.
ui compile: 'collectUpdatesFor: descriptors with: readers
 | visibleCards |
 visibleCards := cards.
 ^ descriptors collect: [ :descriptor | | id card reader |
  id := descriptor at: ''id''.
  card := visibleCards at: id ifAbsent: [ nil ].
  reader := readers at: id ifAbsentPut: [ LMActivityDashboardReader new ].
  { descriptor. reader pageFor: id request: (card ifNotNil: #pageRequest)
    following: (card ifNil: [ true ] ifNotNil: #isFollowing) } ]'.
ui compile: 'sameUpdates: updates as: previous
 (previous isNil or: [ previous size ~= updates size ]) ifTrue: [ ^ false ].
 updates withIndexDo: [ :entry :index | | earlier |
  earlier := previous at: index.
  (entry second == earlier second and: [ entry first = earlier first ]) ifFalse: [ ^ false ] ].
 ^ true'.
ui compile: 'applyUpdates: updates
 | nextCards |
 nextCards := Dictionary new.
 sessionIds := (updates collect: [ :entry | | descriptor id card |
  descriptor := entry first.
  id := descriptor at: ''id''.
  card := cards at: id ifAbsent: [ LMActivityDashboardCard new initializeFor: id in: world ].
  nextCards at: id put: card.
  card updateSession: descriptor.
  card applyPage: entry second.
  id ]) asArray.
 cards keysAndValuesDo: [ :id :card |
  (nextCards includesKey: id) ifFalse: [ card element removeFromParent. card close ] ].
 cards := nextCards.
 self setStatus: (sessionIds isEmpty ifTrue: [ ''暂无会话'' ] ifFalse: [ '''' ]).
 self layoutForWidth: viewport width'.
ui compile: 'queue: operation for: generation
 | target |
 target := world.
 (refreshGeneration = generation and: [ target notNil ]) ifFalse: [ ^ self ].
 refreshQueued := true.
 target enqueueTask: (BlTaskAction new action: [
  refreshGeneration = generation ifTrue: [
   [ [ self tab ifNotNil: [ operation value ] ] on: Error do: [ :error |
    self setStatus: ''呈现会话活动失败：'', error messageText ]
   ] ensure: [ refreshQueued := false ] ] ]; yourself)'.
ui compile: 'startRefreshing
 | generation target |
 (poller notNil and: [ poller isTerminated not ]) ifTrue: [ ^ self ].
 self stopRefreshing.
 generation := refreshGeneration.
 target := world.
 poller := [ | readers descriptors rosterAt previousUpdates previousError |
  readers := Dictionary new.
  [
   [ self tab notNil ] whileTrue: [
    refreshQueued ifFalse: [
     [ | updates |
      (descriptors isNil or: [ (Time millisecondsSince: rosterAt) >= 2000 ]) ifTrue: [ | registeredIds |
       descriptors := self sessionDescriptors.
       rosterAt := Time millisecondClockValue.
       registeredIds := (descriptors collect: [ :descriptor | descriptor at: ''id'' ]) asSet.
       readers keys do: [ :id | (registeredIds includes: id) ifFalse: [ readers removeKey: id ] ] ].
      updates := self collectUpdatesFor: descriptors with: readers.
      (self sameUpdates: updates as: previousUpdates) ifFalse: [
       self queue: [ self applyUpdates: updates. previousUpdates := updates ] for: generation ].
      previousError := nil
     ] on: Error do: [ :error | | message |
      message := ''读取会话活动失败：'', error messageText.
      message = previousError ifFalse: [ self queue: [ self setStatus: message ] for: generation ].
      previousError := message.
      previousUpdates := nil ] ].
    (Delay forMilliseconds: 500) wait ]
  ] ensure: [
   refreshGeneration = generation ifTrue: [
    target enqueueTask: (BlTaskAction new action: [ self releaseClosedViewFor: generation ]; yourself) ] ]
 ] fork.
 poller name: ''Loom session activity dashboard'' '.
ui compile: 'stopRefreshing
 refreshGeneration := (refreshGeneration ifNil: [ 0 ]) + 1.
 refreshQueued := false.
 poller ifNotNil: [ poller terminate. poller := nil ]'.
ui compile: 'releaseClosedViewFor: generation
 (refreshGeneration = generation and: [ self tab isNil ]) ifFalse: [ ^ self ].
 self stopRefreshing.
 self releaseCards.
 space := nil. world := nil. viewport := nil. board := nil. status := nil.
 sessionIds := #(). layoutIds := nil. columns := nil'.

GtWorldElement compile: 'loomActivityDashboardActionFor: anAction
 <gtWorldAction>
 ^ anAction explicit priority: 37; stencil: [
  | icon |
  icon := LMActivityDashboardUI activityIcon.
  icon constraintsDo: [ :c | c frame horizontal alignCenter. c frame vertical alignCenter ].
  BrButton new id: #loomActivityDashboardEntry; label: ''会话活动'';
   layout: BlFrameLayout new; hExact: 26; vExact: 24; beFocusable;
   geometry: (BlRoundedRectangleGeometry cornerRadius: 4);
   addChild: icon;
   addAptitude: (BrStyleCommonAptitude new
    pressed: [ :style | style background: (Color gray: 0.92) ];
    focused: [ :style | style border: (BlBorder paint: (Color gray: 0.55) width: 1) ]);
   action: [ LMActivityDashboardUI open ];
   yourself ]'.
'Loom session activity dashboard installed'
