import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {Geometry} from '../web/vendor/chord-geometry.mjs';
import {bodyPose} from '../web/board-bodies.mjs';
import {boardWebURL, linkBounds, linkSize, paperLength, paperUnit, shapeSize} from '../web/board-web.mjs';
import {regionBounds} from '../web/board-regions.mjs';
import {trackIntervals, trackContact, validPace, footFrame, applyGeometryFrame} from '../web/board-tracks.mjs';
import {root} from './paths.mjs';
import {compileConstruction} from './board-construction.mjs';
import {reviewBoardCaptions, validateBoardCaptions} from './board-captions.mjs';
import {decide} from './jev.mjs';
import spatialFormat from '../web/spatial/project-format.js';

export class BoardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function fail(status, message) {
  throw new BoardError(status, message);
}
function check(ok, message) {
  if (!ok) fail(400, message);
}
const coordinate = (x) => Number.isFinite(x) && Math.abs(x) <= 1e12;

// Size errors can be corrected before publishing, including on a claimed board turn.
export class BoardSizeError extends BoardError {
  constructor(message) { super(400, message); }
}

function rejectCamera(input) {
  if (['zoom','zoomPercent','viewScale','scale'].some(key => Object.hasOwn(input, key)))
    throw new BoardSizeError('画板缩放只用于查看和定位。请移除倍率，按 100% 尺寸交回画板。');
}

function verifyLength(id, key, units, pixels) {
  const label = {width:'宽度', height:'高度', fontSize:'字号'}[key];
  const actual = Number.isFinite(units) ? units * paperUnit : NaN;
  if (Number.isFinite(actual) && Math.abs(actual - pixels) <= pixels * 1e-8) return;
  const measured = Number.isFinite(actual) ? Number(actual.toPrecision(10)) + ' 像素' : '无效值';
  throw new BoardSizeError(`${id} 在 100% 下的${label}应为 ${pixels} 像素（${paperLength(pixels)} 个画板单位），实际为 ${measured}。请修正尺寸后重新提交。`);
}

function paperBounds(mark) {
  if (mark.type === 'web') return linkBounds(mark);
  if (mark.type === 'text') return {fontSize: mark.writing?.size};
  if (mark.type !== 'stroke') return mark;
  const span = i => {
    const values = mark.points.map(p => p[i]);
    return Math.max(...values) - Math.min(...values);
  };
  return {width: span(0), height: span(1)};
}

function verifySize(mark, size) {
  const bounds = paperBounds(mark);
  for (const [key, pixels] of Object.entries(size)) {
    if (mark.type === 'web' && bounds !== mark) verifyLength(mark.id, key, mark[key], pixels);
    verifyLength(mark.id, key, bounds[key], pixels);
  }
}

// Backstop for a single direct size instruction even if the assistant forgets
// sizeAt100. Do not guess at quoted examples, comparisons, units or multiple
// targets. The caller supplies the original request, never text from the drawing.
function requestedSize(instruction) {
  if (typeof instruction !== 'string' || instruction.length > 200) return;
  const text = instruction.replace(/\s/g, '');
  const size = {};
  const rest = text.replace(/(宽度?|高度?|字号)(?:调整为|调整到|改成|改为|设为|调到|设置为|为|是|=|：|:)?(\d+(?:\.\d+)?)(?:像素|px)?/gi,
    (_, name, n) => {
      const key = {宽:'width',高:'height',字:'fontSize'}[name[0]];
      if (key in size) return _;
      size[key] = Number(n);
      return '';
    }).replace(/(\d+(?:\.\d+)?)(?:px|像素)?[×x*](\d+(?:\.\d+)?)(?:px|像素)?/i, (_, w, h) => {
      if (Object.keys(size).length) return _;
      Object.assign(size, {width:Number(w), height:Number(h)});
      return '';
    });
  const count = Object.keys(size).length;
  if (!count || (size.fontSize && count > 1) || Object.values(size).some(n => !Number.isFinite(n) || n <= 0)) return;
  if (rest.replace(/请|帮我|给我|在这里|选中|这个|这张|一个|一张|把|将|的|创建|新建|添加|插入|放入|放|画|设为|改为|改成|调整为|矩形|长方形|方框|图形|图片|链接|卡片|文字|椭圆|菱形|[、，,。]/g, '')) return;
  return size;
}

export function checkRequestedSize(document, instruction, previous, selected = []) {
  const size = requestedSize(instruction);
  if (!size || document.spatial) return;
  const before = new Map(previous?.marks.map(m => [m.id, m]));
  const targets = document.marks.filter(m => size.fontSize ? m.writing : ['shape','image','web','stroke'].includes(m.type));
  const changed = targets.filter(m => !isDeepStrictEqual(m, before.get(m.id)));
  const candidates = changed.length ? changed : targets.filter(m => selected?.includes(m.id));
  if (candidates.length === 1) verifySize(candidates[0], size);
}

// sizeAt100 belongs to this write only. Normalize once, then store ordinary
// board units so later hand resizing, undo and replay have no stale constraint.
function withPaperSize(mark) {
  rejectCamera(mark);
  const {id, type, sizeAt100: size} = mark;
  const defaults = type === 'shape' ? shapeSize : type === 'web' ? linkSize : undefined;
  if (size === undefined) {
    if (defaults && mark.width === undefined && mark.height === undefined)
      return {...mark, width: paperLength(defaults.width), height: paperLength(defaults.height)};
    return mark;
  }
  const keys = type === 'text' && mark.writing ? ['fontSize'] :
    ['shape','web','image','stroke'].includes(type) ? ['width','height'] : [];
  if (!size || typeof size !== 'object' || !Object.keys(size).length ||
      !Object.entries(size).every(([k,v]) => keys.includes(k) && Number.isFinite(v) && v > 0))
    throw new BoardSizeError(id + ' 的 sizeAt100 需要正数像素值。图形、图片、链接和笔迹使用 width 或 height，书写文字使用 fontSize。');
  if (type === 'stroke') return mark; // Measure only after validating all samples.
  if (type === 'text') {
    const writing = {...mark.writing};
    if (writing.size === undefined) writing.size = paperLength(size.fontSize);
    const result = {...mark, writing};
    verifySize(result, size);
    return result;
  }
  const result = {...mark};
  for (const key of ['width','height']) {
    if (result[key] !== undefined) continue;
    if (size[key] !== undefined) result[key] = paperLength(size[key]);
    else if (type === 'web') {
      const other = key === 'width' ? 'height' : 'width';
      result[key] = paperLength(size[other] * linkSize[key] / linkSize[other]);
    } else if (defaults) result[key] = paperLength(defaults[key]);
  }
  verifySize(result, size);
  return result;
}

