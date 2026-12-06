import {Geometry} from './vendor/chord-geometry.mjs';

const records = new Map();
const activeKey = (chat) => 'loom-board:' + chat;
const stored = (chat) => {
  try {
    return JSON.parse(sessionStorage.getItem(activeKey(chat)));
  } catch {
    return null;
  }
};
function remember(r, selected) {
  sessionStorage.setItem(
    activeKey(r.chat),
    JSON.stringify({id: r.id, revision: r.revision, selected: selected || null}),
  );
}
function notify(r) {
  for (const view of r.views) view.update();
  const ref = stored(r.chat);
  if (ref?.id === r.id && r.revision) remember(r, ref.selected);
}
async function refresh(r) {
  if (r.loading || r.dirty || r.saving || [...r.views].some((v) => v.drag)) return;
  r.loading = true;
  try {
    const latest = await r.api(r.url + '?id=' + r.id);
    if (!r.dirty && !r.saving && ![...r.views].some((v) => v.drag) && latest.revision >= r.revision) {
      r.doc = latest.document;
      r.revision = latest.revision;
      r.error = '';
    }
  } catch (error) {
    r.error = error.message;
  } finally {
    r.loading = false;
    notify(r);
  }
}
async function flush(r) {
  if (r.saving) return r.saving;
  if (!r.dirty) return;
  if (r.conflict) throw new Error(r.error);
  r.saving = (async () => {
    while (r.dirty) {
      const doc = r.doc;
      const result = await r.api(r.url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id: r.id, baseRevision: r.revision, document: doc}),
      });
      r.revision = result.revision;
      if (r.doc === doc) r.dirty = false;
      r.error = '';
    }
  })();
  try {
    await r.saving;
  } catch (e) {
    r.error = e.message;
    r.conflict = e.status === 409;
    throw e;
  } finally {
    r.saving = null;
    notify(r);
  }
}
export async function messageReference(chat) {
  const ref = stored(chat);
  if (!ref) return null;
  const r = records.get(chat + '/' + ref.id);
  if (r) {
    if ([...r.views].some((v) => v.drag)) throw new Error('请先完成正在进行的画板操作。');
    await flush(r);
  }
  return {...ref, revision: r?.revision || ref.revision};
}
function el(name, content, cls) {
  const n = document.createElement(name);
  if (content) n.textContent = content;
  if (cls) n.className = cls;
  return n;
}
function btn(name, fn) {
  const n = el('button', name);
  n.type = 'button';
  n.onclick = fn;
  return n;
}
const ns = 'http://www.w3.org/2000/svg';
function svg(name, attrs) {
  const n = document.createElementNS(ns, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}
const tools = {
  select: '选择',
  point: '点',
  segment: '线段',
  line: '直线',
  midpoint: '中点',
  circle: '圆',
  perpendicular: '垂线',
  parallel: '平行线',
  intersection: '交点',
  text: '文字',
  stroke: '画笔',
};
const hints = {
  point: '点击空白处放点',
  segment: '依次点两个点',
  line: '依次点两个点',
  midpoint: '点一条线段或依次点两个点',
  circle: '依次点圆心和圆上一点',
  perpendicular: '先点一个点，再点一条线',
  parallel: '先点一个点，再点一条线',
  intersection: '依次点两条线或圆',
  text: '点击放置文字，或点已有文字修改',
  stroke: '按住并拖动画线',
};
const markId = () =>
  'm' +
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
const pixels = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

class ChatBoard extends HTMLElement {
  connectedCallback() {
    if (this.record) {
      this.record.views.add(this);
      this.observer.observe(this.surface);
      refresh(this.record);
    }
  }
  disconnectedCallback() {
    this.observer?.disconnect();
    this.record?.views.delete(this);
    this.drag = null;
  }
  init(r) {
    this.record = r;
    this.selected = stored(r.chat)?.id === r.id ? stored(r.chat).selected : null;
    this.mode = 'select';
    this.parents = [];
    this.center = [0, 0];
    this.scale = 55;
    const head = el('div', null, 'board-head');
    this.titleNode = el('strong', '共享画板');
    this.editBtn = btn('作图', () => {
      this.drawer.hidden = !this.drawer.hidden;
      this.editBtn.setAttribute('aria-expanded', String(!this.drawer.hidden));
      if (this.drawer.hidden) this.setMode('select');
    });
    this.editBtn.setAttribute('aria-expanded', 'false');
    const full = btn('全屏', () => {
      if (document.fullscreenElement === this) document.exitFullscreen();
      else this.requestFullscreen?.().catch(() => {});
    });
    head.append(this.titleNode, this.editBtn, full);
    this.drawer = el('div', null, 'board-tools');
    this.drawer.hidden = true;
    for (const [key, name] of Object.entries(tools)) {
      const b = btn(name, () => this.setMode(key));
      b.dataset.tool = key;
      this.drawer.append(b);
    }
    this.labelBtn = btn('改点名', () => {
      const point = r.doc?.geometry.nodes.find((n) => n.id === this.selected);
      if (!point) return;
      this.labelId = point.id;
      this.noteInput.value = point.label;
      this.noteInput.maxLength = 100;
      this.noteForm.hidden = false;
      this.noteInput.focus();
      this.noteInput.select();
    });
    this.deleteBtn = btn('删除所选', () => this.removeSelection());
    this.drawer.append(this.labelBtn, this.deleteBtn);
    this.surface = svg('svg', {
      class: 'board-surface',
      role: 'group',
      'aria-label': '共享画板绘图区',
      tabindex: 0,
    });
    this.noteForm = el('form', null, 'board-note');
    this.noteForm.hidden = true;
    this.noteInput = el('input');
    this.noteInput.maxLength = 1000;
    this.noteInput.placeholder = '输入批注';
    this.noteInput.setAttribute('aria-label', '批注文字');
    const ok = el('button', '保存文字');
    ok.type = 'submit';
    this.noteForm.append(
      this.noteInput,
      ok,
      btn('取消', () => (this.noteForm.hidden = true)),
    );
    this.noteForm.onsubmit = (e) => {
      e.preventDefault();
      if (!this.noteInput.value.trim()) return;
      const d = structuredClone(r.doc);
      if (this.labelId) {
        const n = d.geometry.nodes.find((n) => n.id === this.labelId);
        this.labelId = null;
        this.noteForm.hidden = true;
        if (n) {
          n.label = this.noteInput.value.trim().slice(0, 100);
          this.commit(d, n.id);
        }
        return;
      }
      const mark = {...this.note, text: this.noteInput.value.trim()};
      d.marks = d.marks.filter((n) => n.id !== mark.id);
      d.marks.push(mark);
      this.noteForm.hidden = true;
      this.commit(d, mark.id);
    };
    const foot = el('div', null, 'board-foot');
    this.statusNode = el('span');
    this.statusNode.setAttribute('role', 'status');
    this.retry = btn('重试', async () => {
      if (r.conflict) {
        if (!window.confirm('载入最新版本会放弃此页尚未保存的改动。继续吗？')) return;
        const abandoned = r.doc;
        try {
          const latest = await r.api(r.url + '?id=' + r.id);
          if (r.doc !== abandoned) return;
          r.doc = latest.document;
          r.revision = latest.revision;
          r.conflict = r.dirty = false;
          r.error = '';
          notify(r);
        } catch (e) {
          r.error = e.message;
          notify(r);
        }
      } else if (r.dirty) await flush(r).catch(() => {});
      else await refresh(r);
    });
    this.detach = btn('取消随消息发送', () => {
      sessionStorage.removeItem(activeKey(r.chat));
      notify(r);
    });
    const zoom = el('div', null, 'board-zoom');
    zoom.append(
      btn('−', () => this.zoom(0.8)),
      btn('+', () => this.zoom(1.25)),
      btn('适应', () => {
        this.fit();
        this.draw();
      }),
    );
    foot.append(this.statusNode, this.retry, this.detach, zoom);
    this.replaceChildren(head, this.drawer, this.surface, this.noteForm, foot);
    this.observer = new ResizeObserver(() => {
      if (r.doc && !this.fitted) this.fit();
      this.draw();
    });
    this.surface.onpointerdown = (e) => this.down(e);
    this.surface.onpointermove = (e) => this.move(e);
    this.surface.onpointerup = (e) => this.up(e);
    this.surface.onpointercancel = this.surface.onlostpointercapture = () => {
      if (this.drag) {
        this.drag = null;
        this.draw();
      }
    };
    this.surface.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom(Math.exp(-Math.sign(e.deltaY) * 0.15), this.location(e));
      },
      {passive: false},
    );
    this.surface.onkeydown = (e) => {
      if (e.key === 'Escape') {
        this.parents = [];
        this.setMode('select');
      }
    };
    if (this.isConnected) this.connectedCallback();
    this.update();
  }
  activate(id = this.selected) {
    if (!this.record.revision) return;
    this.selected = id ?? null;
    remember(this.record, this.selected);
    for (const r of records.values())
      if (r.chat === this.record.chat) for (const view of r.views) view.status();
  }
  setMode(key) {
    this.mode = key;
    this.parents = [];
    this.tip = '';
    this.noteForm.hidden = true;
    this.activate();
    this.update();
  }
  commit(doc, id) {
    const r = this.record;
    r.doc = doc;
    r.dirty = true;
    this.tip = '';
    this.activate(id);
    notify(r);
    flush(r).catch(() => {});
  }
  removeSelection() {
    const r = this.record;
    if (!this.selected || r.conflict) return;
    const d = structuredClone(r.doc),
      g = new Geometry().load(d.geometry);
    if (g.remove(this.selected)) d.geometry = g.snapshot();
    else d.marks = d.marks.filter((m) => m.id !== this.selected);
    this.commit(d, null);
  }
  update() {
    const r = this.record;
    if (r.doc) {
      this.titleNode.textContent = r.doc.title;
      if (!this.fitted) this.fit();
    }
    this.status();
    this.draw();
  }
  status() {
    const r = this.record,
      active = stored(r.chat)?.id === r.id;
    this.statusNode.textContent =
      r.error ||
      (r.dirty
        ? '正在保存…'
        : this.tip || hints[this.mode] || (active ? '已关联下一条消息' : '拖动顶点或平移画板'));
    this.retry.hidden = !r.error;
    this.retry.textContent = r.conflict ? '载入最新版' : '重试';
    this.detach.hidden = !active;
    this.deleteBtn.disabled = !this.selected || r.conflict;
    const object = r.doc?.geometry.nodes.find((n) => n.id === this.selected);
    this.labelBtn.disabled = r.conflict || !['point', 'midpoint', 'intersection'].includes(object?.type);
    for (const b of this.drawer.querySelectorAll('[data-tool]'))
      b.setAttribute('aria-pressed', String(b.dataset.tool === this.mode));
  }
  fit() {
    const r = this.record,
      w = this.surface.clientWidth,
      h = this.surface.clientHeight;
    if (!r.doc || w < 1 || h < 1) return;
    const pts = [];
    for (const v of new Geometry().load(r.doc.geometry).evaluate().values())
      if (v?.kind === 'point') pts.push([v.x, v.y]);
    for (const m of r.doc.marks)
      if (m.type === 'text') pts.push([m.x, m.y]);
      else for (const p of m.points) pts.push(p);
    if (!pts.length) pts.push([-2, -1], [2, 1]);
    let loX = Infinity,
      loY = Infinity,
      hiX = -Infinity,
      hiY = -Infinity;
    for (const [x, y] of pts) {
      loX = Math.min(loX, x);
      hiX = Math.max(hiX, x);
      loY = Math.min(loY, y);
      hiY = Math.max(hiY, y);
    }
    this.center = [(loX + hiX) / 2, (loY + hiY) / 2];
    this.scale = Math.max(
      1e-10,
      Math.min(200, (w - 64) / Math.max(1, hiX - loX), (h - 62) / Math.max(1, hiY - loY)),
    );
    this.fitted = true;
  }
  location(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.surface.getScreenCTM().inverse());
    return [p.x, p.y];
  }
  world([x, y]) {
    return [
      this.center[0] + (x - this.surface.clientWidth / 2) / this.scale,
      this.center[1] - (y - this.surface.clientHeight / 2) / this.scale,
    ];
  }
  screen([x, y]) {
    return [
      (x - this.center[0]) * this.scale + this.surface.clientWidth / 2,
      (this.center[1] - y) * this.scale + this.surface.clientHeight / 2,
    ];
  }
  zoom(f, at) {
    const p = at && this.world(at);
    this.scale = Math.max(1e-10, Math.min(1e8, this.scale * f));
    if (p) {
      const q = this.world(at);
      this.center = [this.center[0] + p[0] - q[0], this.center[1] + p[1] - q[1]];
    }
    this.draw();
  }
  draw() {
    const doc = this.drag?.doc || this.record.doc;
    if (!doc) return;
    const values = new Geometry().load(doc.geometry).evaluate(),
      fragment = document.createDocumentFragment(),
      points = [];
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight;
    const item = (shape, id, point = false) => {
      shape.dataset.object = id;
      if (id === this.selected || this.parents.includes(id)) shape.classList.add('selected');
      if (point) points.push(shape);
      else fragment.append(shape);
    };
    for (const node of doc.geometry.nodes) {
      const v = values.get(node.id);
      if (!v) continue;
      if (v.kind === 'point') {
        const [x, y] = this.screen([v.x, v.y]),
          group = svg('g', {class: 'board-point ' + (node.type === 'point' ? 'free' : 'derived')});
        group.append(svg('circle', {cx: x, cy: y, r: 13, class: 'hit'}), svg('circle', {cx: x, cy: y, r: 5}));
        const label = svg('text', {x: x + 9, y: y - 8});
        label.textContent = node.label;
        group.append(label);
        item(group, node.id, true);
      } else {
        let attrs, tag;
        if (v.kind === 'line') {
          let [x1, y1] = this.screen([v.x1, v.y1]),
            [x2, y2] = this.screen([v.x2, v.y2]);
          if (!v.segment) {
            const dx = v.x2 - v.x1,
              dy = v.y1 - v.y2,
              len = Math.hypot(dx, dy);
            if (!len) continue;
            const ux = dx / len,
              uy = dy / len,
              t = (w / 2 - x1) * ux + (h / 2 - y1) * uy;
            x1 += t * ux;
            y1 += t * uy;
            const extent = w + h;
            x2 = x1 + extent * ux;
            y2 = y1 + extent * uy;
            x1 -= extent * ux;
            y1 -= extent * uy;
          }
          tag = 'line';
          attrs = {x1, y1, x2, y2};
        } else {
          tag = 'circle';
          const [cx, cy] = this.screen([v.x, v.y]);
          attrs = {cx, cy, r: v.r * this.scale};
        }
        const group = svg('g', {class: 'board-curve ' + (node.type === 'segment' ? 'edge' : 'construction')});
        group.append(svg(tag, {...attrs, class: 'hit'}), svg(tag, attrs));
        item(group, node.id);
      }
    }
    for (const mark of doc.marks) {
      if (mark.type === 'text') {
        const [x, y] = this.screen([mark.x, mark.y]);
        const t = svg('text', {x, y, class: 'board-annotation'});
        t.textContent = mark.text;
        item(t, mark.id);
      } else {
        const p = svg('polyline', {
          points: mark.points.map((v) => this.screen(v).join(',')).join(' '),
          class: 'board-stroke',
        });
        item(p, mark.id);
      }
    }
    this.surface.replaceChildren(fragment, ...points);
  }
  down(e) {
    const r = this.record;
    if (!r.doc || this.drag || e.button !== 0 || !this.noteForm.hidden) return;
    const pt = this.location(e),
      [x, y] = this.world(pt),
      id = e.target.closest('[data-object]')?.dataset.object ?? null;
    this.activate(id);
    this.tip = '';
    const d = structuredClone(r.doc),
      g = new Geometry().load(d.geometry),
      n = d.geometry.nodes.find((n) => n.id === id),
      m = d.marks.find((m) => m.id === id);
    if (r.conflict) {
      this.update();
      return;
    }
    if (this.mode === 'point') {
      const p = g.add('point', [], {x, y});
      d.geometry = g.snapshot();
      this.commit(d, p);
      return;
    }
    if (this.mode === 'text') {
      this.labelId = null;
      this.noteInput.maxLength = 1000;
      this.note = m?.type === 'text' ? {...m} : {type: 'text', id: markId(), x, y, text: ''};
      this.noteInput.value = this.note.text;
      this.noteForm.hidden = false;
      this.noteInput.focus();
      return;
    }
    if (this.mode !== 'select' && this.mode !== 'stroke') {
      if (!n) {
        this.tip = hints[this.mode];
        this.status();
        return;
      }
      if (this.mode === 'midpoint' && n.type === 'segment') this.parents = [...n.parents];
      else this.parents.push(id);
      if (this.parents.length < 2) {
        this.tip = '已选择第一个对象 · ' + hints[this.mode];
        this.update();
        return;
      }
      try {
        if (this.parents[0] === this.parents[1]) throw Error();
        const options = this.mode === 'midpoint' && !g.nodes.some((n) => n.label === 'M') ? {label: 'M'} : {};
        const p = g.add(this.mode, this.parents, options);
        d.geometry = g.snapshot();
        this.parents = [];
        this.commit(d, p);
      } catch {
        this.parents = [];
        this.tip = '对象组合无效。' + hints[this.mode];
        this.update();
      }
      return;
    }
    const stroke = this.mode === 'stroke';
    const action = stroke ? 'stroke' : n?.type === 'point' ? 'point' : m?.type === 'text' ? 'note' : 'pan';
    if (stroke) d.marks.push({id: markId(), type: 'stroke', points: [[x, y]]});
    this.drag = {
      action,
      id,
      start: pt,
      origin: [...this.center],
      original: r.doc,
      doc: d,
      pointer: e.pointerId,
      moved: false,
    };
    this.surface.setPointerCapture(e.pointerId);
    this.draw();
  }
  move(e) {
    const a = this.drag;
    if (!a || a.pointer !== e.pointerId) return;
    const pt = this.location(e),
      [x, y] = this.world(pt);
    if (!a.moved && pixels(pt, a.start) < 2) return;
    a.moved = true;
    if (a.action === 'pan') {
      this.center = [
        a.origin[0] - (pt[0] - a.start[0]) / this.scale,
        a.origin[1] + (pt[1] - a.start[1]) / this.scale,
      ];
    } else if (a.action === 'point') {
      const n = a.doc.geometry.nodes.find((n) => n.id === a.id);
      n.x = x;
      n.y = y;
    } else if (a.action === 'note') {
      const m = a.doc.marks.find((m) => m.id === a.id);
      m.x = x;
      m.y = y;
    } else {
      const p = a.doc.marks.at(-1).points;
      if (p.length < 2000) p.push([x, y]);
    }
    this.draw();
  }
  up(e) {
    const a = this.drag;
    if (!a || a.pointer !== e.pointerId) return;
    this.move(e);
    this.drag = null;
    if (a.moved && a.action !== 'pan' && this.record.doc !== a.original) {
      this.tip = '画板刚刚更新，请再试一次。';
      this.update();
    } else if (a.moved && a.action !== 'pan')
      this.commit(a.doc, a.action === 'stroke' ? a.doc.marks.at(-1).id : a.id);
    else this.update();
  }
}
customElements.define('loom-chat-board', ChatBoard);
export function mountBoard(slot, chat, id, api, chatPath) {
  const key = chat + '/' + id;
  if (!records.has(key))
    records.set(key, {chat, id, api, url: chatPath('boards', chat), revision: 0, views: new Set()});
  slot.init(records.get(key));
}
function visibleRefresh() {
  if (!document.hidden) for (const r of records.values()) if (r.views.size) refresh(r);
}
window.addEventListener('focus', visibleRefresh);
setInterval(visibleRefresh, 15000);
