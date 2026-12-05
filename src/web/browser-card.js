import {playBrowserPeer} from './browser-peer.js';

const base = 'business/browser/';
const mime = 'video/webm;codecs=vp8,opus';

function element(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function button(label, text, fn) {
  const el = element('button', '', text);
  el.type = 'button';
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('click', fn);
  return el;
}
function iconButton(label, icon, fn) {
  const el = button(label, '', fn);
  el.append(LoomIcons.create(icon));
  return el;
}

export function createBrowserCard({api, fetchApi, onUnauthorized, onToggle, phone = false}) {
  const body = element('section', 'bc-detail-body bc-browser-body');
  body.id = phone ? 'phoneBrowserView' : 'businessBrowserView';
  body.hidden = true;
  const toggle = button('展开浏览器', '', () => setOpen(body.hidden));
  toggle.className = 'bc-detail-toggle bc-reader-toggle';
  toggle.append(LoomIcons.create('chevron-down', 'queue-chevron'));
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', body.id);
  const rail = element('nav', 'bc-browser-rail');
  rail.setAttribute('aria-label', '垂直标签页');
  const tabs = element('div', 'bc-browser-tabs');
  tabs.id = body.id + '-tabs';
  const railToggle = iconButton('展开标签栏', 'panel-left', () => expandRail(railToggle.getAttribute('aria-expanded') !== 'true'));
  railToggle.setAttribute('aria-controls', tabs.id);
  const add = iconButton('新建标签页', 'plus', () => openTab());
  add.className = 'bc-browser-add';
  add.append(element('span', 'bc-tab-caption', '新建标签页'));
  rail.append(railToggle, tabs, add);
  function expandRail(expanded) {
    rail.classList.toggle('is-expanded', expanded);
    railToggle.setAttribute('aria-expanded', String(expanded));
    railToggle.title = expanded ? '收起标签栏' : '展开标签栏';
    railToggle.setAttribute('aria-label', railToggle.title);
  }
  expandRail(false);
  let mouseInRail = false;
  rail.addEventListener('pointerenter', e => {
    if (e.pointerType === 'mouse') { mouseInRail = true; expandRail(true); }
  });
  rail.addEventListener('pointerleave', e => {
    if (e.pointerType === 'mouse') {
      mouseInRail = false;
      if (!rail.querySelector(':focus-visible')) expandRail(false);
    }
  });
  rail.addEventListener('focusin', e => { if (e.target !== railToggle && e.target.matches(':focus-visible')) expandRail(true); });
  rail.addEventListener('focusout', e => {
    if (!mouseInRail && e.relatedTarget && !rail.contains(e.relatedTarget)) expandRail(false);
  });
  rail.addEventListener('keydown', e => {
    if (e.key === 'Escape') { railToggle.focus(); expandRail(false); e.stopPropagation(); }
  });
  body.addEventListener('pointerdown', e => { if (!rail.contains(e.target)) expandRail(false); });
  const bar = element('form', 'bc-browser-bar');
  bar.setAttribute('aria-label', '网页导航');
  const url = element('input');
  url.type = 'text';
  url.inputMode = 'url';
  url.enterKeyHint = 'go';
  url.placeholder = '输入网址';
  url.setAttribute('aria-label', '网址');
  url.autocomplete = 'off';
  url.spellcheck = false;
  const back = iconButton('后退', 'arrow-left', () => navigate('back'));
  const forward = iconButton('前进', 'arrow-right', () => navigate('forward'));
  const reload = iconButton('刷新网页', 'rotate-cw', () => navigate('reload'));
  const addressBox = element('label', 'bc-browser-address');
  addressBox.append(LoomIcons.create('globe'), url);
  bar.append(back, forward, reload, addressBox);
  const view = element('div', 'bc-browser-screen');
  const video = element('video');
  video.playsInline = true;
  video.autoplay = true;
  const pad = element('textarea', 'bc-browser-input');
  pad.setAttribute('aria-label', '操作当前网页');
  pad.autocapitalize = 'off';
  pad.spellcheck = false;
  if (phone) {
    pad.inputMode = 'none';
    bar.append(
      iconButton('输入网页文字', 'keyboard', () => {
        pad.inputMode = 'text';
        pad.focus();
      })
    );
  }
  const notice = element('span', 'bc-browser-notice');
  notice.setAttribute('role', 'status');
  const sound = button('播放声音', '播放声音', () =>
    video
      .play()
      .then(() => {
        sound.hidden = true;
      })
      .catch(report)
  );
  sound.className = 'bc-browser-sound';
  sound.hidden = true;
  bar.append(sound);
  view.append(video, pad);
  body.append(rail, bar, notice, view);
  let data = {tabs: [], active: null},
    version = 0,
    signature,
    visible = false,
    disposed = false,
    timer;
  let stream,
    inputChannel,
    mediaURL,
    connectedId,
    reconnect,
    openedMedia = false;
  function current() {
    return data.tabs.find((t) => t.id === data.active);
  }
  function report(error) {
    if (disposed) return;
    if (error.status === 401) {
      onUnauthorized();
      return;
    }
    notice.textContent = error.message || '浏览器连接失败。';
  }
  function showState(next) {
    data = next;
    const key = JSON.stringify(next);
    if (key !== signature) {
      signature = key;
      const existing = new Map([...tabs.children].map(row => [row.dataset.id, row]));
      for (const [i, tab] of next.tabs.entries()) {
        let row = existing.get(tab.id);
        if (!row) {
          row = element('div', 'bc-browser-tab');
          row.dataset.id = tab.id;
          const pick = button('', '', () => openTab(tab.id));
          const mark = element('span', 'bc-tab-mark');
          mark.append(LoomIcons.create('globe'));
          pick.append(mark, element('span', 'bc-tab-caption'));
          row.append(pick, iconButton('关闭标签页', 'x', () => change({action:'close', id:tab.id})));
        }
        const [pick, close] = row.children;
        const title = tab.title || '新标签页';
        const mark = pick.firstElementChild;
        if (tab.favicon && mark.firstElementChild.getAttribute('src') !== tab.favicon) {
          const image = document.createElement('img');
          image.alt = '';
          image.src = tab.favicon;
          mark.replaceChildren(image);
        } else if (!tab.favicon && mark.firstElementChild.tagName === 'IMG') {
          mark.replaceChildren(LoomIcons.create('globe'));
        }
        pick.lastChild.textContent = pick.title = title;
        pick.setAttribute('aria-label', title);
        pick.setAttribute('aria-pressed', String(tab.id === next.active));
        close.setAttribute('aria-label', close.title = '关闭标签页：' + title);
        row.classList.toggle('is-active', tab.id === next.active);
        if (tabs.children[i] !== row) tabs.insertBefore(row, tabs.children[i] || null);
        existing.delete(tab.id);
      }
      for (const row of existing.values()) row.remove();
    }
    const tab = current();
    if (document.activeElement !== url) url.value = tab?.url || '';
    back.disabled = !next.canGoBack;
    forward.disabled = !next.canGoForward;
    reload.disabled = !tab?.url;
    if ((!body.hidden || openedMedia) && connectedId !== tab?.id) connect(tab?.id);
  }
  async function refresh() {
    const generation = version;
    try {
      const next = await api(base + 'state');
      if (!disposed && generation === version) {
        showState(next);
        if (needsOpen && !next.active && !body.hidden) openWindow();
      }
    } catch (error) {
      report(error);
    }
  }
  async function change(action) {
    const generation = ++version;
    try {
      const next = await api(base + 'action', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(action)
      });
      if (disposed || generation !== version) return;
      version++;
      notice.textContent = '';
      showState(next);
      return next;
    } catch (error) {
      report(error);
    }
  }
  function navigate(action) {
    const tab = current();
    if (tab) change({action, id: tab.id});
  }
  let opening, needsOpen = false;
  function openWindow() {
    opening ??= change({action:'open'}).then(next => {
      if (next?.active) needsOpen = false;
    }).finally(() => { opening = null; });
  }
  function setOpen(open) {
    body.hidden = !open;
    if (!open) expandRail(false);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '收起浏览器' : '展开浏览器');
    toggle.title = toggle.getAttribute('aria-label');
    onToggle(open);
    needsOpen = open;
    if (open) openWindow();
  }
  async function openTab(id, address) {
    const next = await change(id ? {action: 'select', id} : {action: 'new', url: address});
    if (next) {
      if (body.hidden) setOpen(true);
      if (!address && !current()?.url) url.focus({preventScroll: true});
    }
  }
  bar.addEventListener('submit', async (event) => {
    event.preventDefault();
    const address = url.value.trim();
    if (!address) return;
    if (opening) await opening;
    if (disposed) return;
    url.blur();
    if (!current()) await openTab(null, address);
    else await change({action: 'navigate', url: address, id: current().id});
  });
  function disconnect() {
    clearTimeout(reconnect);
    stream?.abort();
    stream = null;
    inputChannel = undefined;
    connectedId = undefined;
    video.pause();
    video.srcObject = null;
    video.removeAttribute('src');
    video.load();
    if (mediaURL) URL.revokeObjectURL(mediaURL);
    mediaURL = undefined;
    sound.hidden = true;
  }
  async function connect(id, force = false) {
    if (disposed || (!force && connectedId === id)) return;
    disconnect();
    if (!id) {
      openedMedia = false;
      return;
    }
    connectedId = id;
    openedMedia = true;
    const controller = (stream = new AbortController()),
      signal = controller.signal;
    const aborted = new DOMException('已断开', 'AbortError');
    function eventOnce(target, event, errorEvent = 'error') {
      return new Promise((resolve, reject) => {
        function done(fn, value) {
          target.removeEventListener(event, ok);
          target.removeEventListener(errorEvent, bad);
          signal.removeEventListener('abort', cancel);
          fn(value);
        }
        const ok = () => done(resolve),
          bad = () => done(reject, Error('无法播放网页画面。')),
          cancel = () => done(reject, aborted);
        if (signal.aborted) return cancel();
        target.addEventListener(event, ok, {once: true});
        target.addEventListener(errorEvent, bad, {once: true});
        signal.addEventListener('abort', cancel, {once: true});
      });
    }
    try {
      if (typeof RTCPeerConnection === 'function') {
        try {
          await playBrowserPeer({id, video, fetchApi, signal,
            onReady(channel) {
              if (signal.aborted) return;
              inputChannel = channel;
              notice.textContent = '';
            },
            onAutoplayBlocked() { sound.hidden = false; }
          });
        } catch (error) {
          if (signal.aborted) return;
          inputChannel = undefined;
          if (error.status === 401 || error.status === 403) throw error;
        }
      }
      if (!window.MediaSource?.isTypeSupported(mime))
        throw Error('当前浏览器不支持实时画面，请用 Chrome 或 Edge 打开。');
      const source = new MediaSource();
      const open = eventOnce(source, 'sourceopen');
      mediaURL = URL.createObjectURL(source);
      video.src = mediaURL;
      await open;
      const response = await fetchApi(base + 'stream?id=' + encodeURIComponent(id), {signal});
      if (!response.ok) {
        const value = await response.json().catch(() => ({}));
        throw Object.assign(Error(value.error || '网页画面连接失败。'), {status: response.status});
      }
      const buffer = source.addSourceBuffer(mime),
        reader = response.body.getReader();
      let started = false;
      for (;;) {
        const {done, value} = await reader.read();
        if (signal.aborted) return;
        if (done) throw Error('网页画面连接已断开。');
        const update = eventOnce(buffer, 'updateend');
        buffer.appendBuffer(value);
        await update;
        if (!buffer.buffered.length) continue;
        const end = buffer.buffered.end(buffer.buffered.length - 1);
        const lag = end - video.currentTime;
        if (!video.seeking && video.readyState >= 2 && lag > 4) video.currentTime = Math.max(0, end - 0.75);
        video.playbackRate = lag > 1.4 ? 1.04 : 1;
        if (!started) {
          started = true;
          notice.textContent = '';
          video.play().catch(() => {
            if (!signal.aborted) sound.hidden = false;
          });
        }
        if (video.currentTime - buffer.buffered.start(0) > 12) {
          const trim = eventOnce(buffer, 'updateend');
          buffer.remove(0, video.currentTime - 4);
          await trim;
        }
      }
    } catch (error) {
      if (signal.aborted || disposed) return;
      report(error);
      if (error.status !== 401 && error.status !== 403 && openedMedia &&
          (typeof RTCPeerConnection === 'function' || window.MediaSource?.isTypeSupported(mime)))
        reconnect = setTimeout(() => connect(id, true), 4000);
    }
  }
  const modifiers = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  let pending = [],
    sending = false, pointerFrame;
  async function flush() {
    if (sending || disposed) return;
    sending = true;
    try {
      while (pending.length && !disposed) {
        const id = pending[0].id,
          events = [];
        while (pending.length && pending[0].id === id && events.length < 48) events.push(pending.shift().event);
        if (id === connectedId && inputChannel?.readyState === 'open') {
          inputChannel.send(JSON.stringify(events));
          continue;
        }
        await api(base + 'input', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({id, events})
        });
      }
    } catch (error) {
      pending = [];
      report(error);
    } finally {
      sending = false;
    }
  }
  function send(event) {
    const id = connectedId;
    if (!id || body.hidden) return;
    const last = pending.at(-1);
    if (event.type === 'mouseMoved' && last?.id === id && last.event.type === event.type) last.event = event;
    else pending.push({id, event});
    if (event.type !== 'mouseMoved') flush();
    else if (!pointerFrame) pointerFrame = requestAnimationFrame(() => {
      pointerFrame = undefined;
      flush();
    });
  }
  function mouse(type, e, extra = {}) {
    // Use coordinates local to the input surface at any canvas zoom.
    send({
      type,
      x: Math.max(0, Math.min(1, e.offsetX / (pad.clientWidth || 1))),
      y: Math.max(0, Math.min(1, e.offsetY / (pad.clientHeight || 1))),
      button: ['left', 'middle', 'right'][e.button],
      buttons: e.buttons,
      modifiers: modifiers(e),
      ...extra
    });
  }
  let lastClick,
    clicks = 1,
    touch;
  pad.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      touch = {x: e.clientX, y: e.clientY, scroll: false};
      return;
    }
    pad.focus({preventScroll: true});
    clicks =
      lastClick &&
      performance.now() - lastClick.time < 450 &&
      Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 4
        ? 2
        : 1;
    lastClick = {time: performance.now(), x: e.clientX, y: e.clientY};
    mouse('mousePressed', e, {count: clicks});
  });
  pad.addEventListener('pointermove', (e) => {
    if (!e.isPrimary) return;
    if (touch) {
      const dx = touch.x - e.clientX,
        dy = touch.y - e.clientY;
      if (!touch.scroll && Math.hypot(dx, dy) < 5) return;
      touch = {x: e.clientX, y: e.clientY, scroll: true};
      const scale = 1024 / pad.getBoundingClientRect().width;
      mouse('mouseWheel', e, {dx: dx * scale, dy: dy * scale});
    } else mouse('mouseMoved', e);
  });
  for (const event of ['pointerup', 'pointercancel'])
    pad.addEventListener(event, (e) => {
      if (!e.isPrimary) return;
      if (touch) {
        if (event === 'pointerup' && !touch.scroll) {
          mouse('mousePressed', e, {button: 'left', buttons: 1});
          mouse('mouseReleased', e, {button: 'left', buttons: 0});
          pad.focus({preventScroll: true});
        }
        touch = null;
      } else mouse('mouseReleased', e, {count: clicks});
    });
  pad.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      mouse('mouseWheel', e, {dx: e.deltaX, dy: e.deltaY});
    },
    {passive: false}
  );
  pad.addEventListener('contextmenu', (e) => e.preventDefault());
  pad.addEventListener('input', (e) => {
    if (!e.isComposing && pad.value) {
      send({type: 'text', text: pad.value});
      pad.value = '';
    }
  });
  pad.addEventListener('compositionend', () => {
    if (pad.value) {
      send({type: 'text', text: pad.value});
      pad.value = '';
    }
  });
  for (const name of ['keydown', 'keyup'])
    pad.addEventListener(name, (e) => {
      if (e.isComposing || e.key === 'Process' || e.key === 'Dead') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      send({
        type: name === 'keydown' ? 'keyDown' : 'keyUp',
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
        modifiers: modifiers(e)
      });
    });
  function setVisible(value) {
    if (visible === value) return;
    visible = value;
    clearInterval(timer);
    if (visible) {
      refresh();
      timer = setInterval(refresh, 2500);
    }
  }
  return {
    toggle,
    body,
    setOpen,
    setVisible,
    releaseMedia() {
      openedMedia = false;
      disconnect();
    },
    dispose() {
      disposed = true;
      clearInterval(timer);
      pending = [];
      disconnect();
      cancelAnimationFrame(pointerFrame);
    }
  };
}
