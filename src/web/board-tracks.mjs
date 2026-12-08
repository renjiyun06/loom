const presets = ['linear', 'ease-in', 'ease-out', 'ease-in-out'];
export const playbackRate = 1.25;
export const defaultStepDuration = step =>
  Math.max(2200, Math.min(6500, step.caption.length * 90), step.objects.length * 550 + 1000) / playbackRate;
export const orderedDrawingDuration = duration => Math.max(duration / 2, duration - 700 / playbackRate);

export function motionFrame({id, from, to}, fraction, state) {
  const value = {};
  for (const key of Object.keys(to)) value[key] = from[key] * (1 - fraction) + to[key] * fraction;
  state.set(id, value);
}

function actionProgress(action, elapsed, transition, reduced) {
  const start = action.startMs ?? 0, end = action.endMs ?? transition;
  if (elapsed < start) return 0;
  if (reduced || elapsed >= end) return 1;
  return pacedProgress((elapsed - start) / (end - start), action.pace);
}

export function applyGeometryFrame(changes, folds, elapsed, transition, state, reduced = false) {
  const progress = action => actionProgress(action, elapsed, transition, reduced);
  for (const change of changes) motionFrame(change, progress(change), state);
  for (const [id, fold] of folds) state.set(id, {foldProgress: progress(fold)});
}

// Drawing and the save-time check use the same pen positions, including holds.
export function footFrame(plan, time, outside) {
  const extension = actionProgress(plan.extension, time);
  const perpendicular = actionProgress(plan.perpendicular, time);
  const ready = time >= (plan.inputsReadyMs ?? 0) && (!outside || extension === 1) && perpendicular === 1;
  return {extension, perpendicular, showPoint: ready && time >= (plan.pointAtMs ?? 0)};
}

export function validPace(pace) {
  if (presets.includes(pace)) return true;
  return Array.isArray(pace) && pace.length >= 2 && pace.length <= 128 &&
    pace.every((pair, i) => Array.isArray(pair) && pair.length === 2 &&
      pair.every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
      (!i || (pair[0] > pace[i - 1][0] && pair[1] >= pace[i - 1][1]))) &&
    pace[0].every(n => n === 0) && pace.at(-1).every(n => n === 1);
}

export function pacedProgress(time, pace) {
  if (time <= 0) return 0;
  if (time >= 1) return 1;
  if (pace === 'ease-in') return time * time;
  if (pace === 'ease-out') return time * (2 - time);
  if (pace === 'ease-in-out') return time * time * (3 - 2 * time);
  if (!Array.isArray(pace)) return time;
  const i = pace.findIndex(([t]) => t >= time);
  const [a, p] = pace[i - 1], [b, q] = pace[i];
  if (time === b) return q;
  return p + (q - p) * ((time - a) / (b - a));
}

// Return the end of any hold at this progress, when the next object actually starts.
export function onset(progress, pace) {
  if (progress >= 1) return 1;
  if (Array.isArray(pace)) {
    const i = pace.findIndex(([, p]) => p > progress);
    const [a, p] = pace[i - 1], [b, q] = pace[i];
    return a + (b - a) * ((progress - p) / (q - p));
  }
  if (!progress || !pace || pace === 'linear') return progress;
  if (pace === 'ease-in') return Math.sqrt(progress);
  if (pace === 'ease-out') return 1 - Math.sqrt(1 - progress);
  return 0.5 - Math.sin(Math.asin(1 - 2 * progress) / 3);
}

// On a plateau the ink first touches its target at the beginning of the hold.
export function trackContact(track, id, fraction) {
  let progress = (track.objects.indexOf(id) + fraction) / track.objects.length;
  if (Array.isArray(track.pace)) {
    const knot = track.pace.find(([, p]) => Math.abs(p - progress) < 1e-12);
    if (knot) progress = knot[1];
  }
  let t = onset(progress, track.pace);
  if (Array.isArray(track.pace)) {
    const i = track.pace.findIndex(([, p]) => p >= progress);
    if (i === 0) t = 0;
    else {
      const [a, p] = track.pace[i - 1], [b, q] = track.pace[i];
      t = a + (b - a) * ((progress - p) / (q - p));
    }
  }
  const ms = track.startMs + (track.endMs - track.startMs) * t;
  return Math.abs(ms - Math.round(ms)) < 1e-8 ? Math.round(ms) : ms;
}

// Validation and playback use the same progress scale across the entire track.
export function* trackIntervals(track) {
  if (track.construction) {
    const pens = [track.construction.extension, track.construction.perpendicular];
    const startMs = Math.min(...pens.map(pen => pen.startMs + (pen.endMs - pen.startMs) * onset(0, pen.pace)));
    yield {id: track.objects[0], startMs, endMs: track.endMs, fade: false};
    return;
  }
  const count = track.objects.length, span = track.endMs - track.startMs;
  const fade = track.reveal === 'fade';
  for (const [index, id] of track.objects.entries()) {
    const startMs = track.startMs + span * onset(fade ? 0 : index / count, track.pace);
    const endMs = fade || index + 1 === count ? track.endMs :
      track.startMs + span * onset((index + 1) / count, track.pace);
    yield {id, startMs, endMs, fade};
  }
}
