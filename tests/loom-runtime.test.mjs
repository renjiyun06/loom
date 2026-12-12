import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {root,paths} from '../src/tools/paths.mjs';
import {evaluate} from '../src/tools/runtime-client.mjs';

test('semantic decisions stay callable outside the business program registry', async () => {
  const result = await evaluate(`{ LoomJev respondsTo: #decide:.
    (LoomBusinessPrograms at: 'jev') isNil.
    (LMWebConversation businessInventory at: 'programs') noneSatisfy: [ :p | (p at: 'id') = 'jev' ] }`, 'decisions-component');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value, [true, true, true]);
});

test('the live canvas follows registrations and updates in the business program registry', async () => {
  const id = 'canvas-contract-' + randomUUID();
  const result = await evaluate(`| id registered initial updated cards check |
    id := '${id}'.
    check := Dictionary new.
    [
      LoomBusinessPrograms register: id name: '测试程序' description: '用途一'
        receiver: #LoomJoke selector: #runIn: application: 'conversation-model' instructions: '说明一'.
      registered := LoomBusinessPrograms at: id.
      initial := (LMWebConversation businessInventory at: 'programs') detect: [ :p | (p at: 'id') = id ].
      check at: 'initial' put: { registered at: 'instructions'. initial at: 'name'.
        initial at: 'description'. initial at: 'phase' }.

      LoomBusinessPrograms register: id name: '修改后的程序' description: '用途二'
        receiver: #LoomJoke selector: #loomCanvasContractMissing: application: 'conversation-model' instructions: '说明二'.
      updated := LoomBusinessPrograms at: id.
      cards := LMWebConversation businessInventory at: 'programs'.
      check at: 'registeredIds' put: (LoomBusinessPrograms list collect: [ :p | p at: 'id' ]) asArray sorted.
      check at: 'canvasIds' put: (cards collect: [ :p | p at: 'id' ]) asArray sorted.
      check at: 'updatedEntry' put: { updated at: 'name'. updated at: 'description'. updated at: 'instructions'.
        (updated at: 'receiver') asString. (updated at: 'selector') asString. updated at: 'application' }.
      check at: 'updatedCards' put: ((cards select: [ :p | (p at: 'id') = id ]) collect: [ :p |
        { p at: 'name'. p at: 'description'. p at: 'phase' } ]) asArray
    ] ensure: [
      LoomBusinessPrograms remove: id ].
    check at: 'removed' put: { (LoomBusinessPrograms list noneSatisfy: [ :p | (p at: 'id') = id ]).
      ((LMWebConversation businessInventory at: 'programs') noneSatisfy: [ :p | (p at: 'id') = id ]) }.
    check`, 'canvas-catalogue');
  assert.equal(result.ok, true, JSON.stringify(result));
  const {initial, updatedEntry, updatedCards, registeredIds, canvasIds, removed} = result.value;
  assert.deepEqual(initial, ['说明一', '测试程序', '用途一', 'ready']);
  assert.deepEqual(updatedEntry, ['修改后的程序', '用途二', '说明二', 'LoomJoke', 'loomCanvasContractMissing:', 'conversation-model']);
  assert.deepEqual(updatedCards, [['修改后的程序', '用途二', 'unavailable']]);
  assert.deepEqual(canvasIds, registeredIds);
  assert.equal(registeredIds.filter(programId => programId === id).length, 1);
  assert.deepEqual(removed, [true, true]);
});

