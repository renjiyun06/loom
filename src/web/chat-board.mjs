import {Geometry, parentCount, intersections} from './vendor/chord-geometry.mjs';
import {svg, shapes, paperUnit} from './board-diagram.mjs';
import {BoardScene, textLineHeight, textMetrics} from './board-scene.mjs';
import {BoardWebPages, linkBounds, linkSize, paperLength, shapeSize} from './board-web.mjs';
import {BoardRegions, regionBounds} from './board-regions.mjs';
import {bodyPose, bodyToWorld, markOwners, worldToBody} from './board-bodies.mjs';
import {writingFonts, prepareWriting, paintWriting, renderWriting, positionWritingInput} from './board-writing.mjs';
import './board-replay.mjs';
import {boardDictation,transcribeBoardNote} from './board-dictation.mjs';

const records = new Map();
let boardViewCount = 0;
const firstReplayKey = r => 'loom-board-played:' + r.chat + '/' + r.id;
function hasPlayed(r) {
  if (!r.replaySeen) {
    try { r.replaySeen = localStorage.getItem(firstReplayKey(r)) === '1'; } catch {}
  }
  return Boolean(r.replaySeen);
}
function needsFirstReplay(r) {
  return r.replayId && !r.autoReplayFailed && !hasPlayed(r);
}
function rememberReplay(r) {
  r.replaySeen = true;
  try { localStorage.setItem(firstReplayKey(r), '1'); } catch {}
}
async function loadReplay(r) {
  const id = r.replayId;
  const pending = r.replaySnapshot ??= r.api(r.url + '?replay=' + id);
  try {
    const snapshot = await pending;
    if (r.replayId === id) return {...snapshot, replayId: id};
  } catch (error) {
    if (r.replayId === id) {
      if (r.replaySnapshot === pending) r.replaySnapshot = null;
      throw error;
    }
  }
  return loadReplay(r);
}
// Keep first-visible order even when the board documents or 3D frames load out of order.
const visibleBoards = new Set();
const canAutoPlay = view => view.autoReplayEnabled && view.inView && !view.drag && !view.replay &&
  !view.spatialApi?.editing && !view.dictation?.working && view.noteForm.hidden && !view.matches(':focus-within');
