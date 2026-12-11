"use strict";

const $ = (id) => document.getElementById(id);
// The chat reader restores positions for switches within this document itself.
const opensChat = !location.hash || location.hash === "#chat";
if (opensChat) history.scrollRestoration = "manual";
const reloaded = performance.getEntriesByType("navigation")[0]?.type === "reload";
const messageScroll = $("messageScroll");
const chatBottom = document.querySelector(".chat-bottom");
const messageList = $("messageList");
const historyButton = $("loadHistory");
const loginForm = $("loginForm");
const loginButton = $("loginButton");
const usernameInput = $("username");
const passwordInput = $("password");
const passwordToggle = $("passwordToggle");
const composer = $("composer");
const composerSlot = $("phoneComposerSlot");
const phoneChatHeader = $("phoneChatHeader");
const phoneChatTools = $("phoneChatTools");
const phoneHeaderGrip = $("phoneHeaderGrip");
const sessionToolbar = $("sessionToolbar");
const repoLink = $("repoLink");
const messageInput = $("messageInput");
const fileInput = $("fileInput");
const sendButton = $("sendButton");
const recordButton = $("recordButton");
const recordingStrip = $("recordingStrip");
const workspaceVoice = $("workspaceVoice");
const inlineVoice = $("inlineVoice");
const voiceRecipients = $("voiceRecipientList");
const businessToolbarVoice = $("businessToolbarVoice");
const businessToolbarRecord = $("businessToolbarRecord");
const chatVoiceHost = $("audioInput").parentElement;
const cancelRecordingButton = $("cancelRecording");
const toggleRecordingButton = $("toggleRecording");
const confirmRecordingButton = $("confirmRecording");
const openSettingsButton = $("openSettings");
const newConversationButton = $("newConversation");
const settingsDialog = $("settingsDialog");
const globalSettingsDialog = $("globalSettingsDialog");
const boardDefaultSpeed = $("boardDefaultSpeed").closest("loom-select");
const boardAutoNarrate = $("boardAutoNarrate");
let savedPlayback = {rate: 1, autoNarrate: false, revision: 0};
let globalDraft;
const settingsFields = $("settingsFields");
const settingsModel = $("settingsModel");
const settingsEffort = $("settingsEffort");
const settingsFast = $("settingsFast");
const conversationMode = $("conversationMode");
const modeOptions = $("modeOptions");
const saveSettingsButton = $("saveSettings");
const notificationToggle = $("notificationToggle");
const imagePreview = $("imagePreview");
const imagePreviewImage = $("imagePreviewImage");
const imagePreviewContent = $("imagePreviewContent");
const diagramZoomControls = $("diagramZoom");
const diagramZoomIn = $("diagramZoomIn");
const diagramZoomOut = $("diagramZoomOut");
const diagramFit = $("diagramFit");
const waveGroups = [...recordingStrip.querySelectorAll(".recording-wave")];
const desktopPointer = matchMedia("(pointer: fine)");
const waveHistory = new Uint8Array(48); // One level every 25 ms, covering the last 1.2 seconds.
let waveBars = [];
const composerStatus = $("composerStatus");
const mobileLayout = window.matchMedia("(max-width: 52rem)");
const phoneNavigation = window.matchMedia("(max-width: 52rem), (pointer: coarse) and (max-height: 32rem)");
const touchLayout = window.matchMedia("(any-pointer: coarse)");
const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const publicSession = document.documentElement.dataset.publicSession === "true";
const storageKey = "loom-web-session";
const notificationPreferenceKey = "loom-web-reply-notifications";
const desktopNotificationsAvailable = window.isSecureContext && typeof window.Notification?.requestPermission === "function";
const signInExpired = "登录已过期，请重新登录。";
const uploadLimit = 128 * 1024 * 1024;
const stateRetryDelays = [350, 1250, 2500, 5000, 10000];
const messageNodes = new Map();
const mediaNodes = new Set();
const mediaRefreshInterval = 10 * 60_000;
const previewableImageExtension = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i;
const timeFormat = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const voiceLabels = new Map(Object.entries({
  queued: "等待转录", preparing: "准备音频中", uploading: "上传中",
  processing: "转录中", transcribing: "转录中", correcting: "纠正中",
  corrected: "", completed: "", failed: "转录失败", correctionFailed: "纠正失败",
  unknown: "转录结果待核对", missing: "找不到原音",
}));
const activeVoiceStates = new Set(["preparing", "uploading", "processing", "transcribing", "correcting"]);
const chatPicker = $("chatSession");
const chatOptions = $("chatOptions");
function readLocalSetting(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function saveLocalSetting(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}
function panelPreference(name) {
  const key = "loom-chat-" + name + "-collapsed";
  return {expanded: readLocalSetting(key) !== "true", onToggle: open => saveLocalSetting(key, String(!open))};
}
let registeredChats = ["main"];
const chatDrafts = new Map();
const draftTextPrefix = "loom-chat-draft:";
const savedChatId = reloaded && history.state?.chatId;
let chatId = typeof savedChatId === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(savedChatId) ? savedChatId : "main";
let chatBeforePanel;
let backdropReader, panelOrigin;
let restoreBusinessChat = reloaded && location.hash === "#business" ? history.state?.businessChatId : null;
function rememberBusinessChat(id) {
  restoreBusinessChat = null;
  if ((history.state?.businessChatId ?? null) !== id) {
    history.replaceState({...history.state, businessChatId:id}, "");
  }
}
let cancelChatSwipe;
let chatEntriesRequest, nextChatEntriesRead = 0;
let session = 0;

function chatPath(path, id = chatId) {
  return id === "main" ? path : `chat/${encodeURIComponent(id)}/${path}`;
}

async function refreshChatEntries() {
  if (!chatPicker || chatEntriesRequest || Date.now() < nextChatEntriesRead) return;
  const request = new AbortController();
  chatEntriesRequest = request;
  try {
    const data = await api("chat-entries", {signal: request.signal});
    if (chatEntriesRequest !== request || !Array.isArray(data?.sessions) || !data.sessions.includes("main")) return;
    registeredChats = data.sessions;
    if (history.state?.businessChatId && !registeredChats.includes(history.state.businessChatId)) rememberBusinessChat(null);
    warmSwipeNeighbors();
    businessPage?.refreshChatEntries();
    chatOptions.replaceChildren(...registeredChats.map(id => LoomPickers.option(id, id)));
    updateChatLabels();
    syncRailSessions();
    $("chatPicker").hidden = registeredChats.length < 2;
    nextChatEntriesRead = Infinity;
    const url = new URL(location.href);
    const target = url.searchParams.get("replyChat"), replyId = url.searchParams.get("replyId");
    if (registeredChats.includes(target) && replyId) {
      url.searchParams.delete("replyChat");
      url.searchParams.delete("replyId");
      history.replaceState(history.state, "", url);
      openReplyChat(target, replyId);
    }
  } catch (error) {
    if (chatEntriesRequest === request && error.status === 401) leaveChat(signInExpired);
  } finally {
    if (chatEntriesRequest === request) {
      chatEntriesRequest = undefined;
      if (nextChatEntriesRead !== Infinity) nextChatEntriesRead = Date.now() + 10000;
      if (!voiceRecipients.hidden) renderVoiceRecipients();
    }
  }
}

function selectChat(id) {
  if (!authenticated || !registeredChats.includes(id) || pendingSend() || recording || toolbarAction) return;
  bindChat(id);
  recordChatVisit(id);
  syncWorkspacePage();
}

function cacheSwipePage(draft, page) {
  draft.swipePage = page;
  draft.swipeReadAt = Date.now();
  return page;
}

function readSwipePage(id) {
  const draft = chatDraft(id);
  if (draft.swipePage && Date.now() - draft.swipeReadAt < 30000) return Promise.resolve(draft.swipePage);
  if (!draft.swipeRead) {
    const previous = draft.swipePage;
    draft.swipeRead = readMessagePage("state", AbortSignal.timeout(10000), id)
      .then(page => draft.swipePage === previous ? cacheSwipePage(draft, page) : draft.swipePage)
      .finally(() => { draft.swipeRead = undefined; });
  }
  return draft.swipeRead;
}

function warmSwipeNeighbors() {
  if (!authenticated || !phoneNavigation.matches || readingSurface !== "chat") return;
  const index = registeredChats.indexOf(chatId);
  if (index < 0) return;
  for (const id of [registeredChats[index - 1], registeredChats[index + 1]]) {
    if (id && !chatDraft(id).history) readSwipePage(id).catch(() => {});
  }
}

function stateMessageBatches(state) {
  return [state.messages, state.olderActiveMessages, state.olderSuspendedMessages,
    state.olderLatestReplyMessages, ...messageGroups(state.olderProgressMessages ?? [])].filter(batch => batch?.length);
}

function createSwipePreview(id, side) {
  const pane = element("div", "message-scroll chat-swipe-preview");
  pane.inert = true;
  pane.setAttribute("aria-hidden", "true");
  pane.style.setProperty("--swipe-side", side * 100 + "%");
  const history = element("div", "history");
  const earlier = element("button", "quiet load-history", "加载更早的消息");
  earlier.hidden = true;
  const empty = element("div", "empty-chat");
  const title = element("h2", "", id), detail = element("p", "", "正在读取聊天记录…");
  empty.append(title, detail);
  const list = element("ol", "message-list");
  history.append(earlier, empty, list);
  pane.append(history);
  messageScroll.after(pane);
  const view = createCardMessages(id, list);
  const draft = chatDraft(id), saved = draft.history;
  const align = () => {
    const position = saved?.position;
    if (!position) { pane.scrollTop = pane.scrollHeight; return; }
    const row = list.querySelector('[data-id="' + CSS.escape(position.id ?? "") + '"]');
    pane.scrollTop = row ? pane.scrollTop + row.getBoundingClientRect().top - pane.getBoundingClientRect().top - position.offset : position.scrollTop;
  };
  const observer = new ResizeObserver(align);
  observer.observe(history);
  const render = page => {
    if (!pane.isConnected) return;
    const batches = saved ? [saved.messages] : stateMessageBatches(page);
    view.render(batches, null, page);
    earlier.hidden = (saved ? saved.before : page.nextBefore) == null;
    empty.hidden = Boolean(list.childElementCount);
    if (!empty.hidden) {
      title.textContent = $("emptyChat").querySelector("h2").textContent;
      detail.textContent = $("emptyChat").querySelector("p").textContent;
    }
    align();
  };
  const cached = draft.swipePage;
  if (saved || cached) render(saved ?? cached);
  if (!saved) readSwipePage(id).then(page => {
    if (page !== cached) render(page);
  }, () => { if (!cached) detail.textContent = "暂时无法读取聊天记录。"; });
  return {id, remove() { observer.disconnect(); pane.remove(); view.dispose(); }};
}

function bindChatSwipe() {
  const chat = $("chat");
  let start, preview, settling;
  const clearPreview = () => {
    preview?.remove();
    preview = undefined;
    chat.classList.remove("chat-swiping", "chat-swipe-settling");
    chat.style.removeProperty("--swipe-x");
  };
  const reset = () => {
    start = settling = undefined;
    clearPreview();
  };
  cancelChatSwipe = reset;
  phoneNavigation.addEventListener("change", reset);
  const available = () => phoneNavigation.matches && readingSurface === "chat" && !chatPicker.disabled &&
    window.getSelection()?.isCollapsed && (window.visualViewport?.scale ?? 1) <= 1.01;
  const track = dx => {
    if (!dx) { clearPreview(); return; }
    const side = dx < 0 ? 1 : -1;
    const index = registeredChats.indexOf(start.chat);
    const id = index >= 0 && registeredChats[index + side];
    if (!id) { clearPreview(); return; }
    if (preview?.id !== id) {
      clearPreview();
      chat.classList.add("chat-swiping");
      preview = createSwipePreview(id, side);
    }
    chat.style.setProperty("--swipe-x", -side * Math.min(Math.abs(dx), messageScroll.clientWidth) + "px");
  };
  const finish = async commit => {
    const from = start;
    start = undefined;
    if (!from || !preview) return;
    const target = preview.id, width = messageScroll.clientWidth;
    const direction = registeredChats.indexOf(target) > registeredChats.indexOf(from.chat) ? -1 : 1;
    settling = from;
    // Flush the last finger position before starting the release animation.
    messageScroll.getBoundingClientRect();
    chat.classList.add("chat-swipe-settling");
    chat.style.setProperty("--swipe-x", (commit ? direction * width : 0) + "px");
    await Promise.allSettled(messageScroll.getAnimations().map(animation => animation.finished));
    if (settling !== from) return;
    reset();
    if (commit && chatId === from.chat && available()) selectChat(target);
  };
  // Horizontal content and embedded editors own gestures that start inside them.
  const interactive = "a, button, input, textarea, select, [contenteditable], [role=button], pre, .message-table, .display-formula, .message-voice, loom-chat-board, loom-board-replay, canvas, iframe, audio, video";
  messageScroll.addEventListener("touchstart", event => {
    if (settling) return;
    if (start) { finish(false); return; }
    if (!available() || registeredChats.length < 2 || event.touches.length !== 1 || event.target.closest(interactive)) return;
    const touch = event.touches[0];
    start = {chat:chatId, id:touch.identifier, x:touch.clientX, y:touch.clientY};
  }, {passive:true});
  messageScroll.addEventListener("touchmove", event => {
    if (!start) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch.identifier !== start.id || !event.cancelable || !available()) { finish(false); return; }
    const dx = touch.clientX - start.x, dy = Math.abs(touch.clientY - start.y);
    if (!start.horizontal) {
      if (dy >= 10 && dy >= Math.abs(dx)) { reset(); return; }
      if (Math.abs(dx) < 10 || Math.abs(dx) < dy * 1.5) return;
      start.horizontal = true;
    }
    event.preventDefault();
    track(dx);
  }, {passive:false});
  messageScroll.addEventListener("touchcancel", () => finish(false), {passive:true});
  messageScroll.addEventListener("touchend", event => {
    if (!start) return;
    const touch = event.changedTouches[0];
    if (!start.horizontal || event.touches.length || touch.identifier !== start.id || chatId !== start.chat || !available()) {
      finish(false); return;
    }
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    track(dx);
    const switchDistance = messageScroll.clientWidth / 3;
    finish(Math.abs(dx) >= switchDistance && Math.abs(dx) >= Math.abs(dy) * 1.5);
  }, {passive:true});
}

function chatDraft(id = chatId) {
  if (!chatDrafts.has(id)) chatDrafts.set(id, {text: "", files: [], error: ""});
  return chatDrafts.get(id);
}

function readDraftText(id) {
  const draft = chatDraft(id);
  if (!draft.storageWriteFailed) {
    try { draft.text = localStorage.getItem(draftTextPrefix + id) ?? ""; } catch {}
  }
  return draft.text;
}

function saveDraftText(id, text) {
  const draft = chatDraft(id);
  draft.text = text;
  try {
    if (text) localStorage.setItem(draftTextPrefix + id, text);
    else localStorage.removeItem(draftTextPrefix + id);
    draft.storageWriteFailed = false;
  } catch { draft.storageWriteFailed = true; }
}

function loadedChatMessages() {
  return Array.from(messageList.children, row => messageNodes.get(row.dataset.id).message);
}

function bindChat(id, leavingPosition) {
  if (id === chatId) return;
  const position = leavingPosition === undefined ? rememberChatPosition() : leavingPosition;
  Object.assign(chatDraft(), {
    text: messageInput.value, files, error: $("composerError").textContent,
    history: position && {
      position, before: historyBefore, latest: latestSequence, activeMessageId, suspendedMessageId,
      messages: loadedChatMessages(),
    },
  });
  chatId = id;
  resetChatView(true);
  const draft = chatDraft();
  toolbarAction = draft.toolbarAction;
  messageInput.value = readDraftText(id);
  files = draft.files;
  showError("composerError", draft.error);
  chatActivity?.setSession?.(id);
  updateChatLabels();
  if (draft.history) {
    const {position, before, latest, messages} = draft.history;
    chatReadingPosition = position;
    following = false;
    historyBefore = before;
    latestSequence = latest;
    activeMessageId = draft.history.activeMessageId;
    suspendedMessageId = draft.history.suspendedMessageId;
    renderMessagePage(messages);
    for (const node of mediaNodes) node.refreshMediaAt = 0;
    updateHistoryButton();
    draft.history = undefined;
  } else if (phoneNavigation.matches && draft.swipePage) {
    const page = draft.swipePage;
    activeMessageId = page.activeMessageId;
    suspendedMessageId = page.suspendedMessageId;
    for (const batch of stateMessageBatches(page)) renderMessagePage(batch);
    $("emptyChat").hidden = messageNodes.size > 0;
    historyBefore = page.nextBefore;
    updateHistoryButton();
  }
  renderDraftFiles();
  resizeComposer();
  restoreChatPosition(chatReadingPosition);
  updateComposer();
  refreshState();
}

// Preserve the order of rapid deliberate selections, including across surfaces.
let visitWrite = Promise.resolve();
function recordChatVisit(id) {
  visitWrite = visitWrite.then(() => api("business/recent-chats", {method:"POST",
    headers:{"Content-Type":"application/json"}, body:JSON.stringify({id}), signal:AbortSignal.timeout(5000)}))
    .catch(error => { if (error.status === 401) leaveChat(signInExpired); });
  return visitWrite;
}

function openTabActivity(signal, cursor) {
  return fetchApi("chat-activity/events?view=tabs", {signal,
    headers:cursor ? {Accept:"text/event-stream", "Last-Event-ID":cursor} : {Accept:"text/event-stream"}});
}

async function readRecentChats(signal) {
  const snapshot = await api("business/recent-chats", {signal});
  const eligible = new Set(snapshot.sessions.map(row => row.id));
  if (eligible.size !== registeredChats.length || registeredChats.some(id => !eligible.has(id))) {
    nextChatEntriesRead = 0;
    await refreshChatEntries();
  }
  return snapshot;
}

// The full Chat page, a canvas session and the floating window share the same
// reader and composer, including their draft, attachments and recording controls.
function mountChatPanel(panel, id) {
  const position = rememberChatPosition();
  if (panel === $("mainChatFloat")) {
    panelOrigin = {position, activeMessageId, suspendedMessageId, messages:loadedChatMessages()};
  }
  chatBeforePanel ??= chatId;
  if (chatBottom.parentElement !== panel) panel.append(messageScroll, chatBottom);
  bindChat(id, position);
  resizeComposer();
}
function unmountChatPanel() {
  const previous = chatBeforePanel;
  panelOrigin = null;
  chatReadingPosition = rememberChatPosition();
  chatBeforePanel = undefined;
  $("chat").append(messageScroll, chatBottom);
  readingSurface = authenticated && workspacePage === "chat" ? "chat" : null;
  if (authenticated && previous) bindChat(previous, chatReadingPosition);
}
// Keep the original conversation readable when its live composer is in the float.
function syncChatBackdrop(visible) {
  const host = $("chatBackdrop");
  host.hidden = !visible;
  if (!visible) {
    backdropReader?.dispose();
    backdropReader = null;
    return;
  }
  if (backdropReader) return;
  let rows = panelOrigin?.messages;
  if (!rows?.length && chatBeforePanel === chatId) rows = loadedChatMessages();
  if (!rows?.length) return;
  backdropReader = createCardMessages(chatBeforePanel, host.querySelector("ol"));
  backdropReader.render([rows], null, panelOrigin ?? {activeMessageId,suspendedMessageId});
  host.scrollTop = panelOrigin?.position?.scrollTop ?? host.scrollHeight;
}
function canSwitchPanel() {
  if (!recording && !toolbarAction) return true;
  showToolbarNotice(recording ? "请先完成或取消录音，再切换会话。" : "会话操作完成后即可切换。", 3000);
  return false;
}
function businessSessionChat() {
  const panel = $("businessSessionChat");
  return {
    element: panel, input: messageInput, messages: messageScroll, close: $("businessCloseChat"),
    restoreId: () => restoreBusinessChat,
    onClose: () => rememberBusinessChat(null),
    ids: () => registeredChats,
    openActivity: openTabActivity,
    onUnauthorized: activityClient.onUnauthorized,
    recent: readRecentChats, visit: recordChatVisit, canSwitch: canSwitchPanel,
    prepareNode() {
      if (!mainChatWindow.open) return true;
      if (!canSwitchPanel()) return false;
      mainChatWindow.reconcile(workspacePage, false);
      return true;
    },
    show({sessionId, title}) {
      rememberBusinessChat(sessionId);
      $("businessSessionChatTitle").textContent = title;
      mountChatPanel(panel, sessionId);
      syncWorkspacePage();
    },
    hide() {
      rememberBusinessChat(null);
      unmountChatPanel();
      syncChatPanels();
      syncVoiceSurface();
      queueMicrotask(syncWorkspacePage);
    },
  };
}

