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
  const labelMeasure = document.createElement('canvas').getContext('2d');
  const indicators = new Map();
  const rollDuration = 320;
  const waiting = {iconName:'clock', label:'等待活动'};
  function indicator(id) {
    if (!indicators.has(id)) indicators.set(id, {queue:[], step:0, linger:0});
    return indicators.get(id);
  }
  function targets(id) {
    return [...tabs.children, ...(all.open ? list.children : [])].filter(button => button.dataset.id === id);
  }
  function paintIcon(button, glyph, roll) {
    const slot = button.firstElementChild;
    const name = glyph?.iconName || 'idle';
    if (!roll && slot.dataset.icon === name) return;
    const previous = slot.lastElementChild?.lastElementChild;
    slot.dataset.icon = name;
    const reel = document.createElement('span');
    reel.className = 'bc-chat-reel';
    const icon = glyph ? LoomIcons.create(name) : document.createElement('span');
    if (!glyph) icon.className = 'bc-chat-idle';
    const moving = previous && !reducedMotion.matches && slot.checkVisibility();
    if (moving) reel.append(previous);
    reel.append(icon);
    slot.replaceChildren(reel);
    if (moving) {
      const animation = reel.animate([{transform:'translateY(0)'}, {transform:'translateY(-50%)'}],
        {duration:rollDuration, easing:'cubic-bezier(.35,0,.2,1)', id:'chat-activity-roll'});
      animation.onfinish = () => { if (previous.parentNode === reel) previous.remove(); };
    }
  }
  function retire(id, state) {
    if (state.step || state.linger || isWorking(id)) return;
    state.linger = setTimeout(() => {
      state.linger = 0;
      if (isWorking(id)) return;
      indicators.delete(id);
      for (const button of targets(id)) setStatus(button);
    }, 1000);
  }
  function setStatus(button, roll = false) {
    const id = button.dataset.id, working = isWorking(id);
    const state = working ? indicator(id) : indicators.get(id);
    if (working) {
      clearTimeout(state.linger);
      state.linger = 0;
      const item = chat.latestActivity(id);
      state.baseline = item ? LoomSessionActivity.activityGlyph(item) : waiting;
    } else if (state) retire(id, state);
    const glyph = state?.glyph ?? state?.baseline;
    button.setAttribute('aria-description', glyph ? (working ? '工作中，' : '') + glyph.label : '空闲');
    paintIcon(button, glyph, roll);
  }
  function play(id, state) {
    const buttons = targets(id);
    state.glyph = state.queue.shift();
    const roll = buttons.length > 0 && !reducedMotion.matches;
    if (roll) state.step = setTimeout(() => {
      state.step = 0;
      if (state.queue.length) play(id, state);
      else retire(id, state);
    }, rollDuration);
    else if (state.queue.length) state.glyph = state.queue.splice(0).at(-1);
    for (const button of buttons) setStatus(button, roll);
    retire(id, state);
  }
  const activity = LoomSessionActivity.createEventFeed({
    openStream:signal => chat.openActivity(signal, activityCursor), types:['ready','pulse'], onUnauthorized:chat.onUnauthorized, onStatus() {},
    onFrame(type, item, reconnected, cursor) {
      activityCursor = cursor;
      if (type !== 'pulse') return;
      const state = indicator(item.id);
      clearTimeout(state.linger);
      state.linger = 0;
      state.queue.push(LoomSessionActivity.activityGlyph(item));
      if (!state.step) play(item.id, state);
    },
  });

  function buttons(host, ids) {
    const focus = host.contains(document.activeElement) ? document.activeElement : null;
    const previous = new Map([...host.children].map(button => [button.dataset.id, button]));
    const style = getComputedStyle(host);
    // Measure at a larger size to avoid rounding each glyph to a whole UI pixel.
    const measureSize = 128;
    labelMeasure.font = style.fontStyle + ' ' + style.fontWeight + ' ' + measureSize + 'px ' + style.fontFamily;
    let next = host.firstElementChild;
    for (const id of ids) {
      const button = previous.get(id) || document.createElement('button');
      previous.delete(id);
      button.type = 'button';
      button.dataset.id = id;
      if (!button.firstElementChild) {
        const slot = document.createElement('span');
        slot.className = 'bc-chat-indicator';
        slot.setAttribute('aria-hidden', 'true');
        button.append(slot, document.createElement('span'));
      }
      const label = button.lastElementChild, name = nameOf(id);
      if (label.textContent !== name) label.textContent = name;
      // Flex centers the line box. Shift the visible ink to that same center.
      const metrics = labelMeasure.measureText(name);
      const ink = metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent;
      const line = metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent;
      label.style.translate = '0 ' + ((ink - line) / (2 * measureSize)) + 'em';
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
  function stopUpdates() {
    activity.stop();
    clearTimeout(timer);
    request?.abort();
    request = null;
    for (const state of indicators.values()) {
      clearTimeout(state.step);
      clearTimeout(state.linger);
    }
    indicators.clear();
    activityCursor = undefined;
  }
  function syncVisibility() {
    stopUpdates();
    if (!document.hidden) { refresh(); activity.start(); }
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
      for (const [id, state] of indicators) retire(id, state);
      for (const button of tabs.children) setStatus(button);
      if (all.open) for (const button of list.children) setStatus(button);
    },
    show(id, visit = true) {
      const opening = !current;
      current = id;
      if (rows.size || !opening) renderTabs();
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
      order = [];
      tabs.replaceChildren();
      list.replaceChildren();
      all.open = false;
    },
  };
}
