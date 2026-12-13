"use strict";

// The drawer shares rules, matches and read flags with World Monitor. Only
// scroll anchors live on this device. Never put article text in web storage.
globalThis.LoomPhoneRecommend = (() => {
  const endpoint = "zhihu/recommend";
  const combined = {id:"all", name:"全部推荐", criteria:"合并各类推荐，同一篇只显示一次。"};
  const time = new Intl.DateTimeFormat("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit"});
  const pageSize = 30;
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function button(action, label, run, icon) {
    const node = el("button", "quiet");
    node.type = "button";
    node.dataset.action = action;
    if (icon) {
      node.append(LoomIcons.create(icon));
      node.setAttribute("aria-label", label);
    } else node.append(label);
    node.addEventListener("click", run);
    return node;
  }
  function original(post) {
    const link = el("a", "", post.title);
    if (/^https:\/\/(?:www|zhuanlan)\.zhihu\.com\//.test(post.url))
      Object.assign(link, {href:post.url, target:"_blank", rel:"noopener noreferrer", referrerPolicy:"no-referrer"});
    return link;
  }
  function noticeFor(data) {
    if (data.state === "accountChanged") return "知乎账号已变更，请在电脑上切回原账号。";
    if (data.state === "login") return "请在电脑上登录知乎，暂时显示已收录的内容。";
    if (data.state === "unavailable") return "采集暂时中断，仍可阅读已收录的内容。";
    if (data.pending && data.analysisState === "unavailable") return "筛选暂时中断，稍后会自动重试。";
    if (data.pending || data.deferred) return [
      data.pending && data.pending + " 篇待筛选",
      data.deferred && data.deferred + " 篇稍后重试",
    ].filter(Boolean).join(" · ");
    if (data.collecting || data.state === "waiting") return "正在采集知乎推荐…";
    return "";
  }

  function create(panel, api, onUnauthorized) {
    const header = el("header"), status = el("p", "recommend-status"), body = el("div", "recommend-scroll");
    status.setAttribute("role", "status");
    panel.replaceChildren(status, body);
    let visible = false, selected, snapshot, request, timer, rail;
    let listTop = 0, index = 0, railWidth = 0;
    const previous = button("previous", "上一篇", () => go(index - 1), "chevron-left");
    const next = button("next", "下一篇", () => go(index + 1), "chevron-right");
    const counter = button("latest", "", () => go(0, 0));
    counter.title = "回到最新";
    function message(text) {
      status.textContent = text;
      status.hidden = !text;
    }
    function failed(error) {
      if (error.status === 401) return onUnauthorized();
      message(error.fromLoom ? error.message : "暂时无法连接知乎推荐，请稍后重试。");
    }
    function stop() {
      clearTimeout(timer);
      request?.abort();
      request = null;
    }
    function send(action, payload, params, options) {
      return api(endpoint + (action ? "/" + action : "") + "?" + new URLSearchParams(params),
        {...options, ...(action && {method:"POST", body:JSON.stringify(payload), headers:{"Content-Type":"application/json"}})});
    }
    function title() {
      panel.dataset.view = "feed";
      header.replaceChildren(button("back", "返回推荐流列表", () => open(null), "arrow-left"),
        el("h2", "", current()?.name || "推荐流"));
      if (!header.parentNode) panel.prepend(header);
    }
    function current() {
      if (selected === combined.id) return {...combined, total:snapshot.combinedTotal};
      return snapshot?.rules.find(rule => rule.id === selected);
    }
    function positionKey() { return "loom.phone.recommend." + selected + ".all"; }
    function currentPosition() {
      const row = rail?.children[index];
      if (row) return {id:Number(row.dataset.post), index, offset:Math.round(row.firstElementChild.scrollTop)};
    }
    function remember() {
      if (!body.clientHeight) return;
      if (!selected) { listTop = body.scrollTop; return; }
      const anchor = currentPosition();
      if (!anchor) return;
      try {
        if (!index && anchor.offset < 2) localStorage.removeItem(positionKey());
        else localStorage.setItem(positionKey(), JSON.stringify(anchor));
      } catch { /* Browsing still works with storage disabled. */ }
    }
    function position() {
      try {
        const anchor = JSON.parse(localStorage.getItem(positionKey()));
        if (Number.isSafeInteger(anchor?.id) && Number.isFinite(anchor.offset)) return anchor;
      } catch { /* Start at the latest article. */ }
    }
    body.addEventListener("scroll", () => { if (!selected) remember(); }, {passive:true});

    function collection() {
      rail = null;
      panel.dataset.view = "list";
      header.remove();
      const list = el("ul", "recommend-rules");
      const streams = snapshot?.rules.length ? [combined, ...snapshot.rules] : [];
      for (const rule of streams) {
        const li = el("li");
        const row = button("open", "", () => open(rule.id));
        row.dataset.rule = rule.id;
        row.append(el("strong", "", rule.name), el("span", "recommend-criteria", rule.criteria));
        li.append(row);
        list.append(li);
      }
      body.replaceChildren(list);
      if (snapshot && !snapshot.rules.length && snapshot.state !== "accountChanged")
        body.append(el("p", "recommend-empty", "还没有推荐流。可以在聊天里告诉我想看什么。"));
      body.scrollTop = listTop;
    }
    async function save(post, change) {
      const rule = selected;
      try {
        const data = await send("read", {id:post.id, ...change}, {rule, limit:1}, {keepalive:true});
        if (rule !== selected || !snapshot?.items.includes(post) || data.rule !== rule) {
          // A refresh or stream switch can race the write. Refresh only if
          // the current view could now have a stale copy of this article.
          if (visible && selected && (rule === selected || change.read)) load();
          return false;
        }
        snapshot.rules = data.rules;
        Object.assign(post, change);
        return true;
      } catch (error) {
        if (visible && selected === rule) failed(error);
        return false;
      }
    }
    const reading = new WeakSet();
    async function markRead(post) {
      if (post.read || reading.has(post)) return;
      reading.add(post);
      if (await save(post, {read:true})) {
        const row = rail?.querySelector('[data-post="' + post.id + '"]');
        if (row) row.dataset.read = "true";
      }
      reading.delete(post);
    }
    function feedbackButtons(post) {
      const group = el("div", "recommend-feedback");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "评价这条推荐");
      const options = [["less", "不感兴趣"], ["useful", "正合我意"]];
      const choices = options.map(([value, label]) => {
        const choice = button(value, label, async () => {
          const feedback = post.feedback === value ? null : value;
          for (const node of choices) node.disabled = true;
          await save(post, {feedback});
          for (const node of choices) {
            node.setAttribute("aria-pressed", String(post.feedback === node.dataset.action));
            node.disabled = false;
          }
        });
        choice.prepend(LoomIcons.create("check"));
        choice.setAttribute("aria-pressed", String(post.feedback === value));
        return choice;
      });
      group.append(...choices);
      return group;
    }
    function article(post) {
      const row = el("li");
      row.dataset.post = post.id;
      row.dataset.read = post.read;
      const card = el("article", "recommend-card");
      card.addEventListener("scroll", () => {
        if (rail?.children[index] === row) remember();
      }, {passive:true});
      const meta = el("div", "recommend-meta",
        [post.author, post.kind, post.seenAt && time.format(post.seenAt)].filter(Boolean).join(" · "));
      const link = original(post);
      link.addEventListener("click", () => markRead(post));
      const summary = post.summary?.trim();
      const text = el("p", "recommend-summary", summary || (post.kind === "视频" ? "视频暂无文字总结" : "待全文复核"));
      text.toggleAttribute("data-pending", !summary);
      if (post.sources?.length) card.append(el("div", "recommend-sources", post.sources.join(" · ")));
      card.append(link, text, meta, feedbackButtons(post));
      row.append(card);
      row.inert = true;
      return row;
    }
    // During a resize an old pixel offset can arrive before the browser
    // re-snaps the list. Keep the article index until the new width is set.
    function align(at) {
      railWidth = rail.getBoundingClientRect().width;
      rail.scrollLeft = at * railWidth;
    }
    new ResizeObserver(() => {
      if (rail?.clientWidth && rail.getBoundingClientRect().width !== railWidth) align(index);
    }).observe(body);
    function activate(at) {
      if (at !== index && rail.children[index]) rail.children[index].inert = true;
      index = at;
      rail.children[index].inert = false;
      previous.disabled = index === 0;
      next.disabled = index === rail.childElementCount - 1;
      counter.textContent = (index + 1) + " / " + current().total;
      counter.setAttribute("aria-label", "第 " + (index + 1) + " 篇，共 " + current().total + " 篇，回到最新");
      remember();
      prefetch();
    }
    function prefetch() {
      // Append before the last swipe, leaving the current snap target in place.
      if (rail && snapshot.more && index >= rail.childElementCount - 3 && !request) load({append:true});
    }
    function turn(at) {
      if (!rail?.children[at] || at === index) return;
      markRead(snapshot.items[index]);
      activate(at);
    }
    function go(at, offset) {
      if (!rail?.children[at]) return;
      align(at);
      // Restoring a position or jumping to the newest card is not a page turn.
      if (offset == null) return turn(at);
      rail.children[at].firstElementChild.scrollTop = offset;
      activate(at);
    }
    function feed(data, append, anchor) {
      if (append) {
        rail.append(...data.items.map(article));
        activate(index);
        return;
      }
      title();
      if (!data.items.length) {
        rail = null;
        body.replaceChildren();
        if (!data.pending && !data.deferred)
          body.append(el("p", "recommend-empty", selected === combined.id
            ? "还没有符合筛选条件的推荐。" : "还没有符合这条规则的内容。"));
        return;
      }
      header.append(previous, counter, next);
      rail = el("ul", "recommend-articles");
      rail.append(...data.items.map(article));
      const list = rail;
      const settled = () => {
        if (!visible || list !== rail || !railWidth || list.getBoundingClientRect().width !== railWidth) return;
        const at = Math.round(list.scrollLeft / railWidth);
        if (Math.abs(list.scrollLeft - at * railWidth) <= 1) turn(at);
      };
      // Only a completed snap counts. Reversing a drag must leave the article unread.
      if ("onscrollend" in list) list.addEventListener("scrollend", settled);
      else {
        let timeout, touching = false;
        const schedule = () => {
          clearTimeout(timeout);
          if (!touching) timeout = setTimeout(settled, 100);
        };
        const touch = event => {
          touching = event.touches.length > 0;
          schedule();
        };
        for (const type of ["touchstart", "touchend", "touchcancel"])
          list.addEventListener(type, touch, {passive:true});
        list.addEventListener("scroll", schedule, {passive:true});
      }
      body.replaceChildren(rail);
      const at = anchor ? data.items.findIndex(item => item.id === anchor.id) : -1;
      if (at < 0) go(0, 0);
      else go(at, anchor.offset);
    }
    function render(data, append = false, anchor, poll = false) {
      if (selected !== data.rule) selected = null;
      // Keep focus, selection and native scrolling during progress-only updates.
      const unchanged = poll && JSON.stringify(data.rules) === JSON.stringify(snapshot.rules) && (selected
        ? rail && data.more === snapshot.more && data.combinedTotal === snapshot.combinedTotal &&
          JSON.stringify(data.items) === JSON.stringify(snapshot.items)
        : panel.dataset.view === "list");
      if (append && selected) snapshot = {...data, items:snapshot.items.concat(data.items)};
      else if (unchanged) snapshot = {...data, items:snapshot.items};
      else snapshot = data;
      message(!selected && data.rules.length && data.state === "ready" ? "" : noticeFor(data));
      if (!unchanged) {
        if (selected) feed(data, append, anchor);
        else collection();
      }
      if (visible && (data.collecting || data.pending || data.state === "waiting" || data.deferred))
        timer = setTimeout(() => load({poll:true}), data.deferred && !data.pending && !data.collecting ? 60000 : 5000);
    }
    function open(id) {
      stop();
      remember();
      selected = id;
      rail = null;
      index = 0;
      body.replaceChildren();
      if (!selected) return render(snapshot);
      title();
      message("正在读取…");
      load();
    }
    async function load({append = false, poll = false} = {}) {
      if (!visible) return;
      stop();
      const controller = request = new AbortController();
      const anchor = selected && !append && (currentPosition() || position());
      const query = {limit:1};
      if (selected) {
        query.rule = selected;
        query.limit = pageSize;
        if (append) query.before = snapshot.items.at(-1).id;
        else if (rail) query.limit = Math.max(pageSize, rail.childElementCount);
        else if (Number.isSafeInteger(anchor?.index) && anchor.index >= 0)
          query.limit = pageSize * (1 + Math.floor(anchor.index / pageSize));
        query.limit = Math.min(1000, query.limit);
      }
      const read = () => send("", null, query, {signal:controller.signal});
      try {
        let data = await read();
        if (request !== controller) return;
        // A saved article can move back as new matches arrive. Keep earlier
        // pages reachable by swiping right, even with a legacy id-only anchor.
        while (anchor && data.rule === selected && data.more && data.items.at(-1)?.id > anchor.id) {
          query.before = data.items.at(-1).id;
          const older = await read();
          if (request !== controller) return;
          if (older.rule !== selected) { data = older; break; }
          data = {...older, items:data.items.concat(older.items)};
        }
        render(data, append, currentPosition() || anchor, poll);
        request = null;
        prefetch();
      } catch (error) {
        if (request !== controller) return;
        if (error.status && error.status < 500) return failed(error);
        message(error.fromLoom ? error.message : "暂时无法读取推荐流，稍后会自动重试。");
        timer = setTimeout(() => load({append, poll}), 5000);
      } finally { if (request === controller) request = null; }
    }
    panel.addEventListener("keydown", event => {
      if (!selected || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape") open(null);
      else if (event.key === "ArrowLeft") go(index - 1);
      else if (event.key === "ArrowRight") go(index + 1);
      else return;
      event.preventDefault();
    });
    function show(open) {
      if (visible === open) return;
      visible = open;
      if (!open) { stop(); return; }
      if (!snapshot) { collection(); message("正在读取推荐流…"); }
      load();
    }
    function reset() {
      show(false);
      header.remove();
      header.replaceChildren();
      body.replaceChildren();
      message("");
      selected = snapshot = rail = null;
      listTop = index = 0;
    }
    return {show, reset};
  }
  return {create};
})();
