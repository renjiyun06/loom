(() => {
  "use strict";

  const byId = id => document.getElementById(id);
  const pageSize = 30;
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  };
  const hasIssue = r => r.state === "notification_unknown" || ["failed", "interrupted"].includes(r.outcome);
  const hasAnswer = r => r.hasResult || r.outcome != null;
  const isAcknowledged = r => r.acknowledged || r.state === "delivered";
  const outcomeText = value => ({failed: "办理失败", interrupted: "办理中断"}[value]);

  function progress(r) {
    if (isAcknowledged(r)) return {label: "已签收", group: "done"};
    if (r.state === "notification_unknown") return {label: "签收待确认", group: "issue"};
    if (r.state === "notifying") return {label: "应答回送中", group: "reply"};
    if (r.state === "ready" || hasAnswer(r)) return {label: "待回送", group: "reply"};
    if (r.state === "running") return {label: r.workCallId ? "办理中" : "等待办理", group: "work"};
    return {label: "已登记", group: "work"};
  }

  function asText(value) {
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }
  function addPayload(parent, label, value, problem = false) {
    parent.append(make("h3", "", label));
    const style = problem ? " problem" : typeof value === "string" ? "" : " structured";
    parent.append(make("div", "requests-payload" + style, asText(value)));
  }
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false});
  function prettyTime(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? dateFormat.format(time) : "—";
  }
  function route(parent, r, element = "span") {
    parent.append(make(element, "", r.from), make("span", "requests-arrow", "→"), make(element, "", r.to));
  }
  function stateMark(r) {
    const state = progress(r);
    const mark = make("span", "requests-state", state.label);
    mark.dataset.tone = state.group;
    return mark;
  }
  function renderDetail(body, r) {
    const path = make("div", "requests-path");
    route(path, r, "strong");
    path.append(stateMark(r));
    const stages = make("ol", "requests-stages");
    stages.setAttribute("aria-label", "交办进度");
    for (const [label, reached] of [["登记", true], ["应答", hasAnswer(r)], ["签收", isAcknowledged(r)]]) {
      const item = make("li", "", label);
      item.dataset.reached = String(reached);
      item.setAttribute("aria-label", label + (reached ? "已确认" : "未确认"));
      stages.append(item);
    }
    const content = document.createDocumentFragment();
    content.append(path, stages);
    addPayload(content, "请求内容", r.request);
    if (r.hasResult) addPayload(content, "办理应答", r.result);
    else if (outcomeText(r.outcome)) addPayload(content, outcomeText(r.outcome), r.error || "没有记录错误详情。", true);
    else content.append(make("h3", "", "办理应答"), make("p", "requests-payload", "尚未收到应答。"));
    if (r.notificationError) addPayload(content, "回送信息", r.notificationError, true);
    const meta = make("dl", "requests-meta");
    for (const [label, value] of [["委托编号", r.id], ["登记时间", prettyTime(r.createdAt)], ["最后更新", prettyTime(r.updatedAt)]]) {
      meta.append(make("dt", "", label), make("dd", "", value));
    }
    content.append(meta);
    body.replaceChildren(content);
  }

  function create({api, onUnauthorized}) {
    const list = byId("requestList");
    const body = byId("requestDetailBody");
    const sessionFilter = byId("requestSessionFilter");
    const stateFilter = byId("requestStateFilter");
    const pairFilter = byId("requestPairFilter");
    const olderButton = byId("requestOlder");
    let active = [];
    const history = new Map();
    let watchedOutsidePage = null;
    let nextBefore = null;
    let historyPageCount = 1;
    let visible = false;
    let ready = false;
    let timer, read, detailRead;
    let wantOlder = false;
    let selectedId = null, selectedPair = null;
    let detailVersion = null;
    let graphVersion = null, listVersion = null, sessionsVersion = null;

    const graph = window.LoomSessionRequestsGraph.create(byId("requestGraph"), {
      onPairSelect(pair) {
        selectedPair = selectedPair?.from === pair.from && selectedPair?.to === pair.to ? null : pair;
        paint();
      },
      onSessionSelect(id) {
        sessionFilter.value = sessionFilter.value === id ? "" : id;
        selectedPair = null;
        paint();
      },
    });

    function updateSessions(rows) {
      const names = [...new Set(rows.flatMap(r => [r.from, r.to]))].sort();
      const key = JSON.stringify(names);
      if (sessionsVersion === key) return;
      sessionsVersion = key;
      const current = sessionFilter.value;
      sessionFilter.replaceChildren(new Option("全部会话", ""), ...names.map(name => new Option(name, name)));
      if (names.includes(current)) sessionFilter.value = current;
    }

    function renderList(rows) {
      const key = JSON.stringify([selectedId, rows.map(r => [r.id, r.from, r.to, r.requestPreview, r.state, r.outcome, r.hasResult, r.acknowledged, r.workCallId])]);
      if (key === listVersion) return;
      listVersion = key;
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.requestId;
      const entries = rows.map(r => {
        const item = make("li");
        const button = make("button", "requests-row");
        button.type = "button";
        button.dataset.requestId = r.id;
        button.setAttribute("aria-pressed", String(r.id === selectedId));
        const path = make("span", "requests-row-pair");
        route(path, r);
        const state = make("span", "requests-row-state");
        state.append(stateMark(r));
        if (outcomeText(r.outcome)) state.append(make("small", "", outcomeText(r.outcome)));
        button.append(path, make("span", "requests-preview", r.requestPreview), state);
        item.append(button);
        return item;
      });
      list.replaceChildren(...entries);
      if (focused) entries.find(li => li.firstChild.dataset.requestId === focused)?.firstChild.focus({preventScroll: true});
    }

    function selectDetail(row) {
      const id = row?.id ?? null;
      const changed = id !== selectedId;
      selectedId = id;
      if (!id) {
        detailRead?.abort();
        detailRead = detailVersion = null;
        if (changed || !body.childElementCount) body.replaceChildren(make("p", "requests-empty", "选择一笔委托查看详情。"));
        return;
      }
      const version = JSON.stringify([id, row.updatedAt, row.state, row.outcome, row.hasResult, row.acknowledged]);
      if (version === detailVersion) return;
      detailRead?.abort();
      const controller = new AbortController();
      detailRead = controller;
      detailVersion = version;
      if (changed) body.replaceChildren(make("p", "requests-empty", "正在读取委托详情…"));
      api("session-requests/detail?id=" + encodeURIComponent(id), {signal: controller.signal})
        .then(detail => {
          if (detailRead === controller) renderDetail(body, detail);
        }).catch(error => {
          if (detailRead !== controller || controller.signal.aborted) return;
          if (error.status === 401) { onUnauthorized(); return; }
          detailVersion = null;
          body.replaceChildren(make("p", "requests-empty", error.message || "读取详情失败。"));
        }).finally(() => { if (detailRead === controller) detailRead = null; });
    }

    function paint(preferred = selectedId, preserveDetail = false) {
      if (watchedOutsidePage?.id !== preferred) watchedOutsidePage = null;
      const rows = [...active, ...history.values()];
      if (watchedOutsidePage) rows.push(watchedOutsidePage);
      updateSessions(rows);
      const sessionId = sessionFilter.value;
      const group = stateFilter.value;
      const scoped = rows.filter(r => (!sessionId || r.from === sessionId || r.to === sessionId) &&
        (!group || (group === "issue" ? hasIssue(r) : group === progress(r).group)));
      if (selectedPair && !scoped.some(r => r.from === selectedPair.from && r.to === selectedPair.to)) selectedPair = null;
      const records = selectedPair ? scoped.filter(r => r.from === selectedPair.from && r.to === selectedPair.to) : scoped;
      pairFilter.hidden = !selectedPair;
      if (selectedPair) {
        pairFilter.textContent = selectedPair.from + " → " + selectedPair.to + "　×";
        pairFilter.setAttribute("aria-label", "清除关系筛选 " + selectedPair.from + " → " + selectedPair.to);
      }
      const matching = records.find(r => r.id === preferred);
      const kept = !matching && preserveDetail && rows.find(r => r.id === preferred);
      byId("requestScope").textContent = "未结束 " + active.length + " 笔 · 已载入历史 " +
        (history.size + (watchedOutsidePage ? 1 : 0)) + " 笔" + (kept ? " · 所选委托已移出当前筛选" : "");
      byId("requestGraphCount").textContent = new Set(scoped.flatMap(r => [r.from, r.to])).size + " 个会话";
      byId("requestListCount").textContent = records.length + " 笔";
      selectDetail(matching || kept || records[0]);
      const selection = records.find(r => r.id === selectedId);
      const highlighted = selectedPair || (selection && {from: selection.from, to: selection.to});
      const graphKey = JSON.stringify([scoped.map(r => [r.id, r.from, r.to, r.state, r.outcome, r.hasResult, r.acknowledged, r.workCallId, r.notificationCallId]), selectedPair, highlighted, sessionId]);
      if (graphKey !== graphVersion) {
        graphVersion = graphKey;
        graph.update({requests: scoped, selectedPair, highlightedPair: highlighted || null, selectedSession: sessionId || null});
      }
      const empty = rows.length ? "当前筛选范围没有委托。" : "还没有会话间的委托记录。";
      byId("requestGraph").hidden = scoped.length === 0;
      byId("requestGraphEmpty").textContent = byId("requestListEmpty").textContent = empty;
      byId("requestGraphEmpty").hidden = scoped.length !== 0;
      byId("requestListEmpty").hidden = records.length !== 0;
      renderList(records);
      olderButton.hidden = nextBefore == null;
    }

    function merge(data, older, watchedId) {
      const previous = active.find(r => r.id === selectedId) || history.get(selectedId) || watchedOutsidePage;
      active = data.active;
      if (older) {
        historyPageCount++;
        nextBefore = data.nextBefore;
        for (const row of data.history) history.set(row.id, row);
      } else {
        // Preserve explicitly loaded pages with room for one more page of new
        // arrivals. On a gap or sustained turnover, restart from a valid cursor.
        const arrivals = data.history.filter(r => !history.has(r.id)).length;
        const keepOlder = historyPageCount > 1 && data.nextBefore != null &&
          arrivals < data.history.length && history.size + arrivals <= (historyPageCount + 1) * pageSize;
        const cached = keepOlder ? [...history.values()] : [];
        if (!keepOlder) { historyPageCount = 1; nextBefore = data.nextBefore; }
        history.clear();
        for (const row of data.history) history.set(row.id, row);
        for (const row of cached) if (!history.has(row.id)) history.set(row.id, row);
      }
      for (const row of active) history.delete(row.id);
      watchedOutsidePage = null;
      if (!selectedId || active.some(r => r.id === selectedId) || data.history.some(r => r.id === selectedId)) return;
      // A selection may change while the list request is in flight. Keep that
      // row until the next poll watches it. A matching watch is authoritative.
      const watched = watchedId === selectedId ? data.watched : previous;
      if (!watched) { history.delete(selectedId); return; }
      if (history.has(selectedId)) history.set(selectedId, watched);
      else watchedOutsidePage = watched;
    }

    async function refresh(older = false) {
      if (!visible) return;
      if (read) { if (older) wantOlder = true; return; }
      if (older && nextBefore == null) return;
      clearTimeout(timer);
      const controller = new AbortController();
      read = controller;
      if (older) olderButton.disabled = true;
      let failed = false;
      try {
        const watchedId = selectedId;
        const page = "session-requests?limit=" + pageSize + (older ? "&before=" + nextBefore : "") +
          (watchedId ? "&watch=" + encodeURIComponent(watchedId) : "");
        const data = await api(page, {signal: controller.signal});
        if (read !== controller) return;
        merge(data, older, watchedId);
        ready = true;
        paint(selectedId, true);
        byId("requestNotice").hidden = true;
        const sync = byId("requestSync");
        sync.dataset.state = "live";
        sync.textContent = "自动更新 · " + new Date().toLocaleTimeString("zh-CN", {hour12: false});
      } catch (error) {
        if (read !== controller || controller.signal.aborted) return;
        if (error.status === 401) { onUnauthorized(); return; }
        failed = true;
        byId("requestSync").dataset.state = "error";
        byId("requestSync").textContent = "更新中断";
        byId("requestNotice").textContent = (error.message || "暂时无法读取委托。") + " 将自动重试。";
        byId("requestNotice").hidden = false;
      } finally {
        if (read === controller) {
          read = null;
          olderButton.disabled = false;
          if (wantOlder && nextBefore != null) { wantOlder = false; refresh(true); }
          else {
            wantOlder = false;
            if (visible) timer = setTimeout(refresh, failed ? 5000 : 2500);
          }
        }
      }
    }

    function hide() {
      visible = false;
      clearTimeout(timer);
      read?.abort();
      read = null;
      wantOlder = false;
      olderButton.disabled = false;
      if (detailRead) { detailRead.abort(); detailRead = detailVersion = null; }
    }
    function reset() {
      hide();
      active = [];
      history.clear();
      watchedOutsidePage = null;
      historyPageCount = 1;
      ready = false;
      nextBefore = selectedId = selectedPair = graphVersion = detailVersion = sessionsVersion = listVersion = null;
      sessionFilter.value = stateFilter.value = "";
      paint();
      body.replaceChildren(make("p", "requests-empty", "选择一笔委托查看详情。"));
      byId("requestNotice").hidden = true;
    }
    list.addEventListener("click", event => {
      const button = event.target.closest("button[data-request-id]");
      if (button) paint(button.dataset.requestId);
    });
    sessionFilter.addEventListener("change", () => { selectedPair = null; paint(); });
    stateFilter.addEventListener("change", () => paint());
    pairFilter.addEventListener("click", () => { selectedPair = null; paint(); });
    olderButton.addEventListener("click", () => refresh(true));
    return {
      show() {
        if (visible) return;
        visible = true;
        if (!ready) { byId("requestSync").dataset.state = ""; byId("requestSync").textContent = "正在读取…"; }
        refresh();
      },
      hide, reset,
    };
  }
  window.LoomSessionRequests = {create};
})();
