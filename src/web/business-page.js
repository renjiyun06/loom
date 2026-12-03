import {businessComponents, stateNames} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback} from "./business-playback.js";
import {createZhihuReader} from "./zhihu-reader.js";

function watchFeed({fetchPage, onUnauthorized, onData, onError, interval = 2500, failureMessage}) {
  let running = false, pending, timer;
  async function read() {
    if (!running || pending) return;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    let delay = interval;
    try {
      const data = await fetchPage(controller.signal);
      if (pending === controller && onData(data) === true) delay = 40;
    } catch (error) {
      if (pending !== controller) return;
      if (error.status === 401) {
        running = false;
        onUnauthorized();
        return;
      }
      delay = 5000;
      onError(failureMessage, error, controller.signal.aborted);
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = null;
        if (running) timer = setTimeout(read, delay);
      }
    }
  }
  return {
    start() { if (!running) { running = true; read(); } },
    stop() {
      running = false;
      clearTimeout(timer);
      pending?.abort();
      pending = null;
    },
  };
}

function watchTopology({api, ...callbacks}) {
  return watchFeed({...callbacks, fetchPage: signal => api("session-requests/topology", {signal}),
    failureMessage: "暂时无法读取交办拓扑。",
    onError(message, error, timedOut) { callbacks.onError(timedOut ? "读取交办超时。" : error.message || message); }});
}

