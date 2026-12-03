export function createZhihuReader(api, expired) {
  const root = document.getElementById("zhihuReaderTemplate").content.firstElementChild.cloneNode(true);
  const el = id => root.querySelector("#" + id);
  const element = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
  const form = el("zhForm"), edit = el("zhEdit"), topics = el("zhTopics"), items = el("zhItems");
  let visible = false, generation = 0, timer, topic = "", rules = [], running = false;
  let pages = 1, busy = false, saving = false, editVersion = 0, signature, ruleSignature;
  function message(id, value) {
    const node = el(id);
    node.textContent = value || "";
    node.hidden = !value;
  }
  function error(problem) {
    if (problem.status === 401) expired();
    else message("zhError", problem.message);
  }
  function fillForm() {
    const rule = rules.find(row => row.id === edit.value);
    el("zhName").value = rule?.name || "";
    el("zhPrompt").value = rule?.prompt || "";
    el("zhEnabled").checked = rule ? Boolean(rule.enabled) : true;
    editVersion = rule?.version || 0;
    message("zhSaved", "");
  }
  function renderRules() {
    const current = edit.value;
    edit.replaceChildren(new Option("新增规则", ""));
    for (const rule of rules) edit.add(new Option(rule.name + (rule.enabled ? "" : "（已暂停）"), rule.id));
    edit.value = rules.some(rule => rule.id === current) ? current : "";
    topics.replaceChildren();
    for (const rule of [{id: "", name: "全部"}, ...rules]) {
      const button = element("button", rule.name);
      button.type = "button";
      button.dataset.topic = rule.id;
      button.setAttribute("aria-pressed", String(rule.id === topic));
      topics.append(button);
    }
  }
  function story(item) {
    const article = document.createElement("article");
    article.className = "zh-story";
    article.dataset.id = item.id;
    const heading = element("h3", item.title);
    let url;
    try { url = new URL(item.url); } catch {}
    const matches = document.createElement("ul");
    matches.className = "zh-matches";
    for (const match of item.matches) {
      const li = document.createElement("li");
      li.append(element("strong", match.name), " · " + match.reason);
      matches.append(li);
    }
    const details = document.createElement("details");
    const body = document.createElement("p");
    body.className = "zh-body";
    details.append(element("summary", "本地正文"), body);
    if (url?.protocol === "https:" && ["www.zhihu.com", "zhuanlan.zhihu.com"].includes(url.hostname)) {
      const link = element("a", "在知乎查看原文 ↗");
      Object.assign(link, {href: url.href, target: "_blank", rel: "noopener noreferrer"});
      details.append(link);
    }
    let loading = false, loaded = false;
    details.addEventListener("toggle", async () => {
      if (!details.open || loaded || loading) return;
      loading = true;
      body.textContent = "正在读取…";
      try {
        const result = await api("zhihu/item?id=" + encodeURIComponent(item.id));
        body.textContent = result.text;
        loaded = true;
      } catch (problem) {
        body.textContent = problem.message;
        if (problem.status === 401 && details.isConnected) expired();
      } finally { loading = false; }
    });
    article.append(heading, element("p", item.summary), matches, details);
    return article;
  }
  async function refresh() {
    if (!visible || busy) return;
    const current = generation;
    busy = true;
    clearTimeout(timer);
    try {
      const path = "zhihu?topic=" + encodeURIComponent(topic);
      let data = await api(path);
      if (current !== generation) return;
      running = Boolean(data.running);
      rules = data.rules;
      const ruleKey = JSON.stringify([rules, topic]);
      if (ruleKey !== ruleSignature) { renderRules(); ruleSignature = ruleKey; }
      el("zhRun").disabled = saving || (!running && !rules.some(rule => rule.enabled));
      el("zhRun").textContent = running ? "暂停浏览" : "启动浏览";
      el("zhPhase").textContent = data.phase;
      message("zhNotice", data.notice);
      const rows = data.items.slice();
      for (let page = 1; page < pages && data.more && rows.length; page++) {
        data = await api(path + "&before=" + rows.at(-1).cursor);
        if (current !== generation) return;
        rows.push(...data.items);
      }
      const key = JSON.stringify(rows);
      if (key !== signature) {
        const old = new Map(Array.from(items.children, n => [n.dataset.id, n]));
        const nodes = rows.map(row => {
          const previous = old.get(row.id);
          const key = JSON.stringify(row);
          if (previous && previous.zhKey === key) return previous;
          const node = story(row);
          node.zhKey = key;
          return node;
        });
        items.replaceChildren(...nodes);
        signature = key;
      }
      message("zhEmpty", rows.length ? "" : topic ? "这个主题还没有命中的推荐。" : "暂时没有入选的推荐。启用规则并启动浏览后，命中的内容会出现在这里。");
      el("zhMore").hidden = !data.more;
      message("zhError", "");
    } catch (problem) {
      if (current === generation) error(problem);
    } finally {
      if (current === generation) {
        busy = false;
        if (visible) timer = setTimeout(refresh, running ? 4000 : 12000);
      }
    }
  }
  function reload() {
    generation++;
    busy = false;
    return refresh();
  }
  async function post(path, body, done) {
    if (saving) return;
    saving = true;
    const submit = form.querySelector("button[type=submit]");
    el("zhRun").disabled = submit.disabled = true;
    const current = generation;
    try {
      await api("zhihu/" + path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
      if (visible && current === generation) {
        await reload();
        done?.();
      }
    } catch (problem) { if (visible) error(problem); }
    finally {
      saving = false;
      submit.disabled = false;
      el("zhRun").disabled = !running && !rules.some(rule => rule.enabled);
    }
  }
  topics.addEventListener("click", e => {
    const button = e.target.closest("button[data-topic]");
    if (!button || button.dataset.topic === topic) return;
    topic = button.dataset.topic;
    pages = 1;
    renderRules();
    reload();
  });
  el("zhMore").addEventListener("click", () => { if (!busy) { pages++; reload(); } });
  el("zhRun").addEventListener("click", () => post("run", {enabled: !running}));
  edit.addEventListener("change", fillForm);
  form.addEventListener("submit", e => {
    e.preventDefault();
    const id = edit.value || crypto.randomUUID();
    post("rule", {id, version: editVersion, name: el("zhName").value.trim(),
      prompt: el("zhPrompt").value.trim(), enabled: el("zhEnabled").checked}, () => {
      if (!rules.some(rule => rule.id === id)) return;
      edit.value = id;
      fillForm();
      message("zhSaved", "规则已保存。");
    });
  });
  return {
    element: root,
    show() {
      if (visible) return;
      visible = true;
      refresh();
    },
    hide(reset) {
      if (visible) { visible = false; generation++; busy = false; clearTimeout(timer); }
      if (reset) {
        items.replaceChildren(); topics.replaceChildren(); edit.replaceChildren();
        rules = []; pages = 1; topic = ""; signature = ruleSignature = undefined;
        fillForm(); message("zhError", ""); message("zhNotice", "");
        el("zhPhase").textContent = ""; el("zhMore").hidden = true;
        form.closest("details").open = false;
      }
    }
  };
}
