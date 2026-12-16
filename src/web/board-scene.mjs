import {Geometry} from './vendor/chord-geometry.mjs';
import {lineStroke} from './board-ink.mjs';
import {layoutBoardLabels} from './board-labels.mjs';
import {svg, renderShape, renderImage, renderConnector, paperUnit} from './board-diagram.mjs';
import {linkBounds, linkSize} from './board-web.mjs';
import {insideDisk, regionBounds} from './board-regions.mjs';
import {renderWriting, writingBounds} from './board-writing.mjs';
import {bodyPose, bodyToWorld, markOwners} from './board-bodies.mjs';

// Lay out the block once in paper pixels, then zoom the whole block, including blank rows.
export const textLineHeight = 20;
const textRows = mark => mark.text.split(/\r\n?|\n/);
const measure = document.createElement('canvas').getContext('2d');
export function textMetrics(font, rows = []) {
  measure.font = font;
  const {fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent} = measure.measureText('M');
  return {
    baseline: Math.floor((textLineHeight + ascent - descent) / 2),
    width: Math.max(0, ...rows.map(row => measure.measureText(row).width)),
  };
}
function textBounds(mark, style = getComputedStyle(document.documentElement)) {
  const rows = textRows(mark);
  const font = mark.appearance === 'sketch'
    ? '15px ' + style.getPropertyValue('--board-handwriting')
    : style.getPropertyValue('--weight-semibold') + ' 15px ' + style.getPropertyValue('--font-ui');
  const {baseline, width} = textMetrics(font, rows);
  const top = mark.y + baseline / paperUnit;
  return [[mark.x, top], [mark.x + width / paperUnit, top - rows.length * textLineHeight / paperUnit]];
}

function markExtent(m, style) {
  if (m.type === 'stroke') return m.points;
  if (m.type === 'connector') return [];
  if (m.type === 'web') m = linkBounds(m);
  const [[x0,y0],[x1,y1]] = m.type === 'text' ? (m.writing ? writingBounds(m) : textBounds(m, style)) :
    [[m.x-m.width/2,m.y-m.height/2],[m.x+m.width/2,m.y+m.height/2]];
  return [[x0,y0],[x0,y1],[x1,y0],[x1,y1]];
}

export function attachedExtent(mark, pose, style) {
  if (!pose) return [];
  // The transformed local bounding box also bounds large freehand strokes.
  const points = markExtent(mark, style), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return [Math.min(...xs),Math.max(...xs)].flatMap(x =>
    [Math.min(...ys),Math.max(...ys)].map(y => bodyToWorld(pose,[x,y])));
}

export function geometryBounds(values, include) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  for (const [id, v] of values) {
    if (include && !include(id)) continue;
    if (v?.kind === 'point') add(v.x, v.y);
    if (v?.segment) { add(v.x1, v.y1); add(v.x2, v.y2); }
    if (v?.kind === 'circle' || v?.kind === 'arc') { add(v.x - v.r, v.y - v.r); add(v.x + v.r, v.y + v.r); }
    if (v?.kind === 'polyline') for (const p of v.points) add(p.x, p.y);
    if (v?.kind === 'ellipse') {
      const dx = Math.hypot(v.rx * v.ux, v.ry * v.uy), dy = Math.hypot(v.rx * v.uy, v.ry * v.ux);
      add(v.x - dx, v.y - dy); add(v.x + dx, v.y + dy);
    }
  }
  return x0 <= x1 ? [[x0, y0], [x1, y1]] : [];
}

