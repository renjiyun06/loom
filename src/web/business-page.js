import {businessComponents} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback} from "./business-playback.js";

export function createBusinessPage({api, openOverview, onUnauthorized, onVoiceInput}) {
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

  function positionVoicePanel() {
    if (!voicePanel) return;
    const button = byId("businessRecordButton");
    if (button) button.setAttribute("aria-expanded", String(!voicePanel.hidden && !byId("recordingStrip").hidden));
    if (!visible || voicePanel.hidden) return;
    const stage = svg.getBoundingClientRect();
    const anchor = button?.getBoundingClientRect();
    const margin = 8, width = voicePanel.offsetWidth, height = voicePanel.offsetHeight;
    const left = anchor ? anchor.right - stage.left - width : (stage.width - width) / 2;
    let top = anchor ? anchor.bottom - stage.top + margin : stage.height - height - 64;
    if (anchor && top + height + margin > stage.height) top = anchor.top - stage.top - margin - height;
    voicePanel.style.left = Math.max(margin, Math.min(left, stage.width - width - margin)) + "px";
    voicePanel.style.top = Math.max(margin, Math.min(top, stage.height - height - margin)) + "px";
  }

  const canvas = createBusinessCanvas({
    svg,
    onVoiceInput: voicePanel && onVoiceInput,
    onLayout: positionVoicePanel,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  const playback = createBusinessPlayback({canvas});

  function paint() {
    frame = 0;
    if (!visible) return;
    canvas.update(businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount}));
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
      showNotice();
    },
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
    sessions.clear();
    topology = topologyKey = undefined;
    playback.reset();
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function reset() {
    hide();
    sources = sourcesKey = recentCount = undefined;
    overviewError = topologyError = sourceError = handoffError = "";
    canvas.update({nodes: [], edges: []});
  }
  return {show, hide, reset, positionVoicePanel};
}