function markColors(mark) {
  const colors = {};
  for (const key of ['color', 'fill']) {
    const value = mark[key];
    if (value === undefined) continue;
    check(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value), '请使用 #RRGGBB 格式的画板颜色。');
    check(key !== 'fill' || ['shape', 'stroke'].includes(mark.type), '只有图形和封闭笔迹支持填色。');
    colors[key] = value.toLowerCase();
  }
  return colors;
}

function bodiesOf(bodies, geometry, marks) {
  check(Array.isArray(bodies) && bodies.length <= geometry.nodes.length, '刚体列表无效。');
  const values = new Geometry().load(geometry).evaluate(), used = new Set();
  const decals = new Set(marks.filter(m => ['stroke','text'].includes(m.type)).map(m => m.id));
  return bodies.map(body => {
    const pose = body && bodyPose(body, values);
    check(pose, '刚体需要两个不同位置的点作为原点和材料方向点。');
    const {origin,axis,rim,noSlip} = body, members = body.marks ?? [];
    check(Array.isArray(members) && members.every(id => decals.has(id)), '附着标记需要引用已有的笔迹或文字。');
    check(rim !== undefined || members.length, '刚体需要指定轮缘或附着标记。');
    const result = {origin, axis, marks:[...members]};
    if (rim !== undefined) {
      const circle = values.get(rim);
      check(circle?.kind === 'circle' && circle.r > 0 &&
        Math.hypot(circle.x-pose.x, circle.y-pose.y) <= circle.r*1e-7, '轮缘必须是以刚体原点为圆心的圆。');
      result.rim = rim;
    }
    for (const id of [...members, ...(rim ? [rim] : [])]) {
      check(!used.has(id), '对象 '+id+' 只能属于一个刚体。');
      used.add(id);
    }
    if (noSlip !== undefined) {
      const track = values.get(noSlip?.track), side = noSlip?.side;
      check(rim && noSlip?.track !== rim && (side === 'line' ? track?.kind === 'line' && !track.segment && !track.ray :
        ['inside','outside'].includes(side) && track?.kind === 'circle' && track.r > 0), '无滑动滚动需要轮缘和固定的直线或圆轨道，并指定接触侧。');
      result.noSlip = {track:noSlip.track, side};
    }
    return result;
  });
}

export function documentOf(doc, creating, {standalone = false} = {}) {
  check(
    doc && typeof doc.title === 'string' && doc.title.trim() && doc.title.length <= 160,
    '画板标题无效。',
  );
  rejectCamera(doc);
  const sourceGeometry = creating && doc.geometry === undefined ? new Geometry().snapshot() : doc.geometry;
  check(Array.isArray(sourceGeometry?.nodes) && sourceGeometry.nodes.length <= 750, '几何对象过多或无效。');
  let geometry;
  try {
    geometry = new Geometry().load(sourceGeometry).snapshot();
  } catch (error) {
    if (/^(三点角|标等角)/.test(error.message)) fail(400, error.message);
    fail(400, '几何对象的类型、坐标或依赖关系有误。');
  }
  check(
    geometry.nodes.every(
      (n) => n.label.length <= 100 && (n.type !== 'point' || (coordinate(n.x) && coordinate(n.y))),
    ),
    '几何坐标或标签超出范围。',
  );
  check(Array.isArray(doc.marks) && doc.marks.length <= 500, '画板对象数量超出范围。');
  const ids = new Set();
  const marks = doc.marks.map((mark) => {
    check(
      mark && typeof mark.id === 'string' && /^m[a-zA-Z0-9_-]{1,64}$/.test(mark.id) && !ids.has(mark.id),
      '画板对象标识无效。',
    );
    ids.add(mark.id);
    mark = withPaperSize(mark);
    if (mark.region !== undefined) {
      check(standalone && doc.spatial === undefined && mark.type === 'stroke', '互动区域仅适用于独立二维画板上的笔迹。');
    }
    if (mark.type === 'image') {
      check(standalone && doc.spatial === undefined, '图片仅适用于独立二维画板。');
      const {id, asset, x, y, width, height} = mark;
      check(typeof asset === 'string' && /^[a-f0-9]{64}$/.test(asset), '画板图片标识无效。');
      check([x, y, width, height].every(coordinate) && width > 0 && height > 0, '图片的位置或大小无效。');
      return {id, type: 'image', asset, x, y, width, height};
    }
    if (mark.type === 'web') {
      check(standalone && doc.spatial === undefined, '网页仅适用于独立二维画板。');
      const url = boardWebURL(mark.url);
      check(url, '请使用不含登录信息的 HTTP 或 HTTPS 网址。');
      const {id, x, y, width, height} = mark;
      check([x, y, width, height].every(coordinate) && width > 0 && height > 0, '网页的位置或大小无效。');
      return {id, type: 'web', url: url.href, x, y, width, height};
    }
    const colors = markColors(mark);
    if (mark.type === 'shape' || mark.type === 'connector') {
      const appearance = mark.appearance ?? 'clean';
      check(appearance === 'clean' || appearance === 'sketch', '未知线条样式。');
      const base = {id: mark.id, type: mark.type, appearance, ...colors};
      if (mark.type === 'connector') return {...base, from: mark.from, to: mark.to};
      check(['rectangle', 'ellipse', 'diamond'].includes(mark.shape), '未知图形。');
      check(
        [mark.x, mark.y, mark.width, mark.height].every(coordinate) && mark.width > 0 && mark.height > 0,
        '图形的位置或大小无效。',
      );
      check(typeof mark.label === 'string' && mark.label.length <= 160, '节点名称过长或无效。');
      return {
        ...base,
        shape: mark.shape,
        x: mark.x,
        y: mark.y,
        width: mark.width,
        height: mark.height,
        label: mark.label,
      };
    }
    if (mark.type === 'text') {
      if (mark.references !== undefined)
        check(Array.isArray(mark.references) && mark.references.length <= 32 &&
          mark.references.every(id => geometry.nodes.some(node => node.id === id)), '公式项引用了未知的几何对象。');
      check(
        typeof mark.text === 'string' &&
          mark.text.trim() &&
          mark.text.length <= 1000 &&
          coordinate(mark.x) &&
          coordinate(mark.y),
        '文字批注无效。',
      );
      const appearance = mark.appearance ?? 'clean';
      check(appearance === 'clean' || appearance === 'sketch', '未知文字样式。');
      let writing;
      if (mark.writing !== undefined) {
        const {font, direction = 'horizontal', size = .55} = mark.writing ?? {};
        check(['liujianmaocao', 'mashanzheng'].includes(font), '未知书写字体。');
        check(['horizontal', 'vertical'].includes(direction) && Number.isFinite(size) && size >= .02 && size <= 50,
          '书写方向或字号无效。');
        writing = {font, size, direction};
      }
      return {
        id: mark.id,
        type: 'text',
        x: mark.x,
        y: mark.y,
        text: mark.text,
        ...(writing ? {writing} : {}),
        ...(mark.references?.length ? {references: [...new Set(mark.references)]} : {}),
        ...colors,
        ...(appearance === 'sketch' ? {appearance} : {}),
      };
    }
    check(
      mark.type === 'stroke' &&
        Array.isArray(mark.points) &&
        mark.points.length >= 2 &&
        mark.points.length <= 2000 &&
        mark.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(coordinate)),
      '笔迹坐标无效。',
    );
    check(!colors.fill || mark.points.length >= 3, '填色笔迹至少需要三个点。');
    if (mark.sizeAt100) verifySize(mark, mark.sizeAt100);
    const stroke = {id: mark.id, type: 'stroke', points: mark.points, ...colors};
    if (mark.region !== undefined) {
      check(regionBounds(mark.points), '请先画出一个具有面积的区域。');
      const {title, html, three} = mark.region ?? {};
      check(typeof title === 'string' && title.trim() && title.length <= 80 &&
        typeof html === 'string' && html.trim() && html.length <= 128000 && html.isWellFormed() &&
        (three === undefined || typeof three === 'boolean'), '互动区域的名称、网页内容或 Three.js 设置无效。');
      stroke.region = {title: title.trim(), html, ...(three ? {three} : {})};
    }
    return stroke;
  });
  const shapes = new Set(marks.filter((m) => m.type === 'shape').map((m) => m.id));
  for (const mark of marks)
    if (mark.type === 'connector')
      check(
        mark.from !== mark.to && shapes.has(mark.from) && shapes.has(mark.to),
        '连线两端需要指向画板上不同的节点。',
      );
  const result = {title: doc.title.trim(), geometry, marks};
  if (doc.bodies !== undefined) {
    check(!doc.spatial, '刚体标记用于二维画板。');
    result.bodies = bodiesOf(doc.bodies, geometry, marks);
    const attached = new Set(result.bodies.flatMap(body => body.marks));
    check(!marks.some(m => m.region && attached.has(m.id)), '互动区域不支持绑定几何刚体。');
  }
  if (doc.guideRims !== undefined) {
    const values = new Geometry().load(geometry).evaluate();
    const bound = new Set(result.bodies?.map(b => b.rim));
    check(Array.isArray(doc.guideRims) && doc.guideRims.every(id => values.get(id)?.kind === 'circle' && !bound.has(id)),
      '固定刻线方向的参考圆必须引用圆，且不能同时作为刚体轮缘。');
    result.guideRims = [...new Set(doc.guideRims)];
  }
  if (doc.spatial !== undefined) {
    try { result.spatial = spatialFormat.validateSpatialProject(doc.spatial); }
    catch { fail(400, '三维画板的场景、笔触或录制数据无效。'); }
    if (doc.spatialPoster !== undefined) {
      check(typeof doc.spatialPoster === 'string' && doc.spatialPoster.length < 180000 &&
        /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(doc.spatialPoster), '三维预览图无效。');
      result.spatialPoster = doc.spatialPoster;
    }
  }
  const capacity = result.spatial ? 8 * 1024 * 1024 : 800000;
  check(Buffer.byteLength(JSON.stringify(result)) <= capacity, '画板内容超出容量。');
  return result;
}

