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

  function activityGlyph(item) {
    let kind = item.kind === "compaction" ? "context" : typeKinds.get(item.kind) || item.kind;
    if (!glyphs.has(kind)) {
      if (item.role === "request" || item.role === "response") kind = item.role;
      else if (["error", "failed"].includes(item.status)) kind = "error";
      else kind = typeKinds.get(item.type) || "status";
    }
    const tool = item.tool ?? item.title;
    if (kind === "tool" && typeof tool === "string") {
      const operation = tool.replace(/^(?:functions\.|tools\.)/, "");
      kind = toolKinds.get(operation) || kind;
    }
    const [label, iconName] = glyphs.get(kind);
    return {kind, label, iconName};
  }

  function setActivityIcon(node, item) {
    const {kind, label, iconName} = activityGlyph(item);
    if (node.dataset.icon === kind) return;
    node.dataset.icon = kind;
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
  async function readEventStream(response, types, onEvent, onHeartbeat) {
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
          } else if (line.startsWith(":")) onHeartbeat?.();
          else if (line.startsWith("event:")) type = line.slice(6).trim();
          else if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  function createEventFeed({openStream, types, onUnauthorized, onStatus, onFrame, onHeartbeat}) {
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
        }, onHeartbeat);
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

  function createTabButtons({hosts, nameOf, openActivity, onUnauthorized, isWorking = () => false, latestActivity, idleLabel = "空闲"}) {
    let activityCursor;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const labelMeasure = document.createElement('canvas').getContext('2d');
    const indicators = new Map();
    const rollDuration = 320;
    const waiting = {iconName:'clock', label:'等待活动'};
    function indicator(id) {
      if (!indicators.has(id)) indicators.set(id, {queue:[], step:0, linger:0});
      return indicators.get(id);
    }
    function targets(id) {
      return hosts().flatMap(host => [...host.children]).filter(button => button.dataset.id === id);
    }
    function paintIcon(button, glyph, roll, fallback) {
      const slot = button.firstElementChild;
      const name = glyph?.iconName ?? fallback, oldName = slot.dataset.icon;
      if (!roll && oldName === name) return;
      const previous = slot.lastElementChild?.lastElementChild;
      slot.dataset.icon = name;
      const reel = document.createElement('span');
      reel.className = 'bc-chat-reel';
      const icon = glyph ? LoomIcons.create(name) : document.createElement('span');
      if (name === 'idle') icon.className = 'bc-chat-idle';
      const moving = previous && oldName !== 'unknown' && name !== 'unknown' && !reducedMotion.matches && slot.checkVisibility();
      if (moving) reel.append(previous);
      reel.append(icon);
      slot.replaceChildren(reel);
      if (moving) {
        const animation = reel.animate([{transform:'translateY(0)'}, {transform:'translateY(-50%)'}],
          {duration:rollDuration, easing:'cubic-bezier(.35,0,.2,1)', id:'chat-activity-roll'});
        animation.onfinish = () => { if (previous.parentNode === reel) previous.remove(); };
      }
    }
    function retire(id, state) {
      if (state.step || state.linger || isWorking(id) !== false) return;
      state.linger = setTimeout(() => {
        state.linger = 0;
        if (isWorking(id) !== false) return;
        indicators.delete(id);
        for (const button of targets(id)) setStatus(button);
      }, 1000);
    }
    function setStatus(button, roll = false) {
      const id = button.dataset.id, working = isWorking(id);
      const state = working ? indicator(id) : indicators.get(id);
      if (working) {
        clearTimeout(state.linger);
        state.linger = 0;
        const item = latestActivity(id);
        state.baseline = item ? activityGlyph(item) : waiting;
      } else if (state) retire(id, state);
      const glyph = state?.glyph ?? state?.baseline;
      const idle = working === false;
      const description = glyph ? (working ? '工作中，' : '') + glyph.label : (idle ? idleLabel : '正在同步会话状态');
      button.setAttribute('aria-description', description);
      paintIcon(button, glyph, roll, idle ? 'idle' : 'unknown');
    }
    function play(id, state) {
      const buttons = targets(id);
      state.glyph = state.queue.shift();
      const roll = buttons.length > 0 && !reducedMotion.matches;
      if (roll) state.step = setTimeout(() => {
        state.step = 0;
        if (state.queue.length) play(id, state);
        else retire(id, state);
      }, rollDuration);
      else if (state.queue.length) state.glyph = state.queue.splice(0).at(-1);
      for (const button of buttons) setStatus(button, roll);
      retire(id, state);
    }
    const activity = createEventFeed({
      openStream:signal => openActivity(signal, activityCursor), types:['ready','pulse'], onUnauthorized, onStatus() {},
      onFrame(type, item, reconnected, cursor) {
        activityCursor = cursor;
        if (type !== 'pulse') return;
        const state = indicator(item.id);
        clearTimeout(state.linger);
        state.linger = 0;
        state.queue.push(activityGlyph(item));
        if (!state.step) play(item.id, state);
      },
    });

    function render(host, ids, current) {
      const focus = host.contains(document.activeElement) ? document.activeElement : null;
      const previous = new Map([...host.children].map(button => [button.dataset.id, button]));
      const style = getComputedStyle(host);
      // Measure at a larger size to avoid rounding each glyph to a whole UI pixel.
      const measureSize = 128;
      labelMeasure.font = style.fontStyle + ' ' + style.fontWeight + ' ' + measureSize + 'px ' + style.fontFamily;
      let next = host.firstElementChild;
      for (const id of ids) {
        const button = previous.get(id) || document.createElement('button');
        previous.delete(id);
        button.type = 'button';
        button.dataset.id = id;
        if (!button.firstElementChild) {
          const slot = document.createElement('span');
          slot.className = 'bc-chat-indicator';
          slot.setAttribute('aria-hidden', 'true');
          button.append(slot, document.createElement('span'));
        }
        const label = button.lastElementChild, name = nameOf(id);
        if (label.textContent !== name) label.textContent = name;
        // Flex centers the line box. Shift the visible ink to that same center.
        const metrics = labelMeasure.measureText(name);
        const ink = metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent;
        const line = metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent;
        label.style.translate = '0 ' + ((ink - line) / (2 * measureSize)) + 'em';
        button.setAttribute('aria-pressed', String(id === current));
        setStatus(button);
        if (button !== next) host.insertBefore(button, next);
        next = button.nextElementSibling;
      }
      for (const button of previous.values()) button.remove();
      if (focus?.isConnected && focus !== document.activeElement) focus.focus({preventScroll:true});
    }
    return {
      render, start: activity.start,
      syncStatus() {
        for (const [id, state] of indicators) retire(id, state);
        for (const host of hosts()) for (const button of host.children) setStatus(button);
      },
      stop() {
        activity.stop();
        for (const state of indicators.values()) {
          clearTimeout(state.step);
          clearTimeout(state.linger);
        }
        indicators.clear();
        activityCursor = undefined;
      },
    };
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
      text(name, id);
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
    setActivityIcon(icon, item);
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

  // A terminal Codex snapshot can recover an item between two already
  // persisted items. Its seq stays its storage identity and paging cursor.
  function compareItems(left, right) {
    return (left.beforeSeq ?? left.seq) - (right.beforeSeq ?? right.seq) ||
      Number(left.beforeSeq == null) - Number(right.beforeSeq == null) ||
      (left.snapshotOrder ?? 0) - (right.snapshotOrder ?? 0) || left.seq - right.seq;
  }

  function createTranscript({api, openSummaries, renderReply, onUnauthorized, body, sessionId, onSummary, showToolFooter = true}) {
    let visible = false, ready = false, connection = "", pageRequest, nextBefore, cursor;
    let needsRecentPage = true, retryRecent, recentFailures = 0, readingEarlier = false;
    const rows = new Map();
    const turns = new Map();
    const displayOrder = new WeakMap();
    let latestItem, activeTurn, footerItem;
    const transcript = element("div", "activity-transcript");
    transcript.setAttribute("role", "region");
    transcript.setAttribute("aria-label", (sessionId || "main") + "的活动记录");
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
      // In portrait fallback the transcript's top edge is the screen's right edge.
      const turned = transcript.closest('.board-screen[data-turned]');
      const blockStart = rect => turned ? -rect.right : rect.top;
      const top = blockStart(transcript.getBoundingClientRect());
      const candidates = ".chat-turn-message:not([hidden]), li[data-seq]:not(.chat-turn-message)";
      const anchor = !body.hidden && !following &&
        [...timeline.querySelectorAll(candidates)].find(node => {
          const rect = node.getBoundingClientRect();
          return turned ? rect.width && -rect.left > top : rect.height && rect.bottom > top;
        });
      const anchorTop = anchor && blockStart(anchor.getBoundingClientRect());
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
          transcript.scrollTop += blockStart(anchor.getBoundingClientRect()) - anchorTop;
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

    async function loadPage() {
      const recent = needsRecentPage;
      if (!visible || pageRequest || (!recent && (body.hidden || nextBefore === null))) return;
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
          feed.start();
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
    function show() {
      if (visible) return;
      visible = true;
      viewportLayout.observe(transcript);
      summary();
      if (needsRecentPage) loadPage();
      else feed.start();
    }
    function hide() {
      visible = false;
      viewportLayout.disconnect();
      feed.stop();
      cancelPage();
    }
    function reset() {
      hide();
      pinnedTop = null;
      needsRecentPage = true;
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
    return {show, hide, reset, disclosure, setSession(id) {
      reset();
      sessionId = id;
      transcript.setAttribute("aria-label", id + "的活动记录");
    }, refresh: () => feed.refresh?.()};
  }

  // Board editors with the same owner share a cursor even when all their
  // timelines are folded. Leave HTTP/1.1 connections free for edits and saves.
  function createSummaryFeed({api, openSummaries, onUnauthorized}, recentLimit = 1) {
    const owners = new Map();
    let streams = 0;
    function follow(sessionId) {
      const listeners = new Set();
      let recent = [], cursor, stream, connection = "正在连接…";
      function notify(live) {
        for (const update of listeners) update(recent[0], connection, live, recent);
      }
      function onStatus(message) {
        if (connection === message) return;
        connection = message;
        notify(false);
      }
      function receive(items, live) {
        if (!items.length) return onStatus("");
        connection = "";
        // Keep only display metadata. An event can revise an existing tool
        // or be inserted earlier by a terminal snapshot.
        for (const {seq, revision, beforeSeq, snapshotOrder, kind, title, at, status, durationMs} of items) {
          if (recent.find(row => row.seq === seq)?.revision > revision) continue;
          recent = recent.filter(row => row.seq !== seq);
          recent.push({seq, revision, beforeSeq, snapshotOrder, kind, title, at, status, durationMs});
          recent.sort((a,b) => compareItems(b,a));
          if (recent.length > recentLimit) recent.length = recentLimit;
          if (live) notify(true);
        }
        if (!live) notify(false);
      }
      // The first page and its cursor are read together. Extra owners keep
      // using incremental reads until a streaming slot becomes available.
      const pages = createCardFeed({
        api, sessionId, getCursor: () => cursor, onUnauthorized, onStatus, interval: 1200, initialLimit: recentLimit,
        update(batch) {
          receive(batch.items, Boolean(cursor));
          cursor = batch.cursor;
          if (streams >= 2) return;
          pages.stop();
          streams++;
          stream = createEventFeed({
            openStream: signal => openSummaries(signal, cursor, sessionId),
            types: ["ready", "activity"], onUnauthorized, onStatus,
            onFrame(type, item, reconnecting, id) {
              if (id) cursor = id;
              if (type === "activity") receive([item], true);
            },
          });
          stream.start();
        },
      });
      pages.start();
      return {listeners, attach(update) {
        listeners.add(update);
        update(recent[0], connection, false, recent);
      }, stop() {
        pages.stop();
        if (stream) {stream.stop(); streams--;}
      }};
    }
    return (sessionId, update, visible) => {
      if (visible && !owners.has(sessionId)) owners.set(sessionId, follow(sessionId));
      const owner = owners.get(sessionId);
      if (visible) {
        if (!owner.listeners.has(update)) owner.attach(update);
      } else if (owner?.listeners.delete(update) && !owner.listeners.size) {
        owner.stop();
        owners.delete(sessionId);
      }
    };
  }

  function createCardFeed({api, sessionId, getCursor, onUnauthorized, onStatus, update, interval = 7000, initialLimit = 1}) {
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
      let nextRead = interval;
      try {
        const cursor = getCursor();
        const params = new URLSearchParams({session: sessionId});
        if (cursor) params.set("after", cursor);
        else params.set("limit", String(initialLimit));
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

  function bindActivityDrawer({drawer, toggle, content, frame, messages, composerSlot, composer, onFoldChange, onVoiceHold}, panel, setPanelOpen) {
    // Boards share Chat's grip and gestures, without the extra composer stop.
    const folded = 0, input = 1, tabs = 2;
    const summaryPrefix = toggle.querySelector(".sr-only");
    const swipeDescription = toggle.getAttribute("aria-description");
    let level = input, panelOpen = false, closing = false, height = 0, maximum = 0, drag, skipClick = false;

    function present(open) {
      if (panelOpen === open) return;
      panelOpen = open;
      drawer.toggleAttribute("data-panel-open", open);
      setPanelOpen(open);
    }

    function updateLabel() {
      if (height > 0) toggle.setAttribute("aria-label", "收起" + phoneViewLabels[drawer.dataset.view]);
      else {
        toggle.removeAttribute("aria-label");
        text(summaryPrefix, level === folded ? "展开输入框，" : "展开活动记录，");
      }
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
      const style = getComputedStyle(drawer);
      return Math.max(0, parseFloat(style.height) - parseFloat(style.minHeight));
    }

    function travelLimit(travel) {
      if (frame) {
        // A board lives in a transformed canvas. Use local CSS pixels throughout.
        const style = getComputedStyle(drawer);
        const height = Math.min(frame.clientHeight * .42, parseFloat(style.maxHeight));
        return Math.max(0, Math.floor(height - parseFloat(style.minHeight)));
      }
      // The two rows share a fixed amount of space, regardless of the grip's
      // current position. Leave messages visible even with the keyboard open.
      const room = messages.getBoundingClientRect().height + travel;
      const viewport = window.visualViewport;
      const visibleHeight = viewport && Math.abs(viewport.scale - 1) < .01 ? viewport.height : window.innerHeight;
      return Math.floor(Math.min(room * .66, visibleHeight * .55));
    }

    function measure() {
      if (drawer.hidden || !content.contains(panel) || !drawer.getClientRects().length) return;
      const travel = drawerTravel();
      const limit = travelLimit(travel);
      if (maximum !== limit) {
        maximum = limit;
        paint(drag ? height : level === tabs ? maximum : 0);
      }
      // Keep the rows painted as the drawer slides shut. The observer also
      // handles an immediate close when the user prefers reduced motion.
      if (!height && travel < 1) present(false);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(frame || messages);
    observer.observe(drawer);
    if (!frame) window.visualViewport?.addEventListener("resize", measure);

    function settle(next) {
      level = Math.min(tabs, Math.max(!composerSlot || composerSlot.hidden ? input : folded, next));
      if (level === folded && composer.contains(document.activeElement)) toggle.focus({preventScroll: true});
      if (composerSlot && composerSlot.inert !== (level === folded)) {
        composerSlot.inert = level === folded;
        drawer.toggleAttribute("data-folded", composerSlot.inert);
        toggle.setAttribute("aria-description", composerSlot.inert ? "长按活动条说话，也可以按 Shift 加回车录音。" + swipeDescription : swipeDescription);
        if (composerSlot.inert) toggle.setAttribute("aria-keyshortcuts", "Shift+Enter");
        else toggle.removeAttribute("aria-keyshortcuts");
        onFoldChange();
      }
      composerSlot?.style.removeProperty("max-height");
      if (level !== tabs && panelOpen) closing = true;
      paint(level === tabs ? maximum : 0);
    }
    function endDrag() {
      if (!drag) return;
      const {id, moved} = drag;
      clearTimeout(drag.holdTimer);
      if (moved || drag.held) skipClick = true;
      drag = undefined;
      delete drawer.dataset.dragging;
      if (toggle.hasPointerCapture(id)) toggle.releasePointerCapture(id);
    }
    function start(event) {
      if (drag || !event.isPrimary || event.button !== 0 || drawer.hidden) return;
      // A tap can otherwise transfer focus after touchend and dismiss the
      // keyboard while the drawer is settling above the draft.
      if (document.activeElement?.matches("textarea")) event.preventDefault();
      measure();
      skipClick = false;
      // In a clockwise landscape layout, dragging up moves towards screen right.
      const turned = frame?.hasAttribute("data-turned");
      drag = {id: event.pointerId, x: event.clientX, y: event.clientY, start: drawerTravel(), turned,
        scale: frame && !turned ? frame.getBoundingClientRect().width / frame.offsetWidth : 1,
        composerHeight: composer?.getBoundingClientRect().height, moved: false};
      toggle.setPointerCapture(event.pointerId);
      if (level === folded) {
        drag.holdTimer = setTimeout(() => {
          if (document.hidden || drawer.hidden || level !== folded) return;
          drag.held = true;
          onVoiceHold();
        }, 500);
      }
    }
    function displacement(event) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      return drag.turned ? [dx, Math.abs(dy)] : [-dy, Math.abs(dx)];
    }
    function move(event) {
      if (drag?.id !== event.pointerId || drag.held) return;
      const [delta, horizontal] = displacement(event);
      const slop = level === folded ? 10 : 5;
      if (Math.max(Math.abs(delta), horizontal) >= slop) clearTimeout(drag.holdTimer);
      if (!drag.moved && (Math.abs(delta) < slop || Math.abs(delta) < horizontal)) return;
      drag.moved = true;
      drawer.dataset.dragging = "true";
      if (composerSlot && (level === folded || (level === input && delta < 0))) {
        const visible = (level === folded ? 0 : drag.composerHeight) + delta;
        composerSlot.style.maxHeight = Math.max(0, Math.min(drag.composerHeight, visible)) + "px";
        paint(0);
      } else {
        composerSlot?.style.removeProperty("max-height");
        paint(drag.start + delta / drag.scale);
      }
    }
    function release(event) {
      if (drag?.id !== event.pointerId) return;
      // The original press belongs to the grip, even if a recording button
      // has appeared under the finger. Sending needs its own press and release.
      if (drag.held) { endDrag(); return; }
      move(event);
      const [delta, across] = displacement(event);
      const throughComposer = composerSlot && (level === folded || (level === input && delta < 0));
      const threshold = throughComposer ? Math.min(drag.composerHeight * .35, 32) : Math.min(maximum * drag.scale * .35, 56);
      const step = drag.moved && Math.abs(delta) >= threshold ? Math.sign(delta) : 0;
      const horizontal = !drag.moved && across >= 8;
      const tap = !drag.moved && !horizontal && event.pointerType === "touch";
      endDrag();
      if (tap || horizontal) skipClick = true;
      settle(tap ? (level === tabs ? input : level + 1) : level + step);
    }
    function cancel(event) {
      if (drag?.id !== event.pointerId) return;
      endDrag();
      settle(level);
    }
    toggle.addEventListener("pointerdown", start);
    toggle.addEventListener("pointermove", move);
    toggle.addEventListener("pointerup", release);
    toggle.addEventListener("pointercancel", cancel);
    toggle.addEventListener("lostpointercapture", cancel);
    toggle.addEventListener("contextmenu", event => {
      if (level === folded) event.preventDefault();
    });
    // Touch release already moved the grip. A synthesized click at its old
    // position could select a tab or focus the composer underneath it.
    toggle.addEventListener("touchend", event => event.preventDefault(), {passive: false});
    toggle.addEventListener("click", event => {
      if (drawer.hidden) return;
      if (skipClick && event.detail) {skipClick = false; return;}
      measure();
      settle(level === tabs ? input : level + 1);
    });
    toggle.addEventListener("keydown", event => {
      if (level === folded && event.key === "Enter" && event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat) onVoiceHold();
        return;
      }
      if (!["ArrowUp", "ArrowDown"].includes(event.key) || event.isComposing) return;
      event.preventDefault();
      endDrag();
      measure();
      settle(level + (event.key === "ArrowUp" ? 1 : -1));
    });
    (frame ? drawer : document).addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || drawer.hidden ||
          (!height && (!composerSlot || level !== input || event.target !== toggle)) ||
          document.querySelector("dialog:modal")) return;
      event.preventDefault();
      endDrag();
      settle(level - 1);
      toggle.focus({preventScroll: true});
    });

    return {
      get open() {return height > 0;},
      updateLabel,
      disconnect() {
        endDrag();
        observer.disconnect();
      },
      collapse() {
        endDrag();
        settle(input);
        if (drawer.hidden || !content.contains(panel)) present(false);
      },
    };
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

  const phoneViewLabels = {activity:"活动记录", queue:"调用队列", business:"业务组件", brief:"知乎关注",
    artifacts:"制品", recommend:"知乎推荐", github:"GitHub 热门"};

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
    const briefPanel = phone?.content.querySelector("#phoneBriefPanel");
    const recommendPanel = phone?.content.querySelector("#phoneRecommendPanel");
    const recommend = recommendPanel && globalThis.LoomPhoneRecommend?.create(recommendPanel, api, onUnauthorized);
    const githubPanel = phone?.content.querySelector("#phoneGithubPanel");
    const github = githubPanel && globalThis.LoomPhoneRecommend?.create(githubPanel, api, onUnauthorized, "github");
    const brief = briefPanel && globalThis.LoomPhoneFollow?.create(briefPanel, api, onUnauthorized);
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

    const phoneActivityView = phone?.content.querySelector("#phoneActivityView");
    function syncTranscript() {
      if (chatVisible && (!phoneMode || !phonePanelOpen || phoneView === "activity")) transcript.show();
      else transcript.hide();
    }
    function syncPhonePanel() {
      const activity = phoneView === "activity";
      syncTranscript();
      brief?.show(chatVisible && phoneMode && phonePanelOpen && phoneView === "brief");
      recommend?.show(chatVisible && phoneMode && phonePanelOpen && phoneView === "recommend");
      github?.show(chatVisible && phoneMode && phonePanelOpen && phoneView === "github");
      syncArtifacts();
      phone.onBusinessToggle(phoneMode && phonePanelOpen && phoneView === "business");
      phone.onQueueToggle?.(chatVisible && phoneMode && phonePanelOpen && phoneView === "queue");
      if (phoneMode && phonePanelOpen && activity && !activityOpened) {
        activityOpened = true;
        setPanelOpen(true);
      } else if (!phonePanelOpen && activityOpened) {
        activityOpened = false;
        if (phoneMode) setPanelOpen(false);
      }
    }
    const phoneTabs = {activity:phone?.activityTab, queue:phone?.queueTab, business:phone?.businessTab,
      artifacts:phone?.artifactsTab, brief:phone?.briefTab, recommend:phone?.recommendTab, github:phone?.githubTab};
    function selectPhoneView(view) {
      if (!phone || phoneView === view) return;
      phoneView = view;
      const activity = view === "activity";
      phone.drawer.dataset.view = view;
      for (const [name, tab] of Object.entries(phoneTabs)) tab?.setAttribute("aria-pressed", String(view === name));
      if (briefPanel) briefPanel.hidden = view !== "brief";
      if (artifactPanel) artifactPanel.hidden = view !== "artifacts";
      if (recommendPanel) recommendPanel.hidden = view !== "recommend";
      if (githubPanel) githubPanel.hidden = view !== "github";
      phone.content.setAttribute("aria-label", phoneViewLabels[view]);
      phoneActivityView.hidden = !activity;
      phone.content.querySelector("#phoneBusinessPanel").hidden = view !== "business";
      const queuePanel = phone.content.querySelector("#phoneQueuePanel");
      if (queuePanel) queuePanel.hidden = view !== "queue";
      drawer.updateLabel();
    }
    const drawer = phone && bindActivityDrawer(phone, body, open => {
      phonePanelOpen = open;
      if (!open) selectPhoneView("activity");
      else phone.activityTab.parentElement.scrollLeft = 0;
      syncPhonePanel();
    });
    for (const [view, tab] of Object.entries(phoneTabs)) {
      if (!tab) continue;
      tab.addEventListener("pointerdown", event => {
        if (phone.composer.contains(document.activeElement) && document.activeElement.matches("textarea")) event.preventDefault();
      });
      tab.addEventListener("keydown", event => {
        if (event.isComposing || !["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = Object.values(phoneTabs).filter(Boolean);
        const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) :
          tabs[tabs.indexOf(tab) + (event.key === "ArrowRight" ? 1 : -1)];
        next?.focus();
      });
      tab.addEventListener("click", () => {
        if (!phonePanelOpen) return;
        selectPhoneView(view);
        const strip = tab.parentElement;
        const left = tab.getBoundingClientRect().left - strip.getBoundingClientRect().left;
        strip.scrollLeft += left < 0 ? left : Math.max(0, left + tab.offsetWidth - strip.clientWidth);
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
      if (enabled) phoneActivityView.append(body);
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
        if (phoneMode && phonePanelOpen && phoneView === "activity") {
          setPanelOpen(true);
        }
        syncTranscript();
      }, show() {chatVisible = true; if (phone) syncPhonePanel(); else syncTranscript();},
      hide({keepDrawer = false} = {}) {
        chatVisible = false;
        brief?.show(false);
        recommend?.show(false, {keepDrawer});
        github?.show(false, {keepDrawer});
        syncArtifacts();
        if (!keepDrawer && phoneMode) drawer.collapse();
        transcript.hide();
      },
      reset() {
        chatVisible = false;
        brief?.reset();
        recommend?.reset();
        github?.reset();
        artifacts?.sync(null, false);
        if (phoneMode) drawer.collapse();
        selectPhoneView("activity");
        body.hidden = phoneMode || !desktopExpanded;
        transcript.reset();
      },
    };
  }

  return {bindActivityDrawer, create, createChat, createTabButtons, createEventFeed, createRollingSummary, createSummaryFeed, createTranscript, stateLabel, activityGlyph};
})();
