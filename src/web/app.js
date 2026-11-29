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
const sendButton = $("sendButton");
const recordButton = $("recordButton");
const composerHint = $("composerHint");
const mobileLayout = window.matchMedia("(max-width: 52rem)");
const touchLayout = window.matchMedia("(any-pointer: coarse)");
const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
const publicSession = document.documentElement.dataset.publicSession === "true";
const storageKey = "loom-web-session";
const signInExpired = "登录已过期，请重新登录。";
const uploadLimit = 128 * 1024 * 1024;
const messageNodes = new Map();
const mediaNodes = new Set();
const mediaRefreshInterval = 10 * 60_000;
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
let offline = false;
let sending = false;
let poll;
let pollTimer;
let following = true;
let historyBefore;
let historyRequest;
let historyFailed = false;
let latestSequence;
let files = [];
let voice;
let capture;
let startingCapture = false;
let publicToken;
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
  setText(passwordToggle, visible ? "隐藏" : "显示");
  passwordToggle.setAttribute("aria-label", visible ? "隐藏密码" : "显示密码");
}

async function api(path, { failure, ...options } = {}) {
  if (publicToken) options.headers = { ...options.headers, Authorization: `Bearer ${publicToken}` };
  const response = await fetch(`/api/${path}`, { credentials: publicSession ? "omit" : "same-origin", cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error || failure || "Loom 请求失败，请稍后重试。");
    error.status = response.status;
    throw error;
  }
  return data;
}

function stopPolling() {
  window.clearTimeout(pollTimer);
  poll?.abort();
  poll = undefined;
}

function leaveChat(message = "") {
  setPublicToken();
  session += 1;
  stopPolling();
  historyRequest?.abort();
  historyRequest = undefined;
  historyBefore = undefined;
  historyFailed = false;
  latestSequence = undefined;
  stopCapture(true);
  startingCapture = false;
  authenticated = false;
  busy = false;
  offline = false;
  sending = false;
  files = [];
  clearVoice();
  messageInput.value = "";
  $("fileInput").value = "";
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
  renderDraftFiles();
}

