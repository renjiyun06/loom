export const BUSINESS_CHAT_LIMIT = 6;
const week = 7 * 24 * 60 * 60 * 1000;

export function visibleChatIds(ids, rows, current, limit, previous = [], priorRows = rows, now = Date.now()) {
  const activity = id => rows.get(id)?.activityAt || 0;
  const eligible = ids.filter(id => ids.length <= limit || id === current || rows.get(id)?.at >= now - week);
  const ranked = eligible.sort((a, b) => activity(b) - activity(a));
  const showCurrent = ranked.includes(current);
  const others = ranked.filter(id => id !== current);

  // Keep untouched neighbors in order. A visit can fill a vacancy; only new
  // messages, replies or task activity can displace a visible neighbor.
  const ordered = previous.filter(id => others.includes(id));
  for (const id of others) {
    if (activity(id) <= (priorRows.get(id)?.activityAt || 0)) continue;
    const old = ordered.indexOf(id);
    if (old !== -1) ordered.splice(old, 1);
    const before = ordered.findIndex(other => activity(other) < activity(id));
    ordered.splice(before === -1 ? ordered.length : before, 0, id);
  }
  const slots = ordered.concat(others.filter(id => !ordered.includes(id))).slice(0, limit - Number(showCurrent));
  if (showCurrent) {
    const old = previous.indexOf(current);
    const index = old >= 0 ? old : previous.length ? slots.length : ranked.indexOf(current);
    slots.splice(Math.min(index, slots.length), 0, current);
  }
  return slots;
}

export function createRecentChatOrder({tabs, ids, current, recent, render, limit = BUSINESS_CHAT_LIMIT, menuOpen = () => false}) {
  let rows = new Map(), order = [], timer, request;
  function renderTabs(nextRows = rows) {
    const registered = ids();
    order = visibleChatIds(registered, nextRows, current(), limit, order, rows);
    rows = nextRows;
    render(order, registered, limit);
  }
  async function refresh() {
    clearTimeout(timer);
    request?.abort();
    const active = request = new AbortController();
    try {
      const result = await recent(AbortSignal.any([active.signal, AbortSignal.timeout(8000)]));
      if (request !== active) return;
      // Hold the hit targets still while the user points at or navigates the tabs.
      if (!order.length || !(menuOpen() || tabs.matches(':active, :root:not([data-touch-input]) :hover') || tabs.querySelector(':focus-visible'))) {
        renderTabs(new Map(result.sessions.map(row => [row.id, row])));
      }
    } catch {
      if (request === active && !order.length) renderTabs();
    }
    finally {
      if (request === active) {
        request = null;
        timer = setTimeout(refresh, 4000);
      }
    }
  }
  return {
    refresh,
    sync() { if (rows.size || order.length) renderTabs(); },
    pause() { clearTimeout(timer); request?.abort(); request = null; },
    reset() { order = []; },
  };
}

export function createChatTabs(chat, projectName, select, isWorking) {
  const panel = chat.element, tabs = panel.querySelector('#businessChatTabs');
  const all = panel.querySelector('#businessAllChats'), search = all.querySelector('input');
  const list = all.querySelector('[role="group"]'), empty = all.querySelector('p');
  let current, lookup;
  // Project names are search aliases only. A tab always identifies its session.
  const buttons = LoomSessionActivity.createTabButtons({
    hosts: () => all.open ? [tabs, list] : [tabs], nameOf: id => id, isWorking,
    openActivity: chat.openActivity, latestActivity: chat.latestActivity, onUnauthorized: chat.onUnauthorized,
  });
  const ranking = createRecentChatOrder({
    tabs, ids:chat.ids, current:() => current, recent:chat.recent, limit:chat.tabLimit, menuOpen:() => all.open,
    render(order, registered, limit) {
      buttons.render(tabs, order, current);
      all.hidden = registered.length <= limit;
      if (all.hidden) all.open = false;
    },
  });
  function renderList() {
    if (all.open) {
      const term = search.value.trim().toLocaleLowerCase();
      const matches = chat.ids().filter(id => id.toLocaleLowerCase().includes(term) ||
        projectName(id)?.toLocaleLowerCase().includes(term));
      buttons.render(list, matches, current);
      empty.hidden = matches.length > 0;
    }
  }
  function stopUpdates() {
    buttons.stop();
    ranking.pause();
  }
  function syncVisibility() {
    stopUpdates();
    if (!document.hidden) { ranking.refresh(); buttons.start(); }
  }
  for (const host of [tabs, list]) host.addEventListener('click', event => {
    const id = event.target.closest('button')?.dataset.id;
    if (!id || !select(id)) return;
    all.open = false;
    [...tabs.children].find(button => button.dataset.id === id)?.focus({preventScroll:true});
  });
  all.addEventListener('toggle', async () => {
    lookup?.abort();
    if (!all.open) { search.value = ''; return; }
    renderList();
    search.focus({preventScroll:true});
    if (!chat.refreshSearchNames) return;
    lookup = new AbortController();
    const signal = AbortSignal.any([lookup.signal, AbortSignal.timeout(8000)]);
    try {
      await chat.refreshSearchNames(signal);
      if (!signal.aborted && search.value) renderList();
    } catch { /* ID search works without the project inventory. */ }
  });
  search.addEventListener('input', renderList);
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
    syncStatus() {
      if (!current) return;
      buttons.syncStatus();
    },
    show(id, visit = true) {
      const opening = !current;
      current = id;
      ranking.sync();
      if (visit) chat.visit(id);
      if (opening) {
        document.addEventListener('visibilitychange', syncVisibility);
        syncVisibility();
      }
    },
    hide() {
      current = null;
      document.removeEventListener('visibilitychange', syncVisibility);
      stopUpdates();
      ranking.reset();
      tabs.replaceChildren();
      list.replaceChildren();
      all.open = false;
    },
  };
}
