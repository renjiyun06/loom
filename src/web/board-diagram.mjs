import rough from './vendor/rough-4.6.6.mjs';
import {paperUnit as unit} from './board-web.mjs';

export const shapes = {rectangle: '矩形', ellipse: '椭圆', diamond: '菱形'};
// Diagram paths are generated in local paper units. Panning and zooming only transform
// those paths, so the same sketch stays still and retains its stroke at every scale.
export {unit as paperUnit};
const generator = rough.generator();

export function svg(name, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}
function ink(group, path, mark) {
  if (mark.appearance !== 'sketch') {
    group.append(svg('path', {d: path, class: 'diagram-ink'}));
    return;
  }
  let seed = 1;
  for (const letter of mark.id) seed = (Math.imul(seed, 31) + letter.charCodeAt(0)) >>> 0;
  const drawing = generator.path(path, {
    seed: seed & 0x7fffffff || 1,
    roughness: 1.25,
    bowing: 1.1,
    strokeWidth: 1.4,
    preserveVertices: true,
  });
  for (const p of generator.toPaths(drawing))
    group.append(svg('path', {d: p.d, class: 'diagram-ink sketch'}));
}
function groupAt(mark, screen, scale, role) {
  const [x, y] = screen([mark.x, mark.y]);
  return svg('g', {
    class: 'diagram-' + role,
    transform: 'translate(' + x + ' ' + y + ') scale(' + scale / unit + ')',
  });
}
function shapePath(mark) {
  const a = (mark.width * unit) / 2,
    b = (mark.height * unit) / 2;
  if (mark.shape === 'ellipse')
    return `M ${-a} 0 a ${a} ${b} 0 1 0 ${2 * a} 0 a ${a} ${b} 0 1 0 ${-2 * a} 0 Z`;
  if (mark.shape === 'diamond') return `M 0 ${-b} L ${a} 0 0 ${b} ${-a} 0 Z`;
  return `M ${-a} ${-b} H ${a} V ${b} H ${-a} Z`;
}
const measure = document.createElement('canvas').getContext('2d');
const handwriting = getComputedStyle(document.documentElement).getPropertyValue('--board-handwriting').trim();
function labelNode(mark) {
  const label = svg('text', {
    'text-anchor': 'middle',
    'dominant-baseline': 'central',
    class: 'diagram-label',
  });
  const sketch = mark.appearance === 'sketch';
  if (mark.fill) {
    const [r, g, b] = mark.fill.slice(1).match(/../g).map((hex) => {
      const channel = parseInt(hex, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    // Use the label with the greater contrast against this shape's fill.
    label.style.fill = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff';
  }
  label.classList.toggle('board-handwriting', sketch);
  measure.font = '14px ' + (sketch ? handwriting : 'system-ui');
  const inset = mark.shape === 'diamond' ? 0.59 : 0.85;
  const available = mark.width * unit * inset;
  const maxRows = Math.max(1, Math.floor((mark.height * unit * inset) / 17));
  const lines = [''];
  for (const letter of mark.label) {
    const last = lines.length - 1;
    if (lines[last] && measure.measureText(lines[last] + letter).width > available) {
      if (lines.length >= maxRows) {
        lines[last] = lines[last].slice(0, -1) + '…';
        break;
      }
      lines.push(letter);
    } else lines[last] += letter;
  }
  lines.forEach((line, i) => {
    const span = svg('tspan', {x: 0, y: (i - (lines.length - 1) / 2) * 17});
    span.textContent = line;
    label.append(span);
  });
  return label;
}
export function renderShape(mark, screen, scale, selected, withHandle) {
  const g = groupAt(mark, screen, scale, 'shape'),
    path = shapePath(mark);
  if (mark.label) g.setAttribute('aria-label', mark.label);
  g.append(svg('path', {d: path, class: 'diagram-paper'}));
  ink(g, path, mark);
  if (mark.label) g.append(labelNode(mark));
  return frame(g, mark, scale, selected, withHandle);
}
export function renderImage(mark, screen, scale, selected, withHandle, images) {
  const g = groupAt(mark, screen, scale, 'image');
  const width = mark.width * unit, height = mark.height * unit;
  const image = svg('image', {class: 'diagram-paper', x: -width / 2, y: -height / 2, width, height,
    'pointer-events': 'all', 'aria-label': '粘贴的图片'});
  const unavailable = svg('text', {class: 'image-error', 'text-anchor': 'middle', 'dominant-baseline': 'central',
    'font-size': Math.min(15, height / 3, width / 8)});
  unavailable.textContent = '图片加载失败';
  image.onerror = () => g.classList.add('image-unavailable');
  g.append(image, unavailable);
  images?.attach(mark.asset, image);
  return frame(g, mark, scale, selected, withHandle);
}
function frame(g, mark, scale, selected, withHandle) {
  if (selected) {
    const gap = (3 * unit) / scale,
      x = (mark.width * unit) / 2 + gap,
      y = (mark.height * unit) / 2 + gap;
    g.append(svg('rect', {x: -x, y: -y, width: x * 2, height: y * 2, class: 'diagram-selection'}));
    if (withHandle) {
      const s = (8 * unit) / scale;
      g.append(svg('rect', {
        x: x - s / 2,
        y: y - s / 2,
        width: s,
        height: s,
        class: 'diagram-handle',
        'data-resize': 'true',
      }));
    }
  }
  return g;
}
export function renderConnector(mark, source, target, screen, scale, selected) {
  if (!source || !target) return null;
  const g = groupAt(source, screen, scale, 'connector');
  const dx = (target.x - source.x) * unit,
    dy = (source.y - target.y) * unit;
  const horizontal =
    Math.abs(dx) / (source.width + target.width) >= Math.abs(dy) / (source.height + target.height);
  const direction = Math.sign(horizontal ? dx : dy) || 1;
  let points;
  if (horizontal) {
    const start = (direction * source.width * unit) / 2,
      end = dx - (direction * target.width * unit) / 2,
      middle = (start + end) / 2;
    points = [
      [start, 0],
      [middle, 0],
      [middle, dy],
      [end, dy],
    ];
  } else {
    const start = (direction * source.height * unit) / 2,
      end = dy - (direction * target.height * unit) / 2,
      middle = (start + end) / 2;
    points = [
      [0, start],
      [0, middle],
      [dx, middle],
      [dx, end],
    ];
  }
  // A short arrowhead follows the last non-zero segment even when the nodes overlap.
  const end = points.at(-1),
    previous = points.findLast((p) => p[0] !== end[0] || p[1] !== end[1]);
  if (!previous) return g;
  const len = Math.hypot(end[0] - previous[0], end[1] - previous[1]);
  const ux = (end[0] - previous[0]) / len,
    uy = (end[1] - previous[1]) / len;
  const path = 'M ' + points.map((p) => p.join(' ')).join(' L ');
  const arrow =
    'M ' +
    [end[0] - ux * 9 - uy * 4, end[1] - uy * 9 + ux * 4].join(' ') +
    ' L ' +
    end.join(' ') +
    ' L ' +
    [end[0] - ux * 9 + uy * 4, end[1] - uy * 9 - ux * 4].join(' ');
  g.append(svg('path', {d: path, class: 'diagram-hit'}));
  ink(g, path, mark);
  const tip = svg('g', {class: 'diagram-arrowhead'});
  ink(tip, arrow, mark);
  g.append(tip);
  if (selected) g.append(svg('path', {d: path + ' ' + arrow, class: 'board-selected-path'}));
  return g;
}
