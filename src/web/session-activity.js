"use strict";

// Static markup and dynamic controls reference the same offline sprite in index.html.
globalThis.LoomIcons = (() => {
  const namespace = "http://www.w3.org/2000/svg";
  function reference(name) {
    const use = document.createElementNS(namespace, "use");
    use.setAttribute("href", "#lucide-" + name);
    return use;
  }
  function create(name, className) {
    const svg = document.createElementNS(namespace, "svg");
    svg.classList.add("ui-icon");
    if (className) svg.classList.add(className);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.append(reference(name));
    return svg;
  }
  return {create, reference};
})();

globalThis.LoomSessionActivity = (() => {
  const states = new Map(Object.entries({
    running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
    inProgress: "进行中", started: "已开始", completed: "已完成", done: "已完成",
    failed: "失败", error: "失败", interrupted: "已中断", cancelled: "已取消",
    canceled: "已取消", pending: "等待中", paused: "已暂停", unknown: "状态未知",
  }));
  const names = new Map([["github-trending", "GitHub Trending"], ["zhihu-recommendations", "知乎推荐"]]);
  const liveWindowLimit = 120;

  function stateLabel(state) { return states.get(state) || state || "状态未知"; }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }
  const glyphs = new Map([
    ["request", ["Loom 调用", "inbox"]],
    ["message", ["消息", "message-square"]],
    ["thinking", ["思考", "brain"]],
    ["tool", ["工具调用", "wrench"]],
    ["command", ["执行命令", "terminal"]],
    ["file", ["文件操作", "file-pen-line"]],
    ["search", ["检索", "search"]],
    ["plan", ["计划", "list-checks"]],
    ["response", ["会话回复", "message-square-reply"]],
    ["status", ["状态", "activity"]],
    ["error", ["异常", "circle-alert"]],
    ["context", ["整理上下文", "shrink"]],
    ["runtime", ["运行时代码", "code-xml"]],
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
    const [label, iconName] = glyphs.get(kind);
    const alt = element("span", "sr-only");
    text(alt, label);
    node.replaceChildren(alt, LoomIcons.create(iconName));
  }

  function runningIcon() {
    const svg = LoomIcons.create("circle", "loom-loading-spinner");
    // The progress track is animated per instance, with two opposing highlights.
    const track = document.getElementById("lucide-circle").firstElementChild.cloneNode(false);
    track.setAttribute("transform", "translate(1.2 1.2) scale(.9)");
    const arcs = track.cloneNode(false);
    track.setAttribute("stroke-opacity", ".22");
    // Two equal highlights on opposite sides keep the visible weight centered.
    arcs.setAttribute("pathLength", "100");
    arcs.setAttribute("stroke-dasharray", "37.5 12.5");
    arcs.classList.add("activity-spinner-arcs");
    svg.replaceChildren(track, arcs);
    return svg;
  }

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function setLoadingText(node, value, loading = false) {
    const spinner = node.firstElementChild;
    if (!loading || !value) {
      if (spinner || node.textContent !== value) node.textContent = value;
      return;
    }
    if (spinner?.classList.contains("loom-loading-inline")) {
      if (node.lastChild.textContent !== value) node.lastChild.textContent = value;
      return;
    }
    const icon = runningIcon();
    icon.classList.add("loom-loading-inline");
    node.replaceChildren(icon, value);
  }

  globalThis.LoomLoading = {icon: runningIcon, setText: setLoadingText};

  function notice(node, value, loading = false) {
    setLoadingText(node, value, loading);
    node.hidden = !value;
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

  function create({api, openOverview, renderReply = text, onUnauthorized}) {
    const byId = id => document.getElementById(id);
    const list = byId("activitySessions");
    const connection = byId("activityConnection");
    const listNotice = byId("activityListNotice");
    const cards = new Map();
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
    let queues;
    let queueNotice = "正在读取队列…";
    const emptyQueue = {current: null, waiting: []};
    function updateQueue(card, id) {
      const queue = queues && (Object.hasOwn(queues, id) ? queues[id] : emptyQueue);
      card.queue.update(queue, queueNotice);
      card.setPaused(queue && queue.paused === true);
    }
    const queueFeed = LoomCallQueue.watch({api, endpoint: "session-call-queues", onUnauthorized,
      update(data) {
        queues = data;
        queueNotice = "";
        for (const [id, card] of cards) updateQueue(card, id);
        return Object.values(data).some(queue => queue.current || queue.waiting.length);
      },
      unavailable() {
        queues = undefined;
        queueNotice = "暂时无法读取调用队列";
        for (const [id, card] of cards) updateQueue(card, id);
      },
    });

    function makeCard(id) {
      const root = element("article", "activity-card");
      root.dataset.session = id;
      root.dataset.expanded = "false";
      const header = element("header", "activity-card-header");
      const heading = element("h2", "activity-card-heading");
      const name = element("span", "session-name");
      text(name, names.get(id) || id);
      const state = element("span", "session-state");
      const stateLabel = element("span", "sr-only");
      state.append(LoomIcons.create("circle"), stateLabel);
      const context = element("span", "session-context");
      const contextLabel = element("span", "session-context-label");
      text(contextLabel, "上下文 ");
      const contextValue = element("span", "session-context-value");
      context.append(contextLabel, contextValue);
      const config = element("span", "session-config");
      const model = element("span", "session-model");
      const effort = element("span", "session-effort");
      const fast = element("span", "session-fast");
      text(fast, "Fast");
      const effortLabel = element("span", "sr-only");
      text(effortLabel, "思考强度 ");
      config.append(model, effortLabel, effort, fast);
      heading.append(state, name, config, context);
      const control = element("button", "quiet session-pause");
      control.type = "button";
      const error = element("p", "error session-control-error");
      error.hidden = true;
      error.setAttribute("role", "alert");
      const setPaused = LoomCallQueue.bindSessionControl({button: control, session: id, iconOnly: true, api, onUnauthorized,
        reload: queueFeed.reload, reportError(message) { error.hidden = !message; text(error, message); }});
      header.append(heading, control);
      const body = element("div", "activity-card-body");
      body.hidden = true;
      body.id = "activity-card-body-" + (++cardNumber);
      const queue = LoomCallQueue.createCard({id, panelId: "activity-queue-" + cardNumber, element, setText: text,
        refresh: queueFeed.refresh});
      const activityToggle = element("button", "activity-card-section-toggle");
      activityToggle.type = "button";
      activityToggle.setAttribute("aria-controls", body.id);
      activityToggle.setAttribute("aria-expanded", "false");
      const activityName = element("span", "sr-only", "活动记录 ");
      const activityLabel = element("span", "rail-panel-title", "活动记录");
      const preview = element("span", "activity-card-preview");
      const arrow = LoomIcons.create("chevron-down", "activity-card-chevron");
      activityToggle.append(activityLabel, activityName, preview, arrow);
      root.append(header, error, queue.root, activityToggle, body);
      // The overview stream invalidates all expanded transcripts. Per-card HTTP
      // reads leave connections available even with many cards open on a LAN.
      const history = createTranscript({api, renderReply, onUnauthorized, body, sessionId: id});
      const card = {root, state, stateLabel, contextValue, model, effort, effortLabel, fast, queue, setPaused, preview, body, history};
      updateQueue(card, id);
      layout.observe(root, {box: "border-box"});
      bindDisclosure(activityToggle, body, open => {
        root.dataset.expanded = String(open);
        activityName.hidden = open;
        preview.hidden = open;
        if (open && visible) history.show();
        else history.reset();
        fitCard(root);
      });
      return card;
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
      text(card.stateLabel, stateLabel(session.state));
      const effort = session.effort ? session.effort.charAt(0).toUpperCase() + session.effort.slice(1) : "";
      notice(card.model, session.modelLabel || session.model || "");
      notice(card.effort, effort);
      card.effortLabel.hidden = !effort;
      card.fast.hidden = session.fast !== true;
      const used = session.contextPercent;
      text(card.contextValue, Number.isFinite(used) && used >= 0 && used <= 100 ? Math.round(used) + "%" : "—");
      if (session.latestActivity) {
        const line = card.preview.firstElementChild;
        const updated = chatSummaryLine(session.latestActivity, line);
        if (!line) card.preview.replaceChildren(updated);
      } else text(card.preview, "暂无活动记录");
      if (live && !card.body.hidden) card.history.refresh();
    }

    const feed = createEventFeed({
      openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
      onStatus: value => {
        notice(connection, value, true);
        if (value && !cards.size) notice(listNotice, "");
      },
      onFrame(type, payload, reconnecting) {
        if (type === "snapshot") {
          const present = new Set(payload.sessions.map(session => session.id));
          for (const [id, card] of cards) {
            if (present.has(id)) continue;
            card.history.hide();
            layout.unobserve(card.root);
            card.root.remove();
            cards.delete(id);
          }
          const first = !cards.size;
          const sessions = first ? payload.sessions.slice().sort((a, b) => sessionOrder(a.id, b.id)) : payload.sessions;
          for (const session of sessions) updateCard(session, false, first);
          if (reconnecting) for (const card of cards.values()) if (!card.body.hidden) card.history.refresh();
        } else updateCard(payload, true);
        notice(listNotice, cards.size ? "" : "暂无会话。");
      },
    });

    function show() {
      if (visible) return;
      visible = true;
      notice(listNotice, cards.size ? "" : "正在读取会话…", true);
      for (const card of cards.values()) if (!card.body.hidden) card.history.show();
      feed.start();
      queueFeed.show();
    }

    function hide() {
      visible = false;
      feed.stop();
      queueFeed.hide();
      for (const card of cards.values()) card.history.hide();
    }

    function reset() {
      hide();
      queues = undefined;
      queueNotice = "正在读取队列…";
      layout.disconnect();
      cards.clear();
      list.replaceChildren();
      notice(connection, "");
      notice(listNotice, "");
    }

    return {show, hide, reset};
  }

  function bindDisclosure(toggle, body, onChange) {
    function setOpen(open) {
      body.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      onChange(open);
    }
    toggle.addEventListener("click", () => setOpen(body.hidden));
    function keydown(event) {
      if (event.key !== "Escape" || body.hidden || !toggle.getClientRects().length) return;
      event.preventDefault();
      setOpen(false);
      toggle.focus();
    }
    body.addEventListener("keydown", keydown);
    toggle.addEventListener("keydown", keydown);
  }

  const chatStatuses = new Map([
    ["running", ["运行中"]],
    ["completed", ["成功"]],
    ["failed", ["失败"]],
    ["interrupted", ["已中断", "pause"]],
    ["pending", ["等待中", "clock"]],
    ["unknown", ["未知", "circle-question-mark"]],
  ]);

  function chatSummaryLine(item, line) {
    if (!line) {
      line = element("span", "chat-summary-row");
      const icon = element("span", "activity-icon");
      icon.setAttribute("aria-hidden", "true");
      const meta = element("span", "chat-summary-meta");
      meta.append(element("span", "chat-summary-status"));
      line.append(icon, element("span", "chat-summary-title"), meta);
    }
    const [icon, title, meta] = line.children;
    const kind = item.kind === "compaction" ? "context" : typeKinds.get(item.kind) || item.kind;
    setActivityIcon(icon, {kind, tool: item.title});
    text(title, item.title);
    const state = meta.firstElementChild;
    const status = item.status || "unknown";
    if (state.dataset.state !== status) {
      const [name, iconName] = chatStatuses.get(status) || chatStatuses.get("unknown");
      state.dataset.state = status;
      state.classList.toggle("sr-only", status === "completed");
      if (status === "running" || iconName) {
        const alt = element("span", "sr-only");
        text(alt, name);
        state.replaceChildren(alt, status === "running" ? runningIcon() : LoomIcons.create(iconName));
      } else {
        state.textContent = name;
      }
    }
    const duration = state.nextElementSibling;
    if (["completed", "interrupted"].includes(status) && Number.isFinite(item.durationMs)) {
      const label = duration || element("span", "chat-summary-duration");
      text(label, (item.durationMs / 1000) + " 秒");
      if (!duration) meta.append(label);
    } else {
      duration?.remove();
    }
    return line;
  }

  function createTranscript({api, openSummaries, renderReply, onUnauthorized, body, sessionId, onSummary, showToolFooter = true}) {
    let visible = false, ready = false, connection = "", pageRequest, nextBefore, cursor;
    let needsRecentPage = true, retryRecent, recentFailures = 0, readingEarlier = false;
    let preloadAttempted = false, scrollToRecentOnShow = false;
    const rows = new Map();
    const turns = new Map();
    const displayOrder = new WeakMap();
    let latestItem, activeTurn, footerItem;
    const transcript = element("div", "activity-transcript");
    transcript.setAttribute("role", "region");
    transcript.setAttribute("aria-label", (names.get(sessionId) || sessionId || "main") + "的活动记录");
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
    transcript.append(more, message, timeline);
    body.append(connectionNotice, transcript, live);
    const footer = showToolFooter ? element("div", "chat-turn-live") : null;
    if (footer) {
      footer.setAttribute("role", "status");
      footer.setAttribute("aria-label", "本轮工具活动");
      footer.hidden = true;
      body.append(footer);
    }
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    function summary(roll = false) {
      notice(connectionNotice, body.hidden ? "" : connection, true);
      const failed = needsRecentPage && recentFailures > 0 && !pageRequest;
      const fallback = connection || (failed ? "暂时无法读取活动" : ready ? "等待新活动" : "正在连接…");
      onSummary?.(latestItem, fallback, roll, Boolean(connection) || (!failed && !ready));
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
      group.append(messages);
      const turn = {group, messages, prompt, activities: new Map(), firstSeq: Infinity, lastSeq: 0, statusRevision: -1};
      turns.set(id, turn);
      return turn;
    }

    function updateFooter() {
      if (!footer) return;
      let newest;
      for (const turn of turns.values()) {
        if (turn.lastSeq && (!newest || turn.firstSeq > newest.firstSeq)) newest = turn;
      }
      const running = newest?.status === "running" ? newest : undefined;
      let latest;
      if (running) {
        for (const item of running.activities.values()) {
          if (!latest || compareItems(item, latest) > 0) latest = item;
        }
      }
      if (activeTurn === running && footerItem === latest) return;
      const changedActivity = latest && latest.seq !== footerItem?.seq;
      activeTurn = running;
      footerItem = latest;
      footer.hidden = !running;
      if (!running) {
        footer.replaceChildren();
        return;
      }
      const previousLine = footer.firstElementChild;
      const line = chatSummaryLine(latest || {kind: "status", title: "正在运行", status: "running"}, previousLine);
      if (!previousLine) footer.append(line);
      else if (changedActivity && !reducedMotion.matches) {
        for (const cell of line.querySelectorAll(".activity-icon, .chat-summary-title")) {
          cell.animate([{opacity: 0, transform: "translateY(.45em)"}, {opacity: 1, transform: "none"}], {duration: 150});
        }
      }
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
        row = {};
        rows.set(item.seq, row);
      }
      row.revision = item.revision;
      row.item = item;
      if (latestItem?.seq === item.seq && compareItems(item, latestItem) < 0) {
        latestItem = item;
        for (const existing of rows.values()) if (compareItems(existing.item, latestItem) > 0) latestItem = existing.item;
      } else if (!latestItem || compareItems(item, latestItem) >= 0) latestItem = item;
      const request = item.kind === "request";
      const reply = item.kind === "message" && (item.text || ["commentary", "partial_answer", "final_answer"].includes(item.phase));
      if (turn) {
        turn.firstSeq = Math.min(turn.firstSeq, item.beforeSeq ?? item.seq);
        turn.lastSeq = Math.max(turn.lastSeq, item.seq);
        turn.group.dataset.firstSeq = String(turn.firstSeq);
        insertInOrder(timeline, turn.group, {seq: turn.firstSeq});
        if (!request && !reply) {
          turn.activities.set(item.seq, item);
          row.li?.remove();
          return true;
        }
        turn.activities.delete(item.seq);
      }
      const node = row.li ??= element("li");
      node.dataset.seq = String(item.seq);
      node.dataset.kind = item.kind;
      if (turn) {
        node.className = "chat-turn-message message-text";
        node.dataset.side = request ? "incoming" : "outgoing";
        node.dataset.phase = item.phase || "";
        node.hidden = !item.text;
        node.setAttribute("aria-label", request ? "发给 Codex 的消息" : (item.phase === "final_answer" ? "Codex 最终回复" : "Codex 中间回复"));
        if (request && (!item.phase || item.phase === "callRequest") && item.text) {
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
        insertInOrder(timeline, node, item);
        const line = node.firstElementChild;
        if (line?.matches(".chat-summary-row")) chatSummaryLine(item, line);
        else node.replaceChildren(chatSummaryLine(item));
      }
      return true;
    }

    function nearEnd() {
      return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 40;
    }

    // The board index and the activity page arrive independently. Keep the
    // latest row in view as the viewport settles, unless the reader moved away.
    let pinnedTop = null;
    function pinToLatest() {
      transcript.scrollTop = transcript.scrollHeight;
      pinnedTop = transcript.scrollTop;
    }
    const viewportLayout = new ResizeObserver(() => {
      if (transcript.clientHeight && pinnedTop !== null && transcript.scrollTop === pinnedTop)
        pinToLatest();
    });

    function trimHistory() {
      if (rows.size <= liveWindowLimit || readingEarlier || body.querySelector("details[open]")) return;
      for (const group of [...timeline.children]) {
        if (rows.size <= liveWindowLimit) break;
        const turn = turns.get(group.dataset.turnId);
        if (turn) {
          if (turn === activeTurn || group.dataset.turnId === latestItem.turnId ||
              !["completed", "failed", "interrupted"].includes(turn.status)) continue;
          for (const node of group.querySelectorAll("li[data-seq]")) rows.delete(Number(node.dataset.seq));
          for (const seq of turn.activities.keys()) rows.delete(seq);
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
      const atLatest = transcript.scrollTop === pinnedTop || nearEnd();
      const following = (!history || recent) && (body.hidden || (live.hidden && atLatest));
      const top = transcript.getBoundingClientRect().top;
      const candidates = ".chat-turn-message:not([hidden]), li[data-seq]:not(.chat-turn-message)";
      const anchor = !body.hidden && !following &&
        [...timeline.querySelectorAll(candidates)].find(node => {
          const rect = node.getBoundingClientRect();
          return rect.height && rect.bottom > top;
        });
      const anchorTop = anchor && anchor.getBoundingClientRect().top;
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
      more.hidden = nextBefore === null;
      notice(message, rows.size ? "" : (history ? "还没有活动记录。" : "等待新活动。"));
      if (!body.hidden) {
        if (following || (!anchor && history)) pinToLatest();
        else if (anchor) {
          pinnedTop = null;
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
      setLoadingText(more, more.textContent);
    }

    async function loadPage(preloading = false) {
      const recent = needsRecentPage;
      if ((!visible && !preloading) || pageRequest || (!recent && (body.hidden || nextBefore === null))) return;
      clearTimeout(retryRecent);
      const params = new URLSearchParams();
      if (sessionId) params.set("session", sessionId);
      if (recent) params.set("limit", "25");
      else if (nextBefore !== undefined) params.set("before", nextBefore);
      const path = params.size ? "chat-activity?" + params : "chat-activity";
      const request = new AbortController();
      pageRequest = request;
      more.disabled = true;
      if (recent && !rows.size) {
        more.hidden = true;
        notice(message, "正在读取最近的活动…", true);
        summary();
      } else if (!recent) {
        setLoadingText(more, "加载更早的活动", true);
      }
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
          if (visible) feed.start();
          else scrollToRecentOnShow = true;
        }
      } catch (error) {
        if (pageRequest !== request) return;
        if (error.status === 401) {onUnauthorized(); return;}
        notice(message, recent ? "暂时无法读取最近的活动，请重试。" : "暂时无法读取更早的活动，请重试。");
        if (recent) {
          more.hidden = false;
          text(more, "重新加载最近的活动");
          if (visible) retryRecent = setTimeout(loadPage, Math.min(1000 * 2 ** Math.min(recentFailures++, 4), 15000));
        }
      } finally {
        clearTimeout(timeout);
        if (pageRequest === request) {
          pageRequest = undefined;
          more.disabled = false;
          setLoadingText(more, more.textContent);
          if (recent) summary();
        }
      }
    }

    more.addEventListener("click", () => loadPage());
    live.addEventListener("click", () => {
      readingEarlier = false;
      live.hidden = true;
      pinToLatest();
    });
    transcript.addEventListener("scroll", () => {
      if (!transcript.clientHeight) return;
      if (nearEnd()) live.hidden = true;
      if (transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 1) pinnedTop = transcript.scrollTop;
      else if (transcript.scrollTop !== pinnedTop) pinnedTop = null;
    });
    function setConnection(value) {
      if (connection === value) return;
      connection = value;
      summary();
    }
    const feed = openSummaries ? createEventFeed({
      openStream: signal => openSummaries(signal, cursor), types: ["ready", "activity"], onUnauthorized,
      onStatus: setConnection,
      onFrame(type, payload, reconnecting, id) {
        ready = true;
        connection = "";
        if (type === "activity") merge([payload]);
        else {
          summary();
        }
        if (id) cursor = id;
      },
    }) : createCardFeed({
      api, sessionId, getCursor: () => cursor, onUnauthorized, onStatus: setConnection,
      update(batch) {
        ready = true;
        if (batch.items.length) merge(batch.items);
        cursor = batch.cursor;
      },
    });

    function disclosure(open) {
      if (open) pinToLatest();
      else {
        if (!needsRecentPage) cancelPage();
        live.hidden = true;
      }
      summary();
    }
    function preload() {
      if (visible || !needsRecentPage || preloadAttempted) return;
      preloadAttempted = true;
      return loadPage(true);
    }
    function show() {
      if (visible) return;
      visible = true;
      viewportLayout.observe(transcript);
      if (scrollToRecentOnShow) {
        pinToLatest();
        scrollToRecentOnShow = false;
      }
      summary();
      if (needsRecentPage) loadPage();
      else feed.start();
    }
    function hide() {
      visible = false;
      viewportLayout.disconnect();
      preloadAttempted = false;
      feed.stop();
      cancelPage();
    }
    function reset() {
      hide();
      pinnedTop = null;
      needsRecentPage = true;
      scrollToRecentOnShow = false;
      readingEarlier = false;
      recentFailures = 0;
      ready = false;
      nextBefore = undefined;
      cursor = undefined;
      latestItem = activeTurn = footerItem = undefined;
      rows.clear();
      turns.clear();
      timeline.replaceChildren();
      if (footer) {
        footer.replaceChildren();
        footer.hidden = true;
      }
      more.hidden = false;
      text(more, "加载更早的活动");
      notice(message, "");
      connection = "";
      live.hidden = true;
      summary();
    }
    return {show, hide, reset, disclosure, preload, setSession(id) {
      reset();
      sessionId = id;
      transcript.setAttribute("aria-label", (names.get(id) || id) + "的活动记录");
    }, refresh: () => feed.refresh?.()};
  }

  function createCardFeed({api, sessionId, getCursor, onUnauthorized, onStatus, update}) {
    let active = false, request, timer, changed = false;
    function schedule(delay) {
      clearTimeout(timer);
      if (active) timer = setTimeout(read, delay);
    }
    async function read() {
      if (!active || request) return;
      const current = new AbortController();
      request = current;
      changed = false;
      const timeout = setTimeout(() => current.abort(), 15000);
      let nextRead = 7000;
      try {
        const params = new URLSearchParams({session: sessionId, after: getCursor()});
        const batch = await api("chat-activity?" + params, {signal: current.signal});
        if (current !== request) return;
        update(batch);
        onStatus("");
        if (batch.more) nextRead = 0;
      } catch (error) {
        if (current !== request) return;
        if (error.status === 401) {stop(); onUnauthorized(); return;}
        onStatus("实时连接已中断，正在重连…");
      } finally {
        clearTimeout(timeout);
        if (current === request) {
          request = undefined;
          schedule(changed ? 0 : nextRead);
        }
      }
    }
    function stop() {
      active = false;
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    return {
      start() {active = true; read();},
      stop,
      refresh() {
        if (!active) return;
        if (request) changed = true;
        else schedule(0);
      },
    };
  }

  function bindPhoneSessionSwipes(target, {drag, release, cancel}) {
    let swipe;
    function abandon() {
      const active = swipe?.horizontal;
      swipe = undefined;
      if (active) cancel();
    }
    function nativeGesture(origin) {
      if (origin.closest("a[href], button, input, label, select, textarea, summary, audio, video, [role=slider], [draggable=true]") ||
          origin.isContentEditable) return true;
      for (let node = origin; node && target.contains(node); node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return true;
      }
      return false;
    }
    // A second finger can start outside the drawer. Give that gesture back to the browser.
    document.addEventListener("touchstart", event => {
      abandon();
      const origin = event.target;
      if (event.touches.length !== 1 || !(origin instanceof Element) || !target.contains(origin) ||
          target.closest("[hidden], [inert]") || window.getSelection()?.isCollapsed === false) return;
      const finger = event.touches[0], viewport = window.visualViewport;
      if ((viewport && viewport.scale > 1.01) || finger.clientX < 26 ||
          finger.clientX > document.documentElement.clientWidth - 26 || nativeGesture(origin)) return;
      swipe = {id: finger.identifier, x: finger.clientX, y: finger.clientY, time: event.timeStamp,
        horizontal: false, samples: [{dx: 0, time: event.timeStamp}]};
    }, {capture: true, passive: true});
    target.addEventListener("touchmove", event => {
      if (!swipe) return;
      const finger = event.touches[0];
      if (event.touches.length !== 1 || finger.identifier !== swipe.id || target.closest("[hidden], [inert]") ||
          window.getSelection()?.isCollapsed === false) { abandon(); return; }
      const dx = finger.clientX - swipe.x, dy = Math.abs(finger.clientY - swipe.y);
      if (!swipe.horizontal) {
        if (Math.max(Math.abs(dx), dy) < 10) return;
        if (Math.abs(dx) < dy * 1.5 || event.timeStamp - swipe.time > 450) { abandon(); return; }
        swipe.horizontal = true;
      }
      if (event.cancelable) event.preventDefault();
      swipe.samples.push({dx, time: event.timeStamp});
      while (event.timeStamp - swipe.samples[0].time > 120) swipe.samples.shift();
      drag(dx);
    }, {passive: false});
    target.addEventListener("touchend", event => {
      const start = swipe;
      const finger = event.changedTouches[0];
      if (!start?.horizontal || event.touches.length || finger?.identifier !== start.id ||
          target.closest("[hidden], [inert]") || window.getSelection()?.isCollapsed === false) { abandon(); return; }
      const dx = finger.clientX - start.x, dy = finger.clientY - start.y;
      const threshold = Math.min(120, target.clientWidth * .25);
      const sample = start.samples.find(point => event.timeStamp - point.time <= 120);
      const velocity = sample ? (dx - sample.dx) / Math.max(16, event.timeStamp - sample.time) : 0;
      const flick = Math.abs(dx) >= 26 && Math.sign(dx) * velocity >= .6;
      swipe = undefined;
      drag(dx);
      release(Math.abs(dx) >= Math.abs(dy) * 1.5 && (Math.abs(dx) >= threshold || flick));
    }, {passive: true});
    target.addEventListener("touchcancel", abandon, {passive: true});
    target.addEventListener("contextmenu", abandon);
    document.addEventListener("visibilitychange", () => { if (document.hidden) abandon(); });
    return abandon;
  }

  function bindPhoneDrawer({drawer, toggle, content, messages}, panel, setPanelOpen) {
    let expanded = false, panelOpen = false, closing = false, height = 0, maximum = 0, drag, skipClick = false;

    function present(open) {
      if (panelOpen === open) return;
      panelOpen = open;
      drawer.toggleAttribute("data-panel-open", open);
      setPanelOpen(open);
    }

    function updateLabel() {
      if (height > 0) toggle.setAttribute("aria-label", "收起" + phoneViewLabels[drawer.dataset.view]);
      else toggle.removeAttribute("aria-label");
    }
    function paint(value) {
      height = Math.max(0, Math.min(maximum, value));
      drawer.style.setProperty("--phone-activity-height", height + "px");
      content.inert = !height;
      toggle.setAttribute("aria-expanded", String(height > 0));
      updateLabel();
      if (content.contains(panel) && height) {
        // A new drag can reopen the drawer before its closing transition ends.
        if (closing) {closing = false; present(false);}
        present(true);
      }
    }

    // Gesture distance starts at the height of the collapsed summary. When
    // expanded, the transcript also occupies that first row under the grip.
    function drawerTravel() {
      return Math.max(0, drawer.getBoundingClientRect().height - parseFloat(getComputedStyle(drawer).minHeight));
    }

    function measure() {
      if (drawer.hidden || !content.contains(panel)) return;
      const travel = drawerTravel();
      // The two rows share a fixed amount of space, regardless of the grip's
      // current position. Leave messages visible even with the keyboard open.
      const room = messages.getBoundingClientRect().height + travel;
      const viewport = window.visualViewport;
      const visibleHeight = viewport && Math.abs(viewport.scale - 1) < .01 ? viewport.height : window.innerHeight;
      const limit = Math.floor(Math.min(room * .66, visibleHeight * .55));
      if (maximum !== limit) {
        maximum = limit;
        paint(drag ? height : expanded ? maximum : 0);
      }
      // Keep the rows painted as the drawer slides shut. The observer also
      // handles an immediate close when the user prefers reduced motion.
      if (!height && travel < 1) present(false);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(messages);
    observer.observe(drawer);
    window.visualViewport?.addEventListener("resize", measure);

    function settle(open) {
      expanded = open;
      if (!open && panelOpen) closing = true;
      paint(open ? maximum : 0);
    }
    function endDrag() {
      if (!drag) return;
      const {id, moved} = drag;
      drag = undefined;
      if (moved) skipClick = true;
      delete drawer.dataset.dragging;
      if (toggle.hasPointerCapture(id)) toggle.releasePointerCapture(id);
    }
    function start(event) {
      if (!event.isPrimary || event.button !== 0 || drawer.hidden) return;
      // A tap can otherwise transfer focus after touchend and dismiss the
      // keyboard while the drawer is settling above the draft.
      if (document.activeElement?.matches("textarea")) event.preventDefault();
      measure();
      skipClick = false;
      drag = {id: event.pointerId, y: event.clientY, start: drawerTravel(), moved: false};
      toggle.setPointerCapture(event.pointerId);
    }
    function move(event) {
      if (drag?.id !== event.pointerId) return;
      const delta = drag.y - event.clientY;
      if (!drag.moved && Math.abs(delta) < 5) return;
      drag.moved = true;
      drawer.dataset.dragging = "true";
      paint(drag.start + delta);
    }
    function release(event) {
      if (drag?.id !== event.pointerId) return;
      move(event);
      const delta = drag.y - event.clientY;
      const threshold = Math.min(maximum * .35, 56);
      const open = drag.moved && Math.abs(delta) >= threshold ? delta > 0 : expanded;
      endDrag();
      settle(open);
    }
    function cancel(event) {
      if (drag?.id !== event.pointerId) return;
      endDrag();
      settle(expanded);
    }
    toggle.addEventListener("pointerdown", start);
    toggle.addEventListener("pointermove", move);
    toggle.addEventListener("pointerup", release);
    toggle.addEventListener("pointercancel", cancel);
    toggle.addEventListener("lostpointercapture", cancel);
    toggle.addEventListener("click", event => {
      if (drawer.hidden) return;
      if (skipClick && event.detail) {skipClick = false; return;}
      measure();
      settle(!expanded);
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !height || drawer.hidden ||
          document.querySelector("dialog:modal")) return;
      event.preventDefault();
      endDrag();
      settle(false);
      toggle.focus({preventScroll: true});
    });

    return {
      get open() {return height > 0;},
      updateLabel,
      collapse() {
        endDrag();
        settle(false);
        if (drawer.hidden || !content.contains(panel)) present(false);
      },
    };
  }

  function createPhoneSessionPager({content, mainPanel, api, renderReply, onUnauthorized}) {
    const name = content.querySelector("#phoneActivitySessionName");
    if (!name) return;
    const [currentName, incomingName] = content.querySelectorAll(".phone-activity-name-slot");
    const previous = content.querySelector("#phoneActivityPrevious");
    const next = content.querySelector("#phoneActivityNext");
    const listNotice = content.querySelector("#phoneActivitySessionsNotice");
    const track = content.querySelector(".phone-activity-track");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let baseId = "main";
    const panels = new Map([[baseId, {body: mainPanel}]]);
    let ids = [baseId], selected = baseId, open = false, visible = false;
    let listRequest, timer, preview, motion, nameMotion, dragOrigin, lastDrag = 0, offset = 0;

    function label(slot, id) {
      slot.dataset.session = id;
      text(slot.firstElementChild, id);
    }

    function paint() {
      const index = ids.indexOf(selected);
      text(name, selected);
      label(currentName, selected);
      previous.disabled = index <= 0;
      next.disabled = index < 0 || index >= ids.length - 1;
    }

    function panelFor(id) {
      let view = panels.get(id);
      if (!view) {
        const body = element("div", "chat-activity-panel phone-session-panel");
        body.hidden = true;
        body.dataset.session = id;
        track.append(body);
        view = {body, history: createTranscript({api, renderReply, onUnauthorized, body, sessionId: id})};
        panels.set(id, view);
      }
      return view;
    }

    function warmNeighbors() {
      if (!visible || !open) return;
      const index = ids.indexOf(selected);
      for (const id of [ids[index - 1], ids[index + 1]]) {
        if (id && id !== preview?.id) panelFor(id).history?.preload();
      }
    }

    function hidePanel(id) {
      const {body, history} = panels.get(id);
      history?.hide();
      body.hidden = true;
      body.inert = false;
      body.style.removeProperty("left");
    }
    function clearPreview() {
      preview = undefined;
      incomingName.hidden = true;
      delete incomingName.dataset.session;
    }
    function stage(direction) {
      const id = ids[ids.indexOf(selected) + direction];
      if (preview && preview.id !== id) {
        hidePanel(preview.id);
        clearPreview();
      }
      if (!id || preview) return;
      const {body, history} = panelFor(id);
      body.style.left = direction * 100 + "%";
      body.inert = true;
      body.hidden = false;
      history?.show();
      preview = {id, direction};
      label(incomingName, id);
      incomingName.style.order = String(direction);
      incomingName.hidden = false;
    }

    const translate = fraction => "translateX(" + fraction * 100 + "%)";
    const nameWidth = fraction => Math.abs(fraction) * 100 + "%";
    function position(fraction) {
      offset = fraction;
      track.style.transform = fraction ? translate(fraction) : "";
      incomingName.style.width = nameWidth(fraction);
    }
    function stopMotion() {
      if (!motion) return;
      motion.onfinish = null;
      motion.cancel();
      nameMotion.cancel();
      motion = undefined;
      nameMotion = undefined;
    }
    function finish(commit) {
      stopMotion();
      dragOrigin = undefined;
      if (preview) {
        if (commit) {
          hidePanel(selected);
          selected = preview.id;
          const {body} = panels.get(selected);
          body.style.removeProperty("left");
          body.inert = false;
        } else hidePanel(preview.id);
        clearPreview();
      }
      position(0);
      paint();
    }
    function settle(commit) {
      dragOrigin = undefined;
      if (!preview) return;
      const end = commit ? -preview.direction : 0;
      const distance = Math.abs(end - offset);
      if (reducedMotion.matches || distance < .002) {
        finish(commit);
        warmNeighbors();
        return;
      }
      const timing = {duration: 120 + Math.round(140 * distance), easing: "cubic-bezier(.2,.7,.25,1)", fill: "both"};
      motion = track.animate([{transform: translate(offset)}, {transform: translate(end)}], timing);
      // Share the space between the arrows in the same proportion as the visible pages.
      nameMotion = incomingName.animate([{width: nameWidth(offset)}, {width: nameWidth(end)}], timing);
      motion.onfinish = () => {finish(commit); warmNeighbors();};
    }
    function drag(dx) {
      const width = track.clientWidth;
      if (!open || !visible || !width) return;
      if (dragOrigin === undefined) {
        if (motion) {
          // Pick up the moving pages exactly where a new finger catches them.
          const transform = getComputedStyle(track).transform;
          const fraction = transform === "none" ? offset : new DOMMatrixReadOnly(transform).m41 / width;
          stopMotion();
          position(fraction);
        }
        dragOrigin = offset;
      }
      lastDrag = dx;
      const fraction = Math.max(-1, Math.min(1, dragOrigin + dx / width));
      if (fraction) stage(fraction < 0 ? 1 : -1);
      position(preview ? fraction : 0);
    }
    function change(direction) {
      if (!open || !visible || motion || dragOrigin !== undefined) return;
      stage(direction);
      settle(true);
    }

    previous.addEventListener("click", () => change(-1));
    next.addEventListener("click", () => change(1));
    for (const button of [previous, next]) button.addEventListener("pointerdown", event => {
      if (document.activeElement?.matches("textarea")) event.preventDefault();
    });
    const cancelSwipe = bindPhoneSessionSwipes(content.querySelector(".phone-activity-view") || content, {
      drag,
      release(commit) {
        const advance = commit ? offset * lastDrag > 0 : !!dragOrigin && Math.abs(offset) > .5;
        settle(advance);
      },
      cancel() {if (dragOrigin !== undefined) settle(false);},
    });

    function stopList() {
      clearTimeout(timer);
      listRequest?.abort();
      listRequest = undefined;
    }
    async function readList() {
      if (!open || !visible || listRequest) return;
      const request = new AbortController();
      listRequest = request;
      const timeout = setTimeout(() => request.abort(), 15000);
      let interval = 30000;
      try {
        const data = await api("sessions", {signal: request.signal});
        if (request !== listRequest) return;
        ids = [baseId, ...data.sessions.filter(id => id !== baseId)];
        if (!ids.includes(selected) || (preview && preview.id !== ids[ids.indexOf(selected) + preview.direction])) {
          cancelSwipe();
          finish(false);
          if (!ids.includes(selected)) {
            hidePanel(selected);
            selected = baseId;
            mainPanel.hidden = false;
          }
        }
        listNotice.hidden = true;
        paint();
        warmNeighbors();
      } catch (error) {
        if (request !== listRequest) return;
        if (error.status === 401) {onUnauthorized(); return;}
        text(listNotice, "暂时无法更新会话列表，正在重试…");
        listNotice.hidden = false;
        interval = 5000;
      } finally {
        clearTimeout(timeout);
        if (request === listRequest) {
          listRequest = undefined;
          if (open && visible) timer = setTimeout(readList, interval);
        }
      }
    }

    function setOpen(value) {
      if (open === value) return;
      open = value;
      if (open) {paint(); readList(); return;}
      stopList();
      cancelSwipe();
      finish(false);
      for (const [id, view] of panels) {
        if (id === baseId) continue;
        view.history.hide();
        view.body.remove();
        panels.delete(id);
      }
      selected = baseId;
      ids = [baseId];
      listNotice.hidden = true;
      paint();
    }

    return {setOpen, setSession(id) {
      setOpen(false);
      panels.delete(baseId);
      baseId = selected = id;
      panels.set(id, {body: mainPanel});
      ids = [id];
      paint();
    }, setVisible(value) {
      if (visible === value) return;
      visible = value;
      if (visible && open) {readList(); panels.get(selected).history?.show(); warmNeighbors();}
      else {
        stopList();
        cancelSwipe();
        finish(false);
        for (const view of panels.values()) view.history?.hide();
      }
    }};
  }

  function createRollingSummary() {
    const current = element("span", "chat-activity-current");
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let presented, presentedSeq;
    return {
      element: current,
      update(latestItem, fallback, roll, loading) {
        const value = latestItem || fallback;
        if (presented === value) return;
        const seq = latestItem?.seq;
        const line = current.querySelector(":scope > .chat-summary-row");
        if (!latestItem) setLoadingText(current, fallback, loading);
        else if (!line) current.replaceChildren(chatSummaryLine(latestItem));
        else if (roll && seq !== presentedSeq && !reducedMotion.matches) {
          // Only the type and title roll. The status stays mounted across activities.
          line.querySelector(".chat-activity-outgoing")?.remove();
          const [icon, title] = line.children;
          const outgoing = element("span", "chat-activity-outgoing");
          outgoing.setAttribute("aria-hidden", "true");
          outgoing.append(icon.cloneNode(true), title.cloneNode(true));
          line.append(outgoing);
          chatSummaryLine(latestItem, line);
          const timing = {duration: 210, easing: "ease-out"};
          outgoing.animate([{transform: "translateY(0)", opacity: 1}, {transform: "translateY(-100%)", opacity: 0}], timing)
            .finished.then(() => outgoing.remove(), () => outgoing.remove());
          for (const cell of [icon, title]) {
            cell.animate([{transform: "translateY(100%)", opacity: 0}, {transform: "translateY(0)", opacity: 1}], timing);
          }
        } else chatSummaryLine(latestItem, line);
        presented = value;
        presentedSeq = seq;
      },
    };
  }

  const phoneViewLabels = {activity:"活动记录", queue:"调用队列", business:"业务组件", artifacts:"制品"};

  function createPhoneArtifacts(panel, api, openArtifact, onUnauthorized) {
    const list = panel.querySelector("ul"), notice = panel.querySelector("[role=status]");
    const dateFormat = new Intl.DateTimeFormat("zh-CN", {year:"numeric", month:"2-digit", day:"2-digit"});
    let owner, visible = false, pending, timer;
    function status(value) {
      text(notice, value);
      notice.hidden = !value;
    }
    function stop() {
      clearTimeout(timer);
      pending?.abort();
      pending = null;
    }
    function render(rows) {
      const key = JSON.stringify(rows.map(row => row.id));
      if (list.dataset.items === key) return;
      list.dataset.items = key;
      list.replaceChildren(...rows.map(row => {
        const li = element("li"), button = element("button");
        button.type = "button";
        button.setAttribute("aria-haspopup","dialog");
        const date = element("time", "", dateFormat.format(new Date(row.createdAt)));
        date.dateTime = row.createdAt;
        date.setAttribute("aria-label", "更新日期 " + date.textContent);
        button.append(element("span", "artifact-title", row.title), date);
        button.addEventListener("click", () => openArtifact(row, button));
        li.append(button);
        return li;
      }));
    }
    async function read() {
      const request = pending = new AbortController();
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const data = await api("artifacts?session=" + encodeURIComponent(owner), {signal:request.signal});
        if (request !== pending) return;
        render(data.artifacts);
        status(data.artifacts.length ? "" : "这个会话还没有交付制品。");
      } catch (error) {
        if (request !== pending) return;
        if (error.status === 401) { onUnauthorized(); return; }
        status("暂时无法读取制品，正在重试。");
      } finally {
        clearTimeout(timeout);
        if (pending === request) {
          pending = null;
          timer = setTimeout(read, 8000);
        }
      }
    }
    return {sync(chat, show) {
      if (owner === chat && visible === show) return;
      stop();
      if (owner !== chat) {
        owner = chat;
        render([]);
        list.scrollTop = 0;
        status(chat ? "正在读取制品…" : "");
      }
      visible = show;
      if (chat && show) read();
    }};
  }

  function createChat({api, openSummaries, renderReply, onUnauthorized, toggle, label, body, phone, expanded = !body.hidden, onToggle}) {
    const rail = body.parentElement;
    const afterPanel = body.nextElementSibling;
    const summary = createRollingSummary();
    let phoneMode = false, desktopExpanded = expanded;
    body.hidden = !desktopExpanded;
    toggle.setAttribute("aria-expanded", String(desktopExpanded));
    let chatVisible = false, phonePanelOpen = false, activityOpened = false, phoneView = "activity";
    let currentChat = "main";
    const artifactPanel = phone?.content.querySelector("#phoneArtifactsPanel");
    const artifacts = artifactPanel && createPhoneArtifacts(artifactPanel, api, phone.openArtifact, onUnauthorized);
    function syncArtifacts() {
      const owner = phoneMode && phonePanelOpen && phoneView === "artifacts" ? currentChat : null;
      artifacts?.sync(owner, Boolean(owner && chatVisible));
    }

    function onSummary(latestItem, fallback, roll, loading) {
      const target = phoneMode ? phone.label : label;
      if (summary.element.parentElement !== target) target.replaceChildren(summary.element);
      summary.update(latestItem, fallback, body.hidden && roll, loading);
      const expanded = phoneMode ? desktopExpanded : !body.hidden;
      toggle.setAttribute("aria-expanded", String(expanded));
      if (!expanded) toggle.removeAttribute("aria-label");
      else toggle.setAttribute("aria-label", "收起活动记录");
    }

    const transcript = createTranscript({api, openSummaries, renderReply, onUnauthorized, body, onSummary});
    bindDisclosure(toggle, body, open => {
      desktopExpanded = open;
      onToggle?.(open);
      transcript.disclosure(open);
    });

    function setPanelOpen(open) {
      body.hidden = !open;
      transcript.disclosure(open);
    }

    const pager = phone && createPhoneSessionPager({content: phone.content, mainPanel: body, api, renderReply, onUnauthorized});
    function syncPhonePanel() {
      const activity = phoneView === "activity";
      syncArtifacts();
      pager?.setVisible(chatVisible && phoneMode && activity);
      phone.onBusinessToggle(phoneMode && phonePanelOpen && phoneView === "business");
      phone.onQueueToggle?.(chatVisible && phoneMode && phonePanelOpen && phoneView === "queue");
      if (phoneMode && phonePanelOpen && activity && !activityOpened) {
        activityOpened = true;
        pager?.setOpen(true);
        setPanelOpen(true);
      } else if (!phonePanelOpen && activityOpened) {
        activityOpened = false;
        pager?.setOpen(false);
        if (phoneMode) setPanelOpen(false);
      }
    }
    function selectPhoneView(view) {
      if (!phone || phoneView === view) return;
      phoneView = view;
      const activity = view === "activity";
      phone.drawer.dataset.view = view;
      phone.activityTab.setAttribute("aria-pressed", String(activity));
      phone.businessTab.setAttribute("aria-pressed", String(view === "business"));
      phone.queueTab?.setAttribute("aria-pressed", String(view === "queue"));
      phone.artifactsTab?.setAttribute("aria-pressed", String(view === "artifacts"));
      if (artifactPanel) artifactPanel.hidden = view !== "artifacts";
      phone.content.setAttribute("aria-label", phoneViewLabels[view]);
      phone.content.querySelector("#phoneActivityView").hidden = !activity;
      phone.content.querySelector("#phoneBusinessPanel").hidden = view !== "business";
      const queuePanel = phone.content.querySelector("#phoneQueuePanel");
      if (queuePanel) queuePanel.hidden = view !== "queue";
      drawer.updateLabel();
    }
    const drawer = phone && bindPhoneDrawer(phone, body, open => {
      phonePanelOpen = open;
      if (!open) selectPhoneView("activity");
      syncPhonePanel();
    });
    for (const [view, tab] of Object.entries({activity:phone?.activityTab, queue:phone?.queueTab, business:phone?.businessTab, artifacts:phone?.artifactsTab})) {
      if (!tab) continue;
      tab.addEventListener("pointerdown", event => {
        if (document.activeElement?.matches("textarea")) event.preventDefault();
      });
      tab.addEventListener("click", () => {
        if (!phonePanelOpen) return;
        selectPhoneView(view);
        syncPhonePanel();
      });
    }
    const viewport = body.querySelector(".activity-transcript");
    let phoneTop = 0, phoneAtEnd = true;
    viewport.addEventListener("scroll", () => {
      if (phoneMode && !body.hidden && viewport.clientHeight) {
        phoneTop = viewport.scrollTop;
        phoneAtEnd = viewport.scrollHeight - viewport.clientHeight - phoneTop < 40;
      }
    });

    function setPhoneMode(enabled) {
      if (!phone || phoneMode === enabled) return;
      const target = enabled ? phone.toggle : toggle;
      const activeElement = document.activeElement;
      const focus = body.contains(activeElement) || (!enabled && phone.drawer.contains(activeElement)) ||
        activeElement === (enabled ? toggle : phone.toggle);
      const stayingOpen = !enabled && drawer.open && activityOpened && desktopExpanded;
      if (enabled) {desktopExpanded = !body.hidden; phoneAtEnd = true;}
      phoneMode = enabled;
      // Move the already-live transcript and its newest row. History, details,
      // pending requests and the stream cursor all belong to this one instance.
      const destination = enabled ? phone.label : label;
      (enabled ? label : phone.label).replaceChildren();
      destination.replaceChildren(summary.element);
      if (enabled) (phone.content.querySelector(".phone-activity-track") || phone.content).append(body);
      else rail.insertBefore(body, afterPanel);
      drawer.collapse();
      // On a wide breakpoint the phone drawer is already display:none.
      if (stayingOpen) {
        body.hidden = false;
        viewport.scrollTop = phoneAtEnd ? viewport.scrollHeight : phoneTop;
      }
      else setPanelOpen(!enabled && desktopExpanded);
      if (focus && target.getClientRects().length) target.focus({preventScroll: true});
    }

    return {
      setPhoneMode, setSession(id) {
        currentChat = id;
        syncArtifacts();
        transcript.setSession(id);
        pager?.setSession(id);
        if (phoneMode && phonePanelOpen && phoneView === "activity") {
          pager?.setOpen(true);
          setPanelOpen(true);
        }
        if (chatVisible) transcript.show();
      }, show() {chatVisible = true; transcript.show(); if (phone) syncPhonePanel();},
      hide({keepDrawer = false} = {}) {
        chatVisible = false;
        syncArtifacts();
        pager?.setVisible(false);
        if (!keepDrawer && phoneMode) drawer.collapse();
        transcript.hide();
      },
      reset() {
        chatVisible = false;
        artifacts?.sync(null, false);
        pager?.setVisible(false);
        pager?.setOpen(false);
        if (phoneMode) drawer.collapse();
        selectPhoneView("activity");
        body.hidden = phoneMode || !desktopExpanded;
        transcript.reset();
      },
    };
  }

  return {create, createChat, createEventFeed, createRollingSummary, createTranscript, stateLabel};
})();