function updateChatLabels() {
  if (chatPicker) {
    setText($("chatSessionName"), chatId);
    chatPicker.setAttribute("aria-label", "切换聊天会话，当前为" + chatId);
    for (const option of chatOptions.children) option.setAttribute("aria-selected", String(option.dataset.id === chatId));
  }
  $("chat")?.setAttribute("aria-label", chatId);
  $("chatActivityRail")?.setAttribute("aria-label", chatId + "活动、调用队列与画板");
  $("callQueue")?.setAttribute("aria-label", chatId + "调用队列");
}

const showChatOptions = chatPicker && LoomPickers.bind(chatPicker, chatOptions, selectChat);
const showModeOptions = LoomPickers.bind(conversationMode, modeOptions, selectMode, {floating:true});
let authenticated = false;
let workspacePage = "chat";
let drawerBusinessOpen = false;
let drawerQueueOpen = false;
let readingSurface = "chat";
let chatReadingPosition;
let appliedScrollTop;
let busy = false;
let activeMessageId;
let suspendedMessageId;
let stateFailures = 0;
let stateRetryNotice = "";
let poll;
let pollTimer;
let following = true;
let historyBefore;
let historyRequest;
let historyFailed = false;
let latestSequence;
let olderQueueRefreshBefore = Infinity;
let files = [];
let recording;
let toolbarStatus;
let toolbarRead;
let nextToolbarRead = 0;
let toolbarAction;
let toolbarNoticeTimer;
let settingsOptions;
let settingsRead;
let modeRead, nextModeRead = 0;
let selectedModeIds, modeConflicts = [];
let publicToken;
let notificationsEnabled = false;
let notificationProblem = "";
let replyFeed, replyTarget, replyRegistration;
const replyNotifications = new Set();
let diagramQueue = Promise.resolve();
let diagramPreviewUrl;
let diagramZoom = 1;
let diagramPan;
try { notificationsEnabled = window.localStorage.getItem(notificationPreferenceKey) === "on"; } catch {}
if (publicSession) {
  try { publicToken = window.localStorage.getItem(storageKey); } catch {}
}
const activityClient = {
  api,
  renderReply: (target, value) => renderAnswer(target, value, false),
  openOverview: signal => fetchApi("overview/events", {signal, headers: {Accept: "text/event-stream"}}),
  openSummaries: (signal, cursor, owner = chatId) => fetchApi("chat-activity/events" + (owner === "main" ? "" : "?session=" + encodeURIComponent(owner)), {signal,
    headers: cursor ? {Accept: "text/event-stream", "Last-Event-ID": cursor} : {Accept: "text/event-stream"}}),
  onUnauthorized: () => leaveChat(signInExpired),
};
async function openArtifactViewer(target, trigger) {
  const generation = session;
  try {
    const {showArtifact} = await import("./artifact-viewer.js");
    if (authenticated && generation === session) showArtifact(api,target,trigger);
  } catch {
    if (authenticated && generation === session) window.alert("制品查看器未能加载，请刷新后重试。");
  }
}
const sessionActivity = $("activityPage") && window.LoomSessionActivity?.create(activityClient);
let businessPage, businessLoad, openLinkedReader = false;
let restoreZhihu = reloaded && history.state?.zhihuOpen;
let zhihuReader, readerLoad, canvasReaderHost;
function readerHost() {
  if (!authenticated || document.hidden) return null;
  if (workspacePage === "zhihu") return $("phoneReaderFeed");
  return interactiveBusinessPage() ? canvasReaderHost : null;
}
function syncZhihuReader() {
  const host = readerHost();
  if (!host) { zhihuReader?.hide(); return; }
  if (zhihuReader) { zhihuReader.show(host); return; }
  if (readerLoad) return;
  readerLoad = import("./zhihu-reader.js").then(({createZhihuReader}) => {
    zhihuReader = createZhihuReader(api, activityClient.onUnauthorized);
    syncZhihuReader();
  }).catch(() => {
    const current = readerHost();
    if (current) current.textContent = "知乎推荐未能加载，请刷新重试。";
  }).finally(() => { readerLoad = undefined; });
}
const phoneBusinessStage = $("phoneBusinessStage");
function interactiveBusinessPage() {
  return workspacePage === "business" && !phoneNavigation.matches;
}
function syncCanvasSurface() {
  const inDrawer = workspacePage === "chat" && phoneNavigation.matches && drawerBusinessOpen;
  const visible = authenticated && (workspacePage === "business" || inDrawer);
  const host = workspacePage === "business" && phoneNavigation.matches ? $("businessPage") : $("phoneBusinessPanel");
  if (phoneBusinessStage && phoneBusinessStage.parentElement !== host) host.append(phoneBusinessStage);
  syncBusinessPage(visible);
  syncVoiceSurface();
}
function syncBusinessPage(visible) {
  if (!visible) {
    businessPage?.hide();
    return;
  }
  if (document.hidden) {
    businessPage?.pause();
    return;
  }
  if (businessPage) {
    businessPage.show(phoneNavigation.matches);
    if (openLinkedReader) {
      openLinkedReader = false;
      businessPage.openReader();
    }
    return;
  }
  if (businessLoad) return;
  businessLoad = import("./business-page.js").then(({createBusinessPage}) => {
    businessPage = createBusinessPage({...activityClient, onReaderHost(host) {
      canvasReaderHost = host;
      syncZhihuReader();
    }, createCardMessages, sessionChat: businessSessionChat(), isInteractiveChat: id => registeredChats.includes(id), onVoiceInput: id => {
      if (recording && recording.chatId !== id) return;
      $("businessVoicePanel").dataset.session = id;
      closeInlineVoice();
      if (!recording) return startRecording("business", id);
      (toggleRecordingButton.disabled ? confirmRecordingButton : toggleRecordingButton).focus({preventScroll: true});
    }});
    syncCanvasSurface();
  }).catch(() => {
    for (const notice of [$("businessNotice"), $("phoneBusinessNotice")].filter(Boolean)) {
      notice.textContent = "画布未能加载，请刷新页面重试。";
      notice.hidden = false;
    }
  }).finally(() => { businessLoad = undefined; });
}
const phoneActivityDrawer = $("phoneActivityDrawer");
const phoneActivityVoice = $("phoneActivityVoice");
const waveSizeObserver = new ResizeObserver(sizeWaveform);
waveSizeObserver.observe(waveGroups[0]);
if (phoneActivityVoice) waveSizeObserver.observe(phoneActivityVoice);
desktopPointer.addEventListener("change", sizeWaveform);
sizeWaveform();
const chatActivity = $("chatActivityToggle") && window.LoomSessionActivity?.createChat?.({
  ...panelPreference("activity"),
  api, onUnauthorized: activityClient.onUnauthorized,
  openSummaries: activityClient.openSummaries,
  renderReply: activityClient.renderReply,
  toggle: $("chatActivityToggle"),
  label: $("chatActivitySummary"),
  body: $("chatActivityPanel"),
  phone: phoneActivityDrawer && {
    drawer: phoneActivityDrawer, toggle: $("phoneActivityToggle"), label: $("phoneActivitySummary"),
    content: $("phoneActivityContent"), messages: messageScroll, composerSlot, composer,
    onFoldChange: syncVoiceSurface,
    onVoiceHold() {
      if (authenticated && !recordButton.disabled) showInlineRecorder(recordButton, "chat", chatId);
    },
    activityTab: $("phoneActivityTab"), queueTab: $("phoneQueueTab"),
    onQueueToggle(open) {
      drawerQueueOpen = open;
      if (phoneNavigation.matches || readingSurface === "business" || readingSurface === "floating") {
        if (open && !document.hidden) callQueue?.show(); else callQueue?.hide();
      }
    }, businessTab: $("phoneBusinessTab"), worldTab: $("phoneWorldTab"), artifactsTab: $("phoneArtifactsTab"), openArtifact: openArtifactViewer,
    onBusinessToggle(open) {
      if (drawerBusinessOpen === open) return;
      drawerBusinessOpen = open;
      syncCanvasSurface();
    },
  },
});
const callQueue = $("callQueue") && window.LoomCallQueue?.create({
  ...panelPreference("queue"),
  api: (path, options) => api(chatPath(path), options), element, setText, onUnauthorized: () => leaveChat(signInExpired),
});
const setMainPaused = $("sessionPause") && window.LoomCallQueue?.bindSessionControl({
  button: $("sessionPause"), session: () => chatId, iconOnly: true, api, onUnauthorized: activityClient.onUnauthorized,
  reportError: message => showError("composerError", message),
  reload() { stopToolbarRead(); refreshToolbar(true); callQueue?.reload(); },
});
const chatRail = $("chatActivityRail");
const worldMonitorPage = $("worldMonitorPage");
const mainChatToggle = $("mainChatToggle");
const mainChatWindow = window.createMainChatWindow({
  panel: $("mainChatFloat"), grip: $("mainChatGrip"), close: $("mainChatClose"),
  trigger: mainChatToggle,
  currentPage: () => workspacePage, canToggle: () => authenticated && canSwitchPanel(),
  prepareOpen: () => { businessPage?.leaveChat(); rememberBusinessChat(null); },
  mount: () => mountChatPanel($("mainChatFloat"), "main"), unmount: unmountChatPanel,
  focusInput: () => messageInput.focus({preventScroll:true}), sync: syncWorkspacePage,
  read: readLocalSetting, save: saveLocalSetting,
});
let worldMonitorRequest, worldMonitorRetry;
async function loadWorldMonitor(signal) {
  let ready = false;
  try { ready = (await api("world-monitor/status", {signal})).ready; }
  catch (err) { if (!signal.aborted && err.status === 401) { leaveChat(signInExpired); return; } }
  if (signal.aborted) return;
  if (!ready) {
    worldMonitorRetry = setTimeout(() => loadWorldMonitor(signal), 2000);
    return;
  }
  $("worldMonitorStatus").hidden = true;
  $("worldMonitorFrame").hidden = false;
  $("worldMonitorFrame").src = $("worldMonitorLink").href;
}
function showWorldMonitor(visible) {
  if (!worldMonitorPage || worldMonitorPage.hidden === !visible) return;
  worldMonitorPage.hidden = !visible;
  if (visible) {
    $("worldMonitorStatus").hidden = false;
    worldMonitorRequest = new AbortController();
    loadWorldMonitor(worldMonitorRequest.signal);
  } else {
    worldMonitorRequest?.abort();
    clearTimeout(worldMonitorRetry);
    $("worldMonitorFrame").hidden = true;
    $("worldMonitorFrame").removeAttribute("src");
  }
}
const railSessionPanel = $("railSessions");
const railSessionList = $("railChatList");
const railSessionToggle = $("railSessionsTitle");
let railSessionStates;
const railSessionButtons = railSessionList && window.LoomSessionActivity?.createTabButtons?.({
  hosts: () => [railSessionList], nameOf: id => id, openActivity: openTabActivity,
  onUnauthorized: activityClient.onUnauthorized,
  isWorking: id => railSessionStates && railSessionStates.get(id)?.state === "running",
  latestActivity(id) {
    const row = railSessionStates?.get(id);
    return row?.latestActivity ?? row?.activity;
  },
});
const railSessionOverview = railSessionButtons && LoomSessionActivity.createEventFeed({
  openStream: activityClient.openOverview, types: ["snapshot", "session"], onUnauthorized: activityClient.onUnauthorized,
  onFrame(type, payload) {
    if (type === "snapshot") railSessionStates = new Map(payload.sessions.map(row => [row.id, row]));
    else railSessionStates.set(payload.id, payload);
    railSessionButtons.syncStatus();
  },
  onStatus(message) {
    if (message) {
      railSessionStates = undefined;
      railSessionButtons.syncStatus();
    }
  },
});
let railSessionFeedOpen = false;
let railRanking, railRankingLoad;
function syncRailRanking(opening) {
  if (railRanking) {
    railRanking.sync();
    if (opening) railRanking.refresh();
    return;
  }
  if (railSessionList.childElementCount) railSessionButtons.render(railSessionList, registeredChats, chatId);
  railRankingLoad ??= import("./business-chat-tabs.js").then(({createRecentChatOrder}) => {
    railRanking = createRecentChatOrder({
      tabs: railSessionList, ids: () => registeredChats, current: () => chatId, recent: readRecentChats,
      render(order, ids) {
        const overflow = ids.filter(id => !order.includes(id));
        railSessionButtons.render(railSessionList, order.concat(overflow), chatId);
      },
    });
    if (railSessionFeedOpen) railRanking.refresh();
  }).catch(() => {
    railRankingLoad = undefined;
    if (railSessionFeedOpen) railSessionButtons.render(railSessionList, registeredChats, chatId);
  });
}
if (railSessionButtons) {
  const preference = panelPreference("sessions");
  railSessionList.hidden = !preference.expanded;
  railSessionToggle.setAttribute("aria-expanded", String(preference.expanded));
  railSessionToggle.addEventListener("click", () => {
    railSessionList.hidden = !railSessionList.hidden;
    railSessionToggle.setAttribute("aria-expanded", String(!railSessionList.hidden));
    preference.onToggle(!railSessionList.hidden);
    syncRailSessions();
  });
  railSessionList.addEventListener("click", event => {
    const id = event.target.closest("button")?.dataset.id;
    if (id && id !== chatId) selectChat(id);
  });
}

function syncRailSessions() {
  if (!railSessionButtons) return;
  railSessionPanel.hidden = !authenticated || chatRail.hidden || registeredChats.length < 2;
  if (railSessionPanel.hidden || railSessionList.hidden || document.hidden) {
    stopRailSessionFeed();
    return;
  }
  syncRailRanking(!railSessionFeedOpen);
  if (!railSessionFeedOpen) {
    railSessionFeedOpen = true;
    railSessionOverview.start();
    railSessionButtons.start();
  }
}

function stopRailSessionFeed() {
  if (railSessionFeedOpen) {
    railRanking?.pause();
    railSessionButtons.stop();
    railSessionOverview.stop();
    railSessionStates = undefined;
  }
  railSessionFeedOpen = false;
}

bindWidthSeparator($("chatWidthSeparator"), {
  layout: $("chat"), property: "--chat-width-share", preferenceKey: "loom-chat-width-share",
  valueText: share => `聊天区 ${share}%，右栏 ${100 - share}%`,
});
bindWidthSeparator($("chatRailSeparator"), {
  layout: chatRail, property: "--activity-share", preferenceKey: "loom-chat-activity-width-share",
  valueText: share => `活动 ${share}%，队列 ${100 - share}%`, hideWith: [chatRail, $("callQueue")],
});

function bindWidthSeparator(separator, {layout, property, preferenceKey, valueText, hideWith = []}) {
  if (!separator) return;
  const [left, right] = separator.getAttribute("aria-controls").split(" ").map($);
  const min = Number(separator.getAttribute("aria-valuemin"));
  const max = Number(separator.getAttribute("aria-valuemax"));
  const defaultShare = Number.parseFloat(getComputedStyle(layout).getPropertyValue(property));
  let share = Number.isFinite(defaultShare) ? defaultShare : Number(separator.getAttribute("aria-valuenow"));
  let drag;
  try {
    const saved = window.localStorage.getItem(preferenceKey);
    const percent = Number(saved);
    if (/^\d+$/.test(saved) && percent >= min && percent <= max) share = percent;
  } catch {}

  function setShare(percent) {
    share = Math.max(min, Math.min(max, Math.round(percent)));
    layout.style.setProperty(property, String(share));
    separator.setAttribute("aria-valuenow", String(share));
    separator.setAttribute("aria-valuetext", valueText(share));
  }
  function saveShare() {
    try { window.localStorage.setItem(preferenceKey, String(share)); } catch {}
  }
  function finishDrag() {
    if (!drag) return;
    drag = undefined;
    saveShare();
  }
  const panels = [left, right, ...hideWith];
  function syncSeparator() {
    separator.hidden = panels.some(panel => panel.hidden);
    if (separator.hidden && drag && separator.hasPointerCapture(drag.id)) {
      separator.releasePointerCapture(drag.id);
      finishDrag();
    }
  }
  const observer = new MutationObserver(syncSeparator);
  for (const node of panels) {
    observer.observe(node, {attributes: true, attributeFilter: ["hidden"]});
  }
  setShare(share);
  syncSeparator();

  separator.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || separator.hidden) return;
    const leftWidth = left.getBoundingClientRect().width;
    const total = leftWidth + right.getBoundingClientRect().width;
    if (!total) return;
    separator.setPointerCapture(event.pointerId);
    drag = {id: event.pointerId, x: event.clientX, share: leftWidth / total * 100, total};
  });
  separator.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    setShare(drag.share + (event.clientX - drag.x) / drag.total * 100);
  });
  separator.addEventListener("lostpointercapture", finishDrag);
  separator.addEventListener("keydown", event => {
    const next = {ArrowLeft: share - 5, ArrowRight: share + 5, Home: min, End: max}[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    setShare(next);
    saveShare();
  });
}

function messageOffset(row) {
  const viewport = messageScroll.getBoundingClientRect();
  const scale = messageScroll.closest("foreignObject")?.getScreenCTM()?.d || 1;
  return (row.getBoundingClientRect().top - viewport.top) / scale;
}

function rememberChatPosition() {
  if (!readingSurface || !messageScroll.clientHeight) return chatReadingPosition;
  if (messageScroll.scrollTop === appliedScrollTop) return chatReadingPosition;
  if (!messageList.childElementCount || atLatestMessage()) return null;
  const top = messageScroll.getBoundingClientRect().top;
  const anchor = Array.from(messageList.children).find(row => row.getBoundingClientRect().bottom > top);
  return {id: anchor?.dataset.id, offset: anchor && messageOffset(anchor), scrollTop: messageScroll.scrollTop};
}

function restoreChatPosition(position) {
  if (!readingSurface || !messageScroll.clientHeight) return;
  if (!position) { scrollToLatest(); return; }
  const anchor = messageNodes.get(position.id)?.row;
  messageScroll.scrollTop = anchor ? messageScroll.scrollTop + messageOffset(anchor) - position.offset : position.scrollTop;
  appliedScrollTop = messageScroll.scrollTop;
  following = false;
  $("jumpButton").hidden = false;
}

if (chatPicker) bindChatSwipe();
if (phoneHeaderGrip) bindPhoneHeader();

function setPhoneHeaderExpanded(open) {
  if (!phoneChatTools || phoneChatTools.hidden === !open) return;
  if (!open && phoneChatTools.contains(document.activeElement)) phoneHeaderGrip.focus({preventScroll:true});
  phoneChatTools.hidden = !open;
  phoneHeaderGrip.setAttribute("aria-expanded", String(open));
  phoneHeaderGrip.setAttribute("aria-label", open ? "收起顶部工具栏" : "展开顶部工具栏");
}

