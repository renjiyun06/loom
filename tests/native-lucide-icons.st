"Check the bundled catalog after changing Lucide or the Bloc conversion."
| icons files failures result |
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'icons.st') contents.
icons := Smalltalk globals at: #LMIcons.
files := icons assetDirectory files select: [ :file | file extension = 'svg' ].
failures := OrderedCollection new.
files do: [ :file |
 [ | icon |
  icon := icons iconNamed: file basenameWithoutExtension.
  icon contentElement children ifEmpty: [ self error: 'Empty icon' ]
 ] on: Error do: [ :error | failures add: { file basename. error messageText } ] ].
result := Dictionary new
 at: 'total' put: files size;
 at: 'ok' put: (files notEmpty and: [ failures isEmpty ]);
 at: 'failures' put: failures asArray;
 yourself.
(ExperimentRoot / 'tests' / 'results' / 'conversation-prototype' / 'lucide-library-validation.json')
 ensureCreateFile; writeStreamDo: [ :out | out nextPutAll: (STONJSON toString: result); truncate: out position ].
result
