"Project context kept in the Loom image."
| project registry |
project := (Object << #LMProject
 slots: #(id name rootDirectory guide sessionIds);
 package: 'Loom-Application') install.
project comment: 'A project has a stable identifier, a display name and an absolute working directory. The optional guide points to a document with project instructions. Session IDs refer to Loom sessions across changes of their underlying Codex threads.'.
project class compile: 'id: projectId name: projectName rootDirectory: directory guide: instructions sessionIds: sessions
 ^ self new initializeId: projectId name: projectName rootDirectory: directory guide: instructions sessionIds: sessions'.
project compile: 'initializeId: projectId name: projectName rootDirectory: directory guide: instructions sessionIds: sessions
 ((projectId isString or: [ projectId isSymbol ]) and: [ projectId asString trimBoth isNotEmpty ])
  ifFalse: [ self error: ''项目 ID 必须为非空文字'' ].
 (projectName isString and: [ projectName trimBoth isNotEmpty ])
  ifFalse: [ self error: ''项目名称必须为非空文字'' ].
 id := projectId asString trimBoth copy.
 name := projectName trimBoth copy.
 rootDirectory := directory asFileReference asAbsolute.
 guide := instructions ifNotNil: [ | reference |
  reference := instructions asFileReference.
  reference isAbsolute ifTrue: [ reference ] ifFalse: [ rootDirectory resolve: reference path ] ].
 sessionIds := (sessions ifNil: [ #() ]) asArray collect: [ :identifier |
  (LoomSessions normalizedId: identifier) copy ].
 ^ self'.
project compile: 'id ^ id copy'.
project compile: 'name ^ name copy'.
project compile: 'rootDirectory ^ rootDirectory'.
project compile: 'guide ^ guide'.
project compile: 'sessionIds ^ sessionIds collect: #copy'.

registry := (Object << #LMProjectRegistry slots: #(projects mutex); package: 'Loom-Application') install.
registry comment: 'The project registry is retained by the LoomProjects global and saved with the working image. It indexes project objects by project ID and resolves their associations by stable Loom session ID.'.
registry compile: 'initialize
 super initialize.
 projects := Dictionary new.
 mutex := Mutex new'.
registry compile: 'register: project
 "Register the project under its ID, replacing a previous registration with the same ID."
 (project isKindOf: LMProject) ifFalse: [ self error: ''请传入 LMProject 项目对象'' ].
 ^ mutex critical: [ projects at: project id put: project ]'.
registry compile: 'projectAt: identifier
 ^ mutex critical: [ projects at: identifier asString trimBoth ifAbsent: [ nil ] ]'.
registry compile: 'list
 ^ (mutex critical: [ projects values asArray ]) sorted: [ :left :right | left id < right id ]'.
registry compile: 'projectsForSession: identifier
 | sessionId |
 sessionId := LoomSessions normalizedId: identifier.
 ^ self list select: [ :each | each sessionIds includes: sessionId ]'.

Smalltalk globals at: #LoomProjects ifAbsentPut: [ registry new ].
'Loom project registry installed'