function bindPhoneHeader() {
  let start, dragged = false;
  phoneHeaderGrip.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    start = {id:event.pointerId, x:event.clientX, y:event.clientY};
    dragged = false;
    phoneHeaderGrip.setPointerCapture(event.pointerId);
  });
  phoneHeaderGrip.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const dx = Math.abs(event.clientX - start.x), dy = event.clientY - start.y;
    dragged = Math.max(dx, Math.abs(dy)) >= 8;
    if (Math.abs(dy) >= 16 && Math.abs(dy) > dx) setPhoneHeaderExpanded(dy > 0);
    start = null;
  });
  phoneHeaderGrip.addEventListener("lostpointercapture", () => { start = null; });
  phoneHeaderGrip.addEventListener("click", event => {
    if (!dragged || event.detail === 0) setPhoneHeaderExpanded(phoneChatTools.hidden);
  });
  phoneChatHeader.addEventListener("keydown", event => {
    if (event.key === "Escape" && !phoneChatTools.hidden) {
      setPhoneHeaderExpanded(false);
      phoneHeaderGrip.focus({preventScroll:true});
    }
  });
  $("chat").addEventListener("click", event => {
    if (!phoneChatHeader.contains(event.target)) setPhoneHeaderExpanded(false);
  });
}

function syncWorkspacePage() {
  // A tab that was loading during an update can still be displaying the previous chat shell.
  if (!$("activityPage")) return;
  if (authenticated && phoneNavigation.matches &&
      ((restoreZhihu === "drawer" && (!location.hash || location.hash === "#chat")) ||
       (history.state?.zhihuOpen === "business" && location.hash === "#business"))) {
    history.replaceState({...history.state, zhihuOpen: null}, "", "#zhihu");
  }
  if ((!phoneNavigation.matches && location.hash === "#zhihu") || location.hash === "#session-requests") {
    openLinkedReader = location.hash === "#zhihu";
    history.replaceState(history.state, "", location.pathname + location.search + "#business");
  } else if ((phoneNavigation.matches && location.hash === "#activity") ||
      (location.hash === "#world-monitor" && (phoneNavigation.matches || !document.documentElement.hasAttribute("data-world-monitor")))) {
    history.replaceState(history.state, "", location.pathname + location.search + "#chat");
  }
  const activity = authenticated && !phoneNavigation.matches && location.hash === "#activity";
  const worldMonitor = authenticated && location.hash === "#world-monitor" && Boolean(worldMonitorPage);
  const business = authenticated && location.hash === "#business" && Boolean($("businessPage"));
  const phoneReader = authenticated && phoneNavigation.matches && location.hash === "#zhihu";
  if (location.hash !== "#business") openLinkedReader = false;
  const page = phoneReader ? "zhihu" : business ? "business" : activity ? "activity" : worldMonitor ? "world-monitor" : "chat";
  if (authenticated && (!business || phoneNavigation.matches || (!chatBeforePanel && !restoreBusinessChat))) {
    rememberBusinessChat(null);
  }
  const chat = page === "chat";
  let brandHost = $("navChat").parentElement;
  if (phoneNavigation.matches) {
    if (phoneReader) brandHost = $("phoneReaderBack").parentElement;
    else if (business) brandHost = $("businessPage");
    else brandHost = phoneChatHeader;
  }
  if (mainChatToggle.parentElement !== brandHost) brandHost.prepend(mainChatToggle);
  if (!business && chatBeforePanel && !mainChatWindow.open) businessPage?.leaveChat();
  mainChatWindow.reconcile(page, authenticated && !restoreBusinessChat && $("businessSessionChat").hidden);
  if (phoneChatHeader && sessionToolbar) {
    const actions = newConversationButton.parentElement;
    const mobile = phoneNavigation.matches;
    const inHeader = mobile && !mainChatWindow.open;
    const parent = inHeader ? phoneChatTools : sessionToolbar;
    const links = mobile ? (inHeader ? actions : phoneChatTools) : $("navChat").parentElement;
    if (actions.parentElement !== parent || (repoLink && repoLink.parentElement !== links)) {
      const active = document.activeElement;
      const focused = actions.contains(active) || active === repoLink ? active : null;
      if (actions.parentElement !== parent) parent.append(actions);
      if (repoLink && repoLink.parentElement !== links) links.append(repoLink);
      if (focused && phoneChatTools.contains(focused)) setPhoneHeaderExpanded(true);
      focused?.focus({preventScroll: true});
    }
  }
  const workspaceChatId = chatBeforePanel ?? chatId;
  $("navChat")?.setAttribute("aria-label", workspaceChatId);
  $("phoneReaderBack")?.setAttribute("aria-label", `返回聊天（${workspaceChatId}）`);
  if (authenticated && history.state?.chatId !== workspaceChatId) {
    history.replaceState({...history.state, chatId: workspaceChatId}, "");
  }
  const changed = workspacePage !== page;
  if (!chat || !authenticated || !phoneNavigation.matches) setPhoneHeaderExpanded(false);
  if (changed) zhihuReader?.hide();
  const nextReader = authenticated && mainChatWindow.open ? "floating" : authenticated && chat ? "chat" :
    business && chatBeforePanel && !phoneNavigation.matches ? "business" : null;
  const readerChanged = nextReader !== readingSurface;
  if (readerChanged) cancelChatSwipe?.();
  if (readerChanged && readingSurface) {
    chatReadingPosition = rememberChatPosition();
  }
  const chatPane = $("chat");
  workspacePage = page;
  readingSurface = nextReader;
  warmSwipeNeighbors();
  chatPane.hidden = !chat;
  syncChatBackdrop(chat && mainChatWindow.open);
  if ($("phoneReaderPage")) $("phoneReaderPage").hidden = !phoneReader;
  if (changed && authenticated && phoneNavigation.matches && !document.hidden) {
    const focusTarget = phoneReader ? $("phoneReaderBack") : chat ? phoneHeaderGrip : null;
    focusTarget?.focus({preventScroll:true});
  }
  $("activityPage").hidden = !activity;
  showWorldMonitor(worldMonitor);
  if ($("businessPage")) $("businessPage").hidden = !business;
  if (changed) {
    setBusinessVoiceNotice("");
    if (business && !voiceRecipients.hidden) closeInlineVoice();
  }
  syncChatPanels();
  if (authenticated && restoreZhihu) {
    restoreZhihu = null;
    if (business) openLinkedReader = true;
  }
  for (const link of [$("navChat"), $("navActivity"), $("navBusiness"), $("navWorldMonitor")]) {
    if (!link) continue;
    if (link.hash === "#" + page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.title = phoneReader ? "Loom 知乎推荐" : business ? "Loom 业务组件" : activity ? "Loom 会话活动" : worldMonitor ? "Loom World Monitor" : "Loom " + workspaceChatId;
  if (activity && !sessionActivity) {
    const notice = $("activityListNotice");
    notice.textContent = "会话活动暂未加载，请刷新页面重试。";
    notice.hidden = false;
  } else if (activity && !document.hidden) sessionActivity.show();
  else sessionActivity?.hide();
  syncCanvasSurface();
  syncZhihuReader();
  if (readerChanged && readingSurface) {
    stopToolbarRead();
    refreshToolbar(true);
    if (chat) resizeComposer();
    restoreChatPosition(chatReadingPosition);
  }
}

function syncChatPanels() {
  const compact = phoneNavigation.matches || readingSurface === "business" || readingSurface === "floating";
  const showRail = readingSurface === "chat" && !compact && Boolean(chatActivity || callQueue);
  const showDrawer = Boolean(readingSurface && compact && phoneActivityDrawer && chatActivity?.setPhoneMode);
  if (chatRail) chatRail.hidden = !showRail;
  syncRailSessions();
  if (phoneActivityDrawer) phoneActivityDrawer.hidden = !showDrawer;
  const queue = $("callQueue");
  const host = compact ? $("phoneQueuePanel") : $("railMonitor");
  if (host && queue && queue.parentElement !== host) host.append(queue);
  callQueue?.setPhoneMode?.(compact);
  chatActivity?.setPhoneMode?.(compact);
  if ((showRail || showDrawer) && !document.hidden) chatActivity?.show();
  else chatActivity?.hide({keepDrawer: showDrawer});
  if ((showRail || (showDrawer && drawerQueueOpen)) && !document.hidden) callQueue?.show();
  else callQueue?.hide();
}

function setPublicToken(token) {
  if (!publicSession) return;
  const previous = publicToken;
  publicToken = token;
  try {
    const storage = window.localStorage;
    if (token) storage.setItem(storageKey, token);
    else if (storage.getItem(storageKey) === previous) storage.removeItem(storageKey);
  } catch {}
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

function setText(node, value) {
  const text = value == null ? "" : String(value);
  if (node.textContent !== text) node.textContent = text;
}

function showError(id, value = "", loading = false) {
  const node = $(id);
  window.LoomLoading.setText(node, value, loading);
  node.hidden = !value;
}

function showEntryStatus(value, loading = false) {
  showError("entryStatus", value, loading);
}

function setPasswordVisible(visible) {
  passwordInput.type = visible ? "text" : "password";
  $("showPasswordIcon").toggleAttribute("hidden", visible);
  $("hidePasswordIcon").toggleAttribute("hidden", !visible);
  passwordToggle.setAttribute("aria-label", visible ? "隐藏密码" : "显示密码");
}

function fetchApi(path, options) {
  const headers = publicToken ? {...options.headers, Authorization: `Bearer ${publicToken}`} : options.headers;
  return fetch(`/api/${path}`, {credentials: publicSession ? "omit" : "same-origin", cache: "no-store", ...options, headers});
}

async function api(path, { failure, blob, ...options } = {}) {
  let response;
  try {
    response = await fetchApi(path, options);
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    const error = new Error(cause.message, { cause });
    error.network = true;
    throw error;
  }
  if (blob && response.ok) return response.blob();
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || failure || "Loom 请求失败，请稍后重试。");
    error.status = response.status;
    error.code = data?.code;
    error.fromLoom = typeof data?.error === "string";
    throw error;
  }
  return data;
}

function effortLabel(effort) {
  return effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "—";
}

function percentLabel(value) {
  return Number.isFinite(value) ? `${Math.round(value)}%` : "—";
}

function renderToolbar() {
  const current = toolbarStatus?.current;
  const model = toolbarStatus?.modelLabel || current?.model || "—";
  setText($("toolbarModel"), model);
  const effort = effortLabel(current?.effort);
  setText($("toolbarEffort"), effort);
  $("toolbarFast").hidden = current?.fast !== true;
  setText($("toolbarContext"), percentLabel(toolbarStatus?.contextPercent));
  const weeklyUsed = toolbarStatus?.weeklyPercent;
  setText($("toolbarWeekly"), percentLabel(Number.isFinite(weeklyUsed) ? 100 - weeklyUsed : null));
  updateToolbarControls();
}

function showToolbarNotice(text = "", duration = 0, loading = false) {
  window.clearTimeout(toolbarNoticeTimer);
  showError("toolbarNotice", text, loading);
  if (duration) toolbarNoticeTimer = window.setTimeout(() => showError("toolbarNotice"), duration);
}

function stopToolbarRead() {
  toolbarRead?.abort();
  toolbarRead = undefined;
}

async function refreshToolbar(force = false) {
  if (!authenticated || toolbarAction || toolbarRead || (!force && Date.now() < nextToolbarRead)) return;
  const request = new AbortController();
  toolbarRead = request;
  nextToolbarRead = Date.now() + 5000;
  const timeout = window.setTimeout(() => request.abort(), 8000);
  try {
    const status = await api(chatPath("toolbar"), { signal: request.signal });
    if (request !== toolbarRead || !status?.current) return;
    toolbarStatus = status;
    setMainPaused?.(status.paused === true);
    renderToolbar();
  } catch (error) {
    if (request === toolbarRead && error.status === 401) leaveChat(signInExpired);
  } finally {
    window.clearTimeout(timeout);
    if (request === toolbarRead) toolbarRead = undefined;
  }
}

function fillSelect(select, options, value) {
  select.replaceChildren(...options.map(({ value, label }) => {
    const option = element("option", "", label);
    option.value = value;
    return option;
  }));
  select.parentElement.value = value;
}

function selectedSettingsModel() {
  return settingsOptions?.models.find((model) => model.id === settingsModel.value);
}

function renderEffortOptions(effort) {
  const model = selectedSettingsModel();
  const levels = model?.efforts ?? [];
  const selected = levels.includes(effort) ? effort : model?.defaultEffort || levels[0];
  fillSelect(settingsEffort, levels.map((value) => ({ value, label: effortLabel(value) })), selected ?? "");
  settingsFast.disabled = model?.fast !== true;
  if (settingsFast.disabled) settingsFast.checked = false;
}

function notificationPermission() {
  return desktopNotificationsAvailable ? Notification.permission : "unsupported";
}

function renderNotificationSetting() {
  const permission = notificationPermission();
  notificationToggle.disabled = permission === "unsupported" || permission === "denied";
  notificationToggle.checked = !notificationToggle.disabled &&
    (globalDraft?.notifications ?? (notificationsEnabled && permission === "granted"));
  const note = permission === "unsupported" ? "当前浏览器不支持桌面通知。"
    : permission === "denied" ? "请在浏览器的站点设置中允许通知。"
      : globalDraft?.requestingPermission ? "等待浏览器授权…"
        : notificationProblem;
  setText($("notificationNote"), note);
  $("notificationNote").hidden = !note;
}

function stopReplyNotifications() {
  replyFeed?.abort();
  replyFeed = undefined;
  for (const item of replyNotifications) item.close();
  replyNotifications.clear();
}

async function configureReplyPush(signal) {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("/reply-worker.js");
    const registration = await navigator.serviceWorker.ready;
    if (signal.aborted) return;
    replyRegistration = registration;
    const {key} = await api("reply-push/key", {signal});
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      const bytes = Uint8Array.from(atob(key.replace(/-/g,"+").replace(/_/g,"/")), c => c.charCodeAt(0));
      if (signal.aborted) return;
      subscription = await registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:bytes});
    }
    if (signal.aborted) return;
    await api("reply-push", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(subscription), signal});
    notificationProblem = "";
  } catch {
    if (signal.aborted) return;
    notificationProblem = "后台推送暂不可用。保留一个 Loom 标签页即可接收所有会话的通知。";
  }
  if (globalSettingsDialog.open) renderNotificationSetting();
}

async function unsubscribeReplyPush() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    const data = {remove:true, endpoint:subscription.endpoint};
    await Promise.allSettled([subscription.unsubscribe(),
      api("reply-push", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)})]);
  } catch { /* Revoked endpoints also expire at the push service. */ }
}

function syncReplyNotifications() {
  if (!authenticated || !notificationsEnabled || notificationPermission() !== "granted") {
    stopReplyNotifications();
    return;
  }
  if (replyFeed) return;
  const controller = new AbortController();
  replyFeed = controller;
  configureReplyPush(controller.signal);
  let cursors = {}, timer;
  controller.signal.addEventListener("abort", () => clearTimeout(timer), {once:true});
  async function read() {
    let delay = 2500;
    try {
      const query = new URLSearchParams(cursors);
      const data = await api("reply-completions?" + query, {signal:controller.signal});
      if (controller.signal.aborted) return;
      for (const reply of data.replies) showReplyNotification(reply);
      cursors = data.cursors;
      if (data.more) delay = 0;
    } catch (error) {
      if (!controller.signal.aborted && error.status === 401) leaveChat(signInExpired);
      delay = 5000;
    }
    if (!controller.signal.aborted) timer = setTimeout(read, delay);
  }
  read();
}

function saveNotificationPreference(enabled) {
  notificationsEnabled = enabled;
  try {
    if (enabled) window.localStorage.setItem(notificationPreferenceKey, "on");
    else window.localStorage.removeItem(notificationPreferenceKey);
  } catch {}
  syncReplyNotifications();
  if (!enabled) unsubscribeReplyPush();
}

function showReplyNotification({chat, id, ok}) {
  if (replyRegistration?.active) {
    replyRegistration.active.postMessage({type:"reply", reply:{chat, id, ok}});
    return;
  }
  try {
    const notification = new Notification("Loom " + chat + (ok ? " 有新回复" : " 任务未完成"), {
      body: "点击返回对话。",
      icon: "/icons/icon-192.png",
      tag: `loom-reply-${chat}-${id}`,
    });
    replyNotifications.add(notification);
    notification.onclick = () => {
      notification.close();
      if (!authenticated) return;
      visitReply(chat, id);
    };
    notification.onclose = () => replyNotifications.delete(notification);
    notificationProblem = "";
  } catch {
    notificationProblem = "当前浏览器未能显示桌面通知。";
  }
  if (globalSettingsDialog.open) renderNotificationSetting();
}

function visitReply(chat, id) {
  if (!authenticated || typeof chat !== "string" || typeof id !== "string") return;
  window.focus();
  if (chat !== chatId && (pendingSend() || recording || toolbarAction)) {
    const url = new URL(location.href);
    url.hash = "chat";
    url.searchParams.set("replyChat", chat);
    url.searchParams.set("replyId", id);
    window.open(url, "_blank", "noopener");
  } else openReplyChat(chat, id);
}

navigator.serviceWorker?.addEventListener("message", event => {
  if (event.data?.type === "open-reply") visitReply(event.data.chat, event.data.id);
});

function openReplyChat(chat, id) {
  mainChatWindow.dismiss("chat");
  if (chatBeforePanel) businessPage?.leaveChat();
  location.hash = "chat";
  bindChat(chat);
  recordChatVisit(chat);
  syncWorkspacePage();
  replyTarget = id + "-assistant";
  revealReply();
}

function revealReply() {
  const row = messageNodes.get(replyTarget)?.row;
  if (row) { row.scrollIntoView({block:"nearest"}); replyTarget = undefined; }
}

function updateToolbarControls() {
  conversationMode.disabled = !authenticated || Boolean(modeRead) || !selectedModeIds;
  openSettingsButton.disabled = !authenticated || Boolean(toolbarAction);
  newConversationButton.disabled = !toolbarStatus || stateFailures > 0 || busy || !canSendMessage() || toolbarStatus.canRotate === false;
  setButtonLabel(newConversationButton, toolbarAction === "new" ? "正在重置模型上下文…" : "重置模型上下文");
  if (!settingsDialog.open) return;
  const saving = toolbarAction === "settings";
  settingsFields.disabled = !authenticated || !settingsOptions?.threadId || Boolean(toolbarAction);
  $("closeSettings").disabled = saving;
  saveSettingsButton.disabled = settingsFields.disabled || !settingsModel.value || !settingsEffort.value;
  window.LoomLoading.setText(saveSettingsButton, saving ? "正在保存…" : "保存设置", saving);
}

function displayMode(ids, modes, conflicts) {
  selectedModeIds = ids;
  if (modes) {
    modeConflicts = conflicts ?? [];
    modeOptions.replaceChildren(...modes.map(mode => {
      const row = LoomPickers.option(mode.id, mode.label);
      const name = element("span", "", mode.label);
      name.append(element("small"));
      row.firstChild.replaceWith(name);
      row.dataset.label = mode.label;
      return row;
    }));
  }
  const labels = [];
  for (const option of modeOptions.children) {
    const id = option.dataset.id;
    const selected = id === "default" ? !ids?.length : ids?.includes(id);
    const conflict = !selected && modeConflicts.find(rule => rule.ids.includes(id) &&
      rule.ids.some(other => other !== id && ids?.includes(other)));
    option.disabled = Boolean(conflict);
    setText(option.querySelector("small"), conflict?.reason ?? "");
    option.setAttribute("aria-selected", String(selected));
    if (selected) labels.push(option.dataset.label);
  }
  const label = labels.length > 1 ? labels.length + " 个模式" : labels[0] ?? "对话模式";
  conversationMode.value = ids ? ids.join(",") || "default" : "";
  conversationMode.title = labels.join("、");
  conversationMode.setAttribute("aria-label", labels.length ? "选择对话模式，当前为" + conversationMode.title : "选择对话模式");
  const name = $("modeName");
  if (label.length > 2 && label.endsWith("模式")) name.replaceChildren(label.slice(0, -2), element("span", "mode-suffix", "模式"));
  else name.textContent = label;
}

