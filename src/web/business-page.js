import {businessComponents, stateNames} from "./business-components.js";
import {createBusinessCanvas} from "./business-canvas.js";
import {createBusinessPlayback} from "./business-playback.js";
import {createBrowserCard} from "./browser-card.js";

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

export function createBusinessPage({api, fetchApi, openOverview, openSummaries, renderReply, onUnauthorized, onVoiceInput, isInteractiveChat, createCardMessages, onReaderHost}) {
  const byId = id => document.getElementById(id);
  const notices = [byId("businessNotice"), byId("phoneBusinessNotice")];
  const voicePanel = byId("businessVoicePanel");
  const sessions = new Map();
  let topology, topologyKey, sources, sourcesKey, cursor, recentCount, recentHandoffs, recentKey;
  let visible = false, frame = 0, readerRequested = false;
  let topologyError = "", overviewError = "", sourceError = "", handoffError = "";

  function showNotice() {
    const text = [topologyError, overviewError, sourceError, handoffError].filter(Boolean).join(" ");
    for (const notice of notices) {
      notice.textContent = text;
      notice.hidden = !text;
    }
  }

  const details = createBusinessSessionDetails({api, fetchApi, sessions, renderReply, openSummaries, onUnauthorized, isInteractiveChat, createCardMessages, onReaderHost,
    onToggle(id, open) {
      if (id === "browser" && open) phoneBrowser?.releaseMedia();
      desktopCanvas.toggleDetails(id, open);
    },
    onQueueChange: schedulePaint,
  });
  const desktopCanvas = createBusinessCanvas({
    svg: byId("businessCanvas"),
    minimap: byId("businessMinimap"),
    details,
    onVoiceInput: voicePanel && onVoiceInput,
    isInteractiveChat,
    voicePanel,
    onZoomChange(scale) { byId("businessZoomValue").textContent = Math.round(scale * 100) + "%"; },
  });

  let phoneBrowser, phoneDialog;
  function openPhoneBrowser() {
    details.releaseBrowserMedia();
    if (!phoneDialog) {
      phoneDialog = document.createElement("dialog");
      phoneDialog.className = "phone-browser-dialog";
      phoneDialog.setAttribute("aria-label", "浏览器");
      const close = document.createElement("button");
      close.type = "button";
      close.textContent = "收起浏览器";
      close.addEventListener("click", () => phoneDialog.close());
      phoneBrowser = createBrowserCard({api, fetchApi, onUnauthorized, phone: true, onToggle() {}});
      phoneDialog.append(close, phoneBrowser.library, phoneBrowser.body);
      document.body.append(phoneDialog);
      phoneDialog.addEventListener("close", () => {
        phoneBrowser?.setOpen(false);
        phoneBrowser?.setVisible(false);
      });
    }
    if (!phoneDialog.open) phoneDialog.showModal();
    phoneBrowser.setVisible(true);
    phoneBrowser.setOpen(true);
  }
  const phoneCanvas = createBusinessCanvas({svg: byId("phoneBusinessCanvas"), readOnly: true, onBrowser: openPhoneBrowser});
  let canvas = desktopCanvas;
  let playback = createBusinessPlayback({canvas});

  function paint() {
    frame = 0;
    if (!visible) return;
    const graph = businessComponents({sessions: Array.from(sessions.values()), topology, sources, recentCount});
    details.reconcile(graph.nodes.filter(node => node.kind === "session").map(node => node.sessionId));
    if (canvas === desktopCanvas) graph.space = {queueLabel:details.queueSummary().label, queues:details.queues(), recent:recentHandoffs, handoffError};
    if (canvas === phoneCanvas) {
      for (const node of graph.nodes) {
        if (node.id === "call-queue") node.subtitle = details.queueSummary().label;
        const row = sessions.get(node.sessionId);
        if (row?.state === "running" && row.latestActivity?.title) node.subtitle = row.latestActivity.title;
      }
    }
    canvas.update(graph);
    if (readerRequested && details.openReader()) readerRequested = false;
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
        if (!previous || ["state", "threadId", "modelLabel", "model", "effort", "fast", "contextPercent"].some(key => previous[key] !== row[key])) changed = true;
        sessions.set(id, row);
        details.updateSession(row, type === "session");
      }
      if (changed || canvas === phoneCanvas) schedulePaint();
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
      if (key !== sourcesKey) { sources = value; sourcesKey = key; schedulePaint(); }
    },
    onError(message) { sourceError = message; sourcesKey = undefined; schedulePaint(); showNotice(); },
  });
  const handoffs = watchFeed({
    fetchPage: signal => api("business/handoffs" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""), {signal}),
    onUnauthorized, failureMessage: "暂时无法更新交办记录。",
    onData(page) {
      cursor = page.cursor;
      const key = JSON.stringify(page.recent);
      if (key !== recentKey || handoffError) { recentKey = key; recentHandoffs = page.recent; recentCount = page.recent.length; schedulePaint(); }
      handoffError = "";
      showNotice();
      playback.update(page);
      return page.hasMore === true;
    },
    onError(message, error) {
      handoffError = message;
      schedulePaint();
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
    if (visible && canvas === next) return;
    if (canvas !== next) {
      hide();
      if (!phone) phoneBrowser?.releaseMedia();
      canvas = next;
      playback = createBusinessPlayback({canvas});
    }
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
  function hide() {
    visible = false;
    desktopCanvas.leaveDepth();
    if (phoneDialog?.open) phoneDialog.close();
    readerRequested = false;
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
  function reset() {
    hide();
    phoneBrowser?.dispose();
    phoneDialog?.remove();
    phoneBrowser = phoneDialog = undefined;
    details.reset();
    sessions.clear();
    topology = topologyKey = undefined;
    sources = sourcesKey = recentCount = recentHandoffs = recentKey = undefined;
    overviewError = topologyError = sourceError = handoffError = "";
    desktopCanvas.update({nodes: [], edges: []});
    phoneCanvas.update({nodes: [], edges: []});
  }
  function openReader() {
    readerRequested = !details.openReader();
  }
  return {show, hide, reset, openReader, refreshChatEntries: schedulePaint, positionVoicePanel: desktopCanvas.positionVoicePanel};
}

function createBusinessSessionDetails({api, fetchApi, sessions, renderReply, openSummaries, onUnauthorized, onToggle, isInteractiveChat, createCardMessages, onQueueChange, onReaderHost}) {
  const activities = new Map();
  let registered = [], queueView, jokeView;
  let visible = false, nextId = 0, overviewNotice = "", queueData, queueKey, queueNotice = "正在读取队列…";
  const emptyQueue = {current: null, waiting: []};
  let readerView, browserView, raisedSession, spatialReaderHost;

  function syncReader() {
    onReaderHost(visible ? spatialReaderHost || (readerView && !readerView.body.hidden ? readerView.body : null) : null);
  }
  function createReaderView() {
    const body = element("section", "bc-detail-body bc-zhihu-body");
    body.id = "businessZhihu";
    body.hidden = true;
    body.tabIndex = 0;
    body.setAttribute("aria-label", "知乎推荐阅读流");
    const toggle = readerToggle(body, "展开知乎推荐");
    toggle.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "收起知乎推荐" : "展开知乎推荐");
      history.replaceState({...history.state, zhihuOpen: open ? "business" : null}, "");
      onToggle("zhihu", open);
      syncReader();
    });
    return {toggle, body, dispose() { readerView = undefined; syncReader(); }};
  }
  function openReader() {
    if (visible && readerView) {
      if (readerView.body.hidden) readerView.toggle.click();
      return true;
    }
    return false;
  }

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
    const state = row?.state;
    const latest = !overviewNotice && state === "running" && row.latestActivity;
    const fallback = overviewNotice ? "活动连接中断" : stateNames.get(state) || "状态未知";
    view.toggle.title = view.body.hidden ? id + " 活动记录 · " + (latest?.title || fallback) : "收起会话详情";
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

  function bindEscape(toggle, body, controls = toggle) {
    function close(event) {
      if (event.defaultPrevented || event.key !== "Escape" || body.hidden) return;
      event.preventDefault();
      toggle.click();
      toggle.focus({preventScroll: true});
    }
    for (const target of [controls, body]) target.addEventListener("keydown", close);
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
    let latest, before, pending, registeredChat, loaded = false, following = true;
    function status(text) { setText(notice, text); notice.hidden = !text; }
    function bottom() { scroll.scrollTop = scroll.scrollHeight; following = true; jump.hidden = true; }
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
      if (!scroll.clientHeight) return;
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
          state.olderSuspendedMessages, state.olderLatestReplyMessages];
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
          feed.start();
        } else if (registeredChat !== false) {
          stop();
          messages.dispose();
          latest = before = undefined;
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

  function createActivity(id, disclosureChanged = onToggle) {
    const controls = element("div", "bc-session-controls");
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

    const tabs = element("div", "bc-session-tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "会话视图");
    tabs.hidden = true;
    controls.append(tabs, toggle);
    const activity = element("div", "bc-activity-body chat-activity-panel");
    const chat = element("div", "bc-conversation-body");
    const footer = element("div", "bc-session-footer");
    activity.id = body.id + "-activity";
    chat.id = body.id + "-chat";
    body.append(activity, chat, footer);
    const history = window.LoomSessionActivity.createTranscript({api, renderReply, onUnauthorized, body: activity,
      sessionId: id, showToolFooter: false, openSummaries: id === "main" ? (signal, cursor) => openSummaries(signal, cursor, id) : undefined});
    let selected = activity, reader;
    function sync() {
      const open = visible && !body.hidden;
      activity.hidden = selected !== activity;
      chat.hidden = selected !== chat;
      if (open && !activity.hidden) history.show(); else history.hide();
      if (open && !chat.hidden) {
        reader ??= createConversation(id, chat);
        reader.show(isInteractiveChat(id));
      } else reader?.hide();
    }
    function select(panel) {
      selected = panel;
      for (const button of tabs.children) button.setAttribute("aria-pressed", String(button.getAttribute("aria-controls") === panel.id));
      sync();
    }
    for (const [label, panel] of [["活动", activity], ["对话", chat]]) {
      const button = element("button", "", label);
      button.type = "button";
      button.setAttribute("aria-controls", panel.id);
      button.addEventListener("click", () => {
        if (selected !== panel) select(panel);
        else {
          toggle.click();
          toggle.focus({preventScroll: true});
        }
      });
      tabs.append(button);
    }
    select(activity);
    const view = {controls, toggle, body, summary, history, sync, setOpen, dispose() { history.reset(); reader?.dispose(); }};
    function setOpen(open) {
      body.hidden = !open;
      tabs.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      name.textContent = (open ? "收起 " : "展开 ") + id + " 会话详情 ";
      if (open) footer.append(summary.element);
      else toggle.insertBefore(summary.element, arrow);
      paintActivity(id, view, false);
      history.disclosure(open);
      if (open) sync(); else select(activity);
      disclosureChanged("session:" + id, open);
    }
    toggle.addEventListener("click", () => setOpen(body.hidden));
    bindEscape(toggle, body, controls);
    paintActivity(id, view, false);
    return view;
  }

  function mountRaisedSession(node, container, close) {
    const view=createActivity(node.sessionId, (_id,open)=>{ if (!open) close(); });
    raisedSession={id:node.sessionId,view};
    container.append(view.controls,view.body);
    view.setOpen(true);
    return () => { raisedSession=undefined; view.dispose(); };
  }

  function mountSpatialDetail(node, host, close, space) {
    if (node.sessionId) {
      host.classList.add("bc-space-session");
      return {dispose:mountRaisedSession(node,host,close)};
    }
    if (node.id==="browser") {
      const view=createBrowserCard({api,fetchApi,onUnauthorized,onToggle() {}});
      view.body.id="businessSpatialBrowser";
      host.append(view.library,view.body);
      view.setVisible(true); view.setOpen(true);
      return {dispose:()=>view.dispose()};
    }
    if (node.id==="zhihu") {
      host.classList.add("bc-zhihu-body");
      spatialReaderHost=host; syncReader();
      return {dispose() { spatialReaderHost=undefined; syncReader(); }};
    }
    if (node.snapshotProjectId) {
      const view=createSnapshot(node,()=>{});
      host.append(view.body); view.toggle.click();
      return {update:next=>view.update(next),dispose:view.dispose};
    }
    const text=element("p","bc-space-description");
    const list=element("div","bc-space-rows");
    host.append(text,list);
    let previous;
    function update(next,model) {
      setText(text,next.detail || next.subtitle || "");
      if (next.id==="call-queue") {
        setText(text,queueSummary().title);
        const key=JSON.stringify([registered,queueKey,queueNotice]);
        if (key===previous) return;
        previous=key;
        const expanded=new Set([...list.querySelectorAll("details[open]")].map(d=>d.dataset.call));
        list.replaceChildren();
        for (const id of new Set([...registered,...Object.keys(queueData??{})])) {
          const q=queueData?.[id], name=element("strong","",id);
          list.append(name);
          if (!q?.current && !q?.waiting?.length) list.append(element("p","",queueNotice || "暂无调用"));
          const calls=[...(q?.current ? [[q.paused?"已暂停":"当前",q.current]] : []),
            ...(q?.waiting??[]).map((call,i)=>["等待 "+(i+1),call])];
          for (const [status,call] of calls) {
            const item=element("details"); item.dataset.call=call.id; item.open=expanded.has(call.id);
            item.append(element("summary","",status+" · "+(call.title||call.selector||call.id)),
              element("p","",[call.source,call.selector,call.summary,call.id].filter(Boolean).join("\n")));
            list.append(item);
          }
        }
      } else if (next.id==="record") {
        const key=JSON.stringify([model.recent,model.handoffError]);
        if (key===previous) return;
        previous=key; list.replaceChildren();
        if (model.handoffError) list.append(element("p","",model.handoffError));
        for (const r of model.recent??[]) {
          const item=element("details");
          item.append(element("summary","",r.from+" → "+r.to+" · "+(r.acknowledged?"已签收":r.state)),
            element("p","",[r.requestPreview,r.id].filter(Boolean).join("\n")));
          list.append(item);
        }
        if (!model.recent?.length) list.append(element("p","",model.recent?"暂无交办记录。":"正在读取…"));
      }
    }
    update(node,space);
    return {update};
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
    const status = queueNotice || (waiting || current ? "当前 " + current + " 项 · 等待 " + waiting + " 项" : "暂无调用");
    return {label: waiting || current ? status : queueNotice || count + " · " + status, title: count + " · " + status};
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
    const {label, title} = queueSummary();
    setText(summary, label);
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
    content.append(empty);
    body.append(content);
    queueView = {toggle, body, summary, empty, groups: new Map()};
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

  function readerToggle(body, label) {
    const toggle = element("button", "bc-detail-toggle bc-reader-toggle");
    toggle.type = "button";
    toggle.append(LoomIcons.create("chevron-down", "queue-chevron"));
    toggle.setAttribute("aria-controls", body.id);
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", label);
    bindEscape(toggle, body);
    return toggle;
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
      setText(notice, submitError || readError || (submitting ? "正在提交…" : active() ? "等待主会话返回笑话…" :
        rows === undefined ? "正在读取运行记录…" : rows.length ? "" : "还没有运行记录。"));
      const key = JSON.stringify(rows);
      if (signature === key) return;
      signature = key;
      history.replaceChildren(...(rows ?? []).map(row => {
        const entry = element("article");
        const time = new Date(row.startedAt).toLocaleString("zh-CN", {hour12: false});
        const label = {running: "运行中", completed: "已完成", failed: "失败"}[row.status];
        entry.append(element("p", "bc-joke-meta", time + " · " + label));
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

  function createSnapshot(node, disclosure=onToggle) {
    const body = element("section", "bc-detail-body bc-snapshot-body");
    body.id = "business-snapshot-" + (++nextId);
    body.tabIndex = 0;
    body.hidden = true;
    const toggle = readerToggle(body, "展开" + node.title);
    const meta = element("p", "bc-snapshot-meta");
    const content = element("div", "message-text");
    const status = element("p", "bc-snapshot-status");
    status.setAttribute("role", "status");
    body.append(meta, status, content);
    let pending;
    function cancel() { pending?.abort(); pending = undefined; }
    async function read() {
      cancel();
      const request = new AbortController();
      pending = request;
      status.textContent = "正在读取快照…";
      meta.textContent = "";
      content.replaceChildren();
      try {
        const {snapshot} = await api("business/project-snapshot?project=" + encodeURIComponent(node.snapshotProjectId), {signal: request.signal});
        if (request !== pending) return;
        if (!snapshot) { status.textContent = "尚未生成项目快照。"; return; }
        renderReply(content, snapshot.text);
        const when = snapshot.generatedAt && new Date(snapshot.generatedAt).toLocaleString("zh-CN", {hour12: false});
        const count = snapshot.turnCount == null ? "" : "覆盖 " + snapshot.turnCount + " 条归属对话";
        const range = snapshot.firstSequence != null && snapshot.lastSequence != null ?
          "序号 " + snapshot.firstSequence + "–" + snapshot.lastSequence : "";
        meta.textContent = [when, count, range].filter(Boolean).join(" · ");
        status.textContent = "";
      } catch (error) {
        if (request !== pending) return;
        if (error.status === 401) onUnauthorized();
        else status.textContent = "快照读取失败，请收起后重新展开。";
      } finally {
        if (request === pending) pending = undefined;
      }
    }
    function update(next) {
      const changed = node.snapshotAt !== next.snapshotAt;
      node = next;
      body.setAttribute("aria-label", node.title);
      toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + node.title);
      if (changed && !body.hidden) read();
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      update(node);
      disclosure(node.id, !body.hidden);
      if (body.hidden) cancel();
      else { body.scrollTop = 0; read(); }
    });
    return {toggle, body, update, dispose: cancel};
  }

  function get(kind, node) {
    if (kind === "browser") {
      browserView ??= createBrowserCard({api,fetchApi,onUnauthorized,onToggle:open => onToggle("browser",open)});
      browserView.setVisible(visible);
      return browserView;
    }
    if (kind === "zhihu") return readerView = createReaderView();
    if (kind === "joke") return jokeView = createJoke(node);
    if (kind === "snapshot") return createSnapshot(node);
    if (kind === "queue") return queueView || createQueue();
    const id = node.sessionId;
    if (!activities.has(id)) activities.set(id, createActivity(id));
    return activities.get(id);
  }
  function updateSession(row, live = true) {
    for (const view of [activities.get(row.id), raisedSession?.id===row.id && raisedSession.view]) {
      if (!view) continue;
      paintActivity(row.id, view, live);
      if (visible && !view.body.hidden && !view.body.querySelector(".bc-activity-body").hidden) view.history.refresh();
    }
  }
  function setOverviewStatus(message) {
    if (overviewNotice === message) return;
    overviewNotice = message;
    for (const [id, view] of activities) paintActivity(id, view, false);
    if (raisedSession) paintActivity(raisedSession.id,raisedSession.view,false);
  }
  function reconcile(ids) {
    const present = new Set(ids);
    for (const [id, view] of activities) if (!present.has(id)) {
      view.dispose();
      activities.delete(id);
    }
    for (const view of activities.values()) if (!view.body.hidden) view.sync();
    raisedSession?.view.sync();
    registered = [...present];
    updateQueue();
  }
  function show(phone) {
    visible = !phone;
    browserView?.setVisible(visible);
    syncReader();
    jokeView?.syncFeed();
    queueFeed.show();
    for (const view of activities.values()) view.sync();
  }
  function hide() {
    visible = false;
    browserView?.setVisible(false);
    syncReader();
    jokeView?.syncFeed();
    queueFeed.hide();
    for (const view of activities.values()) view.sync();
  }
  function reset() {
    hide();
    browserView?.dispose();
    browserView = undefined;
    queueView = undefined;
    reconcile([]);
    queueData = queueKey = undefined;
    queueNotice = "正在读取队列…";
    overviewNotice = "";
  }
  return {get, mountSpatialDetail, updateSession, setOverviewStatus, reconcile, queueSummary, queues:()=>queueData, show, hide, reset, openReader,
    releaseBrowserMedia() { browserView?.releaseMedia(); }};
}