export function createBusinessPage({api, openOverview, openSummaries, renderReply, onUnauthorized, onVoiceInput, onConversationToggle}) {
  const byId = id => document.getElementById(id);
  const notices = [byId("businessNotice"), byId("phoneBusinessNotice")];
  const voicePanel = byId("businessVoicePanel");
  const sessions = new Map();
  let topology, topologyKey, sources, sourcesKey, cursor, recentCount;
  let visible = false, frame = 0, readerRequested = false;
  let topologyError = "", overviewError = "", sourceError = "", handoffError = "";

  function showNotice() {
    const text = [topologyError, overviewError, sourceError, handoffError].filter(Boolean).join(" ");
    for (const notice of notices) {
      notice.textContent = text;
      notice.hidden = !text;
    }
  }

  const details = createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized, onConversationToggle,
    onToggle(id, open) { desktopCanvas.toggleDetails(id, open); },
    onQueueChange() { if (canvas === phoneCanvas) schedulePaint(); },
  });
  const desktopCanvas = createBusinessCanvas({
    svg: byId("businessCanvas"),
    details,
    onVoiceInput: voicePanel && onVoiceInput,
    voicePanel,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  const phoneCanvas = createBusinessCanvas({svg: byId("phoneBusinessCanvas"), readOnly: true});
  let canvas = desktopCanvas;
  let playback = createBusinessPlayback({canvas});

  function paint() {
    frame = 0;
    if (!visible) return;
    const graph = businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount});
    details.reconcile(graph.nodes.filter(node => node.kind === "session").map(node => node.sessionId));
    if (canvas === phoneCanvas) {
      for (const node of graph.nodes) {
        if (node.id === "call-queue") node.subtitle = details.queueSummary().label;
        const row = sessions.get(node.sessionId);
        if (row?.state === "running" && row.latestActivity?.title) node.subtitle = row.latestActivity.title;
      }
    }
    canvas.update(graph);
    details.setReaderAvailable(Boolean(sources?.inventory?.zhihu));
    if (readerRequested && details.openReader()) readerRequested = false;
  }
  function schedulePaint() {
    if (visible && !frame) frame = requestAnimationFrame(paint);
  }

  const overview = window.LoomSessionActivity.createEventFeed({
    openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
    onStatus(message) {
      if (message && !overviewError) {
        for (const id of sessions.keys()) sessions.set(id, {id, state: "unknown"});
        schedulePaint();
      }
      overviewError = message;
      details.setOverviewStatus(message);
      showNotice();
    },
    onFrame(type, payload) {
      const rows = type === "snapshot" ? payload.sessions : [payload];
      let changed = type === "snapshot";
      if (changed) sessions.clear();
      for (const row of rows) {
        const {id} = row;
        const previous = sessions.get(id);
        if (!previous || ["state", "modelLabel", "model", "effort", "fast", "contextPercent"].some(key => previous[key] !== row[key])) changed = true;
        sessions.set(id, row);
        details.updateSession(row, type === "session");
      }
      if (changed || canvas === phoneCanvas) schedulePaint();
    },
  });
  const requests = watchTopology({
    api, onUnauthorized,
    onData(value) {
      topologyError = "";
      showNotice();
      const key = JSON.stringify(value);
      if (key === topologyKey) return;
      topology = value;
      topologyKey = key;
      schedulePaint();
    },
    onError(message) {
      topologyError = message;
      if (topology?.active) {
        topology = {sessions: topology.sessions};
        topologyKey = undefined;
        schedulePaint();
      }
      showNotice();
    },
  });
  const dataFeed = watchFeed({
    fetchPage: signal => api("business/sources", {signal}), interval: 5000, onUnauthorized,
    failureMessage: "暂时无法更新业务数据。",
    onData(value) {
      sourceError = value.inventory ? "" : "暂时无法读取运行中的项目和程序名册。";
      showNotice();
      const key = JSON.stringify(value);
      if (key !== sourcesKey) { sources = value; sourcesKey = key; schedulePaint(); }
    },
    onError(message) { sourceError = message; showNotice(); },
  });
  const handoffs = watchFeed({
    fetchPage: signal => api("business/handoffs" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), {signal}),
    onUnauthorized, failureMessage: "暂时无法更新交办记录。",
    onData(page) {
      cursor = page.cursor;
      if (recentCount !== page.recent.length) { recentCount = page.recent.length; schedulePaint(); }
      handoffError = "";
      showNotice();
      playback.update(page);
      return page.hasMore === true;
    },
    onError(message, error) {
      handoffError = message;
      if (error.status === 400 && cursor) { cursor = null; playback.reset(); }
      showNotice();
    },
  });

  byId("businessZoomIn").addEventListener("click", () => desktopCanvas.zoomBy(1.25));
  byId("businessZoomOut").addEventListener("click", () => desktopCanvas.zoomBy(1 / 1.25));
  byId("businessFit").addEventListener("click", () => desktopCanvas.fit());
  byId("businessReset").addEventListener("click", () => desktopCanvas.reset());

  function show(phone) {
    const next = phone ? phoneCanvas : desktopCanvas;
    if (visible && canvas === next) return;
    if (canvas !== next) {
      hide();
      canvas = next;
      playback = createBusinessPlayback({canvas});
    }
    visible = true;
    canvas.resize();
    schedulePaint();
    showNotice();
    requests.start();
    overview.start();
    details.show(phone);
    dataFeed.start();
    handoffs.start();
  }
  function hide() {
    visible = false;
    readerRequested = false;
    requests.stop();
    overview.stop();
    details.hide();
    dataFeed.stop();
    handoffs.stop();
    cursor = null;
    playback.reset();
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function reset() {
    hide();
    details.reset();
    sessions.clear();
    topology = topologyKey = undefined;
    sources = sourcesKey = recentCount = undefined;
    overviewError = topologyError = sourceError = handoffError = "";
    desktopCanvas.update({nodes: [], edges: []});
    phoneCanvas.update({nodes: [], edges: []});
  }
  function openReader() {
    readerRequested = !details.openReader();
  }
  return {show, hide, reset, openReader, positionVoicePanel: desktopCanvas.positionVoicePanel};
}

function createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized, onToggle, onConversationToggle, onQueueChange}) {
  const activities = new Map();
  let registered = [], queueView, jokeView;
  let visible = false, nextId = 0, overviewNotice = "", queueData, queueNotice = "正在读取队列…";
  const emptyQueue = {current: null, waiting: []};
  const reader = createZhihuReader(api, onUnauthorized);
  const phoneReader = document.getElementById("phoneZhihu");
  const phoneReaderBody = phoneReader.querySelector(".bc-zhihu-body");
  let readerView, phoneVisible = false;

  function syncReader() {
    const host = visible && readerView && !readerView.body.hidden ? readerView.body :
      phoneVisible && phoneReader.open && !phoneReader.hidden ? phoneReaderBody : null;
    if (!host) { reader.hide(); return; }
    if (reader.element.parentElement !== host) host.append(reader.element);
    reader.show();
  }
  function rememberReader(open) {
    const surface = phoneVisible && phoneReader.closest("#chat") ? "drawer" : "business";
    history.replaceState({...history.state, zhihuOpen: open ? surface : null}, "");
  }
  phoneReader.addEventListener("toggle", () => {
    if (phoneVisible) rememberReader(phoneReader.open);
    syncReader();
  });
  phoneReader.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !phoneReader.open) return;
    event.preventDefault();
    phoneReader.open = false;
    phoneReader.querySelector("summary").focus({preventScroll: true});
  });
  function createReaderView() {
    const body = element("section", "bc-detail-body bc-zhihu-body");
    body.id = "businessZhihu";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("aria-label", "知乎推荐阅读流");
    const toggle = readerToggle(body, "展开知乎推荐");
    toggle.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "收起知乎推荐" : "展开知乎推荐");
      rememberReader(open);
      onToggle("zhihu", open);
      syncReader();
    });
    return {toggle, body, dispose() { readerView = undefined; syncReader(); }};
  }
  function setReaderAvailable(available) {
    phoneReader.hidden = !available;
    if (!available) phoneReader.open = false;
    syncReader();
  }
  function openReader() {
    if (phoneVisible && !phoneReader.hidden) {
      phoneReader.open = true;
      syncReader();
      return true;
    }
    if (visible && readerView) {
      if (readerView.body.hidden) readerView.toggle.click();
      return true;
    }
    return false;
  }

  function element(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value) el.textContent = value;
    return el;
  }
  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function paintActivity(id, view, roll) {
    const row = sessions.get(id);
    const state = row?.state;
    const latest = !overviewNotice && state === "running" && row.latestActivity;
    const fallback = overviewNotice ? "活动连接中断" : stateNames.get(state) || "状态未知";
    view.toggle.title = id + " 活动记录 · " + (latest?.title || fallback);
    view.summary.update(latest || null, fallback,
      roll && view.body.hidden, false);
  }

  const queueFeed = window.LoomCallQueue.watch({api, endpoint: "session-call-queues", onUnauthorized,
    update(data) {
      queueData = data;
      queueNotice = "";
      updateQueue();
      onQueueChange();
      return Object.values(data).some(queue => queue.current || queue.waiting.length);
    },
    unavailable() {
      queueData = undefined;
      queueNotice = "暂时无法读取调用队列";
      updateQueue();
      onQueueChange();
    },
  });

  function bindEscape(toggle, body) {
    function close(event) {
      if (event.defaultPrevented || event.key !== "Escape" || body.hidden) return;
      event.preventDefault();
      toggle.click();
      toggle.focus({preventScroll: true});
    }
    for (const target of [toggle, body]) target.addEventListener("keydown", close);
  }

  function createActivity(id) {
    const toggle = element("button", "bc-detail-toggle bc-activity-toggle");
    const body = element("div", "bc-detail-body bc-activity-body chat-activity-panel");
    body.id = "business-activity-" + (++nextId);
    body.hidden = true;
    toggle.type = "button";
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    const summary = window.LoomSessionActivity.createRollingSummary();
    const name = element("span", "sr-only", id + " 活动记录 ");
    const arrow = element("span", "activity-card-chevron");
    arrow.setAttribute("aria-hidden", "true");
    toggle.append(name, summary.element, arrow);
    const history = window.LoomSessionActivity.createTranscript({api, renderReply, onUnauthorized, body,
      sessionId: id, openSummaries: id === "main" ? openSummaries : undefined});
    const view = {toggle, body, summary, history};
    toggle.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      onToggle("session:" + id, open);
      history.disclosure(open);
      if (open && visible) history.show();
      else history.hide();
    });
    bindEscape(toggle, body);
    paintActivity(id, view, false);
    return view;
  }

  function createQueueGroup(id) {
    const card = window.LoomCallQueue.createCard({id, element, setText, refresh: queueFeed.refresh,
      panelId: "business-session-queue-" + (++nextId)});
    const root = card.root, toggle = root.querySelector(".queue-toggle"), panel = root.querySelector(".queue-panel");
    root.classList.add("bc-queue-group");
    root.dataset.session = id;
    setText(toggle.querySelector(".rail-panel-title"), id);
    const idle = element("span", "bc-queue-idle");
    toggle.insertBefore(idle, toggle.lastElementChild);
    const group = {card, root, toggle, panel, idle, manual: false};
    toggle.addEventListener("click", () => { group.manual = true; updateQueue(); });
    root.addEventListener("keydown", e => {
      if (e.key === "Escape" && e.defaultPrevented) { group.manual = true; updateQueue(); }
    });
    return group;
  }

  function queueSummary() {
    const queues = Object.values(queueData || {});
    const current = queues.filter(queue => queue.current).length;
    const waiting = queues.reduce((count, queue) => count + queue.waiting.length, 0);
    const count = new Set([...registered, ...Object.keys(queueData || {})]).size + " 个会话";
    const status = queueNotice || (waiting || current ? "当前 " + current + " 项 · 等待 " + waiting + " 项" : "暂无调用");
    return {label: waiting || current ? status : queueNotice || count + " · " + status, title: count + " · " + status};
  }

  function updateQueue() {
    if (!queueView) return;
    const {body, summary, empty, groups} = queueView;
    const known = new Set([...registered, ...Object.keys(queueData || {})]);
    const ids = [...known].sort((a, b) =>
      a === b ? 0 : a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b));
    let previous = empty;
    for (const id of ids) {
      const queue = queueData && (Object.hasOwn(queueData, id) ? queueData[id] : emptyQueue);
      if (body.hidden) continue;
      let group = groups.get(id);
      if (!group) { group = createQueueGroup(id); groups.set(id, group); }
      const busy = Boolean(queue?.current || queue?.waiting.length);
      if (!group.manual) {
        group.panel.hidden = !busy;
        group.toggle.setAttribute("aria-expanded", String(busy));
      }
      group.card.update(queue, queueNotice);
      setText(group.idle, queueNotice || "暂无调用");
      group.idle.hidden = busy || !group.panel.hidden;
      if (previous.nextElementSibling !== group.root) previous.after(group.root);
      previous = group.root;
    }
    for (const [id, group] of groups) if (!known.has(id)) {
      if (group.root.contains(document.activeElement)) queueView.toggle.focus({preventScroll: true});
      group.root.remove();
      groups.delete(id);
    }
    empty.hidden = ids.length !== 0;
    if (!ids.length) setText(empty, queueNotice || "暂无已登记会话");
    const {label, title} = queueSummary();
    setText(summary, label);
    queueView.toggle.title = title;
  }

  function createQueue() {
    const toggle = element("button", "bc-detail-toggle bc-queue-toggle");
    toggle.type = "button";
    const body = element("div", "bc-detail-body queue-panel bc-queue-body");
    body.id = "business-shared-queue";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", "各会话的调用队列");
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    const summary = element("span", "bc-queue-summary");
    const arrow = element("span", "activity-card-chevron");
    arrow.setAttribute("aria-hidden", "true");
    toggle.append(element("span", "sr-only", "调用队列 "), summary, arrow);
    const content = element("div", "bc-queue-groups");
    const empty = element("div", "queue-empty bc-queue-no-sessions", "正在读取队列…");
    content.append(empty);
    body.append(content);
    queueView = {toggle, body, summary, empty, groups: new Map()};
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      updateQueue();
      onToggle("call-queue", !body.hidden);
      if (!body.hidden) queueFeed.refresh();
    });
    bindEscape(toggle, body);
    updateQueue();
    return queueView;
  }

  function readerToggle(body, label) {
    const toggle = element("button", "bc-detail-toggle bc-reader-toggle");
    toggle.type = "button";
    toggle.innerHTML = '<svg class="queue-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", label);
    bindEscape(toggle, body);
    return toggle;
  }

  function createJoke(node) {
    const body = element("section", "bc-detail-body bc-joke-body");
    body.id = "business-joke-runs";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("aria-label", "笑话运行记录");
    const controls = element("div", "bc-joke-controls");
    const toggle = readerToggle(body, "展开笑话运行记录");
    const play = element("button", "bc-detail-toggle bc-joke-play");
    play.type = "button";
    play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8a1 1 0 0 1 1.5-.8l11 7.2a1 1 0 0 1 0 1.6l-11 7.2a1 1 0 0 1-1.5-.8z"/></svg>';
    controls.append(play, toggle);
    const notice = element("p");
    notice.setAttribute("role", "status");
    const history = element("div");
    body.append(notice, history);
    let rows, signature, retryId, submitting, readError = "", submitError = "";
    const active = () => rows?.some(row => row.status === "running");
    function paint() {
      const busy = active() || Boolean(submitting);
      play.disabled = busy || !node.jokeReady;
      play.setAttribute("aria-label", !node.jokeReady ? "LoomJoke 尚未就绪" : busy ? "正在讲笑话" : "运行 LoomJoke 讲个笑话");
      setText(notice, submitError || readError || (submitting ? "正在提交…" : active() ? "等待主会话返回笑话…" :
        rows === undefined ? "正在读取运行记录…" : rows.length ? "" : "还没有运行记录。"));
      const key = JSON.stringify(rows);
      if (signature === key) return;
      signature = key;
      history.replaceChildren(...(rows ?? []).map(row => {
        const entry = element("article");
        const time = new Date(row.startedAt).toLocaleString("zh-CN", {hour12: false});
        const label = {running: "运行中", completed: "已完成", failed: "失败"}[row.status];
        entry.append(element("p", "bc-joke-meta", time + " · " + label));
        if (row.text || row.error) entry.append(element("p", "bc-joke-text", row.text || row.error));
        return entry;
      }));
    }
    const feed = watchFeed({fetchPage: signal => api("business/joke-runs", {signal}), onUnauthorized,
      failureMessage: "暂时无法读取笑话运行记录。",
      onData(data) {
        rows = data.runs;
        if (retryId && rows.some(row => row.id === retryId)) { retryId = null; submitError = ""; }
        readError = "";
        paint();
        syncFeed();
      },
      onError(message) { readError = message; paint(); },
    });
    function syncFeed() {
      if (visible && !submitting && (!body.hidden || active())) feed.start();
      else feed.stop();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + "笑话运行记录");
      onToggle(node.id, !body.hidden);
      syncFeed();
    });
    play.addEventListener("click", async () => {
      if (play.disabled) return;
      const request = new AbortController();
      submitting = request;
      retryId ??= crypto.randomUUID();
      submitError = readError = "";
      if (body.hidden) toggle.click();
      syncFeed();
      paint();
      try {
        const {run} = await api("business/joke-runs", {method: "POST", signal: request.signal,
          headers: {"Content-Type": "application/json"}, body: JSON.stringify({id: retryId})});
        rows = [run, ...(rows ?? []).filter(row => row.id !== run.id)].slice(0, 8);
        retryId = null;
      } catch (error) {
        if (request.signal.aborted) return;
        if (error.status === 401) onUnauthorized();
        else submitError = error.fromLoom ? error.message : "未确认是否提交成功，可再次点击播放核对。";
      } finally {
        if (!request.signal.aborted) { submitting = null; paint(); syncFeed(); }
      }
    });
    return {toggle, controls, controlsWidth: 74, body, syncFeed, update(next) { node = next; paint(); },
      dispose() { submitting?.abort(); feed.stop(); jokeView = undefined; }};
  }

  function createSnapshot(node) {
    const body = element("section", "bc-detail-body bc-snapshot-body");
    body.id = "business-snapshot-" + (++nextId);
    body.tabIndex = 0;
    body.hidden = true;
    const toggle = readerToggle(body, "展开" + node.title);
    const meta = element("p", "bc-snapshot-meta");
    const content = element("div", "message-text");
    const status = element("p", "bc-snapshot-status");
    status.setAttribute("role", "status");
    body.append(meta, status, content);
    let pending;
    function cancel() { pending?.abort(); pending = undefined; }
    async function read() {
      cancel();
      const request = new AbortController();
      pending = request;
      status.textContent = "正在读取快照…";
      meta.textContent = "";
      content.replaceChildren();
      try {
        const {snapshot} = await api("business/project-snapshot?project=" + encodeURIComponent(node.snapshotProjectId), {signal: request.signal});
        if (request !== pending) return;
        if (!snapshot) { status.textContent = "尚未生成项目快照。"; return; }
        renderReply(content, snapshot.text);
        const when = snapshot.generatedAt && new Date(snapshot.generatedAt).toLocaleString("zh-CN", {hour12: false});
        const count = snapshot.turnCount == null ? "" : "覆盖 " + snapshot.turnCount + " 条归属对话";
        const range = snapshot.firstSequence != null && snapshot.lastSequence != null ?
          "序号 " + snapshot.firstSequence + "–" + snapshot.lastSequence : "";
        meta.textContent = [when, count, range].filter(Boolean).join(" · ");
        status.textContent = "";
      } catch (error) {
        if (request !== pending) return;
        if (error.status === 401) onUnauthorized();
        else status.textContent = "快照读取失败，请收起后重新展开。";
      } finally {
        if (request === pending) pending = undefined;
      }
    }
    function update(next) {
      const changed = node.snapshotAt !== next.snapshotAt;
      node = next;
      body.setAttribute("aria-label", node.title);
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + node.title);
      if (changed && !body.hidden) read();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      update(node);
      onToggle(node.id, !body.hidden);
      if (body.hidden) cancel();
      else { body.scrollTop = 0; read(); }
    });
    return {toggle, body, update, dispose: cancel};
  }

  function get(kind, node) {
    if (kind === "zhihu") return readerView = createReaderView();
    if (kind === "joke") return jokeView = createJoke(node);
    if (kind === "snapshot") return createSnapshot(node);
    if (kind === "conversation") {
      const body = element("div", "bc-detail-body bc-conversation-body");
      body.id = "businessConversation";
      body.hidden = true;
      const toggle = readerToggle(body, "展开网页对话");
      toggle.classList.add("bc-conversation-toggle");
      toggle.addEventListener("click", () => {
        const open = body.hidden;
        // Save the canvas reading position while the original messages are still visible.
        if (!open) onConversationToggle(null);
        body.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
        toggle.setAttribute("aria-label", open ? "收起网页对话" : "展开网页对话");
        onToggle("channel", open);
        if (open) onConversationToggle(body);
      });
      return {toggle, body};
    }
    if (kind === "queue") return queueView || createQueue();
    const id = node.sessionId;
    if (!activities.has(id)) activities.set(id, createActivity(id));
    return activities.get(id);
  }
  function updateSession(row, live = true) {
    const view = activities.get(row.id);
    if (!view) return;
    paintActivity(row.id, view, live);
    if (visible && !view.body.hidden) view.history.refresh();
  }
  function setOverviewStatus(message) {
    if (overviewNotice === message) return;
    overviewNotice = message;
    for (const [id, view] of activities) paintActivity(id, view, false);
  }
  function reconcile(ids) {
    const present = new Set(ids);
    for (const [id, view] of activities) if (!present.has(id)) {
      view.history.reset();
      activities.delete(id);
    }
    registered = [...present];
    updateQueue();
  }
  function show(phone) {
    visible = !phone;
    phoneVisible = phone;
    syncReader();
    jokeView?.syncFeed();
    queueFeed.show();
    if (visible) for (const view of activities.values()) if (!view.body.hidden) view.history.show();
  }
  function hide() {
    visible = false;
    phoneVisible = false;
    syncReader();
    jokeView?.syncFeed();
    queueFeed.hide();
    for (const view of activities.values()) view.history.hide();
  }
  function reset() {
    hide();
    reader.hide(true);
    reader.element.remove();
    phoneReader.open = false;
    phoneReader.hidden = true;
    queueView = undefined;
    reconcile([]);
    queueData = undefined;
    queueNotice = "正在读取队列…";
    overviewNotice = "";
  }
  return {get, updateSession, setOverviewStatus, reconcile, queueSummary, show, hide, reset, setReaderAvailable, openReader};
}
