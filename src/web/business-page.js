import {businessComponents, stateNames, WORLD_VECTOR_NAME, decisionCost, decisionTime} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback} from "./business-playback.js";
import {createMaterialIndexCard} from "./material-index-card.js";
import {createMobiusCard} from "./mobius-card.js";
import {factList, stateLabel} from "./metadata-row.js";

function watchFeed({fetchPage, onUnauthorized, onData, onError, interval = 2500, failureMessage}) {
  let running = false, pending, timer;
  async function read() {
    if (!running || pending) return;
    const controller = new AbortController();
    pending = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    let delay = interval;
    try {
      const data = await fetchPage(controller.signal);
      if (pending === controller && onData(data) === true) delay = 40;
    } catch (error) {
      if (pending !== controller) return;
      if (error.status === 401) {
        running = false;
        onUnauthorized();
        return;
      }
      delay = 5000;
      onError(failureMessage, error, controller.signal.aborted);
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
    refresh() { if (running) { clearTimeout(timer); read(); } },
    stop() {
      running = false;
      clearTimeout(timer);
      pending?.abort();
      pending = null;
    },
  };
}

function watchTopology({api, ...callbacks}) {
  return watchFeed({...callbacks, fetchPage: signal => api("session-requests/topology", {signal}),
    failureMessage: "暂时无法读取交办拓扑。",
    onError(message, error, timedOut) { callbacks.onError(timedOut ? "读取交办超时。" : error.message || message); }});
}

function createCodeTokenBar(codeToken) {
  const bar = document.createElement("div");
  bar.id = "businessCodeToken";
  const holder = document.createElement("strong");
  holder.id = "businessCodeTokenHolder";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "true");
  const transfer = document.createElement("button");
  transfer.type = "button";
  transfer.id = "businessCodeTokenTransfer";
  transfer.className = "quiet";
  transfer.textContent = "转交";
  transfer.setAttribute("aria-haspopup", "dialog");
  transfer.setAttribute("aria-controls", "codeTokenDialog");
  transfer.setAttribute("aria-label", "转交代码修改权");
  transfer.addEventListener("click", () => codeToken.open());
  bar.append(status, transfer);
  let unsubscribe;
  function render(overview) {
    const name = overview?.holder || "暂不可用";
    if (holder.textContent === name) return;
    holder.textContent = name;
    status.replaceChildren("代码修改权", holder, overview?.holder ? "持有" : "");
  }
  return {
    show(stage) {
      // The phone stage moves between the activity drawer and the full page.
      if (bar.nextElementSibling !== stage) stage.before(bar);
      if (unsubscribe) return;
      unsubscribe = codeToken.subscribe(render);
      codeToken.refresh();
    },
    pause() {
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

export function createBusinessPage({api, openOverview, openSummaries, renderReply, onUnauthorized, onVoiceInput, isInteractiveChat, createCardMessages, sessionChat, codeToken}) {
  const byId = id => document.getElementById(id);
  const notices = [byId("businessNotice"), byId("phoneBusinessNotice")];
  const tokenBar = codeToken && createCodeTokenBar(codeToken);
  const voicePanel = byId("businessVoicePanel");
  const sessions = new Map();
  let topology, topologyKey, sources, sourcesKey, cursor, recentCount;
  let visible = false, frame = 0;
  let topologyError = "", overviewError = "", sourceError = "", handoffError = "";

  function showNotice() {
    const text = [topologyError, overviewError, sourceError, handoffError].filter(Boolean).join(" ");
    for (const notice of notices) {
      notice.textContent = text;
      notice.hidden = !text;
    }
  }

  const details = createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized, isInteractiveChat, createCardMessages,
    onPoolChanged() { dataFeed.refresh(); },
    onToggle(id, open) {
      desktopCanvas.toggleDetails(id, open);
    },
    onQueueChange() { if (canvas === phoneCanvas) schedulePaint(); },
  });
  const desktopCanvas = createBusinessCanvas({
    svg: byId("businessCanvas"),
    minimap: byId("businessMinimap"),
    details,
    sessionChat: sessionChat && {...sessionChat, latestActivity:id => {
      const row = sessions.get(id);
      return row?.latestActivity ?? row?.activity;
    }},
    mountArtifact,
    onVoiceInput: voicePanel && onVoiceInput,
    isInteractiveChat,
    voicePanel,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  const phoneCanvas = createBusinessCanvas({svg: byId("phoneBusinessCanvas"), readOnly: true,
    sharedDetails: details.get, mountArtifact});
  function mountArtifact(body, revision) {
    const request = new AbortController();
    body.textContent = "正在打开制品…";
    const failed = () => {
      if (!request.signal.aborted) body.textContent = "制品加载失败，请重新打开。";
    };
    Promise.all([api("artifacts/open?id=" + encodeURIComponent(revision.id), {signal: request.signal}),
      import("./artifact-viewer.js")]).then(([item, {createArtifactMedia}]) => {
      if (!request.signal.aborted) body.replaceChildren(createArtifactMedia(item, failed));
    }).catch(error => {
      if (!request.signal.aborted && error.status === 401) onUnauthorized();
      else failed();
    });
    return () => { request.abort(); body.replaceChildren(); };
  }
  let canvas = desktopCanvas;
  const playback = createBusinessPlayback({canvas: desktopCanvas});

  function paint() {
    frame = 0;
    if (!visible) return;
    const graph = businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount});
    details.reconcile(graph.nodes.filter(node => node.kind === "session").map(node => node.sessionId));
    if (canvas === phoneCanvas) {
      const queue = graph.nodes.find(node => node.id === "call-queue");
      if (queue) queue.subtitle = details.queueSummary().label;
    }
    canvas.update(graph);
  }
  function schedulePaint() {
    if (visible && !frame) frame = requestAnimationFrame(paint);
  }

  const overview = window.LoomSessionActivity.createEventFeed({
    openStream: openOverview, types: ["snapshot", "session"], onUnauthorized,
    onStatus(message) {
      if (message && !overviewError) {
        for (const id of sessions.keys()) sessions.set(id, {id, state: "unknown"});
        schedulePaint();
      }
      overviewError = message;
      details.setOverviewStatus(message);
      showNotice();
    },
    onFrame(type, payload) {
      const rows = type === "snapshot" ? payload.sessions : [payload];
      let changed = type === "snapshot";
      if (changed) sessions.clear();
      for (const row of rows) {
        const {id} = row;
        const previous = sessions.get(id);
        if (!previous || ["state", "modelLabel", "model", "effort", "fast", "contextPercent"].some(key => previous[key] !== row[key])) changed = true;
        sessions.set(id, row);
        details.updateSession(row, type === "session");
      }
      if (changed) schedulePaint();
    },
  });
  const requests = watchTopology({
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
    onError(message) {
      topologyError = message;
      if (topology?.active) {
        topology = {sessions: topology.sessions};
        topologyKey = undefined;
        schedulePaint();
      }
      showNotice();
    },
  });
  const dataFeed = watchFeed({
    fetchPage: signal => api("business/sources", {signal}), interval: 5000, onUnauthorized,
    failureMessage: "暂时无法更新业务数据。",
    onData(value) {
      sourceError = value.inventory ? "" : "暂时无法读取运行中的项目和程序名册。";
      showNotice();
      const key = JSON.stringify(value);
      if (key !== sourcesKey) {
        sources = value; sourcesKey = key;
        schedulePaint();
      }
    },
    onError(message) { sourceError = message; showNotice(); },
  });
  const handoffs = watchFeed({
    fetchPage: signal => api("business/handoffs" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), {signal}),
    onUnauthorized, failureMessage: "暂时无法更新交办记录。",
    onData(page) {
      cursor = page.cursor;
      if (recentCount !== page.recent.length) { recentCount = page.recent.length; schedulePaint(); }
      handoffError = "";
      showNotice();
      if (canvas === desktopCanvas) playback.update(page);
      return page.hasMore === true;
    },
    onError(message, error) {
      handoffError = message;
      if (error.status === 400 && cursor) { cursor = null; playback.reset(); }
      showNotice();
    },
  });

  byId("businessZoomIn").addEventListener("click", () => desktopCanvas.zoomBy(1.25));
  byId("businessZoomOut").addEventListener("click", () => desktopCanvas.zoomBy(1 / 1.25));
  byId("businessFit").addEventListener("click", () => desktopCanvas.fit());
  byId("businessReset").addEventListener("click", () => desktopCanvas.reset());

  function show(phone) {
    const next = phone ? phoneCanvas : desktopCanvas;
    if (canvas !== next) {
      hide();
      canvas = next;
    }
    tokenBar?.show(notices[phone ? 1 : 0].parentElement);
    if (visible) return;
    visible = true;
    canvas.resize();
    schedulePaint();
    showNotice();
    requests.start();
    overview.start();
    details.show(phone);
    dataFeed.start();
    handoffs.start();
  }
  function pause() {
    // A background browser tab keeps its mounted panel, editor and camera.
    if (!visible) return;
    visible = false;
    tokenBar?.pause();
    requests.stop();
    overview.stop();
    details.hide();
    dataFeed.stop();
    handoffs.stop();
    cursor = null;
    playback.reset();
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function hide() {
    pause();
    desktopCanvas.leaveDepth();
  }
  function reset() {
    hide();
    details.reset();
    sessions.clear();
    topology = topologyKey = undefined;
    sources = sourcesKey = recentCount = undefined;
    overviewError = topologyError = sourceError = handoffError = "";
    desktopCanvas.update({nodes: [], edges: []});
    phoneCanvas.update({nodes: [], edges: []});
  }
  return {show, hide, pause, reset, leaveChat: desktopCanvas.leaveChat, refreshChatEntries: schedulePaint, positionVoicePanel: desktopCanvas.positionVoicePanel};
}

function createBusinessSessionDetails({api, sessions, renderReply, openSummaries, onUnauthorized, onToggle, isInteractiveChat, createCardMessages, onQueueChange, onPoolChanged}) {
  const activities = new Set();
  const sharedFeedViews = new Set();
  let phoneCanvasVisible = false;
  let registered = [], queueView, jokeView;
  let visible = false, nextId = 0, overviewNotice = "", queueData, queueKey, queueNotice = "正在读取队列…";
  const emptyQueue = {current: null, waiting: []};

  function element(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value) el.textContent = value;
    return el;
  }
  function setText(el, value) {
    if (el.textContent !== value) el.textContent = value;
  }

  function paintActivity(id, view, roll) {
    const row = sessions.get(id);
    const state = view.poolState || row?.state;
    const latest = !view.readOnly && !overviewNotice && state === "running" && row?.latestActivity;
    const fallback = state === "draining" ? "完成后退场" : overviewNotice && !view.poolState ? "活动连接中断" : stateNames.get(state) || "状态未知";
    view.toggle.title = view.body.hidden ? id + " 活动记录：" + (latest?.title || fallback) : "收起会话详情";
    view.summary.update(latest || null, fallback,
      roll && view.body.hidden, false);
  }

  const queueFeed = window.LoomCallQueue.watch({api, endpoint: "session-call-queues", onUnauthorized,
    update(data) {
      const key = JSON.stringify(data);
      if (key !== queueKey) {
        queueKey = key; queueData = data; queueNotice = "";
        updateQueue(); onQueueChange();
      }
      return Object.values(data).some(queue => queue.current || queue.waiting.length);
    },
    unavailable() {
      queueData = queueKey = undefined;
      queueNotice = "暂时无法读取调用队列";
      updateQueue();
      onQueueChange();
    },
  });

  function closeDetails(toggle) {
    toggle.click();
    toggle.focus({preventScroll: true});
  }
  function createDetailTabs(name, entries, toggle, onSelect) {
    const tabs = element("div", "bc-session-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", name);
    tabs.hidden = true;
    let selected;
    function select(index) {
      selected = index;
      Array.from(tabs.children).forEach((button, i) => {
        button.setAttribute("aria-selected", String(i === index));
        button.tabIndex = i === index ? 0 : -1;
      });
      entries[index][1].setAttribute("aria-labelledby", tabs.children[index].id);
      onSelect(index);
    }
    entries.forEach(([label, panel], i) => {
      const tab = element("button", "", label);
      tab.type = "button";
      tab.id = toggle.getAttribute("aria-controls") + "-tab-" + i;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", panel.id);
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", tab.id);
      tab.addEventListener("click", () => {
        if (selected === i) closeDetails(toggle);
        else select(i);
      });
      tab.addEventListener("keydown", event => {
        const count = entries.length;
        const index = {ArrowLeft: (i + count - 1) % count, ArrowRight: (i + 1) % count, Home: 0, End: count - 1}[event.key];
        if (index == null) return;
        event.preventDefault();
        if (selected !== index) select(index);
        tabs.children[index].focus();
      });
      tabs.append(tab);
    });
    return {tabs, select};
  }
  function bindEscape(toggle, body, controls = toggle) {
    function close(event) {
      if (event.defaultPrevented || event.key !== "Escape" || body.hidden) return;
      event.preventDefault();
      closeDetails(toggle);
    }
    for (const target of [controls, body]) target.addEventListener("keydown", close);
  }

  function headerTabs(body, label, name, entries, onSelect) {
    const controls = element("div", "bc-tab-controls");
    const toggle = readerToggle(body, label, controls);
    const {tabs, select} = createDetailTabs(name, entries, toggle, onSelect);
    const tabRow = element("div", "bc-tab-row");
    tabs.hidden = false;
    tabRow.hidden = true;
    tabRow.append(tabs);
    controls.append(toggle, tabRow);
    return {controls, toggle, tabRow, select};
  }

  function createConversation(id, body) {
    const scroll = element("div", "message-scroll");
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", id + " 聊天记录");
    const history = element("div", "history");
    const more = element("button", "quiet load-history", "加载更早的消息");
    more.type = "button";
    more.hidden = true;
    const notice = element("p", "activity-message");
    notice.setAttribute("role", "status");
    const list = element("ol", "message-list");
    const jump = element("button", "quiet jump", "回到最新消息");
    jump.type = "button";
    jump.hidden = true;
    history.append(more, notice, list);
    scroll.append(history);
    body.append(scroll, jump);
    const messages = createCardMessages(id, list);
    let latest, before, pending, registeredChat, pinnedTop, loaded = false, following = true;
    function status(text) { setText(notice, text); notice.hidden = !text; }
    function bottom() {
      if (!scroll.clientHeight) return;
      scroll.scrollTop = scroll.scrollHeight;
      pinnedTop = scroll.scrollTop;
      following = true;
      jump.hidden = true;
    }
    const layout = new ResizeObserver(() => {
      if (following) bottom();
    });
    async function earlier() {
      if (pending || before == null) return;
      const request = pending = new AbortController();
      more.disabled = true;
      const timeout = setTimeout(() => request.abort(), 15000);
      try {
        const page = await messages.read("history?before=" + before, request.signal);
        if (request !== pending) return;
        const anchor = list.firstElementChild, top = anchor?.offsetTop;
        messages.prepend(page.messages);
        before = page.nextBefore;
        more.hidden = before == null;
        more.textContent = "加载更早的消息";
        if (anchor?.isConnected) scroll.scrollTop += anchor.offsetTop - top;
      } catch (error) {
        if (request !== pending) return;
        if (error.status === 401) onUnauthorized();
        else more.textContent = "重试加载更早的消息";
      } finally {
        clearTimeout(timeout);
        if (request === pending) { pending = undefined; more.disabled = false; }
      }
    }
    more.addEventListener("click", earlier);
    jump.addEventListener("click", bottom);
    scroll.addEventListener("scroll", () => {
      // A scroll event from our last pin can arrive after the content has grown.
      if (!scroll.clientHeight || scroll.scrollTop === pinnedTop) return;
      pinnedTop = undefined;
      following = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
      jump.hidden = following;
      if (!following && scroll.scrollTop < 96) earlier();
    });
    const feed = watchFeed({onUnauthorized, interval: 2000, failureMessage: "暂时无法读取对话，正在重试。",
      async fetchPage(signal) {
        const state = await messages.read("state", signal), missed = [];
        let cursor = state.nextBefore;
        while (latest != null && cursor > latest + 1) {
          const page = await messages.read("history?before=" + cursor, signal);
          missed.push(page.messages);
          cursor = page.nextBefore;
        }
        const batches = [...missed.reverse(), state.messages, state.olderActiveMessages,
          state.olderSuspendedMessages, state.olderLatestReplyMessages, ...messages.groups(state.olderProgressMessages ?? [])];
        const sequence = messages.olderSequence(batches);
        const older = sequence == null ? null : await messages.read("history?before=" + (sequence + 1), signal);
        return {state, batches, older};
      },
      onData({state, batches, older}) {
        if (!loaded) before = state.nextBefore;
        loaded = true;
        messages.render(batches, older, state);
        latest = state.messages.at(-1)?.sequence;
        more.hidden = before == null;
        status(list.childElementCount ? "" : "暂无对话");
        if (following) bottom();
      },
      onError: status,
    });
    function stop() {
      layout.disconnect();
      feed.stop();
      pending?.abort();
      pending = undefined;
      more.disabled = false;
      for (const audio of body.querySelectorAll("audio")) audio.pause();
    }
    return {
      show(registered) {
        if (registered) {
          if (!loaded && !registeredChat) status("正在读取对话…");
          layout.observe(scroll);
          layout.observe(history);
          feed.start();
        } else if (registeredChat !== false) {
          stop();
          messages.dispose();
          latest = before = undefined;
          pinnedTop = undefined;
          following = true;
          loaded = false;
          more.hidden = jump.hidden = true;
          status("此会话尚未接入网页聊天。");
        }
        registeredChat = registered;
      },
      hide: stop,
      dispose() { stop(); messages.dispose(); },
    };
  }

  function createActivity(node, {toggleDetails, readOnly}) {
    const id = node.sessionId;
    const isVisible = () => readOnly ? phoneCanvasVisible : visible;
    const controls = element("div", "bc-session-controls bc-tab-row");
    const toggle = element("button", "bc-detail-toggle bc-activity-toggle");
    const body = element("div", "bc-detail-body bc-session-body");
    body.id = "business-session-" + (++nextId);
    body.hidden = true;
    toggle.type = "button";
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    const summary = window.LoomSessionActivity.createRollingSummary();
    const arrow = LoomIcons.create("chevron-down", "activity-card-chevron");
    const name = element("span", "sr-only", "展开 " + id + " 会话详情 ");
    toggle.append(name, summary.element, arrow);

    const activity = element("div", "bc-activity-body chat-activity-panel");
    const chat = node.poolState ? null : element("div", "bc-conversation-body");
    const footer = element("div", "bc-session-footer");
    activity.id = body.id + "-activity";
    if (chat) {
      chat.id = body.id + "-chat";
      body.append(chat);
    }
    body.append(activity, footer);
    const history = window.LoomSessionActivity.createTranscript({api, renderReply, onUnauthorized, body: activity,
      sessionId: id, showToolFooter: false, openSummaries: id === "main" ? (signal, cursor) => openSummaries(signal, cursor, id) : undefined});
    const views = chat ? [["对话", chat], ["活动", activity]] : [["活动", activity]];
    let selected, reader;
    function sync() {
      const open = isVisible() && !body.hidden;
      activity.hidden = selected !== activity;
      if (chat) chat.hidden = selected !== chat;
      if (open && !activity.hidden) history.show(); else history.hide();
      if (open && chat && !chat.hidden) {
        reader ??= createConversation(id, chat);
        reader.show(isInteractiveChat(id));
      } else reader?.hide();
    }
    const {tabs, select} = createDetailTabs("会话视图", views, toggle, index => {
      selected = views[index][1];
      sync();
    });
    controls.append(tabs, toggle);
    select(0);
    const view = {id, readOnly, controls, toggle, body, summary, history, sync, isVisible, update(node) {
      if (view.poolState === node.poolState) return;
      view.poolState = node.poolState;
      paintActivity(id, view, false);
    }, dispose() { activities.delete(view); history.reset(); reader?.dispose(); }};
    activities.add(view);
    toggle.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      tabs.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      name.textContent = (open ? "收起 " : "展开 ") + id + " 会话详情 ";
      if (open) footer.append(summary.element);
      else toggle.insertBefore(summary.element, arrow);
      paintActivity(id, view, false);
      toggleDetails(node.id, open);
      history.disclosure(open);
      if (open) sync(); else select(0);
    });
    bindEscape(toggle, body, controls);
    paintActivity(id, view, false);
    return view;
  }

  function createQueueGroup(id) {
    const card = window.LoomCallQueue.createCard({id, element, setText, refresh: queueFeed.refresh,
      panelId: "business-session-queue-" + (++nextId)});
    const root = card.root, toggle = root.querySelector(".queue-toggle"), panel = root.querySelector(".queue-panel");
    root.classList.add("bc-queue-group");
    root.dataset.session = id;
    setText(toggle.querySelector(".rail-panel-title"), id);
    const idle = element("span", "bc-queue-idle");
    toggle.insertBefore(idle, toggle.lastElementChild);
    const group = {card, root, toggle, panel, idle, manual: false};
    toggle.addEventListener("click", () => { group.manual = true; updateQueue(); });
    root.addEventListener("keydown", e => {
      if (e.key === "Escape" && e.defaultPrevented) { group.manual = true; updateQueue(); }
    });
    return group;
  }

  function queueSummary() {
    const queues = Object.values(queueData || {});
    const current = queues.filter(queue => queue.current).length;
    const waiting = queues.reduce((count, queue) => count + queue.waiting.length, 0);
    const count = new Set([...registered, ...Object.keys(queueData || {})]).size + " 个会话";
    const status = queueNotice || (waiting || current ? current + " 项进行中，" + waiting + " 项等待" : "暂无调用");
    const title = count + "，" + status;
    return {label: waiting || current ? status : queueNotice || title, title, count, current, waiting};
  }

  function updateQueue() {
    if (!queueView) return;
    const {body, summary, empty, groups} = queueView;
    const known = new Set([...registered, ...Object.keys(queueData || {})]);
    const ids = [...known].sort((a, b) =>
      a === b ? 0 : a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b));
    let previous = empty;
    for (const id of ids) {
      const queue = queueData && (Object.hasOwn(queueData, id) ? queueData[id] : emptyQueue);
      if (body.hidden) continue;
      let group = groups.get(id);
      if (!group) { group = createQueueGroup(id); groups.set(id, group); }
      const busy = Boolean(queue?.current || queue?.waiting.length);
      if (!group.manual) {
        group.panel.hidden = !busy;
        group.toggle.setAttribute("aria-expanded", String(busy));
      }
      group.card.update(queue, queueNotice);
      setText(group.idle, queueNotice || "暂无调用");
      group.idle.hidden = busy || !group.panel.hidden;
      if (previous.nextElementSibling !== group.root) previous.after(group.root);
      previous = group.root;
    }
    for (const [id, group] of groups) if (!known.has(id)) {
      if (group.root.contains(document.activeElement)) queueView.toggle.focus({preventScroll: true});
      group.root.remove();
      groups.delete(id);
    }
    empty.hidden = ids.length !== 0;
    if (!ids.length) setText(empty, queueNotice || "暂无已登记会话");
    const {label, title, count, current, waiting} = queueSummary();
    setText(summary, body.hidden ? label : queueNotice || count);
    queueView.counts.hidden = Boolean(queueNotice) || !queueData || !ids.length;
    setText(queueView.activeCount, String(current));
    setText(queueView.waitingCount, String(waiting));
    queueView.toggle.title = title;
  }

  function createQueue() {
    const toggle = element("button", "bc-detail-toggle bc-queue-toggle");
    toggle.type = "button";
    const body = element("div", "bc-detail-body queue-panel bc-queue-body");
    body.id = "business-shared-queue";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", "各会话的调用队列");
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    const summary = element("span", "bc-queue-summary");
    const arrow = LoomIcons.create("chevron-down", "activity-card-chevron");
    toggle.append(element("span", "sr-only", "调用队列 "), summary, arrow);
    const content = element("div", "bc-queue-groups");
    const empty = element("div", "queue-empty bc-queue-no-sessions", "正在读取队列…");
    const counts = factList(["进行中", 0], ["等待中", 0]);
    counts.classList.add("bc-queue-counts");
    const [activeCount, waitingCount] = counts.querySelectorAll("dd");
    content.append(counts, empty);
    body.append(content);
    queueView = {toggle, body, summary, empty, counts, activeCount, waitingCount, groups: new Map()};
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      updateQueue();
      onToggle("call-queue", !body.hidden);
      if (!body.hidden) queueFeed.refresh();
    });
    bindEscape(toggle, body);
    updateQueue();
    return queueView;
  }

  function readerToggle(body, label, controls) {
    const toggle = element("button", "bc-detail-toggle bc-reader-toggle");
    toggle.type = "button";
    toggle.append(LoomIcons.create("chevron-down", "queue-chevron"));
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", label);
    bindEscape(toggle, body, controls);
    return toggle;
  }

  function programPanel(node, {toggleDetails, readOnly}, name, label) {
    const body = element("section", "bc-detail-body bc-program-panel bc-" + name);
    body.id = name + "-" + (readOnly ? "phone" : "desktop");
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("aria-label", label);
    const toggle = readerToggle(body, "展开" + label);
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + label);
      toggleDetails(node.id, !body.hidden);
    });
    return {toggle, body};
  }

  function createProgramCatalog(node, actions) {
    const {body, toggle} = programPanel(node, actions, "program-catalog", "业务程序名册");
    const list = element("ul");
    const empty = element("p", "", "暂无已接入的业务程序。");
    body.append(list, empty);
    let signature;
    function update(next) {
      const key = JSON.stringify(next.programs);
      if (key === signature) return;
      signature = key;
      list.replaceChildren(...next.programs.map(program => {
        const row = element("li");
        row.append(element("strong", "", program.name), element("span", "", program.status));
        if (program.description) row.append(element("p", "", program.description));
        return row;
      }));
      empty.hidden = next.programs.length > 0;
    }
    return {toggle, body, update};
  }

  function createDecisions(node, actions) {
    const {toggle, body} = programPanel(node, actions, "decisions", "语义决策用量");
    const periods = element("div","bc-decision-periods");
    periods.setAttribute("role","group");
    periods.setAttribute("aria-label","统计周期");
    const content = element("div");
    let period = "today", data, last;
    const names = {board:"画板讲解", "world-event":"新闻类别与风险", "world-framing":"媒体报道倾向", general:"通用调用"};
    for (const [id,label] of [["today","今日"],["month","本月"],["total","累计"]]) {
      const button = element("button","",label);
      button.type = "button";
      button.dataset.period = id;
      button.addEventListener("click", () => { period = id; render(); });
      periods.append(button);
    }
    const model = element("span","bc-decision-model");
    periods.append(model);
    body.append(periods,content);
    function render() {
      setText(model, data?.model?.replace(/^typesafe\/jev-/, "Jev ") ?? "");
      for (const b of periods.querySelectorAll("button")) b.setAttribute("aria-pressed",String(b.dataset.period === period));
      const summary = data?.[period];
      if (!summary) { setText(content, "用量暂不可用"); return; }
      const table = element("table");
      table.setAttribute("aria-label","按来源统计语义决策");
      const row = table.createTHead().insertRow();
      for (const label of ["来源","调用","判断","费用","平均耗时"]) row.append(element("th","",label));
      const tbody = table.createTBody();
      function add(target, label, item) {
        const r = target.insertRow();
        r.append(element("th","",label));
        for (const value of [item.calls,item.judgments,decisionCost(item),decisionTime(item)])
          r.insertCell().textContent = value;
        if (item.failures || target === table.tFoot) {
          const note = target.insertRow().insertCell();
          note.colSpan = 5;
          note.className = "bc-model-note";
          note.textContent = "失败 " + item.failures + " 次，含超时 " + item.timeouts + " 次";
        }
      }
      for (const group of data.sources) add(tbody, names[group.id] || group.id, group[period]);
      add(table.createTFoot(),"合计",summary);
      const since = data.since ? new Date(data.since).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}) + " 起统计" : "尚无调用";
      content.replaceChildren(table, element("p","bc-model-note",since + "，按北京时间汇总。一次调用可返回多个判断。平均耗时包含失败请求。"));
      if (summary.unpriced) content.append(element("p","bc-model-note","* 费用只含已回报的美元金额，" + summary.unpriced + " 次请求未返回费用。"));
    }
    return {toggle,body,update(next) {
      const signature = JSON.stringify(next.decisions ?? null);
      if (last === signature) return;
      last = signature;
      data = next.decisions;
      render();
    }};
  }

  function createWorldTextPool(node, actions) {
    const {toggle, body} = programPanel(node, actions, "world-text", "World Monitor 模型调用");
    const duration = ms => ms < 1000 ? Math.round(ms) + " 毫秒" : (ms/1000).toLocaleString("zh-CN",{maximumFractionDigits:1}) + " 秒";
    function metrics(title, unit) {
      const section = element("section","bc-model-metrics");
      section.append(element("h4","",title));
      const dl = element("dl");
      const values = ["累计调用","成功返回","平均返回耗时","平均每次返回"].map(label => {
        const cell = element("div"), value = element("dd");
        cell.append(element("dt","",label),value);
        dl.append(cell);
        return value;
      });
      const status = element("p","bc-model-status");
      section.append(dl,status);
      body.append(section);
      return (data, summary) => {
        const avg = data?.succeeded > 0;
        const results = [data?.calls, data?.succeeded, avg ? duration(data.elapsedMs/data.succeeded) : null,
          avg ? (data.output/data.succeeded).toLocaleString("zh-CN",{maximumFractionDigits:1}) + " " + unit : null];
        results.forEach((v,i) => setText(values[i],v == null ? "—" : String(v)));
        setText(status, data ? summary + " · " + data.failed + " 失败 · " + data.interrupted + " 中断" : "统计暂不可用");
      };
    }
    const textMetrics = metrics("Loom 文字会话","字符");
    const embeddingMetrics = metrics(WORLD_VECTOR_NAME,"条向量");
    body.append(element("p","bc-model-note","平均值按成功结果计算，耗时包含排队。文字统计含已有任务，向量统计从接入 Loom 起累计。Jev 新闻判断的用量见「语义决策」。"));
    body.append(element("h4","bc-pool-heading","文字会话并发设置"));
    const notice = element("p", "bc-pool-notice");
    notice.setAttribute("role", "status");
    body.append(notice);
    const rows = new Map();
    const controller = new AbortController();
    function createRow(group) {
      const form = element("form", "bc-pool-row");
      const label = element("label", "", group.id.charAt(0).toUpperCase() + group.id.slice(1) + " Medium");
      const model = element("small", "", group.model);
      const stats = element("span");
      const count = element("input");
      count.type = "number"; count.min = "0"; count.max = "10"; count.required = true;
      count.id = body.id + "-" + group.id;
      label.htmlFor = count.id;
      count.setAttribute("aria-label", label.textContent + " 会话数量");
      const save = element("button", "quiet", "应用");
      save.type = "submit";
      form.append(label, model, stats, count, save);
      body.insertBefore(form, notice);
      let desired = group.desired, editing = false, saving = false;
      function changed() {
        return count.validity.valid && count.valueAsNumber !== desired;
      }
      count.addEventListener("input", () => {
        editing = true;
        save.disabled = !changed();
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (saving || !changed()) return;
        saving = true;
        count.disabled = save.disabled = true;
        const quantity = count.valueAsNumber;
        setText(notice, "正在调整 " + label.textContent + "…");
        try {
          await api("business/world-monitor/pool", {method:"POST", signal:controller.signal,
            headers:{"Content-Type":"application/json"}, body:JSON.stringify({group:group.id, desired:quantity})});
          if (controller.signal.aborted) return;
          desired = quantity;
          editing = false;
          setText(notice, label.textContent + " 已设为 " + quantity + " 个会话。");
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error.status === 401) onUnauthorized();
          else setText(notice, error.fromLoom ? error.message : "调整结果未确认，请核对数量后重试。");
        } finally {
          saving = false;
          count.disabled = false;
          save.disabled = !changed();
          if (!controller.signal.aborted) onPoolChanged();
        }
      });
      return {form, update(next) {
        desired = next.desired;
        if (!editing && !saving) count.value = String(desired);
        const idle = next.workers.filter(worker => worker.state === "idle").length;
        const draining = next.workers.filter(worker => worker.state === "draining").length;
        setText(stats, (Number.isFinite(next.calls) ? next.calls + " 次调用 · " : "") +
          idle + " 空闲 · " + next.running + " 在办 · " + next.queued + " 排队" +
          (draining ? " · " + draining + " 完成后退场" : ""));
        save.disabled = saving || !changed();
      }};
    }
    return {toggle, body, dispose() { controller.abort(); }, update(next) {
      const groups = next.poolGroups;
      const totals = groups.length && groups.every(g => Number.isFinite(g.calls))
        ? Object.fromEntries(["calls","succeeded","failed","interrupted","elapsedMs","characters","running","queued","desired"]
          .map(k => [k,groups.reduce((sum,g) => sum+g[k],0)])) : null;
      textMetrics(totals && {...totals,output:totals.characters}, totals && totals.running + "/" + totals.desired + " 在办 · " + totals.queued + " 排队");
      const emb = next.embeddings;
      embeddingMetrics(emb && {...emb,output:emb.vectors}, emb && emb.running + "/" + emb.capacity + " 在办 · " + emb.queued + " 排队");
      if (!next.poolGroups.length) setText(notice, "暂时无法读取会话数量。");
      else if (notice.textContent === "暂时无法读取会话数量。") setText(notice, "");
      const present = new Set();
      for (const group of next.poolGroups) {
        present.add(group.id);
        if (!rows.has(group.id)) rows.set(group.id, createRow(group));
        rows.get(group.id).update(group);
      }
      for (const [id, row] of rows) if (!present.has(id)) { row.form.remove(); rows.delete(id); }
    }};
  }

  function createGlobalReminders(node, {toggleDetails, readOnly}) {
    const body = element("section", "bc-detail-body bc-reminders");
    body.id = "global-reminders-" + (readOnly ? "phone" : "desktop");
    body.hidden = true;
    body.setAttribute("aria-label", node.title);
    const toggle = readerToggle(body, "展开全局提醒");
    const editor = createReminderEditor(body, readOnly);
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + node.title);
      toggleDetails(node.id, !body.hidden);
      editor.syncFeed();
    });
    return {toggle, body, ...editor};
  }

  function createReminderEditor(body, phone, projectId) {
    const scoped = projectId !== undefined;
    const route = scoped ? "business/project-reminders?project=" + encodeURIComponent(projectId) : "business/global-reminders";
    const heading = element("div", "bc-reminder-heading");
    const add = element("button", "quiet bc-reminder-add", "添加提醒");
    const title = element("strong", "", scoped ? "项目提醒" : "已保存的提醒");
    heading.append(title, add);
    const scope = scoped && element("p", "bc-reminder-scope");
    const list = element("ul", "bc-reminder-list");
    list.setAttribute("aria-label", "已保存的提醒");
    const empty = element("p", "bc-reminder-empty", "暂无已保存的提醒");
    const form = element("form", "bc-reminder-form");
    const label = element("label");
    const editor = element("textarea");
    editor.id = body.id + "-editor";
    label.htmlFor = editor.id;
    editor.rows = 2;
    editor.placeholder = scoped ? "例如，发布前先查项目部署手册" : "例如：知乎文章必须通过浏览器打开";
    const notice = element("p", "bc-reminder-notice");
    notice.setAttribute("role", "status");
    const actions = element("div", "bc-reminder-actions");
    const save = element("button", "primary", "保存");
    const cancel = element("button", "quiet", "取消");
    const remove = element("button", "quiet bc-reminder-remove", "删除此条");
    save.type = "submit";
    add.type = cancel.type = remove.type = "button";
    actions.append(save, cancel, remove);
    form.append(label, editor, actions);
    body.append(heading);
    if (scope) body.append(scope);
    body.append(form, notice, empty, list);
    let saved, draft, request, message = "", readError = "", awaitingLatest = false;

    function stale() { return draft && draft.revision !== saved.revision; }
    function edit(index) {
      if (!stale()) editor.value = index === null ? "" : saved.items[index];
      draft = {index, revision:saved.revision};
      message = "";
      paint();
      editor.focus();
    }
    function showRows(data) {
      if (saved?.revision === data.revision) return;
      saved = data;
      list.replaceChildren(...saved.items.map((text, index) => {
        const row = element("li");
        const button = element("button", "quiet", "修改");
        button.type = "button";
        button.addEventListener("click", () => edit(index));
        row.append(element("span", "", text), button);
        return row;
      }));
    }
    function paint() {
      const conflict = stale();
      const locked = !saved || !!request || awaitingLatest;
      empty.hidden = !saved || saved.items.length > 0;
      form.hidden = !draft;
      editor.disabled = cancel.disabled = !!request;
      const choosing = !draft || conflict;
      add.disabled = locked || !choosing;
      setText(add, conflict ? "将草稿另存为新提醒" : "添加提醒");
      for (const [index, row] of Array.from(list.children).entries()) {
        const button = row.lastElementChild;
        button.disabled = locked || !choosing;
        setText(button, conflict ? "选用此条" : "修改");
        button.setAttribute("aria-label", (conflict ? "选用" : "修改") + "第 " + (index + 1) + " 条提醒");
      }
      if (draft) {
        const adding = draft.index === null;
        setText(label, adding ? "添加提醒（每行一条）" : "修改第 " + (draft.index + 1) + " 条提醒");
        save.disabled = locked || conflict || !editor.value.trim() || (!adding && editor.value.trim() === saved.items[draft.index]);
        remove.hidden = adding;
        remove.disabled = locked || conflict;
      }
      setText(notice, readError || (conflict ? "列表已更新。草稿已保留，请重新选择要修改的提醒，或另存为新提醒。" : message) ||
        (saved ? "" : "正在读取提醒…"));
    }
    function receive(data) {
      readError = "";
      if (draft?.submitted && JSON.stringify(draft.submitted) === JSON.stringify(data.items)) {
        draft = null;
        message = "已保存";
      }
      showRows(data);
      awaitingLatest = false;
      paint();
    }
    const feed = watchFeed({fetchPage: signal => api(route, {signal}), onUnauthorized, interval:15000,
      failureMessage:scoped ? "暂时无法读取项目提醒。" : "暂时无法读取全局提醒。",
      onData:receive, onError(text) { readError = text; paint(); }});
    function syncFeed() {
      if (!body.hidden && !request && (phone ? phoneCanvasVisible : visible)) feed.start();
      else feed.stop();
    }
    add.addEventListener("click", () => edit(null));
    editor.addEventListener("input", () => { delete draft.submitted; message = ""; paint(); });
    cancel.addEventListener("click", () => {
      const index = draft.index;
      draft = null; message = ""; paint();
      (list.children[index]?.lastElementChild || add).focus();
    });
    form.addEventListener("submit", event => { event.preventDefault(); if (!save.disabled) persist(false); });
    remove.addEventListener("click", () => persist(true));
    async function persist(deleting) {
      const items = saved.items.slice();
      const index = draft.index ?? items.length;
      const lines = deleting ? [] : editor.value.split("\n").map(line => line.trim()).filter(Boolean);
      items.splice(index, draft.index === null ? 0 : 1, ...lines);
      draft.submitted = items;
      const controller = new AbortController();
      request = controller; syncFeed(); message = "正在保存…"; paint();
      let succeeded = false;
      try {
        const next = await api(route, {method:"POST", signal:controller.signal,
          headers:{"Content-Type":"application/json"}, body:JSON.stringify({revision:draft.revision, items})});
        if (controller.signal.aborted) return;
        showRows(next); draft = null; succeeded = true; message = deleting ? "已删除" : "已保存";
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) onUnauthorized();
        awaitingLatest = error.status === 409;
        message = awaitingLatest ? "其他窗口已更新，正在读取…" : error.message || "保存结果未确认。";
      } finally {
        if (!controller.signal.aborted) {
          request = null; paint(); syncFeed();
          if (succeeded && !body.hidden) (list.children[index]?.lastElementChild || add).focus({preventScroll:true});
        }
      }
    }
    const view = {syncFeed, updateScope(ids) {
      if (scope) setText(scope, ids?.length ? "下次调用时提醒 " + ids.join("、") + "。" :
        "暂无关联会话。可以先保存提醒，关联后生效。");
    }, dispose() {
      request?.abort(); feed.stop(); sharedFeedViews.delete(view);
    }};
    sharedFeedViews.add(view);
    paint();
    return view;
  }

  function createSessionBrowsers(node, {toggleDetails, readOnly}) {
    const body = element("section", "bc-detail-body bc-session-browsers");
    body.id = "session-browsers-" + (readOnly ? "phone" : "desktop");
    body.hidden = true;
    body.setAttribute("aria-label", "会话浏览器登记");
    const toggle = readerToggle(body, "展开会话浏览器");
    const list = element("div"), notice = element("p");
    notice.setAttribute("role", "status");
    body.append(notice, list);
    let rows = [], signature, request, message = "", readError = "", loaded = false;

    function paint() {
      setText(notice, readError || message || (!loaded ? "正在读取登记…" : !rows.length ? "暂无会话。" : ""));
      const key = JSON.stringify([rows, request?.session]);
      if (key === signature) return;
      signature = key;
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.session;
      list.replaceChildren(...rows.map(row => {
        const item = element("article");
        const status = row.port == null ? "端口待分配" : row.running ? "运行中" : "未连接";
        const head = element("div", "bc-browser-registration");
        head.append(element("strong", "", row.session), stateLabel(status, row.running ? "running" : "idle"));
        item.append(head, factList(["端口", row.port], ["配置目录", row.profile]));
        if (row.launchable && !row.running) {
          const button = element("button", "quiet", request?.session === row.session ? "启动中…" : "启动");
          button.type = "button";
          button.dataset.session = row.session;
          button.setAttribute("aria-label", "启动 " + row.session + " 的浏览器");
          button.disabled = !!request;
          item.append(button);
        }
        return item;
      }));
      if (focused) [...list.querySelectorAll("button")].find(button => button.dataset.session === focused)?.focus({preventScroll:true});
    }
    const feed = watchFeed({fetchPage: signal => api("business/session-browsers", {signal}), onUnauthorized,
      interval:5000, failureMessage:"暂时无法读取会话浏览器登记。",
      onData(data) { rows = data.sessions; loaded = true; readError = ""; paint(); },
      onError(error) { readError = error; paint(); }
    });
    function syncFeed() {
      if (!body.hidden && !request && (readOnly ? phoneCanvasVisible : visible)) feed.start();
      else feed.stop();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + "会话浏览器");
      toggleDetails(node.id, !body.hidden);
      if (!body.hidden && !request) message = "";
      paint();
      syncFeed();
    });
    list.addEventListener("click", async event => {
      const button = event.target.closest("button");
      if (!button || button.disabled || request) return;
      const session = button.dataset.session;
      const controller = new AbortController();
      request = {session, controller};
      message = "正在启动 " + session + "…";
      syncFeed();
      paint();
      try {
        const opened = await api("business/session-browsers", {method:"POST", signal:controller.signal,
          headers:{"Content-Type":"application/json"}, body:JSON.stringify({session})});
        if (controller.signal.aborted) return;
        rows = rows.map(row => row.session === session ? {...row, ...opened} : row);
        message = session + " 的浏览器已在 Loom 主机上启动。";
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error.status === 401) onUnauthorized();
        else message = error.fromLoom ? error.message : "启动结果未确认，请核对会话状态后重试。";
      } finally {
        if (!controller.signal.aborted) { request = null; paint(); syncFeed(); }
      }
    });
    const view = {toggle, body, syncFeed, dispose() {
      request?.controller.abort(); feed.stop(); sharedFeedViews.delete(view);
    }};
    sharedFeedViews.add(view);
    return view;
  }

  function createJoke(node) {
    const body = element("section", "bc-detail-body bc-joke-body");
    body.id = "business-joke-runs";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("aria-label", "笑话运行记录");
    const controls = element("div", "bc-joke-controls");
    const toggle = readerToggle(body, "展开笑话运行记录");
    const play = element("button", "bc-detail-toggle bc-joke-play");
    play.type = "button";
    play.append(LoomIcons.create("play"));
    controls.append(play, toggle);
    const notice = element("p");
    notice.setAttribute("role", "status");
    const history = element("div");
    body.append(notice, history);
    let rows, signature, retryId, submitting, readError = "", submitError = "";
    const active = () => rows?.some(row => row.status === "running");
    function paint() {
      const busy = active() || Boolean(submitting);
      play.disabled = busy || !node.jokeReady;
      play.setAttribute("aria-label", !node.jokeReady ? "LoomJoke 尚未就绪" : busy ? "正在讲笑话" : "运行 LoomJoke 讲个笑话");
      setText(notice, submitError || readError || (submitting ? "正在提交…" : active() ? "等待 main 返回笑话…" :
        rows === undefined ? "正在读取运行记录…" : rows.length ? "" : "还没有运行记录。"));
      const key = JSON.stringify(rows);
      if (signature === key) return;
      signature = key;
      history.replaceChildren(...(rows ?? []).map(row => {
        const entry = element("article");
        const time = new Date(row.startedAt).toLocaleString("zh-CN", {hour12: false});
        const label = {running: "运行中", completed: "已完成", failed: "失败"}[row.status];
        const header = element("div", "bc-joke-meta"), stamp = element("time", "", time);
        stamp.dateTime = row.startedAt;
        header.append(stateLabel(label, row.status), stamp);
        entry.append(header);
        if (row.text || row.error) entry.append(element("p", "bc-joke-text", row.text || row.error));
        return entry;
      }));
    }
    const feed = watchFeed({fetchPage: signal => api("business/joke-runs", {signal}), onUnauthorized,
      failureMessage: "暂时无法读取笑话运行记录。",
      onData(data) {
        rows = data.runs;
        if (retryId && rows.some(row => row.id === retryId)) { retryId = null; submitError = ""; }
        readError = "";
        paint();
        syncFeed();
      },
      onError(message) { readError = message; paint(); },
    });
    function syncFeed() {
      if (visible && !submitting && (!body.hidden || active())) feed.start();
      else feed.stop();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + "笑话运行记录");
      onToggle(node.id, !body.hidden);
      syncFeed();
    });
    play.addEventListener("click", async () => {
      if (play.disabled) return;
      const request = new AbortController();
      submitting = request;
      retryId ??= crypto.randomUUID();
      submitError = readError = "";
      if (body.hidden) toggle.click();
      syncFeed();
      paint();
      try {
        const {run} = await api("business/joke-runs", {method: "POST", signal: request.signal,
          headers: {"Content-Type": "application/json"}, body: JSON.stringify({id: retryId})});
        rows = [run, ...(rows ?? []).filter(row => row.id !== run.id)].slice(0, 8);
        retryId = null;
      } catch (error) {
        if (request.signal.aborted) return;
        if (error.status === 401) onUnauthorized();
        else submitError = error.fromLoom ? error.message : "未确认是否提交成功，可再次点击播放核对。";
      } finally {
        if (!request.signal.aborted) { submitting = null; paint(); syncFeed(); }
      }
    });
    return {toggle, controls, controlsWidth: 74, body, syncFeed, update(next) { node = next; paint(); },
      dispose() { submitting?.abort(); feed.stop(); jokeView = undefined; }};
  }

  function createProject(node, {toggleDetails, openArtifact, readOnly}) {
    const body = element("section", "bc-detail-body bc-project-body");
    body.id = "business-project-" + (++nextId);
    body.hidden = true;
    const panel = element("div", "bc-project-content");
    panel.id = body.id + "-content";
    panel.tabIndex = 0;
    const reminders = element("div", "bc-project-content bc-reminders");
    reminders.id = body.id + "-reminders";
    reminders.tabIndex = 0;
    reminders.hidden = true;
    body.append(panel, reminders);
    const names = ["制品", "资料", "快照"];
    let selected = 0, pending, selectedMaterial, editor;
    function syncReminders() {
      const showing = selected === names.length;
      panel.hidden = showing;
      reminders.hidden = !showing || body.hidden;
      if (!reminders.hidden && !editor) {
        editor = createReminderEditor(reminders, readOnly, node.project.id);
        editor.updateScope(node.project.sessionIds);
      }
      editor?.syncFeed();
    }
    function cancel() { pending?.abort(); pending = null; }
    async function showDescription(material) {
      const back = element("button", "quiet", "返回资料列表");
      back.type = "button";
      back.addEventListener("click", () => {
        selectedMaterial = null;
        read();
        [...panel.querySelectorAll("[data-material]")].find(button => button.dataset.material === material.id)?.focus();
      });
      const heading = element("h3", "", material.name + "的资料说明");
      const status = element("p", "", "正在读取资料说明…");
      status.setAttribute("role", "status");
      panel.replaceChildren(back, heading, status);
      back.focus({preventScroll:true});
      const request = pending = new AbortController();
      try {
        const params = new URLSearchParams({project:node.project.id, material:material.id});
        const {entry} = await api("business/material-description?" + params, {signal:request.signal});
        if (pending !== request) return;
        if (!entry) { status.textContent = "这份资料尚未登记资料说明。"; return; }
        const download = element("a", "", "下载原文件");
        download.href = entry.url + "?download=1";
        download.download = entry.name;
        status.replaceWith(download);
        if (entry.previewable) {
          const frame = element("iframe", "bc-description-frame");
          frame.title = heading.textContent;
          frame.src = entry.url;
          panel.append(frame);
        } else panel.append(element("p", "", "请下载后用对应应用打开。"));
      } catch (error) {
        if (pending !== request) return;
        if (error.status === 401) onUnauthorized();
        else status.textContent = error.fromLoom ? error.message : "资料说明读取失败，请重新打开。";
      }
    }
    async function read() {
      cancel();
      syncReminders();
      if (panel.hidden) return;
      const project = node.project;
      panel.scrollTop = 0;
      panel.replaceChildren();
      if (selected === 1) {
        const list = element("ul", "bc-material-list");
        const materials = project.materials ?? (project.materialNames ?? []).map(name => ({name}));
        const current = materials.find(material => selectedMaterial && material.id === selectedMaterial);
        panel.classList.toggle("bc-description", Boolean(current));
        if (current) return showDescription(current);
        selectedMaterial = null;
        for (const material of materials) {
          const row = element("li");
          if (material.id) {
            const button = element("button", "quiet");
            button.type = "button";
            button.dataset.material = material.id;
            button.setAttribute("aria-label", "查看" + material.name + "的资料说明");
            button.append(element("span", "", material.name), element("small", "", "资料说明"));
            button.addEventListener("click", () => { selectedMaterial = material.id; read(); });
            row.append(button);
          } else row.textContent = material.name;
          list.append(row);
        }
        if (list.childElementCount) panel.append(list);
        else panel.textContent = project.materialCount == null ? "暂时无法读取资料。" : "这个项目还没有资料。";
        return;
      }
      const request = pending = new AbortController();
      panel.textContent = "正在读取" + names[selected] + "…";
      try {
        const query = "?project=" + encodeURIComponent(project.id);
        if (selected === 0) {
          const {artifacts} = await api("artifacts" + query, {signal: request.signal});
          if (request !== pending) return;
          const list = element("ul", "artifact-list");
          for (const revision of artifacts) {
            const row = element("li"), button = element("button");
            button.type = "button";
            button.append(element("strong", "", revision.title), element("span", "", "第 " + revision.version + " 版"));
            button.addEventListener("click", () => openArtifact(node.id, revision));
            row.append(button);
            list.append(row);
          }
          if (list.childElementCount) panel.replaceChildren(list);
          else panel.textContent = "这个项目还没有已交付的制品。";
        } else {
          const {snapshot} = await api("business/project-snapshot" + query, {signal: request.signal});
          if (request !== pending) return;
          if (!snapshot) { panel.textContent = "尚未生成项目快照。"; return; }
          const when = snapshot.generatedAt && new Date(snapshot.generatedAt).toLocaleString("zh-CN", {hour12: false});
          const count = snapshot.turnCount == null ? "" : snapshot.turnCount + " 条归属对话";
          const ranges = Object.entries(snapshot.coverageByChat ?? {}).sort(([a],[b]) => a.localeCompare(b));
          const range = ranges.length ? ranges.map(([id, part]) =>
            id + " #" + part.firstSequence + "–" + part.lastSequence + "（" + part.turnCount + " 条）").join("、") :
            snapshot.firstSequence != null && snapshot.lastSequence != null ? "main #" + snapshot.firstSequence + "–" + snapshot.lastSequence : "";
          const content = element("div", "message-text");
          const provenance = factList(["覆盖对话", count], ["对话序号", range], ["生成时间", when]);
          provenance.classList.add("bc-snapshot-meta");
          panel.replaceChildren(provenance, content);
          renderReply(content, snapshot.text);
        }
      } catch (error) {
        if (request !== pending) return;
        if (error.status === 401) onUnauthorized();
        else panel.textContent = names[selected] + "读取失败，请重新打开页签。";
      }
    }
    const entries = [...names.map(name => [name, panel]), ["提醒", reminders]];
    const {controls, toggle, tabRow, select} = headerTabs(body, "展开" + node.title, "项目内容", entries, index => {
      selected = index;
      selectedMaterial = null;
      panel.classList.remove("bc-description");
      panel.classList.toggle("bc-snapshot-body", index === 2);
      if (!body.hidden) read();
    });
    select(0);
    function update(next) {
      const data = next.project, before = node.project;
      const changed = selected === 0 ? before.artifactCount !== data.artifactCount :
        selected === 1 ? JSON.stringify(before.materials ?? before.materialNames) !== JSON.stringify(data.materials ?? data.materialNames) || before.materialCount !== data.materialCount :
        selected === 2 && before.snapshot?.generatedAt !== data.snapshot?.generatedAt;
      node = next;
      editor?.updateScope(data.sessionIds);
      body.setAttribute("aria-label", node.title);
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + node.title);
      if (changed && !body.hidden) read();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      tabRow.hidden = body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      update(node);
      toggleDetails(node.id, !body.hidden);
      if (body.hidden) { cancel(); syncReminders(); }
      else read();
    });
    return {controls, toggle, tabRow, body, update, dispose() { cancel(); editor?.dispose(); }};
  }

  function get(kind, node, actions) {
    if (kind === "worldText") return createWorldTextPool(node, actions);
    if (kind === "decisions") return createDecisions(node, actions);
    if (kind === "globalReminders") return createGlobalReminders(node, actions);
    if (kind === "materialIndex") return createMaterialIndexCard(node, actions, {api, element, headerTabs,
      watchFeed, onUnauthorized, views:sharedFeedViews, isVisible:() => actions.readOnly ? phoneCanvasVisible : visible});
    if (kind === "programCatalog") return createProgramCatalog(node, actions);
    if (kind === "mobiusReader") return createMobiusCard(programPanel(node, actions, "mobius-reader", node.title),
      {api, element, onUnauthorized, views:sharedFeedViews, isVisible:() => actions.readOnly ? phoneCanvasVisible : visible});
    if (kind === "sessionBrowsers") return createSessionBrowsers(node, actions);
    if (kind === "joke") return jokeView = createJoke(node);
    if (kind === "project") return createProject(node, actions);
    if (kind === "queue") return queueView || createQueue();
    return createActivity(node, actions);
  }
  function updateSession(row, live = true) {
    for (const view of activities) {
      if (view.id !== row.id) continue;
      paintActivity(row.id, view, live);
      if (view.isVisible() && !view.body.hidden && !view.body.querySelector(".bc-activity-body").hidden) view.history.refresh();
    }
  }
  function setOverviewStatus(message) {
    if (overviewNotice === message) return;
    overviewNotice = message;
    for (const view of activities) paintActivity(view.id, view, false);
  }
  function reconcile(ids) {
    const present = new Set(ids);
    for (const view of activities) if (!view.body.hidden) view.sync();
    registered = [...present];
    updateQueue();
  }
  function show(phone) {
    visible = !phone;
    phoneCanvasVisible = phone;
    for (const view of sharedFeedViews) view.syncFeed();
    jokeView?.syncFeed();
    queueFeed.show();
    for (const view of activities.values()) view.sync();
  }
  function hide() {
    visible = false;
    phoneCanvasVisible = false;
    for (const view of sharedFeedViews) view.syncFeed();
    jokeView?.syncFeed();
    queueFeed.hide();
    for (const view of activities.values()) view.sync();
  }
  function reset() {
    hide();
    queueView = undefined;
    reconcile([]);
    queueData = queueKey = undefined;
    queueNotice = "正在读取队列…";
    overviewNotice = "";
  }
  return {get, updateSession, setOverviewStatus, reconcile, queueSummary, show, hide, reset};
}