test('project cards publish material IDs, names and snapshot coverage without exposing local paths', async () => {
  const result = await evaluate(`| projectClass project |
    projectClass := LMProject newAnonymousSubclass.
    projectClass compile: 'materials ^ (1 to: 4) collect: [ :i | LMProjectMaterial fromRecord: (Dictionary new
      at: ''id'' put: i asString; at: ''name'' put: ''课件'', i asString, ''.pdf''; at: ''file'' put: ''private-file''; yourself) ]'.
    projectClass compile: 'snapshot ^ Dictionary new at: ''turnCount'' put: 2; at: ''text'' put: ''private-text''; yourself'.
    project := projectClass id: '${randomUUID()}' name: '课程' rootDirectory: ExperimentRoot guide: nil sessionIds: #().
    LMWebConversation canvasProject: project`, 'canvas-project');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.value.name, '课程');
  assert.equal(result.value.materialCount, 4);
  assert.deepEqual(result.value.materialNames, ['课件1.pdf','课件2.pdf','课件3.pdf','课件4.pdf']);
  assert.deepEqual(result.value.materials, result.value.materialNames.map((name, i) => ({id:String(i+1),name})));
  assert.deepEqual(result.value.snapshot, {turnCount: 2});
  assert.doesNotMatch(JSON.stringify(result.value), /private-file|private-text/);
});

test('portable distribution matches the verified official release',()=>{
 const release=JSON.parse(fs.readFileSync(path.join(root,'config/gtoolkit-release.json'),'utf8'));
 assert.equal(release.tag,'v1.1.699');
 assert.equal(release.prerelease,false);
 const zip=fs.readFileSync(path.join(root,'downloads',release.asset));
 assert.equal('sha256:'+createHash('sha256').update(zip).digest('hex'),release.digest);
});

test('live GT matches the durable session binding and local voice configuration',async()=>{
 const reply=await evaluate(`{
  GtImage version asString. ExperimentRoot fullName. LoomCodex threadId.
  (LMVoice index at: 'configured').
  LoomConversation records size.
 }`,'loom-contract');
 assert.equal(reply.ok,true,JSON.stringify(reply));
 const [version,directory,thread,voice,messages]=reply.value;
 assert.match(version,/v1\.1\.699/);
 assert.equal(directory,root);
 const registry=new DatabaseSync(path.join(root,'state/sessions/sessions.sqlite'),{readOnly:true});
 try{assert.equal(thread,registry.prepare('SELECT thread_id FROM bindings WHERE client_key=?').get('default').thread_id);}
 finally{registry.close();}
 assert.equal(voice,true);
 assert.ok(Number.isInteger(messages)&&messages>=0);
});

test('preserved audio and local credentials remain inside the environment',()=>{
 for(const entry of fs.readdirSync(path.join(root,'state/audio'),{withFileTypes:true}).filter(e=>e.isDirectory())){
  const directory=path.join(root,'state/audio',entry.name);
  if(fs.existsSync(path.join(directory,'message.json')))assert.ok(fs.readdirSync(directory).some(n=>/^original\./.test(n)));
 }
 assert.ok(fs.existsSync(path.join(root,'config/xfyun.local.json')));
});

test('GT sends one tagged transcript message with its original ID and keeps audio storage private',async()=>{
 const result=await evaluate(`| queued failed silent ready input message voice |
  queued := Dictionary new at: 'state' put: 'processing'; yourself.
  failed := Dictionary new at: 'state' put: 'failed'; at: 'error' put: 'recognizer error'; yourself.
  silent := Dictionary new at: 'state' put: 'completed'; at: 'transcript' put: ' '; yourself.
  ready := Dictionary new at: 'state' put: 'completed'; at: 'transcript' put: ' synthetic result '; yourself.
  input := Dictionary new at: 'id' put: 'message-1'; at: 'audioId' put: 'internal-audio-id'; at: 'text' put: ''; yourself.
  voice := LMVoice transcribedText: ready.
  message := LoomConversation recordingMessage: input transcript: voice.
  { (LMVoice transcribedText: queued) isEmpty.
    (LMVoice transcribedText: failed) isEmpty.
    (LMVoice transcribedText: silent) isEmpty.
    LMVoice transcriptionStatus: failed.
    message at: 'id'. message at: 'kind'. message at: 'text'.
    (message includesKey: 'audioId') not. input includesKey: 'audioId' }`,'voice-message-payload');
 assert.deepEqual(result,{ok:true,value:[true,true,true,'recognizer error','message-1','audio','synthetic result',true,true]});
});

