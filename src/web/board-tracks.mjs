// Track times are absolute within one step. A fade reveals its objects together;
// a drawing track gives each successive object its own interval.
export function* trackIntervals(track) {
  const count = track.objects.length, span = track.endMs - track.startMs;
  const fade = track.reveal === 'fade';
  for (const [index, id] of track.objects.entries()) {
    const startMs = fade ? track.startMs : track.startMs + span * index / count;
    const endMs = fade ? track.endMs : track.startMs + span * (index + 1) / count;
    yield {id, startMs, endMs, fade};
  }
}
