export function createMaterialIndexCard(node, {readOnly, toggleDetails}, {api, element, readerToggle,
  watchFeed, isVisible, onUnauthorized, views}) {
  const body = element("section", "bc-detail-body bc-material-index");
  body.hidden = true;
  body.id = "material-index-" + (readOnly ? "phone" : "desktop");
  body.setAttribute("aria-label", "资料索引");
  const toggle = readerToggle(body, "展开资料索引");
  const nav = element("nav"), notice = element("p", "mi-notice");
  nav.setAttribute("aria-label", "资料索引视图");
  notice.setAttribute("role", "status");
  function button(label, action) {
    const b = element("button", "", label);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  const names = ["任务", "文档", "搜索"];
  const tabs = names.map((name, i) => button(name, () => select(i)));
  nav.append(...tabs);
  const panels = names.map(name => {
    const p = element("section", "mi-scroll");
    p.tabIndex = 0;
    p.setAttribute("aria-label", name);
    return p;
  });
  const detail = element("section", "mi-scroll mi-entry");
  detail.hidden = true;
  body.append(nav, notice, ...panels, detail);
  let current = 1, chosen = false, snapshot, overviewKey, projectKey, libraryKey, searchRequest, entryRequest;
  let projectNames = new Map(), lastSearch, hits = [];
  const nameOf = id => projectNames.get(id) || id;
  const sessions = values => values?.length ? values.join("、") : "未记录";
  const phaseNames = {running:"运行中", pending:"待接续", done:"已完成", failed:"失败", interrupted:"已中断"};
  const lines = row => row.pdfPage ? "原 PDF 第 " + row.pdfPage + " 页" : row.startLine ?
    "第 " + row.startLine + (row.endLine > row.startLine ? "–" + row.endLine : "") + " 行" : "";
  function closeEntry() {
    entryRequest?.abort();
    entryRequest = null;
    detail.hidden = true;
    panels[current].hidden = false;
  }
  function select(i, user = true) {
    closeEntry();
    chosen ||= user;
    current = i;
    panels.forEach((p, j) => { p.hidden = j !== i; tabs[j].setAttribute("aria-pressed", String(i === j)); });
  }
  select(current, false);
  function article(parent, title, meta) {
    const row = element("article");
    row.append(element("strong", "", title), element("p", "mi-meta", meta));
    parent.append(row);
    return row;
  }
  function paintOverview() {
    if (!snapshot) return;
    const {jobs, documents, notes} = snapshot;
    const live = jobs.filter(j => j.state === "running"), pending = jobs.filter(j => j.state === "pending");
    tabs[0].textContent = "任务 · " + live.length + " 运行中";
    tabs[1].textContent = "文档 · " + documents.length;
    panels[0].replaceChildren();
    for (const [title, rows] of [["运行中",live], ["待接续",pending],
      ["最近收录",jobs.filter(j => j.state !== "running" && j.state !== "pending")]]) {
      if (!rows.length) continue;
      panels[0].append(element("h3", "", title + " · " + rows.length));
      for (const job of rows) {
        const row = article(panels[0], job.name, nameOf(job.project) + " · 会话 " + sessions(job.session && [job.session]));
        const range = job.first_page && job.last_page ?
          "原 PDF 第 " + job.first_page + "–" + job.last_page + " 页，已入库 " + job.indexed + "/" +
          (job.last_page - job.first_page + 1) + " 页" : "";
        const detail = job.state === "pending" ? "上次进度：" + job.detail : job.detail;
        row.append(element("p", "", [phaseNames[job.state], range, detail].filter(Boolean).join(" · ")));
        if (range && job.state === "running") {
          const bar = element("progress");
          bar.max = job.last_page - job.first_page + 1; bar.value = job.indexed;
          bar.setAttribute("aria-label", "请求页段的入库进度"); row.append(bar);
        }
        if (job.updated) row.append(element("p", "mi-meta", "更新于 " + new Date(job.updated * 1000).toLocaleString("zh-CN", {hour12:false})));
      }
    }
    if (!live.length && !pending.length) panels[0].prepend(element("p", "", "当前没有正在收录或待接续的任务。"));
    if (!chosen) { select(live.length || pending.length ? 0 : 1, false); chosen = true; }
    const key = JSON.stringify([projectKey, documents, notes]);
    if (key === libraryKey) return;
    libraryKey = key;
    panels[1].replaceChildren();
    const projects = new Set([...documents, ...notes].map(d => d.project));
    for (const project of [...projects].sort()) {
      const docs = documents.filter(d => d.project === project), entries = notes.filter(n => n.project === project);
      const group = element("section");
      group.append(element("h3", "", nameOf(project)), element("p", "mi-meta", docs.length + " 份文档 · " + entries.length + " 条笔记"));
      for (const doc of docs) {
        const spans = doc.pages.map(([a,b]) => a === b ? a : a + "–" + b).join("、");
        const row = article(group, doc.name, spans ? "原 PDF 第 " + spans + " 页 · 已收录 " + doc.units + " 页" : "已收录 " + doc.units + " 段");
        row.append(element("p", "", "收录会话 · " + sessions(doc.sessions)));
        const source = element("details");
        source.append(element("summary", "", "来源资料"), element("p", "mi-meta", doc.name + " · " + doc.material));
        row.append(source);
      }
      for (const note of entries) {
        const row = article(group, note.title, "笔记 · 会话 " + sessions(note.sessions));
        if (note.sources.length) row.append(element("p", "", "引用 · " + note.sources.map(s => s.name).join("、")));
        row.append(button("查看笔记", () => openEntry(project, note.id)));
      }
      panels[1].append(group);
    }
    if (!projects.size) panels[1].append(element("p", "", "还没有已入库的文档或笔记。"));
    updateOptions();
  }
  const form = element("form"), scope = element("select"), query = element("input"), submit = element("button", "", "搜索");
  query.type = "search"; query.placeholder = "搜索文档和笔记"; query.maxLength = 500; query.required = true;
  query.setAttribute("aria-label", "搜索词"); scope.setAttribute("aria-label", "搜索项目");
  submit.type = "submit"; form.append(scope, query, submit);
  const status = element("p", "mi-meta"), results = element("div");
  status.setAttribute("role", "status");
  const more = button("更多结果", () => search(true));
  more.hidden = true;
  panels[2].append(form, status, results, more);
  form.addEventListener("submit", event => { event.preventDefault(); search(false); });
  function updateOptions() {
    const previous = scope.value;
    const ids = new Set([...projectNames.keys(), ...(snapshot?.documents ?? []).map(d=>d.project),
      ...(snapshot?.notes ?? []).map(n=>n.project)]);
    scope.replaceChildren(new Option("全部项目", ""), ...[...ids].map(id => new Option(nameOf(id), id)));
    if (ids.has(previous)) scope.value = previous;
  }
  function endpoint(params) { return "business/material-index?" + new URLSearchParams(params); }
  async function search(append) {
    const term = query.value.trim();
    if (!append && !term) { query.focus(); return; }
    if (!append) {
      lastSearch = {q:term, project:scope.value}; hits = []; results.replaceChildren();
    }
    searchRequest?.abort();
    const controller = new AbortController();
    searchRequest = controller;
    more.hidden = true; status.textContent = "正在搜索…";
    try {
      const data = await api(endpoint({view:"search", ...lastSearch, offset:hits.length}), {signal:controller.signal});
      if (controller.signal.aborted) return;
      hits.push(...data.hits);
      for (const hit of data.hits) {
        const row = element("article");
        row.append(button(hit.title, () => openEntry(hit.project, hit.entry)),
          element("p", "mi-meta", [nameOf(hit.project), hit.kind === "note" ? "笔记" : lines(hit)].join(" · ")),
          element("p", "", hit.snippet));
        results.append(row);
      }
      status.textContent = hits.length ? (data.more ? "已显示 " : "共 ") + hits.length + " 条结果" : "未找到匹配的文档或笔记。";
      more.hidden = !data.more;
    } catch (e) {
      if (!controller.signal.aborted) {
        status.textContent = "搜索失败，请重试。"; more.hidden = !append;
        if (e.status === 401) onUnauthorized();
      }
    }
  }
  async function openEntry(project, entry) {
    entryRequest?.abort();
    const controller = new AbortController();
    entryRequest = controller;
    panels[current].hidden = true; detail.hidden = false;
    const back = button("返回" + names[current], closeEntry), content = element("div", "", "正在读取…");
    detail.replaceChildren(back, content); detail.scrollTop = 0; back.focus({preventScroll:true});
    try {
      const row = await api(endpoint({view:"entry", project, entry}), {signal:controller.signal});
      if (controller.signal.aborted) return;
      content.replaceChildren(element("h3", "", row.title), element("p", "mi-meta", [nameOf(project), lines(row)].filter(Boolean).join(" · ")),
        element("p", "mi-text", row.text));
      for (const ref of row.sources) content.append(button(ref.title + " · " + lines(ref), () => openEntry(project, ref.entry)));
    } catch (e) {
      if (!controller.signal.aborted) { content.textContent = "暂时无法读取条目。"; if (e.status === 401) onUnauthorized(); }
    }
  }
  const feed = watchFeed({fetchPage:signal => api("business/material-index", {signal}), interval:4000,
    failureMessage:"暂时无法更新资料索引。", onUnauthorized, onError(message) { notice.textContent = message; },
    onData(data) {
      notice.textContent = "";
      const key = JSON.stringify(data);
      if (key !== overviewKey) { overviewKey = key; snapshot = data; paintOverview(); }
    }});
  function syncFeed() { if (!body.hidden && isVisible()) feed.start(); else feed.stop(); }
  toggle.addEventListener("click", () => {
    body.hidden = !body.hidden;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
    toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + "资料索引");
    if (!body.hidden && !snapshot) notice.textContent = "正在读取资料索引…";
    toggleDetails(node.id, !body.hidden); syncFeed();
  });
  const view = {toggle, body, syncFeed, update(next) {
    const key = JSON.stringify(next.materialProjects);
    if (key === projectKey) return;
    projectKey = key; projectNames = new Map(next.materialProjects);
    if (snapshot) paintOverview(); else updateOptions();
  }, dispose() { feed.stop(); searchRequest?.abort(); entryRequest?.abort(); views.delete(view); }};
  views.add(view);
  return view;
}