async function readModeSettings(notice = "") {
  if (!authenticated || modeRead || chatDrafts.get(chatId)?.modeSave || Date.now() < nextModeRead) return;
  const request = modeRead = new AbortController();
  const timeout = window.setTimeout(() => request.abort(), 8000);
  showModeOptions(false);
  updateToolbarControls();
  try {
    const data = await api(chatPath("mode"), {signal:request.signal});
    if (modeRead !== request) return;
    displayMode(data.selectedIds ?? (data.selected && data.selected !== "default" ? [data.selected] : []), data.modes, data.conflicts);
    nextModeRead = Infinity;
    showError("conversationModeStatus", notice);
  } catch (error) {
    if (modeRead !== request) return;
    if (error.status === 401) leaveChat(signInExpired);
    else {
      nextModeRead = Date.now() + 10000;
      displayMode(null, []);
      showError("conversationModeStatus", "暂时无法读取对话模式，稍后会重试。");
    }
  } finally {
    window.clearTimeout(timeout);
    if (modeRead === request) { modeRead = undefined; updateToolbarControls(); }
  }
}

async function selectMode(id) {
  if (conversationMode.disabled) return;
  const owner = chatId, draft = chatDraft(owner);
  const ids = id === "default" ? [] : selectedModeIds.includes(id)
    ? selectedModeIds.filter(selected => selected !== id) : [...selectedModeIds, id];
  draft.desiredModes = ids;
  displayMode(ids);
  if (draft.modeSave) return;
  const request = draft.modeSave = new AbortController();
  let notice = "";
  showError("conversationModeStatus");
  updateComposer();
  try {
    // Serialize writes per chat. A second tap while saving updates the next snapshot.
    let sent;
    do {
      sent = draft.desiredModes;
      const timeout = window.setTimeout(() => request.abort(), 15000);
      try {
        await api(chatPath("mode", owner), {method:"POST", signal:request.signal,
          headers:{"Content-Type":"application/json"}, body:JSON.stringify({modes:sent})});
      } finally { window.clearTimeout(timeout); }
    } while (sent !== draft.desiredModes);
  } catch (error) {
    if (draft !== chatDrafts.get(chatId)) return;
    if (error.status === 401) leaveChat(signInExpired);
    else {
      nextModeRead = 0;
      notice = error.status === 400 ? error.message : "切换未确认，请核对当前模式。";
    }
  } finally {
    delete draft.modeSave;
    delete draft.desiredModes;
    if (draft === chatDrafts.get(chatId)) readModeSettings(notice);
    if (authenticated) updateComposer();
  }
}

async function showSettings() {
  if (settingsDialog.open || !authenticated) return;
  settingsOptions = undefined;
  const {model = "", effort = "", fast} = toolbarStatus?.current ?? {};
  fillSelect(settingsModel, [{value: model, label: toolbarStatus?.modelLabel || model || "—"}], model);
  fillSelect(settingsEffort, [{value: effort, label: effortLabel(effort)}], effort);
  settingsFast.checked = fast === true;
  showError("settingsError");
  showError("settingsNote", "正在读取设置…", true);
  settingsDialog.showModal();
  updateToolbarControls();
  const request = new AbortController();
  settingsRead = request;
  const timeout = window.setTimeout(() => request.abort(), 8000);
  try {
    const data = await api(chatPath("settings"), { signal: request.signal });
    if (settingsRead !== request || !settingsDialog.open) return;
    if (!data?.current || !Array.isArray(data.models)) throw new Error("Loom 返回了无法读取的设置。");
    settingsOptions = data;
    fillSelect(settingsModel, data.models.map((model) => ({ value: model.id, label: model.label || model.id })), data.current.model);
    settingsFast.checked = data.current.fast === true;
    renderEffortOptions(data.current.effort);
    showError("settingsNote", data.threadId ? "" : "模型会话建立后即可调整设置。");
    updateToolbarControls();
  } catch (error) {
    if (settingsRead !== request || !settingsDialog.open) return;
    if (error.status === 401) leaveChat(signInExpired);
    else {
      showError("settingsNote");
      showError("settingsError", error.name === "AbortError" ? "读取设置超时，请重新打开设置。" : error.message);
    }
  } finally {
    window.clearTimeout(timeout);
    if (settingsRead === request) settingsRead = undefined;
  }
}

async function changeConversation(action, values) {
  const editing = action === "settings";
  if (editing ? saveSettingsButton.disabled : newConversationButton.disabled) return;
  const draft = chatDraft();
  const options = { method: "POST" };
  if (editing) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(values);
  }
  draft.toolbarAction = toolbarAction = action;
  stopToolbarRead();
  showToolbarNotice(editing ? "" : "正在重置模型上下文…", 0, !editing);
  showError("settingsError");
  updateComposer();
  try {
    const result = await api(chatPath(editing ? "settings" : "new-conversation"), options);
    if (chatDrafts.get(chatId) !== draft) return;
    if (editing) {
      if (result?.current) {
        const model = result.models?.find((model) => model.id === result.current.model);
        toolbarStatus = { ...toolbarStatus, current: result.current, modelLabel: model?.label };
      }
      settingsDialog.close();
      showToolbarNotice("设置已保存，下一轮开始使用。", 3000);
    } else {
      if (result?.current) toolbarStatus = result;
      showToolbarNotice("下一条消息将使用新的模型上下文，聊天记录保留。", 5000);
    }
    renderToolbar();
  } catch (error) {
    if (chatDrafts.get(chatId) !== draft) return;
    if (error.status === 401) leaveChat(signInExpired);
    else if (editing) showError("settingsError", error.message);
    else showToolbarNotice(error.message, 5000);
  } finally {
    draft.toolbarAction = undefined;
    if (chatDrafts.get(chatId) === draft) {
      toolbarAction = undefined;
      updateComposer();
      refreshToolbar(true);
    }
  }
}

openSettingsButton.addEventListener("click", showSettings);
function applyPlaybackPreference(value) {
  if (!value || value.revision <= savedPlayback.revision) return;
  savedPlayback = value;
  document.documentElement.dataset.boardPlaybackRate = String(value.rate);
  document.documentElement.dataset.boardAutoNarrate = String(value.autoNarrate === true);
  if (globalDraft?.rate === undefined) boardDefaultSpeed.value = String(value.rate);
  if (globalDraft?.autoNarrate === undefined) boardAutoNarrate.checked = value.autoNarrate === true;
}
function showGlobalSettings() {
  if (!authenticated || globalSettingsDialog.open) return;
  globalDraft = {};
  const draft = globalDraft, limitField = $("businessChatLimit");
  if (limitField) {
    limitField.disabled = true;
    api("preferences/chat-tabs").then(({limit}) => {
      if (globalDraft === draft) { limitField.value = limit; limitField.disabled = false; }
    }).catch(error => { if (globalDraft === draft) showError("globalSettingsError", error.message); });
  }
  boardDefaultSpeed.value = String(savedPlayback.rate);
  boardAutoNarrate.checked = savedPlayback.autoNarrate === true;
  showError("globalSettingsError");
  setGlobalSaving(false);
  renderNotificationSetting();
  globalSettingsDialog.showModal();
}
function setGlobalSaving(saving) {
  $("globalSettingsFields").disabled = saving;
  $("closeGlobalSettings").disabled = saving;
  $("saveGlobalSettings").disabled = saving;
  window.LoomLoading.setText($("saveGlobalSettings"), saving ? "正在保存…" : "保存设置", saving);
}
$("openGlobalSettings").addEventListener("click", showGlobalSettings);
$("closeGlobalSettings").addEventListener("click", () => globalSettingsDialog.close());
globalSettingsDialog.addEventListener("cancel", event => {
  if ($("saveGlobalSettings").disabled) event.preventDefault();
});
globalSettingsDialog.addEventListener("close", () => {
  if (!globalSettingsDialog.open) globalDraft = undefined;
});
boardDefaultSpeed.addEventListener("change", () => {
  const rate = Number(boardDefaultSpeed.value);
  globalDraft.rate = rate === savedPlayback.rate ? undefined : rate;
  showError("globalSettingsError");
});
$("businessChatLimit")?.addEventListener("input", event => {
  if (globalDraft) globalDraft.chatTabLimit = event.target.valueAsNumber;
});
boardAutoNarrate.addEventListener("change", () => {
  globalDraft.autoNarrate = boardAutoNarrate.checked === savedPlayback.autoNarrate ? undefined : boardAutoNarrate.checked;
  showError("globalSettingsError");
});
notificationToggle.addEventListener("change", () => {
  const enabled = notificationsEnabled && notificationPermission() === "granted";
  globalDraft.notifications = notificationToggle.checked === enabled ? undefined : notificationToggle.checked;
  showError("globalSettingsError");
});
$("globalSettingsForm").addEventListener("submit", async event => {
  event.preventDefault();
  const draft = globalDraft;
  if (!draft || $("saveGlobalSettings").disabled) return;
  setGlobalSaving(true);
  showError("globalSettingsError");
  try {
    // Request browser permission from the Save gesture, before any network await.
    if (draft.notifications && notificationPermission() !== "granted") {
      draft.requestingPermission = true;
      renderNotificationSetting();
      if (await Notification.requestPermission() !== "granted") {
        draft.notifications = undefined;
        throw new Error("未获得通知权限。你可以继续保存其他设置。");
      }
    }
    if (draft !== globalDraft || !globalSettingsDialog.open) return;
    if (draft.chatTabLimit !== undefined) {
      await api("preferences/chat-tabs", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({limit:draft.chatTabLimit})});
    }
    if (draft.rate !== undefined || draft.autoNarrate !== undefined) {
      applyPlaybackPreference(await api("preferences/playback", {method:"POST",
        headers:{"Content-Type":"application/json"}, body: JSON.stringify({rate: draft.rate, autoNarrate: draft.autoNarrate})}));
    }
    if (draft !== globalDraft || !globalSettingsDialog.open) return;
    if (draft.notifications !== undefined) {
      notificationProblem = "";
      saveNotificationPreference(draft.notifications);
    }
    globalSettingsDialog.close();
  } catch (error) {
    if (error.status === 401) leaveChat(signInExpired);
    else if (draft === globalDraft) showError("globalSettingsError", error.message);
  } finally {
    if (draft === globalDraft) {
      draft.requestingPermission = false;
      setGlobalSaving(false);
      renderNotificationSetting();
    }
  }
});
window.addEventListener("storage", (event) => {
  if (event.key !== notificationPreferenceKey) return;
  notificationsEnabled = event.newValue === "on";
  syncReplyNotifications();
  if (globalSettingsDialog.open) renderNotificationSetting();
});
newConversationButton.addEventListener("click", () => changeConversation("new"));
$("closeSettings").addEventListener("click", () => settingsDialog.close());
settingsDialog.addEventListener("cancel", (event) => {
  if (toolbarAction === "settings") event.preventDefault();
});
settingsDialog.addEventListener("close", () => {
  if (settingsDialog.open) return;
  settingsRead?.abort();
  settingsRead = undefined;
  settingsOptions = undefined;
  showError("settingsNote");
  window.LoomLoading.setText(saveSettingsButton, "保存设置");
});
settingsModel.addEventListener("change", () => {
  renderEffortOptions(settingsEffort.value);
  updateToolbarControls();
});
$("settingsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!settingsOptions) return;
  changeConversation("settings", {
    threadId: settingsOptions.threadId,
    model: settingsModel.value,
    effort: settingsEffort.value,
    fast: settingsFast.checked,
  });
});

function stopPolling() {
  window.clearTimeout(pollTimer);
  poll?.abort();
  poll = undefined;
}

function resetMessageHistory() {
  stopPolling();
  if (imagePreview.open) imagePreview.close();
  historyRequest?.abort();
  historyRequest = undefined;
  historyBefore = undefined;
  historyFailed = false;
  latestSequence = undefined;
  olderQueueRefreshBefore = Infinity;
  replyTarget = undefined;
  busy = false;
  activeMessageId = undefined;
  suspendedMessageId = undefined;
  stateFailures = 0;
  stateRetryNotice = "";
  releaseDiagrams(messageList);
  for (const node of messageNodes.values()) node.voicePlayer?.dispose();
  messageList.replaceChildren();
  messageNodes.clear();
  mediaNodes.clear();
  updateHistoryButton();
  following = true;
  $("jumpButton").hidden = true;
}

function resetChatView(switching = false) {
  cancelChatSwipe?.();
  session += 1;
  boardJump++;
  resetRailBoards(switching ? chatDraft().boardIndex : []);
  modeRead?.abort();
  modeRead = undefined;
  nextModeRead = 0;
  showModeOptions(false);
  displayMode(null, []);
  showError("conversationModeStatus");
  resetMessageHistory();
  stopToolbarRead();
  toolbarAction = undefined;
  toolbarStatus = undefined;
  setMainPaused?.(undefined);
  nextToolbarRead = 0;
  if (settingsDialog.open) settingsDialog.close();
  if (!switching && globalSettingsDialog.open) globalSettingsDialog.close();
  showToolbarNotice();
  // The floating toolbar keeps its own destination when a canvas chat opens or closes.
  if (!switching || (voiceRecipients.hidden && !inlineVoice.dataset.recipient)) closeInlineVoice();
  chatReadingPosition = undefined;
  appliedScrollTop = undefined;
  if (!switching) {
    clearRecording();
    $("audioInput").value = "";
    delete $("audioInput").dataset.source;
    delete $("audioInput").dataset.session;
    chatActivity?.reset();
  }
  callQueue?.reset();
  files = [];
  messageInput.value = "";
  fileInput.value = "";
  showError("composerError");
  renderToolbar();
  renderDraftFiles();
}

function leaveChat(message = "") {
  mainChatWindow.reconcile(workspacePage, false);
  rememberBusinessChat(null);
  stopReplyNotifications();
  if ($("artifactViewer")?.open) $("artifactViewer").close();
  setPublicToken();
  chatEntriesRequest?.abort();
  chatEntriesRequest = undefined;
  nextChatEntriesRead = 0;
  for (const draft of chatDrafts.values()) {
    draft.pending?.abort();
    draft.modeSave?.abort();
  }
  recording?.pending?.abort();
  chatDrafts.clear();
  chatId = "main";
  if (chatPicker) { showChatOptions(false); $("chatPicker").hidden = true; registeredChats = ["main"]; }
  resetChatView();
  chatActivity?.setSession?.(chatId);
  updateChatLabels();
  authenticated = false;
  syncWorkspacePage();
  sessionActivity?.reset();
  businessPage?.reset();
  zhihuReader?.hide(true);
  zhihuReader?.element.remove();
  passwordInput.value = "";
  setPasswordVisible(false);
  $("shell").hidden = true;
  $("entry").hidden = false;
  $("retryButton").hidden = true;
  loginForm.hidden = false;
  showEntryStatus(message);
  showError("entryError");
}

function schedulePoll() {
  window.clearTimeout(pollTimer);
  if (authenticated) {
    const delay = stateFailures
      ? stateRetryDelays[Math.min(stateFailures, stateRetryDelays.length) - 1] : 1250;
    pollTimer = window.setTimeout(refreshState, document.hidden ? Math.max(delay, 5000) : delay);
  }
}

function stateFailureNotice(error, signal) {
  if (error.code === "conversation_read_unavailable" ||
      (error.fromLoom && (error.status === 503 || error.status === 504))) {
    return "Loom 后台响应较慢，正在重试";
  }
  if (signal.aborted) return "消息同步超时，正在重试";
  if (error.network) return "网络连接异常，正在重试";
  return "消息同步暂时失败，正在重试";
}

async function refreshState() {
  if (poll) return;
  if (!authenticated && loginForm.hidden) showEntryStatus("正在连接…", true);
  const generation = session;
  const draft = chatDraft(), previousChanges = draft.boardChanges;
  const request = new AbortController();
  poll = request;
  const timeout = window.setTimeout(() => request.abort(), 12000);
  try {
    const state = await readMessagePage("state", request.signal);
    if (request !== poll) return;
    const missing = [];
    let before = state.nextBefore;
    // A backgrounded tab may miss more than one page of incoming messages.
    while (latestSequence !== undefined && before > latestSequence + 1) {
      const page = await readMessagePage(`history?before=${before}`, request.signal);
      if (request !== poll) return;
      missing.push(page.messages);
      before = page.nextBefore;
    }
    if (generation !== session || request !== poll) return;
    const opening = !authenticated;
    const wasBusy = busy;
    cacheSwipePage(draft, state);
    const previousActiveId = activeMessageId;
    const previousSuspendedId = suspendedMessageId;
    if (latestSequence === undefined) historyBefore = state.nextBefore;
    authenticated = true;
    applyPlaybackPreference(state.playback);
    if (draft.boardChanges === previousChanges) {
      draft.boardChanges = state.boardChanges ?? [];
      renderDraftBoardReferences();
    }
    busy = Boolean(state.busy);
    activeMessageId = state.activeMessageId || undefined;
    suspendedMessageId = state.suspendedMessageId || undefined;
    $("shell").hidden = false;
    $("entry").hidden = true;
    if (opening) {
      messageInput.value = readDraftText(chatId);
      showEntryStatus("");
    } else if (activeMessageId !== previousActiveId || suspendedMessageId !== previousSuspendedId || wasBusy !== busy) {
      callQueue?.refresh();
    }
    for (const messages of missing.reverse()) renderMessagePage(messages);
    for (const batch of stateMessageBatches(state)) renderMessagePage(batch);
    $("emptyChat").hidden = messageNodes.size > 0;
    if (opening) {
      syncWorkspacePage();
      syncReplyNotifications();
      if (request !== poll) return; // Restoring the floating main chat can switch the active reader.
    }
    if (workspacePage === "chat" && mainChatWindow.open && !backdropReader) syncChatBackdrop(true);
    draft.boardIndex = state.boardIndex ?? [];
    syncRailBoards(draft.boardIndex);
    if (previousActiveId && previousActiveId !== activeMessageId) {
      const previous = messageNodes.get(`${previousActiveId}-user`);
      if (previous?.row.classList.contains("processing")) {
        updateMessageState(previous, false, false);
      }
    }
    if (previousSuspendedId && previousSuspendedId !== suspendedMessageId) {
      const previous = messageNodes.get(`${previousSuspendedId}-user`);
      if (previous?.row.classList.contains("waiting-to-resume")) updateMessageState(previous, false, false);
    }
    latestSequence = state.messages.at(-1)?.sequence;
    updateHistoryButton();
    if (following) scrollToLatest();
    else updateFollowing();
    revealReply();
    stateFailures = 0;
    stateRetryNotice = "";
    updateComposer();
    refreshToolbar(wasBusy !== busy);
    readModeSettings();
    refreshChatEntries();
    if (opening) resizeComposer();
    await Promise.all([
      refreshOlderUnansweredMessages(previousActiveId, state, missing, request),
      refreshHistoryMedia(request),
    ]);
  } catch (error) {
    if (generation !== session || request !== poll) return;
    if (!authenticated && chatId !== "main" && error.status === 404) {
      // A saved entry can outlive the named chat's registration.
      bindChat("main");
      return;
    }
    if (error.status === 401) {
      leaveChat(authenticated || publicToken ? signInExpired : "");
    } else if (authenticated) {
      stateFailures += 1;
      if (stateFailures > 1 || request.signal.aborted) stateRetryNotice = stateFailureNotice(error, request.signal);
      updateComposer();
    } else {
      showEntryStatus("暂时无法连接 Loom。");
      showError("entryError", error.name === "AbortError" ? "连接超时。" : error.message);
      $("retryButton").hidden = false;
    }
  } finally {
    window.clearTimeout(timeout);
    if (request === poll) {
      poll = undefined;
      schedulePoll();
    }
  }
}

async function readMessagePage(path, signal, owner = chatId) {
  const page = await api(chatPath(path, owner), { signal });
  if (!Array.isArray(page?.messages)) throw new Error("Loom 返回了无法读取的消息记录。");
  return page;
}

