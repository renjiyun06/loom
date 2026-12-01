"use strict";

globalThis.LoomSessionActivity = (() => {
  const states = new Map(Object.entries({
    running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
    inProgress: "进行中", started: "已开始", completed: "已完成", done: "已完成",
    failed: "失败", error: "失败", interrupted: "已中断", cancelled: "已取消",
    canceled: "已取消", pending: "等待中", unknown: "未知",
  }));
  const names = new Map([["github-trending", "GitHub Trending"], ["zhihu-recommendations", "知乎推荐"]]);
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"});
  const liveWindowLimit = 120;

  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }
  // Outlines from assets/icons/lucide. Only local paths are used for event glyphs.
  const glyphs = new Map([
    ["request", ["Loom 调用",
      "M 22 12 16 12 14 15 10 15 8 12 2 12 " +
      "M 5.45 5.11 L 2 12 V 18 C 2 19.1046 2.8954 20 4 20 H 20 C 21.1046 20 22 19.1046 22 18 V 12 L 18.55 5.11 C 18.2123 4.4303 17.5189 4.0004 16.76 4 H 7.24 C 6.4811 4.0004 5.7877 4.4303 5.45 5.11 Z"]],
    ["message", ["消息",
      "M 22 17 C 22 18.1046 21.1046 19 20 19 H 6.828 C 6.2976 19.0001 5.789 19.2109 5.414 19.586 L 3.212 21.788 C 3.0089 21.991 2.7036 22.0517 2.4383 21.9419 C 2.173 21.832 2 21.5731 2 21.286 V 5 C 2 3.8954 2.8954 3 4 3 H 20 C 21.1046 3 22 3.8954 22 5 Z"]],
    ["thinking", ["思考",
      "M 12 18 V 5 " +
      "M 15 13 C 13.2229 12.4805 12.0011 10.8515 12 9 C 11.9989 10.8515 10.7771 12.4805 9 13 " +
      "M 17.707 6.294 C 18.2383 5.1818 18.0352 3.8578 17.1951 2.956 C 16.3549 2.0541 15.0486 1.7579 13.9016 2.2092 C 12.7546 2.6605 12.0004 3.7674 12 5 C 11.9996 3.7674 11.2454 2.6605 10.0984 2.2092 C 8.9514 1.7579 7.6451 2.0541 6.8049 2.956 C 5.9648 3.8578 5.7617 5.1818 6.293 6.294 " +
      "M 17.996 5.125 C 19.187 5.4312 20.171 6.2683 20.6642 7.3948 C 21.1573 8.5214 21.1049 9.8122 20.522 10.895 " +
      "M 18 18 C 19.811 18.0007 21.3966 16.7845 21.8653 15.0352 C 22.334 13.2858 21.5688 11.4398 20 10.535 " +
      "M 19.967 17.482 C 20.158 18.9597 19.5118 20.421 18.2903 21.2741 C 17.0688 22.1273 15.4743 22.2307 14.1527 21.5426 C 12.8312 20.8545 12.0016 19.489 12 17.999 C 11.9984 19.489 11.1688 20.8545 9.8473 21.5426 C 8.5257 22.2307 6.9312 22.1273 5.7097 21.2741 C 4.4882 20.421 3.842 18.9597 4.033 17.482 " +
      "M 6 18 C 4.189 18.0007 2.6034 16.7845 2.1347 15.0352 C 1.666 13.2858 2.4312 11.4398 4 10.535 " +
      "M 6.004 5.125 C 4.813 5.4312 3.829 6.2683 3.3358 7.3948 C 2.8427 8.5214 2.8951 9.8122 3.478 10.895"]],
    ["tool", ["工具调用",
      "M 14.7 6.3 C 14.3189 6.6888 14.3189 7.3112 14.7 7.7 L 16.3 9.3 C 16.6888 9.6811 17.3112 9.6811 17.7 9.3 L 20.806 6.195 C 21.126 5.873 21.669 5.975 21.789 6.413 C 22.4058 8.6563 21.6702 11.0539 19.9014 12.5652 C 18.1326 14.0766 15.6496 14.4292 13.53 13.47 L 5.62 21.38 C 4.7916 22.2082 3.4487 22.2079 2.6205 21.3795 C 1.7923 20.5511 1.7926 19.2082 2.621 18.38 L 10.531 10.47 C 9.5718 8.3504 9.9244 5.8674 11.4358 4.0986 C 12.9471 2.3298 15.3447 1.5942 17.588 2.211 C 18.026 2.331 18.128 2.873 17.807 3.195 Z"]],
    ["command", ["执行命令",
      "M 12 19 H 20 " +
      "M 4 17 L 10 11 L 4 5"]],
    ["file", ["文件操作",
      "M 14.364 13.634 C 14.1262 13.8716 13.9522 14.1653 13.858 14.488 L 13.021 17.358 C 12.9699 17.5333 13.0184 17.7225 13.1474 17.8516 C 13.2765 17.9806 13.4657 18.0291 13.641 17.978 L 16.511 17.141 C 16.8337 17.0468 17.1274 16.8728 17.365 16.635 L 21.378 12.626 C 22.2075 11.7965 22.2075 10.4515 21.378 9.622 C 20.5485 8.7925 19.2035 8.7925 18.374 9.622 Z " +
      "M 14.487 7.858 C 14.1851 7.6776 14.0001 7.3517 14 7 V 2 " +
      "M 20 19.645 V 20 C 20 21.1046 19.1046 22 18 22 H 6 C 4.8954 22 4 21.1046 4 20 V 4 C 4 2.8954 4.8954 2 6 2 H 14 C 14.6394 1.999 15.2527 2.2531 15.704 2.706 L 18.22 5.222 " +
      "M 8 18 H 9"]],
    ["search", ["检索",
      "M 21 21 L 16.66 16.66 " +
      "M 3 11 a 8 8 0 1 0 16 0 a 8 8 0 1 0 -16 0"]],
    ["plan", ["计划",
      "M 13 5 H 21 " +
      "M 13 12 H 21 " +
      "M 13 19 H 21 " +
      "M 3 17 L 5 19 L 9 15 " +
      "M 3 7 L 5 9 L 9 5"]],
    ["response", ["会话回复",
      "M 22 17 C 22 18.1046 21.1046 19 20 19 H 6.828 C 6.2976 19.0001 5.789 19.2109 5.414 19.586 L 3.212 21.788 C 3.0089 21.991 2.7036 22.0517 2.4383 21.9419 C 2.173 21.832 2 21.5731 2 21.286 V 5 C 2 3.8954 2.8954 3 4 3 H 20 C 21.1046 3 22 3.8954 22 5 Z " +
      "M 10 8 L 7 11 L 10 14 " +
      "M 17 14 V 13 C 17 11.8954 16.1046 11 15 11 H 7"]],
    ["status", ["状态",
      "M 22 12 H 19.52 C 18.6218 11.9981 17.8325 12.5952 17.59 13.46 L 15.24 21.82 C 15.2089 21.9267 15.1111 22 15 22 C 14.8889 22 14.7911 21.9267 14.76 21.82 L 9.24 2.18 C 9.2089 2.0733 9.1111 2 9 2 C 8.8889 2 8.7911 2.0733 8.76 2.18 L 6.41 10.54 C 6.1685 11.4013 5.3845 11.9974 4.49 12 H 2"]],
    ["error", ["异常",
      "M 2 12 a 10 10 0 1 0 20 0 a 10 10 0 1 0 -20 0 " +
      "M 12 8 L 12 12 " +
      "M 12 16 L 12.01 16"]],
    ["context", ["整理上下文",
      "M 15 15 L 21 21 M 15 15 V 19.8 M 15 15 H 19.8 " +
      "M 9 19.8 V 15 M 9 15 H 4.2 M 9 15 L 3 21 " +
      "M 15 4.2 V 9 M 15 9 H 19.8 M 15 9 L 21 3 " +
      "M 9 4.2 V 9 M 9 9 H 4.2 M 9 9 L 3 3"]],
    ["runtime", ["运行时代码",
      "M 18 16 L 22 12 L 18 8 " +
      "M 6 8 L 2 12 L 6 16 " +
      "M 14.5 4 L 9.5 20"]],
  ]);

  const typeKinds = new Map(Object.entries({
    agentMessage: "message", reasoning: "thinking", plan: "plan", contextCompaction: "context",
    dynamicToolCall: "tool", mcpToolCall: "tool", commandExecution: "command", fileChange: "file", webSearch: "search",
  }));
  const toolKinds = new Map(Object.entries({
    exec_command: "command", write_stdin: "command", apply_patch: "file", web__run: "search", runtime_eval: "runtime",
  }));

  function setActivityIcon(node, item) {
    let kind = item.kind;
    if (!glyphs.has(kind)) {
      if (item.role === "request" || item.role === "response") kind = item.role;
      else if (["error", "failed"].includes(item.status)) kind = "error";
      else kind = typeKinds.get(item.type) || "status";
    }
    if (kind === "tool" && typeof item.tool === "string") {
      const operation = item.tool.replace(/^(?:functions\.|tools\.)/, "");
      kind = toolKinds.get(operation) || kind;
    }
    if (node.dataset.icon === kind) return;
    node.dataset.icon = kind;
    const [label, outline] = glyphs.get(kind);
    const alt = element("span", "sr-only");
    text(alt, label);
    node.replaceChildren(alt, outlineIcon(outline));
  }

  function outlineIcon(outline) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.65");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", outline);
    svg.append(path);
    return svg;
  }

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function notice(node, value) {
    text(node, value);
    node.hidden = !value;
  }

  function status(node, state) {
    node.dataset.state = state || "";
    text(node, states.get(state) || state || "");
  }

  // The public origin authenticates with a bearer header, so consume SSE over fetch.
  async function readEventStream(response, types, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "", type = "", id = "", data = [];
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += decoder.decode(chunk.value, {stream: true});
        let end;
        while ((end = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, end).replace(/\r$/, "");
          buffer = buffer.slice(end + 1);
          if (!line) {
            if (data.length && types.includes(type)) onEvent(type, JSON.parse(data.join("\n")), id);
            type = ""; id = ""; data = [];
          } else if (line.startsWith("event:")) type = line.slice(6).trim();
          else if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  function createEventFeed({openStream, types, onUnauthorized, onStatus, onFrame}) {
    let current, timer, failures = 0;

    async function connect() {
      const request = new AbortController();
      current = request;
      try {
        const response = await openStream(request.signal);
        if (request !== current) return;
        if (response.status === 401) {
          stop();
          onUnauthorized();
          return;
        }
        if (!response.ok || !response.body) throw new Error("无法连接会话活动");
        await readEventStream(response, types, (type, payload, id) => {
          if (request !== current) return;
          onFrame(type, payload, failures > 0, id);
          failures = 0;
          onStatus("");
        });
      } catch { /* Reconnect after a failed or interrupted stream. */ }
      finally {
        request.abort();
        if (request === current) {
          onStatus("实时连接已中断，正在重连…");
          timer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(failures++, 4), 15000));
        }
      }
    }

    function stop() {
      clearTimeout(timer);
      current?.abort();
      current = undefined;
      failures = 0;
    }

    return {start: connect, stop};
  }

  function create({api, openOverview, onUnauthorized}) {
    const byId = id => document.getElementById(id);
    const list = byId("activitySessions");
    const connection = byId("activityConnection");
    const listNotice = byId("activityListNotice");
    const cards = new Map();
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    function fitCard(card, height = card.getBoundingClientRect().height) {
      if (height <= 0) return;
      // Each grid row is 4px. Leave 12px below the measured card.
      const rows = String(Math.ceil((height + 12) / 4));
      if (card.style.getPropertyValue("--card-rows") !== rows) card.style.setProperty("--card-rows", rows);
    }
    const layout = new ResizeObserver(entries => {
      for (const entry of entries) {
        fitCard(entry.target, entry.borderBoxSize?.[0]?.blockSize);
      }
    });
    let visible = false;
    let cardNumber = 0;

    function makeCard(id) {
      const root = element("article", "activity-card");
      root.dataset.session = id;
      root.dataset.expanded = "false";
      const heading = element("h2", "activity-card-heading");
      const toggle = element("button", "activity-card-toggle");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      const name = element("span", "session-name");
      text(name, names.get(id) || id);
      const state = element("span", "session-state");
      const stateLabel = element("span", "sr-only");
      state.append(stateLabel);
      const context = element("span", "session-context");
      const contextValue = element("span", "session-context-value");
      context.append("上下文 ", contextValue);
      const config = element("span", "session-config");
      const model = element("span", "session-model");
      const effort = element("span", "session-effort");
      const fast = element("span", "session-fast");
      text(fast, "Fast");
      config.append(model, effort, fast);
      const chevron = element("span", "activity-card-chevron");
      chevron.setAttribute("aria-hidden", "true");
      toggle.append(state, name, context, chevron, config);
      heading.append(toggle);
      const preview = element("ol", "activity-preview");
      preview.setAttribute("aria-label", "最近活动");
      const empty = element("p", "activity-preview-empty");
      text(empty, "暂无活动");
      const body = element("div", "activity-card-body");
      body.hidden = true;
      body.id = "activity-card-body-" + (++cardNumber);
      toggle.setAttribute("aria-controls", body.id);
      const history = createHistory(id, body, {
        api, onUnauthorized, isVisible: () => visible, onLayout: () => fitCard(root),
      });
      root.append(heading, preview, empty, body);
      const card = {root, toggle, state, stateLabel, contextValue, model, effort, fast, preview, empty, body, history};
      layout.observe(root, {box: "border-box"});
      toggle.addEventListener("click", () => {
        const open = body.hidden;
        body.hidden = !open;
        root.dataset.expanded = String(open);
        toggle.setAttribute("aria-expanded", String(open));
        preview.hidden = open || !preview.childElementCount;
        empty.hidden = open || !!preview.childElementCount;
        if (open) history.resume();
        else history.clear();
        fitCard(root);
      });
      preview.addEventListener("click", () => toggle.click());
      empty.addEventListener("click", () => toggle.click());
      return card;
    }

    function renderPreview(card, recent, animate) {
      const old = new Map(Array.from(card.preview.children, node => [node.dataset.seq, node]));
      const rows = recent.slice(-3);
      const moved = rows.some((entry, i) => card.preview.children[i]?.dataset.seq !== String(entry.seq));
      const roll = animate && !reducedMotion.matches && !card.preview.hidden && old.size && moved;
      const positions = new Map();
      if (roll) {
        for (const node of old.values()) positions.set(node, node.getBoundingClientRect().top);
        for (const node of old.values()) for (const animation of node.getAnimations()) animation.cancel();
      }
      for (const [index, entry] of rows.entries()) {
        const seq = String(entry.seq);
        let node = old.get(seq);
        if (!node) {
          node = element("li", "activity-preview-line");
          node.dataset.seq = seq;
          const line = element("span", "preview-text");
          node.append(element("span", "activity-icon"), line);
          if (roll) node.classList.add("is-new");
        }
        old.delete(seq);
        setActivityIcon(node.firstElementChild, entry);
        text(node.lastElementChild, entry.text);
        const position = card.preview.children[index] || null;
        if (position !== node) card.preview.insertBefore(node, position);
      }
      for (const gone of old.values()) gone.remove();
      card.preview.hidden = !card.body.hidden || !rows.length;
      card.empty.hidden = !card.body.hidden || !!rows.length;
      if (roll) {
        for (const node of card.preview.children) {
          if (!positions.has(node)) continue;
          const delta = positions.get(node) - node.getBoundingClientRect().top;
          if (Math.abs(delta) > .5) node.animate([{transform: "translateY(" + delta + "px)"}, {transform: "none"}],
            {duration: 260, easing: "ease-out"});
        }
      }
    }

    function sessionOrder(a, b) {
      if (a === b) return 0;
      if (a === "main") return -1;
      if (b === "main") return 1;
      return a.localeCompare(b, "zh-CN");
    }

    function updateCard(session, live, append = false) {
      let card = cards.get(session.id);
      if (!card) {
        card = makeCard(session.id);
        cards.set(session.id, card);
        // Keep cards stationary when their states change or other sessions start work.
        const before = !append && Array.from(list.children).find(node => sessionOrder(session.id, node.dataset.session) < 0);
        list.insertBefore(card.root, before || null);
      }
      card.state.dataset.state = session.state || "";
      text(card.stateLabel, states.get(session.state) || session.state || "状态未知");
      const effort = session.effort ? session.effort.charAt(0).toUpperCase() + session.effort.slice(1) : "";
      notice(card.model, session.modelLabel || session.model || "");
      notice(card.effort, effort ? "思考 " + effort : "");
      card.fast.hidden = session.fast !== true;
      const used = session.contextPercent;
      text(card.contextValue, Number.isFinite(used) && used >= 0 && used <= 100 ? Math.round(used) + "%" : "—");
      card.history.state = session.state;
      const recent = session.recent ?? (session.activity ? [session.activity] : []);
      renderPreview(card, recent, live);
      if (!card.body.hidden && live) card.history.refresh();
    }

    const feed = createEventFeed({
      openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
      onStatus: value => notice(connection, value),
      onFrame(type, payload, reconnecting) {
        if (type === "snapshot") {
          const present = new Set(payload.sessions.map(session => session.id));
          for (const [id, card] of cards) {
            if (present.has(id)) continue;
            card.history.clear();
            layout.unobserve(card.root);
            card.root.remove();
            cards.delete(id);
          }
          const first = !cards.size;
          const sessions = first ? payload.sessions.slice().sort((a, b) => sessionOrder(a.id, b.id)) : payload.sessions;
          for (const session of sessions) updateCard(session, false, first);
          if (reconnecting) for (const card of cards.values()) if (!card.body.hidden) card.history.resume();
        } else updateCard(payload, true);
        notice(listNotice, cards.size ? "" : "暂无会话。");
      },
    });

    function show() {
      if (visible) return;
      visible = true;
      notice(listNotice, cards.size ? "" : "正在读取会话…");
      for (const card of cards.values()) if (!card.body.hidden) card.history.resume();
      feed.start();
    }

    function hide() {
      visible = false;
      feed.stop();
      for (const card of cards.values()) card.history.stop();
    }

    function reset() {
      hide();
      layout.disconnect();
      cards.clear();
      list.replaceChildren();
      notice(connection, "");
      notice(listNotice, "");
    }

    return {show, hide, reset};
  }

  function createHistory(sessionId, body, {api, onUnauthorized, isVisible, onLayout}) {
    const transcript = element("div", "activity-transcript");
    transcript.setAttribute("role", "region");
    transcript.setAttribute("aria-label", (names.get(sessionId) || sessionId) + "的活动记录");
    transcript.tabIndex = 0;
    const more = element("button", "quiet activity-more");
    text(more, "加载更早的活动");
    const message = element("p", "activity-message");
    message.setAttribute("role", "status");
    const retry = element("button", "quiet activity-retry");
    text(retry, "重试");
    more.type = retry.type = "button";
    more.hidden = retry.hidden = message.hidden = true;
    const timeline = element("ol", "activity-timeline");
    timeline.setAttribute("aria-label", "按时间排列的活动");
    transcript.append(more, message, retry, timeline);
    const live = element("button", "quiet activity-live");
    live.type = "button";
    live.hidden = true;
    text(live, "查看最新活动");
    body.append(transcript, live);
    const events = new Map();
    let pageRequest, refreshTimer, refreshDue, refreshWanted = false;
    let nextBefore = null, failedBefore = null, failedOptions, pagedBack = false;

    function stop() {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      refreshWanted = false;
      pageRequest?.abort();
      pageRequest = undefined;
      for (const row of events.values()) {
        row.request?.abort();
        row.request = undefined;
      }
    }

    function clearRows() {
      for (const row of events.values()) {
        row.request?.abort();
        row.request = undefined;
      }
      events.clear();
      timeline.replaceChildren();
      pagedBack = false;
    }

    function clear() {
      stop();
      clearRows();
      nextBefore = null;
      retry.hidden = more.hidden = live.hidden = true;
      notice(message, "");
    }

    function refresh(delay = 700) {
      if (!isVisible() || body.hidden || !retry.hidden || !live.hidden) return;
      const due = Date.now() + delay;
      if (refreshTimer !== undefined && refreshDue <= due) return;
      clearTimeout(refreshTimer);
      refreshDue = due;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (pageRequest) refreshWanted = true;
        else loadPage();
      }, delay);
    }

    function nearEnd() {
      return transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 40;
    }

    function newRow(item) {
      const li = element("li", "activity-event");
      li.dataset.seq = String(item.seq);
      const details = element("details");
      const summary = element("summary");
      const time = element("time");
      const icon = element("span", "activity-icon");
      const title = element("span", "event-title");
      const badge = element("span", "event-status");
      const content = element("span", "event-text");
      const detail = element("div", "event-detail");
      const meta = element("span", "event-meta");
      meta.append(time, badge);
      summary.append(icon, title, content, meta);
      details.append(summary, detail);
      li.append(details);
      const row = {li, details, time, icon, title, badge, content, detail, item};
      details.addEventListener("toggle", () => {
        if (details.open) loadDetail(row);
        else {row.request?.abort(); row.request = undefined;}
      });
      return row;
    }

    async function loadDetail(row) {
      if (!isVisible() || body.hidden || !row.details.open || events.get(row.item.seq) !== row ||
          row.request || row.loaded === row.item) return;
      const request = new AbortController();
      const item = row.item;
      row.request = request;
      if (!row.loaded) text(row.detail, "正在读取详情…");
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const params = new URLSearchParams({session: sessionId, seq: item.seq});
        const result = await api("activity/detail?" + params, {signal: request.signal});
        if (row.request !== request) return;
        text(row.detail, result.text || "这条活动没有更多详情。");
        row.loaded = item;
      } catch (error) {
        if (row.request !== request) return;
        if (error.status === 401) {onUnauthorized(); return;}
        const again = element("button", "quiet");
        again.type = "button";
        text(again, "重试");
        again.addEventListener("click", () => loadDetail(row));
        row.detail.replaceChildren("详情暂时无法读取。 ", again);
      } finally {
        clearTimeout(timeout);
        if (row.request === request) {
          row.request = undefined;
          if (row.item !== item) loadDetail(row);
        }
      }
    }

    function applyItems(items) {
      let inserted = false;
      for (const item of items) {
        let row = events.get(item.seq);
        const key = JSON.stringify(item);
        if (row?.key === key) continue;
        if (!row) {row = newRow(item); events.set(item.seq, row); inserted = true;}
        row.item = item;
        row.key = key;
        const role = item.role || "activity";
        row.li.dataset.side = role === "request" ? "incoming" : "outgoing";
        row.li.dataset.role = role;
        row.li.dataset.type = item.type || "";
        if (item.callId) row.li.dataset.callId = item.callId;
        const date = new Date(item.at);
        text(row.time, item.at && !Number.isNaN(+date) ? dateFormat.format(date) : "");
        row.time.dateTime = item.at || "";
        setActivityIcon(row.icon, item);
        text(row.title, item.title || "活动");
        notice(row.content, item.text || "");
        row.title.hidden = !!item.text && (item.type === "agentMessage" || role === "response" ||
          !item.title || item.text === item.title);
        row.li.dataset.hasText = String(!!item.text);
        status(row.badge, item.status);
        if (Number.isFinite(item.durationMs)) row.badge.append((item.status ? " · " : "") + formatDuration(item.durationMs));
        if (row.details.open) loadDetail(row);
      }
      if (!inserted) return;
      let position = timeline.firstElementChild;
      for (const seq of [...events.keys()].sort((a, b) => a - b)) {
        const node = events.get(seq).li;
        if (position !== node) timeline.insertBefore(node, position);
        position = node.nextElementSibling;
      }
    }

    async function loadPage(before = null, options = {}) {
      if (!isVisible() || body.hidden || pageRequest) return;
      const request = new AbortController();
      pageRequest = request;
      retry.hidden = true;
      more.disabled = true;
      if (!events.size) notice(message, "正在读取活动…");
      let timeout;
      try {
        let known = events.size > 0;
        const items = [];
        let cursor = before;
        let page;
        let overlap;
        const limit = options.reopening || options.jump ? 1 : 2;
        for (let i = 0; i < limit; i++) {
          const params = new URLSearchParams({session: sessionId});
          if (cursor !== null) params.set("before", String(cursor));
          clearTimeout(timeout);
          timeout = setTimeout(() => request.abort(), 15000);
          page = await api("activity?" + params, {signal: request.signal});
          if (request !== pageRequest) return;
          overlap = page.items.some(item => events.has(item.seq));
          items.push(...page.items);
          if (before !== null || !known || overlap || page.nextBefore === null) break;
          if (page.nextBefore === cursor) throw new Error("无效的活动分页");
          cursor = page.nextBefore;
        }
        // Capture the current reading position after the asynchronous fetch.
        const atEnd = !known || nearEnd();
        const discontinuous = known && before === null && !overlap;
        const added = items.reduce((n, item) => n + Number(!events.has(item.seq)), 0);
        const exceedsWindow = known && before === null && added > 0 && events.size + added > liveWindowLimit;
        if (!options.jump && (discontinuous || exceedsWindow) &&
            (!atEnd || pagedBack || timeline.querySelector("details[open]"))) {
          notice(message, "");
          live.hidden = false;
          return;
        }
        if (options.jump || discontinuous) {
          clearRows();
          known = false;
          live.hidden = true;
        }
        const follow = before === null && (atEnd || !known);
        const top = transcript.getBoundingClientRect().top;
        const anchor = !follow && [...timeline.children].find(row => row.getBoundingClientRect().bottom > top);
        const anchorTop = anchor && anchor.getBoundingClientRect().top;
        applyItems(items);
        if (before !== null || !known || page.nextBefore === null) nextBefore = page.nextBefore;
        if (before !== null) pagedBack = true;
        if (exceedsWindow && known) {
          while (events.size > liveWindowLimit) {
            const oldest = timeline.firstElementChild;
            events.delete(Number(oldest.dataset.seq));
            oldest.remove();
          }
          nextBefore = Number(timeline.firstElementChild.dataset.seq);
        }
        more.hidden = nextBefore === null;
        notice(message, events.size ? "" : "这个会话还没有活动记录。");
        if (follow) transcript.scrollTop = transcript.scrollHeight;
        else if (anchor) transcript.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
      } catch (error) {
        if (request !== pageRequest) return;
        if (error.status === 401) {onUnauthorized(); return;}
        failedBefore = before;
        failedOptions = options;
        notice(message, "活动暂时无法读取。");
        retry.hidden = false;
      } finally {
        clearTimeout(timeout);
        if (request === pageRequest) {
          pageRequest = undefined;
          more.disabled = !retry.hidden;
          if (!body.hidden) onLayout?.();
          if (refreshWanted) refresh();
          else if (history.state === "running" || history.state === "queued") refresh(7000);
          refreshWanted = false;
        }
      }
    }

    function resume() {
      if (pageRequest) refreshWanted = true;
      else if (live.hidden) loadPage(null, {reopening: true});
      for (const row of events.values()) if (row.details.open) loadDetail(row);
    }
    more.addEventListener("click", () => {if (nextBefore !== null) loadPage(nextBefore);});
    retry.addEventListener("click", () => loadPage(failedBefore, failedOptions));
    live.addEventListener("click", () => loadPage(null, {jump: true}));
    const history = {clear, stop, resume, refresh};
    return history;
  }

  const chatStatuses = new Map([
    ["running", ["运行中", "M12 3a9 9 0 1 1-9 9"]],
    ["completed", ["成功"]],
    ["failed", ["失败"]],
    ["interrupted", ["已中断", "M8 5v14 M16 5v14"]],
    ["pending", ["等待中", "M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18 M12 7v5l3 2"]],
    ["unknown", ["未知", "M8.5 8a3.5 3.5 0 1 1 6.5 2q-.5 1-2 2-1 .7-1 2.5 M12 18h.01"]],
  ]);

  function chatSummaryLine(item) {
    const line = element("span", "chat-summary-row");
    const icon = element("span", "activity-icon");
    icon.setAttribute("aria-hidden", "true");
    const kind = item.kind === "compaction" ? "context" : typeKinds.get(item.kind) || item.kind;
    setActivityIcon(icon, {kind, tool: item.title});
    const title = element("span", "chat-summary-title");
    text(title, item.title);
    const meta = element("span", "chat-summary-meta");
    const state = element("span", "chat-summary-status");
    const [name, outline] = chatStatuses.get(item.status) || chatStatuses.get("unknown");
    state.dataset.state = item.status;
    if (outline) {
      const alt = element("span", "sr-only");
      text(alt, name);
      state.append(alt, outlineIcon(outline));
    } else {
      text(state, name);
      if (item.status === "completed") state.classList.add("sr-only");
    }
    meta.append(state);
    if (["completed", "interrupted"].includes(item.status) && Number.isFinite(item.durationMs)) {
      const duration = element("span", "chat-summary-duration");
      text(duration, (item.durationMs / 1000) + " 秒");
      meta.append(duration);
    }
    line.append(icon, title, meta);
    return line;
  }

  function createChat({api, openSummaries, renderReply, onUnauthorized, toggle, label, body}) {
    let visible = false, ready = false, connection = "", pageRequest, nextBefore, cursor;
    let needsRecentPage = true, retryRecent, recentFailures = 0, readingEarlier = false;
    const rows = new Map();
    const turns = new Map();
    const displayOrder = new WeakMap();
    let latestItem, activeTurn;
    const transcript = element("div", "activity-transcript");
    transcript.setAttribute("role", "region");
    transcript.setAttribute("aria-label", "主会话的活动记录");
    transcript.tabIndex = 0;
    const timeline = element("ol", "activity-timeline chat-summary-list");
    timeline.setAttribute("aria-label", "按时间排列的 Codex 对话");
    const more = element("button", "quiet activity-more");
    more.type = "button";
    text(more, "加载更早的活动");
    const message = element("p", "activity-message");
    message.setAttribute("role", "status");
    const live = element("button", "quiet activity-live");
    live.type = "button";
    live.hidden = true;
    text(live, "回到最新");
    const connectionNotice = element("p", "activity-message");
    connectionNotice.setAttribute("role", "status");
    connectionNotice.hidden = true;
    const footer = element("div", "chat-turn-live");
    footer.hidden = true;
    transcript.append(more, message, timeline);
    body.append(connectionNotice, transcript, live, footer);
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let presented, presentedSeq, current;

    function summary(roll = false) {
      const seq = latestItem?.seq;
      const value = latestItem || connection || (ready ? "等待新活动" : "正在连接…");
      notice(connectionNotice, body.hidden ? "" : connection);
      if (presented !== value) {
        const old = current;
        const sameActivity = seq !== undefined && seq === presentedSeq;
        if (!sameActivity) {
          current = element("span", "chat-activity-current");
          label.replaceChildren(current);
        }
        current.replaceChildren(latestItem ? chatSummaryLine(latestItem) : value);
        if (body.hidden && roll && !sameActivity && seq !== undefined && presentedSeq !== undefined && !reducedMotion.matches) {
          old.className = "chat-activity-outgoing";
          old.setAttribute("aria-hidden", "true");
          label.append(old);
          const transition = {duration: 210, easing: "ease-out"};
          old.animate([{transform: "translateY(0)", opacity: 1}, {transform: "translateY(-100%)", opacity: 0}], transition)
            .finished.then(() => old.remove(), () => old.remove());
          current.animate([{transform: "translateY(100%)", opacity: 0}, {transform: "translateY(0)", opacity: 1}], transition);
        }
        presented = value;
        presentedSeq = seq;
      }
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      if (body.hidden) toggle.removeAttribute("aria-label");
      else toggle.setAttribute("aria-label", "收起活动记录");
    }

    // A terminal Codex snapshot can recover an item between two already
    // persisted items. Its seq stays its storage identity and paging cursor.
    function compareItems(left, right) {
      return (left.beforeSeq ?? left.seq) - (right.beforeSeq ?? right.seq) ||
        Number(left.beforeSeq == null) - Number(right.beforeSeq == null) ||
        (left.snapshotOrder ?? 0) - (right.snapshotOrder ?? 0) || left.seq - right.seq;
    }

    function insertInOrder(list, node, item) {
      displayOrder.set(node, item);
      const compare = child => compareItems(displayOrder.get(child) || {seq: 0}, item);
      if (node.parentElement === list &&
          (!node.previousElementSibling || compare(node.previousElementSibling) <= 0) &&
          (!node.nextElementSibling || compare(node.nextElementSibling) >= 0)) return;
      let after = list.lastElementChild;
      while (after && (after === node || compare(after) > 0)) after = after.previousElementSibling;
      list.insertBefore(node, after ? after.nextElementSibling : list.firstElementChild);
    }

    function turnFor(id) {
      if (turns.has(id)) return turns.get(id);
      const group = element("li", "chat-turn");
      group.dataset.turnId = id;
      const messages = element("ol", "chat-turn-messages");
      const prompt = element("li", "chat-turn-message message-text");
      prompt.dataset.side = "incoming";
      prompt.setAttribute("aria-label", "发给 Codex 的消息");
      prompt.hidden = true;
      messages.append(prompt);
      const history = element("details", "chat-turn-history");
      const heading = element("summary");
      const log = element("ol", "chat-turn-log");
      log.setAttribute("aria-label", "本轮工具与活动");
      history.append(heading, log);
      history.hidden = true;
      group.append(messages, history);
      const turn = {group, messages, prompt, history, heading, log, firstSeq: Infinity, lastSeq: 0, statusRevision: -1};
      turns.set(id, turn);
      history.addEventListener("toggle", () => {
        if (history.open && activeTurn === turn) log.scrollTop = log.scrollHeight;
      });
      return turn;
    }

    function updateFooter() {
      let newest;
      for (const turn of turns.values()) {
        if (turn.lastSeq && (!newest || turn.firstSeq > newest.firstSeq)) newest = turn;
      }
      const running = newest?.status === "running" ? newest : undefined;
      if (activeTurn !== running) {
        if (activeTurn) {
          activeTurn.history.open = false;
          activeTurn.group.append(activeTurn.history);
          updateHeading(activeTurn, false);
        }
        activeTurn = running;
        if (running) footer.append(running.history);
        footer.hidden = !running;
      }
      if (running) updateHeading(running, true);
    }

    function updateHeading(turn, running) {
      const count = turn.log.childElementCount;
      turn.history.hidden = !running && !count;
      if (!running) {
        text(turn.heading, count + " 条活动记录");
        turn.heading.removeAttribute("aria-label");
        turn.preview = undefined;
        return;
      }
      const latest = turn.latestActivity;
      if (turn.preview === latest && turn.heading.firstElementChild) return;
      turn.preview = latest;
      const line = chatSummaryLine(latest || {kind: "status", title: "正在运行", status: "running"});
      if (latest && turn.heading.firstElementChild && !reducedMotion.matches) {
        line.animate([{opacity: 0, transform: "translateY(.45em)"}, {opacity: 1, transform: "none"}], {duration: 150});
      }
      turn.heading.replaceChildren(line);
      turn.heading.setAttribute("aria-label", "本轮活动 · " + (latest?.title || "正在运行"));
    }

    function setTurnMetadata(turn, data, revision) {
      if (data.prompt && !turn.hasRequest && turn.prompt.textContent !== data.prompt) {
        text(turn.prompt, data.prompt);
        turn.prompt.hidden = false;
      }
      if (data.status && revision >= turn.statusRevision) {
        turn.status = data.status;
        turn.statusRevision = revision;
        turn.group.dataset.status = data.status;
      }
    }

    function updateRow(item, streamed) {
      if (!Number.isSafeInteger(item?.seq) || !Number.isSafeInteger(item.revision)) return false;
      const turn = item.turnId ? turnFor(item.turnId) : null;
      if (turn && (streamed || !turn.status)) {
        setTurnMetadata(turn, {status: item.turnStatus, prompt: item.prompt}, item.revision);
      }
      let row = rows.get(item.seq);
      if (row && row.revision >= item.revision) return false;
      if (!row) {
        row = {li: element("li")};
        row.li.dataset.seq = String(item.seq);
        rows.set(item.seq, row);
      }
      row.revision = item.revision;
      row.item = item;
      const node = row.li;
      node.dataset.kind = item.kind;
      if (latestItem?.seq === item.seq && compareItems(item, latestItem) < 0) {
        latestItem = item;
        for (const existing of rows.values()) if (compareItems(existing.item, latestItem) > 0) latestItem = existing.item;
      } else if (!latestItem || compareItems(item, latestItem) >= 0) latestItem = item;
      if (!turn) {
        insertInOrder(timeline, node, item);
        node.replaceChildren(chatSummaryLine(item));
        return true;
      }
      turn.firstSeq = Math.min(turn.firstSeq, item.beforeSeq ?? item.seq);
      turn.lastSeq = Math.max(turn.lastSeq, item.seq);
      turn.group.dataset.firstSeq = String(turn.firstSeq);
      insertInOrder(timeline, turn.group, {seq: turn.firstSeq});
      const request = item.kind === "request";
      const reply = item.kind === "message" && (item.text || ["commentary", "partial_answer", "final_answer"].includes(item.phase));
      if (request || reply) {
        node.className = "chat-turn-message message-text";
        node.dataset.side = request ? "incoming" : "outgoing";
        node.dataset.phase = item.phase || "";
        node.hidden = !item.text;
        node.setAttribute("aria-label", request ? "发给 Codex 的消息" : (item.phase === "final_answer" ? "Codex 最终回复" : "Codex 中间回复"));
        if (request && item.phase !== "callSteer" && item.text) {
          turn.hasRequest = true;
          turn.prompt.hidden = true;
        }
        if (row.content !== item.text || !node.hasChildNodes()) {
          if (request) text(node, item.text || "");
          else if (item.text) renderReply(node, item.text);
          row.content = item.text;
        }
        insertInOrder(turn.messages, node, item);
      } else {
        node.hidden = false;
        node.replaceChildren(chatSummaryLine(item));
        insertInOrder(turn.log, node, item);
      }
      turn.latestActivity = rows.get(Number(turn.log.lastElementChild?.dataset.seq))?.item;
      if (activeTurn !== turn) updateHeading(turn, false);
      return true;
    }

    function nearEnd() {
      return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
    }

    function trimHistory() {
      if (rows.size <= liveWindowLimit || readingEarlier || body.querySelector("details[open]")) return;
      for (const group of [...timeline.children]) {
        if (rows.size <= liveWindowLimit) break;
        const turn = turns.get(group.dataset.turnId);
        if (turn) {
          if (turn === activeTurn || group.dataset.turnId === latestItem.turnId ||
              !["completed", "failed", "interrupted"].includes(turn.status)) continue;
          for (const node of group.querySelectorAll("li[data-seq]")) rows.delete(Number(node.dataset.seq));
          turns.delete(group.dataset.turnId);
        } else {
          if (Number(group.dataset.seq) === latestItem.seq) continue;
          rows.delete(Number(group.dataset.seq));
        }
        // Context can predate the 25-row page and turns may overlap. A before
        // cursor just above the latest removed row can recover every eviction.
        nextBefore = Math.max(nextBefore || 0, (turn?.lastSeq ?? Number(group.dataset.seq)) + 1);
        group.remove();
      }
    }

    function merge(items, page, recent = false) {
      const history = !!page;
      const following = (!history || recent) && (body.hidden || (live.hidden && nearEnd()));
      const top = transcript.getBoundingClientRect().top;
      const candidates = ".chat-turn-message:not([hidden]), .chat-turn-history > summary, li[data-seq]:not(.chat-turn-message)";
      const anchor = !body.hidden && !following &&
        [...timeline.querySelectorAll(candidates)].find(node => {
          const rect = node.getBoundingClientRect();
          return rect.height && rect.bottom > top;
        });
      const anchorTop = anchor && anchor.getBoundingClientRect().top;
      const log = activeTurn?.log;
      const followLog = log && log.scrollHeight - log.scrollTop - log.clientHeight < 30;
      if (history) {
        nextBefore = page.nextBefore;
        if (!recent) readingEarlier = true;
        const revision = Number.parseInt(page.cursor, 10);
        for (const data of page.turns || []) setTurnMetadata(turnFor(data.id), data, Number.isSafeInteger(revision) ? revision : -1);
        for (const item of page.context || []) updateRow(item, false);
      }
      for (const item of items) updateRow(item, !history);
      updateFooter();
      if (following) trimHistory();
      if (followLog && activeTurn?.log === log) log.scrollTop = log.scrollHeight;
      more.hidden = nextBefore === null;
      notice(message, rows.size ? "" : (history ? "还没有活动记录。" : "等待新活动。"));
      if (!body.hidden) {
        if (following || (!anchor && history)) transcript.scrollTop = transcript.scrollHeight;
        else if (anchor) {
          if (!history) live.hidden = false;
          transcript.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
        }
      }
      summary(!history);
    }

    function cancelPage() {
      clearTimeout(retryRecent);
      pageRequest?.abort();
      pageRequest = undefined;
      more.disabled = false;
    }

    async function loadPage() {
      const recent = needsRecentPage;
      if (!visible || pageRequest || (!recent && (body.hidden || nextBefore === null))) return;
      clearTimeout(retryRecent);
      const params = new URLSearchParams();
      if (recent) params.set("limit", "25");
      else if (nextBefore !== undefined) params.set("before", nextBefore);
      const path = params.size ? "chat-activity?" + params : "chat-activity";
      const request = new AbortController();
      pageRequest = request;
      more.disabled = true;
      if (recent && !rows.size) notice(message, "正在读取最近的活动…");
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const page = await api(path, {signal: request.signal});
        if (pageRequest !== request) return;
        merge(page.items, page, recent);
        if (recent) {
          needsRecentPage = false;
          recentFailures = 0;
          text(more, "加载更早的活动");
          cursor = page.cursor;
          feed.start();
        }
      } catch (error) {
        if (pageRequest !== request) return;
        if (error.status === 401) {onUnauthorized(); return;}
        notice(message, recent ? "暂时无法读取最近的活动，请重试。" : "暂时无法读取更早的活动，请重试。");
        if (recent) {
          text(more, "重新加载最近的活动");
          retryRecent = setTimeout(loadPage, Math.min(1000 * 2 ** Math.min(recentFailures++, 4), 15000));
        }
      } finally {
        clearTimeout(timeout);
        if (pageRequest === request) {pageRequest = undefined; more.disabled = false;}
      }
    }

    more.addEventListener("click", loadPage);
    live.addEventListener("click", () => {
      readingEarlier = false;
      live.hidden = true;
      transcript.scrollTop = transcript.scrollHeight;
    });
    transcript.addEventListener("scroll", () => {
      if (!body.hidden && nearEnd()) live.hidden = true;
    });
    const feed = createEventFeed({
      openStream: signal => openSummaries(signal, cursor), types: ["ready", "activity"], onUnauthorized,
      onStatus(value) {
        if (connection === value) return;
        connection = value;
        summary();
      },
      onFrame(type, payload, reconnecting, id) {
        ready = true;
        connection = "";
        if (type === "activity") merge([payload]);
        else {
          summary();
        }
        if (id) cursor = id;
      },
    });

    function collapse() {
      body.hidden = true;
      if (!needsRecentPage) cancelPage();
      live.hidden = true;
      summary();
    }
    toggle.addEventListener("click", () => {
      if (!body.hidden) { collapse(); return; }
      body.hidden = false;
      summary();
      transcript.scrollTop = transcript.scrollHeight;
    });
    function keydown(event) {
      if (event.key === "Escape" && !body.hidden) {
        event.preventDefault();
        collapse();
        toggle.focus();
      }
    }
    body.addEventListener("keydown", keydown);
    toggle.addEventListener("keydown", keydown);
    function show() {
      if (visible) return;
      visible = true;
      summary();
      if (needsRecentPage) loadPage();
      else feed.start();
    }
    function hide() {
      visible = false;
      feed.stop();
      cancelPage();
    }
    function reset() {
      hide();
      needsRecentPage = true;
      readingEarlier = false;
      recentFailures = 0;
      ready = false;
      nextBefore = undefined;
      cursor = undefined;
      latestItem = activeTurn = undefined;
      rows.clear();
      turns.clear();
      timeline.replaceChildren();
      footer.replaceChildren();
      footer.hidden = true;
      more.hidden = false;
      text(more, "加载更早的活动");
      notice(message, "");
      connection = "";
      body.hidden = false;
      live.hidden = true;
      summary();
    }
    return {show, hide, reset};
  }

  function formatDuration(ms) {
    if (ms < 1000) return Math.round(ms) + " 毫秒";
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
    return Math.floor(ms / 60000) + " 分 " + Math.floor(ms % 60000 / 1000) + " 秒";
  }

  return {create, createChat};
})();
