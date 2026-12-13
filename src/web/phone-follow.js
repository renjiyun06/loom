"use strict";

globalThis.LoomPhoneFollow = (() => {
  const {el, button, paragraph} = LoomPhoneCards;
  const scope = {body:"根据正文整理", excerpt:"根据节选整理", title:"只有标题"};
  const dates = new Intl.DateTimeFormat("zh-CN", {month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
  const line = (...parts) => parts.filter(Boolean).join(" · ");
  function link(url, title, kind = "post", cls = "recommend-source") {
    const text = el("a", cls, title);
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
    function refresh() {
      const control = button("refresh", "刷新", () => load());
      control.prepend(LoomIcons.create("rotate-cw"));
      return control;
    }
    status.setAttribute("role", "status");
    status.hidden = true;
    panel.replaceChildren(status, body);

    let visible = false, data, request, deck, notice = "";
    const profiles = new Map();
    function message(value = "") {
      status.textContent = line(notice, value);
      status.hidden = !status.textContent;
    }
    function clear() {
      deck = data = null;
      notice = "";
      profiles.clear();
      body.replaceChildren();
      message();
    }

    function fold(label, cls, populate) {
      const section = LoomPhoneCards.details(label, cls);
      if (populate) section.addEventListener("toggle", () => populate(section), {once:true});
      return section;
    }

    function describe(container, item) {
      const insight = item.insight;
      const claim = insight?.claim || (item.scope !== "title" && item.text);
      const source = claim && !insight?.claim ? "原文节选" : scope[item.scope];
      if (claim) container.append(el("p", "recommend-summary", claim));
      if (insight?.delta) {
        const update = insight.comparedUrl === item.url;
        const label = update ? "这次更新" : insight.comparedUrl ? "观点对比" : "新信息";
        const delta = !update && item.kind === "回答" && insight.comparedUrl
          ? insight.delta.replaceAll("对照帖", "另一篇回答") : insight.delta;
        container.append(paragraph("recommend-summary", label, delta));
      }
      container.append(el("p", "recommend-note", line(item.author, item.kind, source)));
    }

    function pickAction(picks) {
      const liked = picks.every(p => p.action.includes("赞同"));
      const saved = picks.every(p => p.action.includes("收藏"));
      return liked && saved ? "赞同并收藏了" : liked ? "赞同了" : saved ? "收藏了" : "赞同或收藏了";
    }

    // The question and an individual answer have different audiences.
    function explain(entry, lead) {
      const picks = lead?.pickers || [];
      const n = entry.peopleCount, count = picks.length;
      const wider = entry.kind === "问题" && n > 1 && n > count;
      const about = wider ? "关注动态里有 " + n + " 人参与了这个问题" : "";
      if (count) {
        const subject = count === 1 ? "「" + picks[0].name + "」" : " " + count + " 人";
        const target = lead.kind === "回答" ? "这篇回答" : lead.kind === "文章" ? "这篇文章" : "这条内容";
        return (wider ? about + "，其中" : "你关注的") +
          subject + pickAction(picks) + target + "。";
      }
      if (wider) return about + "。";
      if (lead?.signals?.length) return lead.signals[0] + "。";
      return "";
    }

    function contextFor(section, entry) {
      const {overlap,answerCount,items} = entry;
      if (overlap?.length === 2 && overlap[0] !== overlap[1]) {
        section.append(el("p", "recommend-summary", "在最近的关注动态里，这是第一次看到「" +
          overlap.join("」和「") + "」参与同一个讨论。"));
      }
      const shown = items.filter(item => item.kind === "回答").length;
      if (answerCount > shown && shown) section.append(el("p", "recommend-note",
        "关注动态里出现了 " + answerCount + " 篇回答，这里列出 " + shown + " 篇。"));
    }

    function evidence(item, lead, sameQuestion = false) {
      const block = el("div", "follow-evidence"), insight = item.insight;
      const title = sameQuestion && item.kind === "回答" && item.author
        ? item.author + "的回答" : line(item.author, item.kind, item.title);
      block.append(link(item.url, title));
      if (!lead) describe(block, item);
      else {
        block.append(el("p", "recommend-note", line(scope[item.scope], data.historyDays && "人物依据来自近 " + data.historyDays + " 天的关注动态")));
        if (!insight?.claim && item.text && item.scope !== "title") block.append(el("p", "recommend-summary", item.text));
        if (insight?.worth && insight.delta) block.append(paragraph("recommend-summary", "对比", insight.delta));
      }
      if (insight?.evidence) block.append(el("p", "follow-quote", insight.evidence));
      if (insight?.comparedUrl && insight.comparedUrl !== item.url)
        block.append(link(insight.comparedUrl, "查看用来比较的原文"));
      const news = insight?.news;
      if (news) block.append(link(news.url, "相关报道 · " + news.title, "news"), el("p", "", news.reason));
      if (item.signals?.length) block.append(el("p", "recommend-note", item.signals.join("、")));
      return block;
    }

    function person(info, action, original) {
      const block = el("div", "follow-person");
      block.dataset.person = info.id;
      const title = el("p", "follow-name");
      title.append(link(info.url, info.name, "person", "recommend-title"));
      const relation = action || (info.followed == null ? "" : info.followed ? "已关注" : "未关注");
      if (relation) title.append(el("span", "recommend-note", relation));
      block.append(title);
      const author = info.role === "author", count = info.postCount;
      block.append(el("p", "recommend-summary", assessment(info, author)));
      const other = info.items.filter(work => work.url !== original?.url);
      const when = data.historyDays ? "近 " + data.historyDays + " 天" : "最近";
      if (count > 1 || (!original && count)) {
        const total = author ? "有 " + count + " 篇作品出现在你的关注动态里"
          : "共赞同或收藏了 " + count + " 篇帖子";
        const topics = info.topicCount > 1 && info.topicCount < count ? "，涉及 " + info.topicCount + " 个话题" : "";
        const text = !author && original && !topics
          ? "除了这篇，还赞同或收藏了 " + (count - 1) + " 篇帖子" : total + topics;
        block.append(el("p", "recommend-summary", when + "，" + text + "。"));
      }
      if (other.length) {
        const example = other.find(work => work.title && work.title !== original?.title);
        const prefix = author ? "还写过" : "还选过";
        const label = example && original && example.title.length <= 42 ? prefix + "《" + example.title + "》" : author ? "查看作品" : "查看选过的帖子";
        block.append(fold(label, "follow-works", section => {
          for (const item of other) section.append(evidence(item, false));
        }));
      }
      return block;
    }

    function relations(container, item) {
      const writer = profiles.get(item.authorId);
      const author = el("section", "follow-author");
      author.append(el("h3", "recommend-note", "谁写的"));
      if (writer) author.append(person(writer, "", item));
      else if (item.author) author.append(el("p", "recommend-summary", item.author));
      else author.append(el("p", "recommend-note", "这条动态没有提供作者信息。"));
      container.append(author);
      // Never attribute a different answer's votes or a question follow to this post.
      const picks = orderedPicks(item);
      const area = el("section", "follow-curators");
      area.append(el("h3", "recommend-note", "谁赞同或收藏了这篇"));
      if (!picks.length) area.append(el("p", "recommend-note", "关注动态里还没有这篇的赞同或收藏记录。"));
      const show = (box, pick) => {
        const info = profiles.get(pick.id);
        if (info) box.append(person(info, pick.action, item));
        else box.append(el("p", "recommend-summary", line(pick.name, pick.action)));
      };
      for (const pick of picks.slice(0, 3)) show(area, pick);
      if (picks.length > 3) area.append(fold("还有 " + (picks.length - 3) + " 人", "follow-others",
        section => { for (const pick of picks.slice(3)) show(section, pick); }));
      container.append(area);
    }

    function highlight(item) {
      if (!item || item.scope === "title") return "只有标题，暂时无法判断内容价值。";
      const info = item.insight;
      if (info?.worth && info.evidence) return info.worth;
      if (info?.delta) return info.comparedUrl === item.url
        ? info.delta : info.delta.replaceAll("对照帖", "另一篇回答");
      if (info?.news?.reason) return "可对照相关报道读。" + info.news.reason;
      if (item.scope === "excerpt") return "仅凭节选还看不出独到之处。";
      return info ? "暂未发现明确的新信息。" : "现有内容不足以判断。";
    }

    function preview(card, lead) {
      const claim = lead?.insight?.claim;
      if (claim || (lead?.text && lead.scope !== "title")) {
        const text = claim || lead.text;
        const brief = !claim && text.length > 76 ? text.slice(0,76) + "…" : text;
        const label = !claim ? "原文节选" : lead.scope === "excerpt" ? "据节选" : "";
        card.append(label ? paragraph("recommend-summary", label, brief) : el("p", "recommend-summary", brief));
      }
      card.append(paragraph("follow-why recommend-summary", "看点", highlight(lead)));
    }

    function assessment(info, author) {
      const {kind, count} = info?.track || {};
      const work = author ? "作品" : "选帖";
      if (kind === "useful") return "值得留意，" + count + " 个话题的" + work + "曾对你有用。";
      if (kind === "comparison") return "值得留意，" + count + " 个话题的" + work + "都有新材料或不同解释。";
      if (kind === "early") return "可留意，在 " + count + " 个话题里率先选出了多人赞同或收藏的帖子。";
      if (kind === "multiple") return "可留意，" + count + " 个话题的作品都有多人赞同或收藏。";
      if (!info?.postCount) return "记录不足，暂难判断。";
      if (info.postCount === 1) return "只见到这一篇，先观察。";
      if (info.topicCount === 1) return "只涉及这一个话题，先观察。";
      if (info.days === 1) return "只有一天的记录，先观察。";
      return author ? "先观察，能比较的作品还不够。" : "先观察，暂难判断选帖质量。";
    }

    function orderedPicks(item) {
      const priority = {useful:3, comparison:2, early:1};
      const rank = p => priority[profiles.get(p.id)?.track?.kind] || 0;
      return [...(item.pickers || [])].sort((a,b) => rank(b) - rank(a));
    }

    function verdict(card, author, id, name) {
      const info = profiles.get(id);
      const cls = author ? "follow-author" : "follow-curators";
      const row = el("p", "recommend-summary follow-verdict " + cls);
      row.append(el("span", "recommend-label", author ? "作者" : "筛选者"));
      if (info || name) {
        const person = info ? link(info.url, info.name, "person", "follow-byline") : el("span", "follow-byline", name);
        if (id) person.dataset.person = id;
        row.append(person, assessment(info,author));
      } else row.append(author ? "暂未识别作者。" : "暂未看到其他人赞同或收藏这篇。");
      card.append(row);
    }

    function article(entry) {
      const row = el("li"), card = el("article", "recommend-card");
      const items = entry.items, topic = entry.kind === "问题";
      const lead = items[0]?.kind === "问题" ? items.find(item => item.kind === "回答") || items[0] : items[0];
      const picks = lead ? orderedPicks(lead) : [];
      card.append(link(lead?.url || entry.url, entry.title, "post", "recommend-title"));
      preview(card, lead);
      verdict(card, true, lead?.authorId, lead?.author);
      verdict(card, false, picks[0]?.id, picks[0]?.name);
      const label = picks.length > 1 ? "原文与依据 · 全部 " + picks.length + " 位筛选者" : "原文与依据";
      card.append(fold(label, "follow-originals", details => {
        const reason = explain(entry, lead);
        if (reason) details.append(el("p", "recommend-note", reason));
        contextFor(details, entry);
        if (topic) details.append(link(entry.url, "查看整个问题"));
        if (lead) {
          details.append(evidence(lead, true, topic));
          relations(details, lead);
        }
        for (const item of items) {
          if (item === lead) continue;
          const block = evidence(item, false, topic);
          if (item.author || item.authorId || item.pickers?.length)
            block.append(fold("作者和筛选者", "follow-related", box => relations(box, item)));
          details.append(block);
        }
        morePeople(details, lead);
      }));
      footer(card, lead);
      row.append(card);
      row.inert = true;
      return row;
    }

    function morePeople(extra, lead) {
      const ids = new Set([lead?.authorId, ...(lead?.pickers || []).map(p => p.id)]);
      const others = data.people.filter(p => !ids.has(p.id));
      if (others.length) extra.append(fold("关注动态里的其他作者和读者", "follow-people", section => {
        for (const info of others) section.append(person(info, info.role === "author" ? "作者" : "读者"));
      }));
    }

    function footer(card, lead) {
      const extra = el("footer", "follow-footer");
      if (!lead) morePeople(extra);
      if (data.brief.length && lead) extra.append(fold("本期简报", "follow-digest",
        section => section.append(brief(data.brief))));
      extra.append(refresh());
      card.append(extra);
    }

    function brief(items) {
      const list = el("ul", "follow-brief");
      for (const item of items) {
        const row = el("li");
        row.append(el("p", "recommend-note", line(item.label, item.at && dates.format(item.at))), link(item.url, item.title, "post", "recommend-title"));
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
      rail.setAttribute("aria-label", "知乎关注，左右滑动切换讨论，上下滚动查看作者和赞同或收藏的人");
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

    async function load() {
      if (!visible || request) return;
      clear();
      const controller = request = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      message("正在读取知乎关注…");
      try {
        const result = await api("zhihu/brief", {signal:controller.signal});
        if (request !== controller) return;
        notice = (result.notices || []).join(" ");
        if (result.state === "accountChanged") {
          message(notice ? "" : "知乎账号已变更，请先核对关注来源。");
          body.append(refresh());
          return;
        }
        const {posts = [], people = [], related = [], historyDays, analysisState} = result.discovery || {};
        data = {people, historyDays, brief:result.items || []};
        for (const entry of [...people, ...related]) profiles.set(entry.id, entry);
        if (analysisState === "unavailable") notice = line(notice, "原文分析暂不可用。");
        message();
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