async function refreshOlderUnansweredMessages(previousId, state, missing, request) {
  const pages = [state.messages, state.olderActiveMessages ?? [], state.olderSuspendedMessages ?? [], state.olderLatestReplyMessages ?? [], state.olderProgressMessages ?? [], ...missing];
  const refreshed = new Set(pages.flatMap((page) => page.map((message) => message.sequence)));
  const recentStart = state.messages[0]?.sequence ?? Infinity;
  const tracked = new Set();
  for (const { unanswered, row } of messageNodes.values()) {
    const sequence = Number(row.dataset.sequence);
    if (unanswered && sequence < recentStart && !refreshed.has(sequence)) tracked.add(sequence);
  }

  const previousSequence = Number(messageNodes.get(`${previousId}-user`)?.row.dataset.sequence);
  const refreshPrevious = previousId && previousId !== activeMessageId &&
    Number.isSafeInteger(previousSequence) && !refreshed.has(previousSequence);
  if (refreshPrevious) tracked.add(previousSequence);
  const candidates = [...tracked].sort((a, b) => b - a);
  // Recover the previous active reply first, then cycle through one older page per poll.
  const anchor = refreshPrevious ? previousSequence :
    candidates.find((sequence) => sequence < olderQueueRefreshBefore) ?? candidates[0];
  if (anchor === undefined) {
    olderQueueRefreshBefore = Infinity;
    return;
  }
  const page = await readMessagePage(`history?before=${anchor + 1}`, request.signal).catch(() => null);
  if (!page || request !== poll || request.signal.aborted) return;
  olderQueueRefreshBefore = page.nextBefore ?? Infinity;

  // The history page can include gaps between tracked rows. Merge each sequence independently.
  for (const group of messageGroups(page.messages)) {
    if (tracked.has(group[0].sequence)) renderMessagePage(group);
  }
  if (following) scrollToLatest();
}

function updateHistoryButton() {
  historyButton.hidden = historyBefore == null;
  const loading = Boolean(historyRequest);
  historyButton.disabled = loading;
  const label = loading ? "正在加载…" : historyFailed ? "重试加载更早的消息" : "加载更早的消息";
  window.LoomLoading.setText(historyButton, label, loading);
}

function loadOlderMessages() {
  if (historyRequest) return historyRequest.done;
  if (!authenticated || historyBefore == null) return;
  const request = new AbortController();
  historyRequest = request;
  request.done = readOlderMessages(request, historyBefore);
  return request.done;
}

async function readOlderMessages(request, before) {
  const timeout = window.setTimeout(() => request.abort(), 12000);
  historyFailed = false;
  updateHistoryButton();
  try {
    const page = await readMessagePage(`history?before=${before}`, request.signal);
    if (request !== historyRequest) return;
    const anchor = messageList.firstElementChild;
    const anchorTop = anchor && readingSurface ? messageOffset(anchor) : 0;
    // State polling may already have refreshed an out-of-page active message while history was loading.
    // Keep that row unless this page supplies a committed reply that has not yet appeared.
    prependMessagePage(page.messages);
    historyBefore = page.nextBefore;
    updateHistoryButton();
    // Keep the former first row at the same position as history is prepended.
    if (anchor && readingSurface) messageScroll.scrollTop += messageOffset(anchor) - anchorTop;
    updateFollowing();
  } catch (error) {
    if (request !== historyRequest) return;
    if (error.status === 401) leaveChat(signInExpired);
    else historyFailed = true;
  } finally {
    window.clearTimeout(timeout);
    if (request === historyRequest) {
      historyRequest = undefined;
      updateHistoryButton();
    }
  }
}

passwordToggle.addEventListener("click", () => setPasswordVisible(passwordInput.type === "password"));
loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (loginButton.disabled) return;
  loginButton.disabled = true;
  window.LoomLoading.setText(loginButton, "正在登录…", true);
  showEntryStatus("");
  showError("entryError");
  $("retryButton").hidden = true;
  const request = new AbortController();
  const timeout = window.setTimeout(() => request.abort(), 12000);
  try {
    const result = await api("login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: usernameInput.value.trim(), password: passwordInput.value }),
      signal: request.signal,
      failure: "无法登录，请检查登录名和密码。",
    });
    if (publicSession && typeof result?.token !== "string") throw new Error("Loom 返回了无效的登录凭据。");
    setPublicToken(result?.token);
    passwordInput.value = "";
    setPasswordVisible(false);
    stopPolling();
    await refreshState();
  } catch (error) {
    showError("entryError", error.name === "AbortError" ? "登录请求超时，请重试。" : error.message);
  } finally {
    window.clearTimeout(timeout);
    loginButton.disabled = false;
    window.LoomLoading.setText(loginButton, "登录");
  }
});

function scrollToLatest() {
  if (!readingSurface || !messageScroll.clientHeight) return;
  chatReadingPosition = undefined;
  following = true;
  messageScroll.scrollTop = messageScroll.scrollHeight;
  // Its scroll event can arrive after media has grown. Only a different offset
  // should make the reader leave the bottom and start tracking a reading position.
  appliedScrollTop = messageScroll.scrollTop;
  $("jumpButton").hidden = true;
}

function atLatestMessage() {
  return messageScroll.scrollHeight - messageScroll.scrollTop - messageScroll.clientHeight < 64;
}

function updateFollowing() {
  if (!readingSurface || !messageScroll.clientHeight || !messageList.childElementCount ||
      messageScroll.scrollTop === appliedScrollTop) return;
  following = atLatestMessage();
  $("jumpButton").hidden = following;
}

// A single-dollar formula hugs its contents. This keeps prices such as "$5 to $10" literal.
const answerFormula = /(?<!\\)(?:\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])|(?<![\\$])(?:\$\$[\s\S]+?\$\$|\$(?![\s$])(?:\\[^\n]|[^\\$\n])+?(?<!\s)\$(?![\d$]))/;
const answerMarkup = /`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/;
const answerInline = new RegExp(answerMarkup.source + "|" + answerFormula.source, "g");

function appendFormula(parent, literal) {
  const display = literal.startsWith("\\[") || literal.startsWith("$$");
  const delimiterLength = !display && literal.startsWith("$") ? 1 : 2;
  const node = element("span", display ? "chat-formula display-formula" : "chat-formula");
  if (window.katex) {
    try {
      window.katex.render(literal.slice(delimiterLength, -delimiterLength), node, {
        output: "mathml", displayMode: display, strict: "ignore", trust: false,
      });
      parent.append(node);
      return;
    } catch (error) {
      if (!(error instanceof window.katex.ParseError)) throw error;
    }
  }
  parent.append(literal);
}

function attachInline(parent, text) {
  let previous = 0;
  for (const match of text.matchAll(answerInline)) {
    const literal = match[0];
    parent.append(text.slice(previous, match.index));
    if (literal.startsWith("`")) {
      parent.append(element("code", "", literal.slice(1, -1)));
    } else if (literal.startsWith("**")) {
      const strong = element("strong");
      attachInline(strong, literal.slice(2, -2));
      parent.append(strong);
    } else if (literal.startsWith("[")) {
      const split = literal.lastIndexOf("](");
      const link = element("a");
      attachInline(link, literal.slice(1, split));
      link.href = literal.slice(split + 2, -1);
      if (link.hostname && ["https:", "http:"].includes(link.protocol)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        parent.append(link);
      } else {
        parent.append(literal);
      }
    } else {
      appendFormula(parent, literal);
    }
    previous = match.index + literal.length;
  }
  parent.append(text.slice(previous));
}

