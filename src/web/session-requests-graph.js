"use strict";

globalThis.LoomSessionRequestsGraph = (() => {
  const ns = "http://www.w3.org/2000/svg";
  const responseStates = new Set(["ready", "notifying", "delivered", "notification_unknown"]);
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const pairKey = (from, to) => JSON.stringify([from, to]);

  function html(tag, className, text) {
    const item = document.createElement(tag);
    item.className = className;
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function svg(tag, attrs) {
    const item = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
    return item;
  }

  function summarize(requests, sessions) {
    const relations = new Map();
    const seen = new Set();
    const connected = new Set();
    for (const row of requests) {
      if (!row?.from || !row.to || (row.id && seen.has(row.id))) continue;
      if (row.id) seen.add(row.id);
      const {from, to} = row;
      const key = pairKey(from, to);
      if (!relations.has(key)) relations.set(key, {from, to, count: 0, responses: 0, working: 0, returning: 0});
      const pair = relations.get(key);
      pair.count++;
      if (row.hasResult || responseStates.has(row.state)) pair.responses++;
      if (row.state === "running" && row.workCallId && !row.hasResult) pair.working++;
      if (row.state === "notifying" && row.notificationCallId && !row.acknowledged) pair.returning++;
      connected.add(from);
      connected.add(to);
    }
    const ids = sessions.map(session => typeof session === "string" ? session : session?.id);
    return {pairs: [...relations.values()].sort((a, b) => order(a.from, b.from) || order(a.to, b.to)),
      isolated: [...new Set(ids.filter(id => id && !connected.has(id)))].sort(order)};
  }

  const rowHeight = 56;
  const rowY = index => (index + 0.5) * rowHeight;

  // Align each session with the middle of its edges. Leave one button's worth of space
  // between neighboring sessions, including targets shared by several initiators.
  function layoutColumn(pairs, role) {
    const nodes = new Map();
    pairs.forEach((pair, index) => {
      const id = pair[role];
      if (!nodes.has(id)) nodes.set(id, {id, count: 0, rows: []});
      const node = nodes.get(id);
      node.count += pair.count;
      node.rows.push(index);
    });
    const positions = [...nodes.values()];
    for (const node of positions) node.y = rowY(node.rows.reduce((sum, i) => sum + i, 0) / node.rows.length);
    positions.sort((a, b) => a.y - b.y || order(a.id, b.id));
    let previous = -Infinity;
    for (const [i, node] of positions.entries()) {
      const last = rowY(pairs.length - positions.length + i);
      node.y = Math.min(last, Math.max(previous + rowHeight, node.y));
      previous = node.y;
    }
    return nodes;
  }

  function create(container, {onPairSelect, onSessionSelect} = {}) {
    const root = html("div", "sr-graph");
    const headings = html("div", "sr-graph-headings");
    headings.append(html("span", "", "发起会话"), html("span", "", "委托"), html("span", "", "办理会话"));
    const scroll = html("div", "sr-graph-scroll");
    const canvas = html("div", "sr-graph-canvas");
    scroll.append(canvas);
    const empty = html("p", "sr-graph-empty", "暂无交办关系");
    const legend = html("div", "sr-graph-legend");
    for (const [style, label] of [["outgoing", "交办"], ["reply", "应答"]]) {
      const item = html("span", "sr-graph-key", label);
      const line = html("i", "sr-graph-sample " + style);
      line.setAttribute("aria-hidden", "true");
      item.prepend(line);
      legend.append(item);
    }
    const activeKey = html("span", "sr-graph-key sr-graph-live-key", "进行中");
    legend.append(activeKey);
    const isolatedList = html("div", "sr-graph-isolated");
    root.append(headings, scroll, empty, legend, isolatedList);
    container.append(root);
    let data = {pairs: [], isolated: []}, signature, lastWidth, selectedPair, highlightedPair, selectedSession;
    let nodes = [], edges = [], focused = null, hovered = null;

    function pairMatches(pair, filter) {
      return filter?.session ? pair.from === filter.session || pair.to === filter.session :
        filter?.from === pair.from && filter.to === pair.to;
    }

    function highlight() {
      const filter = hovered || focused || selectedPair || highlightedPair || (selectedSession && {session: selectedSession});
      for (const edge of edges) {
        const hit = Boolean(filter && pairMatches(edge.pair, filter));
        for (const item of [edge.button, edge.group]) {
          item.classList.toggle("is-highlighted", hit);
          item.classList.toggle("is-muted", Boolean(filter && !hit));
        }
        edge.button.setAttribute("aria-pressed", String(Boolean(selectedPair && pairMatches(edge.pair, selectedPair))));
      }
      for (const {id, role, button} of nodes) {
        const hit = filter?.session === id || (role && filter?.[role] === id);
        button.classList.toggle("is-highlighted", Boolean(hit));
        button.setAttribute("aria-pressed", String(selectedSession === id));
      }
    }

    function buttonFor(text, description, filter, callback) {
      const button = html("button", "", text);
      button.type = "button";
      button.setAttribute("aria-label", description);
      button.addEventListener("click", callback);
      button.addEventListener("focus", () => { focused = filter; highlight(); });
      button.addEventListener("blur", () => { focused = null; highlight(); });
      hoverOn(button, filter);
      return button;
    }

    function hoverOn(item, filter) {
      item.addEventListener("pointerenter", event => {
        if (event.pointerType !== "touch") { hovered = filter; highlight(); }
      });
      item.addEventListener("pointerleave", () => { hovered = null; highlight(); });
    }

    function draw() {
      const width = Math.max(1, canvas.clientWidth);
      lastWidth = width;
      const activeButton = root.contains(document.activeElement) ? document.activeElement.dataset.graphKey : null;
      const oldScroll = scroll.scrollTop;
      const nodeWidth = Math.min(178, Math.max(60, width * .22));
      const inset = Math.min(16, width * .025);
      const left = nodeWidth + inset, right = width - left, mid = width / 2;
      const height = Math.max(1, data.pairs.length * rowHeight);
      const lines = svg("svg", {class: "sr-graph-lines", "aria-hidden": "true", width: "100%", height});
      const fragment = document.createDocumentFragment();
      fragment.append(lines);
      focused = hovered = null;
      nodes = [];
      edges = [];
      const from = layoutColumn(data.pairs, "from"), to = layoutColumn(data.pairs, "to");
      const addNode = (id, role, count) => {
        const label = role === "from" ? "发起" : role === "to" ? "办理" : "";
        const button = buttonFor(id, role ? id + "，" + label + " " + count + " 笔委托" : id, {session: id}, () => onSessionSelect?.(id));
        button.className = "sr-graph-node";
        button.dataset.graphKey = JSON.stringify(["session", role, id]);
        nodes.push({id, role, button});
        return button;
      };
      for (const [role, column] of [["from", from], ["to", to]]) {
        for (const {id, count, y} of column.values()) {
          const button = addNode(id, role, count);
          button.style.width = nodeWidth + "px";
          button.style[role === "from" ? "left" : "right"] = inset + "px";
          button.style.top = y + "px";
          fragment.append(button);
        }
      }

      function channel(group, isReply, isLive, startY, middleY, endY) {
        const x1 = isReply ? right : left, x2 = isReply ? left : right;
        const step = isReply ? 5 : -5;
        const y1 = startY + step, ym = middleY + step, y2 = endY + step;
        const bend1 = (x1 + mid) / 2, bend2 = (mid + x2) / 2;
        const d = `M ${x1} ${y1} C ${bend1} ${y1} ${bend1} ${ym} ${mid} ${ym} S ${bend2} ${y2} ${x2} ${y2}`;
        group.append(svg("path", {class: "sr-graph-hit", d}));
        const style = "sr-graph-wire" + (isReply ? " is-reply" : "") + (isLive ? " is-live" : "");
        group.append(svg("path", {class: style, d}));
        const ax = x2 + (isReply ? 7 : -7);
        group.append(svg("path", {class: "sr-graph-arrow" + (isLive ? " is-live" : ""),
          d: `M ${ax} ${y2 - 3} L ${x2 - (isReply ? -2 : 2)} ${y2} L ${ax} ${y2 + 3}`}));
        if (isLive) group.append(svg("path", {class: "sr-graph-pulse", d, pathLength: 100}));
      }

      data.pairs.forEach((pair, i) => {
        const filter = {from: pair.from, to: pair.to};
        const choose = () => onPairSelect?.(filter);
        const group = svg("g", {class: "sr-graph-link"});
        const start = from.get(pair.from).y, end = to.get(pair.to).y, middle = rowY(i);
        channel(group, false, Boolean(pair.working), start, middle, end);
        if (pair.responses) channel(group, true, Boolean(pair.returning), end, middle, start);
        group.addEventListener("click", choose);
        hoverOn(group, filter);
        lines.append(group);
        const text = (pair.from === pair.to ? "自委托 · " : "") + pair.count + " 笔";
        const stages = [pair.responses + " 笔已有应答"];
        if (pair.working) stages.push(pair.working + " 笔正在办理");
        if (pair.returning) stages.push(pair.returning + " 笔正在回送");
        const button = buttonFor(text, pair.from + " 向 " + pair.to + " 交办 " + pair.count + " 笔，" + stages.join("，"), filter, choose);
        button.className = "sr-graph-pair";
        button.classList.toggle("is-live", Boolean(pair.working || pair.returning));
        button.dataset.graphKey = JSON.stringify(["pair", pair.from, pair.to]);
        button.style.top = middle + "px";
        fragment.append(button);
        edges.push({pair, group, button});
      });

      const isolated = document.createDocumentFragment();
      if (data.isolated.length) {
        isolated.append(html("span", "sr-graph-isolated-label", "无关联委托的会话"));
        for (const id of data.isolated) isolated.append(addNode(id, null, 0));
      }
      isolatedList.replaceChildren(isolated);
      isolatedList.hidden = !data.isolated.length;
      canvas.style.height = height + "px";
      canvas.replaceChildren(fragment);
      const noPairs = !data.pairs.length;
      headings.hidden = scroll.hidden = legend.hidden = noPairs;
      empty.hidden = !noPairs;
      activeKey.hidden = !data.pairs.some(pair => pair.working || pair.returning);
      if (activeButton) [...nodes, ...edges].find(item => item.button.dataset.graphKey === activeButton)?.button.focus({preventScroll: true});
      scroll.scrollTop = oldScroll;
      highlight();
    }

    const observer = new ResizeObserver(() => {
      if (data.pairs.length && canvas.clientWidth > 0 && canvas.clientWidth !== lastWidth) draw();
    });
    observer.observe(canvas);
    function update({requests = [], sessions = [], selectedPair: pair = null, highlightedPair: detailPair = null, selectedSession: session = null} = {}) {
      selectedPair = pair;
      highlightedPair = detailPair;
      selectedSession = session;
      const next = summarize(requests, sessions);
      const key = JSON.stringify(next);
      if (key === signature) { highlight(); return; }
      data = next;
      signature = key;
      if (data.pairs.length) scroll.hidden = false;
      draw();
    }
    update();
    return {update, destroy() { observer.disconnect(); root.remove(); }};
  }
  return {create};
})();
