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
    const timeline = byId("activityTimeline");
    const connection = byId("activityConnection");
    const listNotice = byId("activityListNotice");
    const timelineNotice = byId("activityNotice");
    const more = byId("activityMore");
    const retry = byId("activityRetry");
    const sessions = new Map();
    const choices = new Map();
    const events = new Map();
    let selected, visible = false;
    let overview, pageRequest, refreshTimer, refreshDue, reconnectTimer, failures = 0;
    let refreshWanted = false;
    let nextBefore = null, failedBefore = null;

    function stopPage() {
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

    function clearTimeline() {
      stopPage();
      timeline.replaceChildren();
      events.clear();
      nextBefore = null;
      retry.hidden = more.hidden = true;
      notice(timelineNotice, "");
    }

    function updateHeading() {
      const session = sessions.get(selected);
      text(byId("activityName"), session ? names.get(selected) || selected : "选择会话");
      notice(byId("activitySessionId"), session && names.has(selected) ? selected : "");
      status(byId("activityState"), session?.state);
      byId("activityState").hidden = !session;
    }

    function select(id) {
      if (selected === id) return;
      choices.get(selected)?.setAttribute("aria-pressed", "false");
      selected = id;
      choices.get(id)?.setAttribute("aria-pressed", "true");
      clearTimeline();
      updateHeading();
      if (id) loadPage();
    }

    function renderSessions() {
      for (const [id, button] of choices) {
        if (!sessions.has(id)) {button.remove(); choices.delete(id);}
      }
      const rank = session => session.id === "main" ? 0 : session.state === "running" ? 1 : session.state === "queued" ? 2 : 3;
      const ordered = [...sessions.values()].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id, "zh-CN"));
      let position = list.firstElementChild;
      for (const session of ordered) {
        let button = choices.get(session.id);
        if (!button) {
          button = element("button", "activity-session");
          button.type = "button";
          button.dataset.session = session.id;
          button.append(element("span", "session-name"), element("span", "session-state"), element("span", "session-summary"));
          choices.set(session.id, button);
        }
        text(button.children[0], names.get(session.id) || session.id);
        status(button.children[1], session.state);
        const summary = session.activity?.text || "";
        notice(button.children[2], summary);
        button.title = summary ? session.id + " · " + summary : session.id;
        button.setAttribute("aria-pressed", String(session.id === selected));
        if (position !== button) list.insertBefore(button, position);
        position = button.nextElementSibling;
      }
      text(byId("activitySessionCount"), String(ordered.length));
      notice(listNotice, ordered.length ? "" : "暂无会话。");
      if (!sessions.has(selected)) select(ordered.find(s => s.state === "running")?.id || ordered[0]?.id);
      updateHeading();
    }

    function scheduleRefresh(delay) {
      if (!visible || !selected) return;
      const due = Date.now() + delay;
      if (refreshTimer !== undefined && refreshDue <= due) return;
      clearTimeout(refreshTimer);
      refreshDue = due;
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        if (pageRequest) refreshWanted = true;
        else if (retry.hidden) loadPage();
      }, delay);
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
          const previous = selected;
          const previousState = sessions.get(selected);
          const reconnected = failures > 0;
          if (type === "snapshot") {
            sessions.clear();
            for (const session of payload.sessions) sessions.set(session.id, session);
          } else sessions.set(payload.id, payload);
          failures = 0;
          notice(connection, "实时更新");
          renderSessions();
          const currentState = sessions.get(selected);
          if (previous === selected && currentState && (reconnected ||
              previousState?.state !== currentState.state || previousState?.activity?.seq !== currentState.activity?.seq ||
              (type === "session" && payload.id === selected))) scheduleRefresh(700);
        });
      } catch { /* Connect again for a fresh snapshot, retaining the last good view. */ }
      finally {
        current.abort();
        if (current === overview) {
          overview = undefined;
          notice(connection, "实时连接已中断，正在重连…");
          reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(failures++, 4), 15000));
        }
      }
    }

    function newRow(item) {
      const li = element("li", "activity-event");
      const details = element("details");
      const summary = element("summary");
      const time = element("time");
      const title = element("span", "event-title");
      const badge = element("span", "event-status");
      const detail = element("div", "event-detail");
      summary.append(time, title, badge);
      details.append(summary, detail);
      li.append(details);
      const row = {li, details, time, title, badge, detail, item};
      details.addEventListener("toggle", () => {
        if (details.open) loadDetail(row);
        else {row.request?.abort(); row.request = undefined;}
      });
      return row;
    }

    async function loadDetail(row) {
      if (!visible || !row.details.open || events.get(row.item.seq) !== row || row.request || row.loaded === row.item) return;
      const request = new AbortController();
      const item = row.item;
      row.request = request;
      if (!row.loaded) text(row.detail, "正在读取详情…");
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const params = new URLSearchParams({session: selected, seq: item.seq});
        const result = await api("activity/detail?" + params, {signal: request.signal});
        if (row.request !== request) return;
        text(row.detail, result.text || "这条活动没有更多详情。");
        row.loaded = item;
      } catch (error) {
        if (row.request !== request) return;
        if (error.status === 401) {onUnauthorized(); return;}
        const again = element("button", "quiet");
        again.type = "button";
        again.textContent = "重试";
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
        if (row && row.item.revision === item.revision && row.item.status === item.status &&
            row.item.title === item.title && row.item.at === item.at && row.item.type === item.type &&
            row.item.durationMs === item.durationMs) continue;
        if (!row) {row = newRow(item); events.set(item.seq, row); inserted = true;}
        row.item = item;
        const date = new Date(item.at);
        text(row.time, item.at && !Number.isNaN(+date) ? dateFormat.format(date) : "");
        row.time.dateTime = item.at || "";
        text(row.title, item.title || item.type || "活动");
        status(row.badge, item.status);
        if (Number.isFinite(item.durationMs)) row.badge.append((item.status ? " · " : "") + formatDuration(item.durationMs));
        if (row.details.open) loadDetail(row);
      }
      // Keep disclosure state, keyboard focus and scroll anchors for existing activities.
      if (!inserted) return;
      let position = timeline.firstElementChild;
      for (const seq of [...events.keys()].sort((a, b) => b - a)) {
        const node = events.get(seq).li;
        if (position !== node) timeline.insertBefore(node, position);
        position = node.nextElementSibling;
      }
    }

    async function loadPage(before = null, reopening = false) {
      if (!visible || !selected || pageRequest) return;
      const request = new AbortController();
      pageRequest = request;
      retry.hidden = true;
      more.disabled = true;
      if (!events.size) notice(timelineNotice, "正在读取活动…");
      let timeout;
      try {
        let known = events.size > 0;
        const items = [];
        let cursor = before;
        let page;
        do {
          const params = new URLSearchParams({session: selected});
          if (cursor !== null) params.set("before", String(cursor));
          clearTimeout(timeout);
          timeout = setTimeout(() => request.abort(), 15000);
          page = await api("activity?" + params, {signal: request.signal});
          if (request !== pageRequest) return;
          const overlap = page.items.some(item => events.has(item.seq));
          if (reopening && known && !overlap) {
            // The page may have been closed overnight. Resume at the live head and
            // let the reader page back on demand instead of replaying the whole gap.
            for (const row of events.values()) {row.request?.abort(); row.request = undefined;}
            events.clear();
            timeline.replaceChildren();
            known = false;
          }
          items.push(...page.items);
          if (before !== null || !known || overlap || page.nextBefore === null) break;
          // A burst can fill several pages since the last snapshot. Bridge the gap.
          if (page.nextBefore === cursor) throw new Error("无效的活动分页");
          cursor = page.nextBefore;
        } while (true);
        // Apply a bridged range atomically, so retrying an interrupted fetch cannot hide the gap.
        applyItems(items);
        if (before !== null || !known || page.nextBefore === null) nextBefore = page.nextBefore;
        notice(timelineNotice, events.size ? "" : "这个会话还没有活动记录。");
      } catch (error) {
        if (request !== pageRequest) return;
        if (error.status === 401) {onUnauthorized(); return;}
        failedBefore = before;
        notice(timelineNotice, "活动暂时无法读取。");
        retry.hidden = false;
      } finally {
        clearTimeout(timeout);
        if (request === pageRequest) {
          pageRequest = undefined;
          more.hidden = nextBefore === null;
          more.disabled = !retry.hidden;
          const state = sessions.get(selected)?.state;
          if (retry.hidden && refreshWanted) scheduleRefresh(700);
          else if (retry.hidden && (state === "running" || state === "queued")) scheduleRefresh(7000);
          refreshWanted = false;
        }
      }
    }

    list.addEventListener("click", event => {
      const id = event.target.closest(".activity-session")?.dataset.session;
      if (sessions.has(id)) select(id);
    });
    more.addEventListener("click", () => {if (nextBefore !== null) loadPage(nextBefore);});
    retry.addEventListener("click", () => loadPage(failedBefore));

    function show() {
      if (visible) return;
      visible = true;
      notice(listNotice, sessions.size ? "" : "正在读取会话…");
      if (selected) {
        loadPage(null, true);
        for (const row of events.values()) if (row.details.open) loadDetail(row);
      }
      connect();
    }

    function hide() {
      visible = false;
      clearTimeout(reconnectTimer);
      overview?.abort();
      overview = undefined;
      stopPage();
      failures = 0;
    }

    function reset() {
      hide();
      selected = undefined;
      sessions.clear();
      choices.clear();
      list.replaceChildren();
      clearTimeline();
      updateHeading();
      text(byId("activitySessionCount"), "0");
      notice(connection, "");
      notice(listNotice, "");
    }

    return {show, hide, reset};
  }

  function formatDuration(ms) {
    if (ms < 1000) return Math.round(ms) + " 毫秒";
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " 秒";
    return Math.floor(ms / 60000) + " 分 " + Math.floor(ms % 60000 / 1000) + " 秒";
  }

  return {create};
})();
