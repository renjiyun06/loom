import {Geometry} from './vendor/chord-geometry.mjs';
import {svg, renderShape, renderConnector} from './board-diagram.mjs';

export class BoardScene extends HTMLElement {
  fitDocument(doc) {
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight;
    if (!doc || w < 1 || h < 1) return;
    const pts = [];
    for (const v of new Geometry().load(doc.geometry).evaluate().values())
      if (v?.kind === 'point') pts.push([v.x, v.y]);
    for (const m of doc.marks)
      if (m.type === 'text') pts.push([m.x, m.y]);
      else if (m.type === 'stroke') for (const p of m.points) pts.push(p);
      else if (m.type === 'shape')
        pts.push([m.x - m.width / 2, m.y - m.height / 2], [m.x + m.width / 2, m.y + m.height / 2]);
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
      Math.min(200, (w - 64) / Math.max(1, hiX - loX), (h - 62) / Math.max(1, hiY - loY)),
    );
    this.fitted = true;
  }

  screen([x, y]) {
    return [
      (x - this.center[0]) * this.scale + this.surface.clientWidth / 2,
      (this.center[1] - y) * this.scale + this.surface.clientHeight / 2,
    ];
  }

  renderDocument(doc, isSelected = () => false, resizeId = null) {
    const values = new Geometry().load(doc.geometry).evaluate(),
      fragment = document.createDocumentFragment(),
      points = [];
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight;
    const spacing = this.scale * 2 ** Math.ceil(Math.log2(14 / this.scale));
    const origin = this.screen([0, 0]);
    this.surface.style.backgroundSize = spacing + 'px ' + spacing + 'px';
    this.surface.style.backgroundPosition =
      (origin[0] % spacing) - spacing / 2 + 'px ' + ((origin[1] % spacing) - spacing / 2) + 'px';
    const item = (shape, object, point = false) => {
      shape.dataset.object = object.id;
      if (object.color) shape.style.setProperty('--board-color', object.color);
      if (object.fill) shape.style.setProperty('--board-fill', object.fill);
      if (isSelected(object.id)) shape.classList.add('selected');
      if (point) points.push(shape);
      else fragment.append(shape);
    };
    for (const node of doc.geometry.nodes) {
      const v = values.get(node.id);
      if (!v) continue;
      if (v.kind === 'point') {
        const [x, y] = this.screen([v.x, v.y]),
          group = svg('g', {class: 'board-point ' + (node.type === 'point' ? 'free' : 'derived')});
        group.append(svg('circle', {cx: x, cy: y, r: 13, class: 'hit'}), svg('circle', {cx: x, cy: y, r: 5}));
        if (isSelected(node.id)) group.append(svg('circle', {cx: x, cy: y, r: 8, class: 'diagram-selection'}));
        const label = svg('text', {x: x + 9, y: y - 8});
        label.textContent = node.label;
        group.append(label);
        item(group, node, true);
      } else {
        let attrs, tag;
        if (v.kind === 'line') {
          let [x1, y1] = this.screen([v.x1, v.y1]),
            [x2, y2] = this.screen([v.x2, v.y2]);
          if (!v.segment) {
            const dx = v.x2 - v.x1,
              dy = v.y1 - v.y2,
              len = Math.hypot(dx, dy);
            if (!len) continue;
            const ux = dx / len,
              uy = dy / len,
              t = (w / 2 - x1) * ux + (h / 2 - y1) * uy;
            x1 += t * ux;
            y1 += t * uy;
            const extent = w + h;
            x2 = x1 + extent * ux;
            y2 = y1 + extent * uy;
            x1 -= extent * ux;
            y1 -= extent * uy;
          }
          tag = 'line';
          attrs = {x1, y1, x2, y2};
        } else {
          tag = 'circle';
          const [cx, cy] = this.screen([v.x, v.y]);
          attrs = {cx, cy, r: v.r * this.scale};
        }
        const group = svg('g', {class: 'board-curve ' + (node.type === 'segment' ? 'edge' : 'construction')});
        group.append(svg(tag, {...attrs, class: 'hit'}), svg(tag, attrs));
        if (isSelected(node.id)) group.append(svg(tag, {...attrs, class: 'board-selected-path'}));
        item(group, node);
      }
    }
    const project = (p) => this.screen(p);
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
      } else if (mark.type === 'text') {
        const [x, y] = this.screen([mark.x, mark.y]);
        const t = svg('text', {x, y, class: 'board-annotation'});
        t.classList.toggle('board-handwriting', mark.appearance === 'sketch');
        t.textContent = mark.text;
        item(t, mark);
      } else {
        const p = svg(mark.fill ? 'polygon' : 'polyline', {
          points: mark.points.map((v) => this.screen(v).join(',')).join(' '),
          class: 'board-stroke',
        });
        item(p, mark);
      }
    }
    this.surface.replaceChildren(fragment, ...points);
  }
}
