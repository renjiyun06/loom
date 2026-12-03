export function createZhihuReader(api, expired) {
  const root = document.getElementById("zhihuReaderTemplate").content.firstElementChild.cloneNode(true);
  const el = id => root.querySelector("#" + id);
  const element = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
  const topics = el("zhTopics"), items = el("zhItems"), more = el("zhMore"), run = el("zhRun");
  let port, timer, pending, changing, topic = "", before = 0, running = false, rules = [];
  let headKey, topicsKey, newest = 0, pagingFloor = 0;
  const shown = new Set();

  function message(id, value) {
    const node = el(id);
    node.textContent = value || "";
    node.hidden = !value;
  }
  function report(error) {
    if (error.status === 401) expired();
    else message("zhError", error.message);
  }
  function runState() {
    run.disabled = Boolean(changing) || (!running && !rules.some(rule => rule.enabled));
    run.textContent = running ? "暂停浏览" : "启动浏览";
  }
  function renderTopics() {
    const key = JSON.stringify(rules.map(rule => [rule.id, rule.name]));
    if (key !== topicsKey) {
      topics.replaceChildren(...[{id: "", name: "全部"}, ...rules].map(rule => {
        const button = element("button", rule.name);
        button.type = "button";
        button.dataset.topic = rule.id;
        return button;
      }));
      topicsKey = key;
    }
    for (const button of topics.children) button.setAttribute("aria-pressed", String(button.dataset.topic === topic));
  }
  function story(item) {
    const article = document.createElement("article");
    article.className = "zh-story";
    article.dataset.id = item.id;
    const heading = element("h3", item.title);
    let url;
    try { url = new URL(item.url); } catch {}
    if (url?.protocol === "https:" && ["www.zhihu.com", "zhuanlan.zhihu.com"].includes(url.hostname)) {
      const link = element("a", item.title);
      Object.assign(link, {href: url.href, target: "_blank", rel: "noopener noreferrer"});
      heading.replaceChildren(link);
    }
    const matches = document.createElement("ul");
    matches.className = "zh-matches";
    for (const match of item.matches) {
      const li = document.createElement("li");
      li.append(element("strong", match.name), " · " + match.reason);
      matches.append(li);
    }
    article.append(heading, element("p", item.summary), matches);
    return article;
  }

  function cancelRead() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
  }
  function nearEnd() {
    if (before && port?.clientHeight && port.scrollHeight - port.scrollTop - port.clientHeight < 80) read(before);
  }
  function clearItems() {
    items.replaceChildren();
    shown.clear();
    before = newest = pagingFloor = 0;
    headKey = undefined;
    more.hidden = true;
  }
  function appendPage(data, cursor) {
    for (const row of data.items) {
      if (shown.has(row.id)) continue;
      items.append(story(row));
      shown.add(row.id);
    }
    const tail = data.items.at(-1)?.cursor;
    before = data.more && tail > pagingFloor && (!cursor || tail < cursor) ? tail : 0;
    more.hidden = !before;
  }
  async function read(cursor = 0) {
    if (!port || pending) return;
    const request = new AbortController();
    pending = request;
    clearTimeout(timer);
    let success = false;
    try {
      const path = "zhihu?topic=" + encodeURIComponent(topic) + (cursor ? "&before=" + cursor : "");
      const data = await api(path, {signal: request.signal});
      if (request !== pending) return;
      running = Boolean(data.running);
      rules = data.rules;
      runState();
      renderTopics();
      el("zhPhase").textContent = data.phase;
      message("zhNotice", data.notice);
      const key = cursor ? null : JSON.stringify([data.items, data.more]);
      if (cursor) appendPage(data, cursor);
      else if (key !== headKey && (!shown.size || port.scrollTop <= 1)) {
        clearItems();
        appendPage(data, 0);
        newest = data.items[0]?.cursor ?? 0;
        headKey = key;
      } else if (!before && data.items.some(row => !shown.has(row.id))) {
        // Once the archive is exhausted, extend the current reading session at its end.
        // If multiple new pages arrived, continue only as far back as the previous head.
        pagingFloor = newest;
        appendPage(data, 0);
        newest = Math.max(newest, data.items[0].cursor);
      }
      message("zhEmpty", items.childElementCount ? "" : topic ? "这个主题还没有命中的推荐。" : "暂时没有入选的推荐。");
      message("zhError", "");
      success = true;
    } catch (error) {
      if (request === pending) report(error);
    } finally {
      if (request === pending) {
        pending = null;
        timer = setTimeout(read, running ? 4000 : 12000);
        if (success) requestAnimationFrame(nearEnd);
      }
    }
  }

  topics.addEventListener("click", event => {
    const button = event.target.closest("button[data-topic]");
    if (!port || !button || button.dataset.topic === topic) return;
    cancelRead();
    topic = button.dataset.topic;
    clearItems();
    port.scrollTop = 0;
    renderTopics();
    message("zhEmpty", "正在读取…");
    read();
  });
  more.addEventListener("click", () => { if (before) read(before); });
  run.addEventListener("click", async () => {
    if (changing) return;
    const change = new AbortController();
    changing = change;
    runState();
    try {
      await api("zhihu/run", {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({enabled: !running}), signal: change.signal});
      if (changing === change && port) { cancelRead(); await read(); }
    } catch (error) { if (changing === change && port) report(error); }
    finally { if (changing === change) { changing = null; runState(); } }
  });
  return {
    element: root,
    show() {
      const host = root.closest(".bc-detail-body, #phoneZhihu");
      if (port === host) return;
      port?.removeEventListener("scroll", nearEnd);
      port = host;
      port?.addEventListener("scroll", nearEnd, {passive: true});
      read();
    },
    hide(reset) {
      port?.removeEventListener("scroll", nearEnd);
      port = null;
      cancelRead();
      if (reset) {
        changing?.abort();
        changing = null;
        clearItems(); topics.replaceChildren();
        rules = []; topic = ""; running = false; topicsKey = undefined;
        runState();
        message("zhError", ""); message("zhNotice", ""); message("zhEmpty", "正在读取…");
        el("zhPhase").textContent = "";
      }
    }
  };
}