export class BoardScene extends HTMLElement {
  fitDocument(doc, geometryExtent, marks = doc?.marks, verticalInset = 31) {
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight;
    if (!doc || w < 1 || h < 1) return;
    // A blank sheet has nothing to fit. Start the first drawing at actual size.
    if (!doc.geometry?.nodes?.length && !marks.length && !geometryExtent?.length) {
      this.center = [0, 0];
      this.scale = paperUnit;
      this.fitted = true;
      return;
    }
    const values = (!geometryExtent || doc.bodies?.length) && new Geometry().load(doc.geometry).evaluate();
    const pts = geometryExtent ? [...geometryExtent] : geometryBounds(values), owners = markOwners(doc.bodies);
    const style = getComputedStyle(this.surface);
    for (const m of marks) {
      const body = owners.get(m.id);
      pts.push(...(body ? attachedExtent(m,bodyPose(body,values),style) : markExtent(m,style)));
    }
    // A scene made solely of infinite lines can still be located by its construction points.
    if (!pts.length && geometryExtent) pts.push(...geometryBounds(new Geometry().load(doc.geometry).evaluate()));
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
      Math.min(200, (w - 64) / Math.max(1, hiX - loX), (h - 2 * verticalInset) / Math.max(1, hiY - loY)),
    );
    // A board containing just bookmarks needn't magnify a single link to fill the canvas.
    if (!doc.geometry?.nodes?.length && marks.length && marks.every(m => m.type === 'web')) {
      const widest = Math.max(...marks.map(m => linkBounds(m).width));
      this.scale = Math.min(this.scale, linkSize.width / widest);
    }
    this.fitted = true;
  }

  screen([x, y]) {
    return [
      (x - this.center[0]) * this.scale + this.surface.clientWidth / 2,
      (this.center[1] - y) * this.scale + this.surface.clientHeight / 2,
    ];
  }

  geometryShape(node, v, selected = false) {
    if (!v) return null;
    if (v.kind === 'measure') return this.measureShape(node, v);
    const w = this.surface.clientWidth, h = this.surface.clientHeight;
    if (v.kind === 'point') {
      const [x, y] = this.screen([v.x, v.y]),
        group = svg('g', {class: 'board-point ' + (node.type === 'point' ? 'free' : 'derived')});
      group.append(svg('circle', {cx: x, cy: y, r: 13, class: 'hit'}), svg('circle', {cx: x, cy: y, r: 5}));
      if (selected) group.append(svg('circle', {cx: x, cy: y, r: 8, class: 'diagram-selection'}));
      const label = svg('text', {x: x + 9, y: y - 8, 'data-label-ax': x, 'data-label-ay': y});
      label.textContent = node.label;
      group.append(label);
      if (node.type === 'foot') return this.footShape(v, group);
      return group;
    } else {
      let attrs, tag;
      if (v.kind === 'line') {
        let [x1, y1] = this.screen([v.x1, v.y1]),
          [x2, y2] = this.screen([v.x2, v.y2]);
        if (!v.segment && this.inkBounds) {
          const [ax, ay, bx, by] = lineStroke(v, this.inkBounds);
          [x1, y1] = this.screen([ax, ay]); [x2, y2] = this.screen([bx, by]);
        } else if (!v.segment) {
          const dx = v.x2 - v.x1,
            dy = v.y1 - v.y2,
            len = Math.hypot(dx, dy);
          if (!len) return null;
          const ux = dx / len,
            uy = dy / len,
            t = (w / 2 - x1) * ux + (h / 2 - y1) * uy;
          x1 += t * ux;
          y1 += t * uy;
          const extent = w + h;
          x2 = x1 + extent * ux;
          y2 = y1 + extent * uy;
          if (v.ray) [x1, y1] = this.screen([v.x1, v.y1]);
          else { x1 -= extent * ux; y1 -= extent * uy; }
        }
        tag = 'line';
        attrs = {x1, y1, x2, y2};
      } else if (v.kind === 'arc') {
        const at = a => this.screen([v.x + v.r * Math.cos(a), v.y + v.r * Math.sin(a)]);
        const r = this.scale * v.r;
        tag = 'path';
        attrs = {d: 'M' + at(v.start) + ' A' + [r, r, 0, Math.abs(v.sweep) > Math.PI ? 1 : 0,
          v.sweep < 0 ? 1 : 0, ...at(v.start + v.sweep)].join(' '), fill: 'none'};
      } else if (v.kind === 'polyline') {
        tag = 'polyline';
        attrs = {points: v.points.map(p => this.screen([p.x, p.y]).join(',')).join(' '), fill: 'none'};
      } else {
        const [cx, cy] = this.screen([v.x, v.y]);
        if (v.kind === 'ellipse' && !v.ry) {
          tag = 'line';
          const dx = this.scale * v.rx * v.ux, dy = -this.scale * v.rx * v.uy;
          attrs = {x1: cx - dx, y1: cy - dy, x2: cx + dx, y2: cy + dy};
        } else if (v.kind === 'ellipse') {
          tag = 'ellipse';
          const angle = -Math.atan2(v.uy, v.ux) * 180 / Math.PI;
          attrs = {cx, cy, rx: v.rx * this.scale, ry: v.ry * this.scale, transform: `rotate(${angle} ${cx} ${cy})`};
        } else {
          tag = 'circle';
          attrs = {cx, cy, r: v.r * this.scale};
        }
      }
      const group = svg('g', {class: 'board-curve ' + (v.segment ? 'edge' : 'construction')});
      group.append(svg(tag, {...attrs, class: 'hit'}), svg(tag, attrs));
      if (selected) group.append(svg(tag, {...attrs, class: 'board-selected-path'}));
      return group;
    }
  }

  footShape(value, point) {
    const group = svg('g', {class: 'board-foot-construction'}), [x, y] = this.screen([value.x, value.y]);
    const line = (role, from) => {
      const [x1, y1] = this.screen(from);
      group.append(svg('line', {class: 'foot-' + role, x1, y1, x2: x, y2: y, pathLength: 1}));
    };
    if (value.extensionFrom) line('extension', value.extensionFrom);
    line('perpendicular', value.normalFrom);
    const [px, py] = this.screen(value.normalFrom), length = Math.hypot(px - x, py - y);
    if (length > 0) {
      const radius = Math.min(10, length / 2);
      const nx = (px - x) / length * radius, ny = (py - y) / length * radius;
      const [ux, uy] = value.baseDirection;
      const flip = value.extensionFrom && (value.extensionFrom[0] - value.x) * ux +
        (value.extensionFrom[1] - value.y) * uy < 0 ? -1 : 1;
      const bx = ux * radius * flip, by = -uy * radius * flip;
      point.prepend(svg('path', {class: 'foot-angle', d: `M${x+nx} ${y+ny}l${bx} ${by}l${-nx} ${-ny}`}));
    }
    group.append(point);
    return group;
  }

  measureShape(node, value) {
    const group = svg('g', {class: 'board-measure', 'data-measure-kind': node.type});
    const [x, y] = this.screen([value.x, value.y]);
    const path = d => group.append(svg('path', {d, class: 'measure-mark'}));
    const label = (at, suffix = '', anchor = [x,y]) => {
      const t = svg('text', {x: at[0], y: at[1], class: 'board-annotation', 'text-anchor': 'middle',
        'data-label-ax': anchor[0], 'data-label-ay': anchor[1]});
      const number = Number(value.value.toFixed(2));
      t.textContent = (node.label ? node.label + ' = ' : '') + number + suffix;
      group.append(t);
    };
    if (['angle', 'rightAngle', 'equalAngles'].includes(node.type)) {
      const angles = value.angles ?? [value];
      const count = node.type === 'equalAngles' ? node.count : 1;
      const base = node.type === 'rightAngle' ? 11 : 18;
      angles.forEach((angle, index) => {
        const [cx, cy] = this.screen([angle.x, angle.y]);
        const at = (a, r) => [cx + r * Math.cos(a), cy - r * Math.sin(a)];
        const end = angle.start + angle.sweep;
        const scale = Math.min(1, angle.armLength * this.scale * .45 / (base + 4*(count-1)));
        for (let i = 0; i < count; i++) {
          const r = (base + 4*i)*scale, first = at(angle.start,r), last = at(end,r);
          if (node.type === 'rightAngle') {
            path('M' + first + ' L' + [first[0] + last[0] - cx, first[1] + last[1] - cy] + ' L' + last);
          } else {
            group.append(svg('path', {class:'measure-mark', 'data-angle-index':index,
              d:'M' + first + ' A' + r + ' ' + r + ' 0 0 ' + (angle.sweep > 0 ? 0 : 1) + ' ' + last}));
          }
          if (node.type === 'angle') {
            const middle = angle.start + angle.sweep / 2;
            label(at(middle, r + 16), '°', at(middle, r));
          }
        }
      });
    } else {
      const at = (along, normal) => [x + along * value.ux + normal * value.uy, y - along * value.uy + normal * value.ux];
      if (node.type === 'length' || node.type === 'ratio') {
        label(at(0, node.type === 'length' ? -10 : 19));
      } else {
        for (let i = 0; i < node.count; i++) {
          const t = (i - (node.count - 1) / 2) * 5;
          path(node.type === 'ticks' ? 'M' + at(t, -5) + ' L' + at(t, 5) :
            'M' + at(t - 4, -4) + ' L' + at(t + 1, 0) + ' L' + at(t - 4, 4));
        }
      }
    }
    return group;
  }

  renderDocument(doc, isSelected = () => false, resizeId = null, showAuxiliary = false, keepMissing = false) {
    const values = new Geometry().load(doc.geometry).evaluate(),
      fragment = document.createDocumentFragment(),
      points = [];
    this.labelNodes = new Map(doc.geometry.nodes.map(n => [n.id,n]));
    const spacing = this.scale * 2 ** Math.ceil(Math.log2(14 / this.scale));
    const origin = this.screen([0, 0]);
    this.surface.style.backgroundSize = spacing + 'px ' + spacing + 'px';
    this.surface.style.backgroundPosition =
      (origin[0] % spacing) - spacing / 2 + 'px ' + ((origin[1] % spacing) - spacing / 2) + 'px';
    this.bodyObjects = new Map();
    const bound = new Set((doc.bodies ?? []).flatMap(body => [...body.marks, body.rim]));
    const item = (shape, object, point = false) => {
      shape.dataset.object = object.id;
      if (bound.has(object.id)) {
        this.bodyObjects.set(object.id, shape);
        shape.intrinsicTransform = shape.getAttribute('transform') ?? '';
      }
      if (object.color) shape.style.setProperty('--board-color', object.color);
      if (object.fill) shape.style.setProperty('--board-fill', object.fill);
      if (isSelected(object.id)) shape.classList.add('selected');
      if (point) points.push(shape);
      else fragment.append(shape);
    };
    const geometryColors = new Map(doc.geometry.nodes.map(n => [n.id, n.color]));
    for (const node of doc.geometry.nodes) {
      const value = values.get(node.id);
      if (!showAuxiliary && node.auxiliary) continue;
      const group = this.geometryShape(node, value, isSelected(node.id));
      if (group) {
        if (node.type === 'foot') {
          group.style.setProperty('--foot-normal', geometryColors.get(node.parents[0]) ?? 'var(--ink)');
          group.style.setProperty('--foot-extension', geometryColors.get(node.parents[1]) ?? 'var(--ink)');
        }
        item(group, node, value?.kind === 'point');
      }
      else if (keepMissing) item(svg('g'), node, !['line', 'segment', 'circle', 'parallel', 'perpendicular'].includes(node.type));
    }
    const project = (p) => this.screen(p);
    this.images?.retain(doc.marks);
    const nodes = new Map(doc.marks.filter((m) => m.type === 'shape').map((m) => [m.id, m]));
    for (const mark of doc.marks)
      if (mark.type === 'connector') {
        const group = renderConnector(mark, nodes.get(mark.from), nodes.get(mark.to), project, this.scale, isSelected(mark.id));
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
            isSelected(mark.id),
            mark.id === resizeId,
          ),
          mark,
        );
      } else if (mark.type === 'image') {
        item(renderImage(mark, project, this.scale, isSelected(mark.id), mark.id === resizeId, this.images), mark);
      } else if (mark.type === 'web') {
        const bounds = linkBounds(mark);
        const [x,y] = project([bounds.x, bounds.y]), w = bounds.width * this.scale, h = bounds.height * this.scale;
        const box = {x: x-w/2, y: y-h/2, width: w, height: h};
        // The editor paints the actual link in HTML. Keep only its measurable
        // bounds in the SVG for marquee and group selection.
        if (this.webPages) {
          item(svg('rect', {...box, visibility: 'hidden', 'aria-hidden': 'true'}), mark);
          continue;
        }
        const group = svg('g'), host = new URL(mark.url).host;
        const label = svg('text', {x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central',
          'font-size': Math.min(h / 3, w / (host.length + 2), 16), fill: 'var(--ink)'});
        label.textContent = host;
        group.append(svg('rect', {...box, rx: Math.min(8, h/12),
          fill: 'var(--surface)', stroke: 'var(--line)'}), label);
        item(group, mark);
      } else if (mark.type === 'text') {
        if (mark.writing) {
          item(renderWriting(mark, project, this.scale), mark);
          continue;
        }
        const [x, y] = this.screen([mark.x, mark.y]);
        const t = svg('text', {x: 0, y: 0, class: 'board-annotation',
          transform: 'translate(' + x + ' ' + y + ') scale(' + this.scale / paperUnit + ')'});
        t.classList.toggle('board-handwriting', mark.appearance === 'sketch');
        const lines = textRows(mark);
        if (lines.length === 1) t.textContent = mark.text;
        else {
          t.setAttribute('aria-label', mark.text);
          lines.forEach((line, index) => {
            // Absolute baselines preserve blank rows without adding placeholder characters.
            if (!line) return;
            const span = svg('tspan', {x: 0, y: index * textLineHeight});
            span.textContent = line;
            t.append(span);
          });
        }
        item(t, mark);
      } else if (mark.region) {
        const pts = mark.points.map(project);
        const shape = svg('polygon', {points: pts.map(p => p.join(',')).join(' '),
          class: 'board-stroke board-region', 'aria-label': mark.region.title});
        const title = svg('title');
        title.textContent = mark.region.title + ' · 双击进入互动';
        shape.append(title);
        item(shape, mark);
        if (!this.regions) {
          // Previews identify a playable surface without running the embedded page.
          const bounds = regionBounds(pts);
          if (bounds) {
            const {left, top, width, height} = bounds, y = top-height;
            const safe = insideDisk(pts.map(([u,v]) => [u-left,v-y]), width, height);
            const a = Math.min(14, safe.radius * .45);
            fragment.append(svg('path', {d: 'M-0.55 -0.8 L0.8 0 L-0.55 0.8 Z', fill: 'white',
              transform: 'translate(' + (left+safe.x) + ' ' + (y+safe.y) + ') scale(' + a + ')'}));
          }
        }
        if (mark.id === resizeId) {
          const x = Math.max(...pts.map(p => p[0])), y = Math.max(...pts.map(p => p[1]));
          fragment.append(svg('rect', {x: x-5, y: y-5, width: 10, height: 10,
            class: 'diagram-handle', 'data-object': mark.id, 'data-resize': 'true'}));
        }
      } else {
        const p = svg(mark.fill ? 'polygon' : 'polyline', {
          points: mark.points.map((v) => this.screen(v).join(',')).join(' '),
          class: 'board-stroke',
        });
        item(p, mark);
      }
    }
    this.surface.replaceChildren(fragment, ...points);
    this.poseBodies(doc, values);
  }

  poseBodies(doc, values) {
    for (const body of doc.bodies ?? []) {
      const pose = bodyPose(body, values);
      if (!pose) continue;
      const [x,y] = this.screen([pose.x,pose.y]), [zeroX,zeroY] = this.screen([0,0]);
      const rim = this.bodyObjects.get(body.rim);
      if (rim) for (const circle of rim.querySelectorAll('circle'))
        circle.setAttribute('transform', 'rotate('+(-Math.atan2(pose.s,pose.c)*180/Math.PI)+' '+x+' '+y+')');
      const {c,s} = pose;
      const matrix = 'matrix('+[c,-s,s,c,x-c*zeroX-s*zeroY,y+s*zeroX-c*zeroY].join(' ')+')';
      for (const id of body.marks) {
        const node = this.bodyObjects.get(id);
        if (node) node.setAttribute('transform', matrix+' '+node.intrinsicTransform);
      }
    }
  }

  layoutLabels() {
    if (this.labelNodes?.size || this.labelKey?.isConnected) layoutBoardLabels(this);
  }
}