function nextAutoReplay() {
  // Manual starts bypass this check. A pause or scrolling away does not end a replay.
  if (document.hidden || document.querySelector('loom-chat-board:is([data-replaying], [data-loading-replay])')) return;
  for (const view of visibleBoards) {
    const r = view.record;
    if (!canAutoPlay(view)) continue;
    if (!r.doc && r.loading && !r.error) return;
    if (!needsFirstReplay(r)) continue;
    if (view.spatialLoading) return;
    if (!r.doc?.spatial || view.spatialApi) return r;
  }
}
let autoplayScheduled = false;
function scheduleAutoReplay() {
  if (autoplayScheduled) return;
  autoplayScheduled = true;
  queueMicrotask(playNextBoard);
}
async function playNextBoard() {
  autoplayScheduled = false;
  const r = nextAutoReplay();
  const busy = !document.hidden && (r || document.querySelector('loom-chat-board[data-replaying]'));
  for (const view of visibleBoards) {
    view.toggleAttribute('data-replay-queued', Boolean(busy && view.autoReplayEnabled &&
      view.record !== r && needsFirstReplay(view.record)));
  }
  if (!r || r.autoReplayPending) return;
  r.autoReplayPending = true;
  try {
    const snapshot = await loadReplay(r);
    if (nextAutoReplay() !== r) return;
    const visible = [...r.views].filter(view => canAutoPlay(view) && (!r.doc?.spatial || view.spatialApi));
    // A board may appear twice in the conversation. Only its first visible copy narrates.
    visible.forEach((view, index) => view.playSnapshot(snapshot, false, index === 0));
    // A historical 3D snapshot may no longer have a compatible player in the latest view.
    if (!r.replaySeen) r.autoReplayFailed = true;
  } catch {
    r.autoReplayFailed = true;
  } finally {
    r.autoReplayPending = false;
    scheduleAutoReplay();
    for (const view of r.views) view.draw();
  }
}
const firstViewObserver = new IntersectionObserver(entries => {
  for (const {target, intersectionRatio} of entries) {
    target.inView = target.isConnected && intersectionRatio >= 0.1;
    if (target.inView) visibleBoards.add(target);
    else {
      visibleBoards.delete(target);
      target.removeAttribute('data-replay-queued');
    }
  }
  for (const {target} of entries) {
    target.syncSpatial();
    if (target.inView && !target.surface.childElementCount) target.draw();
  }
  scheduleAutoReplay();
}, {threshold: 0.1});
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
    const ref = refs.find((ref) => ref.id === board.id);
    for (const view of board.views) {
      if (!ref || view.mode === 'select') view.selected = ref?.selected ?? null;
      view.update();
    }
  }
  window.dispatchEvent(new CustomEvent('loom-board-selection', {detail: chat}));
}
export function removeReference(chat, id, objectId) {
  const refs = draftReferences(chat).flatMap((ref) => {
    if (ref.id !== id) return [ref];
    if (objectId == null) return [];
    const ids = selectionIds(ref).filter((key) => key !== objectId);
    return ids.length ? [reference(id, ref.revision, ids)] : [];
  });
  storeReferences(chat, refs);
}
function notify(r) {
  for (const view of r.views) view.update();
  const refs = draftReferences(r.chat), index = refs.findIndex((ref) => ref.id === r.id);
  if (index < 0 || !r.doc || !r.revision) return;
  const keys = new Set([...r.doc.marks, ...r.doc.geometry.nodes].map((n) => n.id));
  const ids = selectionIds(refs[index]).filter((id) => keys.has(id));
  refs[index] = reference(r.id, r.revision, ids);
  storeReferences(r.chat, refs);
}
async function refresh(r) {
  // A standalone pan changes only the viewport. A returned document can arrive mid-drag.
  const editing = () => [...r.views].some(v => (v.drag && !(r.standalone && v.drag.action === 'pan')) ||
    !v.noteForm.hidden || v.spatialApi?.editing || v.webPages?.pasting);
  if (r.loading || r.dirty || r.saving || editing()) return;
  r.loading = true;
  let changed = false;
  try {
    const latest = await r.api(r.url + '?id=' + r.id);
    if (!r.dirty && !r.saving && !editing() && latest.revision >= r.revision) {
      changed = latest.revision > r.revision || latest.replayId !== r.replayId || Boolean(r.error);
      if (latest.replayId !== r.replayId) {
        r.replayId = latest.replayId;
        r.replaySnapshot = null;
        r.autoReplayFailed = false;
      }
      if (latest.revision > r.revision) {
        r.undo.length = 0;
        r.doc = latest.document;
        r.revision = latest.revision;
      }
      r.error = '';
    }
  } catch (error) {
    changed = r.error !== error.message;
    r.error = error.message;
  } finally {
    r.loading = false;
    if (changed) notify(r);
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
      if (doc.spatial && result.replayId !== r.replayId) {
        r.replayId = result.replayId;
        r.replaySnapshot = null;
        r.autoReplayFailed = false;
      }
      if (result.revision > r.revision) {
        r.revision = result.revision;
        if (!r.standalone)
          window.dispatchEvent(new CustomEvent('loom-board-change', {detail: {chat: r.chat, id: r.id, revision: r.revision}}));
      }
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
export async function messageReference(chat,onlyId) {
  for (const board of records.values()) {
    if (board.chat !== chat || (onlyId && board.id!==onlyId)) continue;
    for (const view of board.views) {
      view.finishText(true);
      view.spatialApi?.finishEdits();
    }
    if ([...board.views].some((view) => view.drag?.moved && view.drag.action !== 'pan'))
      throw new Error('请先完成正在进行的画板操作。');
    if (board.dirty || board.saving) await flush(board);
    if (onlyId) {
      if (!board.doc || board.error || !board.revision) throw new Error(board.error || '请等画板载入完成。');
      const ref=draftReferences(chat).find(item=>item.id===onlyId);
      return reference(onlyId,board.revision,selectionIds(ref));
    }
  }
  if (onlyId) throw new Error('请重新打开画板。');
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
const geometryGroups = [
  ['几何作图', ['point', 'segment', 'line', 'midpoint', 'circle', 'arc', 'extension', 'intersection',
    'perpendicular', 'foot', 'parallel']],
  ['变换', ['rotation', 'translation', 'reflection', 'dilation']],
  ['测量与标记', ['length', 'angle', 'ratio', 'rightAngle', 'equalAngles', 'ticks', 'arrows']],
];
const geometryTools = new Set(geometryGroups.flatMap(([, keys]) => keys));
const defaultTool = 'hand';
const tools = {
  hand: '手形',
  select: '选择',
  ...shapes,
  connector: '箭头',
  point: '点',
  segment: '线段',
  line: '直线',
  midpoint: '中点',
  circle: '圆', arc: '圆弧', extension: '延长线段',
  perpendicular: '垂线',
  foot: '作垂足',
  parallel: '平行线',
  intersection: '交点',
  rotation: '旋转', translation: '平移', reflection: '轴对称', dilation: '位似',
  length: '长度', equalAngles: '标等角', angle: '量角', ratio: '长度比', ticks: '等长刻痕', arrows: '平行箭头', rightAngle: '直角标记',
  text: '文字',
  stroke: '画笔',
};
const toolIcons = {
  hand: 'hand', select: 'mouse-pointer-2', rectangle: 'rectangle-horizontal', ellipse: 'ellipse', diamond: 'diamond',
  connector: 'move-up-right', point: 'dot', segment: 'segment', line: 'move-diagonal',
  midpoint: 'git-commit-horizontal', circle: 'circle', extension: 'move-up-right', perpendicular: 'perpendicular', foot: 'foot',
  parallel: 'equal', intersection: 'intersection', text: 'type', stroke: 'pen-line',
};
Object.assign(toolIcons, {
  arc: 'arc', rotation: 'rotate-ccw', translation: 'move-up-right', reflection: 'reflection', dilation: 'maximize-2',
  length: 'length', equalAngles: 'equalAngles', angle: 'angle', ratio: 'ratio', ticks: 'ticks', arrows: 'arrows', rightAngle: 'rightAngle',
});
const constructionSymbols = {
  arc: 'M4 18a10 10 0 0 1 16-10',
  reflection: 'M12 2v20 M3 16l5-9v9z M21 16l-5-9v9z',
  length: 'M3 15h18 M3 11v8 M21 11v8',
  equalAngles: 'M2 18h9L7 8 M5 18a5 5 0 0 1 4-4 M13 18h9L18 8 M16 18a5 5 0 0 1 4-4',
  angle: 'M21 19H3L17 4 M10 19a7 7 0 0 0-2-5',
  ratio: 'M3 7h10 M3 17h18 M3 5v4 M13 5v4 M3 15v4 M21 15v4',
  ticks: 'M2 16 22 8 M9 9l3 8 M13 7l3 8',
  arrows: 'M2 16 22 8 M8 8l6 3-3 6',
  rightAngle: 'M3 3v17h18 M3 13h7v7',
  link: 'M9 15l6-6 M11 7l2-2a4 4 0 0 1 6 6l-2 2 M13 17l-2 2a4 4 0 0 1-6-6l2-2',
  segment: 'M5 19 19 5 M3 17l4 4 M17 3l4 4',
  perpendicular: 'M3 19h18 M9 19V3 M9 14h5v5',
  foot: 'M3 18h18 M10 15V3 M10 13h5v5 M12 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  intersection: 'M4 4l6 6m4 4 6 6 M20 4l-6 6m-4 4-6 6 M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
};
function buttonIcon(name) {
  if (!constructionSymbols[name]) return LoomIcons.create(name);
  const icon = svg('svg', {class: 'ui-icon', viewBox: '0 0 24 24', 'aria-hidden': true});
  icon.append(svg('path', {d: constructionSymbols[name]}));
  return icon;
}
function iconButton(label, icon, action, hint) {
  const button = btn('', action);
  button.className = 'board-icon';
  button.setAttribute('aria-label', label);
  if (hint) button.setAttribute('aria-description', hint);
  button.append(buttonIcon(icon));
  return button;
}
export function syncZoomLock(button, locked, controls) {
  button.setAttribute('aria-pressed', String(locked));
  button.setAttribute('aria-description', locked ? '已锁定当前比例，再按一次解锁' : '防止滚轮或双指手势改变缩放比例');
  button.querySelector('use').setAttribute('href', locked ? '#lucide-lock' : '#lucide-lock-open');
  for (const control of controls) control.disabled = locked;
}
function controlGroup(label, cls) {
  const group = el('div', null, cls);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  return group;
}
const hints = {
  hand: '拖动平移画布，不移动对象',
  select: '从空白处拖动框选，拖动对象或选区可移动。Shift 点选可增减对象，Shift 框选可追加。中键或 Alt 拖动平移画面。触屏长按对象可增减选择，双指可平移或缩放。',
  ...Object.fromEntries(Object.keys(shapes).map((shape) => [shape, '点击放置图形，或拖出大小'])),
  connector: '依次点起点和终点，箭头会跟随节点',
  rotation: '先点原像，再点旋转中心。正角逆时针，负角顺时针',
  translation: '依次点原像、向量起点、向量终点',
  reflection: '先点原像，再点对称轴（直线或线段所在直线）',
  dilation: '先点原像，再点位似中心',
  length: '点一条线段', ratio: '依次点分子和分母对应的线段',
  equalAngles: '依次点第一个角的边上点、顶点、另一边上点，再用同样顺序选第二个角',
  angle: '依次点三个点，第二个点是顶点', rightAngle: '依次点三个点，成直角时显示方角',
  ticks: '点要标记的线段', arrows: '点要标记的线段',
  point: '点击空白处放点',
  segment: '依次点两个点',
  line: '依次点两个点',
  midpoint: '点一条线段或依次点两个点',
  circle: '先点圆心，再点圆上一点或用作半径的线段', arc: '先点圆心，再点起笔点；正角逆时针，负角顺时针',
  extension: '先点线段，再点要向外延长的端点',
  perpendicular: '先点一个点，再点一条线',
  foot: '先点出发点，再点底边或直线；落在边外时自动延长',
  parallel: '先点一个点，再点一条线',
  intersection: '依次点两条线、圆或圆弧；第二次点在所需交点附近',
  text: '点空白处连续添加文字块，点已有文字可编辑。Shift+Enter 换行，Enter 保存当前块，Esc 退出文字工具',
  stroke: '按住并拖动画线',
};
const markId = () =>
  'm' +
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
const pixels = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Use the same visible geometry for the marquee and the persistent selection frame.
function objectBounds(object) {
  const content = object.querySelector('.diagram-paper, .diagram-hit, .hit + *') ?? object;
  return content.getBoundingClientRect();
}

// Always translate from the pointer-down document, including the final pointerup.
// A wire or a constructed object follows its anchors, never a second translation.
function selectionMover(original, preview, ids) {
  const selected = new Set(ids), points = [], marks = [];
  original.geometry.nodes.forEach((node, i) => {
    if (node.type === 'point' && selected.has(node.id)) points.push([node, preview.geometry.nodes[i]]);
  });
  const owners = markOwners(original.bodies);
  const values = owners.size && new Geometry().load(original.geometry).evaluate();
  original.marks.forEach((mark, i) => {
    if (!selected.has(mark.id) || mark.type === 'connector') return;
    const body = owners.get(mark.id);
    marks.push({mark, target: preview.marks[i], body, pose: body && bodyPose(body, values)});
  });
  if (!points.length && !marks.length) return null;
  return (dx, dy) => {
    for (const [node, target] of points) {
      target.x = node.x + dx;
      target.y = node.y + dy;
    }
    const moved = values && points.length ? new Geometry().load(preview.geometry).evaluate() : values;
    for (const {mark, target, body, pose} of marks) {
      // Decals are stored in their body's local frame. Its origin or axis may also be selected.
      const after = pose && bodyPose(body, moved);
      const translate = ([x, y]) => {
        if (!after) return [x + dx, y + dy];
        const [wx, wy] = bodyToWorld(pose, [x, y]);
        return worldToBody(after, [wx + dx, wy + dy]);
      };
      if (mark.type === 'stroke') target.points = mark.points.map(translate);
      else [target.x, target.y] = translate([mark.x, mark.y]);
    }
  };
}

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

class ChatBoard extends BoardScene {
  get autoReplayEnabled() {
    return document.documentElement.dataset.boardAutoReplay === 'true' && !this.hasAttribute('data-manual-replay');
  }
  connectedCallback() {
    if (this.record) {
      this.webPages?.connect();
      this.regions?.connect();
      this.dictation?.connect();
      this.record.views.add(this);
      this.phoneLayout.addEventListener('change', this.syncLayout);
      this.syncLayout();
      this.observer.observe(this.surface);
      firstViewObserver.observe(this);
      refresh(this.record);
    }
  }
  disconnectedCallback() {
    this.setFullscreen(null);
    this.webPages?.disconnect();
    this.regions?.disconnect();
    this.dictation?.disconnect();
    if (this.noteForm) this.finishText(true);
    this.setPaletteOpen(false);
    this.stopReplay();
    this.releaseSpatial();
    this.phoneLayout?.removeEventListener('change', this.syncLayout);
    this.observer?.disconnect();
    firstViewObserver.unobserve(this);
    this.inView = false;
    this.removeAttribute('data-replay-queued');
    if (visibleBoards.delete(this)) scheduleAutoReplay();
    this.record?.views.delete(this);
    this.cancelDrag();
  }
  cancelDrag() {
    this.drag = null;
    this.surface?.removeAttribute('data-panning');
    if (this.record?.preview === this) {
      this.record.preview = null;
      for (const view of this.record.views) view.draw();
    }
  }
  setMaximized(expanded) {
    this.toggleAttribute('data-maximized', expanded);
    this.maxButton.replaceChildren(buttonIcon(expanded ? 'minimize-2' : 'maximize-2'));
    this.maxButton.setAttribute('aria-label', expanded ? '还原画板窗口' : '铺满画板区');
  }
  async enterFullscreen() {
    if (this.requestingFullscreen) return;
    if (this.requestFullscreen && document.fullscreenEnabled !== false) {
      this.requestingFullscreen = true;
      try {
        await this.requestFullscreen({navigationUI: 'hide'});
      } catch {
        // Embedded browsers can reject or ignore the request. Check the actual state below.
      } finally {
        this.requestingFullscreen = false;
      }
    }
    if (!this.isConnected) return;
    if (document.fullscreenElement === this) return this.setFullscreen('native');
    if (document.fullscreenElement) return;
    // The top layer escapes the overview's pan/zoom without moving the live
    // editor (moving it would reload a spatial board's iframe).
    if (this.showPopover) {
      this.popover = 'manual';
      try { this.showPopover(); } catch { this.removeAttribute('popover'); }
    }
    this.setFullscreen('page');
  }
  async exitBoardFullscreen() {
    if (document.fullscreenElement === this) await document.exitFullscreen();
    else this.setFullscreen(null);
  }
  setFullscreen(kind) {
    if ((this.dataset.fullscreen ?? null) === kind) return;
    const expanded = Boolean(kind);
    this.fullButton.replaceChildren(buttonIcon(expanded ? this.fullIcons.exit : this.fullIcons.enter));
    this.fullButton.setAttribute('aria-label', expanded ? '退出全屏' : '全屏');
    if (!expanded) {
      this.fullscreenEvents.abort();
      this.removeAttribute('popover');
      delete this.dataset.fullscreen;
      this.screenFrame.removeAttribute('data-turned');
      this.dispatchEvent(new Event('board-fullscreen-change'));
      if (this.orientationLock) {
        this.orientationLock = false;
        // A system exit may already have released the lock or detached the document.
        try { screen.orientation.unlock(); } catch {}
      }
      return;
    }
    this.dataset.fullscreen = kind;
    this.dispatchEvent(new Event('board-fullscreen-change'));
    this.fullscreenEvents = new AbortController();
    const {signal} = this.fullscreenEvents;
    if (kind === 'page') {
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) this.setFullscreen(null);
      }, {signal});
      for (const type of ['pagehide', 'hashchange'])
        window.addEventListener(type, () => this.setFullscreen(null), {signal});
    }
    if (!matchMedia('(any-pointer: coarse) and (max-width: 52rem), (any-pointer: coarse) and (max-height: 32rem)').matches) return;
    // Turn the whole editor immediately while portrait. A successful lock
    // or a physical rotation gives us a wide viewport and removes the turn.
    const portrait = matchMedia('(orientation: portrait)');
    const update = () => this.screenFrame.toggleAttribute('data-turned', portrait.matches);
    portrait.addEventListener('change', update, {signal});
    update();
    if (screen.orientation?.lock && screen.orientation.unlock) this.lockLandscape(signal);
  }
  async lockLandscape(signal) {
    try {
      await screen.orientation.lock('landscape');
      if (signal.aborted) {
        if (!document.querySelector('loom-chat-board[data-fullscreen]')) screen.orientation.unlock();
      } else this.orientationLock = true;
    } catch {
      // The rotated layout already covers browsers without orientation control.
    }
  }
  init(r, phoneLayout, extraControls = [], dictation) {
    this.record = r;
    this.dictation = dictation;
    this.addEventListener('focusout', event => {
      if (!this.contains(event.relatedTarget)) scheduleAutoReplay();
    });
    this.phoneLayout = phoneLayout;
    this.selected = draftReferences(r.chat).find((ref) => ref.id === r.id)?.selected ?? null;
    this.mode = defaultTool;
    this.appearance = 'clean';
    this.parents = [];
    this.restoreView();
    const head = controlGroup('画板操作', 'board-head');
    this.editBtn = iconButton('作图', 'pencil-ruler', () =>
      this.setSpatialTools(!this.hasAttribute('data-spatial-tools')));
    this.editBtn.classList.add('board-spatial-edit');
    this.editBtn.setAttribute('aria-expanded', 'false');
    head.append(this.editBtn);
    if (r.standalone) {
      this.maxButton = iconButton('铺满画板区', 'maximize-2', () => this.setMaximized(!this.hasAttribute('data-maximized')));
      this.maxButton.classList.add('board-maximize');
      head.append(this.maxButton);
    }
    this.fullIcons = r.standalone ? {enter: 'fullscreen', exit: 'minimize'} : {enter: 'maximize-2', exit: 'minimize-2'};
    this.fullButton = iconButton('全屏', this.fullIcons.enter, () =>
      this.dataset.fullscreen ? this.exitBoardFullscreen() : this.enterFullscreen());
    this.addEventListener('fullscreenchange', event => {
      if (event.target === this) this.setFullscreen(document.fullscreenElement === this ? 'native' : null);
    });
    head.append(this.fullButton, ...extraControls);
    const dock = controlGroup('绘图工具', 'board-tools');
    this.toolDock = dock;
    this.palette = controlGroup('更多绘图工具', 'board-palette');
    this.palette.hidden = true;
    this.palette.id = 'board-palette-' + ++boardViewCount;
    this.moreButton = iconButton('更多工具', 'drafting-compass', () => this.setPaletteOpen(this.palette.hidden));
    this.moreButton.classList.add('board-more');
    this.moreButton.setAttribute('aria-controls', this.palette.id);
    this.moreButton.setAttribute('aria-expanded', 'false');
    this.moreButton.append(buttonIcon('chevron-up'));
    this.dismissPalette = event => {
      if (!this.palette.contains(event.target) && !this.moreButton.contains(event.target)) this.setPaletteOpen(false);
    };
    this.toolButtons = [];
    const touchKeyboard = matchMedia('(pointer: coarse)').matches;
    const touchHints = {
      hand: '单指滑动平移画布，双指捏合缩放',
      select: '从空白处单指滑动框选，拖动对象或选区可移动。长按对象可增减选择，双指可平移或缩放。',
      text: '点空白处连续添加文字块，点已有文字可编辑。回车换行，切换工具结束输入',
    };
    const addTool = (group, key) => {
      const button = iconButton(tools[key], toolIcons[key], () => {
        if (geometryTools.has(key)) this.showAuxiliary = true;
        this.setPaletteOpen(false);
        this.setMode(key);
        if (group !== dock) this.moreButton.focus({preventScroll: true});
      }, touchKeyboard ? touchHints[key] ?? hints[key] : hints[key]);
      button.dataset.tool = key;
      if (group !== dock) button.append(tools[key]);
      group.append(button);
      this.toolButtons.push(button);
    };
    for (const key of [defaultTool, 'select', 'stroke', 'text', 'rectangle', 'ellipse', 'diamond', 'connector']) addTool(dock, key);
    dock.append(this.moreButton);
    this.showAuxiliary = Boolean(r.standalone);
    this.auxiliaryToggle = iconButton('显示辅助对象', 'eye', () => {
      this.showAuxiliary = !this.showAuxiliary;
      this.update();
    });
    this.auxiliaryToggle.append('辅助对象');
    this.styles = controlGroup('画板样式', 'board-styles');
    for (const [id, label, icon] of [['clean', '规整样式', 'slash'], ['sketch', '手绘样式', 'line-squiggle']]) {
      const b = iconButton(label, icon, () => {
        this.setAppearance(id);
        this.setPaletteOpen(false);
        this.moreButton.focus({preventScroll: true});
      });
      b.dataset.appearance = id;
      b.append(label);
      this.styles.append(b);
    }
    this.palette.append(this.styles);
    for (const [name, keys] of geometryGroups) {
      const group = controlGroup(name, 'board-palette-group');
      group.append(el('span', name, 'board-palette-title'));
      for (const key of keys) addTool(group, key);
      this.palette.append(group);
    }
    this.palette.append(this.auxiliaryToggle);
    this.parameter = el('label', null, 'board-parameter');
    this.parameterName = el('span');
    this.parameterInput = el('input');
    this.parameterInput.type = 'number';
    this.parameterInput.step = 'any';
    this.parameter.append(this.parameterName, this.parameterInput);
    this.parameterInput.onchange = () => {
      if (this.mode !== 'select' || !this.parameterInput.value || !this.parameterInput.validity.valid) return;
      const doc = structuredClone(r.doc);
      const node = doc.geometry.nodes.find(n => n.id === this.selected);
      if (node && this.parameterKey) {
        const value = this.parameterInput.valueAsNumber;
        if (this.parameterKey === 'sweep' && (!value || Math.abs(value) >= 360)) {
          this.parameterInput.value = node.sweep;
          this.tip = '圆弧转角须大于 −360°、小于 360°，并且不等于 0°。';
          this.status();
          return;
        }
        node[this.parameterKey] = value;
        this.commit(doc, node.id);
      }
    };
    this.guideButton = iconButton('辅助对象', 'eye', () => {
      const doc = structuredClone(r.doc), node = doc.geometry.nodes.find(n => n.id === this.selected);
      if (!node) return;
      if (node.auxiliary) delete node.auxiliary;
      else node.auxiliary = true;
      this.commit(doc, node.id);
    });
    this.linkButton = iconButton('关联公式项', 'link', () => {
      const doc = structuredClone(r.doc);
      const term = doc.marks.find(m => m.id === this.termId);
      if (!term) return;
      if (this.termTargets.length) term.references = this.termTargets;
      else delete term.references;
      this.commit(doc, term.id);
    });
    this.labelBtn = iconButton('改名称', 'file-pen-line', () => {
      const object = r.doc?.marks.find(m => m.id === this.selected && m.type === 'shape') ??
        r.doc?.geometry.nodes.find(n => n.id === this.selected);
      if (object) this.editLabel(object);
    });
    this.tryWritingBtn = iconButton('试写', 'pen-line', () => this.tryWriting(), '按当前字体试写所选文字');
    this.editWritingBtn = iconButton('字体', 'type', () => {
      const mark = r.doc?.marks.find(m => m.id === this.selected);
      if (mark?.type === 'text' && !r.conflict) this.editNote(mark, true);
    }, '修改所选文字的书写字体');
    this.deleteBtn = iconButton('删除所选', 'trash-2', () => this.removeSelection(), 'Delete / Backspace');
    this.undoBtn = iconButton('撤销', 'rotate-ccw', () => this.undo(), 'Ctrl+Z / ⌘Z');
    this.undoBtn.setAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
    this.deleteBtn.setAttribute('aria-keyshortcuts', 'Delete Backspace');
    this.editActions = controlGroup('编辑操作', 'board-edit-actions');
    this.editActions.append(this.parameter, this.guideButton, this.linkButton, this.labelBtn,
      this.editWritingBtn, this.tryWritingBtn, this.undoBtn, this.deleteBtn);
    this.surface = svg('svg', {
      class: 'board-surface',
      role: 'group',
      'aria-label': '共享画板绘图区',
      tabindex: 0,
    });
    this.noteForm = el('div', null, 'board-text-editor');
    this.noteForm.hidden = true;
    this.labelInput = el('input');
    this.labelInput.autocomplete = 'off';
    this.labelInput.enterKeyHint = 'done';
    this.labelInput.setAttribute('aria-label', '对象名称');
    this.labelInput.setAttribute('aria-description', '回车或点击其他位置完成，Esc 取消。');
    this.blockInput = el('textarea');
    this.blockInput.rows = 1;
    this.blockInput.wrap = 'off';
    this.blockInput.autocomplete = 'off';
    this.blockInput.enterKeyHint = touchKeyboard ? 'enter' : 'done';
    this.blockInput.style.lineHeight = textLineHeight + 'px';
    this.noteInk = svg('svg', {class: 'board-text-ink', 'aria-hidden': 'true'});
    this.blockInput.onscroll = this.blockInput.onselectionchange = event => {
      if (!this.noteForm.hidden && this.noteInk.firstChild)
        positionWritingInput(this.noteInk, this.blockInput, textLineHeight, event.type !== 'scroll');
    };
    this.blockInput.setAttribute('aria-label', '画板文字');
    this.blockInput.setAttribute('aria-description', touchKeyboard ? '回车换行，点别处完成。' :
      'Shift+Enter 换行，Enter 或点击其他位置完成，Esc 取消。');
    const writingPicker = (name, choices) => {
      const picker = el('loom-select', null, 'settings-select');
      const select = el('select');
      select.setAttribute('aria-label', name);
      for (const [value, label] of choices) select.add(new Option(label, value));
      picker.append(select);
      return picker;
    };
    this.fontChoice = writingPicker('书写字体', [['', '普通文字'], ...Object.entries(writingFonts)]);
    this.writingDirection = writingPicker('书写方向', [['horizontal', '横写'], ['vertical', '竖写']]);
    this.fontChoice.onchange = this.writingDirection.onchange = () => {
      this.writingDirection.hidden = !this.fontChoice.value;
      this.positionText();
    };
    this.textTools = controlGroup('文字工具', 'board-text-tools');
    this.textTools.append(
      iconButton('保存文字', 'check', () => this.finishText(true, true)),
      iconButton('取消', 'x', () => this.finishText(false, true)),
    );
    this.noteForm.append(this.labelInput, this.blockInput, this.noteInk, this.textTools);
    this.noteForm.oninput = () => this.positionText();
    this.noteForm.onkeydown = e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Escape' && !(e.key === 'Enter' && e.target === this.noteInput)) return;
      e.stopPropagation();
      // Let the textarea handle line breaks, including native undo and selection replacement.
      if (e.key === 'Enter' && e.target === this.blockInput && (e.shiftKey || touchKeyboard)) return;
      e.preventDefault();
      this.finishText(e.key === 'Enter', true);
    };
    this.dismissText = e => {
      if (this.noteForm.contains(e.target)) return;
      // The font picker temporarily mounts its list outside the board.
      const list = e.target.closest('.field-options');
      if (list && [this.fontChoice, this.writingDirection].some(p => p.trigger?.getAttribute('aria-controls') === list.id)) return;
      this.finishText(true);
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
          r.undo.length = 0;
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

    const zoom = controlGroup('画布缩放', 'board-zoom');
    this.zoomValue = btn('100%', () => this.zoom(paperUnit / this.scale));
    this.zoomValue.className = 'board-zoom-value';
    this.zoomLock = iconButton('锁定画布缩放', 'lock-open', () => this.toggleZoomLock());
    zoom.append(
      iconButton('缩小画布', 'minus', () => this.zoom(0.8)),
      this.zoomValue,
      iconButton('放大画布', 'plus', () => this.zoom(1.25)),
      this.zoomLock,
      iconButton('适应画布', 'scan', () => {
        this.fit();
        this.draw();
        this.rememberView();
      }),
    );
    this.zoomControls = [...zoom.children].filter(button => button !== this.zoomLock);
    syncZoomLock(this.zoomLock, this.zoomLocked, this.zoomControls);
    foot.append(this.statusNode, this.retry);
    const commands = controlGroup('画板操作', 'board-commands');
    const controls = el('div', null, 'board-controls'), stage = el('div', null, 'board-stage');
    const items = el('div', null, 'board-command-items');
    // The spatial studio supplies its own drawing tools inside the frame.
    head.id = 'board-commands-' + boardViewCount;
    const toggle = iconButton('展开画板工具', 'chevron-down', () => {
      const collapsed = controls.toggleAttribute('data-collapsed');
      if (collapsed) this.setSpatialTools(false);
      this.syncReplayControls();
      const label = collapsed ? '展开画板工具' : '收起画板工具';
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-label', label);
      toggle.replaceChildren(buttonIcon(collapsed ? 'chevron-down' : 'chevron-up'), '工具');
      if (!collapsed && r.standalone) head.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
    });
    toggle.append('工具');
    toggle.classList.add('board-tools-toggle');
    toggle.setAttribute('aria-controls', head.id);
    toggle.setAttribute('aria-expanded', 'false');
    controls.setAttribute('data-collapsed', '');
    this.commandItems = items;
    this.replayButton = iconButton('回放绘制过程', 'play', () => this.startReplay());
    this.replayButton.classList.add('board-play', 'board-replay-open');
    items.append(zoom, head);
    // Standalone spatial boards retain their separate tools row below the studio.
    if (r.standalone) {
      const strip = el('div', null, 'board-studio-strip');
      strip.append(toggle);
      commands.append(strip);
    } else {
      if (dictation) items.append(dictation.trigger);
      items.append(toggle);
    }
    items.append(el('span', '等待自动播放', 'board-queue-label'), this.replayButton);
    commands.append(items, this.editActions);
    controls.append(commands, dock, this.palette);
    this.spatialSlot = el('div', null, 'board-spatial-viewport');
    this.spatialSlot.hidden = true;
    this.spatialImage = el('img');
    this.spatialImage.alt = ''; this.spatialImage.hidden = true;
    this.spatialSlot.append(this.spatialImage);
    const canvas = el('div', null, 'board-canvas');
    canvas.append(this.surface, this.spatialSlot, this.noteForm);
    if (r.standalone) {
      this.webPages = new BoardWebPages(this, markId);
      this.regions = new BoardRegions(this, iconButton);
    }
    stage.append(canvas, controls);
    this.screenFrame = el('div', null, 'board-screen');
    this.screenFrame.append(stage, foot);
    if (dictation) this.screenFrame.append(dictation.panel);
    this.replaceChildren(this.screenFrame);
    this.observer = new ResizeObserver(() => {
      if (r.doc && !this.fitted) this.fit();
      this.draw();
    });
    this.surface.onmousedown = e => {
      // Redrawing the SVG detaches the clicked object before a native dblclick can reach it.
      // Use the browser's click count, then wait for pointerup to rule out a drag.
      if (e.detail !== 2 || e.button !== 0 || e.shiftKey) return;
      const drag = this.drag;
      // The session history is accessible even during a pending board turn.
      if (this.viewOnly && !this.regions?.items.get(drag?.id)?.station) return;
      if (drag?.id && (this.regions?.items.has(drag.id) ||
          (!this.phoneLayout.matches && (drag.action === 'note' || drag.action === 'move-shape' || this.mode === 'hand'))))
        drag.doubleClick = true;
    };
    const touches = new Map();
    let pinch = null;
    this.syncLayout = () => {
      const compact = this.phoneLayout.matches;
      this.toggleAttribute('data-compact', compact);
      if (compact && !this.hasAttribute('data-spatial-inline')) {
        this.mode = defaultTool;
        this.parents = [];
        this.tip = '';
        this.cancelDrag();
        touches.clear();
        pinch = null;
        this.finishText(true);
        this.setPaletteOpen(false);
      }
      this.update();
    };
    const touchPair = () => {
      const [a, b] = touches.values();
      return {mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], distance: Math.max(1, pixels(a, b))};
    };
    this.surface.onpointerdown = (e) => {
      // Drag tools only preview until release. A second finger can safely take
      // over for navigation without committing a selection, stroke or shape.
      if (e.pointerType === 'touch' && (this.mode === 'select' || this.mode === 'hand' ||
          this.mode === 'stroke' || this.mode in shapes)) {
        touches.set(e.pointerId, this.location(e));
        if (touches.size >= 2) {
          this.cancelDrag();
          this.surface.setPointerCapture(e.pointerId);
          const {mid, distance} = touchPair();
          pinch = {anchor: this.world(mid), scale: this.scale, distance};
          this.draw();
          return;
        }
      }
      this.down(e);
      const gesture = this.drag;
      if (!gesture || gesture.pointer !== e.pointerId) return;
      gesture.extendSelection = e.shiftKey;
      if (e.pointerType === 'touch' && (this.mode === 'select' || (this.mode === 'hand' && this.regions?.items.has(gesture.id)))) {
        // Measure finger jitter in screen pixels, independent of the outer Boards zoom.
        gesture.touchStart = [e.clientX, e.clientY];
        if (gesture.id) window.setTimeout(() => {
          if (this.drag === gesture && !gesture.moved) gesture.extendSelection = true;
        }, 450);
      }
    };
    this.surface.onpointermove = (e) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, this.location(e));
      if (!pinch) {
        this.move(e);
        return;
      }
      if (touches.size < 2) return;
      const {mid, distance} = touchPair();
      if (!this.zoomLocked) this.scale = Math.max(1e-10, Math.min(1e8, (pinch.scale * distance) / pinch.distance));
      const p = this.world(mid);
      this.center = [this.center[0] + pinch.anchor[0] - p[0], this.center[1] + pinch.anchor[1] - p[1]];
      if (this.viewOnly) this.savedView = true;
      this.draw();
    };
    this.surface.onpointerup = (e) => {
      touches.delete(e.pointerId);
      if (pinch) {
        if (!touches.size) {this.rememberView(); pinch = null;}
        return;
      }
      this.up(e);
    };
    this.surface.onpointercancel = this.surface.onlostpointercapture = (e) => {
      touches.delete(e.pointerId);
      if (pinch && !touches.size) {this.rememberView(); pinch = null;}
      if (this.drag?.pointer === e.pointerId) {
        this.cancelDrag();
        this.draw();
      }
    };
    this.surface.oncontextmenu = (e) => {
      if (this.drag?.touchStart || (e.pointerType === 'touch' && this.drag?.id)) e.preventDefault();
    };
    this.surface.addEventListener(
      'wheel',
      (e) => {
        if (!this.viewOnly && !this.matches(':focus-within')) return;
        e.preventDefault();
        if (this.zoomLocked || this.drag?.action === 'marquee' || this.drag?.action === 'move-selection') return;
        this.zoom(Math.exp(-Math.sign(e.deltaY) * 0.15), this.location(e));
      },
      {passive: false},
    );
    this.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.regions?.active) {
        e.preventDefault();
        e.stopPropagation();
        this.regions.leave(true);
        return;
      }
      if (e.key === 'Escape' && !this.palette.hidden) {
        e.preventDefault();
        e.stopPropagation();
        this.setPaletteOpen(false);
        this.moreButton.focus({preventScroll: true});
        return;
      }
      if (this.replay) {
        if (e.key === 'Escape') {
          e.preventDefault();
          this.stopReplay();
        }
        return;
      }
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || !this.noteForm.hidden ||
          e.target.isContentEditable || e.target.closest('input, textarea, select')) return;
      if (e.key === 'Escape' && this.mode !== 'text' && this.hasAttribute('data-maximized') && !this.dataset.fullscreen && !this.drag) {
        e.preventDefault();
        this.setMaximized(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && r.standalone && !r.doc?.spatial) {
        // Even while a submission is pending, don't select text across the entire page.
        e.preventDefault();
        if (!this.viewOnly) this.selectAll();
        return;
      }
      if (this.viewOnly) return;
      if (e.key === 'Escape') {
        this.setMode(['marquee', 'move-selection'].includes(this.drag?.action) ? 'select' : defaultTool);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() !== 'z') return;
        e.preventDefault();
        this.undo();
      } else if (e.key === 'Enter' && !e.repeat && e.target === this.surface && this.selected && !this.drag &&
          !r.preview && !r.conflict && !r.doc?.spatial) {
        const ids = selectionIds(draftReferences(r.chat).find(ref => ref.id === r.id));
        const mark = ids.length === 1 && ids[0] === this.selected && r.doc?.marks.find(m => m.id === ids[0]);
        if (!mark || (!mark.region && mark.type !== 'text')) return;
        e.preventDefault();
        if (mark.region) this.regions.enter(mark.id);
        else this.resumeNote(mark);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.removeSelection();
      }
    });
    if (this.isConnected) this.connectedCallback();
    this.update();
  }
  setPaletteOpen(open) {
    if (!this.palette || open === !this.palette.hidden) return;
    this.palette.hidden = !open;
    this.moreButton.setAttribute('aria-expanded', String(open));
    for (const type of ['pointerdown', 'focusin']) {
      if (open) document.addEventListener(type, this.dismissPalette, true);
      else document.removeEventListener(type, this.dismissPalette, true);
    }
    if (open) this.palette.scrollTop = 0;
  }
  async startReplay() {
    const r = this.record;
    if (this.replay || !r.replayId || this.replayButton.disabled || this.dictation?.working) return;
    this.setAttribute('data-loading-replay', '');
    this.syncReplayControls();
    try {
      if (r.dirty || r.saving) await flush(r);
      const snapshot = await loadReplay(r);
      if (!this.isConnected || this.drag || this.replay || this.dictation?.working) return;
      this.playSnapshot(snapshot, true);
    } catch {
      this.tip = '回放加载失败，请再试一次。';
      this.status();
    } finally {
      this.removeAttribute('data-loading-replay');
      this.syncReplayControls();
      scheduleAutoReplay();
    }
  }
  releaseSpatial() {
    clearTimeout(this.spatialIdle); this.spatialIdle = null;
    this.spatialApi?.dispose();
    this.spatialFrame?.remove();
    this.spatialLoading = false;
    this.spatialFrame = this.spatialApi = this.spatialSource = null;
    if (this.spatialImage) this.spatialImage.hidden = !this.record.doc?.spatialPoster;
  }
  setSpatialTools(open) {
    this.toggleAttribute('data-spatial-tools',open);
    this.editBtn.setAttribute('aria-expanded',String(open));
    this.spatialApi?.setTools(open);
  }
  syncReplayControls() {
    const spatial = this.hasAttribute('data-spatial-inline');
    const unavailable = spatial && (!this.spatialApi || this.spatialApi.recording);
    if (spatial) this.editBtn.disabled = this.viewOnly || !this.spatialApi || Boolean(this.record.conflict);
    this.replayButton.hidden = !this.record.replayId;
    this.replayButton.disabled = this.viewOnly || this.hasAttribute('data-loading-replay') || unavailable;
  }
  syncSpatial() {
    if (!this.spatialSlot || this.replay) return;
    const r = this.record, doc = r.doc;
    const visible = Boolean(doc?.spatial);
    this.toggleAttribute('data-spatial-annotations', visible && Boolean(doc.marks.length || doc.geometry.nodes.length));
    const wasSpatial=this.hasAttribute('data-spatial-inline');
    this.toggleAttribute('data-spatial-inline', visible);
    if (visible) this.setPaletteOpen(false);
    if (wasSpatial && !visible) {
      this.setSpatialTools(false);this.editBtn.disabled=false;this.replayButton.disabled=false;
    }
    this.spatialSlot.hidden = !visible;
    if (!visible || !this.isConnected || !doc) { this.releaseSpatial(); return; }
    const active = this.inView && !document.hidden;
    const poster = doc.spatialPoster;
    this.spatialImage.hidden = !poster || Boolean(this.spatialApi);
    if (poster && this.spatialImage.getAttribute('src') !== poster) this.spatialImage.src = poster;
    if (!active) {
      this.spatialApi?.setActive(false);
      if (this.spatialFrame && !this.spatialIdle) {
        this.spatialIdle = setTimeout(() => {
          this.spatialIdle = null;
          if (!this.replay && !this.spatialApi?.editing && !this.inView) this.releaseSpatial();
        }, 30000);
      }
      return;
    }
    clearTimeout(this.spatialIdle); this.spatialIdle = null;
    if (this.spatialApi) {
      if (this.spatialSource !== doc.spatial && !this.spatialApi.editing) {
        if (!doc.spatial) { this.releaseSpatial(); this.syncSpatial(); return; }
        this.spatialApi.open(structuredClone(doc.spatial)); this.spatialSource = doc.spatial;
        this.spatialBaseline = JSON.stringify(this.spatialApi.project);
      }
      this.spatialApi.setActive(true);
      return;
    }
    if (this.spatialFrame) return;
    const frame = el('iframe');
    frame.className = 'board-spatial-frame';
    frame.title = doc.title + ' · 交互式三维画板';
    this.spatialLoading = true;
    frame.onload = () => {
      if (this.spatialFrame !== frame) return;
      this.spatialLoading = false;
      scheduleAutoReplay();
      const api = frame.contentWindow.loomSpatialStudio;
      if (!api) { this.tip = '此浏览器无法启动三维画板，请检查 WebGL 是否可用。'; this.status(); return; }
      const project = r.doc?.spatial;
      if (!project) { this.syncSpatial(); return; }
      api.open(structuredClone(project));
      this.spatialSource = project;
      this.spatialApi = api;
      this.spatialBaseline = JSON.stringify(api.project);
      api.onEdit(() => this.saveSpatial());
      api.onPlayback(() => this.syncReplayControls());
      api.setTools(this.hasAttribute('data-spatial-tools'));
      frame.setAttribute('data-ready', '');
      this.spatialImage.hidden = true;
      this.syncSpatial();
      this.syncReplayControls();
    };
    frame.src = '/spatial/index.html?view=board';
    this.spatialFrame = frame; this.spatialSlot.append(frame);
  }
  saveSpatial() {
    const r = this.record, api = this.spatialApi;
    const project = api?.project;
    if (this.viewOnly || !project || r.conflict) return;
    if (this.spatialSource !== r.doc.spatial) {
      this.tip = '这块画板已有其他修改，请先载入最新版。'; this.status(); return;
    }
    const serialized = JSON.stringify(project);
    if (serialized === this.spatialBaseline) return;
    const {poster} = api.save();
    // Keep the document independent of the live editor's mutable stroke buffers.
    const spatial = structuredClone(project);
    this.spatialSource = spatial;
    this.spatialBaseline = serialized;
    this.commit({...r.doc, spatial, spatialPoster:poster}, null);
  }
  playSnapshot(snapshot, focusControls, allowNarration = true) {
    if (this.tip === '回放加载失败，请再试一次。') this.tip = '';
    this.labelKey?.remove();
    if (snapshot.document.spatial) {
      if (!this.spatialApi || this.spatialApi.editing) return;
      this.setSpatialTools(false);
      this.spatialFrame.inert = true;
    }
    this.setPaletteOpen(false);
    this.replay = document.createElement('loom-board-replay');
    this.replay.toggleAttribute('data-automatic', !focusControls);
    this.toggleAttribute('data-replaying', true);
    this.surface.setAttribute('tabindex', '-1');
    this.surface.setAttribute('aria-label', snapshot.document.title + ' · 绘制过程回放');
    this.commandItems.append(this.replay);
    try {
      const record = this.record;
      const speechUrl = record.url + '?replay=' + snapshot.replayId + '&speech=';
      const startWithSound = allowNarration && document.documentElement.dataset.boardAutoReplay === 'true';
      this.replay.start(this.surface, snapshot, () => this.stopReplay(), focusControls, startWithSound,
        (index, signal) => record.api(speechUrl + index, {blob: true, signal}),
        snapshot.document.spatial ? this.spatialApi.beginReplay(snapshot.document.spatial) : null);
      rememberReplay(this.record);
    } catch (error) {
      this.stopReplay();
      throw error;
    }
  }
  stopReplay() {
    if (!this.replay) return;
    const restoreFocus = this.replay.contains(document.activeElement);
    this.replay.remove();
    if (this.spatialFrame) this.spatialFrame.inert = false;
    this.replay = null;
    this.removeAttribute('data-replaying');
    scheduleAutoReplay();
    this.surface.setAttribute('tabindex', '0');
    if (this.isConnected) {
      this.update();
      if (restoreFocus) (this.replayButton.checkVisibility() ? this.replayButton : this.spatialFrame ?? this.surface).focus({preventScroll: true});
      refresh(this.record);
    }
  }
  editLabel(object) {
    this.labelId = object.id;
    this.beginText(object.label, object.type === 'shape' ? 160 : 100, object.appearance);
  }
  resumeNote(mark, point) {
    this.editNote(mark);
    // Double-click resumes at the clicked character. Keyboard editing appends by default.
    const caret = point && document.caretPositionFromPoint?.(point.clientX, point.clientY);
    const offset = caret?.offsetNode === this.blockInput ? caret.offset : this.blockInput.value.length;
    this.blockInput.setSelectionRange(offset, offset);
  }
  editNote(mark, showFonts = false) {
    this.labelId = null;
    this.note = {...mark};
    this.appearance = mark.appearance ?? 'clean';
    const existing = this.record.doc.marks.some(m => m.id === mark.id);
    this.fontChoice.value = existing ? (mark.writing?.font ?? '') : (this.lastWritingFont ?? '');
    this.writingDirection.value = mark.writing?.direction ?? this.lastWritingDirection ?? 'horizontal';
    this.beginText(mark.text, 1000, this.appearance, showFonts);
  }
  inputWriting() {
    const font = this.fontChoice.value;
    return font ? {font, size: this.note.writing?.size ?? .55, direction: this.writingDirection.value} : null;
  }
  beginText(value, limit, appearance, showFonts = false) {
    this.noteInput = this.labelId ? this.labelInput : this.blockInput;
    this.labelInput.hidden = !this.labelId;
    this.blockInput.hidden = !!this.labelId;
    this.noteInput.value = value;
    this.noteInput.maxLength = limit;
    this.noteInput.classList.toggle('board-handwriting', appearance === 'sketch');
    this.textTools.hidden = !showFonts;
    this.noteForm.hidden = false;
    this.status();
    this.positionText();
    this.noteInput.focus({preventScroll: true});
    this.noteInput.select();
    for (const type of ['pointerdown', 'focusin']) document.addEventListener(type, this.dismissText, true);
  }
  positionText() {
    if (this.noteForm.hidden || !this.surface.clientWidth) return;
    const input = this.noteInput, width = this.surface.clientWidth, height = this.surface.clientHeight;
    const id = this.labelId ?? this.note.id;
    const object = [...this.surface.children].find(n => n.dataset.object === id);
    const original = this.labelId ? object?.querySelector('text') : object;
    const target = object?.querySelector('.diagram-paper') ?? original ?? object;
    const writing = !this.labelId && this.inputWriting();
    const vertical = writing?.direction === 'vertical';
    const zoom = this.labelId ? 1 : this.scale * (writing ? writing.size / textLineHeight : 1 / paperUnit);
    let left, top;
    if (!this.labelId) {
      // Both SVG text modes put their anchor at local (0,0), including on a moving body.
      const matrix = original?.getCTM();
      const [x,y] = matrix ? [matrix.e, matrix.f] : this.screen([this.note.x, this.note.y]);
      input.classList.toggle('writing-grid', !!writing);
      input.style.writingMode = vertical ? 'vertical-rl' : '';
      input.style.color = this.note.color ?? '';
      input.style.transform = 'scale(' + zoom + ')';
      input.style.maxWidth = width / zoom + 'px';
      const halfCell = textLineHeight * zoom / 2;
      left = writing ? (vertical ? x + halfCell - input.offsetWidth * zoom : x - halfCell) : x;
      top = y - (writing ? halfCell : textMetrics(getComputedStyle(input).font).baseline * zoom);
    } else if (target) {
      // Object labels are centred controls, independent of text-block zoom.
      const rect = target.getBoundingClientRect();
      const [cx, cy] = this.location({clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2});
      left = cx - input.offsetWidth / 2;
      top = cy - input.offsetHeight / 2;
    } else {
      left = (width - input.offsetWidth) / 2; top = (height - input.offsetHeight) / 2;
    }
    if (original) original.style.visibility = 'hidden';
    const visibleWidth = input.offsetWidth * zoom;
    const visibleLeft = Math.max(0, Math.min(left, width - visibleWidth));
    // A tall, scrollable block must leave both toolbars accessible, even when
    // the top controls wrap onto another row on a phone.
    let bottom = height, minTop = 0;
    if (!this.labelId && this.toolDock.offsetHeight) {
      const dock = this.toolDock, side = (width - dock.offsetWidth) / 2;
      const margins = height - dock.parentElement.clientHeight;
      const topBar = this.commandItems.parentElement.offsetHeight + margins;
      const limit = Math.max(1, Math.floor((dock.offsetTop - topBar) / zoom));
      input.style.maxHeight = limit + 'px';
      if (input.offsetHeight >= limit) minTop = topBar;
      if (minTop || (visibleLeft + visibleWidth > side && visibleLeft < width - side)) bottom = dock.offsetTop;
    } else input.style.maxHeight = height / zoom + 'px';
    const visibleTop = Math.max(0, Math.min(Math.max(minTop, top), bottom - input.offsetHeight * zoom));
    input.style.left = visibleLeft + 'px';
    input.style.top = visibleTop + 'px';
    this.noteInk.replaceChildren();
    if (writing) {
      // Preview the exact saved glyphs while the textarea handles keyboard, IME and selection.
      const mark = {...this.note, text: input.value, writing};
      const ink = renderWriting(mark, () => [0,0], textLineHeight / writing.size);
      if (mark.color) ink.style.setProperty('--board-color', mark.color);
      Object.assign(this.noteInk.style, {left: input.style.left, top: input.style.top,
        width: input.clientWidth * zoom + 'px', height: input.clientHeight * zoom + 'px'});
      this.noteInk.append(ink, svg('g'));
      positionWritingInput(this.noteInk, input, textLineHeight);
    }
    this.textPan = {x: visibleLeft - left, y: visibleTop - top, zoom};
    if (!this.textTools.hidden) this.textTools.classList.toggle('at-top', top + input.offsetHeight * zoom / 2 > height / 2);
  }
  finishText(save, focus = false) {
    if (this.noteForm.hidden) return;
    for (const type of ['pointerdown', 'focusin']) document.removeEventListener(type, this.dismissText, true);
    const id = this.labelId, text = id ? this.noteInput.value.trim() : this.noteInput.value;
    // Read before hiding the editor, which resets its native scroll offsets.
    const pan = this.textPan;
    const dx = pan ? pan.x - this.noteInput.scrollLeft * pan.zoom : 0;
    const dy = pan ? pan.y - this.noteInput.scrollTop * pan.zoom : 0;
    this.textPan = null;
    this.noteForm.hidden = true;
    this.noteInk.replaceChildren();
    this.labelId = null;
    // The document's capturing pointerdown saves this block before the same
    // press reaches the canvas to start or edit the next one.
    if (!save && this.mode === 'text') this.mode = defaultTool;
    if (focus) this.surface.focus({preventScroll: true});
    if (save && !this.record.conflict) {
      const doc = structuredClone(this.record.doc);
      if (id) {
        const obj = [...doc.geometry.nodes, ...doc.marks].find(n => n.id === id);
        if (obj && (text || obj.type === 'shape')) {
          obj.label = text;
          this.commit(doc, id);
        }
      } else if (text.trim()) {
        const mark = {...this.note, text};
        this.lastWritingFont = this.fontChoice.value;
        this.lastWritingDirection = this.writingDirection.value;
        if (this.lastWritingFont) mark.writing = this.inputWriting();
        else delete mark.writing;
        const at = doc.marks.findIndex(n => n.id === mark.id);
        // At the canvas edge, keep the saved block where it was being edited.
        // Pan this view only, preserving the original coordinates and other views.
        if ((dx || dy) && doc.marks[at]?.text !== text) {
          this.center = [this.center[0] - dx / this.scale, this.center[1] + dy / this.scale];
          this.rememberView();
        }
        if (at < 0) doc.marks.push(mark);
        else doc.marks[at] = mark;
        this.commit(doc, mark.id);
      }
    }
    this.note = null;
    this.update();
  }
  async tryWriting() {
    const id = this.selected;
    const mark = this.record.doc?.marks.find(m => m.id === id);
    if (!mark?.writing || this.replay) return;
    const token = this.writingPreview = {};
    let data;
    try { [data] = await prepareWriting(mark.writing.font); }
    catch { this.tip = '笔路暂时无法载入，请再点一次试写。'; this.status(); return; }
    if (this.writingPreview !== token || this.selected !== id || this.replay || !this.isConnected) return;
    const node = [...this.surface.children].find(n => n.dataset.object === id);
    if (!node?.writing) return;
    const start = performance.now(), duration = Math.min(120000, Math.max(1100, node.writing.count * 1150));
    const paint = now => {
      if (!node.isConnected || this.writingPreview !== token) return;
      const progress = Math.min(1, Math.max(0, (now - start) / duration));
      paintWriting(node, progress, data);
      if (progress < 1) requestAnimationFrame(paint);
    };
    paint(start);
  }
  setAppearance(value) {
    const r = this.record;
    if (!r.doc || r.conflict) return;
    this.appearance = value;
    if (!this.noteForm.hidden && !this.labelId && this.note) {
      this.note.appearance = value;
      this.noteInput.classList.toggle('board-handwriting', value === 'sketch');
    } else {
      const doc = structuredClone(r.doc), mark = doc.marks.find((m) => m.id === this.selected);
      if (mark && ['shape', 'connector', 'text'].includes(mark.type)) {
        mark.appearance = value;
        if (!this.noteForm.hidden && this.labelId === mark.id)
          this.noteInput.classList.toggle('board-handwriting', value === 'sketch');
        this.commit(doc, mark.id);
        return;
      }
    }
    this.status();
  }
  activate(id, {editing = false, extend = false} = {}) {
    const r = this.record;
    if (!r.revision) return;
    const refs = draftReferences(r.chat);
    const previous = refs.find((ref) => ref.id === r.id);
    const previousIds = selectionIds(previous);
    if (extend && previousIds.includes(id)) {
      removeReference(r.chat, r.id, id);
      return;
    }
    this.selected = id ?? null;
    const keepOthers = extend || (editing && (id === null || previousIds.includes(id)));
    const ids = keepOthers ? previousIds.filter((key) => key !== id) : [];
    if (id) ids.push(id);
    storeReferences(r.chat, [reference(r.id, r.revision, ids), ...(keepOthers ? refs.filter((ref) => ref.id !== r.id) : [])]);
  }
  setViewOnly(value) {
    if (Boolean(this.viewOnly) === value) return;
    this.viewOnly = value;
    // The spatial studio stores camera movements in the document itself.
    this.spatialSlot.inert = value;
    this.moreButton.disabled = value;
    for (const button of this.toolButtons) button.disabled = value && button.dataset.tool !== defaultTool;
    if (value) {
      this.setPaletteOpen(false);
      if (this.hasAttribute('data-spatial-tools')) this.setSpatialTools(false);
      // Keep the submitted references for a possible retry. Only switch the local tool.
      this.setMode(defaultTool);
    } else this.update();
  }
  setMode(key) {
    if (!this.viewOnly || !this.regions?.active?.talk) this.regions?.leave();
    if (this.viewOnly && key !== defaultTool) return;
    if (this.drag) {
      const pointer = this.drag.pointer;
      this.cancelDrag();
      if (this.surface.hasPointerCapture(pointer)) this.surface.releasePointerCapture(pointer);
    }
    this.mode = key;
    this.selected = key === 'select' ?
      draftReferences(this.record.chat).find(ref => ref.id === this.record.id)?.selected ?? null : null;
    this.parents = [];
    this.tip = geometryTools.has(key) ? hints[key] : '';
    this.update();
  }
  commit(doc, id, selection) {
    if (this.viewOnly) return;
    const r = this.record;
    if (JSON.stringify(doc) === JSON.stringify(r.doc)) {
      this.status();
      return;
    }
    const ref = draftReferences(r.chat).find(ref => ref.id === r.id);
    r.undo.push({doc: r.doc, selection: selectionIds(ref)});
    if (r.undo.length > 50) r.undo.shift();
    this.saveDocument(doc, id, selection);
  }
  saveDocument(doc, id, selection) {
    const r = this.record;
    r.doc = doc;
    r.dirty = true;
    this.tip = '';
    if (selection) {
      this.selected = selection.at(-1) ?? null;
      const others = draftReferences(r.chat).filter(ref => ref.id !== r.id);
      storeReferences(r.chat, [reference(r.id, r.revision, selection), ...others]);
    } else this.activate(id, {editing: true});
    notify(r);
    flush(r).catch(() => {});
  }
  undo() {
    const r = this.record;
    if (this.viewOnly || !r.undo.length || r.conflict || !this.noteForm.hidden || [...r.views].some(v => v.drag)) return;
    this.parents = [];
    const step = r.undo.pop();
    this.saveDocument(step.doc, null, step.selection);
    this.surface.focus({preventScroll: true});
  }
  removeSelection() {
    const r = this.record;
    if (this.viewOnly || !this.selected || r.conflict || !this.noteForm.hidden || [...r.views].some(v => v.drag)) return;
    const ids = new Set([this.selected]);
    if (this.mode === 'select') {
      const ref = draftReferences(r.chat).find(ref => ref.id === r.id);
      for (const id of selectionIds(ref)) ids.add(id);
    }
    const d = structuredClone(r.doc),
      g = new Geometry().load(d.geometry);
    for (const node of d.geometry.nodes) if (ids.has(node.id)) g.remove(node.id);
    d.geometry = g.snapshot();
    const surviving = new Set(d.geometry.nodes.map(node => node.id));
    if (d.guideRims) d.guideRims = d.guideRims.filter(id => surviving.has(id));
    if (d.bodies) d.bodies = d.bodies.filter(body => {
      if (!surviving.has(body.origin) || !surviving.has(body.axis)) {
        for (const id of body.marks) ids.add(id);
        return false;
      }
      body.marks = body.marks.filter(id => !ids.has(id));
      if (!surviving.has(body.rim)) delete body.rim;
      if (!body.rim || !surviving.has(body.noSlip?.track)) delete body.noSlip;
      return body.rim || body.marks.length;
    });
    for (const mark of d.marks) if (mark.references) {
      mark.references = mark.references.filter(id => surviving.has(id));
      if (!mark.references.length) delete mark.references;
    }
    d.marks = d.marks.filter(m => !ids.has(m.id) && !(m.type === 'connector' && (ids.has(m.from) || ids.has(m.to))));
    this.commit(d, null);
    this.surface.focus({preventScroll: true});
  }
  update() {
    const r = this.record;
    this.syncSpatial();
    this.syncReplayControls();
    if (this.inView) scheduleAutoReplay();
    if (r.doc && !this.replay) this.surface.setAttribute('aria-label', r.doc.title);
    this.status();
    if (r.doc && !this.fitted) this.fit();
    this.draw();
  }
  status() {
    const r = this.record;
    this.toggleAttribute('data-board-error', Boolean(r.error));
    this.statusNode.textContent = r.error || this.tip || '';
    this.statusNode.parentElement.hidden = !this.statusNode.textContent;
    this.retry.hidden = !r.error;
    this.retry.textContent = r.conflict ? '载入最新版' : '重试';

    this.deleteBtn.disabled = r.conflict || !this.noteForm.hidden;
    this.undoBtn.disabled = !r.undo.length || r.conflict || !this.noteForm.hidden;
    this.undoBtn.hidden = !r.undo.length;
    const object = r.doc?.geometry.nodes.find((n) => n.id === this.selected);
    const mark = r.doc?.marks.find((m) => m.id === this.selected);
    this.labelBtn.disabled =
      r.conflict || !(mark?.type === 'shape' || object);
    this.labelBtn.hidden = this.labelBtn.disabled;
    this.deleteBtn.hidden = !this.selected;
    this.regions?.status(mark);
    this.tryWritingBtn.hidden = !mark?.writing || !this.noteForm.hidden || r.conflict;
    this.editWritingBtn.hidden = mark?.type !== 'text' || !this.noteForm.hidden || r.conflict;
    if (this.noteForm.hidden || this.textTools.hidden) {
      this.fontChoice.remove();
      this.writingDirection.remove();
    } else if (this.fontChoice.parentNode !== this.textTools) {
      this.textTools.prepend(this.fontChoice, this.writingDirection);
    }
    this.writingDirection.hidden = !this.fontChoice.value;
    const editing = this.mode === 'select', type = editing ? object?.type : this.mode;
    const param = {arc: ['sweep', '圆弧转角（°）', 180], rotation: ['angle', '角度（°）', 60], dilation: ['factor', '位似比', 0.5],
      equalAngles: editing && ['count', '等角弧数', 1], ticks: ['count', '刻痕数', 1], arrows: ['count', '箭头数', 1]}[type];
    this.parameter.hidden = !param;
    if (param) {
      const [key, label, initial] = param;
      const binding = editing ? object.id + '/' + object[key] : this.mode;
      if (this.parameterBinding !== binding) this.parameterInput.value = editing ? object[key] : initial;
      this.parameterName.textContent = label;
      this.parameterInput.step = key === 'count' ? '1' : 'any';
      this.parameterInput.min = key === 'count' ? '1' : '';
      this.parameterInput.max = key === 'count' ? '3' : '';
      this.parameterInput.disabled = r.conflict;
      this.parameterBinding = binding;
      this.parameterKey = key;
    } else this.parameterBinding = this.parameterKey = null;
    this.guideButton.hidden = !editing || !object;
    this.guideButton.disabled = r.conflict;
    this.guideButton.setAttribute('aria-pressed', String(!!object?.auxiliary));
    const ids = selectionIds(draftReferences(r.chat).find(ref => ref.id === r.id));
    const terms = r.doc?.marks.filter(m => m.type === 'text' && ids.includes(m.id)) ?? [];
    this.termId = terms.length === 1 ? terms[0].id : null;
    this.termTargets = r.doc?.geometry.nodes.filter(n => ids.includes(n.id)).map(n => n.id) ?? [];
    this.linkButton.hidden = !editing || !this.termId || !(this.termTargets.length || terms[0].references?.length);
    this.linkButton.disabled = r.conflict || this.termTargets.length > 32;
    this.linkButton.setAttribute('aria-label', this.termTargets.length ? '关联公式项' : '解除关联');
    this.editActions.hidden = this.viewOnly || !!this.regions?.active ||
      [...this.editActions.children].every(control => control.hidden);
    this.auxiliaryToggle.hidden = !r.doc?.geometry.nodes.some(node => node.auxiliary);
    this.auxiliaryToggle.setAttribute('aria-pressed', String(this.showAuxiliary));
    for (const b of this.styles.children) {
      b.disabled = !r.doc || r.conflict;
      b.setAttribute('aria-pressed', String(b.dataset.appearance === this.appearance));
    }
    this.surface.dataset.mode = this.mode;
    for (const b of this.toolButtons) b.setAttribute('aria-pressed', String(b.dataset.tool === this.mode));
    const active = geometryTools.has(this.mode);
    if (this.moreButton.dataset.mode !== this.mode) {
      this.moreButton.dataset.mode = this.mode;
      this.moreButton.setAttribute('aria-pressed', String(active));
      if (active) this.moreButton.setAttribute('aria-description', '当前工具为' + tools[this.mode]);
      else this.moreButton.removeAttribute('aria-description');
      this.moreButton.firstChild.replaceWith(buttonIcon(active ? toolIcons[this.mode] : 'drafting-compass'));
    }
  }
  restoreView() {
    this.center = [0, 0];
    this.scale = paperUnit;
    this.zoomLocked = false;
    this.fitted = this.savedView = false;
    this.viewKey = 'loom-board-view:1:' + this.record.chat + '/' + this.record.id;
    try {
      const view = JSON.parse(localStorage.getItem(this.viewKey));
      if (!Array.isArray(view?.center) || view.center.length !== 2 ||
          !view.center.every(Number.isFinite) || !Number.isFinite(view.scale) ||
          view.scale < 1e-10 || view.scale > 1e8) return;
      this.center = view.center;
      this.scale = view.scale;
      this.zoomLocked = view.zoomLocked === true;
      this.fitted = this.savedView = true;
    } catch { /* Without a saved view, fit once when the surface has a size. */ }
  }
  rememberView() {
    if (!this.fitted || this.replay || !this.record.doc) return;
    this.savedView = true;
    try {
      localStorage.setItem(this.viewKey, JSON.stringify({center: this.center, scale: this.scale, zoomLocked: this.zoomLocked}));
    } catch { /* Retain the current view in memory when storage is unavailable. */ }
  }
  toggleZoomLock() {
    if (!this.fitted || !this.record.doc || this.replay || this.zoomLock.hasAttribute('aria-disabled')) return;
    const locked = !this.zoomLocked;
    // The same board can be open in a message and the gallery. They share one saved view.
    for (const view of this.record.views) {
      if (locked) {
        view.scale = this.scale;
        view.fitted = view.savedView = true;
      }
      view.setZoomLocked(locked);
    }
    this.rememberView();
    this.onZoomLockChange?.(locked);
  }
  setZoomLocked(locked) {
    this.zoomLocked = locked;
    syncZoomLock(this.zoomLock, locked, this.zoomControls);
    this.draw();
  }
  fit() {
    // A new locked board still needs its first view once the surface has a size.
    if (this.zoomLocked && this.fitted) return;
    // Reserve space above and below for the dock, point labels and selection handles.
    const inset = Math.min(this.surface.clientHeight / 3, this.moreButton.offsetHeight + 40);
    this.fitDocument(this.record.doc, undefined, undefined, Math.max(31, inset));
    if (this.zoomLocked) this.rememberView();
  }
  surfaceScreenMatrix() {
    const surface = this.surface;
    if (!this.screenFrame.hasAttribute('data-turned')) return surface.getScreenCTM();
    // WebKit can omit the parent's CSS quarter turn from getScreenCTM().
    // The SVG origin is now at the top right, with +x down and +y left.
    const {clientWidth: width, clientHeight: height} = surface;
    if (!width || !height) return surface.getScreenCTM();
    const rect = surface.getBoundingClientRect();
    return new DOMMatrix([0, rect.height / width, -rect.width / height, 0, rect.right, rect.top]);
  }
  location(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.surfaceScreenMatrix().inverse());
    return [p.x, p.y];
  }
  world([x, y]) {
    return [
      this.center[0] + (x - this.surface.clientWidth / 2) / this.scale,
      this.center[1] - (y - this.surface.clientHeight / 2) / this.scale,
    ];
  }
  zoom(f, at) {
    if (this.zoomLocked) return;
    const p = at && this.world(at);
    this.scale = Math.max(1e-10, Math.min(1e8, this.scale * f));
    if (p) {
      const q = this.world(at);
      this.center = [this.center[0] + p[0] - q[0], this.center[1] + p[1] - q[1]];
    }
    this.draw();
    this.rememberView();
  }
  draw() {
    if (this.replay || (this.hasAttribute('data-spatial-inline') && !this.hasAttribute('data-spatial-annotations'))) return;
    // Keep the first frame for an imminent replay. Waiting boards show their editable preview.
    if (this.autoReplayEnabled && !this.surface.childElementCount && needsFirstReplay(this.record) &&
        !this.matches(':focus-within') && (!this.inView || nextAutoReplay() === this.record)) return;
    const percent = Math.round((this.scale / paperUnit) * 100);
    const percentText = percent < 1 ? '<1%' : percent + '%';
    const zoomLabel = '当前缩放 ' + percentText + (this.zoomLocked ? '，已锁定' : '，恢复到 100%');
    if (this.zoomValue.getAttribute('aria-label') !== zoomLabel) {
      this.zoomValue.textContent = percentText;
      this.zoomValue.setAttribute('aria-label', zoomLabel);
    }
    const preview = this.record.preview?.drag;
    const doc = preview && preview.original === this.record.doc ? preview.doc : this.record.doc;
    if (!doc) return;
    const boardRef = draftReferences(this.record.chat).find((ref) => ref.id === this.record.id);
    this.toggleAttribute('data-board-selected', Boolean(boardRef));
    const selected = new Set(selectionIds(boardRef));
    const group = this.mode === 'select' && selected.size > 1;
    const linked = new Set(doc.marks.filter(m => selected.has(m.id)).flatMap(m => m.references ?? []));
    const isSelected = (id) => !group && (linked.has(id) ||
      (this.mode === 'select' && selected.has(id)) || id === this.selected || this.parents.includes(id));
    const resizeId = !group && !this.phoneLayout.matches && this.mode === 'select' ? this.selected : null;
    this.renderDocument(doc, isSelected, resizeId, this.showAuxiliary);
    this.regions?.draw(doc.marks);
    this.webPages?.draw(doc.marks, selected);
    this.layoutLabels();
    if (group) this.drawSelectionFrame(selected);
    this.positionText();
    if (this.drag?.box) this.surface.append(this.drag.box);
  }
  drawSelectionFrame(selected) {
    // Measure after labels and body transforms. The outer Boards canvas can also be zoomed.
    const matrix = this.surfaceScreenMatrix();
    if (!matrix || !this.surface.clientWidth) return;
    const members = [...this.surface.querySelectorAll('[data-object]')].filter(el => selected.has(el.dataset.object));
    if (!members.length) return;
    const rects = members.map(objectBounds);
    const inverse = matrix.inverse();
    const corner = (x, y) => new DOMPoint(x, y).matrixTransform(inverse);
    const a = corner(Math.min(...rects.map(r => r.left)), Math.min(...rects.map(r => r.top)));
    const b = corner(Math.max(...rects.map(r => r.right)), Math.max(...rects.map(r => r.bottom)));
    for (const el of members) el.classList.add('selected', 'group-member');
    // Behind the objects, so unselected objects and Shift-clicks remain accessible.
    const pad = 5;
    this.surface.prepend(svg('rect', {class: 'diagram-selection board-group-selection', 'aria-hidden': 'true',
      x: Math.min(a.x, b.x) - pad, y: Math.min(a.y, b.y) - pad,
      width: Math.abs(b.x - a.x) + 2 * pad, height: Math.abs(b.y - a.y) + 2 * pad}));
  }
  selectAll() {
    const r = this.record;
    if (!r.doc || !r.revision || r.conflict || [...r.views].some(v => v.drag)) return;
    // Use the whole document, including objects outside the current viewport.
    const ids = [...r.doc.geometry.nodes, ...r.doc.marks].map(object => object.id);
    if (!ids.length) return;
    this.setPaletteOpen(false);
    this.surface.focus({preventScroll: true});
    this.setMode('select');
    this.selectObjects(ids);
  }
  selectInBox(box, extend) {
    const bounds = box.getBoundingClientRect(), ids = [];
    for (const object of this.surface.querySelectorAll('[data-object]')) {
      const rect = objectBounds(object);
      if (rect.left >= bounds.left && rect.right <= bounds.right &&
          rect.top >= bounds.top && rect.bottom <= bounds.bottom) ids.push(object.dataset.object);
    }
    this.selectObjects(ids, extend);
  }
  selectObjects(ids, extend = false) {
    if (extend && !ids.length) return;
    const r = this.record;
    const previous = draftReferences(r.chat);
    const selected = extend ? [...new Set([...selectionIds(previous.find(ref => ref.id === r.id)), ...ids])] : ids;
    this.selected = selected.at(-1) ?? null;
    const refs = selected.length ? [reference(r.id, r.revision, selected)] : [];
    if (!selected.length || extend) refs.push(...previous.filter(ref => ref.id !== r.id));
    storeReferences(r.chat, refs);
  }
  down(e) {
    const r = this.record;
    if (!r.doc || this.drag || ![0, 1].includes(e.button) || !this.noteForm.hidden) return;
    this.surface.focus({preventScroll: true});
    const pt = this.location(e),
      [x, y] = this.world(pt),
      id = e.target.closest('[data-object]')?.dataset.object ?? null,
      m = r.doc.marks.find((mark) => mark.id === id);
    const panGesture = e.button === 1 || (this.mode === 'select' && (e.altKey || r.conflict || this.viewOnly));
    const ids = this.mode === 'select' && !panGesture && !this.viewOnly && !r.conflict
      ? selectionIds(draftReferences(r.chat).find(ref => ref.id === r.id)) : [];
    const group = ids.length > 1 && (ids.includes(id) || (!e.shiftKey && e.target.matches('.board-group-selection')));
    const hand = this.mode === 'hand';
    const marquee = this.mode === 'select' && !panGesture && !id && !group;
    if (hand || panGesture || marquee) {
      if (panGesture) e.preventDefault();
      this.drag = {
        action: marquee ? 'marquee' : 'pan',
        // Keep the text target for deliberate double clicks. A hand drag never selects or edits it.
        id: panGesture || (hand && m?.type !== 'text' && !m?.region) ? null : id,
        start: pt,
        origin: [...this.center],
        pointer: e.pointerId,
        doc: r.doc,
      };
      if (this.drag.action === 'pan') this.surface.setAttribute('data-panning', '');
      this.surface.setPointerCapture(e.pointerId);
      return;
    }
    if (r.preview) return;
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
      e.preventDefault();
      this.editNote(m?.type === 'text' ? m : {type: 'text', id: markId(), x, y, text: '', appearance: this.appearance});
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
      if (this.parents.length < parentCount(this.mode)) {
        if (this.mode === 'equalAngles') {
          const index = this.parents.length;
          this.tip = '请选择第' + (index < 3 ? '一' : '二') + '个角的' + ['边上点','顶点','另一边上点'][index % 3];
        } else this.tip = '已选 ' + this.parents.length + ' 个对象 · ' + hints[this.mode];
        this.update();
        return;
      }
      try {
        if (['line', 'segment', 'circle', 'intersection', 'midpoint'].includes(this.mode) &&
          this.parents[0] === this.parents[1]) throw Error();
        const options = this.mode === 'midpoint' && !g.nodes.some((n) => n.label === 'M') ? {label: 'M'} : {};
        if (this.parameterKey) {
          if (!this.parameterInput.value || !this.parameterInput.validity.valid) throw Error();
          options[this.parameterKey] = this.parameterInput.valueAsNumber;
        }
        if (this.mode === 'intersection') {
          const values = g.evaluate();
          const choices = intersections(...this.parents.map(id => values.get(id)));
          const distances = choices.map(p => p ? Math.hypot(p.x - x, p.y - y) : Infinity);
          if (!distances.some(Number.isFinite)) throw Error();
          options.branch = distances.indexOf(Math.min(...distances));
        }
        const type = this.mode === 'circle' && g.evaluate().get(id)?.segment ? 'compass' : this.mode;
        const p = g.add(type, this.parents, options);
        if (['extension','equalAngles'].includes(type) && !g.evaluate().get(p)) throw Error();
        d.geometry = g.snapshot();
        this.parents = [];
        this.commit(d, p);
      } catch (error) {
        this.parents = [];
        this.tip = this.mode === 'equalAngles' && error.message.startsWith('标等角')
          ? error.message : '对象组合无效。' + hints[this.mode];
        this.update();
      }
      return;
    }
    const stroke = this.mode === 'stroke';
    let action = 'pan';
    if (group) action = 'move-selection';
    else if (this.mode in shapes) {
      action = 'create-shape';
      d.marks.push({
        id: markId(),
        type: 'shape',
        shape: this.mode,
        x,
        y,
        width: paperLength(shapeSize.width),
        height: paperLength(shapeSize.height),
        label: '',
        appearance: this.appearance,
      });
    } else if (stroke) action = 'stroke';
    else if (n?.type === 'point') action = 'point';
    else if (m?.type === 'text') action = 'note';
    else if (['shape', 'web', 'image'].includes(m?.type)) action = e.target.closest('[data-resize]') ? 'resize' : 'move-shape';
    else if (m?.type === 'stroke') action = m.region && e.target.closest('[data-resize]') ? 'resize' : 'move-stroke';
    if (this.mode === 'select' && m && ['shape', 'connector', 'text'].includes(m.type)) {
      this.appearance = m.appearance ?? 'clean';
    }
    if (stroke) d.marks.push({id: markId(), type: 'stroke', points: [[x, y]]});
    const owner = d.bodies?.find(body => body.marks.includes(id));
    this.drag = {
      action,
      selection: group ? ids : null,
      translate: group ? selectionMover(r.doc, d, ids) : null,
      pose: !group && owner && bodyPose(owner,g.evaluate()),
      id,
      start: pt,
      origin: [...this.center],
      original: r.doc,
      doc: d,
      pointer: e.pointerId,
      moved: false,
    };
    if (action !== 'pan') r.preview = this;
    this.surface.setPointerCapture(e.pointerId);
    this.drawGesture();
  }
  drawGesture() {
    if (this.record.preview === this) {
      for (const view of this.record.views) view.draw();
    } else this.draw();
  }
  move(e) {
    const a = this.drag;
    if (!a || a.pointer !== e.pointerId) return;
    const pt = this.location(e),
      [x, y] = this.world(pt);
    if (!a.moved && (a.touchStart ? pixels([e.clientX, e.clientY], a.touchStart) < 6 : pixels(pt, a.start) < 2)) return;
    a.moved = true;
    if (a.action === 'marquee') {
      if (!a.box) {
        a.box = svg('rect', {class: 'board-marquee', 'aria-hidden': 'true'});
        this.surface.append(a.box);
      }
      a.box.setAttribute('x', Math.min(a.start[0], pt[0]));
      a.box.setAttribute('y', Math.min(a.start[1], pt[1]));
      a.box.setAttribute('width', Math.abs(pt[0] - a.start[0]));
      a.box.setAttribute('height', Math.abs(pt[1] - a.start[1]));
      return;
    }
    if (a.action === 'pan') {
      this.center = [
        a.origin[0] - (pt[0] - a.start[0]) / this.scale,
        a.origin[1] + (pt[1] - a.start[1]) / this.scale,
      ];
    } else if (a.action === 'move-selection') {
      if (!a.translate) {
        this.tip = '请同时选中连线两端的图形或几何图形的自由点。';
        this.status();
        return;
      }
      a.translate((pt[0] - a.start[0]) / this.scale, (a.start[1] - pt[1]) / this.scale);
    } else if (a.action === 'point') {
      const n = a.doc.geometry.nodes.find((n) => n.id === a.id);
      n.x = x;
      n.y = y;
    } else if (['create-shape', 'resize', 'move-shape', 'move-stroke', 'note'].includes(a.action)) {
      const [ox,oy] = this.world(a.start);
      const wx = x-ox, wy = y-oy;
      const dx = a.pose ? a.pose.c*wx + a.pose.s*wy : wx;
      const dy = a.pose ? a.pose.c*wy - a.pose.s*wx : wy;
      const original = a.original.marks.find((m) => m.id === a.id);
      if (a.action === 'create-shape') {
        Object.assign(a.doc.marks.at(-1), {
          x: (ox + x) / 2,
          y: (oy + y) / 2,
          width: Math.max(paperLength(20), Math.abs(dx)),
          height: Math.max(paperLength(16), Math.abs(dy)),
        });
      } else {
        const mark = a.doc.marks.find((m) => m.id === a.id);
        if (a.action === 'resize' && mark.region) {
          const {left,top,width,height} = regionBounds(original.points);
          const factor = Math.max(Math.min(1,paperLength(24)/Math.max(width,height)),
            1+(dx*width-dy*height)/(width**2+height**2));
          mark.points = original.points.map(([u,v]) => [left+(u-left)*factor,top+(v-top)*factor]);
        } else if (a.action === 'resize') {
          const web = mark.type === 'web';
          const bounds = web ? linkBounds(original) : original;
          const left = bounds.x - bounds.width / 2, top = bounds.y + bounds.height / 2;
          if (mark.type === 'image') {
            // Project the drag onto the diagonal, keeping the opposite corner fixed.
            const {width, height} = bounds;
            const min = Math.min(1, paperLength(24) / Math.max(width, height));
            const factor = Math.max(min, 1 + (dx * width - dy * height) / (width ** 2 + height ** 2));
            mark.width = width * factor;
            mark.height = height * factor;
          } else {
            mark.width = Math.max(Math.min(bounds.width, paperLength(web ? 144 : 20)), bounds.width + dx);
            mark.height = web ? mark.width * linkSize.height / linkSize.width :
              Math.max(Math.min(bounds.height, paperLength(16)), bounds.height - dy);
          }
          mark.x = left + mark.width / 2;
          mark.y = top - mark.height / 2;
        } else if (a.action === 'move-stroke')
          mark.points = original.points.map(([px, py]) => [px + dx, py + dy]);
        else {
          mark.x = original.x + dx;
          mark.y = original.y + dy;
        }
      }
    } else {
      const p = a.doc.marks.at(-1).points;
      if (p.length < 2000) p.push([x, y]);
    }
    this.drawGesture();
  }
  up(e) {
    const a = this.drag;
    if (!a || a.pointer !== e.pointerId) return;
    this.move(e);
    this.cancelDrag();
    if (a.action === 'pan' && a.moved) this.rememberView();
    if (a.action === 'marquee') {
      if (a.box && this.record.doc === a.doc) this.selectInBox(a.box, a.extendSelection);
      else if (!a.moved) {
        const {chat, id} = this.record;
        if (!draftReferences(chat).some(ref => ref.id === id)) this.activate(null, {extend: a.extendSelection});
        else if (!a.extendSelection) removeReference(chat, id);
      }
      this.update();
      return;
    }
    const changed = (a.moved || a.action === 'create-shape') && a.action !== 'pan';
    if (changed && this.record.doc !== a.original) {
      this.tip = '画板刚刚更新，请再试一次。';
      this.update();
    } else if (changed) {
      const created = a.action === 'create-shape';
      if (created) this.mode = defaultTool;
      this.commit(a.doc, created || a.action === 'stroke' ? a.doc.marks.at(-1).id : a.id, a.selection);
    } else {
      if (!a.moved && a.action === 'move-selection' && !a.id) removeReference(this.record.chat, this.record.id);
      if (!a.moved && a.id && this.mode === 'select') this.activate(a.id, {extend: a.extendSelection});
      this.update();
      if (a.link && !a.moved && !a.extendSelection && a.link.isConnected &&
          a.link.contains(document.elementFromPoint(e.clientX, e.clientY))) a.link.click();
      if (a.touchStart && !a.moved && this.regions?.items.has(a.id) && !a.extendSelection) {
        const prev = this.lastRegionTap;
        a.doubleClick = prev?.id === a.id && e.timeStamp-prev.time < 420 && pixels(a.touchStart,prev.pt) < 24;
        this.lastRegionTap = a.doubleClick ? null : {id:a.id, time:e.timeStamp, pt:a.touchStart};
      }
      if (a.doubleClick && !a.moved && !this.record.conflict && this.record.doc === (a.original ?? a.doc)) {
        const mark = this.record.doc.marks.find(m => m.id === a.id);
        if (mark.region) this.regions.enter(mark.id);
        else if (mark.type === 'text') this.resumeNote(mark, e);
        else if (mark.type === 'shape') this.editLabel(mark);
      }
    }
  }
}
customElements.define('loom-chat-board', ChatBoard);
// Share the drawing tools, with a selection scope separate from Chat.
export function mountBoardEditor(slot, session, id, api, url, extraControls, dictation, linkMetadata) {
  const scope = 'space:' + session + ':' + id;
  const key = scope + '/' + id;
  const cached = records.get(key);
  const r = cached ?? {chat:scope,id,url,standalone:true,revision:0,undo:[],views:new Set()};
  r.api = api;
  r.linkMetadata = linkMetadata;
  records.set(key,r);
  slot.setAttribute('data-manual-replay','');
  slot.setAttribute('data-standalone','');
  slot.init(r,window.matchMedia('not all'),extraControls,dictation);
  return {
    refresh: () => refresh(r),
    resetSelection() {
      if (slot.drag?.action !== 'pan' && !slot.regions?.active?.talk) slot.setMode(defaultTool);
      removeReference(scope,id);
    },
    async prepare() {
      if (slot.webPages.pasting) throw new Error('正在粘贴图片，请稍后再提交。');
      if (slot.replay || slot.drag) throw new Error('请先完成画板上的编辑。');
      const selection = await messageReference(scope);
      if (!r.doc || r.error || r.saving || r.dirty) throw new Error(r.error || '请等画板保存完成。');
      return {baseRevision:r.revision,selectedIds:selectionIds(selection)};
    },
    close() {
      slot.spatialApi?.finishEdits();
      slot.remove();
      if (!r.dirty && !r.saving && !r.views.size) records.delete(key);
    },
  };
}

