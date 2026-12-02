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
  const hasAnswer = r => r.hasResult || r.outcome != null;
  const isAcknowledged = r => r.acknowledged || r.state === "delivered";
  const outcomeText = value => ({failed: "办理失败", interrupted: "办理中断"}[value]);

  function statusLabel(row) {
    if (isAcknowledged(row)) return "已签收";
    if (row.state === "notification_unknown") return "签收待确认";
    return window.LoomSessionRequestsGraph.phase(row).label;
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
    return make("span", "requests-state", statusLabel(r));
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

  function watchTopology({api, onUnauthorized, onData, onError}) {
    let running = false, pending, timer;
    async function read() {
      if (!running || pending) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      let delay = 2500;
      try {
        const data = await api("session-requests/topology", {signal: controller.signal});
        if (pending === controller) onData(data);
      } catch (error) {
        if (pending !== controller) return;
        if (error.status === 401) {
          running = false;
          onUnauthorized();
          return;
        }
        delay = 5000;
        onError(controller.signal.aborted ? "读取交办超时。" : error.message || "暂时无法读取拓扑。");
      } finally {
        clearTimeout(timeout);
        if (pending === controller) {
          pending = null;
          if (running) timer = setTimeout(read, delay);
        }
      }
    }
    return {
      start() { if (!running) { running = true; read(); } },
      stop() {
        running = false;
        clearTimeout(timer);
        pending?.abort();
        pending = null;
      },
    };
  }

  function createPhoneRequests({api, onUnauthorized, container, count, summary}) {
    let visible = false, expanded = false, snapshot = null, error = "", view = null;

    function paint() {
      // The API orders outstanding requests by submission time, newest first.
      const latest = snapshot?.active[0];
      const total = snapshot?.active.length;
      const state = error ? snapshot ? "stale" : "error" : snapshot ? "ready" : "loading";
      const number = total == null ? "—" : String(total);
      const description = latest ? latest.from + " → " + latest.to + " · " + statusLabel(latest) :
        snapshot ? "当前没有待返回的请求" : error ? "暂时无法读取交办" : "正在读取交办…";
      const label = state === "stale" ? "上次同步 · " + description : description;
      if (count.textContent !== number) count.textContent = number;
      count.hidden = !total;
      if (summary.textContent !== label) summary.textContent = label;
      count.dataset.state = summary.dataset.state = state;
      const accessible = total == null ? description :
        (state === "stale" ? "上次同步有 " : "") + total + " 笔未签收";
      if (count.getAttribute("aria-label") !== accessible) count.setAttribute("aria-label", accessible);
      if (visible && expanded) {
        view ??= window.LoomSessionRequestsGraph.createPhoneView({container, readDetail, onUnauthorized});
        view.update({active: snapshot?.active ?? [], loading: !snapshot && !error, error});
      }
    }

    async function readDetail(id, {signal}) {
      const detail = await api("session-requests/detail?id=" + encodeURIComponent(id), {signal});
      const row = snapshot?.active.find(r => r.id === id);
      if (row && row.state === detail.state && row.workCallId === detail.workCallId &&
          row.notificationCallId === detail.notificationCallId) {
        detail.workQueueState = row.workQueueState;
        detail.notificationQueueState = row.notificationQueueState;
      }
      return detail;
    }

    const feed = watchTopology({api, onUnauthorized,
      onData(data) { snapshot = data; error = ""; paint(); },
      onError(message) { error = message + " 将自动重试。"; paint(); },
    });

    function releaseView() {
      view?.destroy();
      view = null;
    }
    paint();
    return {
      setVisible(value) {
        if (visible === value) return;
        visible = value;
        if (visible) { paint(); feed.start(); }
        else { feed.stop(); releaseView(); }
      },
      setExpanded(value) {
        if (expanded === value) return;
        expanded = value;
        if (expanded) paint();
        else releaseView();
      },
      reset() {
        visible = expanded = false;
        feed.stop();
        releaseView();
        snapshot = null;
        error = "";
        paint();
      },
    };
  }

  function create({api, onUnauthorized}) {
    const graphElement = byId("requestGraph");
    const liveList = byId("requestInspectorList");
    const historyList = byId("requestList");
    const body = byId("requestDetailBody");
    const historyToggle = byId("requestHistoryToggle");
    const more = byId("requestOlder");
    const history = new Map();
    let sessions = [], active = [];
    let opened = null, selectedPair = null, selectedSession = null, selectedId = null;
    let detailFromHistory = false, returnFocus = null;
    let nextBefore = null, readHistoryPages = 0;
    let visible = false, historyRead, detailRead;
    let detailVersion = null, graphVersion = null;
    const listVersions = new WeakMap();

    const graph = window.LoomSessionRequestsGraph.create(graphElement, {
      onPairSelect(pair) { inspectScope(pair, null); },
      onSessionSelect(id) { inspectScope(null, id); },
      onLayoutChange(customized) { byId("requestResetLayout").hidden = !customized; },
    });

    function showPanels() {
      byId("requestInspector").hidden = opened !== "inspector";
      byId("requestHistoryPanel").hidden = opened !== "history";
      historyToggle.setAttribute("aria-expanded", String(opened === "history" || detailFromHistory));
      byId("requestHistoryBack").hidden = !detailFromHistory;
    }

    function clearDetail() {
      selectedId = detailVersion = null;
      detailRead?.abort();
      detailRead = null;
      body.hidden = true;
      body.replaceChildren();
    }

    function inspectScope(pair, session) {
      if (opened === "inspector" && !detailFromHistory && selectedSession === session &&
          selectedPair?.from === pair?.from && selectedPair?.to === pair?.to) { closePanel(); return; }
      returnFocus = document.activeElement;
      clearDetail();
      opened = "inspector";
      detailFromHistory = false;
      selectedPair = pair;
      selectedSession = session;
      showPanels();
      paint();
      byId("requestInspectorTitle").focus({preventScroll: true});
    }

    function closePanel() {
      const target = returnFocus;
      opened = selectedPair = selectedSession = null;
      detailFromHistory = false;
      clearDetail();
      showPanels();
      paint();
      if (target?.isConnected && target.checkVisibility()) target.focus({preventScroll: true});
      else historyToggle.focus({preventScroll: true});
    }

    function renderList(list, rows) {
      const key = JSON.stringify([selectedId, rows.map(r => [r.id, r.from, r.to, r.requestPreview, statusLabel(r), r.outcome])]);
      if (listVersions.get(list) === key) return;
      listVersions.set(list, key);
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.requestId;
      const entries = rows.map(r => {
        const item = make("li");
        const button = make("button", "requests-row");
        button.type = "button";
        button.dataset.requestId = r.id;
        button.setAttribute("aria-pressed", String(r.id === selectedId));
        const heading = make("span", "requests-row-heading");
        const path = make("span", "requests-row-pair", r.from + " → " + r.to);
        const status = [statusLabel(r), outcomeText(r.outcome)].filter(Boolean).join(" · ");
        heading.append(path, make("span", "requests-state", status));
        button.append(heading, make("span", "requests-preview", r.requestPreview));
        item.append(button);
        return item;
      });
      list.replaceChildren(...entries);
      if (focused) entries.find(li => li.firstChild.dataset.requestId === focused)?.firstChild.focus({preventScroll: true});
    }

    function paint() {
      const key = JSON.stringify([sessions, active.map(r => [r.from, r.to, r.id, window.LoomSessionRequestsGraph.phase(r).key]), selectedPair, selectedSession]);
      if (key !== graphVersion) {
        graphVersion = key;
        graph.update({sessions, requests: active, selectedPair, selectedSession});
      }
      if (opened === "history") renderList(historyList, [...history.values()]);
      if (opened !== "inspector") return;

      const rows = detailFromHistory ? [] : active.filter(row => selectedPair ?
        row.from === selectedPair.from && row.to === selectedPair.to : row.from === selectedSession || row.to === selectedSession);
      byId("requestInspectorTitle").textContent = selectedSession ?? (selectedPair ? selectedPair.from + " → " + selectedPair.to : "请求详情");
      byId("requestInspectorEmpty").hidden = detailFromHistory || rows.length !== 0 || Boolean(selectedId);
      liveList.hidden = detailFromHistory || !rows.length;
      renderList(liveList, rows);
      if (selectedId) {
        const row = active.find(r => r.id === selectedId) ?? (detailFromHistory ? history.get(selectedId) : null);
        updateDetail(row);
      }
    }

    // A row dropping out of the live graph needs one final read, even if it was
    // registered too long ago to appear on the first history page.
    function updateDetail(row) {
      const version = JSON.stringify([selectedId, row?.state, row?.updatedAt, row?.hasResult, row?.outcome,
        row?.acknowledged, row?.workQueueState, row?.notificationQueueState]);
      if (detailVersion === version) return;
      detailVersion = version;
      detailRead?.abort();
      const controller = new AbortController();
      detailRead = controller;
      const id = selectedId;
      body.hidden = false;
      if (!body.childElementCount) body.textContent = "正在读取请求…";
      api("session-requests/detail?id=" + encodeURIComponent(id), {signal: controller.signal}).then(detail => {
        if (detailRead !== controller) return;
        // The topology has dispatch evidence that the historical detail does not carry.
        if (row?.state === detail.state) {
          detail.workQueueState = row.workQueueState;
          detail.notificationQueueState = row.notificationQueueState;
        }
        renderDetail(body, detail);
      }).catch(error => {
        if (controller.signal.aborted) return;
        if (error.status === 401) { onUnauthorized(); return; }
        detailVersion = null;
        body.textContent = error.message || "请求详情暂时无法读取。";
      }).finally(() => { if (detailRead === controller) detailRead = null; });
    }

    function selectRow(list, event) {
      const button = event.target.closest("button[data-request-id]");
      if (!button) return;
      clearDetail();
      selectedId = button.dataset.requestId;
      if (list === historyList) {
        detailFromHistory = true;
        opened = "inspector";
        showPanels();
      }
      paint();
      if (detailFromHistory) byId("requestInspectorTitle").focus({preventScroll: true});
    }

    function openHistory() {
      const previous = detailFromHistory ? selectedId : null;
      clearDetail();
      opened = "history";
      detailFromHistory = false;
      selectedPair = selectedSession = null;
      returnFocus = historyToggle;
      showPanels();
      paint();
      const previousButton = [...historyList.querySelectorAll("button")].find(button => button.dataset.requestId === previous);
      (previousButton || byId("requestHistoryClose")).focus({preventScroll: true});
      refreshHistory();
    }

    async function refreshHistory(older = false) {
      if (!visible || historyRead || (older && nextBefore == null)) return;
      const controller = new AbortController();
      historyRead = controller;
      more.disabled = true;
      const notice = byId("requestHistoryStatus");
      if (!readHistoryPages) { notice.hidden = false; notice.textContent = "正在读取历史…"; }
      const params = new URLSearchParams({limit: String(pageSize)});
      if (older) params.set("before", nextBefore);
      if (detailFromHistory && selectedId) params.set("watch", selectedId);
      try {
        const page = await api("session-requests?" + params, {signal: controller.signal});
        if (historyRead !== controller) return;
        if (older) {
          for (const row of page.history) history.set(row.id, row);
          readHistoryPages++;
          nextBefore = page.nextBefore;
        } else {
          const arrivals = page.history.filter(row => !history.has(row.id)).length;
          const keepOlder = readHistoryPages > 1 && arrivals < page.history.length && page.nextBefore != null &&
            history.size + arrivals <= (readHistoryPages + 1) * pageSize;
          const tail = keepOlder ? [...history.values()] : [];
          history.clear();
          for (const row of page.history) history.set(row.id, row);
          for (const row of tail) if (!history.has(row.id)) history.set(row.id, row);
          if (!keepOlder) { nextBefore = page.nextBefore; readHistoryPages = 1; }
        }
        if (detailFromHistory && page.watched?.id === selectedId) history.set(selectedId, page.watched);
        more.hidden = nextBefore == null;
        notice.hidden = history.size !== 0;
        if (!history.size) notice.textContent = "还没有已结束的交办。";
        paint();
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) { onUnauthorized(); return; }
        notice.hidden = false;
        notice.textContent = error.message || "历史记录暂时无法读取。";
      } finally {
        if (historyRead === controller) { historyRead = null; more.disabled = false; }
      }
    }

    const feed = watchTopology({api, onUnauthorized,
      onData(data) {
        active = data.active;
        sessions = [...new Set([...data.sessions, ...active.flatMap(r => [r.from, r.to])])];
        byId("requestSync").textContent = sessions.length + " 个会话 · " +
          (active.length ? active.length + " 笔请求待返回" : "当前没有待返回的请求");
        byId("requestNotice").hidden = true;
        paint();
        if (opened === "history" || (detailFromHistory && history.get(selectedId)?.state === "notification_unknown")) refreshHistory();
      },
      onError(message) {
        byId("requestSync").textContent = "更新中断";
        byId("requestNotice").textContent = message + " 将自动重试。";
        byId("requestNotice").hidden = false;
      },
    });

    function hide() {
      visible = false;
      feed.stop();
      historyRead?.abort();
      if (detailRead) { detailRead.abort(); detailVersion = null; }
      historyRead = detailRead = null;
    }
    function reset() {
      hide();
      opened = selectedPair = selectedSession = returnFocus = null;
      detailFromHistory = false;
      readHistoryPages = 0;
      nextBefore = null;
      history.clear();
      active = [];
      sessions = [];
      clearDetail();
      historyList.replaceChildren();
      liveList.replaceChildren();
      listVersions.delete(historyList);
      listVersions.delete(liveList);
      showPanels();
      paint();
      byId("requestSync").textContent = "正在读取…";
      byId("requestNotice").hidden = true;
      more.hidden = true;
    }

    liveList.addEventListener("click", event => selectRow(liveList, event));
    historyList.addEventListener("click", event => selectRow(historyList, event));
    more.addEventListener("click", () => refreshHistory(true));
    historyToggle.addEventListener("click", () => opened === "history" || detailFromHistory ? closePanel() : openHistory());
    byId("requestHistoryClose").addEventListener("click", closePanel);
    byId("requestInspectorClose").addEventListener("click", closePanel);
    byId("requestHistoryBack").addEventListener("click", openHistory);
    byId("requestResetLayout").addEventListener("click", () => graph.resetLayout());
    byId("sessionRequestsPage").addEventListener("keydown", event => {
      if (event.key === "Escape" && opened) { event.preventDefault(); closePanel(); }
    });
    return {show() { if (!visible) { visible = true; feed.start(); } }, hide, reset};
  }
  window.LoomSessionRequests = {create, createPhoneRequests, renderDetail};
})();
