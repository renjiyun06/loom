import {businessComponents} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";

export function createBusinessPage({api, openOverview, onUnauthorized}) {
  const byId = id => document.getElementById(id);
  const svg = byId("businessCanvas");
  const notice = byId("businessNotice");
  const panel = byId("businessDetail");
  const sessions = new Map();
  let topology, topologyKey, graph, selectedId;
  let visible = false, frame = 0, topologyError = "", overviewError = "";

  function showNotice() {
    const text = [topologyError, overviewError].filter(Boolean).join(" ");
    notice.textContent = text;
    notice.hidden = !text;
  }

  function inspect(node) {
    selectedId = node?.id;
    panel.hidden = !node;
    if (!node) return;
    byId("businessDetailTitle").textContent = node.title;
    byId("businessDetailText").textContent = node.detail || node.subtitle;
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

  function paint() {
    frame = 0;
    if (!visible) return;
    graph = businessComponents({sessions: Array.from(sessions.values()), topology});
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

  function closeDetails() {
    const id = selectedId;
    canvas.clearSelection();
    inspect(null);
    const focusNode = id && svg.querySelector('[data-node-id="' + CSS.escape(id) + '"]');
    (focusNode || svg).focus({preventScroll: true});
  }
  byId("businessDetailClose").addEventListener("click", closeDetails);
  byId("businessPage").addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) closeDetails();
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
  }
  function hide() {
    visible = false;
    requests.stop();
    overview.stop();
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function reset() {
    hide();
    sessions.clear();
    topology = topologyKey = graph = undefined;
    overviewError = topologyError = "";
    canvas.clearSelection();
    inspect(null);
    canvas.update({nodes: [], edges: []});
    byId("businessSummary").textContent = "";
  }
  return {show, hide, reset};
}
