const presets = ['linear', 'ease-in', 'ease-out', 'ease-in-out'];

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

// Validation and playback use the same progress scale across the entire track.
export function* trackIntervals(track) {
  const count = track.objects.length, span = track.endMs - track.startMs;
  const fade = track.reveal === 'fade';
  for (const [index, id] of track.objects.entries()) {
    const startMs = track.startMs + span * onset(fade ? 0 : index / count, track.pace);
    const endMs = fade || index + 1 === count ? track.endMs :
      track.startMs + span * onset((index + 1) / count, track.pace);
    yield {id, startMs, endMs, fade};
  }
}
