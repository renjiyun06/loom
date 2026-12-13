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
    return "";
  }

  function create(panel, api, onUnauthorized) {
    const header = el("header"), status = el("p", "recommend-status"), body = el("div", "recommend-scroll");
    const source = el("h2"), counter = el("span", "recommend-position");
    const previous = button("previous", "上一篇", () => go(index - 1), "chevron-left");
    const next = button("next", "下一篇", () => go(index + 1), "chevron-right");
    const fresh = button("fresh", "", () => load("fresh"));
    fresh.setAttribute("aria-live", "polite");
    header.append(source, fresh, previous, counter, next);
    header.hidden = true;
    status.setAttribute("role", "status");
    panel.replaceChildren(header, status, body);

    let visible = false, request, timer, rail, index = 0, railWidth = 0;
    // This visit owns a stable deck. Only keep ids for pages we haven't read yet.
    let baseline, remaining = [], posts = [], arrivals = [];
    const writes = new Set();
    const reading = new WeakSet();
    function message(text) {
      status.textContent = text;
      status.hidden = !text;
    }
    function stop() {
      clearTimeout(timer);
      request?.abort();
      request = null;
    }
    function clear() {
      rail = baseline = null;
      posts = [];
      remaining = [];
      arrivals = [];
      index = 0;
      header.hidden = true;
      source.textContent = fresh.textContent = counter.textContent = "";
      body.replaceChildren();
      message("");
    }
    function getPage(query, signal) {
      return api(endpoint + "?" + new URLSearchParams({rule:"all", unread:1, ...query}), {signal});
    }
    // Restore the vertical offset only when this same unfinished post comes
    // around. An old position must never bypass newer unread recommendations.
    const positionKey = "loom.phone.recommend.all.all";
    function remember() {
      const post = posts[index], card = rail?.children[index]?.firstElementChild;
      if (!post || post.read || !card?.clientHeight) return;
      try {
        const offset = Math.round(card.scrollTop);
        if (offset > 0) localStorage.setItem(positionKey, JSON.stringify({id:post.id, offset}));
        else if (JSON.parse(localStorage.getItem(positionKey))?.id === post.id) localStorage.removeItem(positionKey);
      } catch { /* Browsing still works with storage disabled. */ }
    }
    function restore() {
      try {
        const saved = JSON.parse(localStorage.getItem(positionKey));
        if (!saved || !Number.isFinite(saved.offset)) return;
        const at = posts.findIndex(post => post.id === saved.id);
        if (at >= 0) rail.children[at].firstElementChild.scrollTop = saved.offset;
      } catch { /* No saved position. */ }
    }
    async function save(post, change) {
      const write = api(endpoint + "/read?rule=all&limit=1", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({id:post.id, ...change}), keepalive:true,
      });
      writes.add(write);
      try {
        await write;
        Object.assign(post, change);
        if (change.read && posts.includes(post)) {
          const row = rail.querySelector('[data-post="' + post.id + '"]');
          if (row) row.dataset.read = "true";
        }
        return true;
      } catch (error) {
        if (error.status === 401) onUnauthorized();
        else if (!Object.hasOwn(change, "feedbackReason") && visible && posts.includes(post))
          message(change.read ? "已读状态未保存，下次可能再次看到这篇。" : "反馈未保存，请再试一次。");
        return false;
      } finally { writes.delete(write); }
    }
    async function markRead(post) {
      if (!post || post.read || reading.has(post)) return;
      reading.add(post);
      await save(post, {read:true});
      reading.delete(post);
    }
    function feedbackButtons(post) {
      const group = el("div", "recommend-feedback");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "评价这条推荐");
      let editor, input, submit, hint;
      function syncReason() {
        if (post.feedback !== "less") {
          editor?.remove();
          editor = input = submit = hint = null;
          return;
        }
        if (editor) return;
        editor = el("div", "recommend-reason");
        input = el("textarea");
        Object.assign(input, {rows:2, maxLength:500, value:post.feedbackReason || "",
          placeholder:"不感兴趣的理由（选填）"});
        input.setAttribute("aria-label", input.placeholder);
        hint = el("span");
        hint.setAttribute("role", "status");
        submit = button("save-reason", "保存理由", async () => {
          const feedbackReason = input.value.trim() || null;
          busy(true);
          const saved = await save(post, {feedback:"less", feedbackReason});
          busy(false);
          if (!saved) {
            hint.textContent = "未保存，请重试";
            return;
          }
          input.value = feedbackReason || "";
          changed();
          hint.textContent = feedbackReason ? "理由已保存" : "理由已清除";
        });
        function changed() {
          const text = input.value.trim();
          submit.disabled = text === (post.feedbackReason || "");
          submit.textContent = !text && post.feedbackReason ? "清除理由" : "保存理由";
          hint.textContent = input.value.length + " / 500";
        }
        input.addEventListener("input", changed);
        changed();
        editor.append(input, hint, submit);
        group.append(editor);
      }
      function busy(value) {
        for (const node of choices) node.disabled = value;
        if (editor) {
          input.readOnly = value;
          submit.disabled = value || input.value.trim() === (post.feedbackReason || "");
        }
      }
      const options = [["less", "不感兴趣"], ["useful", "正合我意"]];
      const choices = options.map(([value, label]) => {
        const choice = button(value, label, async () => {
          const feedback = post.feedback === value ? null : value;
          busy(true);
          const saved = await save(post, {feedback, feedbackReason:null});
          busy(false);
          if (!saved) return;
          for (const node of choices)
            node.setAttribute("aria-pressed", String(post.feedback === node.dataset.action));
          syncReason();
          const card = group.parentElement;
          if (editor && posts[index] === post && card) card.scrollTop = card.scrollHeight;
        });
        choice.prepend(LoomIcons.create("check"));
        choice.setAttribute("aria-pressed", String(post.feedback === value));
        return choice;
      });
      group.append(...choices);
      syncReason();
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
    function updateHeader() {
      const post = posts[index];
      const count = posts.length + remaining.length;
      source.textContent = post?.sources?.join(" · ") || "知乎推荐";
      fresh.hidden = !arrivals.length;
      source.hidden = !fresh.hidden;
      if (!fresh.hidden) fresh.textContent = arrivals.length + " 篇新推荐";
      previous.disabled = index === 0;
      next.disabled = index >= rail.childElementCount - 1;
      counter.textContent = Math.min(index + 1, count) + " / " + count;
      counter.setAttribute("aria-label", post ? "本轮第 " + (index + 1) + " 篇，共 " + count + " 篇" : "本轮已看完");
    }
    function turn(at) {
      if (!rail?.children[at] || at === index) return;
      markRead(posts[index]);
      rail.children[index].inert = true;
      index = at;
      rail.children[index].inert = false;
      updateHeader();
      if (needsPage()) load("append");
    }
    function go(at) {
      if (!rail?.children[at]) return;
      align(at);
      turn(at);
    }
    function createRail() {
      const list = el("ul", "recommend-articles");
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
      return list;
    }
    function needsPage() {
      return rail && remaining.length && index >= posts.length - 3;
    }
    function append(items) {
      posts.push(...items);
      rail.append(...items.map(article));
      // The final swipe marks the last article too. The reader can still go back.
      if (!remaining.length) {
        const end = el("li", "recommend-end");
        end.inert = true;
        const card = el("div", "recommend-card");
        card.append(el("strong", "", "本轮已看完"), el("p", "", "右滑可以回看刚才的内容。"));
        end.append(card);
        rail.append(end);
      }
      updateHeader();
    }
    function start(data) {
      clear();
      baseline = new Set(data.unreadIds);
      if (!data.items.length) {
        const empty = data.pending ? "正在筛选，有符合条件的未读内容时会自动显示。"
          : data.deferred ? "暂时没有未读推荐，部分内容稍后会重试。"
          : data.collecting ? "正在获取新推荐…"
          : "暂无未读推荐，有新内容时会自动显示。";
        body.append(el("p", "recommend-empty", empty));
        return;
      }
      const loaded = new Set(data.items.map(p => p.id));
      remaining = data.unreadIds.filter(id => !loaded.has(id));
      rail = createRail();
      header.hidden = false;
      body.replaceChildren(rail);
      append(data.items);
      align(0);
      rail.firstElementChild.inert = false;
      restore();
    }
    function addPage(data) {
      // Deferred matches can arrive inside the cursor range. Leave them for
      // the new-items button instead of inserting them into a reading session.
      const tail = data.items.at(-1)?.id;
      const page = data.items.filter(post => baseline.has(post.id) && !posts.some(p => p.id === post.id));
      remaining = data.more && tail ? remaining.filter(id => id < tail) : [];
      append(page);
    }
    function schedule(ms, mode = "poll") {
      clearTimeout(timer);
      timer = setTimeout(() => load(mode), ms);
    }
    async function load(mode) {
      if (!visible) return;
      stop();
      const controller = request = new AbortController();
      const {signal} = controller;
      const appendPage = mode === "append";
      try {
        // A quick tab switch must not put an article with an in-flight read
        // receipt straight back at the front.
        if (mode === "start" || mode === "fresh") await Promise.allSettled(writes);
        if (signal.aborted) return;
        const query = {limit:mode === "poll" && rail ? 1 : pageSize};
        if (appendPage) query.before = remaining[0] + 1;
        const data = await getPage(query, signal);
        if (signal.aborted) return;
        if (data.state === "accountChanged" || !data.rules.length) {
          clear();
          message(noticeFor(data) || "暂时没有推荐，可以在聊天里告诉我想看什么。");
        } else {
          if (appendPage) addPage(data);
          else if (mode === "poll" && rail) {
            arrivals = data.unreadIds.filter(id => !baseline.has(id));
            updateHeader();
          } else {
            // A late decision on an older post can be the only arrival.
            // On an explicit tap bring the newest arrival to the front.
            const target = mode === "fresh" && data.unreadIds.find(id => !baseline.has(id));
            if (target && target !== data.items[0]?.id) {
              let first = data.items.find(p => p.id === target);
              if (!first) {
                const result = await getPage({before:target + 1, limit:1}, signal);
                if (signal.aborted) return;
                if (result.state === "accountChanged") {
                  clear();
                  message(noticeFor(result));
                  schedule(30000);
                  return;
                }
                if (result.items[0]?.id === target) first = result.items[0];
              }
              if (first) data.items = [first, ...data.items.filter(p => p.id !== target)];
            }
            start(data);
          }
          message(noticeFor(data));
        }
        if (needsPage()) schedule(0, "append");
        else schedule(data.collecting || data.pending ? 5000 : 30000);
      } catch (error) {
        if (signal.aborted) return;
        if (error.status === 401) return onUnauthorized();
        if (mode === "fresh") {
          message("暂时无法更新，请稍后再点新推荐。");
          schedule(5000);
        } else {
          message(error.fromLoom ? error.message : "暂时无法读取推荐流，稍后会自动重试。");
          schedule(5000, mode);
        }
      } finally { if (request === controller) request = null; }
    }
    panel.addEventListener("keydown", event => {
      if (!rail || event.target.matches("textarea") || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft") go(index - 1);
      else if (event.key === "ArrowRight") go(index + 1);
      else return;
      event.preventDefault();
    });
    function show(open, {keepDrawer = false} = {}) {
      if (!open) {
        visible = false;
        stop();
        if (!keepDrawer) clear();
        return;
      }
      if (visible) return;
      visible = true;
      if (rail) load("poll");
      else { message("正在读取推荐…"); load("start"); }
    }
    return {show, reset:() => show(false)};
  }
  return {create};
})();
