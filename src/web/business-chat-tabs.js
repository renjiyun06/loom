const week = 7 * 24 * 60 * 60 * 1000;

export function visibleChatIds(ids, times, current, limit, now = Date.now()) {
  const sorted = [...ids].sort((a,b) => (times.get(b) || 0) - (times.get(a) || 0));
  if (sorted.length <= limit) return sorted;
  const recent = sorted.filter(id => id === current || (times.get(id) || 0) >= now - week);
  const selected = recent.slice(0, limit);
  if (recent.includes(current) && !selected.includes(current)) selected[selected.length - 1] = current;
  return selected;
}

export function createChatTabs(chat, nameOf, select) {
  const panel = chat.element, tabs = panel.querySelector('#businessChatTabs');
  const all = panel.querySelector('#businessAllChats'), search = all.querySelector('input');
  const list = all.querySelector('[role="group"]'), empty = all.querySelector('p');
  let current, times = new Map(), limit = 6, timer, request;

  function buttons(host, ids) {
    const focus = host.contains(document.activeElement) ? document.activeElement : null;
    const previous = new Map([...host.children].map(button => [button.dataset.id, button]));
    let next = host.firstElementChild;
    for (const id of ids) {
      const button = previous.get(id) || document.createElement('button');
      previous.delete(id);
      button.type = 'button';
      button.dataset.id = id;
      const label = nameOf(id);
      if (button.textContent !== label) button.textContent = label;
      button.setAttribute('aria-pressed', String(id === current));
      if (button !== next) host.insertBefore(button, next);
      next = button.nextElementSibling;
    }
    for (const button of previous.values()) button.remove();
    if (focus?.isConnected && focus !== document.activeElement) focus.focus({preventScroll:true});
  }
  function render() {
    if (!current) return;
    const ids = chat.ids();
    buttons(tabs, visibleChatIds(ids, times, current, limit));
    all.hidden = ids.length <= limit;
    if (all.hidden) all.open = false;
    if (all.open) {
      const term = search.value.trim().toLocaleLowerCase();
      const matches = ids.filter(id => (id + ' ' + nameOf(id)).toLocaleLowerCase().includes(term));
      buttons(list, matches);
      empty.hidden = matches.length > 0;
    }
  }
  async function refresh() {
    if (!current) return;
    clearTimeout(timer);
    request?.abort();
    const active = request = new AbortController();
    try {
      const result = await chat.recent(AbortSignal.any([active.signal, AbortSignal.timeout(8000)]));
      if (request !== active) return;
      times = new Map(result.sessions.map(row => [row.id, row.at]));
      limit = result.limit;
      if (!tabs.matches(':active') && !list.matches(':active')) render();
    } catch { /* Keep the last snapshot and retry while this panel is visible. */ }
    finally {
      if (request === active) {
        request = null;
        timer = setTimeout(refresh, 4000);
      }
    }
  }
  for (const host of [tabs, list]) host.addEventListener('click', event => {
    const id = event.target.closest('button')?.dataset.id;
    if (!id || !select(id)) return;
    all.open = false;
    [...tabs.children].find(button => button.dataset.id === id)?.focus({preventScroll:true});
  });
  all.addEventListener('toggle', () => {
    search.value = '';
    if (all.open) { render(); search.focus({preventScroll:true}); }
  });
  search.addEventListener('input', render);
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !all.open) return;
    event.preventDefault();
    all.open = false;
    all.querySelector('summary').focus();
  });
  panel.addEventListener('pointerdown', event => {
    if (all.open && !all.contains(event.target)) all.open = false;
  });
  return {
    show(id) {
      clearTimeout(timer);
      request?.abort();
      request = null;
      current = id;
      times.set(id, Date.now());
      render();
      const written = chat.visit(id);
      written.then(() => { if (current === id) refresh(); });
    },
    hide() {
      current = null;
      clearTimeout(timer);
      request?.abort();
      request = null;
      all.open = false;
    },
  };
}
