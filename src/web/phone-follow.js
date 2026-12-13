globalThis.LoomPhoneFollow = (() => {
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
    const status = el("p", "recommend-status"), body = el("div", "recommend-scroll");
    const refresh = () => button("refresh", "刷新", () => load());
    status.setAttribute("role", "status");
    status.hidden = true;
    panel.replaceChildren(status, body);

    let visible = false, data, request, deck, notice = "";
    const profiles = new Map(), votes = new Map(), writes = new Set();
    function message(value = "") {
      status.textContent = line(notice, value);
      status.hidden = !status.textContent;
    }
    function clear() {
      deck = data = null;
      notice = "";
      profiles.clear();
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
            if (error.status === 409) load("内容已变化，反馈未保存。");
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

    function fold(label, cls, populate) {
      const section = el("details", "follow-details " + cls);
      section.append(el("summary", "", label));
      if (populate) section.addEventListener("toggle", () => populate(section), {once:true});
      return section;
    }

    function describe(container, item) {
      const claim = item.insight?.claim || (item.scope !== "title" && item.text);
      const prefix = claim && !item.insight?.claim ? "原文节选" : scope[item.scope];
      const pickCount = item.pickers?.length;
      container.append(el("p", "follow-note", line(item.author, item.kind, prefix,
        pickCount && pickCount + " 人选过这篇")));
      if (claim) container.append(el("p", "recommend-summary", claim));
      if (item.insight?.delta) container.append(el("p", "recommend-summary", "新增 · " + item.insight.delta));
    }

    function evidence(item, lead) {
      const block = el("div", "follow-evidence"), insight = item.insight;
      block.append(link(item.url, line(item.author, item.kind, item.title)));
      if (item.signals?.length) block.append(el("p", "follow-note", item.signals.join(" · ")));
      if (!lead) describe(block, item);
      if (insight?.evidence) block.append(el("p", "follow-quote", insight.evidence));
      if (insight?.comparedUrl === item.url) block.append(el("p", "follow-note", "与上次采集的正文对比"));
      else if (insight?.comparedUrl) block.append(link(insight.comparedUrl, "对照原文 ↗"));
      const news = insight?.news;
      if (news) block.append(link(news.url, "相关报道 · " + news.title, "news"), el("p", "", news.reason));
      if (!lead) block.append(feedback("post", item.url, item.feedback));
      return block;
    }

    function person(info, action, original) {
      const block = el("div", "follow-person");
      block.dataset.person = info.id;
      const title = el("p", "follow-name");
      title.append(link(info.url, info.name, "person"));
      const relation = action || (info.followed == null ? "" : info.followed ? "已关注" : "未关注");
      if (relation) title.append(el("span", "follow-note", relation));
      block.append(title, el("p", "recommend-summary", info.reason));
      const other = info.items.filter(work => work.url !== original);
      if (other.length) {
        block.append(fold(info.role === "author" ? "其他作品" : "还选过哪些帖子", "follow-works",
          section => { for (const item of other) section.append(evidence(item, false)); }));
      }
      block.append(feedback("person", info.id, info.feedback));
      return block;
    }

    function relations(container, item) {
      const writer = profiles.get(item.authorId);
      const author = el("section", "follow-author");
      author.append(el("h3", "", "作者"));
      if (writer) author.append(person(writer, "", item.url));
      else if (item.author) author.append(el("p", "recommend-summary", item.author));
      else author.append(el("p", "follow-note", "这条动态没有提供作者信息。"));
      container.append(author);
      // Never attribute a different answer's votes or a question follow to this post.
      const picks = item.pickers || [];
      const area = el("section", "follow-curators");
      area.append(el("h3", "", "筛选者"));
      if (!picks.length) area.append(el("p", "follow-note", "关注动态里暂未记录到其他人赞同或收藏这篇原文。"));
      const show = (box, pick) => {
        const info = profiles.get(pick.id);
        if (info) box.append(person(info, pick.action, item.url));
        else box.append(el("p", "recommend-summary", line(pick.name, pick.action)));
      };
      for (const pick of picks.slice(0, 3)) show(area, pick);
      if (picks.length > 3) area.append(fold("还有 " + (picks.length - 3) + " 位筛选者", "follow-others",
        section => { for (const pick of picks.slice(3)) show(section, pick); }));
      container.append(area);
    }

    function article(entry) {
      const row = el("li"), card = el("article", "recommend-card");
      const items = entry.items, topic = entry.kind === "问题";
      const lead = items[0]?.kind === "问题" ? items.find(item => item.kind === "回答") || items[0] : items[0];
      card.append(link(lead?.url || entry.url, entry.title),
        el("p", "follow-note", line(entry.unusual && "少见交集", entry.reason)));
      if (lead) describe(card, lead);
      const details = fold("原文与依据", "follow-originals");
      if (topic) details.append(link(entry.url, "查看整个问题 ↗"));
      for (const item of items) {
        const block = evidence(item, item === lead);
        if (item !== lead && (item.author || item.authorId || item.pickers?.length))
          block.append(fold("这篇的作者和筛选者", "follow-related", box => relations(box, item)));
        details.append(block);
      }
      card.append(details);
      if (lead) card.append(feedback("post", lead.url, lead.feedback));
      if (topic) card.append(feedback("topic", entry.id, entry.feedback));
      if (lead) relations(card, lead);
      footer(card, lead);
      row.append(card);
      row.inert = true;
      return row;
    }

    function footer(card, lead) {
      const extra = el("footer", "follow-footer");
      const ids = new Set([lead?.authorId, ...(lead?.pickers || []).map(p => p.id)]);
      const others = data.people.filter(p => !ids.has(p.id));
      if (others.length) extra.append(fold("关注圈里其他值得留意的人", "follow-people", section => {
        for (const info of others) section.append(person(info, info.role === "author" ? "作者" : "筛选者"));
      }));
      if (data.brief.length && lead) extra.append(fold("本期简报", "follow-digest",
        section => section.append(brief(data.brief))));
      extra.append(el("p", "follow-note", "反馈只影响 Loom 推荐，再点可撤销。"), refresh());
      card.append(extra);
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
    function showCards(rows) {
      if (!rows.length) {
        const card = el("article", "recommend-card follow-empty");
        if (data.brief.length) card.append(brief(data.brief));
        else if (!notice) card.append(el("p", "recommend-summary", "暂时没有新的讨论。"));
        footer(card);
        body.replaceChildren(card);
        return;
      }
      const rail = el("ul", "recommend-articles");
      rail.tabIndex = 0;
      rail.setAttribute("aria-label", "知乎关注，左右滑动切换讨论，上下滚动查看作者和筛选者");
      rail.append(...rows.map(article));
      rail.addEventListener("scroll", () => {
        if (rail !== deck?.rail || !deck.width || rail.getBoundingClientRect().width !== deck.width) return;
        const at = Math.round(rail.scrollLeft / deck.width);
        if (at !== deck.index && Math.abs(rail.scrollLeft - at * deck.width) <= 1) align(at);
      }, {passive:true});
      deck = {rail, index:0};
      body.replaceChildren(rail);
      align(0);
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

    async function load(warning = "") {
      if (!visible || request) return;
      clear();
      const controller = request = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      message("正在读取知乎关注…");
      try {
        await Promise.allSettled([...writes]);
        if (request !== controller) return;
        const result = await api("zhihu/brief", {signal:controller.signal});
        if (request !== controller) return;
        notice = (result.notices || []).join(" ");
        if (result.state === "accountChanged") {
          message(notice ? "" : "知乎账号已变更，请先核对关注来源。");
          body.append(refresh());
          return;
        }
        const {posts = [], people = [], related = [], analysisState} = result.discovery || {};
        data = {people, brief:result.items || []};
        for (const entry of [...people, ...related]) profiles.set(entry.id, entry);
        if (analysisState === "unavailable") notice = line(notice, "原文分析暂不可用。");
        message(warning);
        showCards(posts);
      } catch (error) {
        if (request !== controller) return;
        clear();
        if (error.status === 401) return onUnauthorized();
        message("知乎关注暂时无法读取，请点刷新重试。");
        body.append(refresh());
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = null;
      }
    }
    function show(open) {
      if (visible === open) return;
      visible = open;
      if (open) load();
      else {
        request?.abort();
        request = null;
        clear();
      }
    }
    return {show, reset:() => show(false)};
  }
  return {create};
})();
