"use strict";

globalThis.LoomSessionActivity = (() => {
  const states = new Map(Object.entries({
    running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
    inProgress: "进行中", started: "已开始", completed: "已完成", done: "已完成",
    failed: "失败", error: "失败", interrupted: "已中断", cancelled: "已取消",
    canceled: "已取消", pending: "等待中",
  }));
  const names = new Map([["main", "主会话"], ["github-trending", "GitHub Trending"], ["zhihu-recommendations", "知乎推荐"]]);
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"});

  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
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
  async function readOverview(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "", type = "", data = [];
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
            if (data.length && (type === "snapshot" || type === "session")) onEvent(type, JSON.parse(data.join("\n")));
            type = ""; data = [];
          } else if (line.startsWith("event:")) type = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  function create({api, openOverview, onUnauthorized}) {
    const byId = id => document.getElementById(id);
    const list = byId("activitySessions");
    const connection = byId("activityConnection");
    const listNotice = byId("activityListNotice");
    const cards = new Map();
    let visible = false;
    let overview, reconnectTimer, failures = 0, cardNumber = 0;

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
      const chevron = element("span", "activity-card-chevron");
      chevron.setAttribute("aria-hidden", "true");
      toggle.append(name);
      if (names.has(id)) {
        const code = element("span", "session-id");
        text(code, id);
        toggle.append(code);
      }
      toggle.append(state, chevron);
      heading.append(toggle);
      const preview = element("ol", "activity-preview");
      preview.setAttribute("aria-label", "最近活动");
      const empty = element("p", "activity-preview-empty");
      text(empty, "暂无活动");
      const body = element("div", "activity-card-body");
      body.hidden = true;
      body.id = "activity-card-body-" + (++cardNumber);
      toggle.setAttribute("aria-controls", body.id);
      const history = createHistory(id, body);
      root.append(heading, preview, empty, body);
      const card = {root, toggle, state, preview, empty, body, history};
      toggle.addEventListener("click", () => {
        const open = body.hidden;
        body.hidden = !open;
        root.dataset.expanded = String(open);
        toggle.setAttribute("aria-expanded", String(open));
        preview.hidden = open || !preview.childElementCount;
        empty.hidden = open || !!preview.childElementCount;
        if (open) history.resume();
        else history.clear();
      });
      preview.addEventListener("click", () => toggle.click());
      empty.addEventListener("click", () => toggle.click());
      return card;
    }

    function renderPreview(card, recent, animate) {
      const old = new Map(Array.from(card.preview.children, node => [node.dataset.seq, node]));
      const rows = recent.slice(-3);
      for (const [index, entry] of rows.entries()) {
        const seq = String(entry.seq);
        let node = old.get(seq);
        if (!node) {
          node = element("li", "activity-preview-line");
          node.dataset.seq = seq;
          const line = element("span", "preview-text");
          node.append(line);
          if (animate) node.classList.add("is-new");
        }
        old.delete(seq);
        text(node.firstElementChild, entry.text);
        const position = card.preview.children[index] || null;
        if (position !== node) card.preview.insertBefore(node, position);
      }
      for (const gone of old.values()) gone.remove();
      card.preview.hidden = !card.body.hidden || !rows.length;
      card.empty.hidden = !card.body.hidden || !!rows.length;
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
      status(card.state, session.state);
      card.history.state = session.state;
      const recent = session.recent ?? (session.activity ? [session.activity] : []);
      renderPreview(card, recent, live);
      if (!card.body.hidden && live) card.history.refresh();
    }

    async function connect() {
      const current = new AbortController();
      overview = current;
      notice(connection, failures ? "实时连接正在重连…" : "正在连接…");
      try {
        const response = await openOverview(current.signal);
        if (current !== overview) return;
        if (response.status === 401) {onUnauthorized(); return;}
        if (!response.ok || !response.body) throw new Error("无法连接会话活动");
        await readOverview(response, (type, payload) => {
          if (current !== overview) return;
          if (type === "snapshot") {
            const present = new Set(payload.sessions.map(session => session.id));
            for (const [id, card] of cards) {
              if (present.has(id)) continue;
              card.history.clear();
              card.root.remove();
              cards.delete(id);
            }
            const first = !cards.size;
            const sessions = first ? payload.sessions.slice().sort((a, b) => sessionOrder(a.id, b.id)) : payload.sessions;
            for (const session of sessions) updateCard(session, false, first);
            if (failures) for (const card of cards.values()) if (!card.body.hidden) card.history.resume();
          } else updateCard(payload, true);
          failures = 0;
          notice(connection, "实时更新");
          text(byId("activitySessionCount"), cards.size + " 个会话");
          notice(listNotice, cards.size ? "" : "暂无会话。");
        });
      } catch { /* Reconnect with a fresh snapshot and retain the last good view. */ }
      finally {
        current.abort();
        if (current === overview) {
          overview = undefined;
          notice(connection, "实时连接已中断，正在重连…");
          reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(failures++, 4), 15000));
        }
      }
    }

    function createHistory(sessionId, body) {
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
        if (!visible || body.hidden || !retry.hidden || !live.hidden) return;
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

      function newRow(item) {
        const li = element("li", "activity-event");
        li.dataset.seq = String(item.seq);
        const details = element("details");
        const summary = element("summary");
        const time = element("time");
        const kind = element("span", "event-kind");
        const title = element("span", "event-title");
        const badge = element("span", "event-status");
        const content = element("span", "event-text");
        const detail = element("div", "event-detail");
        summary.append(kind, time, title, badge, content);
        details.append(summary, detail);
        li.append(details);
        const row = {li, details, time, kind, title, badge, content, detail, item};
        details.addEventListener("toggle", () => {
          if (details.open) loadDetail(row);
          else {row.request?.abort(); row.request = undefined;}
        });
        return row;
      }

      async function loadDetail(row) {
        if (!visible || body.hidden || !row.details.open || events.get(row.item.seq) !== row ||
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
          text(row.kind, activityKind(item));
          text(row.title, item.title || "活动");
          notice(row.content, item.text && item.text !== item.title ? item.text : "");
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
        if (!visible || body.hidden || pageRequest) return;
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
          const atEnd = !known || transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 40;
          const discontinuous = known && before === null && !overlap;
          const windowLimit = 120;
          const added = items.reduce((n, item) => n + Number(!events.has(item.seq)), 0);
          const exceedsWindow = known && before === null && added > 0 && events.size + added > windowLimit;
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
            while (events.size > windowLimit) {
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

    function show() {
      if (visible) return;
      visible = true;
      notice(listNotice, cards.size ? "" : "正在读取会话…");
      for (const card of cards.values()) if (!card.body.hidden) card.history.resume();
      connect();
    }

    function hide() {
      visible = false;
      clearTimeout(reconnectTimer);
      overview?.abort();
      overview = undefined;
      for (const card of cards.values()) card.history.stop();
      failures = 0;
    }

    function reset() {
      hide();
      cards.clear();
      list.replaceChildren();
      text(byId("activitySessionCount"), "0 个会话");
      notice(connection, "");
      notice(listNotice, "");
    }

    return {show, hide, reset};
  }

  function activityKind(item) {
    if (item.role === "request") return "Loom 调用";
    if (item.role === "response") return "会话回复";
    if (["dynamicToolCall", "mcpToolCall", "commandExecution", "webSearch", "fileChange"].includes(item.type)) return "工具";
    return "会话活动";
  }

  function formatDuration(ms) {
    if (ms < 1000) return Math.round(ms) + " 毫秒";
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
    return Math.floor(ms / 60000) + " 分 " + Math.floor(ms % 60000 / 1000) + " 秒";
  }

  return {create};
})();