const answerListItem = /^(?:([-+*])|(\d+)\.)\s+(.*)$/;
const answerHeading = /^(#{1,6})\s+(.*)$/;
const answerFence = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function diagramTitle(source, previousBlock, nextLine) {
  const frontmatter = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(source);
  const code = source.slice(frontmatter?.[0].length ?? 0);
  const diagramType = /^[ \t]*(sequenceDiagram|flowchart|graph|stateDiagram(?:-v2)?|classDiagram|erDiagram|pie|gantt|journey|mindmap|timeline|xychart(?:-beta)?)\b/im.exec(code)?.[1]?.toLowerCase();
  const nativeTitle = ["pie", "gantt", "journey", "timeline", "xychart", "xychart-beta"].includes(diagramType)
    ? /^[ \t]*title[ \t]+(.+)$/im.exec(code)?.[1] : undefined;
  const title = [
    /^title[ \t]*:[ \t]*(.+)$/m.exec(frontmatter?.[1] ?? "")?.[1],
    nativeTitle,
    /^[ \t]*accTitle[ \t]*:[ \t]*(.+)$/im.exec(code)?.[1],
  ].map((value) => value?.trim().replace(/^(['"])(.*?)\1$/, "$2").trim()).find(Boolean);
  if (title) return title;

  const labels = { sequencediagram: "时序图", flowchart: "流程图", graph: "流程图", statediagram: "状态图",
    "statediagram-v2": "状态图", classdiagram: "类图", erdiagram: "实体关系图", pie: "饼图", gantt: "甘特图",
    journey: "旅程图", mindmap: "思维导图", timeline: "时间线", xychart: "坐标图", "xychart-beta": "坐标图" };
  const kind = labels[diagramType] || "图表";
  const previous = previousBlock?.textContent.trim().replace(/\s+/g, " ") || "";
  const heading = previousBlock?.matches("h2, h3, h4, h5, h6") ? previous : "";
  const subject = [...previous.matchAll(/「([^」\n]{2,48})」/g)].at(-1)?.[1];
  const caption = previousBlock?.localName === "p" && previous.length <= 48 && !/[。！？.!?]/.test(previous)
    ? previous.replace(/[：:]$/, "") : "";
  const linkLabel = /\[([^\]\n]{2,48})\]\((?:\/|https?:\/\/)[^)]*\)/.exec(nextLine)?.[1];
  const participant = [...code.matchAll(/^[ \t]*(?:participant|actor)[ \t]+\S+[ \t]+as[ \t]+([^\n]+)/gim)].at(-1)?.[1];
  const nodeLabel = /\[\s*"?([^\]"\r\n]{2,48})"?\s*\]/.exec(code)?.[1];
  const context = (heading || subject || caption || linkLabel || participant || nodeLabel || "").trim();
  return context ? (context.endsWith(kind) ? context : `${context}（${kind}）`) : kind;
}

function diagramFileName(title) {
  const stem = Array.from(title.replace(/\.png$/i, "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "-"))
    .slice(0, 60).join("").trim().replace(/[. ]+$/, "") || "图表";
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem);
  return `${reserved ? "_" : ""}${stem}.png`;
}

function releaseDiagrams(target) {
  for (const image of target.querySelectorAll(".message-diagram")) URL.revokeObjectURL(image.href);
}

async function renderDiagram(block, title) {
  if (!block.isConnected) return;
  let url;
  try {
    const imageBlob = await api("mermaid", {
      blob: true,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: block.textContent.trim() }),
    });
    if (!block.isConnected) return;
    url = URL.createObjectURL(imageBlob);
    const image = element("img");
    image.alt = title;
    image.src = url;
    await image.decode();
    if (!block.isConnected) return;
    const link = element("a", "message-diagram");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.append(image);
    enableImagePreview(link, title, imageBlob);
    block.replaceWith(link);
    url = undefined;
    if (following) scrollToLatest();
  } catch {
    block.before(element("p", "", "图表未能显示，以下是 Mermaid 源码。"));
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

function tableCells(line) {
  const text = line.trim();
  const cells = [];
  let start = text.startsWith("|") ? 1 : 0;
  for (const match of text.matchAll(/\\[\\|]|\|/g)) {
    if (match[0] !== "|" || match.index < start) continue;
    cells.push(text.slice(start, match.index));
    start = match.index + 1;
  }
  if (!start) return null;
  if (start < text.length) cells.push(text.slice(start));
  return cells.map((cell) => cell.trim().replace(/\\\\|\\\|/g, (escape) => escape === "\\|" ? "|" : escape));
}

function appendTableRow(section, cells, alignments, isHeader = false) {
  const row = section.insertRow();
  for (const [column, alignment] of alignments.entries()) {
    const cell = element(isHeader ? "th" : "td", alignment);
    if (isHeader) cell.scope = "col";
    attachInline(cell, cells[column] ?? "");
    row.append(cell);
  }
}

function renderTable(lines, start) {
  const separatorLine = lines[start + 1]?.trim() ?? "";
  const separatorCells = tableCells(separatorLine);
  const separator = separatorCells ?? [separatorLine];
  if (!separator.length || !separator.every((cell) => /^:?-+:?$/.test(cell))) return;

  const headerCells = tableCells(lines[start]);
  if (!separatorCells && !headerCells) return;
  const header = headerCells ?? [lines[start].trim()];
  if (header.length !== separator.length) return;

  const alignments = separator.map((cell) => {
    if (!cell.endsWith(":")) return "";
    return cell.startsWith(":") ? "align-center" : "align-right";
  });
  const container = element("div", "message-table");
  container.tabIndex = 0;
  const table = element("table");
  appendTableRow(table.createTHead(), header, alignments, true);
  container.append(table);

  let end = start + 2;
  let body;
  for (; end < lines.length; end++) {
    const line = lines[end].trim();
    if (!line || /^(?:>|```|~~~)/.test(line) || answerListItem.test(line) || answerHeading.test(line)) break;
    const cells = tableCells(line) ?? [line];
    body ??= table.createTBody();
    appendTableRow(body, cells, alignments);
  }
  return { container, end };
}

let boardLoad;
const boardModule = () => boardLoad ??= import("/chat-board.mjs");
function openBoardView(slot, chat, id, extraControls) {
  boardModule().then(module => module.mountBoard(slot, chat, id, api, chatPath, phoneNavigation, extraControls))
    .catch(() => { slot.textContent = "画板加载失败，请刷新后重试。"; });
}

const railBoardList = $("railBoardList");
const railBoardsTitle = $("railBoardsTitle");
if (railBoardList && railBoardsTitle) {
  const preference = panelPreference("boards");
  function displayBoards(open) {
    railBoardList.hidden = !open;
    railBoardsTitle.setAttribute("aria-expanded", String(open));
  }
  displayBoards(preference.expanded);
  railBoardsTitle.addEventListener("click", () => {
    displayBoards(railBoardList.hidden);
    preference.onToggle(!railBoardList.hidden);
  });
}
const expandedBoardKey = () => "loom-chat-expanded-board:" + chatId;
let expandedBoard;
let followedBoardTop = null;
function boardListAtBottom() {
  if (!railBoardList.clientHeight) return followedBoardTop !== null;
  return railBoardList.scrollHeight - railBoardList.clientHeight - railBoardList.scrollTop <= 2;
}
function showLatestBoard() {
  if (!railBoardList.clientHeight) return;
  railBoardList.scrollTop = railBoardList.scrollHeight;
  followedBoardTop = railBoardList.scrollTop;
}
// Keep the bottom in view while new cards mount and the sidebar settles.
const boardListLayout = railBoardList && new ResizeObserver(showLatestBoard);
function followBoardListBottom() {
  followedBoardTop = 0;
  boardListLayout.observe(railBoardList);
  for (const card of railBoardList.children) boardListLayout.observe(card);
  showLatestBoard();
}
function releaseBoardList() {
  boardListLayout.disconnect();
  followedBoardTop = null;
}
if (railBoardList) {
  railBoardList.addEventListener("pointerdown", releaseBoardList);
  railBoardList.addEventListener("keydown", releaseBoardList);
  railBoardList.addEventListener("scroll", () => {
    if (!railBoardList.clientHeight) return;
    if (boardListAtBottom()) {
      // Follow the tail across rail resizes once the reader scrolls back to it.
      if (followedBoardTop === null && !expandedBoard) followBoardListBottom();
      else followedBoardTop = railBoardList.scrollTop;
    } else if (followedBoardTop !== null && railBoardList.scrollTop < followedBoardTop - 1) releaseBoardList();
  }, {passive: true});
}
const boardObserver = railBoardList && new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (!isIntersecting || !target.isConnected || phoneNavigation.matches) continue;
    boardObserver.unobserve(target);
    openBoardView(target, chatId, target.dataset.boardId, railBoardControls(target.parentElement));
  }
}, {root: railBoardList, rootMargin: "160px 0px"});

function labelBoardControl(button, label) {
  button.title = label;
  setButtonLabel(button, label);
}
function labelBoardExpansion(button, expanded) {
  labelBoardControl(button, expanded ? "返回画板列表" : "在栏内展开");
  button.setAttribute("aria-expanded", String(expanded));
  button.replaceChildren(LoomIcons.create(expanded ? "shrink" : "panel-left"));
}
function setBoardExpanded(card, expanded) {
  if (card.hasAttribute("data-expanded") === expanded) return;
  card.toggleAttribute("data-expanded", expanded);
  const button = card.querySelector(".board-rail-expand");
  if (button) labelBoardExpansion(button, expanded);
}
function saveExpandedBoard(selection) {
  expandedBoard = selection;
  saveLocalSetting(expandedBoardKey(), selection ? JSON.stringify(selection) : null);
}
function railBoardControls(card) {
  const jump = element("button", "board-icon board-source");
  jump.type = "button";
  labelBoardControl(jump, "回到原消息");
  jump.append(LoomIcons.create("message-square-reply"));
  jump.setAttribute("aria-controls", "messageScroll");
  jump.onclick = () => revealBoardSource(card, jump);

  const expand = element("button", "board-icon board-rail-expand");
  expand.type = "button";
  expand.setAttribute("aria-controls", "railBoardList");
  labelBoardExpansion(expand, card.hasAttribute("data-expanded"));
  expand.onclick = () => {
    releaseBoardList();
    const id = card.dataset.boardId;
    if (card.hasAttribute("data-expanded")) {
      const selection = expandedBoard;
      saveExpandedBoard(null);
      setBoardExpanded(card, false);
      if (selection?.latest && selection.id !== id) followBoardListBottom();
      else railBoardList.scrollTop = selection?.top || 0;
    } else {
      saveExpandedBoard({id, latest: card === railBoardList.lastElementChild, top: railBoardList.scrollTop});
      setBoardExpanded(card, true);
      railBoardList.scrollTop = 0;
    }
  };
  return [jump, expand];
}

function resetRailBoards(index) {
  if (!railBoardList) return;
  boardObserver.disconnect();
  releaseBoardList();
  expandedBoard = undefined;
  railBoardList.replaceChildren();
  railBoardList.scrollTop = 0;
  // Keep the split until the first index arrives. On a return visit, restore
  // the destination's own list immediately, including a known empty list.
  if (index !== undefined) syncRailBoards(index);
}

function syncRailBoards(index) {
  if (!railBoardList) return;
  const lastBoard = railBoardList.lastElementChild;
  const latestId = index.at(-1)?.id;
  // A resize can move the bottom while leaving scrollTop at the last followed position.
  const stillAtFollowedTop = followedBoardTop !== null && Math.abs(railBoardList.scrollTop - followedBoardTop) <= 1;
  const followTail = !lastBoard || (lastBoard.dataset.boardId !== latestId && (stillAtFollowedTop || boardListAtBottom()));
  if (expandedBoard === undefined && index.length) {
    try { expandedBoard = JSON.parse(readLocalSetting(expandedBoardKey())); } catch { expandedBoard = null; }
    // Older preferences only stored the board ID and the list scroll position.
    if (expandedBoard?.id && expandedBoard.latest === undefined)
      saveExpandedBoard({...expandedBoard, latest: expandedBoard.id === latestId});
  }
  const expandedId = expandedBoard?.latest ? latestId : expandedBoard?.id;
  const existing = new Map(Array.from(railBoardList.children, card => [card.dataset.boardId, card]));
  let previous = null;
  for (const {id, messageId, sequence} of index) {
    let card = existing.get(id);
    if (!card) {
      card = element("article", "rail-board-card");
      card.dataset.boardId = id;
      const slot = element("loom-chat-board");
      slot.dataset.boardId = id;
      slot.setAttribute("data-manual-replay", "");
      card.append(slot);
      boardObserver.observe(slot);
    }
    setBoardExpanded(card, id === expandedId);
    existing.delete(id);
    card.dataset.messageId = messageId;
    card.dataset.sequence = sequence;
    const next = previous ? previous.nextElementSibling : railBoardList.firstElementChild;
    if (card !== next) railBoardList.insertBefore(card, next);
    previous = card;
  }
  for (const card of existing.values()) {
    boardObserver.unobserve(card.querySelector("loom-chat-board"));
    card.remove();
  }
  $("railBoards").hidden = !index.length;
  if (lastBoard !== previous) {
    releaseBoardList();
    if (previous && followTail && !railBoardList.querySelector(":scope > [data-expanded]")) followBoardListBottom();
  }
}

let boardJump = 0;
async function revealBoardSource(card, button) {
  const jump = ++boardJump;
  const id = card.dataset.messageId;
  button.disabled = true;
  labelBoardControl(button, "正在定位…");
  let label = "回到原消息";
  try {
    if (document.fullscreenElement?.contains(button)) {
      await document.exitFullscreen();
      if (jump !== boardJump || !card.isConnected) return;
    }
    while (!messageNodes.has(id) && historyBefore > Number(card.dataset.sequence)) {
      const before = historyBefore;
      await loadOlderMessages();
      if (jump !== boardJump || !card.isConnected) return;
      if (historyBefore === before) break;
    }
    const row = messageNodes.get(id)?.row;
    if (row) {
      const target = row.querySelector('loom-chat-board[data-board-id="' + card.dataset.boardId + '"]') || row;
      messageScroll.scrollTop += messageOffset(target) - 8;
      updateFollowing();
      messageScroll.focus({preventScroll: true});
    } else label = "重试定位原消息";
  } catch {
    label = "重试定位原消息";
  } finally {
    button.disabled = false;
    labelBoardControl(button, jump === boardJump ? label : "回到原消息");
  }
}
function renderAnswer(target, text, renderDiagrams = true, boardChat) {
  const fragment = document.createDocumentFragment();
  const diagrams = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let paragraph = [];
  let list;
  let code;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const node = element("p");
    attachInline(node, paragraph.join("\n"));
    fragment.append(node);
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const fence = answerFence.exec(line);
    if (code) {
      if (fence?.[1].startsWith(code.marker) && !fence[2].trim()) {
        if (renderDiagrams && code.language === "mermaid" && code.node.textContent.trim()) {
          const nextLine = lines.slice(index + 1).find((line) => line.trim()) || "";
          diagrams.push([code.node.parentElement, diagramTitle(code.node.textContent.trim(), code.previousBlock, nextLine)]);
        }
        if (boardChat && code.language === "loom-board" && /^[a-f0-9]{24}$/.test(code.node.textContent.trim())) {
          const id = code.node.textContent.trim();
          const slot = document.createElement("loom-chat-board");
          slot.dataset.boardId = id;
          slot.textContent = "正在打开画板…";
          code.node.parentElement.replaceWith(slot);
          openBoardView(slot, boardChat, id);
        }
        if (boardChat && code.language === "loom-board-replay" && /^(?:first-)?[a-f0-9]{24}$/.test(code.node.textContent.trim())) {
          const id = code.node.textContent.trim();
          // Older replies included a separate replay fence after the board.
          const block = code.node.parentElement;
          if (code.previousBlock?.matches("loom-chat-board")) block.remove();
          else {
            const slot = document.createElement("loom-chat-board");
            block.replaceWith(slot);
            api(chatPath("boards", boardChat) + "?replay=" + id).then(snapshot => {
              slot.dataset.boardId = snapshot.id;
              openBoardView(slot, boardChat, snapshot.id);
            }).catch(error => {
              if (error.status === 404) slot.remove();
              else slot.textContent = "画板加载失败，请刷新后重试。";
            });
          }
        }
        code = undefined;
      } else {
        code.node.append(`${line}\n`);
      }
      continue;
    }
    if (fence) {
      flushParagraph();
      list = undefined;
      const node = element("code");
      code = { node, marker: fence[1], language: fence[2].trim().split(/\s+/, 1)[0].toLowerCase(),
        previousBlock: fragment.lastElementChild };
      const pre = element("pre");
      pre.append(node);
      fragment.append(pre);
      continue;
    }
    const opening = line.trim();
    if (opening === "\\[" || opening === "$$") {
      const closing = opening === "\\[" ? "\\]" : "$$";
      let end = index + 1;
      while (end < lines.length && lines[end].trim() !== closing && !answerFence.test(lines[end])) end++;
      if (lines[end]?.trim() === closing) {
        flushParagraph();
        list = undefined;
        appendFormula(fragment, lines.slice(index, end + 1).join("\n").trim());
        index = end;
        continue;
      }
    }
    const listItem = answerListItem.exec(line);
    if (listItem) {
      flushParagraph();
      const type = listItem[2] ? "ol" : "ul";
      if (!list || list.localName !== type) {
        list = element(type);
        if (listItem[2]) list.start = Number(listItem[2]);
        fragment.append(list);
      }
      const item = element("li");
      attachInline(item, listItem[3]);
      list.append(item);
      continue;
    }
    list = undefined;
    const heading = answerHeading.exec(line);
    if (heading) {
      flushParagraph();
      const node = element(`h${Math.min(heading[1].length + 1, 6)}`);
      attachInline(node, heading[2]);
      fragment.append(node);
    } else if (!line.trim()) {
      flushParagraph();
    } else {
      const table = renderTable(lines, index);
      if (table) {
        flushParagraph();
        fragment.append(table.container);
        index = table.end - 1;
      } else {
        paragraph.push(line);
      }
    }
  }
  flushParagraph();
  releaseDiagrams(target);
  target.replaceChildren(fragment);
  for (const [block, title] of diagrams) diagramQueue = diagramQueue.then(() => renderDiagram(block, title));
}

function enableImagePreview(link, name, diagramBlob) {
  link.setAttribute("aria-haspopup", "dialog");
  link.addEventListener("click", (event) => {
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    showImagePreview(link, name, diagramBlob);
  });
}

function showImagePreview(link, name, diagramBlob) {
  if (imagePreview.open) return;
  clearDiagramPreview();
  const isDiagram = Boolean(diagramBlob);
  const previewUrl = new URL(link.href);
  if (isDiagram) diagramPreviewUrl = URL.createObjectURL(diagramBlob);
  else previewUrl.searchParams.set("preview", "1");
  imagePreview.classList.toggle("diagram-preview", isDiagram);
  diagramZoomControls.hidden = !isDiagram;
  diagramZoomIn.disabled = diagramZoomOut.disabled = diagramFit.disabled = true;
  imagePreviewContent.tabIndex = isDiagram ? 0 : -1;
  imagePreviewImage.alt = isDiagram ? name : "";
  imagePreviewImage.draggable = !isDiagram;
  setText($("imagePreviewTitle"), name);
  const download = $("imagePreviewDownload");
  download.href = diagramPreviewUrl || link.href;
  download.download = isDiagram ? diagramFileName(name) : name;
  imagePreviewImage.hidden = true;
  showError("imagePreviewStatus", "正在加载图片…", true);
  link.focus({ preventScroll: true });
  imagePreview.showModal();
  imagePreviewImage.src = diagramPreviewUrl || previewUrl;
}

function sizeDiagram(zoom = diagramZoom) {
  if (!imagePreview.open || !diagramPreviewUrl || imagePreviewImage.hidden) return;
  const viewport = imagePreviewContent;
  const image = imagePreviewImage;
  const fit = Math.min(1, viewport.offsetWidth / image.naturalWidth, viewport.offsetHeight / image.naturalHeight);
  if (!(fit > 0)) return;
  const bounds = viewport.getBoundingClientRect();
  const before = image.getBoundingClientRect();
  const centerX = (bounds.left + viewport.clientWidth / 2 - before.left) / before.width;
  const centerY = (bounds.top + viewport.clientHeight / 2 - before.top) / before.height;
  const maxZoom = 2 / fit;
  diagramZoom = Math.max(1, Math.min(maxZoom, zoom));
  image.style.width = `${image.naturalWidth * fit * diagramZoom}px`;
  const after = image.getBoundingClientRect();
  viewport.scrollLeft += after.left + after.width * centerX - bounds.left - viewport.clientWidth / 2;
  viewport.scrollTop += after.top + after.height * centerY - bounds.top - viewport.clientHeight / 2;
  viewport.classList.toggle("can-pan", viewport.scrollWidth > viewport.clientWidth || viewport.scrollHeight > viewport.clientHeight);
  diagramZoomIn.disabled = diagramZoom >= maxZoom;
  diagramZoomOut.disabled = diagramFit.disabled = diagramZoom <= 1;
}

function stopDiagramPan() {
  const pan = diagramPan;
  diagramPan = undefined;
  imagePreviewContent.classList.remove("panning");
  if (pan && imagePreviewContent.hasPointerCapture(pan.id)) imagePreviewContent.releasePointerCapture(pan.id);
}

function clearDiagramPreview() {
  stopDiagramPan();
  if (diagramPreviewUrl) URL.revokeObjectURL(diagramPreviewUrl);
  diagramPreviewUrl = undefined;
  diagramZoom = 1;
  imagePreviewImage.style.removeProperty("width");
  imagePreviewContent.classList.remove("can-pan");
  imagePreviewContent.scrollTo(0, 0);
}

diagramZoomIn.addEventListener("click", () => sizeDiagram(diagramZoom * 1.5));
diagramZoomOut.addEventListener("click", () => sizeDiagram(diagramZoom / 1.5));
diagramFit.addEventListener("click", () => sizeDiagram(1));
window.addEventListener("resize", () => sizeDiagram());
imagePreviewContent.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || event.pointerType === "touch" || !imagePreviewContent.classList.contains("can-pan")) return;
  diagramPan = { id: event.pointerId, x: event.clientX, y: event.clientY,
    left: imagePreviewContent.scrollLeft, top: imagePreviewContent.scrollTop };
  imagePreviewContent.setPointerCapture(event.pointerId);
  imagePreviewContent.classList.add("panning");
  event.preventDefault();
});
imagePreviewContent.addEventListener("pointermove", (event) => {
  if (diagramPan?.id !== event.pointerId) return;
  imagePreviewContent.scrollTo(diagramPan.left + diagramPan.x - event.clientX,
    diagramPan.top + diagramPan.y - event.clientY);
});
for (const phase of ["pointerup", "pointercancel", "lostpointercapture"]) {
  imagePreviewContent.addEventListener(phase, (event) => {
    if (diagramPan?.id === event.pointerId) stopDiagramPan();
  });
}

$("imagePreviewClose").addEventListener("click", () => imagePreview.close());
imagePreview.addEventListener("close", () => {
  if (imagePreview.open) return;
  showError("imagePreviewStatus");
  imagePreviewImage.removeAttribute("src");
  $("imagePreviewDownload").removeAttribute("href");
  clearDiagramPreview();
});
imagePreviewImage.addEventListener("load", () => {
  if (!imagePreview.open) return;
  imagePreviewImage.hidden = false;
  showError("imagePreviewStatus");
  sizeDiagram();
});
imagePreviewImage.addEventListener("error", () => {
  if (!imagePreview.open) return;
  imagePreviewImage.hidden = true;
  showError("imagePreviewStatus", "图片无法预览，可以下载后查看。");
});

function attachmentChip(file, onRemove, owner = chatId) {
  const name = file.name || "下载附件";
  const canPreview = previewableImageExtension.test(name.trimEnd());
  const icon = $(canPreview || /\.svg$/i.test(name.trimEnd()) ? "attachmentImageIcon" : "attachmentFileIcon");
  const item = element("li", "attachment-chip");
  const label = element(onRemove ? "span" : "a", "attachment-label");
  label.append(icon.content.cloneNode(true), element("span", "attachment-name", name));
  item.append(label);
  if (onRemove) {
    const remove = element("button", "quiet attachment-remove");
    remove.append(LoomIcons.create("x"));
    remove.type = "button";
    remove.setAttribute("aria-label", `移除附件 ${name}`);
    remove.addEventListener("click", onRemove);
    item.append(remove);
  } else {
    label.href = file.url || "/api/" + chatPath("attachment/" + encodeURIComponent(file.id), owner);
    label.download = file.name || "";
    if (canPreview) enableImagePreview(label, name);
  }
  return item;
}

function renderBoardReferences(list, refs, owner, board, draft = false) {
  const signature = JSON.stringify([owner, refs]);
  if (list.dataset.references === signature) return;
  list.dataset.references = signature;
  list.replaceChildren();
  list.hidden = !refs.length;
  for (const ref of refs) {
    const ids = board.selectionIds(ref);
    const labels = board.referenceLabels(owner, ref, api, chatPath, draft && !ref.changed);
    for (const id of ids.length ? ids : [null]) {
      const chip = element("li", "attachment-chip board-reference");
      chip.toggleAttribute("data-changed", Boolean(ref.changed));
      const label = element("span", "attachment-label");
      const copy = element("span", "board-reference-copy");
      const name = element("span", "attachment-name", id || "画板");
      const boardLabel = (ref.changed ? "画板改动" : "整张画板") + " · 第 " + ref.revision + " 版";
      const source = element("small", "attachment-name", id ? "画板" : boardLabel);
      copy.append(name, source);
      label.append(LoomIcons.create("layers"), copy);
      chip.append(label);
      let remove;
      if (draft) {
        remove = element("button", "quiet attachment-remove");
        remove.type = "button";
        remove.append(LoomIcons.create("x"));
        remove.setAttribute("aria-label", "移除画板引用");
        remove.disabled = Boolean(pendingSend()) || recording?.phase === "finishing";
        remove.onclick = () => {
          if (ids.length <= 1) dismissBoardChange(owner, ref);
          if (!ref.changed) board.removeReference(owner, ref.id, id);
          renderDraftBoardReferences();
        };
        chip.append(remove);
      }
      list.append(chip);
      labels.then(({title, labels}) => {
        name.textContent = labels.get(id) || (id ? id : title);
        if (id) source.textContent = title;
        chip.title = [title, labels.get(id), "第 " + ref.revision + " 版"].filter(Boolean).join(" · ");
        remove?.setAttribute("aria-label", "移除画板引用 " + chip.title);
      }).catch(() => { chip.title = "画板 " + ref.id + " · 第 " + ref.revision + " 版"; });
    }
  }
}

const omittedBoardPrefix = owner => "loom-board-omitted:" + owner + ":";
function omittedBoardRevision(key) {
  const stored = Number(readLocalSetting(key));
  // Older pages kept dismissals in the tab. Preserve them when that tab first sees the board again.
  const tab = Number(sessionStorage.getItem(key));
  if (tab > stored) saveLocalSetting(key, String(tab));
  return Math.max(stored, tab);
}
function dismissBoardChange(owner, ref) {
  const key = omittedBoardPrefix(owner) + ref.id;
  if (ref.revision <= omittedBoardRevision(key)) return;
  const value = String(ref.revision);
  if (!saveLocalSetting(key, value)) sessionStorage.setItem(key, value);
}
function visibleBoardChanges(owner) {
  return (chatDraft(owner).boardChanges ?? []).filter(ref =>
    ref.revision > omittedBoardRevision(omittedBoardPrefix(owner) + ref.id));
}
window.addEventListener("loom-board-change", ({detail: {chat, id, revision}}) => {
  const draft = chatDraft(chat);
  draft.boardChanges = [{id, revision, selected: null}, ...(draft.boardChanges ?? []).filter(ref => ref.id !== id)];
  if (chat === chatId) renderDraftBoardReferences();
});
function renderDraftBoardReferences() {
  const owner = chatId, group = $("draftBoardContext"), list = $("draftBoardRefs");
  if (!authenticated || (!chatDraft(owner).boardChanges?.length && !sessionStorage.getItem("loom-board:" + owner) && !boardLoad)) {
    group.hidden = true;
    return;
  }
  boardModule().then(board => {
    if (owner !== chatId || !authenticated) return;
    const refs = board.draftReferences(owner);
    for (const change of visibleBoardChanges(owner)) {
      if (!refs.some(ref => ref.id === change.id && ref.revision >= change.revision)) refs.push({...change, changed: true});
    }
    group.hidden = !refs.length;
    renderBoardReferences(list, refs, owner, board, true);
  });
}
window.addEventListener("loom-board-selection", event => {
  if (event.detail === chatId) renderDraftBoardReferences();
});

function newMessage(card) {
  const row = element("li", "message");
  const time = element("time", "message-time");
  time.hidden = true;
  const body = element("div", "message-body");
  const audio = element("div", "message-voice");
  const voiceFallback = element("span", "", "语音消息");
  audio.append(voiceFallback);
  const content = element("div", "message-text");
  const artifacts = element("div", "message-artifacts");
  artifacts.hidden = true;
  const attachments = element("ul", "attachment-list message-attachments");
  attachments.setAttribute("aria-label", "附件");
  const boardRefs = element("ul", "attachment-list message-attachments");
  boardRefs.setAttribute("aria-label", "随消息发送的画板引用");
  boardRefs.hidden = true;
  const corrections = element("div", "message-corrections");
  const correctionList = element("ul");
  corrections.append(element("p", "", "补充"), correctionList);
  const footer = element("div", "message-meta");
  const details = element("div", "message-meta-details");
  const state = element("div", "message-state");
  const status = element("span", "message-state-label");
  status.setAttribute("role", "status");
  const statusText = element("span");
  const dots = element("span", "processing-dots");
  dots.setAttribute("aria-hidden", "true");
  status.append(statusText, dots);
  const promote = element("button", "quiet message-action message-promote", "插队");
  promote.type = "button";
  promote.setAttribute("aria-description", "排到普通待处理消息前面");
  const cancel = element("button", "quiet message-action message-cancel", "取消");
  cancel.type = "button";
  cancel.setAttribute("aria-label", "取消这条消息的调用");
  const error = element("span", "error message-state-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  state.append(status, promote, cancel, error);
  body.append(attachments, boardRefs, audio, content, artifacts, corrections);
  details.append(state);
  footer.append(details, time);
  row.append(body, footer);
  const node = { card, row, footer, details, time, audio, voiceFallback, content, attachments, boardRefs, artifacts, corrections, correctionList, state, statusText, dots, promote, cancel, error };
  promote.addEventListener("click", () => actOnMessage(node, "promote"));
  cancel.addEventListener("click", () => actOnMessage(node, "cancel"));
  return node;
}

async function actOnMessage(node, action) {
  if (!authenticated || node[action].hidden || node[action].disabled) return;
  const generation = session;
  const owner = node.card?.id ?? chatId;
  const current = () => node.row.isConnected && (node.card || generation === session);
  const messageId = node.row.dataset.id.slice(0, -"-user".length);
  node.promote.disabled = node.cancel.disabled = true;
  node.error.hidden = true;
  try {
    await api(chatPath(`messages/${action}`, owner), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId }),
      failure: action === "cancel" ? "取消失败，请重试。" : "插队失败，请重试。",
    });
    if (!current()) return;
    if (action === "cancel") {
      node.cancelled = true;
      node.unanswered = node.cancellable = false;
      updateMessageState(node, false, false);
    } else if (!node.promote.hidden) {
      updateMessageState(node, false, true, true);
    }
    if (owner === chatId) callQueue?.refresh();
  } catch (error) {
    if (!current()) return;
    if (error.status === 401) leaveChat(signInExpired);
    else {
      setText(node.error, error.message);
      node.error.hidden = false;
    }
  } finally {
    if (current()) {
      if (!node.card) { stopPolling(); await refreshState(); }
      if (current()) node.promote.disabled = node.cancel.disabled = false;
    }
  }
}

function updateMessage(node, data) {
  node.message = data;
  const owner = node.card?.id ?? chatId;
  const media = node.card?.media ?? mediaNodes;
  const user = data.role === "user";
  node.row.dataset.role = data.role;
  if (node.at !== data.at) {
    const date = new Date(data.at || NaN);
    node.time.hidden = !Number.isFinite(date.getTime());
    if (!node.time.hidden) {
      node.time.dateTime = date.toISOString();
      setText(node.time, timeFormat.format(date));
    } else {
      node.time.removeAttribute("datetime");
      setText(node.time, "");
    }
    node.at = data.at;
  }
  const text = data.text || "";
  if (node.text !== text) {
    if (user) setText(node.content, text);
    else renderAnswer(node.content, text, true, owner);
    node.content.hidden = !text;
    node.text = text;
  }
  const corrections = Array.isArray(data.corrections) ? data.corrections : [];
  const artifacts = data.artifacts ?? [];
  const artifactIds = artifacts.map(item=>item.id).join(",");
  if (artifactIds !== node.artifactIds) {
    node.artifacts.replaceChildren(...artifacts.map(item=>{
      const button = element("button","artifact-card");
      button.type = "button";
      button.setAttribute("aria-haspopup","dialog");
      button.append(element("strong","",item.title),element("span","","制品第 "+item.version+" 版"));
      button.addEventListener("click",()=>openArtifactViewer(item,button));
      return button;
    }));
    node.artifacts.hidden = !artifacts.length;
    node.artifactIds = artifactIds;
  }
  const correctionSignature = JSON.stringify(corrections);
  if (node.correctionSignature !== correctionSignature) {
    node.correctionList.replaceChildren(...corrections.map((correction) => element("li", "", correction)));
    node.corrections.hidden = !corrections.length;
    node.correctionSignature = correctionSignature;
  }
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  const attachmentSignature = JSON.stringify(attachments);
  if (node.attachmentSignature !== attachmentSignature) {
    node.attachments.replaceChildren(...attachments.filter((file) => file.id).map((file) => attachmentChip(file, null, owner)));
    node.attachments.hidden = !node.attachments.childElementCount;
    node.attachmentSignature = attachmentSignature;
  }
  const audio = data.audio;
  const ref = user && data.board;
  const refSignature = JSON.stringify(ref || null);
  if (node.refSignature !== refSignature) {
    node.refSignature = refSignature;
    if (ref) boardModule().then(board => {
      if (node.refSignature === refSignature)
        renderBoardReferences(node.boardRefs, [ref, ...(ref.alsoSelected || []), ...(ref.alsoChanged || []).map(change => ({...change, changed: true}))], owner, board);
    });
    else { node.boardRefs.hidden = true; delete node.boardRefs.dataset.references; node.boardRefs.replaceChildren(); }
  }
  if (publicSession && (audio?.url || attachments.some((file) => file.url))) {
    media.add(node);
    node.refreshMediaAt = Date.now() + mediaRefreshInterval;
  } else {
    media.delete(node);
  }
  const source = audio?.id && audio.playable !== false ? audio.url || "/api/" + chatPath("audio/" + encodeURIComponent(audio.id), owner) : "";
  const showPlayer = source || (Number.isFinite(audio?.durationSeconds) && audio.durationSeconds > 0);
  if (node.voicePlayer && (!showPlayer || node.audioId !== audio?.id)) {
    node.voicePlayer.dispose();
    node.voicePlayer = undefined;
  }
  if (showPlayer) {
    if (!node.voicePlayer) {
      node.voicePlayer = LoomVoicePlayer.create();
      node.audio.prepend(node.voicePlayer.element);
    }
    node.voicePlayer.update(source, audio.durationSeconds);
  }
  node.audioId = audio?.id;
  node.voiceLabel = audio ? audio.error || voiceLabels.get(audio.state) || "" : null;
  node.row.classList.toggle("voice-message", Boolean(audio));
  node.voiceInProgress = !audio?.error && activeVoiceStates.has(audio?.state);
  node.voiceFallback.hidden = !audio || Boolean(source || text || node.attachments.childElementCount || corrections.length);
  node.audio.hidden = !showPlayer && node.voiceFallback.hidden;
  node.cancelled = user && data.cancelled === true;
  node.cancellable = user && data.cancellable === true;
  node.unanswered = node.cancellable || (user && (data.queued === true || data.processing === true || data.waitingToResume === true));
  const processing = node.unanswered && data.id === `${node.card ? node.card.activeMessageId : activeMessageId}-user`;
  const waiting = node.unanswered && data.id === `${node.card ? node.card.suspendedMessageId : suspendedMessageId}-user`;
  const queued = node.unanswered && data.queued === true && !processing && !waiting;
  updateMessageState(node, processing, queued, data.priority === true, waiting);
}

function updateMessageState(node, processing, queued, priority, waiting = false) {
  node.row.classList.toggle("processing", processing);
  node.row.classList.toggle("waiting-to-resume", waiting);
  node.cancel.hidden = !node.cancellable;
  const queueLabel = queued ? (priority ? "优先排队中" : "等待处理") : "";
  const status = node.cancelled ? "已取消" : waiting ? "等待继续" :
    node.voiceLabel || (processing ? "处理中" : queueLabel);
  const inProgress = !node.cancelled && !waiting && (node.voiceLabel ? node.voiceInProgress : processing);
  node.state.hidden = !status && node.cancel.hidden && !queued;
  node.details.hidden = node.state.hidden;
  node.footer.hidden = node.details.hidden && node.time.hidden;
  setText(node.statusText, status);
  setText(node.dots, inProgress ? "..." : "");
  node.promote.hidden = !queued || priority;
  if (node.promote.hidden && node.cancel.hidden) node.error.hidden = true;
}

function removeMessage(row, nodes = messageNodes) {
  const node = nodes.get(row.dataset.id);
  node.voicePlayer?.dispose();
  (node.card?.media ?? mediaNodes).delete(node);
  nodes.delete(row.dataset.id);
  releaseDiagrams(row);
  row.remove();
}

// The reader returns complete groups, including progress and any follow-ups published
// after the final answer. Polling and history can deliver those groups in different batches.
function orderMessageRows(list, nodes) {
  const entries = Array.from(nodes.values()).sort((a, b) =>
    a.message.sequence - b.message.sequence || a.groupIndex - b.groupIndex);
  let next = list.firstElementChild;
  for (const {row} of entries) {
    if (row === next) next = row.nextElementSibling;
    else if (row.parentNode === list && list.moveBefore) list.moveBefore(row, next);
    else list.insertBefore(row, next);
  }
}

function renderMessagePage(messages, card) {
  const nodes = card?.nodes ?? messageNodes, list = card?.list ?? messageList;
  if (!messages.length) return;
  const ids = new Set();
  let from = Infinity, through = -Infinity, orderChanged = false;
  let previousSequence, groupIndex, finalAnswerSequence;
  for (const message of messages) {
    groupIndex = previousSequence === message.sequence ? groupIndex + 1 : 0;
    previousSequence = message.sequence;
    ids.add(message.id);
    from = Math.min(from, message.sequence);
    through = Math.max(through, message.sequence);
    let node = nodes.get(message.id);
    if (!node) {
      node = newMessage(card);
      node.row.dataset.id = message.id;
      nodes.set(message.id, node);
    }
    if (node.message?.sequence !== message.sequence || node.groupIndex !== groupIndex) orderChanged = true;
    node.groupIndex = groupIndex;
    // Linked updates after the final answer are follow-up messages and use body type.
    if (message.role === "assistant" && !message.replyTo) finalAnswerSequence = message.sequence;
    node.row.classList.toggle("message-progress", Boolean(message.replyTo) && finalAnswerSequence !== message.sequence);
    if (node.message?.sequence !== message.sequence) node.row.dataset.sequence = message.sequence;
    updateMessage(node, message);
  }
  for (const [id, node] of nodes) {
    if (node.message.sequence >= from && node.message.sequence <= through && !ids.has(id)) {
      removeMessage(node.row, nodes);
      orderChanged = true;
    }
  }
  if (orderChanged) orderMessageRows(list, nodes);
  if (!card) $("emptyChat").hidden = true;
}

function* messageGroups(messages) {
  for (let i = 0; i < messages.length;) {
    const start = i++;
    while (i < messages.length && messages[i].sequence === messages[start].sequence) i++;
    yield messages.slice(start, i);
  }
}

function prependMessagePage(messages, card) {
  const nodes = card?.nodes ?? messageNodes;
  for (const group of messageGroups(messages)) {
    if (group.some(message => !nodes.has(message.id))) renderMessagePage(group, card);
  }
}

function createCardMessages(id, list) {
  const card = {id, list, nodes: new Map(), media: new Set()};
  let refreshBefore = Infinity;
  return {
    read: (path, signal) => readMessagePage(path, signal, id),
    groups: messageGroups,
    prepend: messages => prependMessagePage(messages, card),
    render(batches, older, state) {
      card.activeMessageId = state.activeMessageId;
      card.suspendedMessageId = state.suspendedMessageId;
      if (older) {
        for (const group of messageGroups(older.messages)) {
          if (group.some(message => card.nodes.has(message.id))) renderMessagePage(group, card);
        }
        refreshBefore = older.nextBefore ?? Infinity;
      }
      for (const batch of batches) if (batch?.length) renderMessagePage(batch, card);
    },
    olderSequence(batches) {
      const now = Date.now();
      const refreshed = new Set(batches.flatMap(batch => (batch ?? []).map(message => message.sequence)));
      const candidates = [];
      for (const node of card.nodes.values()) {
        const sequence = Number(node.row.dataset.sequence);
        if (!refreshed.has(sequence) && (node.unanswered || (card.media.has(node) && node.refreshMediaAt <= now))) candidates.push(sequence);
      }
      candidates.sort((a, b) => b - a);
      return candidates.find(sequence => sequence < refreshBefore) ?? candidates[0];
    },
    dispose() {
      while (list.firstElementChild) removeMessage(list.firstElementChild, card.nodes);
    },
  };
}

async function refreshHistoryMedia(request) {
  // The current page is refreshed by polling. Older public links also expire.
  if (document.hidden) return;
  const now = Date.now();
  for (const node of mediaNodes) {
    if (node.refreshMediaAt > now) continue;
    try {
      const before = Number(node.row.dataset.sequence) + 1;
      const page = await readMessagePage(`history?before=${before}`, request.signal);
      if (request !== poll) return;
      for (const message of page.messages) {
        const existing = messageNodes.get(message.id);
        if (existing) updateMessage(existing, message);
      }
    } catch {
      node.refreshMediaAt = now + 30_000;
    }
    break;
  }
}

function pendingSend() {
  if (recording?.pending) return "voice";
  if (chatDrafts.get(chatId)?.pending) return "message";
}

function canSendMessage(destination = chatId) {
  return authenticated && !chatDrafts.get(destination)?.modeSave && !pendingSend() && !toolbarAction && !["starting", "finishing"].includes(recording?.phase);
}

function setButtonLabel(button, label) {
  if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
}

function setSendingIcon(button, pending) {
  const spinner = button.querySelector(".loom-loading-spinner");
  if (Boolean(spinner) === pending) return;
  button.firstElementChild.toggleAttribute("hidden", pending);
  if (pending) button.append(window.LoomLoading.icon());
  else spinner.remove();
}

function currentRecordButton() {
  if (!inlineVoice.hidden) return inlineRecordButton();
  if (!interactiveBusinessPage()) return recordButton;
  const id = $("businessVoicePanel").dataset.session ?? "main";
  return $("businessCanvas").querySelector(`.bc-voice-button[data-session="${CSS.escape(id)}"]`) ?? recordButton;
}

function voiceInComposer() {
  return mainChatWindow.open || workspacePage === "chat" || (interactiveBusinessPage() && chatBeforePanel !== undefined && !composerSlot.hidden);
}

function inlineRecordButton() {
  return inlineVoice.parentElement === businessToolbarVoice ? businessToolbarRecord : recordButton;
}

function closeInlineVoice() {
  if (inlineVoice.hidden) return;
  const restore = inlineVoice.contains(document.activeElement) || document.activeElement === document.body;
  inlineVoice.hidden = true;
  voiceRecipients.hidden = true;
  delete inlineVoice.dataset.recipient;
  inlineVoice.removeAttribute("data-opening");
  showError("inlineVoiceNotice");
  syncVoiceSurface();
  const button = phoneActivityDrawer?.hasAttribute("data-folded") ? $("phoneActivityToggle") : inlineRecordButton();
  if (restore && button.getClientRects().length) button.focus({preventScroll:true});
}

function renderVoiceRecipients() {
  if (nextChatEntriesRead === Infinity) {
    voiceRecipients.replaceChildren(...registeredChats.map(id => {
      const option = element("button", "quiet", id);
      option.type = "button";
      option.dataset.id = id;
      return option;
    }));
  } else if (chatEntriesRequest) {
    voiceRecipients.replaceChildren(element("p", "", "正在读取会话…"));
  } else {
    const retry = element("button", "quiet", "重新读取会话");
    retry.type = "button";
    voiceRecipients.replaceChildren(retry);
  }
}

inlineVoice.addEventListener("keydown", event => {
  if (!voiceRecipients.hidden && event.key === "Escape") {
    event.preventDefault();
    closeInlineVoice();
  }
});
document.addEventListener("pointerdown", event => {
  if (!voiceRecipients.hidden && !inlineVoice.contains(event.target)) closeInlineVoice();
});
voiceRecipients.addEventListener("click", event => {
  const option = event.target.closest("button");
  if (!option || !authenticated || recording) return;
  if (!option.dataset.id) {
    nextChatEntriesRead = 0;
    refreshChatEntries();
    renderVoiceRecipients();
    return;
  }
  showInlineRecorder(inlineRecordButton(), "workspace", option.dataset.id);
});

function openInlineVoice(event) {
  const button = event.currentTarget;
  if (button.disabled || !authenticated) return;
  const inChat = button === recordButton && voiceInComposer();
  if (!recording && !inChat && workspacePage !== "business") {
    expandInlineVoice(button);
    voiceRecipients.hidden = false;
    refreshChatEntries();
    renderVoiceRecipients();
    syncVoiceSurface();
    (voiceRecipients.querySelector("button") ?? inlineVoice).focus({preventScroll:true});
    return;
  }
  showInlineRecorder(button, inChat ? "chat" : "workspace", recording?.chatId ?? (inChat ? chatId : "main"));
}

function expandInlineVoice(button) {
  if (button.parentElement !== inlineVoice.parentElement) button.parentElement.append(inlineVoice);
  inlineVoice.hidden = false;
  inlineVoice.setAttribute("data-opening", "");
  showError("inlineVoiceNotice");
}

function showInlineRecorder(button, source, targetChat) {
  expandInlineVoice(button);
  voiceRecipients.hidden = true;
  if ((recording?.source ?? source) === "workspace") inlineVoice.dataset.recipient = targetChat;
  else delete inlineVoice.dataset.recipient;
  syncVoiceSurface();
  if (!recording) startRecording(source, targetChat);
  const control = !toggleRecordingButton.disabled ? toggleRecordingButton :
    recording?.file && !confirmRecordingButton.disabled ? confirmRecordingButton : inlineVoice;
  control.focus({preventScroll:true});
}

function syncVoiceSurface() {
  const panel = $("businessVoicePanel");
  const board = interactiveBusinessPage();
  const inComposer = voiceInComposer();
  const standing = board && inComposer;
  const workspaceChat = workspacePage !== "business" && recording?.source === "workspace" ? recording.chatId : "main";
  const toolbarChat = inComposer ? chatId : workspaceChat;
  const otherDraft = Boolean(recording && recording.chatId !== toolbarChat);
  const dock = $("workspaceVoiceDock");
  const inActivityBar = phoneActivityVoice && inComposer && !phoneActivityDrawer.hidden &&
    phoneActivityDrawer.hasAttribute("data-folded") && !inlineVoice.hidden && !otherDraft;
  const buttonHost = inActivityBar ? phoneActivityVoice : inComposer ? chatVoiceHost : board ? $("businessTools") : dock;
  if (businessToolbarVoice) {
    // Keep an open workspace recorder on the canvas toolbar when its shared button moves into a card.
    if (standing && workspaceVoice.parentElement === $("businessTools") && !inlineVoice.hidden) businessToolbarVoice.append(inlineVoice);
    if (!standing && inlineVoice.parentElement === businessToolbarVoice) workspaceVoice.append(inlineVoice);
    businessToolbarVoice.hidden = !standing;
  }
  if (workspaceVoice.parentElement !== buttonHost) {
    if (!inActivityBar) inlineVoice.removeAttribute("data-opening");
    if (buttonHost === chatVoiceHost) $("attachButton").after(workspaceVoice);
    else buttonHost.append(workspaceVoice);
  }
  dock.hidden = !authenticated || buttonHost !== dock;
  const trigger = inlineRecordButton();
  const inlineChat = inlineVoice.dataset.recipient ?? (trigger === businessToolbarRecord ? workspaceChat : toolbarChat);
  if (recording && recording.chatId !== inlineChat) inlineVoice.hidden = true;
  const expanded = !inlineVoice.hidden;
  inlineVoice.setAttribute("aria-label", voiceRecipients.hidden ? inlineChat + "语音输入" : "选择语音接收会话");
  const destination = $("voiceDestination");
  destination.hidden = !expanded || !inlineVoice.dataset.recipient || (workspacePage === "business" && inlineChat === "main");
  if (!destination.hidden) setText(destination, inlineChat);
  function updateTrigger(button, id, global) {
    button.disabled = Boolean(recording && recording.chatId !== id);
    setButtonLabel(button, recording && !button.disabled ? "查看" + id + "录音" : global && !recording ?
      "选择语音接收会话" : canRecord ? "开始" + id + "录音" : "选择语音文件");
    button.hidden = expanded && button === trigger;
    button.setAttribute("aria-expanded", String(button.hidden));
  }
  updateTrigger(recordButton, toolbarChat, !inComposer && workspacePage !== "business");
  if (businessToolbarRecord) updateTrigger(businessToolbarRecord, "main", false);
  const onCanvas = panel && !expanded && authenticated && board;
  recordingStrip.hidden = !recording || (otherDraft && !expanded && !onCanvas);
  const host = expanded ? $("inlineVoiceControls") : onCanvas ? $("businessVoiceControls") : chatVoiceHost;
  if (recordingStrip.parentElement !== host) {
    if (host === chatVoiceHost) $("audioInput").before(recordingStrip);
    else host.prepend(recordingStrip);
  }
  if (panel) {
    if (recording) panel.dataset.session = recording.chatId;
    panel.toggleAttribute("data-recording", Boolean(recording));
    setButtonLabel(panel, (panel.dataset.session ?? "main") + "录音");
    panel.hidden = !onCanvas || (!recording && $("businessVoiceNotice").hidden);
    if (interactiveBusinessPage()) businessPage?.positionVoicePanel();
  }
  if (expanded) {
    const labels = {starting:"正在打开麦克风", recording:"录音中", paused:"已暂停", finishing:"正在结束录音", draft:"待发送"};
    setText($("inlineVoiceState"), recording?.pending ? "正在发送" : labels[recording?.phase]);
    $("dismissVoiceNotice").hidden = Boolean(recording);
    setButtonLabel($("dismissVoiceNotice"), voiceRecipients.hidden ? "关闭语音提示" : "取消选择会话");
  }
}

function setBusinessVoiceNotice(message) {
  const notice = $("businessVoiceNotice");
  if (!notice) return;
  setText(notice, message);
  notice.hidden = !message;
  syncVoiceSurface();
}

function showVoiceError(message = "") {
  if (!inlineVoice.hidden) showError("inlineVoiceNotice", message);
  else if (interactiveBusinessPage()) setBusinessVoiceNotice(message);
  else showError("composerError", message);
}

function updateComposer() {
  const sending = pendingSend();
  if (chatPicker) chatPicker.disabled = !authenticated || Boolean(sending || recording || toolbarAction);
  if (railSessionList) railSessionList.disabled = chatPicker.disabled;
  const phase = recording?.phase;
  const textLocked = sending === "message";
  const attachmentsLocked = Boolean(sending) || phase === "finishing";
  const voiceLocked = phase === "starting" || phase === "finishing" || sending === "voice";
  const paused = phase === "paused";
  const canSend = canSendMessage();
  sendButton.disabled = !canSend || !(messageInput.value.trim() || files.length);
  setButtonLabel(sendButton, textLocked ? "发送中…" : "发送");
  setSendingIcon(sendButton, textLocked);
  recordingStrip.setAttribute("aria-busy", String(voiceLocked));
  cancelRecordingButton.disabled = !recording || (voiceLocked && phase !== "starting");
  toggleRecordingButton.disabled = phase !== "recording" && !paused;
  confirmRecordingButton.disabled = !recording || !canSendMessage(recording.chatId);
  setButtonLabel(confirmRecordingButton, sending === "voice" ? "发送录音中…" : "发送录音");
  setSendingIcon(confirmRecordingButton, sending === "voice");
  setButtonLabel(toggleRecordingButton, paused ? "继续录音" : "暂停录音");
  $("pauseIcon").toggleAttribute("hidden", paused);
  $("resumeIcon").toggleAttribute("hidden", !paused);
  const notice = stateRetryNotice || (chatDrafts.get(chatId)?.storageWriteFailed ? "本地草稿保存失败，刷新前请先复制文字。" : "");
  setText(composerStatus, notice);
  composerStatus.hidden = !notice;
  $("attachButton").disabled = attachmentsLocked;
  fileInput.disabled = attachmentsLocked;
  messageInput.readOnly = textLocked;
  for (const button of $("draftFiles").querySelectorAll("button")) button.disabled = attachmentsLocked;
  for (const button of $("draftBoardContext").querySelectorAll("button")) button.disabled = attachmentsLocked;
  syncVoiceSurface();
  updateToolbarControls();
}

function resizeComposer() {
  messageInput.style.height = "";
  if (messageInput.scrollHeight > messageInput.clientHeight) {
    messageInput.style.height = `${messageInput.scrollHeight}px`;
  }
  if (following) scrollToLatest();
}

function renderDraftFiles() {
  renderChatAttachments();
  renderDraftBoardReferences();
  updateComposer();
}

function bindDraftAttachments(form, {getOwner, getFiles, setFiles, reportError}) {
  const picker = form.querySelector('input[type="file"][multiple]');
  const attach = form.querySelector("[data-attach]");
  const list = form.querySelector(".draft-files");
  let pickerOwner;
  function add(selection) {
    if (picker.disabled || !getOwner() || !selection.length) return;
    const next = [...getFiles(), ...selection];
    if (next.reduce((total, file) => total + file.size, 0) >= uploadLimit) {
      reportError("单条消息的附件总大小须小于 128 MB。");
      return;
    }
    reportError("");
    setFiles(next);
  }
  attach.addEventListener("click", () => {
    pickerOwner = getOwner();
    picker.click();
  });
  picker.addEventListener("cancel", () => { pickerOwner = undefined; });
  picker.addEventListener("change", () => {
    const selection = [...picker.files];
    picker.value = "";
    if (pickerOwner === undefined || pickerOwner === getOwner()) add(selection);
    pickerOwner = undefined;
  });
  form.addEventListener("paste", event => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const selection = clipboard.files.length ? [...clipboard.files] : Array.from(clipboard.items ?? [])
      .filter(item => item.kind === "file").map(item => item.getAsFile()).filter(Boolean);
    if (!selection.length) return;
    event.preventDefault();
    add(selection);
  });
  return function render(locked = false) {
    const selected = getFiles();
    picker.disabled = attach.disabled = locked;
    list.hidden = !selected.length;
    list.replaceChildren(...selected.map((file, index) => {
      const chip = attachmentChip(file, () => {
        setFiles(selected.filter((_, i) => i !== index));
        attach.focus({preventScroll:true});
      });
      chip.querySelector("button").disabled = locked;
      return chip;
    }));
  };
}

function releaseStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

function releaseRecordingDevices(draft) {
  window.clearInterval(draft.meterTimer);
  releaseStream(draft.stream);
  if (draft.audioContext && draft.audioContext.state !== "closed") draft.audioContext.close().catch(() => {});
  draft.stream = undefined;
  draft.audioContext = undefined;
}

function clearRecording() {
  const draft = recording;
  if (!draft) return;
  const restoreFocus = recordingStrip.contains(document.activeElement) ||
    (draft.restoreFocus && document.activeElement === document.body);
  recording = undefined;
  try {
    if (draft.recorder && draft.recorder.state !== "inactive") draft.recorder.stop();
  } catch {}
  releaseRecordingDevices(draft);
  updateComposer();
  if (restoreFocus) (inlineVoice.hidden ? currentRecordButton() : inlineVoice)?.focus({ preventScroll: true });
}

function sizeWaveform() {
  const width = desktopPointer.matches && phoneActivityVoice?.contains(recordingStrip) ? waveGroups[0].clientWidth : 0;
  const perSide = Math.max(24, Math.min(192, Math.floor(width / 4)));
  if (waveBars.length === perSide * 2) return;
  waveBars = waveGroups.flatMap(wave => {
    const bars = Array.from({length:perSide}, () => document.createElement("span"));
    wave.replaceChildren(...bars);
    return bars;
  });
  drawWaveform();
}

function drawWaveform() {
  const dense = waveBars.length > waveHistory.length;
  for (const [index, bar] of waveBars.entries()) {
    // Interpolate the same volume history across the available desktop columns.
    const position = index * (waveHistory.length - 1) / (waveBars.length - 1);
    const left = Math.floor(position), right = Math.ceil(position);
    const level = waveHistory[left] + (waveHistory[right] - waveHistory[left]) * (position - left);
    const height = Math.round(3 + (dense ? 1.7 * Math.sqrt(level) : .17 * level));
    const transform = `scaleY(${height / 20})`;
    if (bar.style.transform !== transform) bar.style.transform = transform;
  }
}

function startMeter(draft) {
  const context = draft.audioContext;
  if (!context) return;
  try {
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(draft.stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    draft.meterTimer = window.setInterval(() => {
      if (draft.phase !== "recording" || context.state !== "running") return;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      waveHistory.copyWithin(0, 1);
      waveHistory[waveHistory.length - 1] = Math.min(100, Math.round(300 * Math.sqrt(energy / samples.length)));
      drawWaveform();
    }, 25);
  } catch {
    context.close().catch(() => {});
    draft.audioContext = undefined;
  }
}

function finishRecording(draft, chunks, type) {
  releaseRecordingDevices(draft);
  if (recording !== draft) return;
  draft.recorder = undefined;
  const confirmed = draft.phase === "finishing";
  const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
  const file = new File(chunks, `录音.${extension}`, { type });
  if (!file.size || file.size >= uploadLimit) {
    clearRecording();
    showVoiceError(file.size ? "语音文件须小于 128 MB。" : "录音为空，请重试。");
    return;
  }
  draft.file = file;
  draft.phase = "draft";
  if (confirmed && canSendMessage(draft.chatId)) submitMessage(file);
  else {
    showVoiceError("录音已结束，已录制的部分可以发送。");
    updateComposer();
  }
}

async function startRecording(source, targetChat) {
  if (!authenticated || recording) return;
  if (!canRecord) {
    showVoiceError(window.isSecureContext
      ? "这个浏览器不支持直接录音，可以选择已有的语音文件。"
      : "浏览器录音需要安全的 HTTPS 连接，也可以选择已有的语音文件。");
    $("audioInput").dataset.source = source;
    $("audioInput").dataset.session = targetChat;
    $("audioInput").click();
    return;
  }
  const restoreFocus = document.activeElement === currentRecordButton();
  const draft = { phase: "starting", restoreFocus, source, chatId: targetChat };
  recording = draft;
  waveHistory.fill(0);
  drawWaveform();
  showVoiceError();
  updateComposer();
  // Resume Web Audio while the click can still grant permission to use it on iOS.
  const AudioContext = window.AudioContext ?? window.webkitAudioContext;
  if (AudioContext) {
    try {
      draft.audioContext = new AudioContext();
      draft.audioContext.resume().catch(() => {});
    } catch {}
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (recording !== draft) {
      releaseStream(stream);
      return;
    }
    draft.stream = stream;
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"]
      .find((type) => MediaRecorder.isTypeSupported?.(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    draft.recorder = recorder;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size) chunks.push(event.data);
    });
    recorder.addEventListener("error", () => {
      if (recording !== draft) return;
      clearRecording();
      showVoiceError("录音中断，请重试。");
    });
    recorder.addEventListener("stop", () => {
      const type = chunks[0]?.type || recorder.mimeType || mimeType || "audio/webm";
      finishRecording(draft, chunks, type);
    });
    recorder.start();
    draft.phase = "recording";
    startMeter(draft);
    updateComposer();
    if (document.activeElement === inlineVoice ||
        (restoreFocus && (document.activeElement === document.body || document.activeElement === currentRecordButton()))) {
      toggleRecordingButton.focus({ preventScroll: true });
    }
  } catch (error) {
    if (recording !== draft) return;
    clearRecording();
    const permission = error.name === "NotAllowedError" || error.name === "SecurityError";
    showVoiceError(permission ? "请在浏览器中允许访问麦克风，然后重试。" : "无法启动录音，请检查麦克风后重试。");
  }
}

function toggleRecording() {
  if (toggleRecordingButton.disabled) return;
  try {
    if (recording.phase === "paused") {
      recording.recorder.resume();
      recording.phase = "recording";
    } else {
      recording.recorder.pause();
      recording.phase = "paused";
    }
    showVoiceError();
    updateComposer();
  } catch {
    showVoiceError("无法暂停或继续录音，请重试。");
  }
}

function confirmRecording() {
  if (confirmRecordingButton.disabled) return;
  const draft = recording;
  draft.withAttachments = draft.source === "chat" && voiceInComposer() && draft.chatId === chatId;
  draft.restoreFocus = document.activeElement === confirmRecordingButton;
  if (draft.file) {
    submitMessage(draft.file);
    return;
  }
  const previous = draft.phase;
  draft.phase = "finishing";
  updateComposer();
  try {
    draft.recorder.stop();
  } catch {
    draft.phase = previous;
    showVoiceError("无法结束录音，请重试。");
    updateComposer();
  }
}

async function postChatMessage(destination, text, attachments, {audio, signal} = {}) {
  const body = new FormData();
  body.set("text", text);
  if (destination === chatId && selectedModeIds) body.set("modes", JSON.stringify(selectedModeIds));
  const ref = (boardLoad || sessionStorage.getItem("loom-board:" + destination))
    ? await (await boardModule()).messageReference(destination) : null;
  if (ref) body.set("board", JSON.stringify(ref));
  const changes = visibleBoardChanges(destination);
  body.set("boardChanges", JSON.stringify(changes));
  if (audio) body.set("audio", audio);
  for (const file of attachments) body.append("files", file);
  const result = await api(chatPath("messages", destination), {method:"POST", body, signal, failure:"消息发送失败，请重试。"});
  const draft = chatDraft(destination);
  const sent = [...changes, ...(ref ? [ref, ...(ref.alsoSelected ?? [])] : [])];
  draft.boardChanges = (draft.boardChanges ?? []).filter(change =>
    !sent.some(item => item.id === change.id && item.revision >= change.revision));
  if (destination === chatId) renderDraftBoardReferences();
  return result;
}

async function submitMessage(audio) {
  const destination = audio ? recording.chatId : chatId;
  if (!canSendMessage(destination)) return;
  const includeFiles = !audio || recording?.withAttachments;
  const draft = chatDraft(destination);
  const currentFiles = destination === chatId ? files : draft.files;
  const attachments = includeFiles ? currentFiles : [];
  const reportError = audio ? showVoiceError : (message) => showError("composerError", message);
  if (audio && attachments.reduce((total, file) => total + file.size, audio.size) >= uploadLimit) {
    reportError("语音和附件的总大小须小于 128 MB。");
    updateComposer();
    return;
  }
  const owner = audio ? recording : draft;
  const text = audio ? "" : messageInput.value;
  const request = owner.pending = new AbortController();
  updateComposer();
  reportError();
  try {
    await postChatMessage(destination, text.trim(), attachments, {audio, signal: request.signal});
    if (request.signal.aborted) return;
    if (!audio) {
      draft.error = "";
      // Another tab may have started a new draft while this message was sending.
      if (readDraftText(destination) === text) saveDraftText(destination, "");
      if (destination === chatId) messageInput.value = draft.text;
    }
    if (includeFiles) {
      draft.files = [];
      if (destination === chatId) {
        files = draft.files;
        renderDraftFiles();
      }
    }
    if (audio) {
      if (recording?.file === audio) clearRecording();
      closeInlineVoice();
    } else if (destination === chatId) {
      resizeComposer();
    }
    if (destination === chatId) {
      scrollToLatest();
      busy = true;
      callQueue?.refresh();
    }
  } catch (error) {
    if (request.signal.aborted) return;
    if (error.status === 401) {
      leaveChat(signInExpired);
    } else {
      if (!audio) draft.error = error.message;
      if (audio || destination === chatId) reportError(error.message);
    }
  } finally {
    owner.pending = undefined;
    if (!request.signal.aborted) {
      updateComposer();
      if (destination === chatId) {
        stopPolling();
        refreshState();
      }
    }
  }
}

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!sendButton.disabled) submitMessage();
});

messageInput.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey || event.altKey || event.metaKey) return;
  event.preventDefault();
  if (!event.ctrlKey) {
    composer.requestSubmit(sendButton);
  } else if (!messageInput.readOnly) {
    messageInput.setRangeText("\n", messageInput.selectionStart, messageInput.selectionEnd, "end");
    messageInput.dispatchEvent(new Event("input", { bubbles: true }));
  }
});

messageInput.addEventListener("input", () => {
  if (authenticated) saveDraftText(chatId, messageInput.value);
  resizeComposer();
  updateComposer();
});

window.addEventListener("storage", event => {
  if (!authenticated) return;
  if (event.key === null || event.key.startsWith(omittedBoardPrefix(chatId))) renderDraftBoardReferences();
  if (event.key !== null && event.key !== draftTextPrefix + chatId) return;
  const text = readDraftText(chatId);
  if (messageInput.value === text) return;
  messageInput.value = text;
  resizeComposer();
  updateComposer();
});

const renderChatAttachments = bindDraftAttachments(composer, {
  getOwner: () => chatId,
  getFiles: () => files,
  setFiles(next) { files = next; renderDraftFiles(); },
  reportError: message => showError("composerError", message)
});
$("audioInput").addEventListener("change", (event) => {
  const [file] = event.target.files;
  const source = event.target.dataset.source ?? "chat";
  const targetChat = event.target.dataset.session ?? chatId;
  delete event.target.dataset.source;
  delete event.target.dataset.session;
  event.target.value = "";
  if (!file || recording || !authenticated) return;
  if (!file.size || file.size >= uploadLimit) {
    showVoiceError(file.size ? "语音文件须小于 128 MB。" : "语音文件为空。");
    return;
  }
  recording = { phase: "draft", file, source, chatId: targetChat, restoreFocus: document.activeElement === currentRecordButton() };
  waveHistory.fill(0);
  drawWaveform();
  showVoiceError();
  updateComposer();
  if (!confirmRecordingButton.disabled && document.activeElement === document.body) confirmRecordingButton.focus({ preventScroll: true });
});
recordButton.addEventListener("click", openInlineVoice);
businessToolbarRecord?.addEventListener("click", openInlineVoice);
$("dismissVoiceNotice").addEventListener("click", closeInlineVoice);
toggleRecordingButton.addEventListener("click", toggleRecording);
confirmRecordingButton.addEventListener("click", confirmRecording);
cancelRecordingButton.addEventListener("click", () => {
  clearRecording();
  showVoiceError();
  closeInlineVoice();
});
$("retryButton").addEventListener("click", refreshState);
historyButton.addEventListener("click", loadOlderMessages);
$("jumpButton").addEventListener("click", () => {
  scrollToLatest();
  messageScroll.focus({ preventScroll: true });
});
messageScroll.addEventListener("scroll", () => {
  if (!readingSurface || messageScroll.scrollTop === appliedScrollTop) return;
  appliedScrollTop = undefined;
  updateFollowing();
  if (!following && !historyFailed && messageScroll.scrollTop < 96) loadOlderMessages();
}, { passive: true });
// Boards, diagrams and images can finish laying out after the message rows return.
const chatSizeObserver = new ResizeObserver(() => {
  if (following) scrollToLatest();
  else if (messageScroll.scrollTop === appliedScrollTop) restoreChatPosition(chatReadingPosition);
});
chatSizeObserver.observe(messageScroll);
chatSizeObserver.observe(messageList);
document.addEventListener("visibilitychange", () => {
  syncWorkspacePage();
  if (!document.hidden && authenticated) {
    nextModeRead = 0;
    refreshState();
  }
});
window.addEventListener("online", () => {
  if (authenticated && stateFailures) refreshState();
});
window.addEventListener("pagehide", () => { closeInlineVoice(); clearRecording(); });
window.addEventListener("pagehide", () => {sessionActivity?.hide(); businessPage?.pause(); chatActivity?.hide(); callQueue?.hide(); stopRailSessionFeed();});
window.addEventListener("hashchange", syncWorkspacePage);
window.addEventListener("pageshow", syncWorkspacePage);

const visualViewport = window.visualViewport;
let viewportFrame = 0;
let focusViewportTimer;

function revealLoginField() {
  const entry = $("entry");
  const field = document.activeElement;
  if (entry.hidden || !field?.matches(".entry input")) return;
  const bounds = entry.getBoundingClientRect();
  const input = field.getBoundingClientRect();
  const padding = 8;
  if (input.bottom > bounds.bottom - padding) entry.scrollTop += input.bottom - bounds.bottom + padding;
  else if (input.top < bounds.top + padding) entry.scrollTop += input.top - bounds.top - padding;
}

function sizeToViewport() {
  viewportFrame = 0;
  const root = document.documentElement;
  const followingViewport = visualViewport && Math.abs(visualViewport.scale - 1) < .01 &&
    visualViewport.height > 0 && (mobileLayout.matches || touchLayout.matches);
  if (!followingViewport) {
    root.removeAttribute("data-visual-viewport");
    return;
  }

  // The app is positioned in page coordinates. The keyboard can pan the
  // visual viewport while also reducing its height.
  const top = Math.max(0, visualViewport.pageTop ?? window.scrollY + visualViewport.offsetTop);
  const height = visualViewport.height;
  root.style.setProperty("--visible-top", `${top}px`);
  root.style.setProperty("--visible-height", `${height}px`);
  // Activate the phone viewport after it has dimensions, so chat history keeps its scroll range.
  root.setAttribute("data-visual-viewport", "");
  revealLoginField();
}

function scheduleViewportLayout() {
  if (!viewportFrame) viewportFrame = window.requestAnimationFrame(sizeToViewport);
}

function settleViewportAfterFocus(event) {
  if (!event.target.matches("textarea, input:not([type=file])")) return;
  scheduleViewportLayout();
  window.clearTimeout(focusViewportTimer);
  // Some iOS releases publish the final pan later in the keyboard transition.
  focusViewportTimer = window.setTimeout(scheduleViewportLayout, 300);
}

visualViewport?.addEventListener("resize", scheduleViewportLayout);
visualViewport?.addEventListener("scroll", scheduleViewportLayout);
window.addEventListener("scroll", scheduleViewportLayout, { passive: true });
window.addEventListener("resize", scheduleViewportLayout);
window.addEventListener("pageshow", scheduleViewportLayout);
mobileLayout.addEventListener("change", scheduleViewportLayout);
phoneNavigation.addEventListener("change", syncWorkspacePage);
touchLayout.addEventListener("change", scheduleViewportLayout);
document.addEventListener("focusin", settleViewportAfterFocus);
document.addEventListener("focusout", settleViewportAfterFocus);
sizeToViewport();
if (chatId !== "main") {
  chatActivity?.setSession?.(chatId);
  updateChatLabels();
}
updateComposer();
refreshState();