function schedulePoll() {
  window.clearTimeout(pollTimer);
  if (authenticated) {
    pollTimer = window.setTimeout(refreshState, document.hidden ? 5000 : 1250);
  }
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
    if (opening) historyBefore = state.nextBefore;
    authenticated = true;
    busy = Boolean(state.busy);
    offline = false;
    $("shell").hidden = false;
    $("entry").hidden = true;
    for (const messages of missing.reverse()) renderMessagePage(messages);
    renderMessagePage(state.messages);
    latestSequence = state.messages.at(-1)?.sequence;
    updateHistoryButton();
    if (following) scrollToLatest();
    else updateFollowing();
    updateComposer();
    if (opening) resizeComposer();
    await refreshHistoryMedia(request);
  } catch (error) {
    if (generation !== session || request !== poll) return;
    if (error.status === 401) {
      leaveChat(authenticated || publicToken ? signInExpired : "");
    } else if (authenticated) {
      offline = true;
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
  for (const line of lines) {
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
    const listItem = /^(?:([-+*])|(\d+)\.)\s+(.*)$/.exec(line);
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
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const node = element(`h${Math.min(heading[1].length + 1, 6)}`);
      attachInline(node, heading[2]);
      fragment.append(node);
    } else if (!line.trim()) {
      flushParagraph();
    } else {
      paragraph.push(line);
    }
  }
  flushParagraph();
  target.replaceChildren(fragment);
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
  const attachments = element("ul", "message-attachments");
  attachments.setAttribute("aria-label", "附件");
  const pending = element("p", "message-pending", "正在回复…");
  body.append(audio, content, attachments, pending);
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
    node.attachments.replaceChildren(...attachments.filter((file) => file.id).map((file) => {
      const item = element("li");
      const link = element("a", "", file.name || "下载附件");
      link.href = file.url || `/api/attachment/${encodeURIComponent(file.id)}`;
      link.download = file.name || "";
      item.append(link);
      return item;
    }));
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

function updateComposer() {
  const hasDraft = messageInput.value.trim() || files.length || voice;
  const locked = sending;
  sendButton.disabled = !authenticated || !hasDraft || busy || locked || Boolean(capture) || startingCapture;
  const sendLabel = sending ? "发送中…" : "发送";
  if (sendButton.title !== sendLabel) {
    sendButton.setAttribute("aria-label", sendLabel);
    sendButton.title = sendLabel;
  }
  recordButton.hidden = Boolean(capture);
  recordButton.disabled = locked || Boolean(capture) || startingCapture || Boolean(voice);
  const recordLabel = startingCapture ? "等待麦克风…" : canRecord ? "开始录音" : "选择语音文件";
  if (recordButton.title !== recordLabel) {
    recordButton.setAttribute("aria-label", recordLabel);
    recordButton.title = recordLabel;
  }
  const waiting = startingCapture && !capture;
  const status = offline ? "连接中断，正在重试" : waiting ? "等待麦克风…" : busy ? "处理中…" : "";
  composerHint.dataset.state = status ? "status" : "shortcut";
  setText(composerHint, status || "Enter 发送 · Shift Enter 换行");
  $("attachButton").disabled = locked;
  $("removeRecording").disabled = locked;
  messageInput.readOnly = locked;
  for (const button of $("draftFiles").querySelectorAll("button")) button.disabled = locked;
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
  area.replaceChildren(...files.map((file) => {
    const chip = element("div", "file-chip");
    const name = element("span", "", file.name);
    name.title = file.name;
    const remove = element("button", "quiet", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `移除附件 ${file.name}`);
    remove.addEventListener("click", () => {
      files = files.filter((item) => item !== file);
      renderDraftFiles();
      $("attachButton").focus();
    });
    chip.append(name, remove);
    return chip;
  }));
  updateComposer();
}

function clearVoice() {
  if (!voice) return;
  const player = $("draftPlayer");
  player.removeAttribute("src");
  player.load();
  URL.revokeObjectURL(voice.url);
  voice = undefined;
  $("voiceDraft").hidden = true;
  updateComposer();
}

function setVoice(file) {
  if (file.size >= uploadLimit) {
    showError("composerError", "语音文件须小于 128 MB。");
    return;
  }
  clearVoice();
  voice = { file, url: URL.createObjectURL(file) };
  $("draftPlayer").src = voice.url;
  $("voiceDraft").hidden = false;
  updateComposer();
}

function releaseStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

function resetCapture(recording) {
  releaseStream(recording.stream);
  window.clearInterval(recording.timer);
  if (capture !== recording) return;
  capture = undefined;
  $("recording").hidden = true;
  updateComposer();
}

function stopCapture(discard = false) {
  if (!capture) return;
  const recording = capture;
  recording.discard = discard;
  if (recording.recorder.state !== "inactive") recording.recorder.stop();
  if (discard) resetCapture(recording);
  else $("stopRecording").disabled = true;
}

function tickRecording(recording) {
  const elapsed = Math.floor((performance.now() - recording.startedAt) / 1000);
  const minutes = Math.floor(elapsed / 60);
  const seconds = String(elapsed % 60).padStart(2, "0");
  setText($("recordingTime"), `${minutes}:${seconds}`);
}

async function startCapture() {
  if (files.length) {
    showError("composerError", "请先发送或移除附件，再录制语音。");
    return;
  }
  if (!canRecord) {
    showError("composerError", window.isSecureContext
      ? "这个浏览器不支持直接录音，可以选择已有的语音文件。"
      : "浏览器录音需要安全的 HTTPS 连接，也可以选择已有的语音文件。");
    $("audioInput").click();
    return;
  }
  if (capture || startingCapture || voice || sending) return;
  const generation = session;
  let stream;
  startingCapture = true;
  showError("composerError");
  updateComposer();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (generation !== session) {
      releaseStream(stream);
      return;
    }
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"]
      .find((type) => MediaRecorder.isTypeSupported?.(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    const recording = { recorder, stream, startedAt: performance.now(), discard: false };
    capture = recording;
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size) chunks.push(event.data);
    });
    recorder.addEventListener("error", () => {
      if (capture !== recording) return;
      recording.discard = true;
      resetCapture(recording);
      if (generation === session) showError("composerError", "录音中断，请重试。");
    });
    recorder.addEventListener("stop", () => {
      resetCapture(recording);
      if (recording.discard || generation !== session) return;
      if (!chunks.length) {
        showError("composerError", "录音为空，请重试。");
        return;
      }
      const type = chunks[0].type || recorder.mimeType || mimeType || "audio/webm";
      const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
      setVoice(new File(chunks, `录音.${extension}`, { type }));
    });
    recorder.start();
    $("stopRecording").disabled = false;
    $("recording").hidden = false;
    tickRecording(recording);
    recording.timer = window.setInterval(() => tickRecording(recording), 250);
    if (document.activeElement === recordButton) $("stopRecording").focus();
  } catch (error) {
    if (capture && capture.stream === stream) resetCapture(capture);
    else releaseStream(stream);
    if (generation === session) {
      const permission = error.name === "NotAllowedError" || error.name === "SecurityError";
      showError("composerError", permission ? "请在浏览器中允许访问麦克风，然后重试。" : "无法启动录音，请检查麦克风后重试。");
    }
  } finally {
    if (generation === session) {
      startingCapture = false;
      updateComposer();
    }
  }
}

composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sendButton.disabled) return;
  const generation = session;
  const form = new FormData();
  form.append("text", messageInput.value.trim());
  for (const file of files) form.append("files", file);
  if (voice) form.append("audio", voice.file);
  sending = true;
  updateComposer();
  showError("composerError");
  try {
    await api("messages", { method: "POST", body: form, failure: "消息发送失败，请重试。" });
    if (generation !== session) return;
    messageInput.value = "";
    files = [];
    clearVoice();
    renderDraftFiles();
    resizeComposer();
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
});

messageInput.addEventListener("input", () => {
  resizeComposer();
  updateComposer();
});

messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !mobileLayout.matches) {
    if (!sendButton.disabled) {
      event.preventDefault();
      composer.requestSubmit();
    }
  }
});

$("attachButton").addEventListener("click", () => {
  if (capture || startingCapture || voice) {
    showError("composerError", "请先发送或移除录音，再添加附件。");
    return;
  }
  $("fileInput").click();
});
$("fileInput").addEventListener("change", (event) => {
  const selection = [...event.target.files];
  event.target.value = "";
  if ([...files, ...selection].reduce((total, file) => total + file.size, 0) >= uploadLimit) {
    showError("composerError", "单条消息的附件总大小须小于 128 MB。");
    return;
  }
  files.push(...selection);
  showError("composerError");
  renderDraftFiles();
});
$("audioInput").addEventListener("change", (event) => {
  const [file] = event.target.files;
  event.target.value = "";
  if (file) {
    showError("composerError");
    setVoice(file);
  }
});
recordButton.addEventListener("click", startCapture);
$("stopRecording").addEventListener("click", () => stopCapture());
$("cancelRecording").addEventListener("click", () => {
  stopCapture(true);
  recordButton.focus();
});
$("removeRecording").addEventListener("click", () => {
  clearVoice();
  recordButton.focus();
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
  if (!document.hidden && authenticated) refreshState();
});
window.addEventListener("pagehide", () => stopCapture(true));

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