function preset(name, title) {
  const g = new Geometry();
  if (name === 'spatial') return {title:title ?? '三维手绘画板',geometry:g.snapshot(),marks:[],spatial:spatialFormat.blankSpatialProject()};
  if (name === 'altitudes') {
    const vertices = [
      [-0.45, 2.45],
      [-2, -1],
      [2, -1],
    ].map(([x, y]) => g.add('point', [], {x, y}));
    const sides = vertices.map((_, i) => g.add('segment', [vertices[(i + 1) % 3], vertices[(i + 2) % 3]]));
    const heights = vertices.map((v, i) => g.add('perpendicular', [v, sides[i]]));
    g.add('intersection', heights.slice(0, 2), {label: 'H'});
  } else check(!name || name === 'blank', '未知画板模板。');
  return {
    title: title ?? (name === 'altitudes' ? '三角形的垂心' : '共享画板'),
    geometry: g.snapshot(),
    marks: [],
  };
}

const objects = (doc) => [...doc.geometry.nodes, ...doc.marks];

// Older authors expressed a projection as intersect(perpendicular(P, base), base).
function isFootIntersection(node, nodes) {
  return node.type === 'intersection' && node.parents.some((id, i) => {
    const line = nodes.get(id);
    return line?.type === 'perpendicular' && line.parents[1] === node.parents[1 - i];
  });
}

function automaticReplaySteps(document) {
  const ids = document.geometry.nodes.map(node => node.id);
  const drawn = new Set();
  function draw(id) {
    if (drawn.has(id)) return;
    drawn.add(id);
    ids.push(id);
  }
  for (const mark of document.marks) {
    if (mark.type === 'connector') {
      draw(mark.from);
      draw(mark.to);
    }
    draw(mark.id);
  }
  const steps = [];
  const byId = new Map(objects(document).map(object => [object.id, object]));
  for (let start = 0; start < ids.length; start += 3) {
    const group = ids.slice(start, start + 3);
    const inputs = group.flatMap(id => replayParents(byId.get(id)));
    const guides = [...new Set([...group, ...inputs].filter(id => byId.get(id).auxiliary))];
    // Object order is enough to animate a board. It is not a lesson script.
    steps.push({caption: '', objects: group, ...(guides.length ? {guides} : {})});
  }
  if (!document.geometry.nodes.length) return steps;
  const result = replaySteps(document, steps, {automatic: true});
  compileConstruction(document, result, steps, check);
  return result;
}

