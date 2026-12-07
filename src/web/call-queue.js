"use strict";

function queueView({root, element, setText, refresh, onToggle}) {
  const toggle = root.querySelector(".queue-toggle");
  const headlines = root.querySelector(".queue-headlines");
  const count = root.querySelector(".queue-count");
  const panel = root.querySelector(".queue-panel");
  const calls = root.querySelector(".queue-list");
  let snapshot;
  let signature;

  function clear() {
    snapshot = undefined;
    signature = undefined;
    headlines.replaceChildren();
    count.hidden = true;
    if (calls.contains(document.activeElement)) toggle.focus({preventScroll: true});
    calls.replaceChildren();
  }

  function makeRow(id) {
    const row = element("li");
    row.dataset.id = id;
    const details = element("details");
    const summary = element("summary");
    summary.append(element("span", "queue-row-state"), element("span", "queue-row-title"), element("span", "queue-preview"));
    summary.append(LoomIcons.create("chevron-right", "queue-row-chevron"));
    details.append(summary, element("dl", "queue-meta"));
    row.append(details);
    return row;
  }

  function renderPanel() {
    const {current, waiting} = snapshot;
    const rows = waiting.map((item, i) => ["等待 " + (i + 1), item]);
    if (current) rows.unshift([snapshot.paused ? "已暂停" : "当前", current]);
    const focus = panel.contains(document.activeElement) ? document.activeElement : null;
    const existing = new Map(Array.from(calls.children, row => [row.dataset.id, row]));
    let position = calls.firstElementChild;
    for (const [state, item] of rows) {
      const row = existing.get(item.id) || makeRow(item.id);
      existing.delete(item.id);
      const details = row.firstElementChild;
      const labels = details.firstElementChild.children;
      setText(labels[0], state);
      setText(labels[1], item.title);
      setText(labels[2], item.summary !== item.title ? item.summary : "");
      const metadata = [["来源", item.source], ["业务类型", item.businessType], ["业务编号", item.businessId],
        ["方法", item.selector], ["摘要", item.summary || item.title]];
      details.lastElementChild.replaceChildren(...metadata.filter(([, value]) => value).flatMap(([key, value]) =>
        [element("dt", "", key), element("dd", "", value)]));
      if (row !== position) calls.insertBefore(row, position);
      position = row.nextElementSibling;
    }
    for (const row of existing.values()) row.remove();
    if (focus && document.activeElement !== focus) (focus.isConnected ? focus : toggle).focus({preventScroll: true});
  }

  function render({current, waiting, paused = false}) {
    if (!Array.isArray(waiting)) throw Error("Invalid call queue");
    const key = JSON.stringify([current, waiting, paused]);
    if (key === signature) return;
    if (!current && !waiting.length) {
      clear();
    } else {
      snapshot = {current, waiting, paused};
      const first = current || waiting[0];
      headlines.replaceChildren(element("span", "queue-value", first.title || first.summary));
      if (current || paused) headlines.prepend(element("span", "queue-caption", paused ? "已暂停" : "进行中"));
      setText(count, waiting.length ? "等待 " + waiting.length + " 项" : "");
      count.hidden = !waiting.length;
      if (!panel.hidden) renderPanel();
    }
    signature = key;
  }

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open && snapshot) renderPanel();
  }
  toggle.addEventListener("click", () => {
    setOpen(panel.hidden);
    onToggle?.(!panel.hidden);
    if (!panel.hidden) refresh();
  });
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || panel.hidden) return;
    event.preventDefault();
    setOpen(false);
    onToggle?.(false);
    toggle.focus({preventScroll: true});
  });

  return {render, clear, setOpen};
}

