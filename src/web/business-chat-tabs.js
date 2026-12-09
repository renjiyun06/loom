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

export function createChatTabs(chat, nameOf, select, isWorking) {
  const panel = chat.element, tabs = panel.querySelector('#businessChatTabs');
  const all = panel.querySelector('#businessAllChats'), search = all.querySelector('input');
  const list = all.querySelector('[role="group"]'), empty = all.querySelector('p');
  let current, rows = new Map(), order = [], limit = 6, timer, request, activityCursor;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const pulses = new WeakMap();
  function pulse(button) {
    const pending = pulses.get(button) || 0;
    pulses.set(button, pending + 1);
    if (pending) return;
    function play() {
      if (!current || !button.checkVisibility() || reducedMotion.matches) {
        pulses.delete(button);
        return;
      }
      const animation = button.animate([{}, {backgroundColor:'var(--chat-tab-pulse)', offset:.32}, {}],
        {duration:360, easing:'ease-in-out', id:'chat-activity-pulse'});
      animation.onfinish = () => {
        const remaining = pulses.get(button) - 1;
        if (remaining) { pulses.set(button, remaining); play(); }
        else pulses.delete(button);
      };
      animation.oncancel = () => pulses.delete(button);
    }
    play();
  }
  const activity = LoomSessionActivity.createEventFeed({
    openStream:signal => chat.openActivity(signal, activityCursor), types:['ready','pulse'], onUnauthorized:chat.onUnauthorized, onStatus() {},
    onFrame(type, {id}, reconnected, cursor) {
      activityCursor = cursor;
      if (type !== 'pulse') return;
      for (const host of all.open ? [tabs, list] : [tabs]) {
        for (const button of host.children) if (button.dataset.id === id) pulse(button);
      }
    },
  });
  function setStatus(button) {
    const working = isWorking(button.dataset.id);
    button.toggleAttribute('data-working', working);
    if (working) button.setAttribute('aria-description', '工作中');
    else button.removeAttribute('aria-description');
  }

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
      setStatus(button);
      if (button !== next) host.insertBefore(button, next);
      next = button.nextElementSibling;
    }
    for (const button of previous.values()) button.remove();
    if (focus?.isConnected && focus !== document.activeElement) focus.focus({preventScroll:true});
  }
  function renderTabs(nextRows = rows) {
    const ids = chat.ids();
    order = visibleChatIds(ids, nextRows, current, limit, order, rows);
    rows = nextRows;
    buttons(tabs, order);
    all.hidden = ids.length <= limit;
    if (all.hidden) all.open = false;
  }
  function renderList() {
    if (all.open) {
      const term = search.value.trim().toLocaleLowerCase();
      const matches = chat.ids().filter(id => (id + ' ' + nameOf(id)).toLocaleLowerCase().includes(term));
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
      // Hold the hit targets still while the user points at or navigates the tabs.
      if (!order.length || !(all.open || tabs.matches(':hover, :active') || tabs.querySelector(':focus-visible'))) {
        limit = result.limit;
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
  for (const host of [tabs, list]) host.addEventListener('click', event => {
    const id = event.target.closest('button')?.dataset.id;
    if (!id || !select(id)) return;
    all.open = false;
    [...tabs.children].find(button => button.dataset.id === id)?.focus({preventScroll:true});
  });
  all.addEventListener('toggle', () => {
    search.value = '';
    if (all.open) { renderList(); search.focus({preventScroll:true}); }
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
      for (const button of tabs.children) setStatus(button);
      if (all.open) for (const button of list.children) setStatus(button);
    },
    show(id) {
      const opening = !current;
      current = id;
      if (rows.size || !opening) renderTabs();
      chat.visit(id);
      if (opening) { refresh(); activity.start(); }
    },
    hide() {
      current = null;
      activity.stop();
      activityCursor = undefined;
      order = [];
      tabs.replaceChildren();
      list.replaceChildren();
      clearTimeout(timer);
      request?.abort();
      request = null;
      all.open = false;
    },
  };
}
