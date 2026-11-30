"Native settings editor shared by the conversation and session activity cards."
| editor |
editor := (Object << #LMCodexSettingsPanel slots: #(surface title saveAction saving); package: 'Loom-Interface') install.
editor class compile: 'open: options in: surface title: title save: action
 ^ (self new initializeIn: surface title: title save: action) open: options'.
editor compile: 'initializeIn: element title: caption save: action
 surface := element. title := caption. saveAction := action. saving := false.
 ^ self'.
editor compile: 'open: options
 | overlay panel close |
 (surface userData includesKey: #codexSettings) ifTrue: [ ^ self ].
 overlay := BlElement new id: #loomCodexSettingsOverlay; layout: BlFrameLayout new;
  background: (Color black alpha: 0.18);
  constraintsDo: [ :c | c horizontal matchParent. c vertical matchParent ]; yourself.
 panel := BrVerticalPane new vFitContent;
  hExact: ((366 min: surface width - 20) max: 0);
  padding: (BlInsets all: 16); background: Color white;
  border: (BlBorder paint: (Color gray: 0.88) width: 1);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 8);
  constraintsDo: [ :c | c frame horizontal alignCenter. c frame vertical alignCenter ]; yourself.
 panel layout cellSpacing: 9.
 overlay addEventHandlerOn: BlElementExtentChangedEvent do: [ :event |
  panel hExact: ((366 min: overlay width - 20) max: 0) ].
 close := [ overlay removeFromParent. surface userData removeKey: #codexSettings ifAbsent: [ ] ].
 overlay addEventHandlerOn: BlClickEvent do: [ :event | event target == overlay ifTrue: [ close value ] ].
 overlay addShortcut: (BlShortcutWithAction new combination: BlKeyCombination escape;
  action: [ close value ]; yourself).
 self render: (options copy at: ''current'' put: (options at: ''current'') copy; yourself) in: panel close: close.
 overlay addChild: panel. surface addChild: overlay.
 surface userData at: #codexSettings put: overlay'.
editor compile: 'render: options in: panel close: close
 | values models model threadId editable heading modelField effortField fastSwitch notice footer save redraw openField toggle modelLabel effortLabel caption |
 panel removeChildren.
 panel userData at: #configurationDraft put: options.
 values := options at: ''current''.
 models := options at: ''models''.
 threadId := options at: ''threadId''.
 editable := threadId notNil.
 model := models detect: [ :entry | (entry at: ''id'') = (values at: ''model'') ].
 redraw := [ self render: options in: panel close: close ].
 openField := panel userData at: #openSettingsMenu ifAbsent: [ nil ].
 toggle := [ :field |
  saving ifFalse: [
   panel userData at: #openSettingsMenu put: (openField = field ifTrue: [ nil ] ifFalse: [ field ]).
   redraw value ] ].
 heading := BrHorizontalPane new hMatchParent; vFitContent; alignCenterLeft; yourself.
 caption := title ifNil: [ editable ifTrue: [ ''当前 Codex 会话设置'' ] ifFalse: [ ''新 Codex 会话默认设置'' ] ].
 heading addChild: ((LMChatStyle label: (caption asRopedText bold; yourself) size: 15) hMatchParent; yourself).
 heading addChild: (LMChatStyle replyAction: #closeSettings icon: ''x'' action: close).
 panel addChild: heading.
 modelLabel := [ :entry | entry at: ''label'' ].
 modelField := self settingsTrigger: (modelLabel value: model) expanded: openField = #model
  action: [ toggle value: #model ].
 modelField id: #codexModelOptions; enabled: editable.
 panel addChild: (self settingsRow: ''模型'' control: modelField).
 openField = #model ifTrue: [
  panel addChild: (self settingsMenu: models selected: model label: modelLabel change: [ :entry |
   values at: ''model'' put: (entry at: ''id'').
   ((entry at: ''efforts'') includes: (values at: ''effort'')) ifFalse: [
    values at: ''effort'' put: (entry at: ''defaultEffort'') ].
   (entry at: ''fast'') ifFalse: [ values at: ''fast'' put: false ]. toggle value: #model ]) ].
 effortLabel := [ :effort | effort capitalized ].
 effortField := self settingsTrigger: (effortLabel value: (values at: ''effort'')) expanded: openField = #effort
  action: [ toggle value: #effort ].
 effortField id: #codexEffortOptions; enabled: editable.
 panel addChild: (self settingsRow: ''思考强度'' control: effortField).
 openField = #effort ifTrue: [
  panel addChild: (self settingsMenu: (model at: ''efforts'') selected: (values at: ''effort'')
   label: effortLabel change: [ :effort | values at: ''effort'' put: effort. toggle value: #effort ]) ].
 fastSwitch := self settingsSwitch: (values at: ''fast'') action: [
  saving ifFalse: [ values at: ''fast'' put: (values at: ''fast'') not. redraw value ] ].
 fastSwitch id: #codexFast; enabled: (editable and: [ model at: ''fast'' ]).
 panel addChild: (self settingsRow: ''Fast'' control: fastSwitch).
 notice := LMChatStyle label: (editable
  ifTrue: [ ''仅对当前 Codex 会话生效。'' ]
  ifFalse: [ ''首轮结束后可调整当前会话设置。'' ]) size: 12.
 panel addChild: notice.
 footer := BrHorizontalPane new hMatchParent; vFitContent; alignCenterLeft; yourself.
 footer layout cellSpacing: 8.
 footer addChild: (BrHorizontalPane new hMatchParent; vExact: 1; yourself).
 save := LMChatStyle button: ''保存设置'' action: [
  self save: (values copy at: ''threadId'' put: threadId; yourself) notice: notice ].
 save id: #codexSave; enabled: editable.
 footer addChild: save. panel addChild: footer'.
editor compile: 'settingsRow: caption control: control
 | row |
 row := BrHorizontalPane new hMatchParent; vExact: 32; alignCenterLeft; yourself.
 row addChildren: { (LMChatStyle label: caption size: 13) hExact: 84; yourself. control }.
 ^ row'.
editor compile: 'settingsTrigger: caption expanded: expanded action: action
 | button label |
 label := (LMChatStyle label: caption size: 13) hMatchParent; yourself.
 button := BrButton new aptitude: BrGlamorousButtonLayoutAptitude new;
  hMatchParent; vExact: 30; alignCenterLeft; beFocusable;
  padding: (BlInsets left: 9 right: 8);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 5);
  border: (BlBorder paint: (Color gray: 0.86) width: 1); action: action; yourself.
 button addAptitude: (BrStyleCommonAptitude new
  default: [ :style | style background: Color white ];
  hovered: [ :style | style background: (Color gray: 0.96) ]).
 button addChildren: { label. LMIcons iconNamed: (expanded ifTrue: [ ''chevron-up'' ] ifFalse: [ ''chevron-down'' ]) size: 14 color: (Color gray: 0.48) }.
 ^ button'.
editor compile: 'settingsMenu: values selected: selected label: label change: change
 | menu viewport row maximum |
 menu := BrVerticalPane new hMatchParent; vFitContent; padding: (BlInsets all: 4); yourself.
 values do: [ :value | | option |
  option := LMChatStyle button: (label value: value) action: [ saving ifFalse: [ change value: value ] ]
   foreground: (Color gray: 0.2) background: (value = selected ifTrue: [ Color gray: 0.92 ] ifFalse: [ Color white ]).
  option hMatchParent; alignCenterLeft; geometry: (BlRoundedRectangleGeometry cornerRadius: 4).
  menu addChild: option ].
 maximum := (surface notNil and: [ surface height > 0 ]) ifTrue: [ (surface height - 290) max: 64 ] ifFalse: [ 184 ].
 viewport := BrScrollPane new id: #loomSettingsMenu;
  aptitude: BrScrollPaneAptitude new + BrGlamorousWithVerticalScrollbarAptitude new;
  hMatchParent; vExact: ((values size * 26 + 8) min: (184 min: maximum));
  geometry: (BlRoundedRectangleGeometry cornerRadius: 5);
  border: (BlBorder paint: (Color gray: 0.86) width: 1); content: menu; yourself.
 row := BrHorizontalPane new hMatchParent; vFitContent; yourself.
 row addChildren: { BrHorizontalPane new hExact: 84; vExact: 1; yourself. viewport }.
 ^ row'.
editor compile: 'settingsSwitch: isOn action: action
 | track knob |
 track := BrButton new layout: BlFrameLayout new; hExact: 34; vExact: 20; beFocusable;
  padding: (BlInsets left: 3 right: 3);
  geometry: (BlRoundedRectangleGeometry cornerRadius: 10);
  background: (isOn ifTrue: [ Color gray: 0.23 ] ifFalse: [ Color gray: 0.8 ]);
  action: action; yourself.
 knob := BlElement new size: 14 @ 14; background: Color white;
  geometry: (BlRoundedRectangleGeometry cornerRadius: 7);
  constraintsDo: [ :c | c frame vertical alignCenter. isOn ifTrue: [ c frame horizontal alignRight ] ifFalse: [ c frame horizontal alignLeft ] ]; yourself.
 track addChild: knob.
 ^ track'.
editor compile: 'save: configuration notice: notice
 saving ifTrue: [ ^ self ].
 saving := true.
 notice text: ''等待执行…''.
 [ | response |
  response := [ saveAction value: configuration. ''已保存，下次调用生效。'' ]
   on: Error do: [ :error | error messageText ].
  surface enqueueTask: (BlTaskAction new action: [ saving := false. notice text: response ]; yourself)
 ] fork'.
'Loom native Codex settings panel installed'
