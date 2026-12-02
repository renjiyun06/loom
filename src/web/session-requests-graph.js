"use strict";

globalThis.LoomSessionRequestsGraph = (() => {
  const svgNS = "http://www.w3.org/2000/svg";
  const layoutKey = "loom.session-request-topology.positions.v1";
  const phases = {
    waiting: "等待办理", working: "办理中", awaitingResult: "等待应答",
    replyReady: "待回送", returning: "回送中", awaitingAck: "等待签收", closed: "已结束",
  };
  let diagramId = 0;

  function phase(row) {
    let key;
    if (row.acknowledged || row.state === "delivered" || row.state === "notification_unknown") key = "closed";
    else if (row.state === "notifying" && row.notificationQueueState === "running") key = "returning";
    else if (row.state === "notifying" && row.notificationCallId && row.notificationQueueState === null) key = "awaitingAck";
    else if (row.state === "notifying") key = "replyReady";
    else if (row.state === "ready" || row.hasResult || row.outcome) key = "replyReady";
    else if (row.state === "running" && row.workCallId && row.workQueueState === null) key = "awaitingResult";
    else key = row.state === "running" && row.workQueueState === "running" ? "working" : "waiting";
    return {key, label: phases[key]};
  }

  const pairKey = (from, to) => JSON.stringify([from, to]);
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));

  function el(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function svg(tag, attrs) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }

  function readLayout() {
    try {
      const entries = JSON.parse(localStorage.getItem(layoutKey));
      if (!Array.isArray(entries)) return new Map();
      return new Map(entries.filter(entry => Array.isArray(entry) && typeof entry[0] === "string" &&
        Array.isArray(entry[1]) && entry[1].length === 2 &&
        entry[1].every(n => Number.isFinite(n) && n >= 0 && n <= 1)));
    } catch { return new Map(); }
  }

  function summarize(sessions, requests) {
    const ids = new Set(sessions.map(s => typeof s === "string" ? s : s?.id).filter(Boolean));
    const pairs = new Map(), seen = new Set();
    for (const row of requests) {
      if (!row?.from || !row.to || seen.has(row.id)) continue;
      const status = phase(row);
      if (status.key === "closed") continue;
      if (row.id) seen.add(row.id);
      ids.add(row.from);
      ids.add(row.to);
      const key = pairKey(row.from, row.to);
      if (!pairs.has(key)) pairs.set(key, {from: row.from, to: row.to, counts: new Map(), total: 0});
      const pair = pairs.get(key), label = status.label;
      pair.counts.set(label, (pair.counts.get(label) || 0) + 1);
      pair.total++;
    }
    const names = [...ids].sort();
    if (ids.has("main")) names.unshift(...names.splice(names.indexOf("main"), 1));
    return {names, pairs};
  }

  function defaultLayout(names, width, viewportHeight, compact) {
    const n = names.length, positions = new Map();
    const cols = Math.max(2, Math.floor(width / 205));
    const grid = n > 8 || (n > 4 && (compact || width < 660));
    const rows = Math.ceil(n / cols);
    const height = Math.max(viewportHeight, compact ? 146 : 300, grid ? rows * (compact ? 106 : 150) + 40 : 0);
    names.forEach((id, i) => {
      let x = .5, y = .5;
      if (grid) {
        const col = i % cols, row = Math.floor(i / cols);
        const occupied = Math.min(cols, n - row * cols);
        x = (.5 + col + (cols - occupied) / 2) / cols;
        y = (row + .5) / rows;
      } else if (n === 2) {
        x = i ? .73 : .27;
        if (compact) [x, y] = i ? [.79, .69] : [.21, .31];
      } else if (n === 3) {
        [x, y] = (compact ? [[.19, .5], [.78, .19], [.78, .81]] : [[.29, .5], [.69, .28], [.69, .72]])[i];
      } else if (compact && n === 4) {
        x = i % 2 ? .79 : .21;
        y = i < 2 ? .19 : .81;
      } else if (n > 3 && i > 0) {
        const a = (i - 1) * 2 * Math.PI / (n - 1) - Math.PI / 2 + .35;
        x += .36 * Math.cos(a);
        y += .34 * Math.sin(a);
      }
      positions.set(id, [x, y]);
    });
    return {positions, height};
  }

  // Find the intersection of the route with a node boundary, so arrow tips stay visible.
  function boundary(node, target, extra) {
    const dx = target.x - node.x, dy = target.y - node.y;
    const t = Math.min((node.w / 2 + extra) / (Math.abs(dx) || .001),
      (node.h / 2 + extra) / (Math.abs(dy) || .001));
    return {x: node.x + dx * t, y: node.y + dy * t};
  }

  function route(a, b, twoWay, height) {
    if (a === b) {
      const s = a.y > 110 ? -1 : 1;
      const y = a.y + s * (a.h / 2 + 3);
      const outerY = clamp(y + s * 86, 8, height - 8);
      const r = Math.min(a.w / 2 - 6, 22);
      const path = `M ${a.x-r} ${y} C ${a.x-55} ${outerY} ${a.x+55} ${outerY} ${a.x+r} ${y}`;
      return {path, labelAt: () => ({x: a.x, y: .25 * y + .75 * outerY})};
    }
    const dx = b.x - a.x, dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const bend = twoWay ? Math.min(90, Math.max(62, length * .22)) : 0;
    const control = {x: (a.x + b.x) / 2 - dy / length * bend,
      y: (a.y + b.y) / 2 + dx / length * bend};
    const start = boundary(a, control, 3), end = boundary(b, control, 5);
    const path = `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`;
    return {path, labelAt(t) {
      const u = 1 - t;
      return {x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
        y: u * u * start.y + 2 * u * t * control.y + t * t * end.y};
    }};
  }

  const intersects = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 5 &&
    Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 4;

  function create(container, {onPairSelect, onSessionSelect, onLayoutChange, compact = false} = {}) {
    const root = el("div", "sr-graph"), canvas = el("div", "sr-graph-canvas");
    const lines = svg("svg", {class: "sr-graph-lines", "aria-hidden": "true", width: "100%", height: "100%"});
    const markerId = "loom-topology-tip-" + ++diagramId;
    const marker = svg("marker", {id: markerId, viewBox: "0 0 12 12", refX: 11, refY: 6,
      markerWidth: 12, markerHeight: 12, markerUnits: "userSpaceOnUse", orient: "auto"});
    marker.append(svg("path", {class: "sr-graph-arrow", d: "M 1 1 L 11 6 L 1 11 L 3.5 6 Z"}));
    const defs = svg("defs", {});
    defs.append(marker);
    lines.append(defs);
    canvas.append(lines);
    root.append(canvas);
    container.append(root);

    const custom = compact ? new Map() : readLayout(), nodes = new Map(), edges = new Map();
    let data = {names: [], pairs: new Map()};
    let drag = null, tapped = false, frame = 0, height = 0;
    function saveLayout() {
      if (compact) return;
      try {
        if (custom.size) localStorage.setItem(layoutKey, JSON.stringify([...custom]));
        else localStorage.removeItem(layoutKey);
      } catch { /* Browser policy can disable local storage. Dragging still works in this page. */ }
      onLayoutChange?.(custom.size > 0);
    }

    function moveNode(node, x, y) {
      const w = canvas.clientWidth;
      if (!w || !height) return;
      const nextX = clamp(x, node.w / 2 + 8, w - node.w / 2 - 8);
      const nextY = clamp(y, node.h / 2 + 8, height - node.h / 2 - 8);
      custom.set(node.id, [nextX / w, nextY / height]);
      scheduleLayout();
    }

    function nodeFor(id) {
      const button = el("button", "sr-graph-node");
      button.type = "button";
      button.dataset.session = id;
      button.classList.toggle("is-main", id === "main");
      button.textContent = id;
      button.setAttribute("aria-label", id);
      button.setAttribute("aria-description", compact ? "选择会话查看相关委托" : "选择会话查看委托。可拖动节点，或使用方向键移动位置。");
      const node = {id, button, x: 0, y: 0, w: 0, h: 0};
      button.addEventListener("click", event => {
        if (tapped && event.detail) { tapped = false; return; }
        onSessionSelect?.(id);
      });
      canvas.append(button);
      if (compact) return node;
      button.addEventListener("keydown", event => {
        const deltas = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
        const delta = deltas[event.key];
        if (!delta || event.ctrlKey || event.altKey || event.metaKey) return;
        event.preventDefault();
        const step = event.shiftKey ? 48 : 12;
        moveNode(node, node.x + delta[0] * step, node.y + delta[1] * step);
        layout();
        saveLayout();
      });
      button.addEventListener("pointerdown", event => {
        if (!event.isPrimary || event.button !== 0) return;
        tapped = false;
        drag = {id, pointer: event.pointerId, x: event.clientX, y: event.clientY, startX: node.x, startY: node.y};
        button.setPointerCapture(event.pointerId);
      });
      button.addEventListener("pointermove", event => {
        if (drag?.id !== id || drag.pointer !== event.pointerId) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (!tapped && Math.hypot(dx, dy) < 4) return;
        tapped = true;
        button.classList.add("is-dragging");
        moveNode(node, drag.startX + dx, drag.startY + dy);
      });
      button.addEventListener("lostpointercapture", event => {
        if (drag?.pointer !== event.pointerId) return;
        button.classList.remove("is-dragging");
        drag = null;
        if (tapped) saveLayout();
      });
      return node;
    }

    function edgeFor(pair) {
      const {from, to} = pair;
      const group = svg("g", {class: "sr-graph-link"});
      const hit = svg("path", {class: "sr-graph-hit"});
      const wire = svg("path", {class: "sr-graph-wire", "data-from": from, "data-to": to,
        "marker-end": `url(#${markerId})`});
      group.append(hit, wire);
      lines.append(group);
      const button = el("button", "sr-graph-pair");
      button.type = "button";
      button.dataset.from = from;
      button.dataset.to = to;
      const choose = () => onPairSelect?.({from, to});
      group.addEventListener("click", choose);
      button.addEventListener("click", choose);
      canvas.append(button);
      return {button, group, wire, hit, from, to};
    }

    function layout() {
      const width = canvas.clientWidth;
      if (!width || !root.clientHeight) return;
      const defaults = defaultLayout(data.names, width, root.clientHeight, compact);
      height = defaults.height;
      canvas.style.height = height + "px";
      // Read sizes together before moving nodes. A busy canvas can have many edges.
      for (const node of nodes.values()) {
        node.w = node.button.offsetWidth; node.h = node.button.offsetHeight;
      }
      for (const edge of edges.values()) {
        edge.w = edge.button.offsetWidth; edge.h = edge.button.offsetHeight;
      }
      for (const node of nodes.values()) {
        const [x, y] = custom.get(node.id) || defaults.positions.get(node.id);
        node.x = clamp(x * width, node.w / 2 + 8, width - node.w / 2 - 8);
        node.y = clamp(y * height, node.h / 2 + 8, height - node.h / 2 - 8);
        node.button.style.left = node.x + "px"; node.button.style.top = node.y + "px";
      }
      const occupied = [...nodes.values()];
      for (const edge of edges.values()) {
        const reverse = edges.has(pairKey(edge.to, edge.from));
        const {path, labelAt} = route(nodes.get(edge.from), nodes.get(edge.to), reverse, height);
        edge.hit.setAttribute("d", path); edge.wire.setAttribute("d", path);
        const {w, h} = edge;
        let pos;
        for (const t of [.5, .36, .64, .24, .76]) {
          const point = labelAt(t);
          const candidate = {x: clamp(point.x, w / 2 + 3, width - w / 2 - 3),
            y: clamp(point.y, h / 2 + 3, height - h / 2 - 3), w, h};
          pos ??= candidate;
          if (!occupied.some(box => intersects(box, candidate))) { pos = candidate; break; }
        }
        occupied.push(pos);
        edge.button.style.left = pos.x + "px"; edge.button.style.top = pos.y + "px";
      }
    }

    function scheduleLayout() {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; layout(); });
    }

    function update({requests = [], sessions = [], selectedPair = null, selectedSession = null} = {}) {
      data = summarize(sessions, requests);
      const names = new Set(data.names);
      let geometryChanged = names.size !== nodes.size;
      for (const [id, node] of nodes) if (!names.has(id)) {
        node.button.remove(); nodes.delete(id); geometryChanged = true;
      }
      for (const id of data.names) {
        if (!nodes.has(id)) nodes.set(id, nodeFor(id));
        const button = nodes.get(id).button;
        button.setAttribute("aria-pressed", String(selectedSession === id));
        button.classList.toggle("is-endpoint", Boolean(selectedPair && [selectedPair.from, selectedPair.to].includes(id)));
      }
      for (const [key, edge] of edges) if (!data.pairs.has(key)) {
        edge.group.remove(); edge.button.remove(); edges.delete(key); geometryChanged = true;
      }
      for (const [key, pair] of data.pairs) {
        if (!edges.has(key)) edges.set(key, edgeFor(pair));
        const {button, group, wire} = edges.get(key);
        const labels = Object.values(phases).filter(label => pair.counts.has(label))
          .map(label => pair.total === 1 ? label : label + " " + pair.counts.get(label));
        const stages = labels.join(" · ");
        const text = stages + (compact && pair.total === 1 ? " · 1 笔" : "");
        if (button.textContent !== text) { button.textContent = text; geometryChanged = true; }
        button.setAttribute("aria-label", pair.from + " 向 " + pair.to + " 交办 " + pair.total + " 笔，" + stages);
        const pressed = selectedPair?.from === pair.from && selectedPair.to === pair.to;
        button.setAttribute("aria-pressed", String(pressed));
        group.classList.toggle("is-selected", pressed || selectedSession === pair.from || selectedSession === pair.to);
        wire.classList.toggle("is-working", pair.counts.has(phases.working) || pair.counts.has(phases.returning));
      }
      if (geometryChanged) scheduleLayout();
    }

    const observer = new ResizeObserver(scheduleLayout);
    observer.observe(root);
    onLayoutChange?.(custom.size > 0);
    return {update, resetLayout() { custom.clear(); saveLayout(); scheduleLayout(); },
      destroy() { observer.disconnect(); cancelAnimationFrame(frame); root.remove(); }};
  }

  function createPhoneView({container, readDetail, onUnauthorized}) {
    const root = el("div", "sr-phone-view");
    const notice = el("p", "sr-phone-notice");
    notice.setAttribute("role", "status");
    const map = el("div", "sr-phone-map");
    map.tabIndex = -1;
    map.setAttribute("role", "group");
    map.setAttribute("aria-label", "进行中的交办关系");
    const header = el("div", "sr-phone-inspector-head");
    const back = el("button", "quiet sr-phone-back");
    back.type = "button";
    const icon = svg("svg", {viewBox: "0 0 16 16", "aria-hidden": "true"});
    icon.append(svg("path", {d: "m10 3-5 5 5 5"}));
    back.append(icon, document.createTextNode("返回"));
    const title = el("h3", "sr-phone-title");
    title.tabIndex = -1;
    header.append(back, title);
    const list = el("ul", "requests-list sr-phone-list");
    list.setAttribute("aria-label", "相关委托");
    const body = el("div", "requests-detail-body sr-phone-detail");
    root.append(header, notice, map, list, body);
    container.append(root);

    let active = [], loading = true, error = "", view = "graph", scope = null, id = null;
    let listKey, version, pending, origin;
    const graph = create(map, {compact: true,
      onPairSelect: pair => openScope(pair), onSessionSelect: session => openScope({session})});

    function setText(node, value) {
      if (node.textContent !== value) node.textContent = value;
    }
    function clearDetail() {
      pending?.abort();
      pending = version = id = null;
      body.replaceChildren();
    }
    function scopedRows() {
      return active.filter(row => scope.session ? row.from === scope.session || row.to === scope.session :
        row.from === scope.from && row.to === scope.to);
    }
    function openScope(value) {
      origin = document.activeElement;
      if (!map.contains(origin)) origin = [...map.querySelectorAll("button")].find(button => value.session ?
        button.dataset.session === value.session : button.dataset.from === value.from && button.dataset.to === value.to);
      scope = value;
      view = "list";
      listKey = null;
      paint();
      list.scrollTop = 0;
      title.focus({preventScroll: true});
    }
    function renderList(rows) {
      const key = JSON.stringify(rows.map(row => [row.id, row.from, row.to, row.requestPreview, phase(row).key]));
      if (listKey === key) return;
      listKey = key;
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.requestId;
      const items = rows.map(row => {
        const item = document.createElement("li"), button = el("button", "requests-row");
        button.type = "button";
        button.dataset.requestId = row.id;
        const heading = el("span", "requests-row-heading");
        const pair = el("span", "requests-row-pair"), status = el("span", "requests-state");
        pair.textContent = row.from + " → " + row.to;
        status.textContent = phase(row).label;
        heading.append(pair, status);
        const preview = el("span", "requests-preview");
        preview.textContent = row.requestPreview;
        button.append(heading, preview);
        item.append(button);
        return item;
      });
      list.replaceChildren(...items);
      if (focused) (items.find(li => li.firstChild.dataset.requestId === focused)?.firstChild || back).focus({preventScroll: true});
    }
    function refreshDetail() {
      const row = active.find(record => record.id === id);
      // The selected request can leave the graph during inspection. Read its last
      // state by ID and let the user return to the group in their own time.
      const key = JSON.stringify([id, row?.updatedAt, row?.state, row?.outcome, row?.hasResult,
        row?.acknowledged, row?.workQueueState, row?.notificationQueueState]);
      if (key === version) return;
      version = key;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      if (!body.childElementCount && !body.textContent) body.textContent = "正在读取请求…";
      readDetail(id, {signal: controller.signal}).then(detail => {
        if (pending !== controller) return;
        window.LoomSessionRequests.renderDetail(body, detail);
      }).catch(cause => {
        if (pending !== controller || controller.signal.aborted) return;
        if (cause.status === 401) { onUnauthorized?.(); return; }
        const retry = el("button", "quiet sr-phone-retry");
        retry.type = "button";
        retry.textContent = "重试";
        retry.addEventListener("click", () => { version = null; body.replaceChildren(); refreshDetail(); });
        body.replaceChildren(document.createTextNode(cause.message || "暂时无法读取请求。"), retry);
      }).finally(() => { if (pending === controller) pending = null; });
    }
    function paint() {
      const atMap = view === "graph", atList = view === "list";
      root.dataset.view = view;
      header.hidden = atMap;
      map.hidden = !atMap || !active.length;
      list.hidden = !atList;
      body.hidden = view !== "detail";
      let message = error;
      if (atMap) {
        if (!active.length && !message) message = loading ? "正在读取交办…" : "当前没有未完成的委托";
        graph.update({requests: active});
      } else {
        const label = scope.session || (scope.from + " → " + scope.to);
        setText(title, atList ? label : "请求详情");
        back.setAttribute("aria-label", atList ? "返回交办图" : "返回请求列表");
        if (atList) {
          const rows = scopedRows();
          if (!rows.length && !message) message = "当前没有待返回的委托。";
          renderList(rows);
        } else refreshDetail();
      }
      notice.hidden = !message;
      setText(notice, message);
    }
    function goBack() {
      if (view === "detail") {
        const previous = id;
        clearDetail();
        view = "list";
        paint();
        ([...list.querySelectorAll("button")].find(b => b.dataset.requestId === previous) || back).focus({preventScroll: true});
      } else if (view === "list") {
        scope = null;
        view = "graph";
        paint();
        if (origin?.isConnected && map.contains(origin)) origin.focus({preventScroll: true});
        else if (!map.hidden) map.focus({preventScroll: true});
        else { notice.tabIndex = -1; notice.focus({preventScroll: true}); }
      }
    }
    list.addEventListener("click", event => {
      const button = event.target.closest("button[data-request-id]");
      if (!button) return;
      id = button.dataset.requestId;
      view = "detail";
      paint();
      body.scrollTop = 0;
      title.focus({preventScroll: true});
    });
    back.addEventListener("click", goBack);
    root.addEventListener("keydown", event => {
      if (event.key !== "Escape" || view === "graph" || event.defaultPrevented) return;
      event.preventDefault();
      goBack();
    });
    function update(state = {}) {
      active = (state.active || []).filter(row => row?.from && row.to && phase(row).key !== "closed");
      loading = Boolean(state.loading);
      error = state.error || "";
      paint();
    }
    function reset() {
      clearDetail();
      scope = origin = listKey = null;
      view = "graph";
      list.replaceChildren();
      update({loading: true});
    }
    reset();
    return {update, reset, destroy() { clearDetail(); graph.destroy(); root.remove(); }};
  }

  return {create, phase, createPhoneView};
})();
