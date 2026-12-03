import {businessComponents} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback, describeHandoff} from "./business-playback.js";

export function createBusinessPage({api, openOverview, onUnauthorized}) {
  const byId = id => document.getElementById(id);
  const svg = byId("businessCanvas");
  const notice = byId("businessNotice");
  const panel = byId("businessDetail");
  const historyPanel = byId("businessHistory"), historyToggle = byId("businessHistoryToggle");
  const historyList = byId("businessHistoryList"), historyEmpty = byId("businessHistoryEmpty");
  const detailAction = byId("businessDetailAction");
  const playbackStatus = byId("businessPlaybackStatus");
  const sessions = new Map();
  let topology, topologyKey, sources, sourcesKey, graph, selectedId, cursor, historyKey, recentCount;
  let visible = false, frame = 0, expandPrograms = false, historyLoaded = false;
  let topologyError = "", overviewError = "", sourceError = "", handoffError = "";

  function showNotice() {
    const text = [topologyError, overviewError, sourceError, handoffError].filter(Boolean).join(" ");
    notice.textContent = text;
    notice.hidden = !text;
  }

  function showHistory(open, focus = true) {
    historyPanel.hidden = !open;
    historyToggle.setAttribute("aria-expanded", String(open));
    if (open) {
      canvas.clearSelection();
      inspect(null);
      if (focus) byId("businessHistoryClose").focus({preventScroll: true});
    } else if (focus) historyToggle.focus({preventScroll: true});
  }

  function inspect(node) {
    selectedId = node?.id;
    panel.hidden = !node;
    if (!node) return;
    if (!historyPanel.hidden) showHistory(false, false);
    byId("businessDetailTitle").textContent = node.title;
    byId("businessDetailText").textContent = node.detail || node.subtitle;
    const historyAction = node.id === "record" || node.id === "delegation";
    detailAction.hidden = !historyAction && !node.expandable;
    detailAction.textContent = historyAction ? "交办回看" : (expandPrograms ? "收起程序" : "展开程序");
    if (node.expandable) detailAction.setAttribute("aria-expanded", String(expandPrograms));
    else detailAction.removeAttribute("aria-expanded");
    const names = new Map(graph.nodes.map(item => [item.id, item.title]));
    const list = byId("businessRelations");
    const links = graph.edges.filter(edge => edge.source === node.id || edge.target === node.id);
    list.replaceChildren(...links.map(edge => {
      const row = document.createElement("li");
      row.textContent = names.get(edge.source) + " → " + edge.label + " → " + names.get(edge.target);
      return row;
    }));
    list.hidden = !links.length;
  }

  const canvas = createBusinessCanvas({
    svg, onSelect: inspect,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  const dateFormat = new Intl.DateTimeFormat("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false});
  function dateLabel(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? dateFormat.format(time) : "";
  }
  function displayHistory(rows) {
    const key = JSON.stringify(rows);
    historyEmpty.hidden = rows.length > 0;
    historyList.hidden = !rows.length;
    historyEmpty.textContent = handoffError || (historyLoaded ? "还没有已保存的交办记录。" : "正在读取交办记录…");
    if (key === historyKey) return;
    historyKey = key;
    const focused = historyList.contains(document.activeElement) && document.activeElement.dataset.requestId;
    historyList.replaceChildren(...rows.map(row => {
      const item = document.createElement("li"), button = document.createElement("button");
      button.type = "button";
      button.dataset.requestId = row.id;
      button.disabled = !row.events?.length;
      const outcome = {failed:"办理失败", interrupted:"办理中断"}[row.outcome];
      const state = row.acknowledged ? "已签收" : row.state === "notification_unknown" ? "送达未确认" :
        row.hasResult ? "已记录结果" : "已登记";
      for (const [className, text] of [["history-path", row.from + " → " + row.to],
        ["history-preview", row.requestPreview], ["history-time", [outcome, state, dateLabel(row.updatedAt)].filter(Boolean).join(" · ")]]) {
        const span = document.createElement("span");
        span.className = className;
        span.textContent = text;
        button.append(span);
      }
      item.append(button);
      return item;
    }));
    if (focused) historyList.querySelector('[data-request-id="' + CSS.escape(focused) + '"]')?.focus({preventScroll:true});
  }
  const playback = createBusinessPlayback({canvas, onChange({history, current, mode, mapped}) {
    displayHistory(history);
    playbackStatus.hidden = !current;
    if (!current) { playbackStatus.textContent = ""; return; }
    const prefix = mode === "replay" ? "历史回看" : "新交办记录";
    playbackStatus.textContent = [prefix, current.from + " → " + current.to, describeHandoff(current).label,
      dateLabel(current.at), mapped ? "" : "在记录中查看"].filter(Boolean).join(" · ");
  }});

  function paint() {
    frame = 0;
    if (!visible) return;
    graph = businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount, expandPrograms});
    canvas.update(graph);
    byId("businessSummary").textContent = graph.nodes.length + " 个组件";
    if (selectedId) inspect(graph.nodes.find(node => node.id === selectedId));
  }
  function schedulePaint() {
    if (visible && !frame) frame = requestAnimationFrame(paint);
  }

  const overview = window.LoomSessionActivity.createEventFeed({
    openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
    onStatus(message) { overviewError = message; showNotice(); },
    onFrame(type, payload) {
      const rows = type === "snapshot" ? payload.sessions : [payload];
      let changed = type === "snapshot";
      if (changed) sessions.clear();
      for (const {id, state} of rows) {
        if (!sessions.has(id) || sessions.get(id).state !== state) {
          sessions.set(id, {id, state});
          changed = true;
        }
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
    onError(message) { topologyError = message; showNotice(); },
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
      historyLoaded = true;
      if (recentCount !== page.recent.length) { recentCount = page.recent.length; schedulePaint(); }
      handoffError = "";
      showNotice();
      playback.update(page);
      return page.hasMore === true;
    },
    onError(message, error) {
      handoffError = message;
      if (error.status === 400 && cursor) { cursor = null; historyLoaded = false; playback.reset(); }
      if (!historyLoaded) historyEmpty.textContent = handoffError;
      showNotice();
    },
  });

  function closeDetails() {
    const id = selectedId;
    canvas.clearSelection();
    inspect(null);
    const focusNode = id && svg.querySelector('[data-node-id="' + CSS.escape(id) + '"]');
    (focusNode || svg).focus({preventScroll: true});
  }
  byId("businessDetailClose").addEventListener("click", closeDetails);
  historyToggle.addEventListener("click", () => showHistory(historyPanel.hidden));
  byId("businessHistoryClose").addEventListener("click", () => showHistory(false));
  historyList.addEventListener("click", event => {
    const button = event.target.closest("button[data-request-id]");
    if (button && playback.replay(button.dataset.requestId)) showHistory(false);
  });
  detailAction.addEventListener("click", () => {
    if (selectedId === "programs") {
      expandPrograms = !expandPrograms;
      closeDetails();
      cancelAnimationFrame(frame);
      paint();
      canvas.fit();
    } else showHistory(true);
  });
  byId("businessPage").addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    if (!historyPanel.hidden) showHistory(false);
    else if (!panel.hidden) closeDetails();
    else if (!playbackStatus.hidden) playback.stop();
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
    dataFeed.start();
    handoffs.start();
  }
  function hide() {
    visible = false;
    requests.stop();
    overview.stop();
    dataFeed.stop();
    handoffs.stop();
    cursor = null;
    historyLoaded = false;
    playback.reset();
    showHistory(false, false);
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function reset() {
    hide();
    sessions.clear();
    topology = topologyKey = sources = sourcesKey = recentCount = graph = undefined;
    overviewError = topologyError = sourceError = handoffError = "";
    expandPrograms = false;
    canvas.clearSelection();
    inspect(null);
    canvas.update({nodes: [], edges: []});
    byId("businessSummary").textContent = "";
  }
  return {show, hide, reset};
}
