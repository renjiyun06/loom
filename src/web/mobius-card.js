const sections = new Set(["docs", "issues", "journal", "publications", "credentials"]);
const details = {docs:"document", issues:"issue", journal:"event"};
const labels = {open:"待处理", diagnosed:"已诊断", needs_clarification:"待澄清", closed:"已关闭",
  active:"运行中", stopped:"已停止", failed:"失败", normal:"普通", high:"高", low:"低", critical:"紧急"};
const listSize = 20, textSize = 6000;

export function createMobiusCard(panel, {api, element, isVisible, views, onUnauthorized}) {
  const {body, toggle} = panel;
  const filters = element("div", "mb-filters");
  function selector(label) {
    const wrap = element("label"), select = element("select");
    wrap.append(element("span", "", label), select);
    filters.append(wrap);
    return select;
  }
  function button(title, click) {
    const b = element("button", "quiet", title);
    b.type = "button"; b.addEventListener("click", click);
    return b;
  }
  const account = selector("账号"), project = selector("项目"), area = selector("区域");
  account.add(new Option("任吉运（renjiyun）", "renjiyun"));
  account.add(new Option("Klein（klein）", "klein"));
  const status = element("p", "mb-status");
  status.setAttribute("role", "status");
  const content = element("div", "mb-content"), navigation = element("div", "mb-navigation");
  body.append(filters, navigation, status, content);
  let projectRows, descriptor, selectedItem, listOffset = 0, textOffset = 0, active, visible = false;

  function clearProject() {
    descriptor = selectedItem = null;
    listOffset = textOffset = 0;
    area.replaceChildren();
    area.disabled = true;
  }
  function clearAccount() {
    projectRows = null;
    project.replaceChildren();
    project.disabled = true;
    clearProject();
  }
  function fillAreas(data, selection) {
    area.replaceChildren(new Option("项目信息", "overview"));
    for (const entry of data.areas ?? []) {
      if (entry.id === "overview") continue;
      const supported = sections.has(entry.id);
      const option = new Option((entry.label || entry.id) + (supported ? "" : "（暂不可读）"), entry.id);
      option.disabled = !supported;
      area.add(option);
    }
    const wanted = selection || data.defaultAreaId;
    area.value = [...area.options].some(o => !o.disabled && o.value === wanted) ? wanted : "overview";
    area.disabled = false;
  }
  function field(title, value) {
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) return;
    const text = Array.isArray(value) ? value.map(v => typeof v === "string" ? v : JSON.stringify(v)).join("\n") :
      typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
    content.append(element("h4", "", title), element("p", "mb-text", text));
  }
  function summary() {
    status.textContent = "";
    const p = projectRows.find(row => row.id === project.value);
    content.append(element("h3", "", descriptor.name));
    field("项目说明", descriptor.description);
    field("项目 ID", descriptor.id);
    if (p?.openIssueCount != null) field("未结问题", p.openIssueCount);
    if (p?.openTodoCount != null) field("未结待办", p.openTodoCount);
  }
  function pager(start, size, total, change) {
    if (start === 0 && total <= size) return;
    const nav = element("div", "mb-pager");
    const prev = button("上一页", () => change(Math.max(0, start - size)));
    const next = button("下一页", () => change(start + size));
    prev.disabled = start === 0; next.disabled = start + size >= total;
    nav.append(prev, element("span", "", (Math.floor(start / size) + 1) + " / " + Math.max(1, Math.ceil(total / size))), next);
    content.append(nav);
  }
  function showList(section, page) {
    status.textContent = page.total ? "共 " + page.total + " 项" : "该区域暂无记录。";
    const list = element("ul", "mb-list");
    for (const row of page.items) {
      const item = element("li");
      const title = row.title || row.path || row.name || row.id;
      if (details[section]) {
        item.append(button(title, () => { selectedItem = row; textOffset = 0; load(); }));
      } else item.append(element("strong", "", title));
      const meta = [labels[row.status] || row.status, labels[row.lifecycle] || row.lifecycle, row.occurredAt || row.updatedAt];
      if (section === "credentials" && row.byteSize != null) meta.push(row.byteSize + " B");
      if (section === "publications" && row.publicEndpoint) meta.push(row.publicEndpoint);
      if (meta.some(Boolean)) item.append(element("small", "", meta.filter(Boolean).join(" · ")));
      list.append(item);
    }
    content.append(list);
    if (page.invalidEntries) content.append(element("small", "", page.invalidEntries + " 条日志因日期无效未列出。"));
    pager(listOffset, listSize, page.total, offset => { listOffset = offset; load(); });
  }
  function showDetail(section, data) {
    status.textContent = "";
    content.append(element("h3", "", selectedItem.title || selectedItem.id));
    if (section === "docs") {
      content.append(element("p", "mb-text", data.text || "正文为空。"));
      pager(textOffset, textSize, data.length, offset => { textOffset = offset; load(); });
    } else if (section === "issues") {
      field("状态", labels[data.status] || data.status);
      field("优先级", labels[data.priority] || data.priority);
      field("描述", data.description);
      field("处理方案", data.plan);
      field("验收条件", data.acceptanceCriteria);
      field("解决情况", data.resolution);
    } else {
      field("发生时间", data.occurredAt);
      field("摘要", data.summary);
      field("引用", data.references);
      field("关联", data.relations);
    }
  }

  async function load({refresh = false} = {}) {
    active?.abort();
    if (!visible) return;
    const controller = new AbortController();
    active = controller;
    const owner = account.value, previousProject = project.value, previousArea = area.value;
    async function read(operation, args = {}) {
      const params = new URLSearchParams({account:owner, operation, ...args});
      const data = await api("business/mobius?" + params, {signal:controller.signal});
      controller.signal.throwIfAborted();
      return data;
    }
    content.replaceChildren();
    navigation.replaceChildren();
    if (selectedItem) navigation.append(button("返回列表", () => { selectedItem = null; textOffset = 0; load(); }));
    navigation.append(button("刷新", () => load({refresh:true})));
    status.textContent = "正在读取…";
    try {
      if (!projectRows || refresh) {
        const rows = [];
        let page;
        do {
          page = await read("projects", {offset:rows.length, limit:100});
          rows.push(...page.items);
        } while (page.items.length && rows.length < page.total);
        projectRows = rows;
        project.replaceChildren(...rows.map(p => new Option(p.name || p.id, p.id)));
        project.disabled = rows.length === 0;
        if (rows.some(p => p.id === previousProject)) project.value = previousProject;
        else clearProject();
        if (!rows.length) { status.textContent = "该账号暂无可见项目。"; return; }
      }
      if (!descriptor || refresh) {
        descriptor = await read("project", {project:project.value});
        fillAreas(descriptor, descriptor.id === previousProject ? previousArea : "");
        if (area.value !== previousArea) { selectedItem = null; listOffset = textOffset = 0; }
      }
      const section = area.value;
      if (section === "overview") { summary(); return; }
      if (selectedItem) {
        const args = {project:project.value, id:selectedItem.id};
        if (section === "docs") Object.assign(args, {offset:textOffset, limit:textSize});
        showDetail(section, await read(details[section], args));
      } else {
        showList(section, await read(section, {project:project.value, offset:listOffset, limit:listSize}));
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.status === 401) { onUnauthorized(); return; }
      status.textContent = error.message || "读取失败，请刷新重试。";
    }
  }
  account.addEventListener("change", () => { clearAccount(); load(); });
  project.addEventListener("change", () => { clearProject(); load(); });
  area.addEventListener("change", () => { selectedItem = null; listOffset = textOffset = 0; load(); });
  function syncFeed() {
    const next = !body.hidden && isVisible();
    if (next === visible) return;
    visible = next;
    if (next) load({refresh:true});
    else {
      active?.abort(); clearAccount();
      content.replaceChildren(); navigation.replaceChildren(); status.textContent = "";
    }
  }
  clearAccount();
  toggle.addEventListener("click", syncFeed);
  const view = {...panel, syncFeed, dispose() { active?.abort(); views.delete(view); }};
  views.add(view);
  return view;
}