test('queued chats keep their selected mode objects across switches, retries and legacy records', async () => {
  const result = await evaluate(`| base store other submit modes conversation sessionClass saved reopened rejected |
    base := FileLocator temp / ('loom-chat-mode-' , UUID new asString).
    store := LMConversationStore new directory: base / 'alpha'; yourself.
    other := LMConversationStore new directory: base / 'beta'; yourself.
    [ store initializeStorage. other initializeStorage.
      submit := [:id | store submit: (Dictionary new at: 'id' put: id; at: 'text' put: 'Hello';
        at: 'createdAt' put: DateAndTime now asUTC asString; yourself)].
      submit value: 'first'. store selectMode: 'humor'.
      store database: [:db | db execute: 'UPDATE conversation_mode SET mode=?' values: #('humor')].
      submit value: 'second'.
      store selectMode: 'eli5'. submit value: 'third'.
      store selectMode: 'sq'. submit value: 'fourth'.
      store selectMode: 'grill-me'. submit value: 'fifth'.
      store selectMode: 'inquiry'. submit value: 'sixth'.
      store selectModes: #('inquiry' 'board-interaction'). submit value: 'seventh'.
      rejected := [store selectModes: #('sq' 'eli5'). false] on: Error do: [:e | e messageText].
      store submit: (Dictionary new at: 'id' put: 'explicit'; at: 'text' put: 'Hello';
        at: 'createdAt' put: DateAndTime now asUTC asString; at: 'modes' put: #('humor' 'eli5'); yourself).
      reopened := LMConversationStore new directory: base / 'alpha'; yourself.
      saved := reopened modeIds.
      store selectMode: 'default'. submit value: 'second'.
      sessionClass := Object newAnonymousSubclass.
      sessionClass compile: 'replyTo: input usingContext: context modes: selected
        (selected isArray and: [selected allSatisfy: [:m | m class = LMConversationMode and: [m instructions isNotEmpty]]])
          ifFalse: [self error: ''Expected live modes''].
        ^ selected collect: #id'.
      conversation := LMConversation new.
      conversation instVarNamed: #client put: sessionClass new.
      modes := store pending collect: [:m | conversation answer: m].
      {saved. other modeIds. reopened modeIds. modes. rejected.
        conversation answer: (Dictionary new at: 'id' put: 'old'; at: 'text' put: 'Old'; yourself).
        conversation answer: (Dictionary new at: 'id' put: 'old-mode'; at: 'text' put: 'Old'; at: 'mode' put: 'humor'; yourself)}
    ] ensure: [base ensureDeleteAll]`, 'chat-mode-submission');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.value, [['inquiry','board-interaction'],[],[],[
    [], ['humor'], ['eli5'], ['sq'], ['grill-me'], ['inquiry'], ['inquiry','board-interaction'], ['humor','eli5']
  ], 'ELI5 先讲解，SQ 先提问并等待回答。', [], ['humor']]);
});

