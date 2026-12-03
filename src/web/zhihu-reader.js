export function createZhihuReader(api, expired) {
  const root = document.getElementById("zhihuReaderTemplate").content.firstElementChild.cloneNode(true);
  const el = id => root.querySelector("#" + id);
  const element = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
  const topics = el("zhTopics"), items = el("zhItems"), more = el("zhMore"), run = el("zhRun");
  let port, timer, pending, changing, state, ruleKey, streamKey, cursor = 0, hasMore = false;
  const shown = new Set();
  const positionKey = "loom.zhihu.readingPosition";
  let savedPosition;
  if (performance.getEntriesByType("navigation")[0]?.type === "reload" && (location.hash === "#zhihu" || history.state?.zhihuOpen)) {
    try { savedPosition = JSON.parse(sessionStorage.getItem(positionKey)); } catch {}
  }

  function message(id, value) {
    const node = el(id);
    node.textContent = value || "";
    node.hidden = !value;
  }
  function controls() {
    const history = state?.topic === "history";
    run.parentElement.hidden = !state || history;
    const rule = state?.rules.find(r => r.id === state.topic);
    run.disabled = !rule?.enabled || Boolean(changing);
    run.textContent = state?.running ? "暂停浏览" : state?.runId ? "再刷一轮" : "启动浏览";
    for (const button of topics.children) {
      button.disabled = Boolean(changing);
      button.setAttribute("aria-pressed", String(button.dataset.topic === state?.topic));
    }
    el("zhPhase").textContent = history ? "" : state?.phase || "";
    message("zhNotice", state?.notice);
  }
  function renderTopics() {
    const list = [...state.rules, {id:"history", name:"历史推荐"}];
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
  function rememberPosition() {
    if (!port?.clientHeight || !streamKey || savedPosition) return;
    try { sessionStorage.setItem(positionKey, JSON.stringify({key:streamKey, top:port.scrollTop})); } catch {}
  }
  function loadMore() {
    rememberPosition();
    if (hasMore && nearEnd()) read(true);
  }
  function restorePosition() {
    if (!savedPosition || !port) return false;
    if (savedPosition.key === streamKey) {
      if (hasMore && port.scrollHeight - port.clientHeight < savedPosition.top) return true;
      port.scrollTop = savedPosition.top;
    }
    savedPosition = null;
    return false;
  }
  function emptyMessage() {
    if (state.topic === "history") return "暂时没有已收录的推荐。";
    if (state.running) return "正在寻找符合这个主题的新推荐…";
    if (state.status === "done") return "本轮没有符合这个主题的新推荐。";
    return state.runId ? "本轮尚未收录新推荐。" : "启动浏览后，这个主题的新推荐会出现在这里。";
  }
  async function read(nextPage = false) {
    if (!port || pending || changing) return;
    const request = new AbortController();
    const archive = state?.topic === "history";
    const offset = archive && !nextPage ? 0 : cursor;
    pending = request;
    clearTimeout(timer);
    let again = false;
    try {
      const query = offset ? "?" + (archive ? "before=" : "after=") + offset : "";
      const data = await api("zhihu" + query, {signal: request.signal});
      if (request !== pending) return;
      state = data;
      renderTopics();
      controls();
      message("zhError", "");
      const key = JSON.stringify([data.topic, data.runId]);
      if (key !== streamKey) {
        clearItems();
        streamKey = key;
        if (savedPosition?.key !== key) savedPosition = null;
        rememberPosition();
        if (offset) { again = true; return; }
      }
      // History is newest first. A live round uses increasing decision IDs, so every
      // newly delivered match goes below the current article, even during a refresh.
      if (data.topic !== "history" || !shown.size || nextPage) {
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
      if (root.parentElement !== host) host.replaceChildren(root);
      if (host === port) return;
      port?.removeEventListener("scroll", loadMore);
      port = host;
      port?.addEventListener("scroll", loadMore, {passive:true});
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
        try { sessionStorage.removeItem(positionKey); } catch {}
        clearItems(); topics.replaceChildren(); controls();
        message("zhError", ""); message("zhEmpty", "正在读取…");
      }
    }
  };
}
