import {svg} from './board-diagram.mjs';

export const writingFonts = {liujianmaocao: '流江毛笔草体', mashanzheng: '马善政楷体'};
const families = {liujianmaocao: 'LoomLiuJian', mashanzheng: 'LoomMaShan'};
const resolution = 144,
  baseline = 0.85,
  em = 0.88;
const rasters = new Map();
let penData;

async function loadJSON(file) {
  const response = await fetch('/vendor/board-writing/' + file);
  if (!response.ok) throw new Error('未能载入书写笔路');
  return response.json();
}

export function prepareWriting(font) {
  penData ??= Promise.all([loadJSON('medians.json.gz'), loadJSON('pen-paths.json')]).catch((error) => {
    penData = null;
    throw error;
  });
  return Promise.all([penData, document.fonts.load('32px ' + families[font])]);
}

// Positions are in em cells, with the first cell centred on the mark's world position.
function lines(mark) {
  return mark.text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => Array.from(line));
}

export function writingBounds(mark) {
  const rows = lines(mark),
    size = mark.writing.size;
  const across = Math.max(1, ...rows.map((row) => row.length)) - 1,
    down = rows.length - 1;
  const vertical = mark.writing.direction === 'vertical';
  return [
    [mark.x - size * (vertical ? down + 0.5 : 0.5), mark.y + size / 2],
    [mark.x + size * (vertical ? 0.5 : across + 0.5), mark.y - size * ((vertical ? across : down) + 0.5)],
  ];
}

export function renderWriting(mark, project, scale) {
  const {font, size, direction} = mark.writing,
    [x, y] = project([mark.x, mark.y]);
  const unit = size * scale,
    vertical = direction === 'vertical';
  const group = svg('g', {
    class: 'board-writing',
    role: 'img',
    'aria-label': mark.text,
    transform: 'translate(' + x + ' ' + y + ') scale(' + unit / resolution + ')',
  });
  const glyphs = [];
  for (const [row, chars] of lines(mark).entries())
    for (const [column, char] of chars.entries()) {
      const left = ((vertical ? -row : column) - 0.5) * resolution;
      const top = ((vertical ? column : row) - 0.5) * resolution;
      const node = svg('text', {
        x: left + resolution / 2,
        y: top + baseline * resolution,
        'text-anchor': 'middle',
        'font-size': em * resolution,
        'font-family': families[font] + ', serif',
      });
      node.textContent = char;
      group.append(node);
      glyphs.push({node, char, left, top});
    }
  const [first, last] = writingBounds(mark);
  group.prepend(
    svg('rect', {
      class: 'writing-hit',
      x: ((first[0] - mark.x) / size) * resolution,
      y: -resolution / 2,
      width: ((last[0] - first[0]) / size) * resolution,
      height: ((first[1] - last[1]) / size) * resolution,
    }),
  );
  group.writing = {font, glyphs, count: glyphs.length, index: glyphs.length, color: mark.color};
  return group;
}

// Match the textarea's scroll window to the first cell of the SVG. A vertical
// block starts on the right and its scrollLeft is negative towards the left.
export function positionWritingInput(layer, input, cell, reveal = true) {
  const vertical = input.style.writingMode === 'vertical-rl';
  const width = input.clientWidth, height = input.clientHeight;
  const origin = vertical ? cell / 2 - width : -cell / 2;
  const selection = layer.lastChild;
  selection.replaceChildren();
  const {selectionStart: start, selectionEnd: end, value} = input;
  // Selection offsets are UTF-16, while the saved writing uses one cell per code point.
  let offset = 0;
  for (const [row, line] of value.split('\n').entries()) {
    if (offset > end) break;
    if (offset + line.length >= start) {
      const first = Array.from(line.slice(0, Math.max(0, start - offset))).length;
      const last = Array.from(line.slice(0, end - offset)).length;
      const along = (first - .5) * cell, across = ((vertical ? -row : row) - .5) * cell;
      const length = (last - first) * cell;
      if (start === end) {
        // The textarea reserves empty cells, so a browser may see a zero-size
        // caret and skip scrolling it into view. Leave manual scrolling alone.
        if (reveal) {
          const keep = (scroll, extent, at, size) => Math.max(at + size - extent, Math.min(scroll, at));
          input.scrollLeft = keep(input.scrollLeft, width, (vertical ? across : along) - origin, vertical ? cell : 1);
          input.scrollTop = keep(input.scrollTop, height, (vertical ? along : across) + cell / 2, vertical ? 1 : cell);
        }
        const p = Math.min(along, (vertical ? input.scrollHeight : input.scrollWidth) - cell / 2 - .5);
        selection.append(svg('line', {class: 'writing-caret', x1: vertical ? across : p, y1: vertical ? p : across,
          x2: vertical ? across + cell : p, y2: vertical ? p : across + cell, stroke: input.style.color || 'var(--ink)'}));
      } else if (length) {
        selection.append(svg('rect', {x: vertical ? across : along, y: vertical ? along : across,
          width: vertical ? cell : length, height: vertical ? length : cell, fill: 'Highlight', opacity: .3}));
      }
    }
    offset += line.length + 1;
  }
  layer.setAttribute('viewBox', [input.scrollLeft + origin, input.scrollTop - cell / 2, width, height].join(' '));
}

