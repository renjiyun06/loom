"use strict";

// The drawer shares rules, matches and read flags with World Monitor. Only
// scroll anchors live on this device. Never put article text in web storage.
globalThis.LoomPhoneRecommend = (() => {
  const endpoint = "zhihu/recommend";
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
    let visible = false, selected, snapshot, editor, request, timer, saving;
    let listTop = 0, unread = false, before;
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
    function title(view, label, ...actions) {
      panel.dataset.view = view;
      header.replaceChildren(button("back", view === "editor" ? "取消编辑" : "返回推荐流列表",
        back, "arrow-left"), el("h2", "", label), ...actions);
      if (!header.parentNode) panel.prepend(header);
    }
    function current() { return snapshot?.rules.find(rule => rule.id === selected); }
    function positionKey() { return "loom.phone.recommend." + selected + (unread ? ".unread" : ".all"); }
    function remember() {
      if (!body.clientHeight || editor || !body.childElementCount) return;
      if (!selected) { listTop = body.scrollTop; return; }
      const top = body.getBoundingClientRect().top;
      const first = Array.from(body.querySelectorAll("[data-post]")).find(row => row.getBoundingClientRect().bottom > top);
      if (!first) return;
      try {
        if (!before && body.scrollTop < 2) localStorage.removeItem(positionKey());
        else localStorage.setItem(positionKey(), JSON.stringify({id:Number(first.dataset.post),
          offset:Math.round(top - first.getBoundingClientRect().top)}));
      } catch { /* Browsing still works with storage disabled. */ }
    }
    function position() {
      try {
        const anchor = JSON.parse(localStorage.getItem(positionKey()));
        if (Number.isSafeInteger(anchor?.id) && Number.isFinite(anchor.offset)) return anchor;
      } catch { /* Start at the latest article. */ }
    }
    body.addEventListener("scroll", remember, {passive:true});

    function collection() {
      panel.dataset.view = "list";
      header.remove();
      const list = el("ul", "recommend-rules");
      for (const rule of snapshot?.rules || []) {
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
    function article(post) {
      const row = el("li");
      row.dataset.post = post.id;
      row.dataset.read = post.read;
      const meta = el("div", "recommend-meta");
      const mark = button("read", post.read ? "标为未读" : "标为已读", () => update(!post.read));
      async function update(read) {
        if (mark.disabled || post.read === read) return;
        mark.disabled = true;
        try {
          const data = await send("read", {id:post.id, read}, {rule:selected, limit:1}, {keepalive:true});
          if (!body.contains(row)) {
            // The reader may return to the collection before the write lands.
            if (snapshot && visible && !editor) load();
            return;
          }
          if (data.rule !== selected) return load();
          snapshot.rules = data.rules;
          post.read = read;
          row.dataset.read = read;
          mark.textContent = read ? "标为未读" : "标为已读";
          if (unread && read) {
            row.remove();
            if (!body.querySelector("[data-post]")) load();
          }
        } catch (error) { if (body.contains(row)) failed(error); }
        finally { mark.disabled = false; }
      }
      meta.append(el("span", "", [post.author, post.kind, post.seenAt && time.format(post.seenAt)].filter(Boolean).join(" · ")), mark);
      const link = original(post);
      link.addEventListener("click", () => update(true));
      const summary = post.summary?.trim();
      const text = el("p", "recommend-summary", summary || (post.kind === "视频" ? "视频暂无文字总结" : "待全文复核"));
      text.toggleAttribute("data-pending", !summary);
      row.append(link, text, meta);
      return row;
    }
    function feed(data, append, anchor) {
      const filter = button("unread", "只看未读", () => open(selected, !unread));
      filter.setAttribute("aria-pressed", String(unread));
      title("feed", current().name, filter, button("edit", "编辑规则", () => edit(current())));
      let list = append && body.querySelector("ul");
      if (!list) {
        list = el("ul", "recommend-articles");
        body.replaceChildren(list);
        body.scrollTop = 0;
        if (before) body.prepend(button("latest", "回到最新", () => load({latest:true})));
      }
      body.querySelector('[data-action="more"]')?.remove();
      list.append(...data.items.map(article));
      if (data.more) body.append(button("more", "加载更多", () => load({append:true})));
      if (!list.childElementCount && !data.pending && !data.deferred)
        body.append(el("p", "recommend-empty", unread ? "没有未读内容。" : "还没有符合这条规则的内容。"));
      if (anchor) {
        const rows = [...list.children];
        const row = rows.find(el => Number(el.dataset.post) <= anchor.id) || rows.at(-1);
        if (row) {
          const offset = Number(row.dataset.post) === anchor.id ? anchor.offset : 0;
          body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top + offset;
        }
      }
    }
    function render(data, append = false, anchor, poll = false) {
      // Progress may change many times without any card changing. Keep the
      // current DOM (including focus and text selection) in that case.
      const unchanged = poll && data.rule === snapshot.rule &&
        JSON.stringify(data.rules) === JSON.stringify(snapshot.rules) &&
        (!selected || (data.items.length && data.more === snapshot.more &&
          JSON.stringify(data.items) === JSON.stringify(snapshot.items)));
      snapshot = data;
      if (selected !== data.rule) selected = null;
      // The collection stays a plain list. Show screening progress inside a stream.
      message(!selected && data.rules.length && data.state === "ready" ? "" : noticeFor(data));
      if (!unchanged) {
        if (selected) feed(data, append, anchor);
        else collection();
      }
      if (visible && (data.collecting || data.pending || data.state === "waiting" || data.deferred))
        timer = setTimeout(() => load({poll:true}), data.deferred && !data.pending && !data.collecting ? 60000 : 5000);
    }
    function open(id, onlyUnread = false, saved) {
      stop();
      remember();
      editor = null;
      selected = id;
      unread = onlyUnread;
      before = undefined;
      body.replaceChildren();
      // Snapshots always include all rules. Returning to the collection
      // should not replace a button under the next tap with a second render.
      if (saved || !selected) return render(saved || snapshot);
      title("feed", current()?.name || "推荐流");
      message("正在读取…");
      load();
    }
    function back() {
      if (saving) return;
      if (editor && (editor.name.value !== editor.rule.name || editor.criteria.value !== editor.rule.criteria) &&
          !confirm("放弃未保存的修改？")) return;
      if (editor) open(selected, unread);
      else open(null);
    }
    async function load({append = false, latest = false, poll = false} = {}) {
      if (!visible || editor) return;
      stop();
      const controller = request = new AbortController();
      const query = {limit:selected ? pageSize : 1};
      let anchor = selected && !latest && !append && position();
      if (selected && poll) {
        query.limit = Math.max(pageSize, body.querySelectorAll("[data-post]").length);
        if (before) query.before = before;
      }
      if (selected) query.rule = selected;
      if (unread) query.unread = 1;
      const last = body.querySelector("[data-post]:last-child");
      if (append && last) query.before = last.dataset.post;
      try {
        let data = await send("", null, query, {signal:controller.signal});
        if (request !== controller) return;
        // Leave room for the articles below the anchor, even at a page boundary.
        let start = query.before;
        if (poll && selected) {
          remember();
          anchor = position();
        }
        if (anchor && data.rule === selected && data.more && !data.items.slice(0, -4).some(p => p.id === anchor.id)) {
          const older = await send("", null, {...query, before:anchor.id + 1}, {signal:controller.signal});
          if (request !== controller) return;
          if (older.items[0]?.id === anchor.id) { data = older; start = anchor.id + 1; }
        }
        if (!append) before = start;
        if (latest) {
          try { localStorage.removeItem(positionKey()); } catch { /* Storage is optional. */ }
        }
        render(data, append, anchor, poll);
      } catch (error) {
        if (controller !== request) return;
        if (error.status && error.status < 500) return failed(error);
        message(error.fromLoom ? error.message : "暂时无法读取推荐流，稍后会自动重试。");
        timer = setTimeout(() => load({append, latest, poll}), 5000);
      } finally { if (request === controller) request = null; }
    }
    function edit(rule) {
      stop();
      remember();
      message("");
      const name = Object.assign(el("input"), {name:"name", maxLength:24, value:rule.name,
        placeholder:"例如，数学", autocomplete:"off", enterKeyHint:"next"});
      const criteria = Object.assign(el("textarea"), {name:"criteria", maxLength:500, rows:4,
        value:rule.criteria, placeholder:"例如，想看有推导过程的数学回答，排除课程推广。"});
      const result = el("div", "recommend-preview");
      result.setAttribute("aria-live", "polite");
      const previewButton = button("preview", "预览", () => preview());
      const save = button("save", "保存", () => change("save"));
      save.className = "primary";
      const fields = el("div", "recommend-fields");
      const hint = el("small", "", "预览最新 50 篇中已读到全文的内容。保存后回筛近 30 天。");
      const label = (text, input) => {
        const node = el("label", "", text);
        node.append(input);
        return node;
      };
      title("editor", "编辑推荐流", previewButton, save);
      fields.append(label("名称", name), label("筛选标准", criteria), hint, result,
        button("delete", "删除推荐流", () => change("delete")));
      editor = {name, criteria, rule, result, previewButton};
      body.replaceChildren(fields);
      body.scrollTop = 0;
      name.addEventListener("keydown", event => {
        if (!event.isComposing && event.key === "Enter") { event.preventDefault(); criteria.focus(); }
      });
      criteria.addEventListener("input", () => {
        stop();
        editor.previewing = false;
        result.replaceChildren();
        previewButton.disabled = false;
        message("");
      });
    }
    async function preview() {
      const {criteria, result, previewButton} = editor;
      if (!criteria.value.trim()) { message("请先填写筛选标准。"); criteria.focus(); return; }
      stop();
      if (!editor.previewing) {
        message("");
        result.textContent = "正在试筛，可能需要几分钟。可以直接保存。";
        result.scrollIntoView({block:"nearest"});
      }
      editor.previewing = previewButton.disabled = true;
      const controller = request = new AbortController();
      try {
        const data = await send("preview", {criteria:criteria.value.trim()}, {}, {signal:controller.signal});
        if (request !== controller) return;
        if (data.state === "pending") {
          timer = setTimeout(preview, 2500);
          return;
        }
        result.textContent = data.state !== "ready" ? "暂时无法预览，请稍后再试。" :
          !data.checked ? "暂时没有可预览的全文。" :
            "已按全文筛选 " + data.checked + " 篇，符合 " + data.matched + " 篇" +
            (data.checked < data.total ? "。另有 " + (data.total - data.checked) + " 篇未筛选。" : "。");
        if (data.state === "ready") {
          const inView = result.getBoundingClientRect().top < body.getBoundingClientRect().bottom + 1;
          result.append(...data.items.map(original));
          if (inView && !editor.name.matches(":focus") && !criteria.matches(":focus"))
            result.firstElementChild?.scrollIntoView({block:"nearest"});
        }
      } catch (error) {
        if (request !== controller) return;
        result.replaceChildren();
        failed(error);
      }
      if (request === controller) {
        request = null;
        editor.previewing = previewButton.disabled = false;
      }
    }
    async function change(action) {
      const {name, criteria, rule, previewButton} = editor;
      const remove = action === "delete";
      if (remove && !confirm("删除「" + rule.name + "」推荐流和它的收录记录？其他推荐流不受影响。")) return;
      if (!remove && (!name.value.trim() || !criteria.value.trim())) {
        message("请填写名称和筛选标准。");
        (!name.value.trim() ? name : criteria).focus();
        return;
      }
      stop();
      editor.previewing = previewButton.disabled = false;
      const fields = panel.querySelectorAll("button, input, textarea");
      fields.forEach(node => node.disabled = true);
      const payload = remove ? {id:rule.id} : {id:rule.id, name:name.value.trim(), criteria:criteria.value.trim()};
      const task = saving = send(action, payload, {limit:pageSize});
      message(remove ? "正在删除…" : "正在保存…");
      try {
        const data = await task;
        if (task !== saving) return;
        if (remove || rule.criteria !== payload.criteria) {
          try {
            for (const suffix of [".all", ".unread"]) localStorage.removeItem("loom.phone.recommend." + rule.id + suffix);
          } catch { /* No saved positions. */ }
        }
        open(remove ? null : data.rule, false, data);
      } catch (error) {
        if (task !== saving) return;
        fields.forEach(node => node.disabled = false);
        failed(error);
      } finally { if (saving === task) saving = null; }
    }
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing && (editor || selected)) {
        event.preventDefault();
        back();
      }
    });
    function show(open) {
      if (visible === open) return;
      visible = open;
      if (!open) { stop(); return; }
      if (editor) {
        if (editor.previewing) preview();
        return;
      }
      if (!snapshot) { collection(); message("正在读取推荐流…"); }
      load();
    }
    function reset() {
      show(false);
      header.remove();
      header.replaceChildren();
      body.replaceChildren();
      message("");
      selected = snapshot = editor = saving = before = null;
      listTop = 0;
      unread = false;
    }
    return {show, reset};
  }
  return {create};
})();
