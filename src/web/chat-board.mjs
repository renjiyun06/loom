import {Geometry} from './vendor/chord-geometry.mjs';
import {svg, shapes, renderShape, renderConnector} from './board-diagram.mjs';

const records = new Map();
const activeKey = (chat) => 'loom-board:' + chat;
export function draftReferences(chat) {
  try {
    const value = JSON.parse(sessionStorage.getItem(activeKey(chat)));
    return Array.isArray(value) ? value : value?.id ? [value] : [];
  } catch {
    return [];
  }
}
export const selectionIds = (ref) => ref?.selectedIds ?? (ref?.selected ? [ref.selected] : []);
const multiKey = (chat) => activeKey(chat) + ':multi';
export const multipleSelection = (chat) => sessionStorage.getItem(multiKey(chat)) === '1';
export function setMultipleSelection(chat, on) {
  if (on) sessionStorage.setItem(multiKey(chat), '1');
  else sessionStorage.removeItem(multiKey(chat));
  window.dispatchEvent(new CustomEvent('loom-board-selection', {detail: chat}));
}
function reference(id, revision, ids) {
  return {id, revision, selected: ids.at(-1) ?? null, ...(ids.length > 1 ? {selectedIds: ids} : {})};
}
function storeReferences(chat, refs) {
  const before = sessionStorage.getItem(activeKey(chat)), after = refs.length ? JSON.stringify(refs) : null;
  if (before === after) return;
  if (after) sessionStorage.setItem(activeKey(chat), after);
  else sessionStorage.removeItem(activeKey(chat));
  for (const board of records.values()) {
    if (board.chat !== chat) continue;
    const selected = refs.find((ref) => ref.id === board.id)?.selected ?? null;
    for (const view of board.views) {
      if (view.mode === 'select') view.selected = selected;
      view.update();
    }
  }
  window.dispatchEvent(new CustomEvent('loom-board-selection', {detail: chat}));
}
export function removeReference(chat, id, objectId) {
  const refs = draftReferences(chat).flatMap((ref) => {
    if (ref.id !== id) return [ref];
    const ids = selectionIds(ref).filter((key) => key !== objectId);
    return ids.length ? [reference(id, ref.revision, ids)] : [];
  });
  storeReferences(chat, refs);
}
function notify(r) {
  for (const view of r.views) view.update();
  const refs = draftReferences(r.chat), index = refs.findIndex((ref) => ref.id === r.id);
  if (index < 0 || !r.doc || !r.revision || r.dirty) return;
  const keys = new Set([...r.doc.marks, ...r.doc.geometry.nodes].map((n) => n.id));
  const ids = selectionIds(refs[index]).filter((id) => keys.has(id));
  refs[index] = reference(r.id, r.revision, ids);
  storeReferences(r.chat, refs);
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
  for (const board of records.values()) {
    if (board.chat !== chat) continue;
    if ([...board.views].some((view) => view.drag?.moved && view.drag.action !== 'pan'))
      throw new Error('请先完成正在进行的画板操作。');
    if (board.dirty || board.saving) await flush(board);
  }
  const [primary, ...others] = draftReferences(chat);
  return primary ? {...primary, ...(others.length ? {alsoSelected: others} : {})} : null;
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
const geometryTools = new Set([
  'point',
  'segment',
  'line',
  'midpoint',
  'circle',
  'perpendicular',
  'parallel',
  'intersection',
]);
const tools = {
  select: '选择',
  ...shapes,
  connector: '箭头',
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
  ...Object.fromEntries(Object.keys(shapes).map((shape) => [shape, '点击放置图形，或拖出大小'])),
  connector: '依次点起点和终点，箭头会跟随节点',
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

const pinnedLabels = new Map();
function labelsOf(doc) {
  const objects = [...doc.geometry.nodes, ...doc.marks];
  const labels = new Map(objects.map((n) => [
    n.id, n.label || n.text || ((shapes[n.shape] || tools[n.type] || '对象') + ' ' + n.id),
  ]));
  for (const n of doc.marks)
    if (n.type === 'connector') labels.set(n.id, labels.get(n.from) + ' → ' + labels.get(n.to));
  return {title: doc.title, labels};
}
export async function referenceLabels(chat, ref, api, chatPath, draft) {
  const record = records.get(chat + '/' + ref.id);
  if (record?.doc && (draft || (!record.dirty && record.revision === ref.revision))) return labelsOf(record.doc);
  const key = chat + '/' + ref.id + '/' + ref.revision;
  if (!pinnedLabels.has(key)) {
    const url = chatPath('boards', chat) + '?' + new URLSearchParams({id: ref.id, revision: ref.revision});
    const request = api(url).then((result) => labelsOf(result.document)).catch((error) => {
      pinnedLabels.delete(key);
      throw error;
    });
    if (pinnedLabels.size >= 256) pinnedLabels.delete(pinnedLabels.keys().next().value);
    pinnedLabels.set(key, request);
  }
  return pinnedLabels.get(key);
}

class ChatBoard extends HTMLElement {
  connectedCallback() {
    if (this.record) {
      this.record.views.add(this);
      this.phoneLayout.addEventListener('change', this.syncLayout);
      this.syncLayout();
      this.observer.observe(this.surface);
      refresh(this.record);
    }
  }
  disconnectedCallback() {
    this.phoneLayout?.removeEventListener('change', this.syncLayout);
    this.observer?.disconnect();
    this.record?.views.delete(this);
    this.drag = null;
  }
  init(r, phoneLayout) {
    this.record = r;
    this.phoneLayout = phoneLayout;
    this.selected = draftReferences(r.chat).find((ref) => ref.id === r.id)?.selected ?? null;
    this.mode = 'select';
    this.appearance = 'clean';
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
    this.toolset = el('select');
    this.toolset.setAttribute('aria-label', '作图工具组');
    this.toolset.add(new Option('白板', 'board'));
    this.toolset.add(new Option('几何', 'geometry'));
    this.toolset.onchange = () => this.setMode('select');
    this.drawer.append(this.toolset);
    for (const [key, name] of Object.entries(tools)) {
      const b = btn(name, () => this.setMode(key));
      b.dataset.tool = key;
      this.drawer.append(b);
    }
    this.lineStyle = el('select');
    this.lineStyle.setAttribute('aria-label', '画板样式');
    this.lineStyle.add(new Option('规整样式', 'clean'));
    this.lineStyle.add(new Option('手绘样式', 'sketch'));
    this.lineStyle.onchange = () => {
      this.appearance = this.lineStyle.value;
      if (!this.noteForm.hidden && !this.labelId && this.note) {
        this.note.appearance = this.appearance;
        this.noteInput.classList.toggle('board-handwriting', this.appearance === 'sketch');
        return;
      }
      const doc = structuredClone(r.doc),
        selected = doc.marks.find((m) => m.id === this.selected);
      if (selected && ['shape', 'connector', 'text'].includes(selected.type) && !r.conflict) {
        selected.appearance = this.appearance;
        if (!this.noteForm.hidden && this.labelId === selected.id)
          this.noteInput.classList.toggle('board-handwriting', this.appearance === 'sketch');
        this.commit(doc, selected.id);
      }
    };
    this.drawer.append(this.lineStyle);
    this.labelBtn = btn('改名称', () => {
      const mark = r.doc?.marks.find((m) => m.id === this.selected);
      if (mark?.type === 'shape') {
        this.editLabel(mark);
        return;
      }
      const point = r.doc?.geometry.nodes.find((n) => n.id === this.selected);
      if (!point) return;
      this.labelId = point.id;
      this.noteInput.classList.remove('board-handwriting');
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
      if (
        !this.noteInput.value.trim() &&
        !r.doc?.marks.some((m) => m.id === this.labelId && m.type === 'shape')
      )
        return;
      const d = structuredClone(r.doc);
      if (this.labelId) {
        const n = [...d.geometry.nodes, ...d.marks].find((n) => n.id === this.labelId);
        this.labelId = null;
        this.noteForm.hidden = true;
        if (n) {
          n.label = this.noteInput.value.trim().slice(0, n.type === 'shape' ? 160 : 100);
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

    const zoom = el('div', null, 'board-zoom');
    zoom.append(
      btn('−', () => this.zoom(0.8)),
      btn('+', () => this.zoom(1.25)),
      btn('适应', () => {
        this.fit();
        this.draw();
      }),
    );
    foot.append(this.statusNode, this.retry, zoom);
    this.replaceChildren(head, this.drawer, this.surface, this.noteForm, foot);
    this.observer = new ResizeObserver(() => {
      if (r.doc && !this.fitted) this.fit();
      this.draw();
    });
    this.surface.ondblclick = (e) => {
      const mark = r.doc?.marks.find((m) => m.id === e.target.closest('[data-object]')?.dataset.object);
      if (!this.phoneLayout.matches && this.mode === 'select' && mark?.type === 'shape' && !r.conflict) {
        this.editLabel(mark);
        e.preventDefault();
      }
    };
    const touches = new Map();
    let pinch = null;
    this.syncLayout = () => {
      const compact = this.phoneLayout.matches;
      this.toggleAttribute('data-compact', compact);
      if (compact) {
        this.mode = 'select';
        this.parents = [];
        this.tip = '';
        this.drag = null;
        touches.clear();
        pinch = null;
        this.noteForm.hidden = this.drawer.hidden = true;
        this.editBtn.setAttribute('aria-expanded', 'false');
      }
      this.update();
    };
    const touchPair = () => {
      const [a, b] = touches.values();
      return {mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], distance: Math.max(1, pixels(a, b))};
    };
    this.surface.onpointerdown = (e) => {
      if (e.pointerType === 'touch' && this.mode === 'select') {
        touches.set(e.pointerId, this.location(e));
        if (touches.size >= 2) {
          this.drag = null;
          this.surface.setPointerCapture(e.pointerId);
          const {mid, distance} = touchPair();
          pinch = {anchor: this.world(mid), scale: this.scale, distance};
          this.draw();
          return;
        }
      }
      this.down(e);
    };
    this.surface.onpointermove = (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, this.location(e));
      if (!pinch) {
        this.move(e);
        return;
      }
      if (touches.size < 2) return;
      const {mid, distance} = touchPair();
      this.scale = Math.max(1e-10, Math.min(1e8, (pinch.scale * distance) / pinch.distance));
      const p = this.world(mid);
      this.center = [this.center[0] + pinch.anchor[0] - p[0], this.center[1] + pinch.anchor[1] - p[1]];
      this.draw();
    };
    this.surface.onpointerup = (e) => {
      touches.delete(e.pointerId);
      if (pinch) {
        if (!touches.size) pinch = null;
        return;
      }
      this.up(e);
    };
    this.surface.onpointercancel = this.surface.onlostpointercapture = (e) => {
      touches.delete(e.pointerId);
      if (!touches.size) pinch = null;
      if (this.drag?.pointer === e.pointerId) {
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
  editLabel(mark) {
    this.labelId = mark.id;
    this.noteInput.classList.toggle('board-handwriting', mark.appearance === 'sketch');
    this.noteInput.maxLength = 160;
    this.noteInput.value = mark.label;
    this.noteForm.hidden = false;
    this.noteInput.focus();
    this.noteInput.select();
  }
  activate(id = this.selected, editing = false) {
    const r = this.record;
    if (!r.revision) return;
    this.selected = id ?? null;
    const refs = draftReferences(r.chat);
    const previous = refs.find((ref) => ref.id === r.id);
    const previousIds = selectionIds(previous);
    const keepOthers = multipleSelection(r.chat) || (editing && (id === null || previousIds.includes(id)));
    const ids = keepOthers ? previousIds.filter((key) => key !== id) : [];
    if (id) ids.push(id);
    storeReferences(r.chat, [reference(r.id, r.revision, ids), ...(keepOthers ? refs.filter((ref) => ref.id !== r.id) : [])]);
  }
  setMode(key) {
    this.mode = key;
    if (key !== 'select') this.selected = null;
    this.parents = [];
    this.tip = '';
    this.noteForm.hidden = true;
    this.update();
  }
  commit(doc, id) {
    const r = this.record;
    r.doc = doc;
    r.dirty = true;
    this.tip = '';
    this.activate(id, true);
    notify(r);
    flush(r).catch(() => {});
  }
  removeSelection() {
    const r = this.record;
    if (!this.selected || r.conflict) return;
    const d = structuredClone(r.doc),
      g = new Geometry().load(d.geometry);
    if (g.remove(this.selected)) d.geometry = g.snapshot();
    else
      d.marks = d.marks.filter(
        (m) => m.id !== this.selected && !(m.type === 'connector' && [m.from, m.to].includes(this.selected)),
      );
    this.commit(d, null);
  }
  update() {
    const r = this.record;
    if (r.doc) {
      this.titleNode.textContent = r.doc.title;
      this.surface.setAttribute('aria-label', r.doc.title);
      if (!this.initialTools) {
        this.toolset.value =
          r.doc.geometry.nodes.length && !r.doc.marks.some((m) => m.type === 'shape') ? 'geometry' : 'board';
        this.initialTools = true;
      }
      if (!this.fitted) this.fit();
    }
    this.status();
    this.draw();
  }
  status() {
    const r = this.record;
    this.toggleAttribute('data-board-error', Boolean(r.error));
    this.statusNode.textContent =
      r.error || (r.dirty ? '正在保存…' : this.tip || hints[this.mode] || '拖动对象或平移画板');
    this.retry.hidden = !r.error;
    this.retry.textContent = r.conflict ? '载入最新版' : '重试';

    this.deleteBtn.disabled = !this.selected || r.conflict;
    const object = r.doc?.geometry.nodes.find((n) => n.id === this.selected);
    const mark = r.doc?.marks.find((m) => m.id === this.selected);
    this.labelBtn.disabled =
      r.conflict || !(mark?.type === 'shape' || ['point', 'midpoint', 'intersection'].includes(object?.type));
    this.labelBtn.hidden = this.labelBtn.disabled;
    this.deleteBtn.hidden = !this.selected;
    const geometric = this.toolset.value === 'geometry';
    this.lineStyle.hidden = geometric && this.mode !== 'text' && mark?.type !== 'text';
    this.lineStyle.disabled = !r.doc || r.conflict;
    this.lineStyle.value = this.appearance;
    for (const b of this.drawer.querySelectorAll('[data-tool]')) {
      const tool = b.dataset.tool;
      b.hidden = geometryTools.has(tool) ? !geometric : (tool in shapes || tool === 'connector') && geometric;
      b.setAttribute('aria-pressed', String(tool === this.mode));
    }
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
      else if (m.type === 'stroke') for (const p of m.points) pts.push(p);
      else if (m.type === 'shape')
        pts.push([m.x - m.width / 2, m.y - m.height / 2], [m.x + m.width / 2, m.y + m.height / 2]);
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
    const spacing = this.scale * 2 ** Math.ceil(Math.log2(14 / this.scale));
    const origin = this.screen([0, 0]);
    this.surface.style.backgroundSize = spacing + 'px ' + spacing + 'px';
    this.surface.style.backgroundPosition =
      (origin[0] % spacing) - spacing / 2 + 'px ' + ((origin[1] % spacing) - spacing / 2) + 'px';
    const selectedIds = selectionIds(draftReferences(this.record.chat).find((ref) => ref.id === this.record.id));
    const item = (shape, object, point = false) => {
      shape.dataset.object = object.id;
      if (object.color) shape.style.setProperty('--board-color', object.color);
      if (object.fill) shape.style.setProperty('--board-fill', object.fill);
      if ((this.mode === 'select' && selectedIds.includes(object.id)) || object.id === this.selected || this.parents.includes(object.id))
        shape.classList.add('selected');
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
        item(group, node, true);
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
        item(group, node);
      }
    }
    const project = (p) => this.screen(p);
    const nodes = new Map(doc.marks.filter((m) => m.type === 'shape').map((m) => [m.id, m]));
    for (const mark of doc.marks)
      if (mark.type === 'connector') {
        const group = renderConnector(mark, nodes.get(mark.from), nodes.get(mark.to), project, this.scale);
        if (group) item(group, mark);
      }
    for (const mark of doc.marks) {
      if (mark.type === 'connector') continue;
      if (mark.type === 'shape') {
        item(
          renderShape(
            mark,
            project,
            this.scale,
            !this.phoneLayout.matches && mark.id === this.selected && this.mode === 'select',
          ),
          mark,
        );
      } else if (mark.type === 'text') {
        const [x, y] = this.screen([mark.x, mark.y]);
        const t = svg('text', {x, y, class: 'board-annotation'});
        t.classList.toggle('board-handwriting', mark.appearance === 'sketch');
        t.textContent = mark.text;
        item(t, mark);
      } else {
        const p = svg(mark.fill ? 'polygon' : 'polyline', {
          points: mark.points.map((v) => this.screen(v).join(',')).join(' '),
          class: 'board-stroke',
        });
        item(p, mark);
      }
    }
    this.surface.replaceChildren(fragment, ...points);
  }
  down(e) {
    const r = this.record;
    if (!r.doc || this.drag || ![0, 1].includes(e.button) || !this.noteForm.hidden) return;
    const pt = this.location(e),
      [x, y] = this.world(pt),
      id = e.target.closest('[data-object]')?.dataset.object ?? null,
      m = r.doc.marks.find((mark) => mark.id === id);
    // Unlabelled, unconnected shapes can be parts of a drawing (for example flower petals).
    const panOnPhone =
      this.phoneLayout.matches &&
      (r.conflict ||
        m?.type !== 'shape' ||
        (!m.label &&
          !r.doc.marks.some((link) => link.type === 'connector' && (link.from === id || link.to === id))));
    if (e.button === 1 || panOnPhone || (this.mode === 'select' && !id)) {
      if (e.button === 1) e.preventDefault();
      this.drag = {
        action: 'pan',
        id: e.button === 0 ? id : null,
        start: pt,
        origin: [...this.center],
        pointer: e.pointerId,
        doc: r.doc,
      };
      this.surface.setPointerCapture(e.pointerId);
      return;
    }
    this.tip = '';
    const d = structuredClone(r.doc),
      g = new Geometry().load(d.geometry),
      n = d.geometry.nodes.find((n) => n.id === id);
    if (r.conflict) {
      this.update();
      return;
    }
    if (this.mode === 'connector') {
      if (m?.type !== 'shape') {
        this.tip = '请选择要连接的节点';
        this.update();
        return;
      }
      if (!this.parents.length) {
        this.parents = [id];
        this.tip = '点终点节点';
        this.update();
        return;
      }
      if (this.parents[0] === id) {
        this.tip = '请选择另一个节点';
        this.update();
        return;
      }
      const link = {
        id: markId(),
        type: 'connector',
        from: this.parents[0],
        to: id,
        appearance: this.appearance,
      };
      d.marks.push(link);
      this.parents = [];
      this.commit(d, link.id);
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
      this.note =
        m?.type === 'text'
          ? {...m}
          : {type: 'text', id: markId(), x, y, text: '', appearance: this.appearance};
      this.appearance = this.note.appearance ?? 'clean';
      this.lineStyle.value = this.appearance;
      this.noteInput.classList.toggle('board-handwriting', this.appearance === 'sketch');
      this.noteInput.value = this.note.text;
      this.noteForm.hidden = false;
      this.noteInput.focus();
      return;
    }
    if (geometryTools.has(this.mode)) {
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
    let action = 'pan';
    if (this.mode in shapes) {
      action = 'create-shape';
      d.marks.push({
        id: markId(),
        type: 'shape',
        shape: this.mode,
        x,
        y,
        width: 120 / this.scale,
        height: 58 / this.scale,
        label: '',
        appearance: this.appearance,
      });
    } else if (stroke) action = 'stroke';
    else if (n?.type === 'point') action = 'point';
    else if (m?.type === 'text') action = 'note';
    else if (m?.type === 'shape') action = e.target.closest('[data-resize]') ? 'resize' : 'move-shape';
    else if (m?.type === 'stroke') action = 'move-stroke';
    if (this.mode === 'select' && m && ['shape', 'connector', 'text'].includes(m.type)) {
      this.appearance = m.appearance ?? 'clean';
      this.lineStyle.value = m.appearance;
    }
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
    const threshold = e.pointerType === 'touch' && a.action === 'move-shape' ? 6 : 2;
    if (!a.moved && pixels(pt, a.start) < threshold) return;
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
    } else if (['create-shape', 'resize', 'move-shape', 'move-stroke'].includes(a.action)) {
      const [ox, oy] = this.world(a.start),
        dx = x - ox,
        dy = y - oy;
      const original = a.original.marks.find((m) => m.id === a.id);
      if (a.action === 'create-shape') {
        Object.assign(a.doc.marks.at(-1), {
          x: (ox + x) / 2,
          y: (oy + y) / 2,
          width: Math.max(20 / this.scale, Math.abs(dx)),
          height: Math.max(16 / this.scale, Math.abs(dy)),
        });
      } else {
        const mark = a.doc.marks.find((m) => m.id === a.id);
        if (a.action === 'resize') {
          const left = original.x - original.width / 2,
            top = original.y + original.height / 2;
          mark.width = Math.max(20 / this.scale, original.width + dx);
          mark.height = Math.max(16 / this.scale, original.height - dy);
          mark.x = left + mark.width / 2;
          mark.y = top - mark.height / 2;
        } else if (a.action === 'move-stroke')
          mark.points = original.points.map(([px, py]) => [px + dx, py + dy]);
        else {
          mark.x = original.x + dx;
          mark.y = original.y + dy;
        }
      }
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
    const changed = (a.moved || a.action === 'create-shape') && a.action !== 'pan';
    if (changed && this.record.doc !== a.original) {
      this.tip = '画板刚刚更新，请再试一次。';
      this.update();
    } else if (changed) {
      const created = a.action === 'create-shape';
      if (created) this.mode = 'select';
      this.commit(a.doc, created || a.action === 'stroke' ? a.doc.marks.at(-1).id : a.id);
      if (created) this.editLabel(a.doc.marks.at(-1));
    } else {
      if (!a.moved && a.id && this.mode === 'select') this.activate(a.id);
      this.update();
    }
  }
}
customElements.define('loom-chat-board', ChatBoard);
export function mountBoard(
  slot,
  chat,
  id,
  api,
  chatPath,
  phoneLayout = window.matchMedia('(max-width: 52rem), (pointer: coarse) and (max-height: 32rem)'),
) {
  const key = chat + '/' + id;
  if (!records.has(key))
    records.set(key, {chat, id, api, url: chatPath('boards', chat), revision: 0, views: new Set()});
  slot.init(records.get(key), phoneLayout);
}
function visibleRefresh() {
  if (!document.hidden) for (const r of records.values()) if (r.views.size) refresh(r);
}
// SVG labels wrap by measured glyph width. Lay them out again after the bundled font replaces the fallback.
document.fonts.addEventListener('loadingdone', (event) => {
  if (event.fontfaces.some((face) => face.family.includes('Loom Hand'))) {
    for (const record of records.values()) for (const view of record.views) view.draw();
  }
});
window.addEventListener('focus', visibleRefresh);
setInterval(visibleRefresh, 15000);
