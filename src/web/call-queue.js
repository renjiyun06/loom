"use strict";

globalThis.LoomCallQueue = {
  create({api, element, setText, onUnauthorized}) {
    const root = document.getElementById("callQueue");
    const toggle = document.getElementById("queueToggle");
    const headlines = document.getElementById("queueHeadlines");
    const count = document.getElementById("queueCount");
    const panel = document.getElementById("queuePanel");
    const calls = document.getElementById("queueCalls");
    let watching = false;
    let snapshot;
    let signature;
    let timer;
    let request;
    let refreshAfterRead = false;

    function field(label, item) {
      const span = element("span", "queue-field");
      const text = item.summary && item.summary !== item.title ? item.title + "　" + item.summary : item.title;
      span.append(element("span", "queue-caption", label), element("span", "queue-value", text));
      return span;
    }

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
      details.append(summary, element("dl", "queue-meta"));
      row.append(details);
      return row;
    }

    function renderPanel() {
      const {current, waiting} = snapshot;
      const rows = waiting.map((item, i) => ["等待 " + (i + 1), item]);
      if (current) rows.unshift(["当前", current]);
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

    function render({current, waiting}) {
      if (!Array.isArray(waiting)) throw Error("Invalid call queue");
      const key = JSON.stringify([current, waiting]);
      if (key === signature) return;
      if (!current && !waiting.length) {
        clear();
      } else {
        snapshot = {current, waiting};
        const labels = [];
        if (current) labels.push(field("当前", current));
        if (waiting.length) labels.push(field("队首", waiting[0]));
        headlines.replaceChildren(...labels);
        setText(count, waiting.length ? "等待 " + waiting.length + " 项" : "");
        count.hidden = !waiting.length;
        if (!panel.hidden) renderPanel();
      }
      signature = key;
    }

    async function read() {
      if (!watching || request) return;
      window.clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 6500);
      let delay = 6500;
      try {
        const data = await api("call-queue", {signal: controller.signal});
        if (request !== controller) return;
        render(data);
        delay = snapshot ? 1800 : 5000;
      } catch (error) {
        if (request !== controller) return;
        if (error.status === 401) onUnauthorized();
        else clear();
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) {
          request = undefined;
          if (watching) timer = window.setTimeout(read, refreshAfterRead ? 0 : delay);
          refreshAfterRead = false;
        }
      }
    }

    toggle.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) {
        if (snapshot) renderPanel();
        read();
      }
    });
    root.addEventListener("keydown", event => {
      if (event.key !== "Escape" || panel.hidden) return;
      event.preventDefault();
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus({preventScroll: true});
    });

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
        root.hidden = false;
        read();
      },
      hide,
      reset() {
        hide();
        clear();
        root.hidden = true;
        panel.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
      },
      refresh() {
        if (request) refreshAfterRead = true;
        else read();
      },
    };
  },
};
