((request) => {
  const pageError = message => ({ state: "pageError", message });
  const status = performance.getEntriesByType("navigation")[0]?.responseStatus;
  const visible = element => element.getClientRects().length > 0;
  if (request.command === "list" && location.href === "about:blank") return { state: "loading", candidates: [] };
  if (/^\/(?:account\/unhuman|captcha)(?:\/|$)/.test(location.pathname) && location.hostname.endsWith(".zhihu.com")) {
    return pageError("知乎要求页面验证，请在专用浏览器完成验证后重新启动。");
  }
  if (location.protocol !== "https:" || location.hostname !== "www.zhihu.com") {
    return pageError("知乎浏览器离开了推荐页");
  }
  if (/^\/(?:signin|login)(?:\/|$)/.test(location.pathname)) {
    return pageError("当前 Loom 浏览器会话需要登录知乎");
  }
  if (status >= 400) {
    return pageError("知乎推荐页请求失败（HTTP " + status + "）");
  }
  if (location.pathname !== "/") {
    return pageError("知乎浏览器离开了推荐页");
  }
  if ([...document.querySelectorAll(".SignFlow, .Captcha, [data-captcha], .AppHeader-login")].some(visible)) {
    return pageError("知乎要求登录或进行页面验证");
  }

  const cardElements = [...document.querySelectorAll(".TopstoryItem")];
  function record(card) {
    const item = card.querySelector(".AnswerItem, .ArticleItem");
    if (!item) return null;
    const kind = item.classList.contains("AnswerItem") ? "answer" : "article";
    const heading = item.querySelector(".ContentItem-title, h2, h3");
    const links = [...item.querySelectorAll("a[href]")].filter(link => !link.closest(".RichContent-inner"));
    const hrefs = [
      heading?.querySelector("a[href]")?.href,
      item.querySelector("meta[itemprop=url]")?.content,
      ...links.map(link => link.href)
    ];
    for (const href of hrefs) {
      if (!href || !URL.canParse(href, location.href)) continue;
      const url = new URL(href, location.href);
      if (url.protocol !== "https:") continue;
      const match = kind === "answer" && url.hostname === "www.zhihu.com"
        ? url.pathname.match(/^\/question\/\d+\/answer\/(\d+)\/?$/)
        : kind === "article" && url.hostname === "zhuanlan.zhihu.com"
          ? url.pathname.match(/^\/p\/(\d+)\/?$/)
          : null;
      if (!match) continue;
      const title = heading?.innerText.trim()
        || item.querySelector("meta[itemprop=headline]")?.content.trim();
      if (!title) return null;
      return {
        card: item,
        candidate: {
          id: kind + "-" + match[1],
          kind,
          title,
          url: url.origin + url.pathname.replace(/\/$/, "")
        }
      };
    }
    return null;
  }

  if (request.command === "scroll") {
    const page = document.scrollingElement;
    window.scrollTo({ top: page.scrollHeight, behavior: "instant" });
    return { state: "ok" };
  }
  const records = [];
  for (const card of cardElements) {
    const current = record(card);
    if (current) records.push(current);
  }
  if (request.command === "list") {
    const feed = document.querySelector(".Topstory, .Topstory-mainColumn");
    if (!feed && !cardElements.length) return { state: "loading", candidates: [] };
    return { state: "ok", candidates: records.map(row => row.candidate) };
  }

  const row = records.find(current => current.candidate.id === request.id);
  if (!row) return { state: "unavailable" };
  const body = row.card.querySelector(".RichContent-inner");
  const text = body?.innerText.trim() || "";
  const buttons = [...row.card.querySelectorAll("button, [role=button]")].filter(visible);
  const expand = buttons.find(button => {
    const labels = [button.innerText, button.textContent, button.getAttribute("aria-label")];
    return labels.some(label => /^(?:阅读全文|展开阅读全文|展开全文|展开阅读|显示全部)$/.test(
      (label || "").replace(/[\s\u200B]/g, "")
    ));
  });
  const collapsed = row.card.querySelector(".RichContent.is-collapsed") || expand;
  if (expand && request.command === "expand") {
    const marker = "data-loom-zhihu-read";
    for (const marked of document.querySelectorAll("[" + marker + "]")) {
      marked.removeAttribute(marker);
    }
    expand.setAttribute(marker, "");
    return { state: "expand", selector: "[" + marker + "]", previousLength: text.length };
  }
  if (collapsed || !text || text.length <= (request.previousLength ?? -1)) {
    return { state: "loading" };
  }
  return { state: "ok", text };
})
