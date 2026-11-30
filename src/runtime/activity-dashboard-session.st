"Project effective settings and usage for the native activity cards."
| projection |
projection := (Object << #LMActivityDashboardSession slots: #(); package: 'Loom-Interface') install.
projection class compile: 'descriptorsFor: host
 ^ host activityDashboardDescriptors'.
projection class compile: 'weeklyRemainingFor: usage
 | weekly used |
 usage ifNil: [ ^ nil ].
 weekly := (usage snapshotFor: nil) at: ''weekly'' ifAbsent: [ nil ].
 used := weekly ifNotNil: [ weekly at: ''usedPercent'' ifAbsent: [ nil ] ].
 ^ used isNumber ifTrue: [ (((100 - used) max: 0) min: 100) rounded ]'.
projection class compile: 'descriptorFrom: record settings: settings usage: usage weeklyRemaining: weekly
 | boundThread observedThread call current context modelId modelLabel |
 boundThread := record at: ''threadId'' ifAbsent: [ nil ].
 call := record at: ''call'' ifAbsent: [ nil ].
 observedThread := (call ifNotNil: [ call at: ''threadId'' ifAbsent: [ nil ] ]) ifNil: [ boundThread ].
 current := settings currentForThread: observedThread.
 modelId := current at: ''model'' ifAbsent: [ nil ].
 modelLabel := modelId ifNotNil: [
  ((settings optionsWithCurrent: current) at: ''models'')
   detect: [ :entry | (entry at: ''id'') = modelId ]
   ifFound: [ :entry | ((entry at: ''label'' ifAbsent: [ nil ]) ifNil: [ '''' ]) ifEmpty: [ modelId ] ]
   ifNone: [ modelId ] ].
 context := (usage ifNotNil: [ usage threadSnapshot: observedThread ]) ifNil: [ Dictionary new ].
 ^ Dictionary new
  at: ''id'' put: (record at: ''id'');
  at: ''description'' put: (record at: ''description'' ifAbsent: [ nil ]);
  at: ''runState'' put: (record at: ''runState'');
  at: ''clientKey'' put: (record at: ''clientKey'');
  at: ''threadId'' put: boundThread;
  at: ''model'' put: modelId;
  at: ''modelLabel'' put: modelLabel;
  at: ''effort'' put: (current at: ''effort'' ifAbsent: [ nil ]);
  at: ''fast'' put: (current at: ''fast'' ifAbsent: [ nil ]);
  at: ''contextUsed'' put: (context at: ''recent'' ifAbsent: [ nil ]);
  at: ''contextWindow'' put: (context at: ''window'' ifAbsent: [ nil ]);
  at: ''weeklyRemainingPercent'' put: weekly;
  at: ''weeklyScope'' put: ''account'';
  yourself'.
LMNativeCodexHost compile: 'activityDashboardDescriptors
 | usage weekly pending |
 usage := transport usage.
 weekly := LMActivityDashboardSession weeklyRemainingFor: usage.
 pending := self pendingCalls.
 ^ registry sessions collect: [ :session |
  LMActivityDashboardSession descriptorFrom: (self runningStateFor: session pending: pending)
   settings: settings usage: usage weeklyRemaining: weekly ]'.
'Loom activity dashboard session projection installed'
