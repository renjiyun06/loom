"Temporary GT diagnostic editor."
Smalltalk globals at: #LoomImeBefore put: (Dictionary new
 at: 'thread' put: LoomCodex threadId;
 at: 'messages' put: LoomConversation records size; yourself).
(BlParallelUniverse forHost: BlWinitHost) defer: [
 | testSpace editor |
 testSpace := BlSpace new title: '输入检查'.
 editor := BrEditor new aptitude: BrGlamorousEditorAptitude new; beEditable; matchParent; text: '中文ABC'; yourself.
 testSpace root addChild: editor.
 Smalltalk globals at: #LoomImeTestSpace put: testSpace.
 Smalltalk globals at: #LoomImeTestEditor put: editor.
 (GtWorld allOpenWorlds detect: [ :world | world host isKindOf: BlWinitHost ]) showSpace: testSpace ].
true
