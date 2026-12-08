import {Geometry} from '../web/vendor/chord-geometry.mjs';
import {inkBounds, contactFraction, coincide} from '../web/board-ink.mjs';
import {trackContact, trackIntervals, defaultStepDuration, orderedDrawingDuration} from '../web/board-tracks.mjs';

const pointOnCurve = new Set(['circle', 'arc', 'compass', 'line', 'extension', 'segment', 'parallel', 'perpendicular']);
const angles = new Set(['angle', 'rightAngle', 'equalAngles']);
const transforms = new Set(['rotation', 'reflection', 'translation', 'dilation']);
const annotations = new Set(['rightAngle', 'angle', 'equalAngles', 'ticks', 'arrows', 'ratio', 'length', 'text']);


export function compileConstruction(document, steps, originals, check) {
  if (!document.geometry.nodes.length) {
    check(!originals.some(s => s.requires || s.coincidences), '作图依据和重合检查需要几何对象。');
    return;
  }
  const graph = new Geometry().load(document.geometry);
  const nodes = new Map([...document.geometry.nodes, ...document.marks].map(n => [n.id, n]));
  const before = new Set(), hiddenGuides = new Set(), state = new Map(), bounds = inkBounds(document, steps);
  let values = graph.evaluate();
  for (const [index, step] of steps.entries()) {
    const raw = originals[index];
    const has = key => Object.hasOwn(raw, key);
    const fail = message => check(false, '第 ' + (index + 1) + ' 步，' + message);
    const name = id => nodes.get(id)?.label || id;
    const current = new Set(step.objects), available = id => before.has(id) || current.has(id);
    const motionEnd = new Map(), transition = Math.min(step.transitionMs ?? 320, step.durationMs ?? Infinity);
    for (const {id, startMs, endMs, pace, ...to} of step.motion ?? []) {
      state.set(id, to); motionEnd.set(id, endMs ?? transition);
    }
    for (const fold of step.folds ?? []) for (const id of fold.targets) motionEnd.set(id, fold.endMs ?? transition);
    if (step.motion?.length) values = graph.evaluate(state);
    for (const node of document.geometry.nodes) {
      const time = Math.max(motionEnd.get(node.id) ?? 0, ...node.parents.map(id => motionEnd.get(id) ?? 0));
      if (time) motionEnd.set(node.id, time);
    }
    const given = new Set();
    if (has('given')) {
      check(Array.isArray(raw.given) && raw.given.every(id => current.has(id) && nodes.get(id)?.parents), 'given 需要本步提供的几何对象。');
      for (const id of raw.given) given.add(id);
      step.given = [...given];
    }
    const requirements = new Map(), coincidences = new Map();
    for (const [field, dest] of [['requires', requirements], ['coincidences', coincidences]]) {
      if (!has(field)) continue;
      check(raw[field] && typeof raw[field] === 'object' && !Array.isArray(raw[field]), field + ' 需要对象到依据的对应表。');
      for (const [id, items] of Object.entries(raw[field])) {
        check(current.has(id) && !given.has(id) && Array.isArray(items) && items.length && items.length <= 32, '作图依据须关联本步新作的对象。');
        for (const item of items) {
          const contact = field === 'requires' && item && typeof item === 'object' && Object.keys(item).length === 1;
          const parent = contact ? item.contact : item;
          check(typeof parent === 'string' && parent !== id && available(parent) && nodes.has(parent), '作图依据含未知、尚未出场或循环的对象。');
        }
        if (field === 'coincidences') check(items.length === 2 && items[0] !== items[1], '重合标记需要两个不同的几何对象。');
        dest.set(id, items);
      }
      step[field] = Object.fromEntries(dest);
    }
    const reactivated = new Set((step.guides ?? []).filter(id => hiddenGuides.has(id)));
    for (const id of reactivated) current.add(id);
    if (!current.size) continue;
    const drawingMs = step.tracks ? Math.max(...step.tracks.map(t => t.endMs)) :
      orderedDrawingDuration(step.durationMs ?? defaultStepDuration(step));
    const tracks = step.tracks ?? [{objects: step.objects, startMs: 0, endMs: drawingMs}];
    const intervals = new Map();
    for (const [i, track] of tracks.entries()) for (const e of trackIntervals(track)) {
      intervals.set(e.id, {...e, track, fixed: raw.tracks?.[i]?.startMs !== undefined});
    }
    function activateGuide(id) {
      if (!hiddenGuides.has(id)) return;
      current.add(id); reactivated.add(id);
      intervals.set(id, {id, startMs: 0, endMs: 0, track: {objects: [id]}});
    }
    for (const id of reactivated) activateGuide(id);
    const rules = {}, computed = new Map(), active = new Set();
    const distorted = effects => new Set((effects ?? []).filter(e => e.opacity === 0 || (e.scale ?? 1) !== 1 ||
      (e.rotate ?? 0) !== 0).flatMap(e => e.targets));
    const beforeEffect = distorted(steps[index - 1]?.effects), afterEffect = distorted(step.effects);
    const visible = (id, target) => {
      const n = nodes.get(id);
      if (n.auxiliary && !step.guides?.includes(id)) {
        if (has('guides') || raw.tracks || target.type === 'intersection')
          fail('作出 ' + name(target.id) + ' 时，依据 ' + name(id) + ' 不可见，请在 guides 中展示。');
        (step.guides ??= []).push(id);
        activateGuide(id);
      }
      if (afterEffect.has(id))
        fail('作出 ' + name(target.id) + ' 时，依据 ' + name(id) + ' 必须可见并处在实际几何位置。');
    };
    function resolve(id) {
      if (computed.has(id)) return computed.get(id);
      if (!current.has(id)) return {at: 0, end: 0};
      if (active.has(id)) fail('作图依据形成循环，涉及 ' + name(id) + '。');
      active.add(id);
      const node = nodes.get(id), v = values.get(id), entry = intervals.get(id), track = entry.track;
      let ready = 0, cause = '', arms;
      function wait(time, dependency) {
        if (time > ready) { ready = time; cause = dependency; }
      }
      function need(parent, position, finishMotion = false) {
        visible(parent, node);
        const other = resolve(parent), stroke = intervals.get(parent), value = values.get(parent);
        let time = other.end;
        if (position !== undefined) {
          const fraction = typeof position === 'number' ? position : contactFraction(value, position, bounds);
          if (fraction === null) fail(name(parent) + ' 的实际笔迹不经过 ' + name(id) + '。');
          if (stroke && !reactivated.has(parent) && !given.has(parent) && !stroke.fade && !stroke.track.construction)
            time = trackContact(stroke.track, parent, fraction) + (other.delay ?? 0);
          time = Math.max(time, motionEnd.get(parent) ?? 0);
        } else if (value?.kind === 'point' || nodes.get(parent).type === 'point') time = other.at;
        if (finishMotion) time = Math.max(time, motionEnd.get(parent) ?? 0);
        wait(Math.max(time, beforeEffect.has(parent) ? transition : 0), parent);
      }
      if (given.has(id)) {
        rules[id] = {atMs: 0};
        computed.set(id, {at: 0, end: 0});
      } else if (track.construction) {
        const plan = track.construction;
        need(node.parents[0]);
        const endpoint = v?.extensionFrom;
        need(node.parents[1], endpoint ? {x: endpoint[0], y: endpoint[1]} : v ?? undefined);
        if (ready) plan.inputsReadyMs = Math.max(ready, plan.inputsReadyMs ?? 0);
        if (plan.pointAtMs !== undefined && plan.pointAtMs < ready)
          fail('垂足 ' + name(id) + ' 出场时，' + name(cause) + ' 尚未作出。');
        const arrival = pen => trackContact({...pen, objects: [id]}, id, 1);
        const at = Math.max(plan.inputsReadyMs ?? 0, arrival(plan.perpendicular),
          endpoint ? arrival(plan.extension) : 0, plan.pointAtMs ?? 0);
        computed.set(id, {at, end: at});
      } else {
        const derived = node.parents?.length || node.references?.length || requirements.has(id) || coincidences.has(id);
        const hidden = node.auxiliary && !step.guides?.includes(id);
        if (hidden && (requirements.has(id) || coincidences.has(id))) fail('请在本步 guides 中展示 ' + name(id) + '，以便核对作图依据。');
        if (derived && !hidden) {
          if (node.parents && afterEffect.has(id)) fail(name(id) + ' 出场时必须显示在实际几何位置。');
          if (beforeEffect.has(id)) wait(transition, id);
          for (const parent of node.parents ?? node.references ?? []) {
            let position;
            if (node.type === 'intersection' && v) position = v;
            if (node.type === 'ticks' || node.type === 'arrows') position = .5;
            need(parent, position, annotations.has(node.type));
          }
          if (angles.has(node.type) && v) {
            for (let offset = 0; offset < node.parents.length; offset += 3) {
              const [a, o, b] = node.parents.slice(offset, offset+3), vertex = values.get(o);
              for (const tipId of [a, b]) {
                const tip = values.get(tipId);
                const sample = {x: vertex.x + (tip.x - vertex.x) * .1, y: vertex.y + (tip.y - vertex.y) * .1};
                const side = [...nodes.values()].find(n => available(n.id) && n.id !== id && values.get(n.id)?.kind === 'line' &&
                  (!n.auxiliary || step.guides?.includes(n.id)) && [vertex, sample].every(p => contactFraction(values.get(n.id), p, bounds) !== null));
                if (side) { need(side.id, vertex, true); need(side.id, sample, true); }
                else (arms ??= []).push([o, tipId]);
              }
            }
          }
          for (const item of requirements.get(id) ?? []) {
            if (typeof item === 'string') need(item, undefined, true);
            else {
              if (v?.kind !== 'point') fail('按落点检查的作图结果必须是已定义的点。');
              need(item.contact, v, true);
            }
          }
          const pair = coincidences.get(id);
          if (pair) {
            for (const parent of pair) need(parent, undefined, true);
            if (!coincide(values.get(pair[0]), values.get(pair[1]), bounds)) fail(name(pair[0]) + ' 与 ' + name(pair[1]) + ' 在运动结束时未重合。');
          }
          if (entry.fixed && arms) fail('显示 ' + name(id) + ' 之前，须画出顶点处的两条角边。');
          if (entry.fixed && !v && node.type === 'intersection') fail('指定时刻不存在交点 ' + name(id) + '。');
          if (ready > entry.startMs + 1e-7 && entry.fixed)
            fail('指定 ' + Math.round(entry.startMs) + ' 毫秒显示 ' + name(id) + ' 时，' + name(cause) + ' 尚未作出或笔迹尚未到达。');
        }
        const start = Math.max(entry.startMs, ready), delay = start - entry.startMs;
        const instant = node.type === 'intersection' || node.type === 'midpoint' || annotations.has(node.type) && node.type !== 'text';
        const at = arms ? Math.max(entry.endMs, entry.startMs + 1) + delay : start;
        if (arms) rules[id] = {arms, startMs: start, atMs: at};
        else if (instant) rules[id] = {atMs: at};
        else if (delay) rules[id] = {delayMs: delay};
        computed.set(id, {at, delay, end: instant || given.has(id) ? at : entry.endMs + delay});
      }
      active.delete(id);
      return computed.get(id);
    }
    for (const id of current) resolve(id);
    // Keep original implicit timing when a downstream stroke extends the step.
    if (reactivated.size || Object.keys(rules).length || step.objects.some(id => pointOnCurve.has(nodes.get(id).type) || transforms.has(nodes.get(id).type))) {
      const end = Math.ceil(Math.max(drawingMs, ...[...computed.values()].map(v => v.end)));
      step.ink = {drawingMs, endMs: end, rules};
      if (reactivated.size) step.ink.guideAt = Object.fromEntries([...reactivated].map(id => [id, computed.get(id).at]));
      if (end > 120000) fail('自动顺延后超过本步 120 秒上限，请拆分步骤。');
      if (end > (step.durationMs ?? defaultStepDuration(step))) step.durationMs = end;
    }
    for (const id of current) {
      before.add(id);
      if (nodes.get(id).auxiliary && !step.guides?.includes(id)) hiddenGuides.add(id);
      else hiddenGuides.delete(id);
    }
  }
}
