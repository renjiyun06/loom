globalThis.LoomPhoneFollow = (() => {
  const tabs = {posts:"讨论", author:"作者", curator:"筛选者", brief:"简报"};
  const labels = {topic:["追这个问题","少看此题"], person:["留意","少看此人"], post:["有用","没帮助"]};
  const scope = {body:"据正文", excerpt:"据节选", title:"仅标题"};
  const dates = new Intl.DateTimeFormat("zh-CN", {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
  const line = (...parts) => parts.filter(Boolean).join(" · ");
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function button(action, label, click) {
    const node = el("button", "quiet", label);
    node.type = "button";
    node.dataset.action = action;
    node.addEventListener("click", click);
    return node;
  }
  function link(url, title, kind = "post") {
    const text = el("a", "", title);
    let safe = false;
    if (kind === "person") safe = /^https:\/\/www\.zhihu\.com\/(?:people|org)\/[\w%.~-]+$/.test(url);
    else if (kind === "news") {
      try {
        const u = new URL(url);
        safe = /^https?:$/.test(u.protocol) && !u.username && !u.password;
      } catch { /* Show the title alone. */ }
    } else safe = /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|(?:pin|zvideo)\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(url);
    if (safe) Object.assign(text, {href:url, target:"_blank", rel:"noopener noreferrer", referrerPolicy:"no-referrer"});
    return text;
  }

  function create(panel, api, onUnauthorized) {
    const bar = el("div", "follow-tabs"), status = el("p", "recommend-status"), body = el("div", "recommend-scroll");
    const refresh = button("refresh", "刷新", () => load(view));
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "知乎关注内容");
    status.setAttribute("role", "status");
    status.hidden = true;
    for (const [key, name] of Object.entries(tabs)) {
      const tab = button("view", name, () => select(key));
      tab.dataset.view = key;
      bar.append(tab);
    }
    bar.append(refresh);
    panel.replaceChildren(bar, status, body);

    let visible = false, view = "posts", data, request, deck, notice = "";
    const decks = new Map(), votes = new Map(), writes = new Set();
    function message(value = "") {
      status.textContent = line(notice, value);
      status.hidden = !status.textContent;
    }
    function clear() {
      deck = data = null;
      notice = "";
      decks.clear();
      votes.clear();
      body.replaceChildren();
      message();
    }

    // A post may occur in a discussion and in several people's histories.
    // Share its vote by permalink, without moving the cards during this visit.
    function feedback(target, id, current) {
      const key = target + ":" + id;
      if (!votes.has(key)) votes.set(key, {value:current, busy:false, buttons:[]});
      const state = votes.get(key);
      const group = el("div", "recommend-feedback");
      group.dataset.target = target;
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", ({post:"帖子评价",topic:"问题偏好",person:"人物偏好"})[target]);
      function sync() {
        for (const control of state.buttons) {
          const active = state.value === control.dataset.action;
          control.disabled = state.busy;
          control.setAttribute("aria-pressed", String(active));
          control.title = active ? "再次点选可撤销" : "仅调整 Loom 的推荐";
        }
      }
      async function choose(value) {
        if (state.busy) return;
        if (state.value === value) value = null;
        state.busy = true;
        sync();
        message();
        const send = api("zhihu/brief/feedback", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({target,id,value}), keepalive:true, signal:AbortSignal.timeout(12000),
        });
        writes.add(send);
        try {
          const result = await send;
          if (!result?.ok) throw Error();
          state.value = value;
        } catch (error) {
          if (error.status === 401) onUnauthorized();
          else if (votes.get(key) === state) {
            if (error.status === 409) load(view, "内容已变化，反馈未保存。");
            else message("反馈未保存，请重试。");
          }
        } finally {
          state.busy = false;
          sync();
          writes.delete(send);
        }
      }
      ["useful", "less"].forEach((value, i) => {
        const control = button(value, labels[target][i], () => choose(value));
        control.prepend(LoomIcons.create("check"));
        state.buttons.push(control);
        group.append(control);
      });
      sync();
      return group;
    }

    function authorLink(container, item) {
      // Display names are not identities. Match a profile or an exact work.
      const index = data.author.findIndex(a => item.authorId ? a.id === item.authorId :
        a.items.some(work => work.url === item.url));
      if (index >= 0) container.append(button("author", "看看作者 →", () => select("author", index)));
    }
    function evidence(item, showVote, lead, discussion) {
      const block = el("div", "follow-evidence"), insight = item.insight;
      block.append(link(item.url, line(item.author, item.kind, item.title)));
      if (item.signals?.length) block.append(el("p", "follow-note", item.signals.join(" · ")));
      if (!lead) describe(block, item);
      if (insight?.evidence) block.append(el("p", "follow-quote", insight.evidence));
      if (insight?.comparedUrl === item.url) block.append(el("p", "follow-note", "与上次采集的正文对比"));
      else if (insight?.comparedUrl) block.append(link(insight.comparedUrl, "对照原文 ↗"));
      const news = insight?.news;
      if (news) block.append(link(news.url, "相关报道 · " + news.title, "news"), el("p", "", news.reason));
      if (discussion && !lead) authorLink(block, item);
      if (showVote) block.append(feedback("post", item.url, item.feedback));
      return block;
    }
    function describe(container, item) {
      const claim = item.insight?.claim || (item.scope !== "title" && item.text);
      const prefix = claim && !item.insight?.claim ? "原文节选" : scope[item.scope];
      container.append(el("p", "follow-note", line(item.author, item.kind, prefix)));
      if (claim) container.append(el("p", "recommend-summary", claim));
      if (item.insight?.delta) container.append(el("p", "recommend-summary", "新增 · " + item.insight.delta));
    }
    function article(entry) {
      const row = el("li"), card = el("article", "recommend-card");
      const person = Boolean(entry.role), topic = entry.kind === "问题";
      const items = entry.items;
      const lead = items[0]?.kind === "问题" ? items.find(item => item.kind === "回答") || items[0] : items[0];
      if (person) {
        const followed = entry.followed == null ? "关注状态未知" : entry.followed ? "已关注" : "未关注";
        card.append(el("p", "follow-note", line(entry.role === "author" ? "创作者" : "筛选者", followed)),
          link(entry.url, entry.name, "person"), el("p", "recommend-summary", entry.reason));
        if (lead) card.append(link(lead.url, lead.title));
      } else {
        card.append(el("p", "follow-note", line(entry.unusual && "少见交集", entry.reason)),
          link(lead?.url || entry.url, entry.title));
      }
      if (lead) describe(card, lead);
      const details = el("details", "follow-details");
      details.append(el("summary", "", person ? (entry.role === "author" ? "代表作品与依据" : "选过的帖子与依据") : "原文与依据"));
      if (topic) details.append(link(entry.url, "查看整个问题 ↗"));
      for (const item of items) details.append(evidence(item, person || topic, item === lead, !person));
      card.append(details);
      if (!person && lead) authorLink(card, lead);
      if (entry.role === "author") card.append(button("back", "← 返回讨论", () => select("posts")));
      card.append(el("p", "follow-note follow-hint", "反馈仅影响 Loom 推荐，再点可撤销。"));
      if (person || topic) card.append(feedback(person ? "person" : "topic", entry.id, entry.feedback));
      else if (lead) card.append(feedback("post", lead.url, lead.feedback));
      row.append(card);
      row.inert = true;
      return row;
    }

    function brief(items) {
      const list = el("ul", "follow-brief");
      for (const item of items) {
        const row = el("li");
        row.append(el("p", "follow-note", line(item.label, item.at && dates.format(item.at))), link(item.url, item.title));
        if (item.note) row.append(el("p", "recommend-summary", item.note));
        list.append(row);
      }
      return list;
    }
    function align(at) {
      if (!deck?.rail?.children[at]) return;
      const {rail, index} = deck;
      if (at !== index && rail.children[index].contains(document.activeElement)) rail.focus({preventScroll:true});
      rail.children[index].inert = true;
      rail.children[at].inert = false;
      deck.index = at;
      deck.width = rail.getBoundingClientRect().width;
      rail.scrollLeft = deck.width * at;
    }
    function createDeck(key, rows) {
      if (!rows.length) return {node:el("p", "recommend-empty", "暂无" + tabs[key] + "，请稍后刷新。")};
      if (key === "brief") return {node:brief(rows)};
      const rail = el("ul", "recommend-articles");
      rail.tabIndex = 0;
      rail.setAttribute("aria-label", tabs[key] + "，左右滑动或按左右方向键翻页");
      rail.append(...rows.map(article));
      rail.addEventListener("scroll", () => {
        if (rail !== deck?.rail || !deck.width || rail.getBoundingClientRect().width !== deck.width) return;
        const at = Math.round(rail.scrollLeft / deck.width);
        if (at !== deck.index && Math.abs(rail.scrollLeft - at * deck.width) <= 1) align(at);
      }, {passive:true});
      return {node:rail, rail, index:0};
    }
    function select(key, index) {
      view = key;
      for (const tab of bar.querySelectorAll("[data-view]"))
        tab.setAttribute("aria-pressed", String(key === tab.dataset.view));
      if (!data) return;
      if (!decks.has(key)) decks.set(key, createDeck(key, data[key]));
      const next = decks.get(key);
      if (next !== deck) {
        deck = next;
        body.replaceChildren(deck.node);
        body.scrollTop = 0;
      }
      if (deck.rail) align(index ?? deck.index);
    }
    new ResizeObserver(() => {
      if (deck?.rail?.clientWidth && deck.rail.getBoundingClientRect().width !== deck.width) align(deck.index);
    }).observe(body);
    panel.addEventListener("keydown", event => {
      if (!deck?.rail || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft") align(deck.index - 1);
      else if (event.key === "ArrowRight") align(deck.index + 1);
      else return;
      event.preventDefault();
    });

    async function load(key, warning = "") {
      if (!visible || request) return;
      clear();
      select(key);
      const controller = request = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      refresh.disabled = true;
      message("正在读取知乎关注…");
      try {
        await Promise.allSettled([...writes]);
        if (request !== controller) return;
        const result = await api("zhihu/brief", {signal:controller.signal});
        if (request !== controller) return;
        notice = (result.notices || []).join(" ");
        if (result.state === "accountChanged") {
          message(notice ? "" : "知乎账号已变更，请先核对关注来源。");
          return;
        }
        const {posts = [], people = [], analysisState} = result.discovery || {};
        data = {posts, author:people.filter(p => p.role === "author"),
          curator:people.filter(p => p.role === "curator"), brief:result.items || []};
        if (analysisState === "unavailable") notice = line(notice, "原文分析暂不可用。");
        message(warning);
        select(!posts.length && view === "posts" && data.brief.length ? "brief" : view);
      } catch (error) {
        if (request !== controller) return;
        clear();
        if (error.status === 401) return onUnauthorized();
        message("知乎关注暂时无法读取，请点刷新重试。");
      } finally {
        clearTimeout(timeout);
        if (request === controller) { request = null; refresh.disabled = false; }
      }
    }
    function show(open) {
      if (visible === open) return;
      visible = open;
      if (open) load("posts");
      else {
        request?.abort();
        request = null;
        refresh.disabled = false;
        clear();
      }
    }
    return {show, reset:() => show(false)};
  }
  return {create};
})();
