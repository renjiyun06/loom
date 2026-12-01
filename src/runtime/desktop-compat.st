"Local Windows rendering adaptation; keep the downloaded distribution intact."
| textRunRenderer |
textRunRenderer := (SkiaTextPainter >> #fillTextRun:withColor:strokeColor:) sourceCode.
(textRunRenderer includesSubstring: 'aTextRun glyphs isEmpty') ifFalse: [
 SkiaTextPainter compile: textRunRenderer lines first , String cr ,
  ' aTextRun glyphs isEmpty ifTrue: [ ^ self ].' , String cr ,
  (String cr join: textRunRenderer lines allButFirst) ].
"Earlier Loom images disabled the built-in GT chat action when replacing it with their own."
(GtWorldElement compiledMethodAt: #gtWorldChatRegistryActionFor: ifAbsent: [ nil ]) ifNotNil: [ :method |
 (method sourceCode trimBoth endsWith: '^ anAction noAction') ifTrue: [
  GtWorldElement compile: 'gtWorldChatRegistryActionFor: anAction
 <gtWorldAction>
 (GtLConnectionRegistry instance hasConnectableDefaultConnection or: [ self llmChatRegistry hasChats ])
  ifFalse: [ ^ anAction empty ].
 ^ anAction explicit priority: 35; stencil: [ self newChatRegistryDropdown ]' ] ].
BlSpartaD3DCompositorSpaceRenderer compile: 'createCompositor: aSurface
 ^ SkiaCompositorPlatform forD3D: aSurface windowHWND extent: aSurface extent'.
"A restored native shutdown prompt can precede the tabs in the world."
GtWorld compile: 'tabGroup
 ^ worldElement childNamed: #''gt-world--tabs'''.
'Loom desktop renderer installed'
