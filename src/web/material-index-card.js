import {factList, stateLabel} from "./metadata-row.js";

function projectPicker(element, id, onChange) {
  const picker = element("div", "chat-picker mi-scope");
  const trigger = element("button"), label = element("span", "", "全部项目");
  const list = element("div", "chat-options");
  list.id = id; list.hidden = true; list.setAttribute("role", "listbox"); list.setAttribute("aria-label", "搜索项目");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-controls", id);
  trigger.setAttribute("aria-expanded", "false");
  trigger.append(label, LoomIcons.create("chevron-down"));
  picker.append(trigger, list);
  let value = "", signature;
  function outside(event) { if (!picker.contains(event.target)) close(); }
  function close(focus = false) {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    if (focus) trigger.focus({preventScroll:true});
  }
  function open() {
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    list.querySelector('[aria-selected="true"]')?.focus();
  }
  function sync() {
    for (const option of list.children) {
      const selected = option.dataset.id === value;
      option.setAttribute("aria-selected", String(selected));
      if (selected) label.textContent = option.textContent;
    }
    trigger.setAttribute("aria-label", "搜索项目，当前为" + label.textContent);
  }
  trigger.addEventListener("click", () => list.hidden ? open() : close());
  trigger.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); open(); }
  });
  picker.addEventListener("focusout", e => { if (!picker.contains(e.relatedTarget)) close(); });
  list.addEventListener("click", e => {
    const option = e.target.closest('[role="option"]');
    if (!option) return;
    const changed = value !== option.dataset.id;
    value = option.dataset.id;
    sync(); close(true);
    if (changed) onChange();
  });
  list.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    const options = Array.from(list.children), i = options.indexOf(e.target), n = options.length;
    const next = {Home:0, End:n-1, ArrowDown:(i+1)%n, ArrowUp:(i+n-1)%n}[e.key];
    if (next !== undefined) { e.preventDefault(); options[next].focus(); }
  });
  function update(projects) {
    const key = JSON.stringify([...projects]);
    if (key === signature) return;
    signature = key;
    const focused = !list.hidden;
    const reset = value !== "" && !projects.has(value);
    if (reset) value = "";
    list.replaceChildren(...[["", "全部项目"], ...projects].map(([id, name]) => {
      const option = element("button", "", name);
      option.type = "button"; option.tabIndex = -1; option.dataset.id = id;
      option.setAttribute("role", "option"); option.append(LoomIcons.create("check"));
      return option;
    }));
    sync();
    if (focused) open();
    if (reset) onChange();
  }
  return {element:picker, get value() { return value; }, close, update};
}

