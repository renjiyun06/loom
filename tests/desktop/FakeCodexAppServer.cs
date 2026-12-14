using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Web.Script.Serialization;

public static class FakeCodexAppServer {
    const string LoomWake = "Loom \u8c03\u7528\u4e86\u4f60";
    const string LoomContinue = "\u7ee7\u7eed";
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string threadId, turnId, lateFailureTurn, dispatchParentTurn, dispatchTextTurn, cancelChatTurn, cancelChildId;
    static bool waitForHandoffRelease;
    static bool drainingPriority, priorityWakePending, checkedParentGuard, answeredLastChild;
    static volatile bool waitForSilenceRelease;
    static int serial, toolSerial;
    static readonly Dictionary<string,Tuple<string,string>> toolOwners =
        new Dictionary<string,Tuple<string,string>>();
    static void Tool(string id, string source) {
        toolOwners.Add(id,Tuple.Create(threadId,turnId));
        Send(new {id,method="item/tool/call",@params=new {threadId,turnId,callId=id,
            tool="runtime_eval",arguments=new {code=source}}});
    }
    static string InvocationCode(Dictionary<string,object> turn) {
        if (File.Exists("session-request-fixture.st"))
            return File.ReadAllText("session-request-fixture.st");
        var settings = Json.Serialize(new {threadId,model=turn["model"],effort=turn["effort"],serviceTier=turn["serviceTier"]});
        return @"loomMessage selector = #ask: ifTrue: [ | prompt |
          prompt := loomMessage arguments first.
          (prompt isString and: [loomCaller notNil]) ifFalse: [self error: 'expected a live text question and caller'].
          prompt caseOf: {
            [ 'fixture generic text parent' ] -> [ 'hold-for-text-dispatch' ].
            [ 'mock-active' ] -> [ 'hold-for-text-interrupt' ].
            [ 'fixture recover text answer' ] -> [
              [ loomReturn value: 7. self error: 'accepted a nontext answer' ]
                on: Error do: [ :e | (e messageText includesSubstring: 'String') ifFalse: [e pass] ].
              'fail-before-return' ].
            [ 'fixture-turn-settings' ] -> [ loomReturn value: '" + settings.Replace("'", "''") + @"'. true ]
          } otherwise: [ loomReturn value: (prompt, ' " + "\u56de\u6267" + @"'). true ]
        ] ifFalse: [
          loomMessage selector = #fixtureSessionPause: ifTrue: [
            loomRun pendingRequestId ifNil: [
              loomReturn value: ((LoomCodex session: loomSessionId) fixturePausePoint: loomMessage arguments first).
              true ] ifNotNil: [ :request |
               ((loomRun request: request) message arguments first = 'held argument') ifFalse: [self error: 'lost argument'].
               loomRun answer: request with: request ]
          ] ifFalse: [ " + ObjectInvocationCode + " ] ]";
    }
    static readonly string ObjectInvocationCode = @"
