"use strict";

globalThis.LoomCallQueue = {
  create({api, element, setText, onUnauthorized}) {
    const root = document.getElementById("callQueue");
    const toggle = document.getElementById("queueToggle");
    const headlines = document.getElementById("queueHeadlines");
    const count = document.getElementById("queueCount");
    const panel = document.getElementById("queuePanel");
    const calls = document.getElementById("queueCalls");
    const inputs = document.getElementById("queueInputs");
    const pending = document.getElementById("queuePending");
    const chevron = toggle.querySelector("svg");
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

    function compact(message = "") {
      snapshot = undefined;
      signature = undefined;
      root.hidden = !message;
      setText(headlines, message);
      count.hidden = true;
      chevron.toggleAttribute("hidden", true);
      toggle.disabled = true;
      toggle.setAttribute("aria-expanded", "false");
      panel.hidden = true;
      calls.replaceChildren();
      inputs.replaceChildren();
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

    function updateRows(list, rows) {
      const existing = new Map(Array.from(list.children, row => [row.dataset.id, row]));
      let position = list.firstElementChild;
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
        if (row !== position) list.insertBefore(row, position);
        position = row.nextElementSibling;
      }
      for (const row of existing.values()) row.remove();
    }

    function renderPanel() {
      const {current, next, suspended, waiting, pendingInputs} = snapshot;
      const rows = [];
      if (current) rows.push([current.kind === "priority" ? "当前插队" : "当前", current]);
      let index = 0;
      while (index < waiting.length && waiting[index].kind === "priority") {
        rows.push(["优先 " + (index + 1), waiting[index++]]);
      }
      if (suspended) rows.push([suspended.id === next?.id ? "待接续" : "已暂停", suspended]);
      for (; index < waiting.length; index++) rows.push(["等待 " + (index + 1), waiting[index]]);
      const focus = panel.contains(document.activeElement) ? document.activeElement : null;
      updateRows(calls, rows);
      pending.hidden = !pendingInputs.length;
      updateRows(inputs, pendingInputs.map(item => [item.kind === "transcribing" ? "转录中" : "待提交", item]));
      if (focus && document.activeElement !== focus) (focus.isConnected ? focus : toggle).focus({preventScroll: true});
    }

    function render(data) {
      if (!Array.isArray(data?.waiting) || !Array.isArray(data.pendingInputs)) throw Error("Invalid call queue");
      const key = JSON.stringify(data);
      if (key === signature) return;
      const {current, next, suspended, waiting, pendingInputs} = data;
      if (!current && !next && !suspended && !waiting.length && !pendingInputs.length) {
        compact();
      } else {
        snapshot = data;
        root.hidden = false;
        const labels = [];
        if (current) labels.push(field(current.kind === "priority" ? "当前插队" : "当前", current));
        if (next) {
          let label = "下一项";
          if (next.id === suspended?.id) label = "待接续";
          else if (next.kind === "pendingInput") label = "预计下一项";
          else if (next.kind === "priority") label = "下一项插队";
          labels.push(field(label, next));
        }
        if (!labels.length) labels.push(element("span", "", pendingInputs.length ? pendingInputs.length + " 条消息待提交" : "等待处理"));
        headlines.replaceChildren(...labels);
        setText(count, waiting.length ? "等待 " + waiting.length + " 项" : "");
        count.hidden = !waiting.length;
        toggle.disabled = false;
        chevron.removeAttribute("hidden");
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
        else compact("调用队列暂未同步，正在重试");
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
      if (!snapshot) return;
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) {
        renderPanel();
        read();
      }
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
        read();
      },
      hide,
      reset() {
        hide();
        compact();
      },
      refresh() {
        if (request) refreshAfterRead = true;
        else read();
      },
    };
  },
};
