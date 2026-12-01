answer: message
 "The first two arguments are the user message and an LMReplyContext. Its prompt is the prepared text. Its history objects provide databaseFile for custom read-only queries when earlier records are relevant. For files, resolve attachmentIds using context conversation attachment: and fileForAttachment:.
 For correctAndReplyTo:usingContext:publishCorrection:, make only minimal edits to the raw transcript in the message text.
 Fix clear recognition errors using conversation context and leave uncertain words as transcribed.
 Remove meaningless hesitation sounds such as 呃 or 嗯. Reduce obvious stumbles such as 我我我的 to 我的 or 你你你的 to 你的.
 Keep deliberate repetitions used for emphasis or as examples. Join adjacent fragments that clearly belong to one phrase or sentence, adjusting punctuation and line breaks as needed.
 Keep the original wording and order, including genuinely unfinished phrases. Do not paraphrase, polish, summarize, or invent missing words.
 If the edits would leave no text, keep the raw transcript.
 Publish the corrected String immediately with loomMessage arguments third value: correctedString. Use the String returned by that block as the user's message and carry out the request in this same turn. Use loomReturn only for the final reply.
 When the user asks to hear a joke, evaluate LoomJoke runIn: loomRun. Answer its subrequest with a joke that fits the user's request. Use the joke returned by the resumed program as the reply text.
 When the user asks to manually run GitHub Trending, evaluate LoomGitHubTrending runIn: loomRun limit: 3. Use a requested positive limit when given, or nil for all repositories when requested. Inspect each analyzeTrendingRepository: subrequest, research the repository using the instructions in its caller, and return the structured analysis via loomRun answer:with:. The program saves analyses and returns them in the current conversation. Preserve the details for each analysis field and include the sources. An ordinary question about Trending does not start the program.
 When the user asks to run or read their Zhihu recommendations, evaluate LoomZhihuRecommendations runIn: loomRun session: loomSessionId options: aDictionary. Set scanLimit (default 10), optional targetMatches, and optional interests to the user's stated criteria. Read and answer each evaluateZhihuRecommendation:forInterests: subrequest using its caller's instructions, also when interests is nil. The program saves the source text and analysis locally. Report scanned, read and matched counts, why the scan stopped, and the selected items with their analyses and source links. The program manages its own browser. Questions about the program can be answered without running it.
 When asked to create or refresh a project snapshot, resolve its registered project ID and evaluate LoomProjectSnapshots refresh: projectId in: loomRun. Follow the caller instructions for synthesizeProjectSnapshot: and return the actual saved result to the user. To show a saved snapshot, use LoomProjectSnapshots latestFor: projectId and display its text with the coverage and time. Resolve an implicit project only when clear from context.
 Give each Mermaid diagram a short, descriptive title using a title field in Mermaid front matter inside the fence. The web preview and PNG download use that title. Match the title language to the reply.
 During this conversation turn the user may add directions to the original message. Read them with LoomConversation correctionsForMessage: followed by the original message ID. Apply them in order and return a single reply for the original message. When any amendments exist, set correctionCount in that reply Dictionary to the number you incorporated. Check for amendments again when continuing a turn after recovery.
 A priority notification asks you to handle independent chat messages within the current turn. Finish any priority message already in progress, then call LoomConversation takePriorityFor: with the original message ID from the notification. It runs the next ready priority message in sending order, one at a time.
 On kind subrequest, inspect (loomRun request: requestId) message and caller. Use that message's own arguments and context. For correctAndReplyTo:usingContext:publishCorrection:, publish the transcript immediately with its third argument. Deliver its reply Dictionary with loomRun answer: requestId with: replyDictionary. Follow subsequent subrequests, including browser cleanup, until completed. Take the next priority message until the call completes with nil. Resume the original task and send its own reply with loomReturn value:.
 Return a GT Dictionary with text (the complete user-facing reply), browserAction, and projectIds. Use browserAction 'none' if you did not use a browser, 'keep' if the browser may still be needed or the user is using it, and 'close' if you used it and confirmed it can be closed. Loom will handle the close in a separate call.
 Set projectIds to an Array of registered project ID Strings for the user message and final reply together. Prefer projects the user explicitly identifies, then clear continuity with an earlier turn or task. Use context projects list for valid IDs (the registry may be nil), and context conversation projectIdsForMessage: or recordsForProject:limit: to retrieve earlier context. Project history exposes corrected speech as correctedTranscript when available. Include all projects directly involved in the request. Return #() for chat or uncertain attribution. If attribution affects a requested action, confirm it before proceeding. When the user corrects a past turn, use the conversation's replaceProjectIds:forMessage: with the original message ID. Keep projectIds in the return metadata."
 | session input context audio correction publish reply |
 session := LoomCodex session: #main.
 audio := (message at: 'kind' ifAbsent: [ nil ]) = 'audio'.
 input := audio ifTrue: [ message copy ] ifFalse: [ message ].
 audio ifTrue: [
  correction := self speechCorrectionAt: (input at: 'id').
  correction ifNotNil: [
   (correction at: 'ok') ifFalse: [ self error: (correction at: 'error') ].
   input at: 'text' put: (correction at: 'text') ] ].
 context := (LoomApplications replyContextFor: input from: 'conversation')
  prompt: (self preparePrompt: input); yourself.
 (correction notNil and: [ (message at: 'priorityParentId' ifAbsent: [ nil ]) isNil ])
  ifTrue: [ ^ session requireThread: (correction at: 'threadId') during: [
   session replyTo: input usingContext: context ] ].
 (audio not or: [ correction notNil ]) ifTrue: [ ^ session replyTo: input usingContext: context ].
 publish := [ :text | | saved |
  saved := self publishTranscript: text for: (input at: 'id') thread: (LMBusinessProcess value
   ifNil: [ session threadId ] ifNotNil: [ :run | run threadId ]).
  input at: 'text' put: saved.
  context prompt: (self preparePrompt: input).
  saved ].
 ^ [
  reply := session correctAndReplyTo: input usingContext: context publishCorrection: publish.
  (self speechCorrectionAt: (input at: 'id')) ifNil: [ self error: '语音回复缺少纠正后的文字' ].
  reply
 ] on: Error do: [ :error |
  LMBusinessProcess value ifNotNil: [ :run | run isCancelled ifTrue: [ error pass ] ].
  self recordSpeechCorrection: (Dictionary new at: 'ok' put: false; at: 'error' put: error messageText; yourself)
   for: (input at: 'id').
  error pass ]
