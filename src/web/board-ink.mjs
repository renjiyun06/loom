import {Geometry, arcFraction} from './vendor/chord-geometry.mjs';

// Infinite lines have no intrinsic first pixel. Use the same board-space stroke on
// desktop, phone and the server so resizing cannot change the time of contact.
export function inkBounds(document, steps) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  function add(x, y) {
    bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
  }
  for (const v of new Geometry().load(document.geometry).evaluate().values()) {
    if (v?.kind === 'point') add(v.x, v.y);
    if (v?.r) { add(v.x - v.r, v.y - v.r); add(v.x + v.r, v.y + v.r); }
  }
  for (const step of steps) for (const m of step.motion ?? []) if ('x' in m) add(m.x, m.y);
  return bounds[0] <= bounds[2] ? bounds : [-1, -1, 1, 1];
}

export function lineStroke(line, bounds) {
  if (line.segment) return [line.x1, line.y1, line.x2, line.y2];
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  const ux = (line.x2 - line.x1) / length, uy = (line.y2 - line.y1) / length;
  const span = Math.max(1, bounds[2] - bounds[0], bounds[3] - bounds[1]);
  const middle = ((bounds[0] + bounds[2]) / 2 - line.x1) * ux + ((bounds[1] + bounds[3]) / 2 - line.y1) * uy;
  const lo = line.ray ? 0 : Math.min(0, middle - 1.15 * span), hi = Math.max(length, middle + 1.15 * span);
  return [line.x1 + lo * ux, line.y1 + lo * uy, line.x1 + hi * ux, line.y1 + hi * uy];
}

const near = (a, b) => Math.abs(a - b) <= 1e-8 + 8 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b));

export function coincide(a, b, bounds) {
  if (!a || !b || a.kind !== b.kind) return false;
  const same = (x, y) => near(x.x, y.x) && near(x.y, y.y);
  if (a.kind === 'point') return same(a, b);
  if (a.kind === 'circle' || a.kind === 'arc') return same(a, b) && near(a.r, b.r) &&
    (a.kind !== 'arc' || (near(Math.abs(a.sweep), Math.abs(b.sweep)) && [0, .5, 1].every(t =>
      contactFraction(b, {x: a.x + a.r * Math.cos(a.start + t * a.sweep), y: a.y + a.r * Math.sin(a.start + t * a.sweep)}, bounds) !== null)));
  if (a.kind !== 'line' || a.segment !== b.segment || !!a.ray !== !!b.ray) return false;
  const ends = v => [{x: v.x1, y: v.y1}, {x: v.x2, y: v.y2}];
  const [p, q] = ends(a), [r, s] = ends(b);
  if (a.segment) return (same(p, r) && same(q, s)) || (same(p, s) && same(q, r));
  if (a.ray) return same(p, r) && contactFraction(b, q, bounds) !== null;
  return [p, q].every(p => contactFraction(b, p, bounds) !== null);
}

export function contactFraction(curve, p, bounds) {
  if (!curve || !p) return null;
  let fraction;
  if (curve.kind === 'line') {
    const [x, y, x2, y2] = lineStroke(curve, bounds), dx = x2 - x, dy = y2 - y;
    const length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
    if (Math.abs((p.x - x) * uy - (p.y - y) * ux) > length * 1e-8) return null;
    fraction = ((p.x - x) * ux + (p.y - y) * uy) / length;
  } else if (curve.kind === 'circle' || curve.kind === 'arc') {
    if (Math.abs(Math.hypot(p.x - curve.x, p.y - curve.y) - curve.r) > 1e-8 * curve.r) return null;
    // SVG circles start at three o'clock and trace clockwise in screen space.
    fraction = curve.kind === 'arc' ? arcFraction(curve, p) : arcFraction({...curve, start: 0, sweep: -2 * Math.PI}, p);
  } else return null;
  return fraction >= -1e-8 && fraction <= 1 + 1e-8 ? Math.max(0, Math.min(1, fraction)) : null;
}