function watchQueues({api, endpoint, update, unavailable, onUnauthorized}) {
  let watching = false;
  let timer;
  let request;
  let refreshAfterRead = false;

  async function read() {
    if (!watching || request) return;
    window.clearTimeout(timer);
    const controller = new AbortController();
    request = controller;
    const timeout = window.setTimeout(() => controller.abort(), 6500);
    let delay = 6500;
    try {
      const data = await api(endpoint, {signal: controller.signal});
      if (request !== controller) return;
      delay = update(data) ? 1800 : 5000;
    } catch (error) {
      if (request !== controller) return;
      if (error.status === 401) onUnauthorized();
      else unavailable();
    } finally {
      window.clearTimeout(timeout);
      if (request === controller) {
        request = undefined;
        if (watching) timer = window.setTimeout(read, refreshAfterRead ? 0 : delay);
        refreshAfterRead = false;
      }
    }
  }

  function hide() {
    watching = false;
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    refreshAfterRead = false;
  }

  return {
    show() {
      if (watching) return;
      watching = true;
      read();
    },
    hide,
    reload() {
      if (!watching) return;
      request?.abort();
      request = undefined;
      refreshAfterRead = false;
      read();
    },
    refresh() {
      if (request) refreshAfterRead = true;
      else read();
    },
  };
}

function bindSessionControl({button, session, iconOnly = false, api, reload, reportError, onUnauthorized}) {
  let paused;
  let busy = false;
  const currentSession = typeof session === "function" ? session : () => session;
  function render() {
    const id = currentSession();
    const label = id === "main" ? "主会话" : id + " 会话";
    const action = paused ? "继续" : "暂停";
    if (button.textContent !== action || (iconOnly && !button.firstElementChild)) {
      if (iconOnly) {
        const caption = document.createElement("span");
        caption.textContent = action;
        button.replaceChildren(LoomIcons.create(paused ? "play" : "pause"), caption);
      } else button.textContent = action;
    }
    button.setAttribute("aria-label", action + label);
    button.dataset.paused = String(paused === true);
    button.disabled = busy || typeof paused !== "boolean";
  }
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    const id = currentSession();
    busy = true;
    render();
    reportError("");
    try {
      const state = await api("session-pause", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({session: id, paused: !paused})});
      if (id === currentSession()) paused = state.paused;
    } catch (error) {
      if (error.status === 401) onUnauthorized();
      else if (id === currentSession()) reportError(error.message || "会话开关暂时不可用。");
    } finally {
      busy = false;
      render();
      reload();
    }
  });
  render();
  return value => { paused = value; render(); };
}

globalThis.LoomCallQueue = {
  watch: watchQueues,
  bindSessionControl,
  create({api, element, setText, onUnauthorized, expanded = true, onToggle}) {
    const root = document.getElementById("callQueue");
    let phoneMode = false, phoneExpanded = true;
    const view = queueView({root, element, setText, refresh: () => feed.refresh(), onToggle(open) {
      if (phoneMode) phoneExpanded = open;
      else { expanded = open; onToggle?.(open); }
    }});
    view.setOpen(expanded);
    const feed = watchQueues({api, endpoint: "call-queue", onUnauthorized, unavailable: view.clear,
      update(data) { view.render(data); return data.current || data.waiting.length; }});
    return {
      setPhoneMode(enabled) {
        if (phoneMode === enabled) return;
        phoneMode = enabled;
        view.setOpen(phoneMode ? phoneExpanded : expanded);
      },
      show() { root.hidden = false; feed.show(); },
      hide: feed.hide,
      reload: feed.reload,
      refresh: feed.refresh,
      reset() {
        feed.hide();
        view.clear();
        root.hidden = true;
      },
    };
  },

  createCard({id, panelId, element, setText, refresh}) {
    const root = element("section", "card-queue");
    root.setAttribute("aria-label", id + " 调用队列");
    const toggle = element("button", "queue-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", panelId);
    const preview = element("span", "rail-panel-preview");
    const count = element("span", "queue-count");
    count.hidden = true;
    preview.append(element("span", "sr-only", "调用队列 "), element("span", "queue-headlines"), count);
    const arrow = LoomIcons.create("chevron-down", "activity-card-chevron");
    toggle.append(element("span", "rail-panel-title", "调用队列"), preview, arrow);
    const panel = element("div", "queue-panel");
    panel.id = panelId;
    panel.hidden = true;
    panel.tabIndex = 0;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", id + " 队列详情");
    const empty = element("div", "queue-empty", "正在读取队列…");
    panel.append(element("ol", "queue-list"), empty);
    root.append(toggle, panel);
    const view = queueView({root, element, setText, refresh});
    return {root, update(data, message) {
      if (data) view.render(data);
      else view.clear();
      empty.hidden = Boolean(data?.current || data?.waiting.length);
      setText(empty, message || "暂无调用");
    }};
  },
};
