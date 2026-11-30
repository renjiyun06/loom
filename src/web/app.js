"use strict";

const $ = (id) => document.getElementById(id);
const messageScroll = $("messageScroll");
const messageList = $("messageList");
const historyButton = $("loadHistory");
const loginForm = $("loginForm");
const loginButton = $("loginButton");
const usernameInput = $("username");
const passwordInput = $("password");
const passwordToggle = $("passwordToggle");
const composer = $("composer");
const messageInput = $("messageInput");
const fileInput = $("fileInput");
const sendButton = $("sendButton");
const recordButton = $("recordButton");
const recordingStrip = $("recordingStrip");
const cancelRecordingButton = $("cancelRecording");
const toggleRecordingButton = $("toggleRecording");
const confirmRecordingButton = $("confirmRecording");
const openSettingsButton = $("openSettings");
const newConversationButton = $("newConversation");
const overviewPanel = $("sessionOverview");
const overviewSessions = $("overviewSessions");
const settingsDialog = $("settingsDialog");
const settingsFields = $("settingsFields");
const settingsModel = $("settingsModel");
const settingsEffort = $("settingsEffort");
const settingsFast = $("settingsFast");
const saveSettingsButton = $("saveSettings");
const notificationToggle = $("notificationToggle");
const imagePreview = $("imagePreview");
const imagePreviewImage = $("imagePreviewImage");
const waveBars = [...recordingStrip.querySelectorAll(".recording-wave")].flatMap((wave) =>
  Array.from({ length: 12 }, () => wave.appendChild(document.createElement("span"))));
