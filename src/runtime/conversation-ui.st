"Compact monochrome conversation in the existing GT native tab."
| ui slots previousSlots oldClass oldView textRunRenderer |
"Skia returns a null text blob when the text run contains no glyphs."
textRunRenderer := (SkiaTextPainter >> #fillTextRun:withColor:strokeColor:) sourceCode.
(textRunRenderer includesSubstring: 'aTextRun glyphs isEmpty') ifFalse: [
 SkiaTextPainter compile: textRunRenderer lines first , String cr ,
  ' aTextRun glyphs isEmpty ifTrue: [ ^ self ].' , String cr ,
  (String cr join: textRunRenderer lines allButFirst) ].
((Smalltalk globals includesKey: #LMConversationStream) and: [
 (Smalltalk globals at: #LMConversationStream) includesSelector: #visibleActivities ])
 ifFalse: [ Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'conversation-stream.st') contents ].
((Smalltalk globals includesKey: #LMActivityReader) and: [
 (Smalltalk globals at: #LMActivityReader) includesSelector: #pageOf:session: ])
 ifFalse: [ Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'activity-timeline.st') contents ].
((Smalltalk globals includesKey: #LMConversationMessageView) and: [
 (Smalltalk globals at: #LMConversationMessageView) includesSelector: #userBodyText ])
 ifFalse: [ Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'conversation-components.st') contents ].
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'conversation-voice.st') contents.
slots := #(#space #history #input #status #poller #lastText #errorText #root #layoutVersion #activity #lastActivity #recordCache #recordKey #refreshQueued #followOutput #followButton #refreshGeneration #historyItems #activityItems #activityPane #bodyPane #splitterElement #activityWidth #activityHidden #activityFollow #lastPayload #pendingAnchor #activityExpansionStates #activityDetailModes #messageSourceStates #composerPane #placeholderLabel #sessionLabel #conversationPane #voiceComposer #voicePlaybackPending #draftAttachments #attachmentDraftPane #composerBusy #prioritySend #turnActions #turnActionsRow #correctionPane #correctionInput #correctionNotice #correctionSend #correctionTarget #correctionMessageId #correctionDrafts #correctionError #correctionPending).
oldClass := Smalltalk globals at: #LMConversationUI ifAbsent: [ nil ].
oldView := Smalltalk globals at: #LoomConversationWindow ifAbsent: [ nil ].
oldView ifNotNil: [ oldView stopRefreshing ].
previousSlots := oldClass ifNil: [ #() ] ifNotNil: [ oldClass instVarNames collect: #asSymbol ].
ui := (Object << #LMConversationUI slots: ((previousSlots reject: [ :each | slots includes: each ]), slots); package: 'Loom-Interface') install.
(ui includesSelector: #cancelCurrentTurn) ifTrue: [ ui removeSelector: #cancelCurrentTurn ].
#(showCodexUsage resizeCodexUsageIn: renderCodexUsage:in: usageRow:value:
 quotaUsageLabel: quotaWindowLabel: quotaResetLabel:) do: [ :selector |
 (ui includesSelector: selector) ifTrue: [ ui removeSelector: selector ] ].
ui compile: 'activityDetailMode: value for: id
 activityDetailModes ifNil: [ activityDetailModes := Dictionary new ].
 activityDetailModes at: id put: value'.
ui compile: 'activityDetailModeFor: id
 activityDetailModes ifNil: [ activityDetailModes := Dictionary new ].
 ^ activityDetailModes at: id ifAbsent: [ nil ]'.
ui compile: 'activityExpanded: value for: id
 activityExpansionStates ifNil: [ activityExpansionStates := Dictionary new ].
 activityExpansionStates at: id put: value'.
ui compile: 'activityExpandedFor: id
 activityExpansionStates ifNil: [ activityExpansionStates := Dictionary new ].
 ^ activityExpansionStates at: id ifAbsent: [ false ]'.
ui compile: 'applyUpdate: payload
 | messagesChanged anchor anchorIndex firstUpdate incomingActivities activityAnchor previousTail statusText |
 layoutVersion = 13 ifFalse: [ ^ self ].
 firstUpdate := lastPayload isNil.
 incomingActivities := payload at: ''activities''.
 previousTail := activityItems ifEmpty: [ nil ] ifNotEmpty: [ activityItems last at: ''id'' ].
 (firstUpdate or: [ incomingActivities ~~ (lastPayload at: ''activities'') ]) ifTrue: [
  (activityFollow not and: [ activityItems notEmpty and: [ incomingActivities notEmpty and: [
   (activityItems first at: ''id'') ~= (incomingActivities first at: ''id'') ] ] ]) ifTrue: [
    activityAnchor := self listAnchor: activity with: activityItems ].
  LMChatStyle syncActivities: activity collection: activityItems with: incomingActivities ].
 lastPayload := payload.
 self updateCodexUsage: (payload at: ''codexUsage'' ifAbsent: [ Dictionary new ]).
 messagesChanged := self syncList: history collection: historyItems with: (payload at: ''messages'').
 self updateSendAvailability.
 statusText := errorText ifNil: [
  (#(''等待消息'' ''已完成'' ''正在处理'') includes: (payload at: ''status''))
   ifTrue: [ ''Enter 发送 · Shift Enter 换行'' ] ifFalse: [ payload at: ''status'' ] ].
 status text asString = statusText ifFalse: [ status text: statusText ].
 self updateActivityEmpty.
 (messagesChanged and: [ followOutput not and: [ firstUpdate not ] ]) ifTrue: [
  history userData at: #newContent put: true. self updateFollowButton ].
 pendingAnchor
  ifNotNil: [
   anchor := pendingAnchor. pendingAnchor := nil.
   anchorIndex := historyItems findFirst: [ :entry | (entry at: ''id'') = anchor first ].
   anchorIndex > 0 ifTrue: [ self defer: [ history scrollToIndex: anchorIndex offset: anchor second ] ] ]
  ifNil: [ (messagesChanged and: [ followOutput ]) ifTrue: [ self defer: [ self followLatest ] ] ].
 activityAnchor ifNotNil: [
  self restoreActivityAnchor: activityAnchor ].
 (activityFollow and: [ activityItems notEmpty and: [ (activityItems last at: ''id'') ~= previousTail ] ])
  ifTrue: [ self defer: [ self followActivities ] ]'.
ui compile: 'bindActivityRow: row item: value
 ^ [ row descriptor: value ] on: Error do: [ :error | row showRenderingError: error descriptor: value ]'.
ui compile: 'bindMessageRow: row item: value
 ^ [ row descriptor: value ] on: Error do: [ :error | row showRenderingError: error descriptor: value ]'.
ui compile: 'build
 | body left composer footer draft splitter divider anchor historyFrame inputInset editorPane activityLimit |
 voiceComposer ifNotNil: [ voiceComposer close ].
 correctionMessageId ifNotNil: [ self rememberCorrectionDraft ].
 correctionMessageId := nil.
 anchor := self historyAnchor.
 draft := input ifNil: [ '''' ] ifNotNil: [ input text asString ].
 activityLimit := bodyPane ifNotNil: [
  bodyPane userData at: #activityHistoryLimit ifAbsent: [ nil ] ].
 space ifNil: [ space := BlSpace new ].
 space title: ''织境对话''.
 space root removeChildren.
 root := BrVerticalPane new matchParent; background: Color white; yourself.
 root layout cellSpacing: 0.
 body := BlElement new layout: BlFrameLayout new; constraintsDo: [ :c | c horizontal matchParent. c vertical matchParent ]; yourself.
 activityLimit ifNotNil: [ body userData at: #activityHistoryLimit put: activityLimit ].
 bodyPane := body.
 left := BrVerticalPane new matchParent; yourself.
 conversationPane := left.
 sessionLabel := nil.
 followOutput ifNil: [ followOutput := true ].
 historyItems := OrderedCollection new.
 history := BrSimpleList new matchParent;
  itemType: [ :factory :item :index | LMConversationMessageView ];
  itemStencil: [ LMConversationMessageView new controller: self; yourself ];
  itemDataBinder: [ :row :item :index | self bindMessageRow: row item: item ];
  items: historyItems; yourself.
 historyFrame := BlElement new layout: BlFrameLayout new; constraintsDo: [ :c | c horizontal matchParent. c vertical matchParent ]; yourself.
 historyFrame addChild: history.
 followButton := LMChatStyle jumpButton: [
  followOutput := true. history userData at: #newContent put: false.
  self followLatest. self updateFollowButton ].
 followButton margin: (BlInsets bottom: 3).
 followButton constraintsDo: [ :c | c frame horizontal alignCenter. c frame vertical alignBottom ].
 historyFrame addChild: followButton.
 (history childNamed: #scrollable) addEventHandlerOn: BlElementScrolledEvent do: [ :event |
  event target == event currentTarget eventDispatcher ifTrue: [ self updateFollowAfterScroll: event delta ] ].
 self updateFollowButton.
 left addChild: historyFrame.
 composer := BrVerticalPane new hMatchParent; vFitContent;
  margin: (BlInsets top: 6 right: 26 bottom: 11 left: 26);
  border: (BlBorder paint: (Color gray: 0.85) width: 1);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 7); yourself.
 composerPane := composer.
 inputInset := 13.
 draftAttachments ifNil: [ draftAttachments := OrderedCollection new ].
 attachmentDraftPane := BrVerticalPane new id: #loomDraftAttachments; hMatchParent; vFitContent;
  padding: (BlInsets top: 7 right: inputInset bottom: 0 left: inputInset); yourself.
 attachmentDraftPane layout cellSpacing: 5.
 composer addChild: attachmentDraftPane.
 self renderDraftAttachments.
 editorPane := BrVerticalPane new hMatchParent; vFitContent; yourself.
 input := self editor beEditable; vExact: self composerMinimumHeight; text: draft;
  padding: (BlInsets top: 11 right: inputInset bottom: 5 left: inputInset); yourself.
 self configureInputShortcuts.
 input editor addEventHandlerOn: BrTextEditorModifiedEvent do: [ :event | self resizeComposer ].
 editorPane addChild: input.
 placeholderLabel := self label: ''描述你想做的事…'' size: 14.
 placeholderLabel aptitude foreground: (Color gray: 0.6).
 placeholderLabel constraintsDo: [ :c | c ignoreByLayout ].
 placeholderLabel position: inputInset@11.
 placeholderLabel addEventHandlerOn: BlClickEvent do: [ :event | input requestFocus. event consumed: true ].
 editorPane addChild: placeholderLabel.
 composer addChild: editorPane.
 footer := BrHorizontalPane new hMatchParent; vExact: 35; alignCenterLeft;
  padding: (BlInsets top: 0 right: 8 bottom: 7 left: inputInset); yourself.
 footer layout cellSpacing: 0.
 status := (self label: ''Enter 发送 · Shift Enter 换行'' size: 12) hMatchParent; yourself.
 footer addChild: status.
 voiceComposer := LMVoiceComposer new.
 footer addChild: (voiceComposer buildFor: self).
 footer addChild: self attachmentPickerButton.
 turnActions := BrHorizontalPane new hFitContent; vExact: 28; alignCenterRight; yourself.
 turnActions addChildren: { self correctionButton. self prioritySendButton }.
 turnActionsRow := BrHorizontalPane new hMatchParent; vExact: 29; alignCenterRight;
  padding: (BlInsets right: 8); visibility: BlVisibility gone; yourself.
 footer addChild: turnActions.
 footer addChild: self sendButton.
 composer addChildren: { turnActionsRow. footer. self buildCorrectionPane }. left addChild: composer.
 left addEventHandlerOn: BlElementExtentChangedEvent do: [ :event | self layoutComposerForWidth: left width ].
 activityFollow := true.
 activityPane := self buildActivityPane.
 splitter := BlElement new layout: BlFrameLayout new; mouseCursor: BlResizeColumnCursor new;
  constraintsDo: [ :c | c horizontal exact: 12. c vertical matchParent. c frame horizontal alignRight ]; yourself.
 divider := BlElement new background: Color transparent;
  constraintsDo: [ :c | c horizontal exact: 1. c vertical matchParent. c frame horizontal alignCenter ]; yourself.
 splitter addChild: divider.
 splitterElement := splitter.
 splitter addEventHandlerOn: BlMouseEnterEvent do: [ :event | divider background: (Color gray: 0.66) ].
 splitter addEventHandlerOn: BlMouseLeaveEvent do: [ :event | divider background: Color transparent ].
 splitter addEventHandlerOn: BlDragStartEvent do: [ :event |
  splitter userData at: #resizeAnchor put: { event position x. activityPane width }.
  event consumed: true ].
 splitter addEventHandlerOn: BlDragEvent do: [ :event |
  (splitter userData at: #resizeAnchor ifAbsent: [ nil ]) ifNotNil: [ :start |
   self resizeActivityTo: start second + start first - event position x ].
  event consumed: true ].
 splitter addEventHandlerOn: BlDragEndEvent do: [ :event |
  splitter userData removeKey: #resizeAnchor ifAbsent: [ nil ].
  event consumed: true ].
 body addEventHandlerOn: BlElementExtentChangedEvent do: [ :event |
  self updateResponsiveGeometry. self defer: [ body requestLayout ] ].
 body addChildren: { left. activityPane. splitter }. root addChild: body.
 self updateResponsiveGeometry.
 space root addChild: root.
 lastText := ''''. lastActivity := ''''. lastPayload := nil. layoutVersion := 13. pendingAnchor := anchor.
 self updateSendAvailability.
 self layoutComposerForWidth: left width.
 self refresh.
 ^ self'.
ui compile: 'buildActivityPane
 | pane viewport empty |
 pane := BrVerticalPane new layout: BlFrameLayout new; vMatchParent;
  hExact: (activityWidth ifNil: [ self defaultActivityWidthFor: root width ]);
  background: (Color gray: 0.977);
  constraintsDo: [ :c | c frame horizontal alignRight ]; yourself.
 activityItems := OrderedCollection new.
 activity := BrSimpleList new matchParent;
  itemType: [ :factory :item :index | LMConversationActivityView ];
  itemStencil: [ LMConversationActivityView new controller: self; yourself ];
  itemDataBinder: [ :row :item :index | self bindActivityRow: row item: item ];
  items: activityItems; margin: (BlInsets top: 34); yourself.
 viewport := activity childNamed: #scrollable.
 viewport addEventHandlerOn: BlElementScrolledEvent do: [ :event |
  (event target == viewport eventDispatcher and: [ event delta y isZero not ]) ifTrue: [
   activityFollow := viewport canScrollDown not.
   (event delta y < 0 and: [ viewport canScrollUp not ]) ifTrue: [ self requestOlderActivities ] ] ].
 viewport addEventHandlerOn: BlMouseWheelEvent do: [ :event |
  (event isScrollUp and: [ viewport canScrollUp not ]) ifTrue: [ self requestOlderActivities ] ].
 empty := self label: '''' size: 13.
 empty aptitude foreground: (Color gray: 0.48).
 empty margin: (BlInsets top: 49).
 empty constraintsDo: [ :c | c frame horizontal alignCenter ].
 activity userData at: #emptyLabel put: empty.
 pane addChildren: { activity. empty. self activityToolbar. self activityToolbarRule }.
 ^ pane'.
ui compile: 'activityToolbar
 | bar notice context quota rotate settings |
 bar := BrHorizontalPane new id: #loomActivityToolbar; hMatchParent; vExact: 33; alignCenterLeft;
  padding: (BlInsets left: 12 right: 12);
  constraintsDo: [ :c | c frame vertical alignTop ]; yourself.
 bar layout cellSpacing: 4.
 notice := (self label: '''' size: 12) id: #loomCodexToolbarNotice; hMatchParent; yourself.
 notice aptitude foreground: (Color gray: 0.44).
 context := (self label: ''上下文 —'' size: 12) id: #loomCodexContextUsage; yourself.
 quota := (self label: ''周剩余 —'' size: 12) id: #loomCodexWeeklyUsage; yourself.
 { context. quota } do: [ :label | label aptitude foreground: (Color gray: 0.34) ].
 bar userData at: #codexUsageLabels put: { context. quota }.
 rotate := LMChatStyle replyAction: #newCodexSession icon: ''repeat-2'' action: [
  self runCodexSetting: [ LoomCodex newConversation ] notice: notice completed: '''' transient: true ].
 rotate addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ self label: ''切换到新 Codex 会话'' size: 12 ]).
 settings := LMChatStyle replyAction: #loomCodexSettings icon: ''settings'' action: [ self showCodexSettings ].
 bar addChildren: { context. quota. notice. rotate. settings }.
 ^ bar'.
ui compile: 'codexUsage
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
 ^ [ host ifNil: [ Dictionary new ] ifNotNil: [ host usageForMain ] ]
  on: Error do: [ :error | Dictionary new ]'.
ui compile: 'updateCodexUsage: snapshot
 | data context quota |
 data := activityPane userData.
 (data at: #codexUsage ifAbsent: [ nil ]) = snapshot ifTrue: [ ^ self ].
 data at: #codexUsage put: snapshot.
 context := snapshot at: ''context'' ifAbsent: [ nil ].
 quota := snapshot at: ''weekly'' ifAbsent: [ nil ].
 (activityPane childNamed: #loomCodexContextUsage) text: (self contextUsageLabel: context).
 (activityPane childNamed: #loomCodexWeeklyUsage) text: (self quotaRemainingLabel: quota)'.
ui compile: 'contextUsageLabel: context
 | window |
 window := context ifNotNil: [ context at: ''window'' ].
 window ifNil: [ ^ ''上下文 —'' ].
 ^ ''上下文 '', (((context at: ''recent'') * 100 / window) rounded asString), ''%'''.
ui compile: 'quotaRemainingLabel: quota
 | used |
 used := quota ifNotNil: [ quota at: ''usedPercent'' ifAbsent: [ nil ] ].
 used isNumber ifFalse: [ ^ ''周剩余 —'' ].
 ^ ''周剩余 '', (((100 - used) max: 0) min: 100) asString, ''%'''.
ui compile: 'activityToolbarRule
 ^ BlElement new id: #loomActivityToolbarRule; background: (Color gray: 0.90);
  margin: (BlInsets top: 32);
  constraintsDo: [ :c | c horizontal matchParent. c vertical exact: 1. c frame vertical alignTop ];
  yourself'.
ui compile: 'attachmentPickerButton
 ^ (LMChatStyle replyAction: #loomPickAttachments icon: ''paperclip'' action: [ self pickAttachments ])
  label: ''添加附件''; hExact: 27; yourself'.
ui compile: 'sendButton
 ^ (LMChatStyle button: ''发送'' action: [ self sendMessage ] foreground: Color white background: (Color gray: 0.2))
  id: #loomSendMessage; hExact: 50; vExact: 28; margin: (BlInsets left: 5);
  addAptitude: (BrStyleCommonAptitude new disabled: [ :style | style background: (Color gray: 0.68) ]);
  yourself'.
ui compile: 'prioritySendButton
 ^ (self button: ''优先发送'' action: [ self togglePrioritySend ])
  id: #loomPrioritySend; hExact: 70; vExact: 28;
  addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
   self label: ''排在普通待处理消息前面'' size: 12 ]);
  yourself'.
ui compile: 'prioritySend
 ^ prioritySend = true and: [ self processingMessage ]'.
ui compile: 'processingMessage
 ^ lastPayload notNil and: [ lastPayload at: ''processing'' ifAbsent: [ false ] ]'.
ui compile: 'togglePrioritySend
 self canSendText ifFalse: [ ^ self ].
 prioritySend := self prioritySend not.
 self updateSendAvailability.
 input requestFocus'.
ui compile: 'resetPrioritySend
 prioritySend := false.
 self updateSendAvailability'.
ui compile: 'currentMessageId
 ^ lastPayload ifNotNil: [ lastPayload at: ''currentMessageId'' ifAbsent: [ nil ] ]'.
ui compile: 'correctionButton
 ^ (self button: ''补充当前消息'' action: [ self openCorrection ])
  id: #loomOpenCorrection; hExact: 96; vExact: 28; yourself'.
ui compile: 'buildCorrectionPane
 | heading actions close rule |
 correctionDrafts ifNil: [ correctionDrafts := Dictionary new ].
 correctionPane := BrVerticalPane new id: #loomCorrectionPane; hMatchParent; vFitContent;
  padding: (BlInsets top: 7 right: 13 bottom: 7 left: 13); visibility: BlVisibility gone; yourself.
 correctionPane layout cellSpacing: 5.
 rule := BlElement new background: (Color gray: 0.89);
  constraintsDo: [ :c | c horizontal matchParent. c vertical exact: 1 ]; yourself.
 heading := self label: ''补充当前消息'' size: 14.
 correctionTarget := self label: '''' size: 12.
 correctionTarget hMatchParent.
 correctionInput := self editor id: #loomCorrectionInput; beEditable; vExact: 62;
  padding: (BlInsets all: 7); border: (BlBorder paint: (Color gray: 0.86) width: 1); yourself.
 correctionInput editor addEventHandlerOn: BrTextEditorModifiedEvent do: [ :event |
  self updateCorrectionAvailability ].
 actions := BrHorizontalPane new hMatchParent; vExact: 28; alignCenterLeft; yourself.
 correctionNotice := (self label: '''' size: 12) hMatchParent; yourself.
 close := (self button: ''关闭'' action: [ self closeCorrection ]) hExact: 47; yourself.
 correctionSend := (LMChatStyle button: ''发送补充'' action: [ self sendCorrection ]
  foreground: Color white background: (Color gray: 0.2))
  id: #loomSendCorrection; hExact: 70;
  addAptitude: (BrStyleCommonAptitude new disabled: [ :style | style background: (Color gray: 0.68) ]);
  yourself.
 actions addChildren: { correctionNotice. close. correctionSend }.
 correctionPane addChildren: { rule. heading. correctionTarget. correctionInput. actions }.
 ^ correctionPane'.
ui compile: 'rememberCorrectionDraft
 correctionDrafts at: correctionMessageId put: correctionInput text asString'.
ui compile: 'openCorrection
 | id message preview |
 id := self currentMessageId.
 (id isNil or: [ correctionPending = true ]) ifTrue: [ ^ self ].
 correctionMessageId = id ifTrue: [ correctionInput requestFocus. ^ self ].
 correctionMessageId ifNotNil: [ self rememberCorrectionDraft ].
 correctionMessageId := id.
 correctionError := nil.
 correctionInput text: (correctionDrafts at: id ifAbsent: [ '''' ]).
 message := historyItems detect: [ :item | (item at: ''id'') = (id, ''-user'') ] ifNone: [ nil ].
 preview := message ifNil: [ '''' ] ifNotNil: [ (message at: ''text'') trimBoth ].
 correctionTarget text: (LMChatStyle ellipsize: (preview lines ifEmpty: [ '''' ] ifNotEmpty: [ :lines | lines first ])
  at: ((composerPane width - 30 max: 150) min: 300) size: 12);
  visibility: (preview isEmpty ifTrue: [ BlVisibility gone ] ifFalse: [ BlVisibility visible ]).
 correctionPane visibility: BlVisibility visible.
 self updateCorrectionAvailability.
 correctionInput requestFocus'.
ui compile: 'closeCorrection
 correctionMessageId ifNil: [ ^ self ].
 self rememberCorrectionDraft.
 correctionMessageId := nil.
 correctionPane visibility: BlVisibility gone.
 input requestFocus'.
ui compile: 'canSendCorrection
 ^ correctionMessageId notNil and: [ correctionPending ~= true and: [
  correctionMessageId = self currentMessageId and: [ correctionInput text asString trimBoth isNotEmpty ] ] ]'.
ui compile: 'updateCorrectionAvailability
 | notice allowed |
 correctionMessageId ifNil: [ ^ self ].
 allowed := self canSendCorrection.
 correctionSend states isEnabled = allowed ifFalse: [ correctionSend enabled: allowed ].
 notice := correctionError ifNil: [ correctionPending = true
  ifTrue: [ ''正在发送补充…'' ]
  ifFalse: [ correctionMessageId = self currentMessageId ifTrue: [ '''' ] ifFalse: [ ''原消息已切换或结束。'' ] ] ].
 correctionNotice text asString = notice ifFalse: [ correctionNotice text: notice ]'.
ui compile: 'sendCorrection
 | id text |
 self canSendCorrection ifFalse: [ ^ self ].
 id := correctionMessageId. text := correctionInput text asString.
 correctionError := nil. correctionPending := true.
 self updateSendAvailability.
 [ | result |
  result := [ LoomConversation correctMessage: id text: text ] on: Error do: [ :error |
   Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ].
  (BlParallelUniverse forHost: BlWinitHost) defer: [ self finishCorrection: result for: id submittedText: text ]
 ] fork'.
ui compile: 'finishCorrection: result for: id submittedText: text
 correctionPending := false.
 (result at: ''ok'') ifTrue: [
  (correctionDrafts at: id ifAbsent: [ nil ]) = text ifTrue: [ correctionDrafts removeKey: id ].
  (correctionMessageId = id and: [ correctionInput text asString = text ]) ifTrue: [
   correctionInput text: ''''. self closeCorrection ].
  self refresh
 ] ifFalse: [
  correctionMessageId = id
   ifTrue: [ correctionError := result at: ''error'' ifAbsent: [ ''无法发送补充。'' ] ]
   ifFalse: [ self voiceNotice: (result at: ''error'' ifAbsent: [ ''无法发送补充。'' ]) ] ].
 self updateSendAvailability'.
ui compile: 'canSendMessage
 ^ composerBusy ~= true and: [ lastPayload ifNil: [ true ] ifNotNil: [
  lastPayload at: ''sendAllowed'' ifAbsent: [ true ] ] ]'.
ui compile: 'canSendText
 ^ self canSendMessage and: [ voiceComposer isNil or: [ voiceComposer isBusy not ] ]'.
ui compile: 'updateSendAvailability
 | footer allowed active priorityLabel |
 footer := status ifNotNil: [ status parent ].
 allowed := self canSendText.
 active := self processingMessage.
 active ifFalse: [ prioritySend := false ].
 footer ifNotNil: [
  footer childWithId: #loomSendMessage ifFound: [ :button |
   button states isEnabled = allowed ifFalse: [ button enabled: allowed ] ] ifNone: [ ] ].
 turnActions ifNotNil: [
  turnActions childWithId: #loomPrioritySend ifFound: [ :button |
   button visibility: (active ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]).
   priorityLabel := self prioritySend ifTrue: [ ''已选优先'' ] ifFalse: [ ''优先发送'' ].
   button label asString = priorityLabel ifFalse: [ button label: priorityLabel ].
   button states isEnabled = allowed ifFalse: [ button enabled: allowed ] ] ifNone: [ ].
  turnActions childWithId: #loomOpenCorrection ifFound: [ :button | | correctionAllowed |
   button visibility: (self currentMessageId ifNil: [ BlVisibility gone ] ifNotNil: [ BlVisibility visible ]).
   correctionAllowed := self currentMessageId notNil and: [ correctionPending ~= true ].
   button states isEnabled = correctionAllowed ifFalse: [ button enabled: correctionAllowed ] ] ifNone: [ ].
  self updateTurnActionsVisibility ].
 self updateCorrectionAvailability.
 voiceComposer ifNotNil: [ voiceComposer updateSendAvailability ]'.
ui compile: 'button: title action: block ^ LMChatStyle button: title action: block'.
ui compile: 'closed
 voiceComposer ifNotNil: [ voiceComposer close ].
 self stopRefreshing'.
ui compile: 'collectUpdate
 | key current records invocation messages statusText reply reader page limit audioIndex jobs activeClient storage phase |
 storage := LoomConversation storageStatus.
 phase := storage at: ''phase''.
 phase = ''ready'' ifTrue: [
  key := LoomConversation storageRevision.
  (recordCache isNil or: [ recordKey ~= key ]) ifTrue: [
   recordCache := LoomConversation records asArray. recordKey := key ] ].
 records := recordCache ifNil: [ #() ].
 current := LoomConversation currentMessageId.
 activeClient := LoomConversation instVarNamed: ''client''.
 invocation := current ifNotNil: [ activeClient activeRequestId ].
 limit := bodyPane userData at: #activityHistoryLimit ifAbsent: [ self activityPageSize ].
 reader := bodyPane userData at: #activityTimeline ifAbsentPut: [ LMActivityReader new ].
 page := reader pageOf: limit session: LoomSessions mainId.
 messages := OrderedCollection new.
 records do: [ :record | | response entry id audioId showReply audio recording |
  id := record at: ''id''.
  response := record at: ''reply'' ifAbsent: [ nil ].
  audioId := record at: ''audioId'' ifAbsent: [ nil ].
  entry := Dictionary new at: ''id'' put: id, ''-user'';
   at: ''role'' put: ''user''; at: ''text'' put: (record at: ''text'');
   at: ''createdAt'' put: (record at: ''createdAt'' ifAbsent: [ '''' ]); yourself.
  (response isNil and: [ current ~= id and: [ audioId isNil ] ]) ifTrue: [
   entry at: ''queued'' put: true ].
  record at: ''attachments'' ifPresent: [ :attachments | entry at: ''attachments'' put: attachments ].
  record at: ''corrections'' ifPresent: [ :corrections | entry at: ''corrections'' put: corrections ].
  showReply := response notNil or: [ current = id ].
  audioId ifNotNil: [
   jobs ifNil: [ audioIndex := LMVoice index. jobs := LMVoice jobsById: audioIndex ].
   recording := jobs at: audioId ifAbsent: [ nil ].
   self addRecording: recording id: audioId
    playing: (audioIndex at: ''playingId'' ifAbsent: [ nil ]) = audioId
    correction: (LoomConversation speechCorrectionAt: id) awaitingReply: response isNil to: entry.
   audio := entry at: ''audio''.
   (#(correcting correctionFailed) includes: (audio at: ''stage'')) ifTrue: [ showReply := false ] ].
  messages add: entry.
  showReply ifTrue: [
   entry := Dictionary new at: ''id'' put: id, ''-assistant'';
    at: ''role'' put: ''assistant''; at: ''text'' put: (response ifNil: [ '''' ] ifNotNil: [ response at: ''text'' ]);
    at: ''pending'' put: response isNil;
    at: ''ok'' put: (response ifNil: [ true ] ifNotNil: [ response at: ''ok'' ]); yourself.
   response ifNotNil: [
    response at: ''browserClose'' ifPresent: [ :result |
     (result at: ''ok'') ifFalse: [ entry at: ''status'' put: ''浏览器关闭未确认'' ] ] ].
   messages add: entry ] ].
 statusText := current ifNil: [ ''已完成'' ] ifNotNil: [
  invocation ifNil: [ ''正在准备'' ] ifNotNil: [ ''正在处理'' ] ].
 records ifEmpty: [ statusText := ''等待消息'' ].
 current ifNil: [
  records ifNotEmpty: [ reply := records last at: ''reply'' ifAbsent: [ nil ].
   (reply notNil and: [ (reply at: ''ok'') not ]) ifTrue: [ statusText := ''本轮未完成'' ] ] ].
 phase = ''starting'' ifTrue: [ statusText := ''正在打开对话存储…'' ].
 phase = ''failed'' ifTrue: [ statusText := ''对话存储不可用：'', (storage at: ''error'') ].
 ^ Dictionary new at: ''messages'' put: messages asArray;
  at: ''activities'' put: (page ifNil: [ #() ] ifNotNil: [ page at: ''items'' ]);
  at: ''activityLimit'' put: (page ifNil: [ 0 ] ifNotNil: [ page at: ''limit'' ]);
  at: ''hasOlderActivities'' put: (page notNil and: [ page at: ''older'' ]);
 at: ''codexUsage'' put: self codexUsage;
  at: ''status'' put: statusText; at: ''processing'' put: current notNil;
  at: ''currentMessageId'' put: current; at: ''sendAllowed'' put: phase = ''ready''; yourself'.
ui compile: 'addRecording: job id: id playing: playing correction: correction awaitingReply: awaitingReply to: entry
 | transcript caption original stage state |
 transcript := LMVoice transcribedText: job.
 state := LMVoice transcriptionStatus: job.
 stage := #transcription.
 correction ifNotNil: [
  (correction at: ''ok'') ifTrue: [ transcript := correction at: ''text''. stage := #corrected. state := '''' ]
   ifFalse: [ stage := #correctionFailed. state := ''纠正失败'' ]
 ] ifNil: [
  (awaitingReply and: [ transcript isNotEmpty ]) ifTrue: [
   stage := #correcting. state := ''正在纠正…''. transcript := '''' ] ].
 caption := entry at: ''text''.
 transcript ifNotEmpty: [ entry at: ''text'' put: (caption
  ifEmpty: [ transcript ] ifNotEmpty: [ caption, String cr, transcript ]) ].
 original := job ifNotNil: [ job at: ''original'' ifAbsent: [ nil ] ].
 entry at: ''audio'' put: (Dictionary new
  at: ''id'' put: id;
  at: ''duration'' put: (job ifNil: [ 0 ] ifNotNil: [ job at: ''duration'' ifAbsent: [ 0 ] ]);
  at: ''playing'' put: playing;
  at: ''playable'' put: (original notNil and: [ (LMVoice directory / id / original) exists ]);
  at: ''status'' put: state; at: ''stage'' put: stage; yourself)'.
ui compile: 'configureInputShortcuts
 input addEditorShortcut: (BrEditorShortcut new
  name: ''Send Loom message'';
  combination: BlKeyCombination return;
  repeatable: false;
  performBlock: [ self sendMessage ];
  yourself).
 input addEditorShortcut: (BrEditorShortcut new
  name: ''Insert Loom message newline'';
  combination: (BlKeyCombination shiftReturn or: (BlKeyCombination builder shift numpadEnter build));
  performBlock: [ :editor | editor insertLineEndingAtCursor ];
  yourself).
 self configureAttachmentPaste'.
ui compile: 'configureAttachmentPaste
 input addEditorShortcut: (BrEditorShortcut new
  name: ''Paste Loom attachments or text'';
  combination: BlKeyCombination primaryV;
  performBlock: [ :editor |
   self pasteAttachments ifFalse: [
    editor paster inputFilter: editor inputFilter; fromClipboard; atCursor; paste ] ];
  yourself)'.
ui compile: 'configureTab: model in: world
 | worldElement |
 worldElement := world instVarNamed: ''worldElement''.
 model widgetDo: [ :widget |
  widget icon: BrGlamorousVectorIcons emphasizedChat; label: ''''.
  (widget childNamed: #label) visibility: BlVisibility gone ].
 model actionbarStencil: [ :tabModel | BrToolbar new
  aptitude: (BrGlamorousToolbarAptitude new spacing: 0);
  margin: (BlInsets left: 6);
  addItems: { worldElement closeButtonFor: tabModel };
  yourself ]'.
ui compile: 'copyLastReply
 historyItems ifNotEmpty: [
  GtClipboard clipboardText: ((historyItems reversed detect: [ :entry | (entry at: ''role'') = ''assistant'' ]) at: ''text'') ]'.
ui compile: 'defaultActivityWidthFor: width
 width >= 1600 ifTrue: [ ^ 400 ].
 (width > 0 and: [ width <= 1100 ]) ifTrue: [ ^ 340 ].
 ^ 368'.
ui compile: 'defer: block
 self hostWorld ifNotNil: [ :world | world enqueueTask: (BlTaskAction new action: block; yourself) ]'.
ui compile: 'editor ^ LMChatStyle editor: 14'.
ui compile: 'followActivities
 (activityFollow and: [ activityItems notEmpty ]) ifTrue: [
  activity scrollToIndex: activityItems size ]'.
ui compile: 'followLatest
 (history notNil and: [ historyItems notNil and: [ historyItems notEmpty ] ])
  ifTrue: [
   history scrollToIndex: historyItems size.
   self defer: [ | viewport last |
    viewport := history childNamed: #scrollable.
    last := viewport layout childAtPosition: historyItems size.
    (followOutput and: [ last notNil ]) ifTrue: [
     viewport scrollBy: 0 @ ((last boundsInParent bottom - viewport height) max: 0) ] ] ]'.
ui compile: 'historyAnchor ^ self listAnchor: history with: historyItems'.
ui compile: 'listAnchor: widget with: items
 | list child holder index |
 (items isNil or: [ (widget isKindOf: BrSimpleList) not ]) ifTrue: [ ^ nil ].
 list := widget childNamed: #scrollable.
 child := list layout findFirstVisibleChildClosestToStartCompletelyVisible: false acceptPartiallyVisible: true.
 child ifNil: [ ^ nil ].
 holder := list elementHolderOf: child.
 index := holder layoutPosition.
 (index between: 1 and: items size) ifFalse: [ ^ nil ].
 ^ { (items at: index) at: ''id''. child boundsInParent top }'.
ui compile: 'requestOlderActivities
 | requested |
 (lastPayload notNil and: [ lastPayload at: ''hasOlderActivities'' ifAbsent: [ false ] ]) ifFalse: [ ^ self ].
 requested := bodyPane userData at: #activityHistoryLimit ifAbsent: [ self activityPageSize ].
 (lastPayload at: ''activityLimit'') = requested ifTrue: [
  activityFollow := false.
  bodyPane userData at: #activityHistoryLimit put: requested + self activityPageSize ]'.
ui compile: 'activityPageSize ^ 100'.
ui compile: 'restoreActivityAnchor: anchor
 | list viewport |
 list := activity.
 viewport := list childNamed: #scrollable.
 viewport enqueueTask: (BlDelayedTaskAction new delay: 40 milliSeconds; action: [ | index |
  (activity == list and: [ activityFollow not ]) ifTrue: [
   index := activityItems findFirst: [ :entry | (entry at: ''id'') = anchor first ].
   index > 0 ifTrue: [ list scrollToIndex: index offset: anchor second ] ] ]; yourself)'.
ui compile: 'hostWorld
 ^ GtWorld allOpenWorlds
  detect: [ :world | (world host isKindOf: BlWinitHost)
   and: [ world tabGroup tabs anySatisfy: [ :tab | tab model == space ] ] ]
  ifNone: [ nil ]'.
ui compile: 'isOpen ^ self hostWorld notNil'.
ui compile: 'label: text size: size ^ LMChatStyle label: text size: size'.
ui compile: 'layoutComposerForWidth: width
 | inset margin attachmentWidth data |
 composerPane ifNil: [ ^ self ].
 inset := LMChatStyle readingInsetFor: width viewport: (self viewportWidth ifNil: [ width ]) padding: 18 medium: 16 narrow: 12.
 margin := BlInsets top: 6 right: inset bottom: 11 left: inset.
 composerPane margin = margin ifFalse: [ composerPane margin: margin ].
 attachmentWidth := (width - margin left - margin right
  - attachmentDraftPane padding left - attachmentDraftPane padding right) floor.
 data := attachmentDraftPane userData.
 (attachmentWidth > 0 and: [ (data at: #width ifAbsent: [ nil ]) ~= attachmentWidth ]) ifTrue: [
  data at: #width put: attachmentWidth.
  draftAttachments ifNotEmpty: [ self renderDraftAttachments ] ].
 self layoutTurnActionsForWidth: width.
 self resizeComposer'.
ui compile: 'layoutTurnActionsForWidth: width
 | footer nextParent send |
 (turnActions isNil or: [ width <= 0 ]) ifTrue: [ ^ self ].
 footer := status parent.
 nextParent := width < 560 ifTrue: [ turnActionsRow ] ifFalse: [ footer ].
 turnActions parent == nextParent ifTrue: [ ^ self ].
 turnActions removeFromParent.
 nextParent addChild: turnActions.
 nextParent == footer ifTrue: [
  send := footer childNamed: #loomSendMessage.
  send removeFromParent.
  footer addChild: send ].
 self updateTurnActionsVisibility'.
ui compile: 'updateTurnActionsVisibility
 | available separate |
 available := self processingMessage or: [ self currentMessageId notNil ].
 separate := turnActions parent == turnActionsRow.
 turnActions visibility: (available ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]).
 turnActionsRow visibility: ((available and: [ separate ]) ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ])'.
ui compile: 'messageSource: value for: id
 messageSourceStates ifNil: [ messageSourceStates := Dictionary new ].
 messageSourceStates at: id put: value'.
ui compile: 'messageSourceFor: id
 messageSourceStates ifNil: [ messageSourceStates := Dictionary new ].
 ^ messageSourceStates at: id ifAbsent: [ false ]'.
ui compile: 'presentationSpace ^ space'.
ui compile: 'refresh
 status ifNotNil: [
  errorText ifNotNil: [ status text: errorText ] ]'.
ui compile: 'resizeComposer
 | text lines count usable ideal |
 input ifNil: [ ^ self ].
 text := input text asString.
 placeholderLabel ifNotNil: [ placeholderLabel visibility: (
  text isEmpty ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]) ].
 usable := (input width - 26) max: 200.
 lines := text lines.
 count := lines size max: 1.
 lines do: [ :line | | width |
  width := line inject: 0 into: [ :sum :char | sum + (char asInteger > 127 ifTrue: [ 14 ] ifFalse: [ 7 ]) ].
  count := count + (width // usable) ].
 (text notEmpty and: [ #(10 13) includes: text last asInteger ]) ifTrue: [ count := count + 1 ].
 ideal := ((count * 24 + 16) min: 150) max: self composerMinimumHeight.
 input constraints vertical resizer size = ideal ifFalse: [ input vExact: ideal ]'.
ui compile: 'composerMinimumHeight ^ 62'.
ui compile: 'restore
 correctionPending := false.
 self shouldRestore ifFalse: [ layoutVersion := nil. ^ self ].
 self stopRefreshing.
 recordCache := nil. recordKey := nil.
 self isOpen ifFalse: [ layoutVersion := nil. ^ self show ].
 "Native rendering handles and event callbacks must be recreated after image restore."
 self build.
 self startRefreshing.
 self defer: [ self tab ifNotNil: [ :model | self configureTab: model in: self hostWorld ] ].
 ^ self'.
ui compile: 'saveRuntime
 errorText := ''正在保存…''. self refresh.
 [ [ LMExecution checkpoint.
   self defer: [ errorText := ''已保存''. self refresh ]
  ] on: Error do: [ :error | self defer: [ errorText := error messageText. self refresh ] ]
 ] fork'.
ui compile: 'showCodexSettings
 | host options |
 (activityPane userData includesKey: #codexSettings) ifTrue: [ ^ self ].
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [
  status text: ''Codex 配置正在加载…''. ^ self ].
 options := [ host settingsForClient: LoomCodex clientKey ]
  on: Error do: [ :error | status text: error messageText. ^ self ].
 LMCodexSettingsPanel open: options in: activityPane title: nil
  save: [ :configuration | LoomCodex configure: configuration ]'.
ui compile: 'renderCodexSettings: options in: panel close: close
 ^ (LMCodexSettingsPanel new initializeIn: activityPane title: nil
  save: [ :configuration | LoomCodex configure: configuration ]) render: options in: panel close: close'.
ui compile: 'runCodexSetting: operation notice: notice completed: message transient: transient
 | data |
 data := activityPane userData.
 (data at: #codexSettingPending ifAbsent: [ false ]) ifTrue: [ ^ self ].
 data at: #codexSettingPending put: true.
 self codexSettingNotice: ''等待执行…'' in: notice.
 [ | statusText |
  statusText := [ operation value. message ] on: Error do: [ :error | error messageText ].
  self defer: [
   data removeKey: #codexSettingPending ifAbsent: [ ]. self codexSettingNotice: statusText in: notice.
   (transient and: [ statusText notEmpty ]) ifTrue: [ notice enqueueTask: (BlDelayedTaskAction new delay: 3500 milliSeconds;
    action: [ notice text asString = statusText ifTrue: [ self codexSettingNotice: '''' in: notice ] ]; yourself) ] ]
 ] fork'.
ui compile: 'codexSettingNotice: text in: notice
 notice text: text.
 notice parent ifNotNil: [ :parent |
  parent userData at: #codexUsageLabels ifPresent: [ :labels |
   labels do: [ :label | label visibility: (text isEmpty ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]) ] ] ]'.
ui compile: 'renderDraftAttachments
 | data width total gap limit moreWidth visible used chipWidth name row hidden expanded more |
 data := attachmentDraftPane userData.
 attachmentDraftPane removeChildren.
 draftAttachments ifEmpty: [
  attachmentDraftPane visibility: BlVisibility gone.
  data removeKey: #expanded ifAbsent: [ ].
  ^ self ].
 attachmentDraftPane visibility: BlVisibility visible.
 width := data at: #width ifAbsent: [ 260 ].
 total := draftAttachments size.
 gap := 6.
 moreWidth := (LMChatStyle measureLabel: ''+'', total asString size: 13) ceiling + 18.
 limit := 232 min: width.
 total > 1 ifTrue: [ limit := limit min: (width - moreWidth - gap) ].
 visible := OrderedCollection new.
 used := 0.
 [ visible size < total and: [ limit >= 74 and: [
   name := (draftAttachments at: visible size + 1) asFileReference basename.
   chipWidth := ((LMChatStyle measureLabel: name size: 13) ceiling + 54) min: limit.
   used + chipWidth <= width ] ] ] whileTrue: [
  visible add: chipWidth.
  used := used + chipWidth + gap ].
 visible size < total ifTrue: [
  [ visible notEmpty and: [ used + moreWidth > width ] ] whileTrue: [
   used := used - visible removeLast - gap ] ].
 row := BrHorizontalPane new id: #loomDraftAttachmentRow; hMatchParent; vExact: 26; alignCenterLeft; yourself.
 row layout cellSpacing: 0.
 visible withIndexDo: [ :eachWidth :index |
  | chip |
  chip := self draftAttachment: (draftAttachments at: index) width: eachWidth.
  index > 1 ifTrue: [ chip margin: (BlInsets left: gap) ].
  row addChild: chip ].
 attachmentDraftPane addChild: row.
 hidden := total - visible size.
 hidden = 0 ifTrue: [ data removeKey: #expanded ifAbsent: [ ]. ^ self ].
 expanded := data at: #expanded ifAbsent: [ false ].
 more := LMChatStyle button: ''+'', hidden asString action: [
  data at: #expanded put: expanded not.
  self renderDraftAttachments.
  (attachmentDraftPane childNamed: #loomDraftAttachmentMore) requestFocus ]
  foreground: (Color gray: 0.24) background: (Color gray: 0.95).
 more id: #loomDraftAttachmentMore; hExact: (moreWidth min: width); vExact: 26;
  geometry: (BlRoundedRectangleGeometry cornerRadius: 5);
  addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
   self label: (expanded ifTrue: [ ''收起附件'' ] ifFalse: [ ''查看其余附件'' ]) size: 12 ]).
 visible ifNotEmpty: [ more margin: (BlInsets left: gap) ].
 row addChild: more.
 expanded ifTrue: [
  attachmentDraftPane addChild: (self draftAttachmentList: (draftAttachments allButFirst: visible size) width: width) ]'.
ui compile: 'draftAttachment: path width: width
 | chip file name caption icon label remove |
 file := path asFileReference.
 name := file basename.
 caption := self draftAttachmentName: name at: width - 54.
 chip := BrHorizontalPane new hExact: width; vExact: 26; alignCenterLeft;
  padding: (BlInsets left: 8 right: 3); yourself.
 chip addAptitude: LMChatStyle attachmentSurfaceAptitude.
 icon := LMChatStyle attachmentIconForImage: (LMConversationStore isImageExtension: file extension) size: 14.
 icon margin: (BlInsets right: 6).
 label := (self label: caption size: 13) hMatchParent; yourself.
 caption = name ifFalse: [
  label addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [ self label: name size: 12 ]) ].
 remove := (LMChatStyle iconElementButton: (LMIcons iconNamed: ''x'' size: 12 color: (Color gray: 0.46))
   title: ''移除附件'' action: [
    composerBusy = true ifFalse: [
     draftAttachments remove: path ifAbsent: [ ].
     self discardClipboardDraft: path.
     self renderDraftAttachments.
     input requestFocus ] ]) hExact: 22; vExact: 22; yourself.
 chip addChildren: { icon. label. remove }.
 ^ chip'.
ui compile: 'draftAttachmentName: name at: width
 | dot extension extensionWidth |
 (LMChatStyle measureLabel: name size: 13) <= width ifTrue: [ ^ name ].
 dot := name lastIndexOf: $..
 (dot <= 1 or: [ dot = name size ]) ifTrue: [ ^ LMChatStyle ellipsize: name at: width size: 13 ].
 extension := name allButFirst: dot - 1.
 extensionWidth := (LMChatStyle measureLabel: extension size: 13) ceiling.
 ((LMChatStyle measureLabel: ''…'' size: 13) + extensionWidth) > width ifTrue: [
  ^ LMChatStyle ellipsize: name at: width size: 13 ].
 ^ (LMChatStyle ellipsize: (name first: dot - 1) at: width - extensionWidth size: 13), extension'.
ui compile: 'draftAttachmentList: paths width: width
 ^ BrSimpleList new id: #loomDraftAttachmentList; hMatchParent; vExact: (paths size min: 4) * 29;
  itemStencil: [ BrHorizontalPane new hMatchParent; vExact: 29; alignCenterLeft; yourself ];
  itemDataBinder: [ :row :path :index |
   row removeChildren; addChild: (self draftAttachment: path width: (width - 12 max: 74)) ];
  items: paths; yourself'.
ui compile: 'pickAttachments
 self loadDraftAttachmentsFrom: [ LoomConversation storage: ''pick'' ]'.
ui compile: 'pasteAttachments
 | request image |
 request := LMPlatformTools clipboardAttachmentRequest.
 request ifNil: [ ^ false ].
 composerBusy = true ifTrue: [ ^ true ].
 image := self clipboardDraftDirectory / UUID new asString / ''剪贴板图片.png''.
 self loadDraftAttachmentsFrom: [
  [ LMPlatformTools readClipboardAttachments: request imageAt: image ]
   on: Error do: [ :error | self discardClipboardDraft: image. error pass ] ].
 ^ true'.
ui compile: 'clipboardDraftDirectory
 ^ LoomConversation directory / ''clipboard-drafts'''.
ui compile: 'discardClipboardDraft: path
 | file folder |
 file := path asFileReference.
 folder := file parent.
 (file basename = ''剪贴板图片.png'' and: [ folder parent = self clipboardDraftDirectory ]) ifTrue: [
  [ file ensureDelete.
    folder exists ifTrue: [ folder ensureDelete ] ] on: Error do: [ :ignored | nil ] ]'.
ui compile: 'loadDraftAttachmentsFrom: source
 composerBusy = true ifTrue: [ ^ self ].
 composerBusy := true.
 self updateSendAvailability.
 [ | files notice |
   [ files := source value ] on: Error do: [ :error | notice := error messageText ].
   (BlParallelUniverse forHost: BlWinitHost) defer: [
    composerBusy := false.
    files ifNotNil: [
     files do: [ :path | (draftAttachments includes: path) ifFalse: [ draftAttachments add: path ] ].
     self renderDraftAttachments ].
    self isOpen ifTrue: [ input requestFocus ].
    self voiceNotice: notice.
    self updateSendAvailability ]
 ] fork'.
ui compile: 'sendMessage
 | text files priority |
 self canSendText ifFalse: [ ^ self ].
 text := input text asString.
 files := draftAttachments asArray.
 (text trimBoth isEmpty and: [ files isEmpty ]) ifTrue: [ ^ self ].
 priority := self prioritySend.
 composerBusy := true.
 self updateSendAvailability.
 [ [ LoomConversation submit: text files: files priority: priority.
    self defer: [
     composerBusy := false.
     input text asString = text ifTrue: [ input text: '''' ].
     draftAttachments removeAll.
     files do: [ :path | self discardClipboardDraft: path ].
     self renderDraftAttachments.
     self voiceNotice: nil.
     self resizeComposer.
     self resetPrioritySend ]
   ] on: Error do: [ :error | | notice |
    notice := error messageText.
    self defer: [ composerBusy := false. self voiceNotice: notice. self updateSendAvailability ] ]
 ] fork'.
ui compile: 'voiceNotice: text
 errorText := text.
 self refresh'.
ui compile: 'toggleRecordingPlayback: audioId
 voicePlaybackPending = true ifTrue: [ ^ self ].
 voicePlaybackPending := true.
 [ [ [ | playing action receipt |
    playing := (LMVoice index at: ''playingId'' ifAbsent: [ nil ]) = audioId.
    action := playing ifTrue: [ ''stop-playback'' ] ifFalse: [ ''play'' ].
    receipt := LMVoice await: (LMVoice request: action options: (Dictionary new at: ''audioId'' put: audioId; yourself)).
    (receipt at: ''ok'') ifFalse: [ self error: (receipt at: ''error'') ].
    self defer: [ self voiceNotice: nil ]
   ] on: Error do: [ :error | | notice |
    notice := error messageText. self defer: [ self voiceNotice: notice ] ]
 ] ensure: [ voicePlaybackPending := false ] ] fork'.
ui compile: 'shouldRestore
 ^ self isOpen or: [ layoutVersion ~= 13 and: [ space notNil and: [ space isOpened ] ] ]'.
ui compile: 'show
 | world model |
 self stopRefreshing.
 (space notNil and: [ space isOpened ]) ifTrue: [
  (BlParallelUniverse forHost: space host class) closeSpaceSynchronously: space ].
 (layoutVersion ~= 13 or: [ voiceComposer isNil or: [ voiceComposer isClosed ] ]) ifTrue: [ self build ].
 world := self hostWorld ifNil: [
  GtWorld allOpenWorlds detect: [ :each | each host isKindOf: BlWinitHost ]
   ifNone: [ self error: ''请先打开 GT 主界面'' ] ].
 self hostWorld ifNil: [ world showSpace: space ].
 model := self tab.
 model select.
 world requestNextPulse; toFront.
 self startRefreshing.
 self defer: [
  self configureTab: model in: world.
  followOutput ifTrue: [ self followLatest ] ].
 ^ self'.
ui compile: 'space ^ self hostWorld ifNil: [ space ]'.
ui compile: 'startRefreshing
 | generation |
 self stopRefreshing.
 generation := refreshGeneration.
 refreshQueued := false.
 poller := [
  [ self isOpen ] whileTrue: [
   refreshQueued ifFalse: [
    [ | payload |
     payload := self collectUpdate.
     refreshQueued := true.
     self defer: [
      refreshGeneration = generation ifTrue: [
       [ self applyUpdate: payload ] ensure: [ refreshQueued := false ] ] ]
    ] on: Error do: [ :error |
     self defer: [ status text: ''活动读取失败：'', error messageText ].
     refreshQueued := false ] ].
   (Delay forMilliseconds: 150) wait ]
 ] fork.
 poller name: ''Loom conversation event reader'''.
ui compile: 'stopRefreshing
 refreshGeneration := (refreshGeneration ifNil: [ 0 ]) + 1.
 poller ifNotNil: [ poller terminate. poller := nil ]'.
ui compile: 'syncList: list collection: collection with: values
 | oldCount common sameIdentity source changed |
 oldCount := collection size. common := oldCount min: values size.
 sameIdentity := (1 to: common) allSatisfy: [ :index |
  ((collection at: index) at: ''id'') = ((values at: index) at: ''id'') ].
 sameIdentity ifFalse: [
  collection removeAll; addAll: values.
  list items: collection. ^ true ].
 source := (list childNamed: #scrollable) dataSource.
 changed := false.
 1 to: common do: [ :index |
  (collection at: index) = (values at: index) ifFalse: [
   collection at: index put: (values at: index).
   source notifyItemsChanged: (index to: index). changed := true ] ].
 values size > oldCount ifTrue: [
  oldCount + 1 to: values size do: [ :index | collection add: (values at: index) ].
  source notifyItemsInserted: (oldCount + 1 to: values size). changed := true ].
 values size < oldCount ifTrue: [
  [ collection size > values size ] whileTrue: [ collection removeLast ].
  source notifyItemsRemoved: (values size + 1 to: oldCount). changed := true ].
 ^ changed'.
ui compile: 'tab
 | world |
 world := self hostWorld.
 ^ world ifNotNil: [ world tabGroup tabs detect: [ :each | each model == space ] ifNone: [ nil ] ]'.
ui compile: 'toggleActivityPane
 activityHidden := activityPane visibility class = BlVisibility visible class.
 self updateResponsiveGeometry'.
ui compile: 'transcriptFor: records
 ^ String streamContents: [ :out |
  records do: [ :message | | reply partial |
   out nextPutAll: ''你''; cr; nextPutAll: (message at: ''text''); cr; cr.
   (message at: ''audioId'' ifAbsent: [ nil ]) ifNotNil: [ :audioId |
    | job |
    job := LMVoice job: audioId.
    out nextPutAll: ''[音频消息]''; cr.
    job ifNotNil: [ out nextPutAll: (LMVoice label: job); cr;
     nextPutAll: (job at: ''transcript'' ifAbsent: [ job at: ''error'' ifAbsent: [ '''' ] ]); cr ].
    out cr ].
   reply := message at: ''reply'' ifAbsent: [ nil ].
   reply
    ifNotNil: [
     out nextPutAll: ((reply at: ''ok'') ifTrue: [ ''Loom'' ] ifFalse: [ ''错误'' ]);
      cr; nextPutAll: (reply at: ''text''); cr; cr ]
    ifNil: [
     partial := lastPayload ifNil: [ '''' ] ifNotNil: [
      ((lastPayload at: ''messages'') detect: [ :entry | (entry at: ''id'') = ((message at: ''id''), ''-assistant'') ]
       ifNone: [ Dictionary new ]) at: ''text'' ifAbsent: [ '''' ] ].
     out nextPutAll: ''Loom''; cr; nextPutAll: partial.
     "Keep the in-flight answer append-only." ] ] ]'.
ui compile: 'updateEditor: editor previous: previous text: text
 | firstIndex |
 text = previous ifTrue: [ ^ previous ].
 followOutput ifFalse: [
  editor firstVisibleSegment ifNotNil: [ :segment | firstIndex := segment index ] ].
 (previous notNil and: [ previous notEmpty and: [ text beginsWith: previous ] ])
  ifTrue: [
   editor editor inserter withoutSelectionDelete; withoutCursorUpdate; withoutSelectionUpdate;
    atEnd; string: (text allButFirst: previous size); insert ]
  ifFalse: [ editor text: text ].
 followOutput
  ifTrue: [ editor scrollToLast ]
  ifFalse: [ firstIndex ifNotNil: [
   editor scrollToPosition: ((firstIndex min: editor editor text lineCount) max: 1) ] ].
 ^ text'.
ui compile: 'updateActivityEmpty
 | empty message visibility |
 empty := activity userData at: #emptyLabel.
 message := (lastPayload at: ''processing'') ifTrue: [ ''等待活动…'' ] ifFalse: [ ''暂无活动'' ].
 empty text asString = message ifFalse: [ empty text: message ].
 visibility := activityItems isEmpty ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ].
 empty visibility class = visibility class ifFalse: [ empty visibility: visibility ]'.
ui compile: 'updateFollowAfterScroll: delta
 | viewport |
 delta y isZero ifTrue: [ ^ self ].
 viewport := history childNamed: #scrollable.
 followOutput := viewport canScrollDown not.
 followOutput ifTrue: [ history userData at: #newContent put: false ].
 self updateFollowButton'.
ui compile: 'updateFollowButton
 | newContent |
 followButton ifNil: [ ^ self ].
 newContent := history userData at: #newContent ifAbsent: [ false ].
 followButton visibility: ((followOutput not and: [ newContent ]) ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ])'.
ui compile: 'maximumActivityWidthFor: width
 ^ width > 800 ifTrue: [ 820 min: width - 360 ] ifFalse: [ 820 ]'.
ui compile: 'resizeActivityTo: width
 bodyPane width <= 800 ifTrue: [ ^ self ].
 activityWidth := (width max: 290) min: (self maximumActivityWidthFor: bodyPane width).
 self updateResponsiveGeometry'.
ui compile: 'updateResponsiveGeometry
 | width narrow visible desired inset margin |
 (bodyPane isNil or: [ activityPane isNil or: [ splitterElement isNil ] ]) ifTrue: [ ^ self ].
 width := bodyPane width.
 narrow := width > 0 and: [ width <= 800 ].
 visible := activityHidden ifNil: [ narrow not ] ifNotNil: [ activityHidden not ].
 desired := narrow
  ifTrue: [ 380 min: width * 0.91 ]
  ifFalse: [ (activityWidth ifNil: [ self defaultActivityWidthFor: width ]) min: (self maximumActivityWidthFor: width) ].
 inset := (visible and: [ narrow not ]) ifTrue: [ desired + 4 ] ifFalse: [ 0 ].
 margin := BlInsets right: inset.
 conversationPane margin = margin ifFalse: [ conversationPane margin: margin ].
 (activityPane width - desired) abs > 0.5 ifTrue: [ activityPane hExact: desired ].
 activityPane visibility: (visible ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]).
 splitterElement visibility: ((visible and: [ narrow not ]) ifTrue: [ BlVisibility visible ] ifFalse: [ BlVisibility gone ]).
 margin := BlInsets right: (desired - 4 max: 0).
 splitterElement margin = margin ifFalse: [ splitterElement margin: margin ]'.
ui compile: 'viewportWidth
 bodyPane ifNil: [ ^ nil ].
 ^ bodyPane width > 0 ifTrue: [ bodyPane width ] ifFalse: [ nil ]'.
ui class compile: 'featureVersion ^ 29'.
ui class compile: 'openConversation
 | view |
 (Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ]) ifFalse: [ self error: ''请使用桌面织境入口打开界面'' ].
 view := Smalltalk globals at: #LoomConversationWindow ifAbsent: [ nil ].
 view ifNil: [ view := self new. Smalltalk globals at: #LoomConversationWindow put: view ].
 ^ view show'.
ui := (Object << #LMConversationUI slots: slots; package: 'Loom-Interface') install.
"Use the native chat position and icon for Loom; do not expose a second chat."
GtWorldElement compile: 'gtWorldChatRegistryActionFor: anAction
 <gtWorldAction>
 ^ anAction noAction'.
GtWorldElement compile: 'loomConversationActionFor: anAction
 <gtWorldAction>
 ^ anAction explicit priority: 35; stencil: [
  BrButton new
   id: #loomConversationEntry;
   aptitude: BrGlamorousButtonWithIconAptitude - BrGlamorousButtonExteriorAptitude - BrGlamorousButtonWithLabelTooltipAptitude2;
   icon: BrGlamorousVectorIcons emphasizedChat;
   label: (''打开对话'' asRopedText fontName: ''Microsoft YaHei UI'');
   addAptitude: (BrGlamorousWithExplicitTooltipAptitude new content: [
    BrLabel new
     aptitude: (BrGlamorousLabelAptitude new fontName: ''Microsoft YaHei UI''; yourself);
     text: ''打开对话''; padding: (BlInsets all: 5); yourself ]);
   action: [ LoomConversation open ]; yourself ]'.
'GT native Markdown conversation installed'