export function createMaterialIndexCard(node, {readOnly, toggleDetails}, {api, element, headerTabs,
  watchFeed, isVisible, onUnauthorized, views}) {
  const body = element("section", "bc-detail-body bc-material-index");
  body.hidden = true;
  body.id = "material-index-" + (readOnly ? "phone" : "desktop");
  body.setAttribute("aria-label", "资料索引");
  const notice = element("p", "mi-notice");
  notice.setAttribute("role", "status");
  function disclosureSummary(...content) {
    const summary = element("summary", "mi-disclosure"), label = element("span");
    label.append(...content);
    summary.append(LoomIcons.create("chevron-right"), label);
    return summary;
  }
  const quota = element("details", "mi-quota");
  quota.open = true;
  const quotaTitle = element("strong", "", "MinerU 今日剩余额度");
  const quotaTime = element("small"), quotaStatus = element("span", "mi-meta", "正在读取…");
  const balances = element("dl");
  function balance(label, unit) {
    const field = element("div"), description = element("dd"), value = element("span", "mi-reading");
    const number = element("b"), suffix = element("span", "mi-unit"), meter = element("meter"), total = element("small");
    value.append(number, " ", suffix);
    meter.setAttribute("aria-hidden", "true");
    description.append(value, meter, total);
    field.append(element("dt", "", label), description);
    balances.append(field);
    return (left, limit) => {
      const known = Number.isFinite(left);
      number.textContent = known ? left.toLocaleString("zh-CN") : "未提供";
      suffix.textContent = known ? unit : "";
      const withLimit = known && Number.isFinite(limit) && limit >= left;
      total.hidden = !withLimit;
      total.textContent = withLimit ? "共 " + limit.toLocaleString("zh-CN") + " " + unit : "";
      meter.hidden = !withLimit || !limit;
      if (!meter.hidden) { meter.max = limit; meter.value = left; }
    };
  }
  const pagesLeft = balance("高优先级页数", "页"), filesLeft = balance("可提交文件", "个");
  balances.hidden = true;
  quota.append(disclosureSummary(quotaTitle, quotaTime), balances, quotaStatus);
  function button(label, action) {
    const b = element("button", "", label);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  const names = ["任务", "文档", "搜索"];
  const panels = names.map((name, i) => {
    const p = element("section", "mi-scroll");
    p.id = body.id + "-panel-" + i;
    p.tabIndex = 0;
    p.setAttribute("aria-label", name);
    return p;
  });
  const detail = element("section", "mi-scroll mi-entry");
  detail.hidden = true;
  body.append(quota, notice, ...panels, detail);
  let current = 1, chosen = false, snapshot, overviewKey, projectKey, libraryKey, searchRequest, entryRequest;
  let projectNames = new Map(), lastSearch, entryOpener, hits = [];
  const nameOf = id => projectNames.get(id) || id;
  const scope = projectPicker(element, body.id + "-projects", () => {
    if (query.value.trim()) search(false);
    else clearSearch();
  });
  const sessions = values => values?.length ? values.join("、") : "未记录";
  const phaseNames = {running:"运行中", pending:"待接续", done:"已完成", failed:"失败", interrupted:"已中断"};
  const lines = row => row.pdfPage ? "原 PDF 第 " + row.pdfPage + " 页" : row.startLine ?
    "第 " + row.startLine + (row.endLine > row.startLine ? "–" + row.endLine : "") + " 行" : "";
  function closeEntry(restoreFocus = false) {
    entryRequest?.abort();
    entryRequest = null;
    detail.hidden = true;
    panels[current].hidden = false;
    if (restoreFocus && entryOpener?.isConnected) entryOpener.focus({preventScroll:true});
    entryOpener = null;
  }
  const {controls, toggle, tabRow, select} = headerTabs(body, "展开资料索引", "资料索引视图", names.map((n,i) => [n, panels[i]]), i => {
    closeEntry();
    scope.close();
    chosen = true;
    current = i;
    panels.forEach((p, j) => { p.hidden = j !== i; });
  });
  select(current);
  chosen = false;
  function heading(title, aside) {
    const header = element("div", "mi-heading");
    header.append(title);
    if (aside) header.append(aside);
    return header;
  }
  function paintOverview() {
    if (!snapshot) return;
    const {jobs, documents, notes} = snapshot;
    const live = jobs.filter(j => j.state === "running"), pending = jobs.filter(j => j.state === "pending");
    panels[0].replaceChildren();
    for (const [title, rows] of [["运行中",live], ["待接续",pending],
      ["最近收录",jobs.filter(j => j.state !== "running" && j.state !== "pending")]]) {
      if (!rows.length) continue;
      panels[0].append(element("h3", "", title === "运行中" ? rows.length + " 个任务正在收录" : title));
      for (const job of rows) {
        const row = element("article");
        row.append(heading(element("strong", "", job.name), stateLabel(phaseNames[job.state] || job.state, job.state)));
        if (job.first_page && job.last_page) {
          const total = job.last_page - job.first_page + 1;
          const progress = element("div", "mi-progress");
          const range = job.first_page === job.last_page ? job.first_page : job.first_page + "–" + job.last_page;
          progress.append(heading(element("span", "", "原 PDF 第 " + range + " 页"),
            element("span", "mi-count", "已入库 " + job.indexed + "/" + total + " 页")));
          if (job.state !== "done") {
            const bar = element("progress");
            bar.max = total; bar.value = job.indexed;
            bar.setAttribute("aria-label", "请求页段的入库进度"); progress.append(bar);
          }
          row.append(progress);
        }
        if (job.detail) row.append(element("p", job.state === "failed" ? "mi-error" : "", (job.state === "pending" ? "上次进度：" : "") + job.detail));
        row.append(factList(["项目", nameOf(job.project)], ["收录会话", sessions(job.session && [job.session])],
          ["更新于", job.updated && new Date(job.updated * 1000).toLocaleString("zh-CN", {hour12:false})]));
        panels[0].append(row);
      }
    }
    if (!live.length && !pending.length) panels[0].prepend(element("p", "", "当前没有正在收录或待接续的任务。"));
    if (!chosen) select(live.length || pending.length ? 0 : 1);
    const key = JSON.stringify([projectKey, documents, notes]);
    if (key === libraryKey) return;
    libraryKey = key;
    panels[1].replaceChildren();
    const projects = new Set([...documents, ...notes].map(d => d.project));
    for (const project of [...projects].sort()) {
      const docs = documents.filter(d => d.project === project), entries = notes.filter(n => n.project === project);
      const group = element("section");
      group.append(heading(element("h3", "", nameOf(project)),
        element("span", "mi-meta", docs.length + " 份文档，" + entries.length + " 条笔记")));
      for (const doc of docs) {
        const spans = doc.pages.map(([a,b]) => a === b ? a : a + "–" + b).join("、");
        const row = element("article");
        row.append(heading(element("strong", "", doc.name),
          element("span", "mi-count", "已收录 " + doc.units + (spans ? " 页" : " 段"))));
        if (spans) row.append(element("p", "mi-meta", "原 PDF 第 " + spans + " 页"));
        const source = element("details");
        source.append(disclosureSummary("来源资料"), factList(["文件名", doc.name], ["资料编号", doc.material], ["收录会话", sessions(doc.sessions)]));
        row.append(source);
        group.append(row);
      }
      for (const note of entries) {
        const row = element("article"), open = button(note.title, () => openEntry(project, note.id));
        open.className = "mi-link";
        row.append(heading(open, element("span", "mi-meta", "笔记")),
          factList(["记录会话", sessions(note.sessions)]));
        if (note.sources.length) {
          const cited = element("ul", "mi-citations");
          for (const source of note.sources) cited.append(element("li", "", source.name));
          row.append(element("p", "mi-meta", "引用资料"), cited);
        }
        group.append(row);
      }
      panels[1].append(group);
    }
    if (!projects.size) panels[1].append(element("p", "", "还没有已入库的文档或笔记。"));
    updateOptions();
  }
  const form = element("form"), field = element("div", "mi-query"), query = element("input"), submit = element("button", "", "搜索");
  form.setAttribute("role", "search");
  query.type = "search"; query.placeholder = "搜索文档和笔记"; query.maxLength = 500; query.required = true;
  query.setAttribute("aria-label", "搜索词"); query.enterKeyHint = "search";
  submit.type = "submit"; field.append(LoomIcons.create("search"), query, submit);
  form.append(field, scope.element);
  const status = element("p", "mi-meta"), results = element("div", "mi-results");
  status.setAttribute("role", "status");
  const more = button("更多结果", () => search(true));
  more.hidden = true;
  panels[2].append(form, status, results, more);
  form.addEventListener("submit", event => { event.preventDefault(); search(false); });
  query.addEventListener("input", () => { if (!query.value.trim()) clearSearch(); });
  function clearSearch() {
    searchRequest?.abort();
    results.replaceChildren(); hits = []; more.hidden = true; status.textContent = "";
  }
  function updateOptions() {
    const ids = new Set([...projectNames.keys(), ...(snapshot?.documents ?? []).map(d=>d.project),
      ...(snapshot?.notes ?? []).map(n=>n.project)]);
    scope.update(new Map([...ids].map(id => [id, nameOf(id)])));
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
        const open = button(hit.title, () => openEntry(hit.project, hit.entry));
        open.className = "mi-link";
        row.append(heading(open, element("span", "mi-location", hit.kind === "note" ? "笔记" : lines(hit))),
          element("p", "", hit.snippet), element("p", "mi-meta", nameOf(hit.project)));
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
    if (detail.hidden) entryOpener = document.activeElement;
    panels[current].hidden = true; detail.hidden = false;
    const back = button("返回" + names[current], () => closeEntry(true)), content = element("div", "", "正在读取…");
    detail.replaceChildren(back, content); detail.scrollTop = 0; back.focus({preventScroll:true});
    try {
      const row = await api(endpoint({view:"entry", project, entry}), {signal:controller.signal});
      if (controller.signal.aborted) return;
      content.replaceChildren(heading(element("h3", "", row.title), element("span", "mi-location", lines(row))), element("p", "mi-meta", nameOf(project)),
        element("p", "mi-text", row.text));
      if (row.sources.length) content.append(element("h3", "", "引用来源"));
      for (const ref of row.sources) {
        const link = button("", () => openEntry(project, ref.entry));
        link.className = "mi-reference";
        link.append(element("span", "", ref.title), element("span", "mi-location", lines(ref)));
        content.append(link);
      }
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
  let lastQuota;
  function showQuota(data) {
    const ready = data?.status === "ready";
    if (ready) lastQuota = data;
    balances.hidden = !lastQuota;
    quotaStatus.hidden = Boolean(lastQuota);
    if (lastQuota) {
      const pageLimit = lastQuota.pagesLeft != null && lastQuota.pagesUsed != null ? lastQuota.pagesLeft + lastQuota.pagesUsed : null;
      pagesLeft(lastQuota.pagesLeft, pageLimit);
      filesLeft(lastQuota.filesLeft, lastQuota.filesAllowed);
      const when = new Date(lastQuota.checkedAt * 1000);
      quotaTime.textContent = (ready ? "更新于 " : "更新失败，上次记录 ") +
        when.toLocaleString("zh-CN", {month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false});
    } else {
      quotaStatus.textContent = "暂时无法读取"; quotaTime.textContent = "";
    }
  }
  const quotaFeed = watchFeed({fetchPage:signal => api(endpoint({view:"quota"}), {signal}), interval:30000,
    onUnauthorized, onData:showQuota, onError:() => showQuota(null)});
  function syncFeed() {
    if (!body.hidden && isVisible()) feed.start(); else { feed.stop(); scope.close(); }
    if (!body.hidden && isVisible() && !document.hidden) quotaFeed.start(); else quotaFeed.stop();
  }
  document.addEventListener("visibilitychange", syncFeed);
  toggle.addEventListener("click", () => {
    const restoreToggleFocus = readOnly && document.activeElement === toggle;
    body.hidden = !body.hidden;
    tabRow.hidden = body.hidden;
    if (readOnly) {
      if (body.hidden) controls.prepend(toggle);
      else tabRow.append(toggle);
    }
    toggle.setAttribute("aria-expanded", String(!body.hidden));
    toggle.setAttribute("aria-label", (body.hidden ? "展开" : "收起") + "资料索引");
    if (!body.hidden && !snapshot) notice.textContent = "正在读取资料索引…";
    toggleDetails(node.id, !body.hidden); syncFeed();
    if (restoreToggleFocus) toggle.focus({preventScroll:true});
  });
  const view = {controls, toggle, tabRow, body, syncFeed, update(next) {
    const key = JSON.stringify(next.materialProjects);
    if (key === projectKey) return;
    projectKey = key; projectNames = new Map(next.materialProjects);
    if (snapshot) paintOverview(); else updateOptions();
  }, dispose() { document.removeEventListener("visibilitychange", syncFeed); quotaFeed.stop(); feed.stop();
    scope.close(); searchRequest?.abort(); entryRequest?.abort(); views.delete(view); }};
  views.add(view);
  return view;
}