function replayEffects(effects, drawn, geometry) {
  check(Array.isArray(effects) && effects.length <= drawn.size, '请为已出场的对象指定强调效果。');
  const used = new Set();
  return effects.map(effect => {
    check(Array.isArray(effect?.targets) && effect.targets.length > 0, '强调效果需要目标对象。');
    for (const id of effect.targets) {
      check(drawn.has(id) && !used.has(id), '强调对象须已出场，每步只能指定一次。');
      used.add(id);
    }
    const result = {targets: effect.targets};
    for (const [field, low, high] of [['scale', 0.1, 5], ['rotate', -360, 360], ['opacity', 0, 1]]) {
      const value = effect[field];
      if (value === undefined) continue;
      check(Number.isFinite(value) && value >= low && value <= high, '回放效果参数超出范围：' + field);
      result[field] = value;
    }
    if (effect.highlight !== undefined) {
      check(typeof effect.highlight === 'boolean', 'highlight 须为布尔值。');
      result.highlight = effect.highlight;
    }
    if (effect.emphasis !== undefined) {
      check(['geometry', 'value'].includes(effect.emphasis) && effect.highlight !== false &&
        effect.targets.every(id => ['angle', 'rightAngle', 'equalAngles', 'length', 'ratio', 'ticks', 'arrows'].includes(geometry.get(id)?.type)),
        '测量强调使用 geometry 或 value，并指定测量对象。');
      check(effect.emphasis !== 'value' || effect.targets.every(id => ['angle', 'length', 'ratio'].includes(geometry.get(id).type)),
        '只有角度、长度和比值含有可强调的读数。');
      result.emphasis = effect.emphasis;
      result.highlight = true;
    }
    if ((effect.rotate ?? 0) % 360 !== 0 || (effect.scale ?? 1) !== 1)
      check(!effect.targets.some(id => ['angle', 'rightAngle', 'equalAngles'].includes(geometry.get(id)?.type)),
        '角标必须与两条实际角边对齐，请用 emphasis 强调角弧或读数。');
    check(Object.keys(result).length > 1, '请指定缩放、旋转、透明度或高亮。');
    return result;
  });
}

const replayParents = object => object.type === 'connector' ? [object.from, object.to] : object.parents ?? object.references ?? [];

function paceOf(action) {
  if (action.pace === undefined) return {};
  check(validPace(action.pace), '节奏须为预设曲线或从 [0,0] 到 [1,1] 的时间、进度坐标；时间递增，进度可停顿。');
  return {pace: action.pace};
}

function motionTiming(action, step) {
  const timing = paceOf(action);
  const limit = step.durationMs ?? 120000;
  const start = action.startMs ?? 0, end = action.endMs ?? Math.min(step.transitionMs ?? 320, limit);
  check(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= limit,
    '运动起止时间须在本步范围内。');
  if (action.startMs !== undefined) timing.startMs = start;
  if (action.endMs !== undefined || action.startMs !== undefined) timing.endMs = end;
  return timing;
}

function footSchedule(track, spec) {
  const {startMs, endMs} = track;
  check(spec && typeof spec === 'object' && !Array.isArray(spec), '作垂足需要有效的作图时间。');
  check(Object.keys(spec).every(k => ['perpendicular', 'extension', 'pointAtMs', 'inputsReadyMs'].includes(k)),
    '作垂足支持 perpendicular、extension 和 pointAtMs。');
  function pen(name, defaultEnd) {
    const stroke = spec[name] === undefined ? {} : spec[name];
    check(stroke && typeof stroke === 'object' && !Array.isArray(stroke) &&
      Object.keys(stroke).every(k => ['startMs', 'endMs', 'pace'].includes(k)), '作图笔迹需要有效的起止时间及节奏。');
    const start = stroke.startMs ?? startMs, end = stroke.endMs ?? defaultEnd;
    check(Number.isInteger(start) && Number.isInteger(end) &&
      startMs <= start && start < end && end <= endMs, '延长线和垂线的起止时间须在本轨道内。');
    return {startMs: start, endMs: end, ...paceOf(stroke.pace === undefined ? track : stroke)};
  }
  const schedule = {
    extension: pen('extension', startMs + Math.ceil((endMs - startMs) / 2)),
    perpendicular: pen('perpendicular', endMs),
  };
  if (spec.pointAtMs !== undefined) {
    check(Number.isInteger(spec.pointAtMs) && startMs <= spec.pointAtMs && spec.pointAtMs <= endMs,
      '垂足的出场时间须在本轨道内。');
    schedule.pointAtMs = spec.pointAtMs;
  }
  return schedule;
}

function validateVisibleFootIntersections(document, steps) {
  const nodes = new Map(document.geometry.nodes.map(n => [n.id, n]));
  const unseen = new Set(document.geometry.nodes.filter(n => isFootIntersection(n, nodes)).map(n => n.id));
  const drawn = new Set();
  for (const [index, step] of steps.entries()) {
    if (!unseen.size) break;
    const times = new Map();
    if (step.tracks) {
      for (const track of step.tracks) for (const interval of trackIntervals(track)) times.set(interval.id, interval);
    } else {
      step.objects.forEach((id, i) => times.set(id, {startMs: i, endMs: i + 1}));
    }
    const visible = id => (!nodes.get(id).auxiliary || step.guides?.includes(id)) &&
      !step.effects?.some(e => e.targets.includes(id) && e.opacity === 0);
    const aligned = id => !step.effects?.some(e => e.targets.includes(id) && ((e.scale ?? 1) !== 1 || (e.rotate ?? 0) !== 0));
    for (const id of unseen) {
      if (step.given?.includes(id)) { unseen.delete(id); continue; }
      if ((!drawn.has(id) && !times.has(id)) || !visible(id)) continue;
      const node = nodes.get(id);
      check(aligned(id) && node.parents.every(p => visible(p) && aligned(p)),
        `第 ${index + 1} 步，垂足 ${node.label || id} 出场时，求交的底线或垂线尚未画好或不可见。可改用 foot，按实际落笔进度出点。`);
      unseen.delete(id);
    }
    for (const id of step.objects) drawn.add(id);
  }
}

// An ordinary ordered object list also gets an executable construction, including
// in automatically generated first replays. Explicit tracks can set either pen's clock.
function withFootTracks(step, geometry) {
  if (step.tracks !== undefined || !Array.isArray(step.objects) ||
      !step.objects.some(id => geometry.get(id)?.type === 'foot' && !step.given?.includes(id))) return step;
  const count = step.objects.length, durationMs = step.durationMs ?? Math.min(120000, Math.max(2200, count * 1200));
  const tracks = step.objects.map((id, i) => ({objects: [id],
    startMs: Math.floor(durationMs * i / count), endMs: Math.floor(durationMs * (i + 1) / count)}));
  return {...step, durationMs, tracks};
}

