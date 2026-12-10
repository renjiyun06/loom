const categories = {asia:"亚洲", politics:"政治", us:"美国", europe:"欧洲", middleeast:"中东", tech:"科技", ai:"人工智能",
  finance:"金融", commodities:"大宗商品", gov:"政府", africa:"非洲", latam:"拉美", energy:"能源", thinktanks:"智库",
  crisis:"危机", layoffs:"裁员", world:"全球", business:"商业", china:"中国"};
const date = new Intl.DateTimeFormat("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", hour12:false});
function element(tag, value) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  return node;
}
function sourceLink(item) {
  const link = element("a", item.source + " · " + item.title);
  link.href = item.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}
function row(item, brief) {
  const li = element("li"), details = element("details"), heading = element("summary");
  details.dataset.article = brief ? item.sources[0].url : item.url;
  const category = categories[item.category] || item.category;
  const meta = [date.format(item.published), brief ? "" : item.source, item.location, brief ? "" : category].filter(Boolean);
  heading.append(element("small", meta.join(" · ")), element("strong", item.title));
  if (brief) heading.append(element("p", item.summary));
  details.append(heading);
  if (!brief && item.snippet && item.snippet !== item.title) details.append(element("p", item.snippet));
  for (const source of brief ? item.sources : [item]) details.append(sourceLink(source));
  li.append(details);
  return li;
}
export function createWorldReader(panel, api, onUnauthorized) {
  const buttons = [...panel.querySelectorAll("[data-news-view]")];
  const status = panel.querySelector(".world-reader-status"), filter = panel.querySelector("input");
  const scroller = panel.querySelector(".world-reader-scroll"), list = panel.querySelector("ul"), more = panel.querySelector(".world-reader-more");
  let snapshot, revision, view = "brief", limit = 30, visible = false, request, timer, failed = false;

  function updateStatus() {
    if (!snapshot?.checkedAt) {
      status.textContent = failed ? "资讯暂时无法读取，稍后会重试。" : snapshot ? "正在等待首次采集。" : "正在读取资讯…";
      return;
    }
    const messages = [], parts = Object.values(snapshot.sources);
    if (view === "brief" && snapshot.briefAt) messages.push("要闻 " + date.format(snapshot.briefAt));
    const newest = Math.max(...parts.map(s => s.at || 0));
    if (newest) messages.push("资讯 " + date.format(newest));
    if (failed || Date.now() - snapshot.checkedAt > 12 * 60_000) messages.push("显示上次结果");
    else if (parts.some(s => s.state === "stale")) messages.push("部分来源为上次结果");
    else if (parts.some(s => s.state !== "complete")) messages.push("来源覆盖不全");
    if (view === "brief" && snapshot.updating) messages.push("正在更新要闻");
    else if (view === "brief" && snapshot.briefFailed) messages.push("本次要闻整理未完成");
    status.textContent = messages.join(" · ") || "等待来源返回资讯。";
  }
  function render() {
    const brief = view === "brief";
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.newsView === view));
    filter.hidden = brief;
    more.hidden = true;
    updateStatus();
    const q = filter.value.trim().toLocaleLowerCase();
    const items = brief ? snapshot?.brief ?? [] : (snapshot?.items ?? []).filter(item =>
      !q || [item.title, item.source, item.location, item.category, categories[item.category]].join(" ").toLocaleLowerCase().includes(q));
    const expanded = new Set([...list.querySelectorAll("details[open]")].map(detail => detail.dataset.article));
    list.replaceChildren(...items.slice(0, limit).map(item => row(item, brief)));
    for (const detail of list.querySelectorAll("details")) detail.open = expanded.has(detail.dataset.article);
    if (snapshot && !items.length) {
      list.append(element("li", brief ? "暂无已整理的要闻，可先查看最新动态。" : q ? "没有匹配的动态。" : "暂无动态。"));
    }
    more.hidden = brief || items.length <= limit;
  }
  async function load() {
    const owner = new AbortController();
    request = owner;
    const timeout = setTimeout(() => owner.abort(), 12000);
    try {
      const data = await api("world-monitor/reader", {signal:owner.signal});
      if (request !== owner) return;
      failed = false;
      const key = JSON.stringify([data.checkedAt, data.briefAt, data.updating, data.brief.length]);
      snapshot = data;
      if (key !== revision) { revision = key; render(); }
      else updateStatus();
    } catch (error) {
      if (owner !== request) return;
      if (error.status === 401) { onUnauthorized(); return; }
      failed = true;
      updateStatus();
    } finally {
      clearTimeout(timeout);
      if (owner === request) {
        request = null;
        if (visible) timer = setTimeout(load, snapshot?.updating || !snapshot?.checkedAt || failed ? 15000 : 60000);
      }
    }
  }
  function show(open) {
    if (open === visible) return;
    visible = open;
    if (open) { updateStatus(); load(); }
    else { clearTimeout(timer); request?.abort(); request = null; }
  }
  for (const button of buttons) button.addEventListener("click", () => {
    if (view === button.dataset.newsView) return;
    view = button.dataset.newsView;
    scroller.scrollTop = 0;
    render();
  });
  filter.addEventListener("input", () => { limit = 30; scroller.scrollTop = 0; render(); });
  more.addEventListener("click", () => { limit += 30; render(); });
  return {show, reset() {
    show(false); snapshot = revision = null; view = "brief"; limit = 30; failed = false; filter.value = ""; render();
  }};
}