// Assign each ink pixel a time along the pen's trajectory. The first flood stays inside
// the glyph, so adjacent strokes do not bleed across the white space between them.
function arrivalTimes(alpha, paths, bounds, calibrated) {
  const n = resolution,
    length = n * n,
    time = new Float32Array(length);
  time.fill(-1);
  const queue = new Int32Array(length);
  let tail = 0,
    clock = 0;
  const [left, top, width, height] = bounds;
  const axis = (value) => (calibrated ? value / 100 : 0.055 + (0.89 * value) / 100);
  for (const path of paths) {
    let prevX, prevY;
    for (let i = 0; i < path.length; i += 2) {
      const x = left + axis(path[i]) * width,
        y = top + axis(path[i + 1]) * height;
      const dx = i ? x - prevX : 0,
        dy = i ? y - prevY : 0,
        distance = Math.hypot(dx, dy);
      const ticks = Math.max(1, Math.ceil(distance));
      for (let t = 0; t <= ticks; t++) {
        const part = t / ticks,
          sx = Math.round(x - (1 - part) * dx),
          sy = Math.round(y - (1 - part) * dy);
        // Near the end of a taper the centreline can fall just outside the outline.
        let best = -1,
          bestDistance = 10;
        for (let oy = -3; oy <= 3; oy++)
          for (let ox = -3; ox <= 3; ox++) {
            const px = sx + ox,
              py = sy + oy,
              d = ox * ox + oy * oy,
              k = py * n + px;
            if (px >= 0 && px < n && py >= 0 && py < n && d < bestDistance && alpha[4 * k + 3]) {
              best = k;
              bestDistance = d;
            }
          }
        if (best >= 0 && time[best] < 0) {
          time[best] = clock + distance * part;
          queue[tail++] = best;
        }
      }
      clock += distance;
      prevX = x;
      prevY = y;
    }
    clock += 8; // lifted pen between strokes
  }
  const seeds = tail;
  if (!seeds) return null;
  const spread = (insideOnly, head) => {
    while (head < tail) {
      const k = queue[head++],
        x = k % n,
        y = Math.floor(k / n);
      for (let py = Math.max(0, y - 1); py <= Math.min(n - 1, y + 1); py++)
        for (let px = Math.max(0, x - 1); px <= Math.min(n - 1, x + 1); px++) {
          const p = py * n + px;
          if (time[p] >= 0 || (insideOnly && !alpha[4 * p + 3])) continue;
          time[p] = time[k] + 0.1;
          queue[tail++] = p;
        }
    }
  };
  spread(true, 0);
  spread(false, 0);
  const result = new Uint16Array(length);
  for (let i = 0; i < length; i++) result[i] = Math.min(65534, Math.round((time[i] / clock) * 65534));
  return result;
}

function raster(font, char, data) {
  const key = font + char;
  if (rasters.has(key)) return rasters.get(key);
  const custom = data[1][font]?.[char],
    paths = custom ?? data[0][char];
  if (!paths) return null;
  const n = resolution,
    canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.font = em * n + 'px ' + families[font] + ', serif';
  ctx.textAlign = 'center';
  ctx.fillText(char, n / 2, baseline * n);
  const alpha = ctx.getImageData(0, 0, n, n).data,
    pixels = [];
  let x0 = n,
    y0 = n,
    x1 = -1,
    y1 = -1;
  for (let k = 0; k < n * n; k++)
    if (alpha[4 * k + 3]) {
      const x = k % n,
        y = Math.floor(k / n);
      pixels.push(k);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  const times = arrivalTimes(alpha, paths, [x0, y0, x1 - x0, y1 - y0], !!custom);
  const frame = times ? {times, alpha, pixels} : null;
  if (rasters.size >= 96) rasters.delete(rasters.keys().next().value);
  rasters.set(key, frame);
  return frame;
}

export function paintWriting(group, fraction, data) {
  const state = group.writing;
  if (!state) return;
  const {glyphs, count, font} = state;
  const progress = fraction * count,
    index = Math.min(count, Math.floor(progress));
  if (index !== state.index) {
    const lo = Math.min(index, state.index),
      hi = Math.min(count - 1, Math.max(index, state.index));
    for (let i = lo; i <= hi; i++) {
      glyphs[i].node.style.visibility = i < index ? '' : 'hidden';
      glyphs[i].node.style.opacity = '';
    }
    state.index = index;
  }
  if (state.foreign) state.foreign.style.display = 'none';
  if (index >= count) return;
  const glyph = glyphs[index],
    part = progress - index;
  glyph.node.style.visibility = part ? '' : 'hidden';
  if (!part) return;
  const frame = data && raster(font, glyph.char, data);
  if (!frame) {
    glyph.node.style.opacity = String(part);
    return;
  }
  glyph.node.style.visibility = 'hidden';
  if (!state.foreign) {
    state.foreign = svg('foreignObject', {width: resolution, height: resolution, 'pointer-events': 'none'});
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = resolution;
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    state.foreign.append(canvas);
    group.append(state.foreign);
    state.ctx = canvas.getContext('2d');
    state.image = state.ctx.createImageData(resolution, resolution);
    state.colorValue = state.color || getComputedStyle(glyph.node).fill;
    state.ctx.fillStyle = state.colorValue;
    state.ctx.fillRect(0, 0, 1, 1);
    state.rgb = state.ctx.getImageData(0, 0, 1, 1).data.slice(0, 3);
  }
  state.foreign.style.display = '';
  state.foreign.setAttribute('x', glyph.left);
  state.foreign.setAttribute('y', glyph.top);
  const out = state.image.data;
  if (state.lastFrame !== frame) {
    out.fill(0);
    for (const k of frame.pixels) out.set(state.rgb, 4 * k);
    state.lastFrame = frame;
  }
  for (const k of frame.pixels)
    out[4 * k + 3] = frame.alpha[4 * k + 3] * Math.max(0, Math.min(1, (part * 65535 - frame.times[k]) / 850));
  state.ctx.putImageData(state.image, 0, 0);
}