test('GT publishes a speech correction inside the reply turn and reuses its receipt on recovery',async()=>{
 const directory=path.join(root,'tests/results','speech-correction-'+randomUUID());
 fs.mkdirSync(directory,{recursive:true});
 const literal="'"+directory.replaceAll("'","''")+"'";
 const source=String.raw`| conversationClass sessionClass conversation input first replay missing late |
  conversationClass := LMConversation newAnonymousSubclass.
  conversationClass compile: 'directory ^ ', ${literal} storeString, ' asFileReference'.
  conversationClass compile: ((LMConversation >> #answer:) sourceCode
   copyReplaceAll: 'session := LoomCodex session: #main.' with: 'session := client.').
  sessionClass := Object newAnonymousSubclass.
  sessionClass compile: 'requireThread: expected send: aMessage
   expected = ''same-thread'' ifFalse: [ self error: ''Thread mismatch'' ].
   ^ aMessage sendTo: self'.
  sessionClass compile: 'threadId ^ ''same-thread'''.
  sessionClass compile: 'correctAndReplyTo: message usingContext: context publishCorrection: publish modes: modes
   ((modes collect: #id) = #(''humor'' ''eli5'') and: [modes allSatisfy: [:m | m instructions isNotEmpty]])
    ifFalse: [ self error: ''Expected both live modes'' ].
   ((message at: ''text'') = ''ROM'' and: [ context prompt = ''ROM'' ])
    ifFalse: [ self error: ''Expected original speech'' ].
   (message at: ''id'') = ''missing'' ifTrue: [ ^ ''premature reply'' ].
   publish value: '' Loom ''.
   (message at: ''id'') = ''late'' ifTrue: [ self error: ''reply failed'' ].
   (publish value: ''replacement'') = ''Loom'' ifFalse: [ self error: ''Correction overwritten'' ].
   ((message at: ''text'') = ''Loom'' and: [ context prompt = ''Loom'' ])
    ifFalse: [ self error: ''Correction unavailable in the same turn'' ].
   ^ ''same-turn reply'''.
  sessionClass compile: 'replyTo: message usingContext: context modes: modes
   (modes collect: #id) = #(''humor'' ''eli5'') ifFalse: [self error: ''Recovery lost the selected modes''].
   ((message at: ''kind'') = ''audio'' and: [ (message at: ''text'') = ''Loom'' and: [ context prompt = ''Loom'' ] ])
    ifFalse: [ self error: ''Corrected audio message was not delivered'' ].
   ^ ''saved reply'''.
  conversation := conversationClass new.
  conversation instVarNamed: #client put: sessionClass new.
  input := Dictionary new at: 'id' put: 'fixture'; at: 'kind' put: 'audio'; at: 'text' put: 'ROM'; at: 'modes' put: #('humor' 'eli5'); yourself.
  first := conversation answer: input.
  replay := conversation answer: input.
  input at: 'id' put: 'missing'.
  missing := [ conversation answer: input ] on: Error do: [ :error | error messageText ].
  input at: 'id' put: 'late'.
  late := [ conversation answer: input ] on: Error do: [ :error | error messageText ].
  { first. (conversation speechCorrectionAt: 'fixture') at: 'text'. replay. input at: 'text'.
    missing. (conversation speechCorrectionAt: 'missing') at: 'ok'.
    late. (conversation speechCorrectionAt: 'late') at: 'text' }`;
 const result=await evaluate(source,'speech-correction-chain');
 assert.deepEqual(result,{ok:true,value:['same-turn reply','Loom','saved reply','ROM','语音回复缺少纠正后的文字',false,'reply failed','Loom']});
});

test('runtime_eval exposes the native invocation roots and returns the very same GT object',async()=>{
 const requestId=randomUUID();
 const pending=`(LMInvocation pendingAt: '${requestId}')`;
 const setup=await evaluate(`| origin |
  origin := Object newAnonymousSubclass.
  origin compile: 'createProbe: id
   | actual message |
   actual := Object new.
   message := Message selector: #choose:under: arguments: { actual. #rule }.
   LMInvocation new message: message caller: thisContext; attachTo: id'.
  origin new createProbe: '${requestId}'. true`,'setup-runtime-return');
 assert.equal(setup.ok,true,JSON.stringify(setup));
 const tool=code=>evaluate(`${pending} evaluate: [ :loomCaller :loomMessage :loomSessionId :loomReturn |
  ${code} ] sessionId: 'main'`,'gt-invocation-fixture');
 try {
  const inspected=await tool(`{
   loomSessionId. loomMessage class name. loomMessage selector asString.
   loomMessage arguments second asString.
   loomCaller method sourceCode includesSubstring: 'createProbe: id'
  }`);
  assert.deepEqual(inspected,{ok:true,value:[false,['main','Message','choose:under:','rule',true]]});
  const returned=await tool(`
   loomReturn value: loomMessage arguments first.
   loomReturn value: loomMessage arguments first`);
  assert.deepEqual(returned,{ok:true,value:[true,true]});
  const identity=await evaluate(`${pending} result == (${pending} instVarNamed: #message) arguments first`,'verify-runtime-return');
  assert.deepEqual(identity,{ok:true,value:true});
 } finally {
  await evaluate(`${pending} detach. true`,'cleanup-runtime-return');
 }
});