function validateFootReplays(document, steps, originals) {
  const graph = new Geometry().load(document.geometry);
  const nodes = new Map(objects(document).map(n => [n.id, n]));
  const past = new Map();
  for (const [index, step] of steps.entries()) {
    const changes = (step.motion ?? []).map(({id, startMs, endMs, pace, ...to}) =>
      ({id, startMs, endMs, pace, to, from: past.get(id) ?? nodes.get(id)}));
    const folds = new Map();
    for (const fold of step.folds ?? []) for (const id of fold.targets) folds.set(id, fold);
    const transition = Math.min(step.transitionMs ?? 320, step.durationMs ?? Infinity);
    const poses = new Map();
    function poseAt(time) {
      if (!poses.has(time)) {
        const state = new Map(past);
        applyGeometryFrame(changes, folds, time, transition, state);
        poses.set(time, graph.evaluate(state));
      }
      return poses.get(time);
    }
    const tracks = step.tracks ?? [];
    const intervals = new Map(), plans = new Map();
    for (const track of tracks) {
      for (const entry of trackIntervals(track)) intervals.set(entry.id, {...entry, track});
      if (track.construction) plans.set(track.objects[0], track.construction);
    }
    function checkArrived(id, time, explicit) {
      const point = poseAt(time).get(id), name = nodes.get(id).label || id;
      if (!point && !explicit) return; // Its mathematical dependants are undefined as well.
      check(point, '给定时刻无法构造垂足 ' + name + '。');
      const plan = plans.get(id), frame = footFrame(plan, time, !!point.extensionFrom);
      check(frame.showPoint, `第 ${index + 1} 步，${time} 毫秒时垂足 ${name} 尚不能出场：` +
        (time < plan.inputsReadyMs ? '出发点或底线尚未画好。' : frame.perpendicular < 1 ? '垂线尚未到达落点。' :
          point.extensionFrom && frame.extension < 1 ? '底边的延长线尚未到达落点。' : '尚未到指定的出点时间。'));
    }
    for (const id of step.objects) {
      const node = nodes.get(id), plan = plans.get(id);
      const interval = intervals.get(id);
      for (const parent of replayParents(node))
        if (plans.has(parent) && originals[index].tracks?.some(t => t.objects.includes(id) && t.startMs !== undefined))
          checkArrived(parent, interval.startMs, false);
      if (!plan) continue;
      const inputs = node.parents;
      check(inputs.every(p => !nodes.get(p).auxiliary || step.guides?.includes(p)), '作垂足时，出发点和底线须可见；辅助对象请列入 guides。');
      const visibleIds = new Set([...inputs, id]);
      const effects = [...(step.effects ?? []), ...(interval.startMs < transition ? steps[index - 1]?.effects ?? [] : [])];
      check(!effects.some(e => e.targets.some(t => visibleIds.has(t)) &&
        (e.opacity === 0 || (e.scale ?? 1) !== 1 || (e.rotate ?? 0) !== 0)),
        '作垂足期间须保留出发点、底线和垂足的实际几何位置与可见性。');
      const [sourceId, baseId] = inputs, baseInterval = intervals.get(baseId);
      let baseReady = baseInterval?.endMs ?? 0;
      if (baseInterval && !baseInterval.fade && !changes.length && !folds.size) {
        const pose = poseAt(0), base = pose.get(baseId), foot = pose.get(id);
        if (base?.segment && foot) {
          const dx = base.x2 - base.x1, dy = base.y2 - base.y1, len = Math.hypot(dx, dy);
          const along = ((foot.x - base.x1) * (dx / len) + (foot.y - base.y1) * (dy / len)) / len;
          baseReady = trackContact(baseInterval.track, baseId, Math.max(0, Math.min(1, along)));
        }
      }
      const ready = Math.max(baseReady, intervals.get(sourceId)?.endMs ?? 0);
      if (ready) plan.inputsReadyMs = ready;
      if (plan.pointAtMs !== undefined) checkArrived(id, plan.pointAtMs, true);
    }
    for (const change of changes) past.set(change.id, change.to);
  }
}

function parallelDrawing(step, remaining) {
  check(Array.isArray(step.tracks) && step.tracks.length > 0 && step.tracks.length <= remaining.size,
    '并行绘制需要包含本步新对象的轨道。');
  const starts = new Map();
  const tracks = step.tracks.map(track => {
    check(Array.isArray(track?.objects) && track.objects.length && track.objects.length <= remaining.size, '轨道需要新对象。');
    const startMs = track.startMs ?? 0, endMs = track.endMs ?? step.durationMs;
    check(Number.isInteger(startMs) && Number.isInteger(endMs) && startMs >= 0 && startMs < endMs &&
      endMs <= (step.durationMs ?? 120000) && endMs <= 120000, '轨道起止时间须在本步范围内。');
    const reveal = track.reveal ?? 'draw';
    check(reveal === 'draw' || reveal === 'fade', '未知轨道呈现方式。');
    const normalized = {objects: track.objects, startMs, endMs, reveal, ...paceOf(track)};
    const hasFoot = track.objects.some(id => remaining.get(id)?.type === 'foot' && !step.given?.includes(id));
    if (hasFoot) {
      check(track.objects.length === 1 && reveal === 'draw', '作垂足使用独立的绘制轨道，垂足由两条线的实际进度生成。');
      normalized.construction = footSchedule(normalized, track.construction === undefined ? {} : track.construction);
    } else check(track.construction === undefined, '作垂足的时间须绑定 foot 几何节点。');
    for (const {id, startMs} of trackIntervals(normalized)) {
      check(remaining.has(id) && !starts.has(id), '轨道含有未知或重复的画板对象。');
      starts.set(id, step.given?.includes(id) ? 0 : startMs);
    }
    return normalized;
  });
  if (step.objects !== undefined) {
    const ids = step.objects;
    check(Array.isArray(ids) && ids.length === starts.size && new Set(ids).size === starts.size &&
      ids.every(id => starts.has(id)), '本步对象须与全部轨道中的对象一致。');
  }
  // Same-time dependencies may fade in together. Store a dependency-safe flat order as
  // well so narration, effects, older readers and the existing snapshot format all work.
  const ordered = new Set();
  function add(id) {
    if (ordered.has(id)) return;
    for (const parent of step.given?.includes(id) ? [] : replayParents(remaining.get(id))) {
      if (!remaining.has(parent)) continue;
      const flexible = step.tracks.some(t => t.objects.includes(id) && t.startMs === undefined) &&
        remaining.get(parent)?.parents?.length;
      check(starts.has(parent) && (flexible || starts.get(parent) <= starts.get(id) + 1e-8), '请让依赖对象先出场或同时出场。');
      add(parent);
    }
    ordered.add(id);
  }
  for (const id of [...starts.keys()].sort((a, b) => starts.get(a) - starts.get(b))) add(id);
  return {objects: [...ordered], tracks, durationMs: step.durationMs ?? Math.max(100, ...tracks.map(t => t.endMs))};
}