export function mountBoard(
  slot,
  chat,
  id,
  api,
  chatPath,
  phoneLayout = window.matchMedia('(max-width: 52rem), (pointer: coarse) and (max-height: 32rem)'),
  extraControls,
  sendBoardNote,
) {
  const key = chat + '/' + id;
  if (!records.has(key))
    records.set(key, {chat, id, api, url: chatPath('boards', chat), revision: 0, undo: [], views: new Set()});
  const note=sendBoardNote && boardDictation('chat/'+key,{
    showSending:true,
    send:audio=>sendBoardNote(chat,id,signal=>transcribeBoardNote(api,audio,signal)),
    onBusy:working=>{if(!working) scheduleAutoReplay();},
  });
  slot.init(records.get(key), phoneLayout, extraControls,note);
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
window.addEventListener('loom-board-autoplay-changed', () => {
  for (const record of records.values()) for (const view of record.views) {
    if (!view.autoReplayEnabled && view.replay?.hasAttribute('data-automatic')) view.stopReplay();
    else view.update();
  }
});
document.addEventListener('visibilitychange', () => {
  for (const r of records.values()) {
    for (const view of r.views) view.syncSpatial();
    if (document.hidden) continue;
    for (const view of r.views) if (view.inView && !view.surface.childElementCount) view.draw();
  }
  scheduleAutoReplay();
});
setInterval(visibleRefresh, 15000);
