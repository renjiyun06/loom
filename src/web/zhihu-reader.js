export function createZhihuReader(api, expired) {
  const root = document.getElementById("zhihuReaderTemplate").content.firstElementChild.cloneNode(true);
  const el = id => root.querySelector("#" + id);
  const element = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
  const topics = el("zhTopics"), items = el("zhItems"), more = el("zhMore"), run = el("zhRun");
  let port, timer, pending, changing, state, ruleKey, streamKey, cursor = 0, hasMore = false;
  const toolbar = root.querySelector(".zh-toolbar");
  const shown = new Set();
  const positionKey = topic => "loom.zhihu.position." + topic;
  let savedPosition;
  function savedFor(topic) {
    try { return JSON.parse(localStorage.getItem(positionKey(topic))); } catch { return null; }
  }

  function message(id, value) {
    const node = el(id);
    node.textContent = value || "";
    node.hidden = !value;
  }
  function controls() {
    run.parentElement.hidden = !state?.topic;
    const rule = state?.rules.find(r => r.id === state.topic);
    run.disabled = !rule?.enabled || Boolean(changing);
    run.textContent = state?.running ? "暂停筛选" : state?.runId ? "继续筛选" : "开启筛选";
    for (const button of topics.children) {
      button.disabled = Boolean(changing);
      button.setAttribute("aria-pressed", String(button.dataset.topic === state?.topic));
    }
    el("zhPhase").textContent = state?.phase || "";
    message("zhNotice", state?.notice);
  }
  function renderTopics() {
    const list = state.rules;
    const key = JSON.stringify(list.map(r => [r.id, r.name]));
    if (ruleKey === key) return;
    ruleKey = key;
    topics.replaceChildren(...list.map(rule => {
      const button = element("button", rule.name);
      button.type = "button";
      button.dataset.topic = rule.id;
      return button;
    }));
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
      li.append(element("strong", match.name));
      if (match.reason) li.append(element("p", match.reason));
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
  function clearItems() {
    items.replaceChildren();
    shown.clear();
    cursor = 0; hasMore = false;
    more.hidden = true;
    if (port) port.scrollTop = 0;
  }
  function nearEnd() {
    return port?.clientHeight > 0 && port.scrollHeight - port.scrollTop - port.clientHeight < 80;
  }
  function viewport() {
    const bounds = port.getBoundingClientRect();
    const scale = bounds.height / port.offsetHeight;
    return {top:toolbar.getBoundingClientRect().bottom, scale};
  }
  function rememberPosition() {
    if (!port?.clientHeight || !streamKey || savedPosition || !items.childElementCount) return;
    const {top, scale} = viewport();
    if (!scale) return;
    const rows = items.children;
    let first = 0, last = rows.length - 1;
    while (first < last) {
      const mid = Math.floor((first + last) / 2);
      if (rows[mid].getBoundingClientRect().bottom <= top) first = mid + 1;
      else last = mid;
    }
    const row = rows[first];
    const offset = (top - row.getBoundingClientRect().top) / scale;
    try { localStorage.setItem(positionKey(streamKey), JSON.stringify({id:row.dataset.id, offset, atStart:port.scrollTop === 0})); } catch {}
  }
  function loadMore() {
    rememberPosition();
    if (hasMore && nearEnd()) read(true);
  }
  function restorePosition() {
    if (!savedPosition || !port?.clientHeight) return false;
    const row = items.querySelector('[data-id="' + CSS.escape(savedPosition.id) + '"]');
    if (!row && hasMore) return true;
    const {top, scale} = viewport();
    if (row && scale && !savedPosition.atStart) {
      const target = port.scrollTop + (row.getBoundingClientRect().top - top) / scale + savedPosition.offset;
      port.scrollTop = target;
      if (hasMore && target > port.scrollTop + 1) return true;
    } else port.scrollTop = 0;
    savedPosition = null;
    return false;
  }
  function emptyMessage() {
    if (!state.topic) return "暂无已启用的筛选规则。";
    return state.running ? "正在寻找符合这个主题的推荐…" : "开启筛选后，符合这个主题的推荐会依次出现在这里。";
  }
  async function read(nextPage = false) {
    if (!port || pending || changing) return;
    const request = new AbortController();
    const offset = cursor;
    pending = request;
    clearTimeout(timer);
    let again = false;
    try {
      const query = offset ? "?after=" + offset : "";
      const data = await api("zhihu" + query, {signal: request.signal});
      if (request !== pending) return;
      const topicChanged = data.topic !== streamKey;
      if (topicChanged) rememberPosition();
      state = data;
      renderTopics();
      controls();
      message("zhError", "");
      if (topicChanged) {
        streamKey = data.topic;
        savedPosition = savedFor(streamKey);
        clearItems();
        if (offset) { again = true; return; }
      }
      if (!hasMore || nextPage || savedPosition || nearEnd()) {
        for (const row of data.items) {
          if (!shown.has(row.id)) { items.append(story(row)); shown.add(row.id); }
          cursor = row.cursor;
        }
        hasMore = Boolean(data.more && data.items.length);
        more.hidden = !hasMore;
      }
      message("zhEmpty", shown.size ? "" : emptyMessage());
      again = restorePosition() || (hasMore && nearEnd());
    } catch (error) {
      if (request !== pending) return;
      if (error.status === 401) expired();
      else message("zhError", error.message);
    } finally {
      if (pending === request) {
        pending = null;
        timer = setTimeout(() => read(again), again ? 0 : state?.running ? 1500 : 10000);
      }
    }
  }
  async function command(action, fields) {
    if (!state || changing) return;
    rememberPosition();
    cancelRead();
    const request = new AbortController();
    changing = request;
    controls();
    let failure;
    try {
      await api("zhihu/" + action, {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...fields, revision:state.revision}), signal:request.signal});
    } catch (error) {
      if (error.status === 401 && changing === request) expired();
      else failure = error.message;
    } finally {
      if (changing === request) {
        changing = null;
        await read();
        if (failure && port) message("zhError", failure);
        controls();
      }
    }
  }
  topics.addEventListener("click", event => {
    const topic = event.target.closest("button[data-topic]")?.dataset.topic;
    if (topic && topic !== state?.topic) command("select", {topic});
  });
  window.addEventListener("pagehide", rememberPosition);
  run.addEventListener("click", () => command("run", {topic:state.topic, enabled:!state.running}));
  more.addEventListener("click", () => { if (hasMore) read(true); });
  return {
    element:root,
    show(host) {
      if (host === port) return;
      rememberPosition();
      if (root.parentElement !== host) host.replaceChildren(root);
      savedPosition = savedFor(streamKey);
      port?.removeEventListener("scroll", loadMore);
      port = host;
      port?.addEventListener("scroll", loadMore, {passive:true});
      restorePosition();
      read();
    },
    hide(reset) {
      rememberPosition();
      port?.removeEventListener("scroll", loadMore);
      port = null;
      cancelRead();
      if (reset) {
        changing?.abort(); changing = null;
        state = ruleKey = streamKey = savedPosition = undefined;
        clearItems(); topics.replaceChildren(); controls();
        message("zhError", ""); message("zhEmpty", "正在读取…");
      }
    }
  };
}