function replaySteps(document, steps, {automatic = false} = {}) {
  const remaining = new Map(objects(document).map(object => [object.id, object]));
  const geometry = new Map(document.geometry.nodes.map(node => [node.id, node]));
  const drawn = new Set();
  check(Array.isArray(steps) && steps.length > 0 && steps.length <= remaining.size + 500, '请提供回放步骤。');
  const result = steps.map(step => {
    if (!automatic) check(typeof step?.caption === 'string' && step.caption.trim() && step.caption.length <= 500, '每步需要讲解说明。');
    if (step.given !== undefined) check(Array.isArray(step.given), 'given 需要本步提供的几何对象。');
    step = withFootTracks(step, geometry);
    const parallel = step.tracks === undefined ? null : parallelDrawing(step, remaining);
    const ids = parallel?.objects ?? (step.objects === undefined ? [] : step.objects);
    check(Array.isArray(ids) && (ids.length || drawn.size), '请先绘制对象，再编排讲解。');
    for (const id of ids) {
      const object = remaining.get(id);
      check(object, '步骤含有未知或重复的画板对象。');
      const parents = replayParents(object);
      check(step.given?.includes(id) || parents.every(parent => !remaining.has(parent)), '请先绘制这一步依赖的对象。');
      remaining.delete(id);
      drawn.add(id);
    }
    const normalized = {caption: step.caption.trim(), ...(parallel ?? {objects: ids})};
    if (step.given !== undefined) {
      check(Array.isArray(step.given) && step.given.every(id => ids.includes(id) && geometry.has(id)), 'given 需要本步提供的几何对象。');
      normalized.given = [...new Set(step.given)];
    }
    if (step.guides !== undefined) {
      check(Array.isArray(step.guides) && step.guides.length <= geometry.size &&
        step.guides.every(id => drawn.has(id) && geometry.get(id)?.auxiliary), '辅助对象须先出场并设置 auxiliary。');
      normalized.guides = [...new Set(step.guides)];
    }
    if (step.motion !== undefined) {
      const moved = new Set();
      check(Array.isArray(step.motion) && step.motion.length <= drawn.size, '几何动画需要已出场的对象。');
      normalized.motion = step.motion.map(change => {
        const id = change?.id, type = geometry.get(id)?.type;
        const fields = type === 'point' ? ['x', 'y'] : type === 'rotation' ? ['angle'] : type === 'dilation' ? ['factor'] : [];
        check(fields.length && drawn.has(id) && !moved.has(id) &&
          Object.keys(change).every(key => ['id', 'pace', 'startMs', 'endMs', ...fields].includes(key)) &&
          fields.every(key => coordinate(change[key])), '动画可移动自由点或改变旋转角、位似比。');
        moved.add(id);
        return {...change, ...motionTiming(change, step)};
      });
    }
    if (step.folds !== undefined) {
      const folded = new Set();
      check(Array.isArray(step.folds) && step.folds.length <= drawn.size, '翻折需要已出场的轴对称像。');
      normalized.folds = step.folds.map(fold => {
        check(Array.isArray(fold?.targets) && fold.targets.length && fold.targets.length <= drawn.size, '请指定要翻折的对称像。');
        for (const id of fold.targets) {
          check(drawn.has(id) && geometry.get(id)?.type === 'reflection' && !folded.has(id), '每个翻折目标须为已出场的对称像，每步只能指定一次。');
          folded.add(id);
        }
        return {targets: fold.targets, ...motionTiming(fold, step)};
      });
    }
    const ends = [...(normalized.motion ?? []), ...(normalized.folds ?? [])].filter(action => action.endMs !== undefined);
    if (step.effects !== undefined) normalized.effects = replayEffects(step.effects, drawn, geometry);
    if (step.durationMs === undefined && ends.length)
      normalized.durationMs = Math.max(100, normalized.durationMs ?? 0, ...ends.map(action => action.endMs));
    for (const [field, low, high] of [['durationMs', 100, 120000], ['transitionMs', 0, 120000]]) {
      if (step[field] === undefined) continue;
      check(Number.isInteger(step[field]) && step[field] >= low && step[field] <= high, '回放时间超出范围：' + field);
      normalized[field] = step[field];
    }
    return normalized;
  });
  check(!remaining.size, '回放的最后一步须包含完整的画板。');
  if (document.geometry.nodes.some(n => n.type === 'foot')) validateFootReplays(document, result, steps);
  return result;
}
export function changes(base, doc) {
  const before = new Map(objects(base).map((n) => [n.id, n]));
  const added = [],
    modified = [];
  for (const n of objects(doc)) {
    if (!before.has(n.id)) added.push(n.id);
    else if (JSON.stringify(before.get(n.id)) !== JSON.stringify(n)) modified.push(n.id);
    before.delete(n.id);
  }
  return {added, modified, removed: [...before.keys()],
    ...(!isDeepStrictEqual(base.spatial, doc.spatial) ? {spatialChanged: true} : {})};
}

// Keep pending edits in the same transaction as their immutable revisions. A message
// acknowledges only the revisions it actually carried, even if another tab edits during submission.
export function pendingBoardChanges(directory, chat) {
  const file = path.join(directory, 'state', 'chat-boards', 'boards.sqlite');
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_changes'").get())
      return [];
    return db
      .prepare('SELECT id,revision FROM pending_changes WHERE chat=? ORDER BY rowid DESC')
      .all(chat)
      .map(({id, revision}) => ({id, revision, selected: null}));
  } finally {
    db.close();
  }
}

export function touchChatBoard(db,chat,id,revision) {
  db.exec(`CREATE TABLE IF NOT EXISTS board_context(
    chat TEXT,id TEXT,shared INTEGER NOT NULL,updated INTEGER NOT NULL,work TEXT,PRIMARY KEY(chat,id))`);
  db.prepare(`INSERT INTO board_context(chat,id,shared,updated) VALUES(?,?,?,?)
    ON CONFLICT(chat,id) DO UPDATE SET shared=max(shared,excluded.shared),updated=excluded.updated`)
    .run(chat,id,revision,Date.now());
}