| selector input prompt action staged gate deadline result attempts previous original entries tool context activities |
selector := loomMessage selector.
input := loomMessage arguments first.
(#(replyTo:usingContext:modes: correctAndReplyTo:usingContext:publishCorrection:modes:) includes: selector) ifTrue: [
  ((loomMessage arguments last allSatisfy: [:m | m class = LMConversationMode]) and: [
    (loomMessage arguments last collect: #id) = (input at: 'modes') ])
    ifFalse: [self error: 'missing or incorrect live chat modes'].
  (#('Cedar text' 'Cedar speech') includes: (input at: 'text')) ifTrue: [
    (loomMessage arguments last collect: #id) = #('humor' 'inquiry') ifFalse: [self error: 'lost named-chat modes'] ] ].
(selector = #replyTo:usingContext:modes: and: [ #('priority parent fixture' 'cancel chat fixture') includes: (input at: 'text') ])
 ifTrue: [ (input at: 'text') = 'cancel chat fixture' ifTrue: [ 'hold-for-cancel' ] ifFalse: [ 'hold-for-priority' ] ] ifFalse: [
 selector = #replyToSessionMessage:usingConversation: ifTrue: [
  loomSessionId = 'isolation-check' ifFalse: [ self error: 'wrong internal conversation recipient' ].
  prompt := input at: 'text'.
  entries := loomMessage arguments second messages.
  ((input at: 'sender') = 'main' and: [ entries last = input ])
   ifFalse: [ self error: 'the inbound message is missing from the conversation' ].
  (prompt beginsWith: 'Remember detail ')
   ifTrue: [ loomReturn value: 'Remembered ', prompt ]
   ifFalse: [
    prompt = 'Recall the previous reply.' ifFalse: [ self error: 'unexpected internal conversation prompt' ].
    previous := entries detect: [ :entry | (entry at: 'replyTo') = 1 and: [ (entry at: 'sender') = loomSessionId ] ].
    loomReturn value: 'Earlier reply: ', (previous at: 'text') ].
  true
 ] ifFalse: [ selector = #fixtureBusiness: ifTrue: [
 loomReturn value: (input caseOf: {
   [ 'direct' ] -> [ nil ].
   [ 'inspect' ] -> [ ((Smalltalk globals at: #LMBusinessDisplayFixture) new client: (LoomCodex session: loomSessionId); yourself) printString ].
   [ 'self' ] -> [ | first |
     first := (LoomCodex session: loomSessionId) fixtureOpinion: 'one'.
     {first. (LoomCodex session: loomSessionId) fixtureOpinion: 'two'} ].
   [ 'A' ] -> [ {'A'. (LoomCodex session: 'debate-b') fixtureBusiness: 'B'} ].
   [ 'B' ] -> [ {'B'. (LoomCodex session: 'debate-c') fixtureBusiness: 'C'} ].
   [ 'C' ] -> [ {'C'. (LoomCodex session: 'debate-a') fixtureOpinion: 'rollback'} ].
   [ 'joke-main' ] -> [ (LoomCodex session: 'joke-fixture') fixtureBusiness: 'joke-named' ].
   [ 'joke-named' ] -> [ LoomJoke runIn: loomRun ] }) ] ifFalse: [
(#(fixtureRecovery: fixtureCommitted: fixtureInterrupted: fixtureHandoff: fixtureHandoff:usingContext: fixtureHeldResult: fixtureSilentResult: fixtureNetworkResult: fixtureDispatchParent: fixtureDispatchFIFO: recover:after:) includes: selector) ifTrue: [
  selector caseOf: {
    [ #fixtureRecovery: ] -> [ 'fail-before-return' ].
    [ #fixtureCommitted: ] -> [ loomReturn value: input. 'fail-after-return' ].
    [ #fixtureInterrupted: ] -> [ 'interrupted' ].
    [ #fixtureHandoff: ] -> [ 'hold-for-handoff' ].
    [ #fixtureHandoff:usingContext: ] -> [ 'hold-for-handoff' ].
    [ #fixtureHeldResult: ] -> [ loomReturn value: input. 'hold-with-result' ].
    [ #fixtureSilentResult: ] -> [ loomReturn value: input. 'hold-with-silent-result' ].
    [ #fixtureNetworkResult: ] -> [ 'hold-for-network-result' ].
    [ #fixtureDispatchParent: ] -> [ 'hold-for-dispatch' ].
    [ #fixtureDispatchFIFO: ] -> [
      (Smalltalk globals at: #LoomTestDispatchOrder) add: input.
      loomReturn value: 'FIFO ', input. true ].
    [ #recover:after: ] -> [
      attempts := input attempts.
      previous := loomMessage arguments second.
      original := input message.
      ((attempts last at: 'id') = (previous at: 'id') and: [
        loomCaller method selector = #recover:after: ])
       ifFalse: [ self error: 'wrong recovery invocation' ].
      activities := input activities.
      entries := (activities activitySummariesForCall: (previous at: 'id') before: nil limit: 20) at: 'items'.
      tool := entries detect: [ :row | (row at: 'tool') = 'runtime_eval' ].
      ((((activities activityDetailAt: (tool at: 'seq')) at: 'data') at: 'result') at: 'ok')
       ifFalse: [ self error: 'old tool result is missing' ].
      original selector = #fixtureHandoff:usingContext: ifTrue: [
        context := original arguments second.
        (context source = 'mail' and: [ context messageId = 'fixture-source-message' and: [
         context threadId = 'fixture-mail-thread' and: [ context activities == activities ] ] ])
         ifFalse: [ self error: 'original source context is missing' ] ].
      (#(fixtureHandoff: fixtureHandoff:usingContext:) includes: original selector)
       ifTrue: [
        ((previous at: 'replaceCodexSession') = true and: [ (previous at: 'turnStatus') = 'interrupted' ])
         ifFalse: [ self error: 'missing handoff receipt' ].
        loomReturn value: original arguments first ]
       ifFalse: [
        original selector = #ask: ifTrue: [
          (original arguments first = 'fixture recover text answer' and: [ (previous at: 'turnStatus') = 'failed' ])
            ifFalse: [ self error: 'lost original text question or failed receipt' ].
          [ loomReturn value: 7. self error: 'accepted a nontext recovery answer' ]
            on: Error do: [ :e | (e messageText includesSubstring: 'String') ifFalse: [e pass] ].
          loomReturn value: 'recovered text answer' ] ifFalse: [
         original selector = #fixtureRecovery: ifFalse: [ self error: 'wrong original selector' ].
         attempts size = 1
         ifTrue: [
          (previous at: 'turnStatus') = 'failed' ifFalse: [ self error: 'missing failure receipt' ].
          'complete-without-return' ]
         ifFalse: [
          (attempts size = 2 and: [ (previous at: 'turnStatus') = 'completed' ])
           ifFalse: [ self error: 'wrong recovery attempt count' ].
          loomReturn value: original arguments first ] ] ] ] }
] ifFalse: [
selector = #closeBrowserUsedFor: ifTrue: [
    staged := LoomConversation storage: 'staged-browser-reply' options:
      (Dictionary new at: 'id' put: (LoomConversation records last at: 'id'); yourself).
    input = ((staged at: 'invocation') at: 'id') ifFalse: [ self error: 'wrong cleanup target' ].
    LMPlatformTools writeJSON: { loomSessionId. input } to: ExperimentRoot / 'browser-close-started.json'.
    gate := ExperimentRoot / 'browser-close-release'.
    deadline := DateAndTime now + 30 seconds.
    [ gate exists or: [ DateAndTime now >= deadline ] ] whileFalse: [ (Delay forMilliseconds: 50) wait ].
    gate exists ifFalse: [ self error: 'fixture close gate timed out' ].
    result := Dictionary new at: 'ok' put: true; yourself.
    (staged at: 'text') = 'browser fixture close-failed reply' ifTrue: [
      result at: 'ok' put: false; at: 'error' put: 'fixture could not close browser' ].
    loomReturn value: result
] ifFalse: [
    selector = #correctAndReplyTo:usingContext:publishCorrection:modes: ifTrue: [
      context := loomMessage arguments second.
      prompt := input at: 'text'.
      ((input at: 'kind') = 'audio' and: [ context conversation chatId = loomSessionId and: [ context prompt = prompt ] ]) ifFalse: [ self error: 'missing raw transcript' ].
      LMPlatformTools writeJSON: (input at: 'id') to: ExperimentRoot / 'voice-turn-started.json'.
      gate := ExperimentRoot / 'voice-correction-release'.
      deadline := DateAndTime now + 30 seconds.
      [ gate exists or: [ DateAndTime now >= deadline ] ] whileFalse: [ (Delay forMilliseconds: 50) wait ].
      gate exists ifFalse: [ self error: 'speech correction gate timed out' ].
      prompt := loomMessage arguments third value: (prompt, ' corrected').
      ((input at: 'text') = prompt and: [ context prompt = prompt ]) ifFalse: [ self error: 'missing corrected input' ].
      gate := ExperimentRoot / 'voice-reply-release'.
      deadline := DateAndTime now + 30 seconds.
      [ gate exists or: [ DateAndTime now >= deadline ] ] whileFalse: [ (Delay forMilliseconds: 50) wait ].
      gate exists ifFalse: [ self error: 'speech reply gate timed out' ].
      loomReturn value: (Dictionary new at: 'text' put: prompt, ' reply'; at: 'browserAction' put: 'none'; yourself)
    ] ifFalse: [
      selector = #replyTo:usingContext:modes: ifTrue: [
        context := loomMessage arguments second.
        (context source = 'conversation' and: [ context messageId = (input at: 'id') and: [
         context conversation chatId = loomSessionId and: [ context activities == LoomNativeCodexHost registry ] ] ])
          ifFalse: [ self error: 'wrong desktop invocation context' ].
        prompt := input at: 'text'.
        (prompt beginsWith: 'browser fixture ') ifTrue: [
          action := (prompt endsWith: 'close-failed') ifTrue: [ 'close' ] ifFalse: [ prompt allButFirst: 16 ].
          loomReturn value: (Dictionary new at: 'text' put: prompt, ' reply'; at: 'browserAction' put: action; yourself)
        ] ifFalse: [ loomReturn value: prompt, ' reply' ]
      ] ifFalse: [
        (#(replyToWeixin:usingContext: replyToWeixinVoiceAndReturnCorrectedTranscripts:usingContext:) includes: selector) ifTrue: [
          (loomMessage arguments second source = 'weixin' and: [ loomSessionId = 'main' ])
            ifFalse: [ self error: 'wrong Weixin invocation context' ].
          selector = #replyToWeixinVoiceAndReturnCorrectedTranscripts:usingContext: ifTrue: [
            (((input at: 'attachments') first at: 'transcript') = 'fixture transcript')
              ifFalse: [ self error: 'missing Weixin transcript' ].
            loomReturn value: (Dictionary new at: 'text' put: (input at: 'text'), ' voice reply';
              at: 'correctedTranscripts' put: { Dictionary new
                at: 'id' put: ((input at: 'attachments') first at: 'id');
                at: 'text' put: 'corrected fixture transcript'; yourself }; yourself)
          ] ifFalse: [ loomReturn value: (input at: 'text'), ' reply' ]
        ] ifFalse: [
          loomReturn value: (selector = #completeWorldMonitorText:
            ifTrue: [ 'text response ', (input at: 'operation') ]
            ifFalse: [ Dictionary new at: 'session' put: loomSessionId; at: 'argument' put: input; yourself ]) ] ] ] ].
 true ] ] ] ]";

    static void Send(object value) {
        Console.WriteLine(Json.Serialize(value));
        Console.Out.Flush();
    }
    static void Reply(object id, object result) {
        Send(new { id, result });
    }
    static void Event(string method, object fields) {
        Send(new { method, @params = fields });
    }
    static void Finish(string text, string status) {
        if (status == "completed") Event("item/completed", new {threadId, turnId,
            item = new {id="answer-"+turnId,type="agentMessage",phase="final_answer",text}});
        if (status == "failed")
            Event("turn/completed", new {threadId,turn=new {id=turnId,status,items=new object[0],
                error=new { message="fixture failure", codexErrorInfo="fixtureError" }}});
        else
            Event("turn/completed", new {threadId,turn=new {id=turnId,status,items=new object[0]}});
    }
    static void AfterRelease(string path, Action action) {
        var release = new System.Threading.Thread(() => {
            for (int attempt=0; attempt<600; ++attempt) {
                if (File.Exists(path)) { action(); return; }
                System.Threading.Thread.Sleep(50);
            }
        });
        release.IsBackground=true;
        release.Start();
    }
    // The test driver releases these gates after inspecting both sides of the
    // handoff. The fake model answers B as a real subrequest of A's open turn.
    static readonly string PriorityGate = @"[ :name | | file deadline |
      file := ExperimentRoot / name. deadline := DateAndTime now + 45 seconds.
      [ file exists or: [ DateAndTime now >= deadline ] ] whileFalse: [ (Delay forMilliseconds: 50) wait ].
      file exists ifFalse: [ self error: 'priority gate timed out: ', name ] ]";
    static void ClaimPriority() {
        string guard = checkedParentGuard ? "" : @"
          [ loomReturn value: 'premature parent reply'.
            self error: 'parent reply accepted while a priority message is waiting' ]
            on: Error do: [ :error | (error messageText includesSubstring: 'loomRun takePriority') ifFalse: [ error pass ] ].";
        checkedParentGuard=true;
        Tool("priority-take-"+(++toolSerial), PriorityGate + @" value: 'priority-claim-release'.
          " + guard + " loomRun takePriority");
    }
    static void AnswerPriority(string requestId) {
        Tool("priority-answer-"+(++toolSerial), @"| request input prompt receipt |
          request := loomRun request: '" + requestId + @"'.
          input := request message arguments first.
          prompt := input at: 'text'.
          (request message arguments second messageId = (input at: 'id'))
            ifFalse: [ self error: 'wrong independent message context' ].
          prompt = 'first priority message' ifTrue: [
            LMPlatformTools writeJSON: (input at: 'id') to: ExperimentRoot / 'priority-child-active.json'.
            " + PriorityGate + @" value: 'priority-child-release' ].
          request message selector = #correctAndReplyTo:usingContext:publishCorrection:modes: ifTrue: [
            prompt := request message arguments third value: (prompt, ' corrected').
            " + PriorityGate + @" value: 'priority-voice-release' ].
          receipt := Dictionary new at: 'text' put: prompt, ' reply'; at: 'browserAction' put: 'none'; yourself.
          loomRun answer: '" + requestId + @"' with: receipt");
    }
    static void CompleteTool(string toolId, Dictionary<string,object> result) {
        if (!Object.Equals(result["success"],true)) {
            Console.Error.WriteLine(toolId+" failed: "+Json.Serialize(result["contentItems"]));
            Finish("object callback failed","failed");
            return;
        }
        var output = (Dictionary<string,object>)((System.Collections.IList)result["contentItems"])[0];
        var value = (Dictionary<string,object>)Json.DeserializeObject((string)output["text"]);
        if (toolId.StartsWith("cancel-chat-claim-")) {
            if (!Equals(value["kind"],"subrequest")) throw new InvalidOperationException(Json.Serialize(value));
            cancelChildId = Guid.Parse((string)value["requestId"]).ToString();
            File.WriteAllText("fixture-cancel-chat-child", cancelChildId);
            return;
        }
        if (toolId.StartsWith("text-claim-")) {
            if (!Equals(value["kind"],"subrequest") || !Equals(value["selector"],"ask:"))
                throw new InvalidOperationException("Expected an external text question: "+Json.Serialize(value));
            var childId=Guid.Parse((string)value["requestId"]).ToString();
            Tool("text-reject-"+(++toolSerial), @"| child | child := loomRun request: '" + childId + @"'.
              child message arguments first = 'fixture rejected question'
                ifFalse: [self error: 'wrong text caller'].
              loomRun fail: '" + childId + @"' reason: 'fixture child failure'");
            return;
        }
        if (toolId.StartsWith("text-reject-")) {
            if (!Equals(value["kind"],"completed")) throw new InvalidOperationException(Json.Serialize(value));
            Tool("finish-text-parent-"+(++toolSerial), "loomReturn value: 'resumed text result'. true");
            return;
        }
        if (toolId.StartsWith("dispatch-claim-")) {
            if (!Equals(value["kind"],"subrequest") || !Equals(value["selector"],"fixtureDispatchChild:"))
                throw new InvalidOperationException("Expected an external object invocation: "+Json.Serialize(value));
            var childId=Guid.Parse((string)value["requestId"]).ToString();
            Tool("dispatch-answer-"+(++toolSerial), @"| child |
              child := loomRun request: '" + childId + @"'.
              (child == LoomCodex callQueue current and: [child == (Smalltalk globals at: #LoomTestDispatchChild)])
                ifFalse: [self error: 'claim replaced the admitted invocation'].
              LMPlatformTools writeJSON: child queueId to: ExperimentRoot / 'dispatch-claimed.json'.
              " + PriorityGate + @" value: 'dispatch-answer-release'.
              loomRun answer: '" + childId + @"' with: child message arguments first");
            return;
        }
        if (toolId.StartsWith("dispatch-answer-")) {
            if (!Equals(value["kind"],"completed") || !(value["value"] is string))
                throw new InvalidOperationException("Claim did not complete with the queue id: "+Json.Serialize(value));
            File.WriteAllText("fixture-dispatch-answer-id",(string)value["value"]);
            Tool("finish-dispatch-parent-"+(++toolSerial), @"
              loomRun takePriority ifNotNil: [self error: 'child was claimed twice'].
              " + PriorityGate + @" value: 'dispatch-parent-release'.
              (Smalltalk globals at: #LoomTestDispatchOrder) add: 'parent'.
              loomReturn value: loomMessage arguments first. true");
            return;
        }
        if (toolId.StartsWith("priority-")) {
            if (Object.Equals(value["kind"],"subrequest")) {
                var selector=(string)value["selector"];
                if (selector!="replyTo:usingContext:modes:" && selector!="correctAndReplyTo:usingContext:publishCorrection:modes:")
                    throw new InvalidOperationException("Unexpected priority subrequest: "+selector);
                AnswerPriority(Guid.Parse((string)value["requestId"]).ToString());
            } else if (!Object.Equals(value["kind"],"completed")) {
                throw new InvalidOperationException("Priority callback failed: "+Json.Serialize(value));
            } else if (value["value"] != null || priorityWakePending) {
                const string lastChildFile="priority-parent-last-child";
                if (File.Exists(lastChildFile) && Equals(value["value"],File.ReadAllText(lastChildFile)))
                    answeredLastChild=true;
                priorityWakePending=false;
                ClaimPriority();
            } else {
                drainingPriority=false;
                if (answeredLastChild) {
                    answeredLastChild=false;
                    Tool("parent-answer-"+turnId,
                        "loomReturn value: ((loomMessage arguments first at: 'text'), ' reply'). true");
                }
            }
            return;
        }
        if (Object.Equals(value["kind"],"subrequest")) {
            var requestId=Guid.Parse((string)value["requestId"]).ToString();
            if (Equals(value["selector"],"fixturePausePoint:")) {
                File.WriteAllText("fixture-pause-question",requestId);
                return;
            }
            if (Object.Equals(value["selector"],"ask:")) {
                Tool("business-"+(++toolSerial),"| sub | sub := loomRun request: '"+requestId+"'. "+
                    "(sub caller receiver == LoomJoke and: [sub message arguments first = '\u8bf7\u8bb2\u4e00\u4e2a\u7b11\u8bdd\u3002']) "+
                    "ifFalse: [self error: 'wrong joke subrequest']. "+
                    "loomRun answer: '"+requestId+"' with: ('fixture joke from ', loomSessionId)");
                return;
            }
            string source="| sub word | sub := loomRun request: '"+requestId+"'. "+
                "(sub message selector = #fixtureOpinion: and: [sub caller notNil]) ifFalse: [self error: 'wrong subrequest']. "+
                "word := sub message arguments first. "+
                "loomRun answer: '"+requestId+"' with: (word caseOf: { "+
                "['display'] -> [(LoomCodex session: loomSessionId) fixtureOpinion: 'inner']. "+
                "['rollback'] -> ['rollback-', ((LoomCodex session: 'debate-b') fixtureOpinion: 'followup')] "+
                "} otherwise: [word, '-answered'])";
            Tool("business-"+(++toolSerial),source);
            return;
        }
        var action = value["value"] as string;
        switch (action) {
            case "fail-before-return":
                lateFailureTurn=turnId;
                Finish("","failed"); break;
            case "fail-after-return":
                Finish("","failed"); break;
            case "interrupted":
                Finish("","interrupted"); break;
            case "hold-for-priority":
                File.WriteAllText("fixture-priority-parent-ready",turnId);
                break;
            case "hold-for-cancel":
                cancelChatTurn=turnId;
                cancelChildId=null;
                File.WriteAllText("fixture-cancel-chat-parent",turnId);
                break;
            case "hold-for-dispatch":
                dispatchParentTurn=turnId;
                File.WriteAllText("fixture-dispatch-parent-ready",turnId);
                break;
            case "hold-for-text-dispatch":
                dispatchTextTurn=turnId;
                File.WriteAllText("fixture-dispatch-text-ready",turnId);
                break;
            case "hold-for-text-interrupt":
                break;
            case "hold-for-handoff":
                waitForHandoffRelease=true;
                Event("item/completed",new {threadId,turnId,item=new {id="handoff-"+turnId,type="agentMessage",
                    phase="commentary",text="Fixture ready for handoff"}}); break;
            case "hold-with-result":
            case "hold-with-silent-result":
                waitForSilenceRelease=action=="hold-with-silent-result";
                Event("item/completed",new {threadId,turnId,item=new {id="handoff-"+turnId,type="agentMessage",
                    phase="commentary",text="Fixture ready for handoff"}}); break;
            case "hold-for-network-result":
                var waitingThread=threadId;
                var waitingTurn=turnId;
                Event("item/completed",new {threadId,turnId,item=new {id="handoff-"+turnId,type="agentMessage",
                    phase="commentary",text="Fixture ready for handoff"}});
                AfterRelease("release-fixture-network-result", () => {
                    var callId="network-tool-"+waitingTurn;
                    Send(new {id=callId,method="item/tool/call",@params=new {threadId=waitingThread,turnId=waitingTurn,callId,
                        tool="runtime_eval",arguments=new {code="loomReturn value: loomMessage arguments first. true"}}});
                });
                break;
            default:
                Finish("object callback completed","completed"); break;
        }
    }
    public static int Main() {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string line;
        while ((line = Console.ReadLine()) != null) {
            var query = Json.Deserialize<Dictionary<string,object>>(line);
            object id, offered;
            query.TryGetValue("id", out id);
            if (!query.TryGetValue("method", out offered)) {
                Tuple<string,string> owner;
                if (toolOwners.TryGetValue((string)id,out owner)) {
                    threadId=owner.Item1; turnId=owner.Item2; toolOwners.Remove((string)id);
                }
                CompleteTool((string)id,(Dictionary<string,object>)query["result"]);
                continue;
            }
            var method = (string)offered;
            if (method == "initialized") continue;
            var args = (Dictionary<string,object>)query["params"];
            switch (method) {
                case "initialize":
                    Reply(id,new { userAgent="Loom offline protocol fixture" }); break;
                case "model/list":
                    Reply(id,new { data=new[] { new { model="offline", displayName="Offline fixture",
                        defaultReasoningEffort="medium",
                        supportedReasoningEfforts=new[] { new { reasoningEffort="medium" }, new { reasoningEffort="high" } },
                        serviceTiers=new[] { new { id="priority" } } } } }); break;
                case "thread/start":
                    threadId="fixture-"+Guid.NewGuid().ToString("D");
                    File.AppendAllText("fixture-thread-starts.jsonl",Json.Serialize(new {threadId,args})+"\n");
                    Reply(id,new { thread=new { id=threadId }, model="offline" }); break;
                case "thread/resume":
                    threadId=(string)args["threadId"];
                    Reply(id,new { thread=new { id=threadId }, model="offline" }); break;
                case "thread/name/set":
                    Reply(id,new { }); break;
                case "turn/start":
                    if (waitForSilenceRelease) {
                        Send(new {id,error=new {code=-32600,message="Previous turn is still running"}}); break;
                    }
                    threadId=(string)args["threadId"];
                    turnId="turn-"+(++serial);
                    if (lateFailureTurn != null) {
                        Event("turn/completed",new {threadId,turn=new {id=lateFailureTurn,status="failed"}});
                        lateFailureTurn=null;
                    }
                    Reply(id,new {turn=new {id=turnId,status="inProgress"}});
                    var input=(Dictionary<string,object>)((System.Collections.IList)args["input"])[0];
                    var text=(string)input["text"];
                    File.AppendAllText("fixture-turn-starts.jsonl",Json.Serialize(new {turnId,args})+"\n");
                    Event("item/started",new {threadId,turnId,item=new {id="progress-"+turnId,type="agentMessage",phase="commentary",text="Starting"}});
                    Event("item/agentMessage/delta",new {threadId,turnId,itemId="progress-"+turnId,delta=" offline"});
                    if(text==LoomContinue && File.Exists("fixture-hold-next-continue")) {
                        File.Delete("fixture-hold-next-continue");
                        break;
                    }
                    if(text==LoomWake || text==LoomContinue) {
                        Event("item/started",new {threadId,turnId,item=new {id="draft-"+turnId,type="agentMessage",phase="final_answer",text="Unpublished draft"}});
                        Tool("tool-"+turnId,InvocationCode(args));
                    } else Finish(text+" \u56de\u6267","completed");
                    break;
                case "turn/steer":
                    var steerInput=(Dictionary<string,object>)((System.Collections.IList)args["input"])[0];
                    bool priorityWake = Equals(steerInput["type"],"text") && Equals(steerInput["text"],LoomWake);
                    if (cancelChatTurn==turnId && Equals(args["threadId"],threadId)
                        && Equals(args["expectedTurnId"],turnId) && priorityWake) {
                        Reply(id,new {turnId});
                        if (cancelChildId==null)
                            Tool("cancel-chat-claim-"+(++toolSerial), "loomRun takePriority");
                        else AfterRelease("release-cancel-chat-parent", () => Tool("cancel-chat-parent-"+(++toolSerial),
                            "loomRun pendingRequestId ifNotNil: [self error: 'cancelled child is still pending']. " +
                            "[ loomRun request: '" + cancelChildId + "'. self error: 'stale child still belongs to parent' ] " +
                            "on: Error do: [:e | e messageText = 'stale child still belongs to parent' ifTrue: [e pass]]. " +
                            "loomReturn value: 'parent resumed after cancellation'. true"));
                        break;
                    }
                    if ((dispatchParentTurn==turnId || dispatchTextTurn==turnId) && Equals(args["threadId"],threadId)
                        && Equals(args["expectedTurnId"],turnId) && priorityWake) {
                        Reply(id,new {turnId});
                        if (dispatchTextTurn==turnId) Tool("text-claim-"+(++toolSerial), "loomRun takePriority");
                        else Tool("dispatch-claim-"+(++toolSerial), PriorityGate + " value: 'dispatch-claim-release'. loomRun takePriority");
                        break;
                    }
                    if (!File.Exists("fixture-priority-parent-ready") || !Equals(args["threadId"],threadId)
                        || !Equals(args["expectedTurnId"],turnId) || !priorityWake) {
                        Send(new {id,error=new {code=-32600,message="Wrong conversation turn"}}); break;
                    }
                    Reply(id,new {turnId});
                    if (drainingPriority) priorityWakePending=true;
                    else {
                        drainingPriority=true;
                        ClaimPriority();
                    }
                    break;
                case "turn/interrupt":
                    bool silent=waitForSilenceRelease;
                    if (silent) File.AppendAllText("fixture-silent-interrupt",threadId+"\n"+turnId+"\n");
                    else Reply(id,new {});
                    if (waitForHandoffRelease || silent) {
                        waitForHandoffRelease=false;
                        string endedThread=threadId, endedTurn=turnId;
                        AfterRelease(silent ? "release-fixture-silence" : "release-fixture-handoff", () => {
                            if (silent) {
                                Reply(id,new {});
                                waitForSilenceRelease=false;
                            }
                            Event("turn/completed",new {threadId=endedThread,
                                turn=new {id=endedTurn,status="interrupted"}});
                        });
                    } else Finish("","interrupted");
                    break;
                default:
                    Send(new {id,error=new {code=-32601,message="Unexpected request "+method}}); break;
            }
        }
        return 0;
    }
}