const composerStatus = $("composerStatus");
const mobileLayout = window.matchMedia("(max-width: 52rem)");
const touchLayout = window.matchMedia("(any-pointer: coarse)");
const overviewUnavailable = window.matchMedia("(max-width: 34rem), (hover: none) and (pointer: coarse)");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const publicSession = document.documentElement.dataset.publicSession === "true";
const storageKey = "loom-web-session";
const notificationPreferenceKey = "loom-web-reply-notifications";
const desktopNotificationsAvailable = window.isSecureContext && typeof window.Notification?.requestPermission === "function";
const signInExpired = "登录已过期，请重新登录。";
const uploadLimit = 128 * 1024 * 1024;
const stateRetryDelays = [350, 1250, 2500, 5000, 10000];
const messageNodes = new Map();
const overviewRows = new Map();
const overviewStates = new Map(Object.entries({
  running: "运行中", queued: "排队中", idle: "空闲", unbound: "待启动",
}));
const mediaNodes = new Set();
const mediaRefreshInterval = 10 * 60_000;
const previewableImageExtension = /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i;
const timeFormat = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const voiceLabels = new Map(Object.entries({
  queued: "等待转录", preparing: "正在准备音频", uploading: "正在上传音频",
  processing: "正在转录", transcribing: "正在转录", correcting: "正在纠正转录",
  corrected: "", completed: "", failed: "转录失败", correctionFailed: "纠正失败",
  unknown: "转录结果待核对", missing: "找不到原音",
}));
let session = 0;
let authenticated = false;
let busy = false;
let stateFailures = 0;
let stateRetryNotice = "";
let sending = false;
let poll;
let pollTimer;
let following = true;
let historyBefore;
let historyRequest;
let historyFailed = false;
let latestSequence;
let files = [];
let recording;
let toolbarStatus;
let overviewSequence = -1;
let overviewHydrated = false;
let overviewRequest;
let overviewRetryTimer;
let overviewRetryDelay = 500;
let toolbarRead;
let nextToolbarRead = 0;
let toolbarAction;
let toolbarNoticeTimer;
let settingsOptions;
let settingsRead;
let publicToken;
let notificationsEnabled = false;
let notificationPermissionPending = false;
let notificationProblem = "";
let latestReplyId;
let activeReplyNotification;
try { notificationsEnabled = window.localStorage.getItem(notificationPreferenceKey) === "on"; } catch {}
if (publicSession) {
  try { publicToken = window.localStorage.getItem(storageKey); } catch {}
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

function showError(id, value = "") {
  const node = $(id);
  setText(node, value);
  node.hidden = !value;
}

function showEntryStatus(value) {
  const node = $("entryStatus");
  setText(node, value);
  node.hidden = !value;
}

function setPasswordVisible(visible) {
  passwordInput.type = visible ? "text" : "password";
  $("showPasswordIcon").toggleAttribute("hidden", visible);
  $("hidePasswordIcon").toggleAttribute("hidden", !visible);
  passwordToggle.setAttribute("aria-label", visible ? "隐藏密码" : "显示密码");
}

async function fetchApi(path, options = {}) {
  if (publicToken) options.headers = { ...options.headers, Authorization: `Bearer ${publicToken}` };
  try {
    return await fetch(`/api/${path}`, { credentials: publicSession ? "omit" : "same-origin", cache: "no-store", ...options });
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    const error = new Error(cause.message, { cause });
    error.network = true;
    throw error;
  }
}

async function api(path, { failure, ...options } = {}) {
  const response = await fetchApi(path, options);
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
  $("toolbarModel").title = model;
  const effort = effortLabel(current?.effort);
  setText($("toolbarEffort"), effort);
  $("toolbarEffort").title = `思考强度 ${effort}`;
  $("toolbarFast").hidden = current?.fast !== true;
  setText($("toolbarContext"), percentLabel(toolbarStatus?.contextPercent));
  const weeklyUsed = toolbarStatus?.weeklyPercent;
  setText($("toolbarWeekly"), percentLabel(Number.isFinite(weeklyUsed) ? 100 - weeklyUsed : null));
  updateToolbarControls();
}

function showToolbarNotice(text = "", duration = 0) {
  window.clearTimeout(toolbarNoticeTimer);
  showError("toolbarNotice", text);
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
    const status = await api("toolbar", { signal: request.signal });
    if (request !== toolbarRead || !status?.current) return;
    toolbarStatus = status;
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
  select.value = value;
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
  const enabled = notificationsEnabled && permission === "granted";
  notificationToggle.disabled = notificationPermissionPending || permission === "unsupported" || permission === "denied";
  setText(notificationToggle, enabled ? "关闭" : "开启");
  notificationToggle.setAttribute("aria-label", enabled ? "关闭桌面通知" : "开启桌面通知");
  const note = permission === "unsupported" ? "当前浏览器不支持桌面通知。"
    : permission === "denied" ? "请在浏览器的站点设置中允许通知。"
      : notificationPermissionPending ? "等待浏览器授权…"
        : notificationProblem || "网页处于后台时提醒新回复。";
  setText($("notificationNote"), note);
}

function closeReplyNotification() {
  activeReplyNotification?.close();
  activeReplyNotification = undefined;
}

function saveNotificationPreference(enabled) {
  notificationsEnabled = enabled;
  try {
    if (enabled) window.localStorage.setItem(notificationPreferenceKey, "on");
    else window.localStorage.removeItem(notificationPreferenceKey);
  } catch {}
  if (!enabled) closeReplyNotification();
}

async function toggleReplyNotifications() {
  if (notificationToggle.disabled) return;
  const permission = notificationPermission();
  notificationProblem = "";
  if (notificationsEnabled && permission === "granted") {
    saveNotificationPreference(false);
    renderNotificationSetting();
    return;
  }
  notificationPermissionPending = true;
  renderNotificationSetting();
  try {
    if (permission === "granted" || await Notification.requestPermission() === "granted") {
      saveNotificationPreference(true);
    }
  } catch {
    notificationProblem = "无法请求浏览器通知权限。";
  } finally {
    notificationPermissionPending = false;
    renderNotificationSetting();
  }
}

function observeReplyCompletion(replyId) {
  if (replyId !== null && typeof replyId !== "string") return;
  const previous = latestReplyId;
  latestReplyId = replyId;
  if (previous === undefined || !replyId || replyId === previous ||
      !notificationsEnabled || notificationPermission() !== "granted" ||
      (!document.hidden && document.hasFocus())) return;
  try {
    closeReplyNotification();
    const notification = new Notification("Loom 有新回复", {
      body: "点击返回对话。",
      icon: "/icons/icon-192.png",
      tag: `loom-reply-${replyId}`,
    });
    activeReplyNotification = notification;
    notification.onclick = () => {
      notification.close();
      if (!authenticated) return;
      window.focus();
      messageNodes.get(`${replyId}-assistant`)?.row.scrollIntoView({ block: "nearest" });
    };
    notification.onclose = () => {
      if (activeReplyNotification === notification) activeReplyNotification = undefined;
    };
    notificationProblem = "";
  } catch {
    notificationProblem = "当前浏览器未能显示桌面通知。";
  }
  if (settingsDialog.open) renderNotificationSetting();
}

function updateToolbarControls() {
  openSettingsButton.disabled = !authenticated || Boolean(toolbarAction);
  newConversationButton.disabled = !toolbarStatus || stateFailures > 0 || !canSendMessage() || toolbarStatus.canRotate === false;
  setButtonLabel(newConversationButton, toolbarAction === "new" ? "正在开启新会话…" : "新开会话");
  if (!settingsDialog.open) return;
  const saving = toolbarAction === "settings";
  settingsFields.disabled = !settingsOptions?.threadId || saving;
  $("closeSettings").disabled = saving;
  saveSettingsButton.disabled = settingsFields.disabled || stateFailures > 0 || !canSendMessage() ||
    !settingsModel.value || !settingsEffort.value;
  setText(saveSettingsButton, saving ? "正在保存…" : "保存设置");
}

async function showSettings() {
  if (settingsDialog.open || !authenticated) return;
  settingsOptions = undefined;
  settingsModel.replaceChildren();
  settingsEffort.replaceChildren();
  settingsFast.checked = false;
  showError("settingsError");
  showError("settingsNote", "正在读取设置…");
  renderNotificationSetting();
  settingsDialog.showModal();
  updateToolbarControls();
  const request = new AbortController();
  settingsRead = request;
  const timeout = window.setTimeout(() => request.abort(), 8000);
  try {
    const data = await api("settings", { signal: request.signal });
    if (settingsRead !== request || !settingsDialog.open) return;
    if (!data?.current || !Array.isArray(data.models)) throw new Error("Loom 返回了无法读取的设置。");
    settingsOptions = data;
    fillSelect(settingsModel, data.models.map((model) => ({ value: model.id, label: model.label || model.id })), data.current.model);
    settingsFast.checked = data.current.fast === true;
    renderEffortOptions(data.current.effort);
    showError("settingsNote", data.threadId ? "" : "首轮结束后可调整当前会话设置。");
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
  const generation = session;
  const options = { method: "POST" };
  if (editing) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(values);
  }
  toolbarAction = action;
  stopToolbarRead();
  showToolbarNotice(editing ? "" : "正在开启新会话…");
  showError("settingsError");
  updateComposer();
  try {
    const result = await api(editing ? "settings" : "new-conversation", options);
    if (generation !== session) return;
    if (editing) {
      if (result?.current) {
        const model = result.models?.find((model) => model.id === result.current.model);
        toolbarStatus = { ...toolbarStatus, current: result.current, modelLabel: model?.label };
      }
      settingsDialog.close();
      showToolbarNotice("设置已保存，下次调用生效。", 3000);
    } else {
      if (result?.current) toolbarStatus = result;
      showToolbarNotice("下一条消息将开启新会话。", 3500);
    }
    renderToolbar();
  } catch (error) {
    if (generation !== session) return;
    if (error.status === 401) leaveChat(signInExpired);
    else if (editing) showError("settingsError", error.message);
    else showToolbarNotice(error.message, 5000);
  } finally {
    if (generation === session) {
      toolbarAction = undefined;
      updateComposer();
      refreshToolbar(true);
    }
  }
}

function clearOverview() {
  overviewHydrated = false;
  overviewRows.clear();
  overviewSessions.replaceChildren();
}

function setOverviewOpen(open) {
  if (open && (!authenticated || overviewUnavailable.matches)) return;
  if (open === !overviewPanel.hidden) return;
  const focusedInPanel = overviewPanel.contains(document.activeElement);
  overviewPanel.hidden = !open;
  if (open) {
    showError("overviewNotice", "正在读取会话…");
    connectOverview();
  } else {
    disconnectOverview();
    clearOverview();
    if (focusedInPanel && authenticated) messageScroll.focus({ preventScroll: true });
  }
}

function addOverviewRow(id) {
  const row = element("li", "overview-session");
  row.dataset.sessionId = id;
  const dot = element("span", "overview-session-dot");
  dot.setAttribute("role", "img");
  const activity = element("div", "overview-activity");
  row.append(dot, element("span", "overview-session-name", id), activity);
  const followingRow = id === "main" ? overviewSessions.firstElementChild :
    Array.from(overviewSessions.children).find((candidate) =>
      candidate.dataset.sessionId !== "main" && candidate.dataset.sessionId > id);
  overviewSessions.insertBefore(row, followingRow ?? null);
  const entry = { row, dot, activity };
  overviewRows.set(id, entry);
  return entry;
}

function updateOverviewActivity(entry, activity, animate) {
  const text = typeof activity?.text === "string" && activity.text ? activity.text : "—";
  const seq = activity?.seq;
  const previous = entry.activity.lastElementChild;
  if (previous?.textContent === text && entry.activitySequence === seq) return;
  entry.activitySequence = seq;
  const next = element("span", "overview-summary", text);
  for (const animation of entry.activity.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
  entry.activity.replaceChildren(next);
  if (!animate || !previous || reducedMotion.matches || !next.animate) return;

  previous.setAttribute("aria-hidden", "true");
  entry.activity.prepend(previous);
  const timing = { duration: 220, easing: "ease-out" };
  next.animate([{ transform: "translateY(100%)" }, { transform: "translateY(0)" }], timing);
  const exit = previous.animate([{ transform: "translateY(0)" }, { transform: "translateY(-100%)" }], timing);
  exit.addEventListener("finish", () => previous.remove(), { once: true });
}

function validOverviewRow(row, sequence) {
  return typeof row?.id === "string" && row.id.length > 0 && overviewStates.has(row.state) &&
    (row.activity === null || (typeof row.activity?.text === "string" &&
      Number.isSafeInteger(row.activity.seq) && row.activity.seq > 0 && row.activity.seq <= sequence));
}

function renderOverviewRow({ id, state, activity }, animate) {
  const entry = overviewRows.get(id) ?? addOverviewRow(id);
  entry.row.dataset.state = state;
  entry.dot.setAttribute("aria-label", overviewStates.get(state));
  updateOverviewActivity(entry, activity, animate);
}

function applyOverviewFrame(frame, firstFrame) {
  const [type, id, data] = frame;
  if (!/^(0|[1-9]\d*)$/.test(id)) return false;
  const sequence = Number(id);
  if (!Number.isSafeInteger(sequence) || sequence < overviewSequence) return false;

  let payload;
  try { payload = JSON.parse(data); } catch { return false; }
  if (firstFrame) {
    if (type !== "snapshot" || !Array.isArray(payload?.sessions) ||
        !payload.sessions.every(row => validOverviewRow(row, sequence))) return false;
    if (!overviewHydrated || sequence > overviewSequence) {
      clearOverview();
      for (const row of payload.sessions) renderOverviewRow(row, false);
      overviewHydrated = true;
    }
  } else {
    if (type !== "session" || sequence <= overviewSequence || !validOverviewRow(payload, sequence) ||
        (payload.activity && payload.activity.seq !== sequence)) return false;
    renderOverviewRow(payload, true);
  }
  overviewSequence = sequence;
  showError("overviewNotice", overviewRows.size ? "" : "暂无会话");
  return true;
}

async function* overviewFrames(body, onChunk) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let type = "";
  let id = "";
  let data = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!done) onChunk();
      buffer += decoder.decode(value, { stream: !done });
      if (done && buffer.endsWith("\r")) buffer += "\n";
      // Delay a trailing CR until the next chunk tells us whether it starts CRLF.
      const lines = buffer.split(/\r\n|\n|\r(?!$)/);
      buffer = lines.pop();
      for (const line of lines) {
        if (line === "") {
          if (data.length) yield [type, id, data.join("\n")];
          type = "";
          id = "";
          data = [];
        } else if (!line.startsWith(":")) {
          const delimiter = line.indexOf(":");
          const field = delimiter < 0 ? line : line.slice(0, delimiter);
          const value = delimiter < 0 ? "" : line.slice(delimiter + 1).replace(/^ /, "");
          if (field === "event") type = value;
          else if (field === "id") id = value;
          else if (field === "data") data.push(value);
        }
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

function overviewShouldConnect() {
  return authenticated && !overviewPanel.hidden && !overviewUnavailable.matches && !document.hidden;
}

function disconnectOverview() {
  window.clearTimeout(overviewRetryTimer);
  overviewRetryTimer = undefined;
  overviewRequest?.abort();
  overviewRequest = undefined;
  overviewRetryDelay = 500;
}

async function connectOverview() {
  if (!overviewShouldConnect() || overviewRequest || overviewRetryTimer !== undefined) return;
  const request = new AbortController();
  overviewRequest = request;
  let timeout = window.setTimeout(() => request.abort(), 12000);
  const resetTimeout = () => {
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => request.abort(), 60000);
  };
  try {
    const response = await fetchApi("overview/events", {
      headers: { Accept: "text/event-stream" }, signal: request.signal,
    });
    if (request !== overviewRequest || request.signal.aborted) return;
    if (response.status === 401) {
      leaveChat(signInExpired);
      return;
    }
    if (!response.ok || !response.body || !/^text\/event-stream(?:\s*;|\s*$)/i.test(response.headers.get("content-type"))) {
      return;
    }
    resetTimeout();
    let receivedSnapshot = false;
    for await (const frame of overviewFrames(response.body, resetTimeout)) {
      if (request !== overviewRequest || request.signal.aborted) return;
      const accepted = applyOverviewFrame(frame, !receivedSnapshot);
      if (!receivedSnapshot) {
        if (!accepted && frame[0] === "snapshot") return;
        if (!accepted) continue;
        receivedSnapshot = true;
        overviewRetryDelay = 500;
      }
    }
  } catch {
    // Reconnect below after transport or stream errors.
  } finally {
    window.clearTimeout(timeout);
    request.abort();
    if (request === overviewRequest) {
      overviewRequest = undefined;
      if (overviewShouldConnect()) {
        showError("overviewNotice", "会话总览正在重连…");
        overviewRetryTimer = window.setTimeout(() => {
          overviewRetryTimer = undefined;
          connectOverview();
        }, overviewRetryDelay);
        overviewRetryDelay = Math.min(overviewRetryDelay * 2, 5000);
      }
    }
  }
}

overviewUnavailable.addEventListener("change", () => {
  if (overviewUnavailable.matches) setOverviewOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.isComposing || event.repeat || settingsDialog.open || imagePreview.open) return;
  if (event.key === "Escape" && !overviewPanel.hidden) {
    event.preventDefault();
    setOverviewOpen(false);
  } else if (authenticated && !overviewUnavailable.matches && event.altKey && event.shiftKey &&
      !event.ctrlKey && !event.metaKey && event.code === "KeyL") {
    event.preventDefault();
    setOverviewOpen(overviewPanel.hidden);
  }
});
openSettingsButton.addEventListener("click", showSettings);
notificationToggle.addEventListener("click", toggleReplyNotifications);
window.addEventListener("storage", (event) => {
  if (event.key !== notificationPreferenceKey) return;
  notificationsEnabled = event.newValue === "on";
  if (!notificationsEnabled) closeReplyNotification();
  if (settingsDialog.open) renderNotificationSetting();
});
newConversationButton.addEventListener("click", () => changeConversation("new"));
$("closeSettings").addEventListener("click", () => settingsDialog.close());
settingsDialog.addEventListener("cancel", (event) => {
  if (toolbarAction === "settings") event.preventDefault();
});
settingsDialog.addEventListener("close", () => {
  settingsRead?.abort();
  settingsRead = undefined;
  settingsOptions = undefined;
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

function leaveChat(message = "") {
  setPublicToken();
  session += 1;
  stopPolling();
  stopToolbarRead();
  toolbarAction = undefined;
  toolbarStatus = undefined;
  nextToolbarRead = 0;
  if (settingsDialog.open) settingsDialog.close();
  if (imagePreview.open) imagePreview.close();
  showToolbarNotice();
  historyRequest?.abort();
  historyRequest = undefined;
  historyBefore = undefined;
  historyFailed = false;
  latestSequence = undefined;
  latestReplyId = undefined;
  closeReplyNotification();
  clearRecording();
  authenticated = false;
  setOverviewOpen(false);
  overviewSequence = -1;
  busy = false;
  stateFailures = 0;
  stateRetryNotice = "";
  sending = false;
  files = [];
  messageInput.value = "";
  fileInput.value = "";
  $("audioInput").value = "";
  passwordInput.value = "";
  setPasswordVisible(false);
  $("shell").hidden = true;
  $("entry").hidden = false;
  $("retryButton").hidden = true;
  loginForm.hidden = false;
  showEntryStatus(message);
  showError("entryError");
  showError("composerError");
  messageList.replaceChildren();
  messageNodes.clear();
  mediaNodes.clear();
  updateHistoryButton();
  following = true;
  $("jumpButton").hidden = true;
  renderToolbar();
  renderDraftFiles();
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
  if (error.code === "gt_not_ready" || error.code === "gt_state_timeout" ||
      (error.fromLoom && (error.status === 503 || error.status === 504))) {
    return "Loom 后台响应较慢，正在重试";
  }
  if (signal.aborted) return "消息同步超时，正在重试";
  if (error.network) return "网络连接异常，正在重试";
  return "消息同步暂时失败，正在重试";
}

async function refreshState() {
  if (poll) return;
  const generation = session;
  const request = new AbortController();
  poll = request;
  const timeout = window.setTimeout(() => request.abort(), 12000);
  try {
    const state = await readMessagePage("state", request.signal);
    const missing = [];
    let before = state.nextBefore;
    // A backgrounded tab may miss more than one page of incoming messages.
    while (latestSequence !== undefined && before > latestSequence + 1) {
      const page = await readMessagePage(`history?before=${before}`, request.signal);
      missing.push(page.messages);
      before = page.nextBefore;
    }
    if (generation !== session || request !== poll) return;
    const opening = !authenticated;
    const wasBusy = busy;
    if (opening) historyBefore = state.nextBefore;
    authenticated = true;
    busy = Boolean(state.busy);
    $("shell").hidden = false;
    $("entry").hidden = true;
    for (const messages of missing.reverse()) renderMessagePage(messages);
    renderMessagePage(state.messages);
    observeReplyCompletion(state.latestReplyId);
    latestSequence = state.messages.at(-1)?.sequence;
    updateHistoryButton();
    if (following) scrollToLatest();
    else updateFollowing();
    stateFailures = 0;
    stateRetryNotice = "";
    updateComposer();
    refreshToolbar(wasBusy !== busy);
    if (opening) resizeComposer();
    await refreshHistoryMedia(request);
  } catch (error) {
    if (generation !== session || request !== poll) return;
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

async function readMessagePage(path, signal) {
  const page = await api(path, { signal });
  if (!Array.isArray(page?.messages)) throw new Error("Loom 返回了无法读取的消息记录。");
  return page;
}

function updateHistoryButton() {
  historyButton.hidden = historyBefore == null;
  historyButton.disabled = Boolean(historyRequest);
  setText(historyButton, historyRequest ? "正在加载…" : historyFailed ? "重试加载更早的消息" : "加载更早的消息");
}

async function loadOlderMessages() {
  if (!authenticated || historyBefore == null || historyRequest) return;
  const request = new AbortController();
  historyRequest = request;
  const before = historyBefore;
  const timeout = window.setTimeout(() => request.abort(), 12000);
  historyFailed = false;
  updateHistoryButton();
  try {
    const page = await readMessagePage(`history?before=${before}`, request.signal);
    if (request !== historyRequest) return;
    const anchor = messageList.firstElementChild;
    const anchorTop = anchor?.getBoundingClientRect().top;
    renderMessagePage(page.messages);
    historyBefore = page.nextBefore;
    updateHistoryButton();
    // Keep the former first row at the same position as history is prepended.
    if (anchor) messageScroll.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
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
  setText(loginButton, "正在登录…");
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
    setText(loginButton, "登录");
  }
});

function scrollToLatest() {
  following = true;
  messageScroll.scrollTop = messageScroll.scrollHeight;
  $("jumpButton").hidden = true;
}

function updateFollowing() {
  following = messageScroll.scrollHeight - messageScroll.scrollTop - messageScroll.clientHeight < 64;
  $("jumpButton").hidden = following;
}

function attachInline(parent, text) {
  const inline = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  let previous = 0;
  for (const match of text.matchAll(inline)) {
    const literal = match[0];
    parent.append(text.slice(previous, match.index));
    if (literal.startsWith("`")) {
      parent.append(element("code", "", literal.slice(1, -1)));
    } else if (literal.startsWith("**")) {
      parent.append(element("strong", "", literal.slice(2, -2)));
    } else {
      const split = literal.lastIndexOf("](");
      const link = element("a", "", literal.slice(1, split));
      link.href = literal.slice(split + 2, -1);
      if (link.hostname && ["https:", "http:"].includes(link.protocol)) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        parent.append(link);
      } else {
        parent.append(literal);
      }
    }
    previous = match.index + literal.length;
  }
  parent.append(text.slice(previous));
}

const answerListItem = /^(?:([-+*])|(\d+)\.)\s+(.*)$/;
const answerHeading = /^(#{1,6})\s+(.*)$/;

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

function renderAnswer(target, text) {
  const fragment = document.createDocumentFragment();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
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
    if (line.startsWith("```")) {
      flushParagraph();
      list = undefined;
      if (code) {
        code = undefined;
      } else {
        code = element("code");
        const pre = element("pre");
        pre.append(code);
        fragment.append(pre);
      }
      continue;
    }
    if (code) {
      code.append(`${line}\n`);
      continue;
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
  target.replaceChildren(fragment);
}

function showImagePreview(link, name) {
  const previewUrl = new URL(link.href);
  previewUrl.searchParams.set("preview", "1");
  setText($("imagePreviewTitle"), name);
  const download = $("imagePreviewDownload");
  download.href = link.href;
  download.download = name;
  imagePreviewImage.hidden = true;
  showError("imagePreviewStatus", "正在加载图片…");
  link.focus({ preventScroll: true });
  imagePreview.showModal();
  imagePreviewImage.src = previewUrl;
}

$("imagePreviewClose").addEventListener("click", () => imagePreview.close());
imagePreview.addEventListener("close", () => {
  if (imagePreview.open) return;
  imagePreviewImage.removeAttribute("src");
  $("imagePreviewDownload").removeAttribute("href");
});
imagePreviewImage.addEventListener("load", () => {
  if (!imagePreview.open) return;
  imagePreviewImage.hidden = false;
  showError("imagePreviewStatus");
});
imagePreviewImage.addEventListener("error", () => {
  if (!imagePreview.open) return;
  imagePreviewImage.hidden = true;
  showError("imagePreviewStatus", "图片无法预览，可以下载后查看。");
});

function attachmentChip(file, onRemove) {
  const name = file.name || "下载附件";
  const canPreview = previewableImageExtension.test(name.trimEnd());
  const icon = $(canPreview || /\.svg$/i.test(name.trimEnd()) ? "attachmentImageIcon" : "attachmentFileIcon");
  const item = element("li", "attachment-chip");
  const label = element(onRemove ? "span" : "a", "attachment-label");
  label.title = name;
  label.append(icon.content.cloneNode(true), element("span", "attachment-name", name));
  item.append(label);
  if (onRemove) {
    const remove = element("button", "quiet attachment-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `移除附件 ${name}`);
    remove.addEventListener("click", onRemove);
    item.append(remove);
  } else {
    label.href = file.url || `/api/attachment/${encodeURIComponent(file.id)}`;
    label.download = file.name || "";
    if (canPreview) {
      label.setAttribute("aria-haspopup", "dialog");
      label.addEventListener("click", (event) => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        showImagePreview(label, name);
      });
    }
  }
  return item;
}

function newMessage() {
  const row = element("li", "message");
  const time = element("time", "message-time");
  time.hidden = true;
  const body = element("div", "message-body");
  const audio = element("div", "message-voice");
  const player = element("audio");
  player.controls = true;
  player.preload = "none";
  player.setAttribute("aria-label", "播放原始录音");
  const voiceStatus = element("p");
  audio.append(player, voiceStatus);
  const content = element("div", "message-text");
  const attachments = element("ul", "attachment-list message-attachments");
  attachments.setAttribute("aria-label", "附件");
  const pending = element("p", "message-pending", "工作中...");
  body.append(attachments, audio, content, pending);
  row.append(body, time);
  return { row, time, audio, player, voiceStatus, content, attachments, pending };
}

function updateMessage(node, data) {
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
    else renderAnswer(node.content, text);
    node.content.hidden = !text;
    node.text = text;
  }
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  const attachmentSignature = JSON.stringify(attachments);
  if (node.attachmentSignature !== attachmentSignature) {
    node.attachments.replaceChildren(...attachments.filter((file) => file.id).map((file) => attachmentChip(file)));
    node.attachments.hidden = !node.attachments.childElementCount;
    node.attachmentSignature = attachmentSignature;
  }
  const audio = data.audio;
  if (publicSession && (audio?.url || attachments.some((file) => file.url))) {
    mediaNodes.add(node);
    node.refreshMediaAt = Date.now() + mediaRefreshInterval;
  } else {
    mediaNodes.delete(node);
  }
  const source = audio?.id && audio.playable !== false ? audio.url || `/api/audio/${encodeURIComponent(audio.id)}` : "";
  const replacesAudio = node.audioId !== audio?.id;
  // A refreshed public download link must not interrupt audio already playing.
  if (node.audioSource !== source && (!source || replacesAudio || node.player.paused || node.player.error)) {
    if (source) {
      const position = replacesAudio ? 0 : node.player.currentTime;
      node.player.src = source;
      if (position > 0) {
        node.player.addEventListener("loadedmetadata", () => {
          if (node.audioSource === source) node.player.currentTime = Math.min(position, node.player.duration || position);
        }, { once: true });
      }
    }
    else if (node.player.hasAttribute("src")) {
      node.player.removeAttribute("src");
      node.player.load();
    }
    node.audioSource = source;
    node.audioId = audio?.id;
  }
  const voiceStatus = audio?.error || (audio && voiceLabels.get(audio.state)) || "";
  node.player.hidden = !source;
  setText(node.voiceStatus, voiceStatus);
  node.voiceStatus.hidden = !voiceStatus;
  node.audio.hidden = !source && !voiceStatus;
  node.pending.hidden = !data.pending;
}

function removeMessage(row) {
  mediaNodes.delete(messageNodes.get(row.dataset.id));
  messageNodes.delete(row.dataset.id);
  const next = row.nextElementSibling;
  row.remove();
  return next;
}

function renderMessagePage(messages) {
  if (!messages.length) return;
  const first = messages[0];
  let current = messageNodes.get(first.id)?.row ?? null;
  if (!current && first.sequence <= Number(messageList.lastElementChild?.dataset.sequence)) {
    current = Array.from(messageList.children).find((row) => Number(row.dataset.sequence) >= first.sequence) ?? null;
  }
  for (const message of messages) {
    while (current && Number(current.dataset.sequence) < message.sequence) current = removeMessage(current);
    let node = messageNodes.get(message.id);
    if (!node) {
      node = newMessage();
      node.row.dataset.id = message.id;
      node.row.dataset.sequence = message.sequence;
      messageNodes.set(message.id, node);
    }
    updateMessage(node, message);
    if (current === node.row) current = current.nextElementSibling;
    else messageList.insertBefore(node.row, current);
  }
  while (current && Number(current.dataset.sequence) <= messages.at(-1).sequence) current = removeMessage(current);
  $("emptyChat").hidden = true;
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

function canSendMessage() {
  return authenticated && !busy && !sending && !toolbarAction && !["starting", "finishing"].includes(recording?.phase);
}

function setButtonLabel(button, label) {
  if (button.title === label) return;
  button.title = label;
  button.setAttribute("aria-label", label);
}

function updateComposer() {
  const phase = recording?.phase;
  const textLocked = sending === "message";
  const attachmentsLocked = Boolean(sending) || phase === "finishing";
  const voiceLocked = phase === "starting" || phase === "finishing" || sending === "voice";
  const paused = phase === "paused";
  const canSend = canSendMessage();
  sendButton.disabled = !canSend || !(messageInput.value.trim() || files.length);
  setButtonLabel(sendButton, textLocked ? "发送中…" : "发送");
  recordButton.hidden = Boolean(recording);
  recordingStrip.hidden = !recording;
  recordingStrip.setAttribute("aria-busy", String(voiceLocked));
  setButtonLabel(recordButton, canRecord ? "开始录音" : "选择语音文件");
  cancelRecordingButton.disabled = !recording || voiceLocked;
  toggleRecordingButton.disabled = phase !== "recording" && !paused;
  confirmRecordingButton.disabled = !recording || !canSend;
  setButtonLabel(toggleRecordingButton, paused ? "继续录音" : "暂停录音");
  $("pauseIcon").toggleAttribute("hidden", paused);
  $("resumeIcon").toggleAttribute("hidden", !paused);
  setText(composerStatus, stateRetryNotice);
  composerStatus.hidden = !stateRetryNotice;
  $("attachButton").disabled = attachmentsLocked;
  fileInput.disabled = attachmentsLocked;
  messageInput.readOnly = textLocked;
  for (const button of $("draftFiles").querySelectorAll("button")) button.disabled = attachmentsLocked;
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
  const area = $("draftFiles");
  area.hidden = files.length === 0;
  area.replaceChildren(...files.map((file) => attachmentChip(file, () => {
    files = files.filter((item) => item !== file);
    renderDraftFiles();
    $("attachButton").focus();
  })));
  updateComposer();
}

function addDraftFiles(selection) {
  if (fileInput.disabled || !selection.length) return;
  if ([...files, ...selection].reduce((total, file) => total + file.size, 0) >= uploadLimit) {
    showError("composerError", "单条消息的附件总大小须小于 128 MB。");
    return;
  }
  files.push(...selection);
  showError("composerError");
  renderDraftFiles();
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
  if (restoreFocus) recordButton.focus({ preventScroll: true });
}

function drawWaveform(levels) {
  const offset = waveBars.length - levels.length;
  for (const [index, bar] of waveBars.entries()) {
    bar.style.height = `${Math.round(3 + (levels[index - offset] ?? 0) * .17)}px`;
  }
}

function startMeter(draft) {
  const context = draft.audioContext;
  if (!context) return;
  try {
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(draft.stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const levels = [];
    draft.meterTimer = window.setInterval(() => {
      if (draft.phase !== "recording" || context.state !== "running") return;
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      levels.push(Math.min(100, Math.round(300 * Math.sqrt(energy / samples.length))));
      if (levels.length > waveBars.length) levels.shift();
      drawWaveform(levels);
    }, 50);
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
    showError("composerError", file.size ? "语音文件须小于 128 MB。" : "录音为空，请重试。");
    return;
  }
  draft.file = file;
  draft.phase = "draft";
  if (confirmed && canSendMessage()) submitMessage(file);
  else {
    showError("composerError", confirmed ? "请等当前消息处理完成后再发送录音。" : "录音已结束，已录制的部分可以发送。");
    updateComposer();
  }
}

async function startRecording() {
  if (!authenticated || recording) return;
  if (!canRecord) {
    showError("composerError", window.isSecureContext
      ? "这个浏览器不支持直接录音，可以选择已有的语音文件。"
      : "浏览器录音需要安全的 HTTPS 连接，也可以选择已有的语音文件。");
    $("audioInput").click();
    return;
  }
  const restoreFocus = document.activeElement === recordButton;
  const draft = { phase: "starting", restoreFocus };
  recording = draft;
  drawWaveform([]);
  showError("composerError");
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
      showError("composerError", "录音中断，请重试。");
    });
    recorder.addEventListener("stop", () => {
      const type = chunks[0]?.type || recorder.mimeType || mimeType || "audio/webm";
      finishRecording(draft, chunks, type);
    });
    recorder.start();
    draft.phase = "recording";
    startMeter(draft);
    updateComposer();
    if (restoreFocus && document.activeElement === document.body) toggleRecordingButton.focus({ preventScroll: true });
  } catch (error) {
    if (recording !== draft) return;
    clearRecording();
    const permission = error.name === "NotAllowedError" || error.name === "SecurityError";
    showError("composerError", permission ? "请在浏览器中允许访问麦克风，然后重试。" : "无法启动录音，请检查麦克风后重试。");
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
    showError("composerError");
    updateComposer();
  } catch {
    showError("composerError", "无法暂停或继续录音，请重试。");
  }
}

function confirmRecording() {
  if (confirmRecordingButton.disabled) return;
  const draft = recording;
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
    showError("composerError", "无法结束录音，请重试。");
    updateComposer();
  }
}

async function submitMessage(audio) {
  if (!canSendMessage()) return;
  if (audio && files.reduce((total, file) => total + file.size, audio.size) >= uploadLimit) {
    showError("composerError", "语音和附件的总大小须小于 128 MB。");
    updateComposer();
    return;
  }
  const generation = session;
  const form = new FormData();
  form.append("text", audio ? "" : messageInput.value.trim());
  if (audio) form.append("audio", audio);
  for (const file of files) form.append("files", file);
  sending = audio ? "voice" : "message";
  updateComposer();
  showError("composerError");
  try {
    await api("messages", { method: "POST", body: form, failure: "消息发送失败，请重试。" });
    if (generation !== session) return;
    if (!audio) messageInput.value = "";
    files = [];
    renderDraftFiles();
    if (audio) {
      if (recording?.file === audio) clearRecording();
    } else {
      resizeComposer();
    }
    scrollToLatest();
    busy = true;
  } catch (error) {
    if (generation !== session) return;
    if (error.status === 401) {
      leaveChat(signInExpired);
    } else {
      showError("composerError", error.message);
    }
  } finally {
    if (generation === session) {
      sending = false;
      updateComposer();
      stopPolling();
      refreshState();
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
  resizeComposer();
  updateComposer();
});

$("attachButton").addEventListener("click", () => {
  fileInput.click();
});
fileInput.addEventListener("change", () => {
  const selection = [...fileInput.files];
  fileInput.value = "";
  addDraftFiles(selection);
});
composer.addEventListener("paste", (event) => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const selection = clipboard.files.length ? [...clipboard.files] : Array.from(clipboard.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!selection.length) return;
  event.preventDefault();
  addDraftFiles(selection);
});
$("audioInput").addEventListener("change", (event) => {
  const [file] = event.target.files;
  event.target.value = "";
  if (!file || recording || !authenticated) return;
  if (!file.size || file.size >= uploadLimit) {
    showError("composerError", file.size ? "语音文件须小于 128 MB。" : "语音文件为空。");
    return;
  }
  recording = { phase: "draft", file, restoreFocus: document.activeElement === recordButton };
  drawWaveform([]);
  showError("composerError");
  updateComposer();
  if (!confirmRecordingButton.disabled && document.activeElement === document.body) confirmRecordingButton.focus({ preventScroll: true });
});
recordButton.addEventListener("click", startRecording);
toggleRecordingButton.addEventListener("click", toggleRecording);
confirmRecordingButton.addEventListener("click", confirmRecording);
cancelRecordingButton.addEventListener("click", () => {
  clearRecording();
  showError("composerError");
});
$("retryButton").addEventListener("click", refreshState);
historyButton.addEventListener("click", loadOlderMessages);
$("jumpButton").addEventListener("click", () => {
  scrollToLatest();
  messageScroll.focus({ preventScroll: true });
});
messageScroll.addEventListener("scroll", () => {
  updateFollowing();
  if (!following && !historyFailed && messageScroll.scrollTop < 96) loadOlderMessages();
}, { passive: true });
new ResizeObserver(() => { if (following) scrollToLatest(); }).observe(messageScroll);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) disconnectOverview();
  else {
    if (authenticated) refreshState();
    connectOverview();
  }
});
window.addEventListener("online", () => {
  if (authenticated && stateFailures) refreshState();
});
window.addEventListener("pagehide", clearRecording);
window.addEventListener("pagehide", disconnectOverview);
window.addEventListener("pageshow", connectOverview);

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
  root.toggleAttribute("data-visual-viewport", Boolean(followingViewport));
  if (!followingViewport) return;

  // The app is positioned in page coordinates. The keyboard can pan the
  // visual viewport while also reducing its height.
  const top = Math.max(0, visualViewport.pageTop ?? window.scrollY + visualViewport.offsetTop);
  root.style.setProperty("--visible-top", `${top}px`);
  root.style.setProperty("--visible-height", `${visualViewport.height}px`);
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
touchLayout.addEventListener("change", scheduleViewportLayout);
document.addEventListener("focusin", settleViewportAfterFocus);
document.addEventListener("focusout", settleViewportAfterFocus);
sizeToViewport();
updateComposer();
refreshState();
