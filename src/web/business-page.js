import {businessComponents, stateNames} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback} from "./business-playback.js";

export function createBusinessPage({api, openOverview, openSummaries, renderReply, onUnauthorized, onVoiceInput}) {
  const byId = id => document.getElementById(id);
  const svg = byId("businessCanvas");
  const notice = byId("businessNotice");
  const voicePanel = byId("businessVoicePanel");
  const sessions = new Map();
  let topology, topologyKey, sources, sourcesKey, cursor, recentCount;
  let visible = false, frame = 0;
  let topologyError = "", overviewError = "", sourceError = "", handoffError = "";

  function showNotice() {
    const text = [topologyError, overviewError, sourceError, handoffError].filter(Boolean).join(" ");
    notice.textContent = text;
    notice.hidden = !text;
  }

  const details = createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized,
    onToggle(kind, id, open) { canvas.toggleDetails((kind === "activity" ? "session:" : "queue:") + id, open); },
  });
  const canvas = createBusinessCanvas({
    svg,
    details,
    onVoiceInput: voicePanel && onVoiceInput,
    voicePanel,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  const playback = createBusinessPlayback({canvas});

  function paint() {
    frame = 0;
    if (!visible) return;
    const graph = businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount});
    details.reconcile(graph.nodes.filter(node => node.kind === "session").map(node => node.sessionId));
    canvas.update(graph);
  }
  function schedulePaint() {
    if (visible && !frame) frame = requestAnimationFrame(paint);
  }

  const overview = window.LoomSessionActivity.createEventFeed({
    openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
    onStatus(message) {
      if (message && !overviewError) {
        for (const session of sessions.values()) session.state = "unknown";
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
        const {id, state} = row;
        if (!sessions.has(id) || sessions.get(id).state !== state) {
          changed = true;
        }
        sessions.set(id, row);
        details.updateSession(row, type === "session");
      }
      if (changed) schedulePaint();
    },
  });
  const requests = window.LoomSessionRequests.watchTopology({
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
  const dataFeed = window.LoomSessionRequests.watchFeed({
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
  const handoffs = window.LoomSessionRequests.watchFeed({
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

  byId("businessZoomIn").addEventListener("click", () => canvas.zoomBy(1.25));
  byId("businessZoomOut").addEventListener("click", () => canvas.zoomBy(1 / 1.25));
  byId("businessFit").addEventListener("click", () => canvas.fit());
  byId("businessReset").addEventListener("click", () => canvas.reset());

  function show() {
    if (visible) return;
    visible = true;
    canvas.resize();
    schedulePaint();
    showNotice();
    requests.start();
    overview.start();
    details.show();
    dataFeed.start();
    handoffs.start();
  }
  function hide() {
    visible = false;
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
    canvas.update({nodes: [], edges: []});
  }
  return {show, hide, reset, positionVoicePanel: canvas.positionVoicePanel};
}

function createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized, onToggle}) {
  const activities = new Map(), queues = new Map();
  let visible = false, nextId = 0, overviewNotice = "", queueData, queueNotice = "正在读取队列…";
  const emptyQueue = {current: null, waiting: []};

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

  function updateQueue(id, view) {
    const snapshot = queueData && (Object.hasOwn(queueData, id) ? queueData[id] : emptyQueue);
    view.card.update(snapshot, queueNotice);
    setText(view.title, view.body.hidden ? queueNotice || "暂无调用" : "收起队列");
  }
  const queueFeed = window.LoomCallQueue.watch({api, endpoint: "session-call-queues", onUnauthorized,
    update(data) {
      queueData = data;
      queueNotice = "";
      for (const [id, view] of queues) updateQueue(id, view);
      return Object.values(data).some(queue => queue.current || queue.waiting.length);
    },
    unavailable() {
      queueData = undefined;
      queueNotice = "暂时无法读取调用队列";
      for (const [id, view] of queues) updateQueue(id, view);
    },
  });

  function bindEscape(toggle, body) {
    function close(event) {
      if (event.key !== "Escape" || body.hidden) return;
      event.preventDefault();
      toggle.click();
      toggle.focus({preventScroll: true});
    }
    for (const target of [toggle, body]) target.addEventListener("keydown", close);
  }

  function createActivity(id) {
    const toggle = element("button", "bc-detail-toggle bc-activity-toggle");
    const body = element("div", "bc-detail-body chat-activity-panel");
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
      onToggle("activity", id, open);
      history.disclosure(open);
      if (open && visible) history.show();
      else history.hide();
    });
    bindEscape(toggle, body);
    paintActivity(id, view, false);
    return view;
  }

  function createQueue(id) {
    const card = window.LoomCallQueue.createCard({id, element, setText, refresh: queueFeed.refresh,
      panelId: "business-queue-" + (++nextId)});
    const toggle = card.root.querySelector(".queue-toggle"), body = card.root.querySelector(".queue-panel");
    toggle.classList.add("bc-detail-toggle", "bc-queue-toggle");
    toggle.setAttribute("aria-label", id + " 调用队列");
    body.classList.add("bc-detail-body");
    const view = {card, toggle, body, title: toggle.querySelector(".rail-panel-title")};
    toggle.addEventListener("click", () => {
      updateQueue(id, view);
      onToggle("queue", id, !body.hidden);
    });
    bindEscape(toggle, body);
    updateQueue(id, view);
    return view;
  }

  function get(kind, id) {
    const views = kind === "activity" ? activities : queues;
    if (!views.has(id)) views.set(id, kind === "activity" ? createActivity(id) : createQueue(id));
    return views.get(id);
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
    for (const id of queues.keys()) if (!present.has(id)) queues.delete(id);
  }
  function show() {
    if (visible) return;
    visible = true;
    queueFeed.show();
    for (const view of activities.values()) if (!view.body.hidden) view.history.show();
  }
  function hide() {
    visible = false;
    queueFeed.hide();
    for (const view of activities.values()) view.history.hide();
  }
  function reset() {
    hide();
    reconcile([]);
    queueData = undefined;
    queueNotice = "正在读取队列…";
    overviewNotice = "";
  }
  return {get, updateSession, setOverviewStatus, reconcile, show, hide, reset};
}