export function acknowledgeBoardChanges(directory, chat, changes, selected=[]) {
  if (!changes.length && !selected.length) return;
  const db = new DatabaseSync(path.join(directory, 'state', 'chat-boards', 'boards.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    if (changes.length) {
      const clear = db.prepare('DELETE FROM pending_changes WHERE chat=? AND id=? AND revision<=?');
      for (const ref of changes) clear.run(chat, ref.id, ref.revision);
    }
    for (const {id,revision} of [...changes,...selected]) touchChatBoard(db,chat,id,revision);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

function needsLabelCheck(doc) {
  return doc.bodies?.length || doc.guideRims?.length || doc.geometry.nodes.some(n => n.label || ['length','ratio','angle'].includes(n.type));
}

function checkMovingRims(doc, steps) {
  if (!steps.some(step => step.motion?.length || step.folds?.length)) return;
  const values = new Geometry().load(doc.geometry).evaluate();
  const declared = new Set([...(doc.guideRims ?? []), ...(doc.bodies ?? []).map(body => body.rim)]);
  const introduced = new Set();
  for (const [index,step] of steps.entries()) {
    for (const id of step.objects) introduced.add(id);
    const moving = new Set([...(step.motion ?? []).map(m => m.id), ...(step.folds ?? []).flatMap(f => f.targets)]);
    for (const node of doc.geometry.nodes) {
      if (!moving.has(node.id) && !node.parents.some(id => moving.has(id))) continue;
      moving.add(node.id);
      if (values.get(node.id)?.kind !== 'circle' || !introduced.has(node.id) ||
          (node.auxiliary && !step.guides?.includes(node.id))) continue;
      check(declared.has(node.id), '第 '+(index+1)+' 步的运动圆 '+node.id+' 未声明刻线归属。请指定 bodies 的轮缘和材料方向点，或在 guideRims 中声明为固定刻线方向的参考圆。');
    }
  }
}

// Layout checks operate on a document, independently of where it is stored.
export async function checkDocumentLayout(document,steps) {
  if (!needsLabelCheck(document)) return;
  const {checkBoardLabels}=await import('./board-label-check.mjs');
  try { return await checkBoardLabels({document,steps}); }
  catch (error) { fail(400,(document.bodies?.length || document.guideRims?.length ? '画板发布检查未通过。' : '画板标注检查未通过。')+error.message); }
}

export async function checkedBoardOperation(directory, chat, req, author = 'assistant',
  judge = (spec, signal) => decide(spec, {directory, signal, source:'board'})) {
  if (!['create','save','replay'].includes(req.operation)) return boardOperation(directory,chat,req,author);
  const request = structuredClone(req);
  const prepared = transactBoard(directory, chat, request, author, 'prepare');
  if (!prepared.preview && !prepared.captions) return prepared;
  const diagnostics = {};
  if (prepared.preview)
    diagnostics.labelLayout=await checkDocumentLayout(prepared.preview.document,prepared.preview.steps);
  if (prepared.captions)
    diagnostics.captionReview = await reviewBoardCaptions(prepared.captions, judge, check);
  // Recheck the base revision/immutable replay after the asynchronous preflight.
  return {...transactBoard(directory, chat, request, author, 'commit'), ...diagnostics};
}

export function boardOperation(directory, chat, req, author = 'assistant') {
  return transactBoard(directory, chat, req, author, 'local');
}

function transactBoard(directory, chat, req, author, phase) {
  const location = path.join(directory, 'state', 'chat-boards');
  fs.mkdirSync(location, {recursive: true});
  const db = new DatabaseSync(path.join(location, 'boards.sqlite'));
  try {
    db.exec(
      'PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS boards(chat TEXT,id TEXT,revision INTEGER,author TEXT,doc TEXT,PRIMARY KEY(chat,id,revision))',
    );
    db.exec('BEGIN IMMEDIATE');
    db.exec(`CREATE TABLE IF NOT EXISTS board_replays(chat TEXT,id TEXT,board_id TEXT,revision INTEGER,steps TEXT,PRIMARY KEY(chat,id));
      CREATE INDEX IF NOT EXISTS board_replays_by_board ON board_replays(chat,board_id,revision)`);
    if (req.operation === 'readReplay') {
      const automatic = /^first-([a-f0-9]{24})$/.exec(req.id);
      const spatial = /^spatial-([a-f0-9]{24})-([1-9]\d*)$/.exec(req.id);
      if (automatic || spatial) {
        const id = (automatic ?? spatial)[1], revision = spatial ? Number(spatial[2]) : 1;
        const row = db.prepare('SELECT doc FROM boards WHERE chat=? AND id=? AND revision=?').get(chat, id, revision);
        if (!row) fail(404, '找不到这次绘制过程。');
        const document = JSON.parse(row.doc);
        if (spatial && !document.spatial) fail(404, '找不到这次绘制过程。');
        const steps = spatial ? spatialFormat.spatialReplaySteps(spatialFormat.spatialReplayClip(document.spatial)) :
          automaticReplaySteps(document);
        if (!steps.length) fail(404, '找不到这次绘制过程。');
        db.exec('COMMIT');
        return {id, revision, document, steps};
      }
      const replay = db.prepare(`SELECT b.doc, r.board_id, r.revision, r.steps FROM board_replays r
          JOIN boards b ON b.chat=r.chat AND b.id=r.board_id AND b.revision=r.revision
          WHERE r.chat=? AND r.id=? AND r.revision=1`).get(chat, req.id);
      if (!replay) fail(404, '找不到这次绘制过程。');
      db.exec('COMMIT');
      return {id: replay.board_id, revision: replay.revision, document: JSON.parse(replay.doc), steps: JSON.parse(replay.steps)};
    }
    const create = req.operation === 'create';
    if (create)
      check(
        req.message && typeof req.key === 'string' && req.key.length > 0 && req.key.length <= 128,
        '缺少画板键。',
      );
    const id = create
      ? createHash('sha256')
          .update(JSON.stringify([chat, req.message, req.key]))
          .digest('hex')
          .slice(0, 24)
      : req.id;
    check(typeof id === 'string' && /^[a-f0-9]{24}$/.test(id), '画板标识无效。');
    const rowAt = db.prepare(
      'SELECT revision,author,doc FROM boards WHERE chat=? AND id=? AND revision<=? ORDER BY revision DESC LIMIT 1',
    );
    const head = rowAt.get(chat, id, Number.MAX_SAFE_INTEGER);
    let row = head;
    if (!head && !create) fail(404, '找不到这块画板。');
    function preflight(document, captions, steps) {
      // Only new assistant-authored scripts leave the machine. Browser edits stay local.
      const review = captions?.length && author === 'assistant' && req.purpose !== 'drawing-tutorial';
      if (captions && (!review || phase === 'local'))
        validateBoardCaptions(document, captions, req.purpose, check);
      if (phase !== 'prepare') return;
      const layout = needsLabelCheck(document);
      if (!layout && !review) return;
      db.exec('ROLLBACK');
      return {
        preview:layout ? {document, steps:create ? automaticReplaySteps(document) : steps} : undefined,
        captions:review ? {document, steps:captions} : undefined,
      };
    }
    // Keep authored narration with its recording so later scene edits retain the same chapters.
    let authoredSpatial = false;
    if (req.operation === 'replay' && Number.isSafeInteger(req.revision)) {
      const source = rowAt.get(chat, id, req.revision);
      const document = source?.revision === req.revision && JSON.parse(source.doc);
      if (document?.spatial) {
        const clip = spatialFormat.spatialReplayClip(document.spatial);
        clip.steps = req.steps;
        check(Array.isArray(clip.steps), '请提供回放步骤。');
        try {
          clip.steps = spatialFormat.spatialReplaySteps(clip).map(({caption,startMs,durationMs}) =>
            ({endMs:startMs + durationMs, caption}));
        } catch (error) { fail(400, error.message); }
        document.spatial.recording = clip;
        req = {...req, operation:'save', baseRevision:req.revision, document};
        authoredSpatial = true;
      }
    }
    if ((create && !head) || req.operation === 'save') {
      const next = documentOf(create && !req.document ? preset(req.preset, req.title) : req.document, create);
      if (author === 'assistant' && req.instruction)
        checkRequestedSize(next, req.instruction, head && JSON.parse(head.doc), req.selectedIds);
      const doc = JSON.stringify(next);
      if (head?.doc !== doc) {
        if (!create && head.revision !== req.baseRevision) fail(409, '画板已有新修改，请载入最新版后重试。');
        // Direct scene saves can also introduce chapters. Don't revalidate
        // historical narration when someone edits the scene around it.
        const chapters = next.spatial?.recording?.steps;
        const script = recording => recording?.steps?.map(step => step.caption.trim());
        const changed = chapters && !isDeepStrictEqual(script(next.spatial.recording),
          head && script(JSON.parse(head.doc).spatial?.recording));
        const pending = preflight(next, changed ? chapters : undefined);
        if (pending) return pending;
        row = {revision: (head?.revision ?? 0) + 1, author, doc};
        db.prepare('INSERT INTO boards VALUES(?,?,?,?,?)').run(chat, id, row.revision, author, doc);
        if (author==='assistant') touchChatBoard(db,chat,id,row.revision);
        if (author === 'user') {
          db.exec(
            'CREATE TABLE IF NOT EXISTS pending_changes(chat TEXT,id TEXT,revision INTEGER,PRIMARY KEY(chat,id))',
          );
          db.prepare('INSERT OR REPLACE INTO pending_changes VALUES(?,?,?)').run(chat, id, row.revision);
        }
      }
    } else if (!create) {
      check(['read', 'reference', 'replay'].includes(req.operation), '未知画板操作。');
      if (req.operation === 'replay') check(req.revision === 1, '只能为画板第一版创建回放。');
      if (req.revision != null) {
        check(Number.isSafeInteger(req.revision) && req.revision >= 1, '画板版本无效。');
        row = rowAt.get(chat, id, req.revision);
        if (row?.revision !== req.revision) fail(404, '找不到指定画板版本。');
      }
    }
    const document = JSON.parse(row.doc);
    const firstReplay = ['create', 'replay', 'read'].includes(req.operation) &&
      db.prepare('SELECT id FROM board_replays WHERE chat=? AND board_id=? AND revision=1 ORDER BY rowid LIMIT 1').get(chat, id);
    if (req.operation === 'replay') {
      // An immutable replay can be resubmitted verbatim, including older compiled formats.
      const existing = firstReplay && db.prepare('SELECT steps FROM board_replays WHERE chat=? AND id=?').get(chat, firstReplay.id);
      const finishExisting = () => {
        db.exec('COMMIT');
        return {replayId: firstReplay.id, id, revision: row.revision};
      };
      const previous = existing && JSON.parse(existing.steps);
      if (previous && isDeepStrictEqual(previous, req.steps)) return finishExisting();
      const normalized = replaySteps(document, req.steps);
      if (previous && isDeepStrictEqual(previous, normalized) &&
          !req.steps.some(s => s.given || s.requires || s.coincidences)) return finishExisting();
      if (!firstReplay) validateVisibleFootIntersections(document, normalized);
      compileConstruction(document, normalized, req.steps, check);
      // A compiler upgrade can improve inferred pen times without changing the author's plan.
      const authored = plan => plan.map(({ink, ...step}) => step);
      if (previous && isDeepStrictEqual(authored(previous), authored(normalized))) return finishExisting();
      const steps = JSON.stringify(normalized);
      const replayId = createHash('sha256').update(JSON.stringify([chat, id, row.revision, steps])).digest('hex').slice(0, 24);
      if (firstReplay && firstReplay.id !== replayId) fail(409, '这块画板已有第一版的绘制过程。');
      checkMovingRims(document, normalized);
      const pending = !firstReplay && preflight(document, normalized, normalized);
      if (pending) return pending;
      db.prepare('INSERT OR IGNORE INTO board_replays VALUES(?,?,?,?,?)').run(chat, replayId, id, row.revision, steps);
      db.exec('COMMIT');
      return {replayId, id, revision: row.revision};
    }
    const ids = new Set(objects(document).map((n) => n.id));
    let replayId = document.spatial ? 'spatial-' + id + '-' + row.revision : firstReplay?.id;
    if (!replayId && (create || req.operation === 'read')) {
      const hasDrawing = row.revision === 1 ? ids.size : db.prepare(`SELECT 1 FROM boards
        WHERE chat=? AND id=? AND revision=1
        AND (json_array_length(doc,'$.geometry.nodes')>0 OR json_array_length(doc,'$.marks')>0)`).get(chat, id);
      if (hasDrawing) replayId = 'first-' + id;
    }
    const selected = ids.has(req.selected) ? req.selected : null;
    const reference = {id, revision: row.revision, selected};
    if (req.selectedIds !== undefined) {
      check(Array.isArray(req.selectedIds) && req.selectedIds.every((key) => ids.has(key)),
        '选中的对象与画板版本不符。');
      const selectedIds = [...new Set(req.selectedIds)];
      if (selectedIds.length) {
        check(selectedIds.includes(selected), '当前对象不在所选对象中。');
        if (selectedIds.length > 1) reference.selectedIds = selectedIds;
      }
    }
    const base = db
      .prepare(
        "SELECT doc FROM boards WHERE chat=? AND id=? AND author='assistant' AND revision<=? ORDER BY revision DESC LIMIT 1",
      )
      .get(chat, id, row.revision);
    db.exec('COMMIT');
    if (authoredSpatial) return {id, revision:row.revision, replayId};
    if (req.operation === 'reference') return reference;
    const result = {
      ...reference,
      author: row.author,
      document,
      userChanges: changes(base ? JSON.parse(base.doc) : document, document),
      ...(replayId ? {replayId} : {}),
    };
    if (author === 'assistant' && req.operation === 'read')
      result.values = Object.fromEntries(new Geometry().load(document.geometry).evaluate());
    return result;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const req = JSON.parse(fs.readFileSync(0, 'utf8'));
    console.log(JSON.stringify(await checkedBoardOperation(root, req.chat, req)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
