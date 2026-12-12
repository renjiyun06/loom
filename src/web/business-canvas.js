import { describeHandoff } from "./business-playback.js";
import { createDepthView } from "./business-depth.js";
import { CARD_TAB_ROW_HEIGHT, SESSION_ACTIVITY_TOP, WORKER_METRICS_HEIGHT } from "./business-components.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const CANVAS_BUTTON = ".bc-voice-button, .bc-keyboard-button, .bc-code-token, .bc-summary-slot button";
const LAYOUT_KEY = "loom.business-canvas.layout.v1";
const MAX_COORD = 100000;
// A port extends 15 units from its card and routes clear neighbouring cards by 7.
const CARD_CLEARANCE = 24;
const BADGE_INSET = 88, BADGE_RISE = 20;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const validCoord = value => Number.isFinite(value) && Math.abs(value) <= MAX_COORD;
let canvasCount = 0;

function element(tag, attributes = {}, content) {
  const result = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) result.setAttribute(name, value);
  if (content != null) result.textContent = content;
  return result;
}

function loadLayout() {
  const positions = new Map();
  let camera = null, fullView = false;
  try {
    const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY));
    if (Array.isArray(saved?.nodes)) {
      for (const entry of saved.nodes.slice(0, 1000)) {
        if (Array.isArray(entry) && typeof entry[0] === "string" &&
            entry.length === 3 && entry.slice(1).every(validCoord)) {
          positions.set(entry[0], [entry[1], entry[2]]);
        }
      }
    }
    const view = saved?.view;
    fullView = saved?.fullView === true;
    if (view && validCoord(view.x) && validCoord(view.y) &&
        Number.isFinite(view.scale) && view.scale >= 0.1 && view.scale <= 4) camera = view;
  } catch { /* The canvas can be used with browser storage disabled. */ }
  return { positions, camera, fullView };
}

const vectors = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
const opposite = { left: "right", right: "left", top: "bottom", bottom: "top" };
const sideAliases = { n: "top", s: "bottom", e: "right", w: "left", north: "top",
  south: "bottom", east: "right", west: "left" };
function sideName(value) {
  const name = String(value ?? "").toLowerCase();
  return Object.hasOwn(vectors, name) ? name : sideAliases[name];
}
function portPoint(n, side, fraction) {
  const t = Number.isFinite(fraction) ? clamp(fraction, 0, 1) : 0.5;
  const notch = Math.min(10, n.height/6);
  // Port fractions belong to the graph layout. Expanding a detail only moves the perimeter.
  if (side === "left" || side === "right") {
    const leftInset = n.kind === "component" ? 5 : 0;
    return [n.x + (side === "right" ? n.width : leftInset), n.y + n.data.height * t];
  }
  const x = n.data.width * t;
  let y = side === "bottom" ? n.height : 0;
  if (side === "bottom" && n.kind === "session") {
    y -= notch;
    if (x >= 24 && x <= 34) y += (34-x)/10 * notch;
  }
  if (side === "top" && n.kind === "project") y += clamp(x - Math.min(44, n.width * .32), 0, notch);
  if (side === "top" && n.kind === "document") y += Math.max(0, x-(n.width-14));
  return [n.x + x, n.y + y];
}
function stub(p, side, n) {
  const [dx, dy] = vectors[side];
  const x = dx ? n.x + (dx > 0 ? n.width : 0) : p[0];
  const y = dy ? n.y + (dy > 0 ? n.height : 0) : p[1];
  return [x + dx * 15, y + dy * 15];
}
function rectangle(n, pad = 0) {
  return [n.x - pad, n.y - pad, n.x + n.width + pad, n.y + n.height + pad];
}
function crosses(a, b, box) {
  const [l, t, r, d] = box;
  return a[0] === b[0]
    ? a[0] > l && a[0] < r && Math.max(a[1], b[1]) > t && Math.min(a[1], b[1]) < d
    : a[1] > t && a[1] < d && Math.max(a[0], b[0]) > l && Math.min(a[0], b[0]) < r;
}
function simplify(points) {
  const out = [];
  for (const p of points) {
    // A detour can approach a waypoint from its far side. Remove the retraced
    // part as well as straight-through points, including a complete out-and-back.
    while (out.length >= 2) {
      const a = out.at(-2), b = out.at(-1);
      if (!(p[0] === b[0] && b[0] === a[0]) && !(p[1] === b[1] && b[1] === a[1])) break;
      out.pop();
    }
    const last = out.at(-1);
    if (!last || p[0] !== last[0] || p[1] !== last[1]) out.push(p);
  }
  return out;
}
const distance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
function sortNumbers(values) {
  return [...new Set(values)].sort((a, b) => a - b);
}

// A sparse orthogonal grid supplies additional bends when an intervening node
// obstructs both direct elbows. Grid lines coincide with padded node borders.
function routeSegment(a, b, blocks) {
  const clear = (p, q) => !blocks.some(box => crosses(p, q, box));
  if ((a[0] === b[0] || a[1] === b[1]) && clear(a, b)) return [a, b];
  for (const elbow of [[b[0], a[1]], [a[0], b[1]]]) {
    if (clear(a, elbow) && clear(elbow, b)) return [a, elbow, b];
  }
  const xs = sortNumbers([a[0], b[0], ...blocks.flatMap(box => [box[0], box[2]])]);
  const ys = sortNumbers([a[1], b[1], ...blocks.flatMap(box => [box[1], box[3]])]);
  const queue = [];
  const best = new Map();
  function visit(x, y, axis, cost, previous) {
    const key = (x * ys.length + y) * 3 + axis;
    if ((best.get(key) ?? Infinity) <= cost) return;
    best.set(key, cost);
    const p = [xs[x], ys[y]];
    queue.push({ x, y, p, axis, cost, key, estimate: cost + distance(p, b), previous });
  }
  visit(xs.indexOf(a[0]), ys.indexOf(a[1]), 0, 0, null);
  while (queue.length) {
    let ix = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].estimate < queue[ix].estimate) ix = i;
    const current = queue[ix];
    queue[ix] = queue.at(-1);
    queue.pop();
    if (current.cost !== best.get(current.key)) continue;
    if (distance(current.p, b) === 0) {
      const path = [];
      for (let step = current; step; step = step.previous) path.push(step.p);
      return simplify(path.reverse());
    }
    for (const [dx, dy] of [[1,0], [-1,0], [0,1], [0,-1]]) {
      const x = current.x + dx, y = current.y + dy;
      if (x < 0 || y < 0 || x >= xs.length || y >= ys.length) continue;
      const p = [xs[x], ys[y]], axis = dx ? 1 : 2;
      if (clear(current.p, p)) visit(x, y, axis, current.cost + distance(current.p, p) +
        (current.axis && current.axis !== axis ? 12 : 0), current);
    }
  }
  // Overlapping nodes can enclose a port. Keep the connection visible and orthogonal.
  return [a, [b[0], a[1]], b];
}

// Children on the right share a trunk in the gap between their live perimeters.
// Prefer the authored spacing, then the nearest clear lane along an obstacle.
function branchLanes(edges, nodes, blocks) {
  const groups = new Map(), lanes = new Map();
  for (const e of edges) {
    const parent = nodes.get(e.source), child = nodes.get(e.target);
    if (!e.branchOffset || !parent || !child || child.x < parent.x + parent.width + 30) continue;
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push({edge: e, port: stub(portPoint(child, "left", e.toPort), "left", child)});
  }
  for (const [parent, children] of groups) {
    const start = stub(portPoint(parent, "right", .5), "right", parent);
    const endX = Math.min(...children.map(child => child.port[0]));
    const preferred = clamp(parent.x + parent.width + children[0].edge.branchOffset, start[0], endX);
    const ys = [start[1], ...children.map(child => child.port[1])];
    const top = Math.min(...ys), bottom = Math.max(...ys);
    const xs = sortNumbers([preferred, start[0], endX, ...blocks.flatMap(b => [b[0], b[2]])])
      .filter(x => x >= start[0] && x <= endX).sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
    const lane = xs.find(x => !blocks.some(box =>
      crosses(start, [x, start[1]], box) || crosses([x, top], [x, bottom], box)));
    if (lane == null) continue;
    for (const {edge, port} of children) {
      if (!blocks.some(box => crosses([lane, port[1]], port, box))) lanes.set(edge, lane);
    }
  }
  return lanes;
}

function edgeRoute(edge, source, target, blocks, useVia, lane) {
  const dx = target.x + target.width / 2 - source.x - source.width / 2;
  const dy = target.y + target.height / 2 - source.y - source.height / 2;
  const defaultSide = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "right" : "left")
    : (dy >= 0 ? "bottom" : "top");
  const from = sideName(edge.fromSide) || defaultSide;
  const to = sideName(edge.toSide) || (source.id === target.id ? "top" : opposite(defaultSide));
  const a = portPoint(source, from, edge.fromPort), b = portPoint(target, to, edge.toPort);
  const waypoints = [stub(a, from, source)];
  if (lane != null) {
    waypoints.push([lane, a[1]], [lane, b[1]]);
  } else if (useVia && Array.isArray(edge.via)) {
    const supplied = edge.via.filter(p => Array.isArray(p) && p.length === 2 && p.every(validCoord));
    if (!supplied.some(([x,y]) => blocks.some(([l,t,r,b]) => x > l && x < r && y > t && y < b)))
      waypoints.push(...supplied);
  }
  waypoints.push(stub(b, to, target));
  const points = [a];
  for (let i = 1; i < waypoints.length; i++)
    points.push(...routeSegment(waypoints[i - 1], waypoints[i], blocks));
  return simplify([...points, b]);
}

function labelPoint(points, ink, obstacles) {
  let best = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const axis = a[1] === b[1] ? 0 : 1, cross = 1 - axis;
    const start = Math.min(a[axis], b[axis]), end = Math.max(a[axis], b[axis]);
    const events = [[start, 0], [end, 0]];
    // Sweeping the label's anchor along this segment finds even a narrow free span.
    for (const box of obstacles) {
      if (a[cross] + ink[cross + 2] <= box[cross] || a[cross] + ink[cross] >= box[cross + 2]) continue;
      const lo = Math.max(start, box[axis] - ink[axis + 2]);
      const hi = Math.min(end, box[axis + 2] - ink[axis]);
      if (lo < hi) events.push([lo, 1], [hi, -1]);
    }
    events.sort((a, b) => a[0] - b[0]);
    let cost = 0;
    for (let j = 0; j < events.length - 1; j++) {
      const [lo, delta] = events[j], hi = events[j + 1][0];
      cost += delta;
      if (lo === hi || cost) continue;
      const mid = (lo + hi) / 2;
      const overhang = Math.max(0, start - mid - ink[axis], mid + ink[axis + 2] - end);
      const score = overhang * 2 + axis * 25 - Math.min(150, hi - lo) / 8;
      if (!best || score < best.score) best = { x: axis === 0 ? mid : a[0], y: axis === 1 ? mid : a[1], score };
    }
  }
  // A short or shared trunk can have no free space on the line. Sweep away
  // from its segments to the nearest free label box and keep a leader to it.
  if (!best) {
    for (let i = 1; i < Math.max(2, points.length); i++) {
      const a = points[i - 1], b = points[i] ?? a;
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const axis = a[0] === b[0] ? 0 : 1, cross = 1 - axis;
      const aligned = obstacles.filter(box => mid[cross] + ink[cross+2] > box[cross] &&
        mid[cross] + ink[cross] < box[cross+2]);
      for (const sign of [-1, 1]) {
        const spans = aligned.map(box => {
          const lo = box[axis] - ink[axis+2] - mid[axis], hi = box[axis+2] - ink[axis] - mid[axis];
          return sign > 0 ? [lo, hi] : [-hi, -lo];
        }).sort((a, b) => a[0] - b[0]);
        let offset = 0;
        for (const [lo, hi] of spans) {
          if (lo > offset) break;
          if (hi >= offset) offset = hi + 1;
        }
        const end = [...mid];
        end[axis] += sign * offset;
        const crossings = obstacles.filter(box => crosses(mid, end, box)).length;
        const score = offset + crossings * 24;
        if (!best || score < best.score) best = {x: end[0], y: end[1], anchor: mid, score};
      }
    }
  }
  const {x, y, anchor} = best ?? {x: points[0][0], y: points[0][1]};
  return {x, y, anchor, box: [x + ink[0], y + ink[1], x + ink[2], y + ink[3]]};
}

const glyphs = {
  channel: "mail", session: "message-square-text", component: "component",
  project: "folder", records: "database", document: "file-text",
};
function outline(node) {
  const w = node.width, h = node.height;
  const notch = Math.min(10, h/6), corner = Math.min(7, h/5);
  switch (node.kind) {
    case "session":
      return ["M" + corner + " 0H" + (w-corner) + "Q" + w + " 0 " + w + " " + corner +
        "V" + (h-notch-corner) + "Q" + w + " " + (h-notch) + " " + (w-corner) + " " + (h-notch) +
        "H34L24 " + h + "V" + (h-notch) + "H" + corner + "Q0 " + (h-notch) + " 0 " +
        (h-notch-corner) + "V" + corner + "Q0 0 " + corner + " 0Z", null, 0, h-notch];
    case "project": {
      const tab = Math.min(44, w * 0.32);
      return ["M0 0H" + tab + "L" + (tab+notch) + " " + notch + "H" + w + "V" + h + "H0Z",
        "M0 " + notch + "H" + (tab+notch), notch, h];
    }
    case "records": {
      const rimControlY = notch * 2.4;
      return ["M0 " + notch + "Q0 0 " + (w/2) + " 0T" + w + " " + notch +
        "V" + (h-notch) + "Q" + w + " " + h + " " + (w/2) + " " + h + "T0 " + (h-notch) + "Z",
        "M0 " + notch + "Q" + (w/2) + " " + rimControlY + " " + w + " " + notch,
        (notch + rimControlY) / 2, h-notch];
    }
    case "document":
      return ["M0 0H" + (w-14) + "L" + w + " 14V" + h + "H0Z", "M" + (w-14) + " 0V14H" + w];
    case "component":
      return ["M5 0H" + w + "V" + h + "H5Z",
        "M0 " + (h*0.25) + "H10V" + (h*0.25+5) + "H0ZM0 " + (h*0.65) + "H10V" + (h*0.65+5) + "H0Z"];
    default:
      return ["M" + corner + " 0H" + (w-corner) + "Q" + w + " 0 " + w + " " + corner +
        "V" + (h-corner) + "Q" + w + " " + h + " " + (w-corner) + " " + h + "H" + corner +
        "Q0 " + h + " 0 " + (h-corner) + "V" + corner + "Q0 0 " + corner + " 0Z"];
  }
}
function fitText(element, available) {
  if (element.getComputedTextLength() <= available) return;
  const chars = Array.from(element.textContent);
  let lower = 0, upper = chars.length;
  while (lower < upper) {
    const mid = Math.ceil((lower + upper) / 2);
    element.textContent = chars.slice(0, mid).join("") + "…";
    if (element.getComputedTextLength() <= available) lower = mid;
    else upper = mid - 1;
  }
  element.textContent = chars.slice(0, lower).join("") + "…";
}
const VOICE_BUTTON_SIZE = 44;
const SESSION_HEADER_HEIGHT = 48;
const MIC_CENTER_INSET = VOICE_BUTTON_SIZE / 2 + 6;

function createSessionControl(node, keyboard, activate) {
  const slot = element("foreignObject", {width: VOICE_BUTTON_SIZE, height: VOICE_BUTTON_SIZE});
  const button = document.createElement("button");
  button.type = "button";
  if (node.sessionId === "main") button.id = keyboard ? "businessKeyboardButton" : "businessRecordButton";
  button.dataset.session = node.sessionId;
  button.className = keyboard ? "bc-keyboard-button" : "bc-voice-button";
  button.setAttribute("aria-label", node.title + (keyboard ? "键盘输入" : "语音输入"));
  button.setAttribute("aria-controls", keyboard ? "businessSessionChat" : "businessVoicePanel");
  button.setAttribute("aria-expanded", "false");
  button.append(LoomIcons.create(keyboard ? "keyboard" : "mic"));
  button.addEventListener("click", () => activate(button.dataset.session));
  slot.append(button);
  return slot;
}

// The right end of the top border stays clear of the main session's incoming links.
function createCodeTokenBadge(node, readOnly) {
  // Phone overviews fit the entire graph. Use the otherwise inert card as the tap target.
  const slot = element("foreignObject", {x: readOnly ? 0 : node.width - BADGE_INSET, y: -BADGE_RISE,
    width: readOnly ? node.width : 80, height: readOnly ? node.height + BADGE_RISE : BADGE_RISE + 2});
  const button = document.createElement("button");
  button.type = "button";
  button.className = "bc-code-token";
  const label = document.createElement("span");
  label.textContent = "代码修改权";
  button.append(label);
  button.setAttribute("aria-label", node.sessionId + " 持有代码修改权，打开全局设置");
  button.setAttribute("aria-controls", "globalSettingsDialog");
  button.setAttribute("aria-haspopup", "dialog");
  button.addEventListener("click", node.openCodeToken);
  slot.append(button);
  return slot;
}

function centerVertically(item, middle) {
  const box = item.getBBox();
  item.setAttribute("transform", "translate(0 " + (middle - box.y - box.height / 2) + ")");
}

// Keep the full count in each column, even when the queue grows beyond the
// usual digit count. Only exceptionally wide numbers need horizontal fitting.
function drawCallMetrics(drawing, metrics, left, right, top) {
  const row = element("g", {class: "bc-call-metrics", "text-anchor": "middle", "dominant-baseline": "central"});
  drawing.append(row);
  const width = (right - left) / metrics.length;
  metrics.forEach(([label, value], index) => {
    const x = left + (index + .5) * width;
    const number = element("text", {class: "bc-call-value", x, y: top + 21}, value);
    row.append(element("text", {x, y: top}, label), number);
    if (number.getComputedTextLength() > width - 4) {
      number.setAttribute("textLength", width - 4);
      number.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
  });
}

function drawSessionInfo(drawing, node) {
  const {model, effort, fast, context} = node.sessionInfo;
  const inset = 14, gap = 7;
  // Pool workers have no microphone or keyboard controls. Use that space for
  // two metric rows without moving the activity tabs or resizing the card.
  const info = element("text", {class: "bc-session-info", x: inset, y: node.callMetrics ? 45 : SESSION_HEADER_HEIGHT + 16});
  const name = element("tspan", {}, model);
  info.append(name);
  drawing.append(info);
  let modelWidth = node.data.width - 2 * inset;
  for (const field of fast ? [effort, "Fast", context] : [effort, context]) {
    const value = element("tspan", {dx: gap}, field);
    info.append(value);
    modelWidth -= gap + value.getComputedTextLength();
  }
  fitText(name, modelWidth);
  if (node.callMetrics) {
    drawCallMetrics(drawing, node.callMetrics, inset, node.data.width - inset, SESSION_ACTIVITY_TOP - 11);
  } else if (node.callSummary) {
    const counts = element("text", {class: "bc-session-info", x: inset, y: SESSION_ACTIVITY_TOP + 14}, node.callSummary);
    drawing.append(counts);
    fitText(counts, node.data.width - 2 * inset);
  }
}

function activityTop(node) {
  return SESSION_ACTIVITY_TOP + (node.poolState ? WORKER_METRICS_HEIGHT : 0);
}

function renderNode(group, node, voiceControl, detail) {
  const title = String(node.title ?? node.id), subtitle = String(node.subtitle ?? "");
  group.setAttribute("data-kind", node.kind);
  if (node.state) group.dataset.state = node.state;
  else delete group.dataset.state;
  const info = node.sessionInfo;
  const config = info && ["模型 " + info.model, "思考强度 " + info.effort, info.fast && "Fast", "上下文 " + info.context].filter(Boolean).join("，");
  group.setAttribute("aria-label", [title, node.tokenBadge && "持有代码修改权", node.statusTag, subtitle, node.callSummary, node.sideMetric, config].filter(Boolean).join("，"));
  const [shape, seams, bodyTop = 0, shapeBottom = node.height] = outline(node);
  const bodyBottom = shapeBottom - (node.height - node.data.height);
  const middle = (bodyTop + bodyBottom) / 2;
  const drawing = group.firstElementChild;
  // Keep headings and figures on the same fractional grid when the phone fits the full graph.
  drawing.classList.toggle("bc-with-metrics", Boolean(node.callMetrics));
  drawing.replaceChildren(
    element("path", { class: "bc-shape", d: shape, fill: "white", stroke: "currentColor" })
  );
  if (seams) drawing.append(element("path", { class: "bc-seam", d: detail && !detail.headerToggle ? outline(node.data)[1] : seams,
    stroke: "currentColor", fill: node.kind === "component" ? "white" : "none" }));
  const content = element("g");
  drawing.append(content);
  const icon = LoomIcons.reference(glyphs[node.kind] || glyphs.component);
  icon.classList.add("bc-glyph");
  icon.setAttribute("transform", "translate(14 " + (subtitle ? -5 : -14) + ") scale(0.9)");
  const start = 40, right = node.width - (detail?.controlsWidth ?? (detail?.headerToggle ? 32 : 12)) - (voiceControl ? VOICE_BUTTON_SIZE : 0);
  const available = right - start;
  const titleEl = element("text", { class: "bc-title", x: start, y: 0,
    "text-anchor": "start" }, title);
  content.append(icon, titleEl);
  if (info || (detail && !detail.headerToggle)) {
    const baseline = info ? (node.callMetrics ? 21 : SESSION_HEADER_HEIGHT / 2 + 6) : middle - 6;
    content.setAttribute("transform", "translate(0 " + baseline + ")");
    icon.setAttribute("transform", "translate(14 -14) scale(.9)");
    fitText(titleEl, node.data.width - start - (voiceControl ? VOICE_BUTTON_SIZE + 8 : 12) - (node.keyboard ? VOICE_BUTTON_SIZE : 0));
    if (info) {
      drawSessionInfo(drawing, node);
      if (!detail && subtitle) {
        const sub = element("text", {class: "bc-subtitle", x: 14, y: activityTop(node) + 23}, subtitle);
        drawing.append(sub);
        fitText(sub, node.data.width - 28);
      }
    }
    return;
  }
  let titleWidth = detail?.kind === "joke" ? node.width - start - 12 : available;
  if (node.statusTag) {
    const tag = element("text", {class:"bc-tag-text", x:right - 5, y:-1, "text-anchor":"end"}, node.statusTag);
    content.append(tag);
    const tagWidth = tag.getComputedTextLength() + 10;
    const background = element("rect", {class:"bc-tag-bg", x:right - tagWidth, y:-14, width:tagWidth, height:18, rx:4});
    content.insertBefore(background, tag);
    titleWidth -= tagWidth + 7;
  }
  fitText(titleEl, titleWidth);
  if (node.callMetrics) {
    content.setAttribute("transform", "translate(0 21)");
    icon.setAttribute("transform", "translate(14 -14) scale(.9)");
    const end = node.width - (detail?.headerToggle ? detail.controlsWidth ?? 44 : 12);
    drawCallMetrics(drawing, node.callMetrics, 16, end, 38);
    return;
  }
  if (subtitle) {
    const sub = element("text", { class: "bc-subtitle", x: start, y: 20,
      "text-anchor": "start" }, subtitle);
    content.append(sub);
    if (node.sideMetric) {
      const metric = element("text", {class:"bc-side-metric", x:right, y:20, "text-anchor":"end"}, node.sideMetric);
      metric.classList.toggle("needs-attention", !!node.needsAttention);
      content.append(metric);
      // Use two lines when the values outgrow the row, keeping both counts readable.
      if (sub.getComputedTextLength() + metric.getComputedTextLength() + 8 > available) {
        icon.setAttribute("transform", "translate(14 -14) scale(0.9)");
        metric.setAttribute("x", start);
        metric.setAttribute("y", 38);
        metric.setAttribute("text-anchor", "start");
        for (const field of [sub, metric]) {
          if (field.getComputedTextLength() > available) {
            field.setAttribute("textLength", available);
            field.setAttribute("lengthAdjust", "spacingAndGlyphs");
          }
        }
      }
    } else fitText(sub, available);
  }
  // Center the measured rows between the visible rim and the usable bottom of the shape.
  if (detail?.kind === "project") {
    const glyph = element("g");
    glyph.append(icon);
    drawing.append(glyph);
    centerVertically(glyph, middle);
  }
  centerVertically(content, middle);
}

function sharedDetailKind(node) {
  if (node?.poolState) return "activity";
  if (node?.id === "world-text") return "worldText";
  if (node?.id === "decisions") return "decisions";
  if (node?.id === "global-reminders") return "globalReminders";
  if (node?.id === "programs") return "programCatalog";
  if (node?.id === "program:mobius-reader") return "mobiusReader";
  if (node?.materialProjects) return "materialIndex";
  if (node?.sessionBrowserRegistry) return "sessionBrowsers";
  if (node?.project) return "project";
}

export function createBusinessCanvas({ svg, minimap, onZoomChange, onVoiceInput, isInteractiveChat, voicePanel, sessionChat, details, sharedDetails = details?.get, readOnly = false, mountArtifact }) {
  const markerId = "business-canvas-arrow-" + (++canvasCount);
  const defs = element("defs");
  const marker = element("marker", { id: markerId, viewBox: "0 0 10 10", refX: 9, refY: 5,
    markerWidth: 8, markerHeight: 8, orient: "auto-start-reverse", markerUnits: "userSpaceOnUse" });
  marker.append(element("path", { class: "bc-arrow", d: "M0 0L10 5L0 10L2 5Z", fill: "currentColor" }));
  defs.append(marker);
  const world = element("g", { class: "bc-world" });
  const leadersLayer = element("g", { class: "bc-label-leaders", "pointer-events": "none" });
  const edgesLayer = element("g", { class: "bc-edges" });
  const nodesLayer = element("g", { class: "bc-nodes" });
  world.append(leadersLayer, edgesLayer, nodesLayer);
  svg.replaceChildren(defs, world);
  svg.classList.add("business-canvas");
  const { positions, camera, fullView } = readOnly ? {positions: new Map(), fullView: true} : loadLayout();
  const nodeGroups = new Map(), edgeGroups = new Map();
  const leaders = new Map();
  const detailSlots = new Map();
  const previews = new Map();
  let baseGraph;
  let lastMoved;
  let detailSpaceReserved = false;
  let nodes = new Map(), edges = [], gesture = null, exampleLayer;
  const touches = new Map();
  let buttonPress = null;
  let pinch = null;
  let lastPointer, recorderAnchor;
  let viewMode = camera ? "manual" : fullView ? "fit" : "initial";
  let view = camera || { x: 0, y: 0, scale: 1 };
  let width = 0, height = 0, lastZoom = null, graphBounds = null;
  const miniView = minimap?.querySelector(".bc-mini-view");
  let previousSignature = "", previousGeometry = "", routeFrame = 0;
  let flight = null;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const depth = minimap && createDepthView(svg, world, () => ({nodes, exampleLayer, bounds: graphBounds, view, width, height}), positionRecorder, sessionChat, centerView);
  const viewport = depth ? svg.parentElement : svg;

  // Extend the actual speech bubble so that the canvas routes links to its new perimeter.
  function sizeNode(node, w, h) {
    if (node.width === w && node.height === h) return;
    node.width = w;
    node.height = h;
    const group = nodeGroups.get(node.id);
    const slot = detailSlots.get(node.id);
    if (slot?.headerToggle) renderNode(group, node, null, slot);
    else group.querySelector(".bc-shape").setAttribute("d", outline(node)[0]);
    if (!routeFrame) routeFrame = requestAnimationFrame(drawEdges);
  }

  function phoneReader(slot) {
    return readOnly && ["materialIndex", "project", "globalReminders", "mobiusReader", "worldText", "decisions", "activity"].includes(slot.kind);
  }
  function detailWidth(node, slot) {
    if (!slot || slot.body.hidden) return node.data.width;
    const preferred = ["materialIndex", "mobiusReader"].includes(slot.kind) || phoneReader(slot) ? Math.min(600, width * .92) :
      slot.headerToggle ? Math.min(380, width * .425) : 356;
    return Math.max(node.data.width, Math.min(preferred, Math.max(120, width - 24)) * slot.unit);
  }

  function positionRecorder() {
    if (!voicePanel || voicePanel.hidden || !width || !height) {
      recorderAnchor = null;
      return;
    }

    const stage = voicePanel.parentElement.getBoundingClientRect();
    const id = "session:" + (voicePanel.dataset.session ?? "main");
    const mic = nodes.get(id)?.voice?.getBoundingClientRect();
    const title = nodeGroups.get(id)?.querySelector(".bc-title")?.getBoundingClientRect();
    const centerX = mic ? mic.x + mic.width / 2 : stage.left;
    const centerY = mic ? mic.y + mic.height / 2 : stage.top;
    const buttonSize = svg.closest(".business-stage").querySelector("#businessReset").offsetWidth;
    // Keep the title readable and the confirm button centered on the microphone.
    const space = centerX - Math.max(stage.left, title?.right ?? stage.left) - 6;
    const headerSpace = SESSION_HEADER_HEIGHT * view.scale - 4;
    const scale = Math.min(1, headerSpace / (buttonSize + 6), space / (2.5 * buttonSize + 24));
    const half = (buttonSize / 2 + 3) * scale;
    const inline = !depth?.active && mic && title && view.scale >= .5 && scale >= .5 && centerX + half <= stage.right &&
      centerY - half >= stage.top && centerY + half <= stage.bottom;
    voicePanel.toggleAttribute("data-docked", !inline);
    if (inline) {
      recorderAnchor = null;
      voicePanel.style.right = (stage.right - centerX) + "px";
      voicePanel.style.top = (centerY - stage.top) + "px";
      voicePanel.style.setProperty("--voice-scale", scale);
      voicePanel.style.setProperty("--voice-available", (space / scale + buttonSize / 2) + "px");
    } else {
      voicePanel.style.removeProperty("right");
      voicePanel.style.removeProperty("top");
      voicePanel.style.removeProperty("--voice-available");
      // Follow an ongoing drag, then hold still so the pointer can reach the buttons.
      if (!voicePanel.hasAttribute("data-recording")) recorderAnchor = null;
      else if (!recorderAnchor || gesture?.dragged) recorderAnchor = lastPointer;
      if (recorderAnchor) {
        const w = voicePanel.offsetWidth, h = voicePanel.offsetHeight, margin = 6, gap = 12;
        const x = recorderAnchor.x - stage.left, y = recorderAnchor.y - stage.top;
        const left = clamp(x - w + buttonSize / 2, margin, Math.max(margin, stage.width - w - margin));
        const top = y + gap + h <= stage.height - margin ? y + gap : y - gap - h;
        const bottom = clamp(stage.height - top - h, margin, Math.max(margin, stage.height - h - margin));
        voicePanel.style.setProperty("--voice-left", left + "px");
        voicePanel.style.setProperty("--voice-bottom", bottom + "px");
      } else {
        voicePanel.style.removeProperty("--voice-left");
        voicePanel.style.removeProperty("--voice-bottom");
      }
      const notice = voicePanel.querySelector("#businessVoiceNotice");
      if (!notice.hidden) {
        const box = voicePanel.getBoundingClientRect();
        const offset = Math.min(0, stage.right - 6 - box.left - notice.offsetWidth);
        notice.style.setProperty("--notice-left", offset + "px");
        notice.toggleAttribute("data-below", box.top - stage.top < notice.offsetHeight + 8);
      }
    }
  }

  function layoutDetail(node, slot) {
    const [, , headerTop = 0, summaryBottom = node.data.height] = outline(node.data);
    const w = detailWidth(node, slot);
    node.tokenBadge?.setAttribute("x", w - BADGE_INSET);
    let h = node.data.height;
    const activity = slot.kind === "activity";
    const {headerToggle} = slot;
    const open = !slot.body.hidden;
    const headerTabs = !!slot.tabRow;
    const tabScale = phoneReader(slot) && open ? slot.unit : 1;
    const panelTop = summaryBottom + (headerTabs && open ? CARD_TAB_ROW_HEIGHT * tabScale : 0);
    const left = activity || headerToggle ? 1 : 12;
    const summaryTop = headerTabs ? headerTop : headerToggle && slot.kind !== "joke" ? 1 :
      activity ? activityTop(node) : summaryBottom / 2;
    const controlsWidth = slot.controlsWidth ?? 44;
    const headerButton = headerToggle && !headerTabs;
    if (headerTabs) {
      slot.controls.style.gridTemplateRows = (summaryBottom - headerTop) + "px 1fr";
      if (phoneReader(slot)) slot.tabRow.style.zoom = tabScale;
    }
    slot.summary.setAttribute("x", headerButton ? w - controlsWidth - 1 : left);
    slot.summary.setAttribute("y", summaryTop);
    slot.summary.setAttribute("width", headerButton ? controlsWidth : w - 2 * left);
    slot.summary.setAttribute("height", panelTop - summaryTop - 1);
    if (node.voice) {
      node.voice.setAttribute("x", w - MIC_CENTER_INSET - VOICE_BUTTON_SIZE / 2);
      node.voice.setAttribute("y", (SESSION_HEADER_HEIGHT - VOICE_BUTTON_SIZE) / 2);
      const active = voicePanel.hasAttribute("data-recording");
      const owner = voicePanel.dataset.session === node.sessionId;
      const button = node.voice.firstElementChild;
      button.disabled = active && !owner;
      button.setAttribute("aria-expanded", String(active && owner && !voicePanel.hidden));
    }
    if (node.keyboard) {
      node.keyboard.setAttribute("x", w - MIC_CENTER_INSET - VOICE_BUTTON_SIZE * 1.5);
      node.keyboard.setAttribute("y", (SESSION_HEADER_HEIGHT - VOICE_BUTTON_SIZE) / 2);
    }
    slot.panel.style.display = open ? "" : "none";
    if (open) {
      const unit = slot.unit;
      slot.panel.setAttribute("width", (w - 16) / unit);
      // Queue rows can grow when their metadata opens or a new call arrives.
      const contentHeight = slot.kind === "queue" ? Math.min(250, Math.max(40,
        slot.body.firstElementChild.offsetHeight + 2)) : 274;
      const panelHeight = slot.kind === "decisions" && !phoneReader(slot) ? Math.min(286, Math.max(96, height * .58)) :
        ["worldText","decisions"].includes(slot.kind) ? Math.min(350, Math.max(96, height * .58)) :
        ["materialIndex", "mobiusReader"].includes(slot.kind) || phoneReader(slot) ? Math.min(440, Math.max(150, height * .62)) :
        headerToggle ? Math.min(280, Math.max(120, height * .36)) :
        Math.min(contentHeight, Math.max(84, height * .42));
      slot.panel.setAttribute("height", panelHeight);
      slot.panel.setAttribute("transform", "translate(9 " + panelTop + ") scale(" + unit + ")");
      h += panelTop - summaryBottom + panelHeight * unit + 5;
    }
    sizeNode(node, w, h);
  }

  // Give expanded nodes room without writing temporary offsets into the saved layout.
  function placeDetailNodes(expanded, includePreviews = true) {
    const priority = new Map([...positions.keys()].map((id, i) => [id, i + 1]));
    const items = [...nodes.values()].filter(node => includePreviews || !node.preview).map(node => {
      const [x, y] = positions.get(node.id) ?? [node.data.x, node.data.y];
      let rank = priority.get(node.id) || 0;
      if (node.preview) rank = positions.size + 1;
      if (node.id === lastMoved) rank = positions.size + 2;
      return {node, x, y, baseX: x, baseY: y, rank};
    });
    const placed = [];
    if (expanded || positions.size || previews.size) {
      // Anchor explicitly placed cards first, in most-recently-moved order.
      // Keep the inferred displacements out of the user's saved coordinates.
      items.sort((a, b) => b.rank - a.rank || a.y - b.y);
      for (let start = 0; start < items.length;) {
        let end = start + 1;
        // Neighbours in one row can have different top edges. Place them left to right
        // when their original vertical spans overlap so a wider detail keeps its anchor.
        let bandBottom = items[start].baseY + items[start].node.data.height;
        while (end < items.length && items[end].rank === items[start].rank && items[end].baseY < bandBottom) {
          bandBottom = Math.min(bandBottom, items[end].baseY + items[end].node.data.height);
          end++;
        }
        const band = items.slice(start, end).sort((a, b) => a.x - b.x);
        for (const item of band) {
          const n = item.node;
          const changed = item.rank > 0 || n.width !== n.data.width || n.height !== n.data.height;
          let moved;
          do {
            moved = false;
            for (const p of placed) {
              if (!changed && !p.affected && item.x === item.baseX && item.y === item.baseY) continue;
              const sameRow = item.baseX > p.baseX && item.baseY < p.baseY + p.node.data.height &&
                p.baseY < item.baseY + n.data.height;
              // Preserve routing lanes and their labels as well as the shapes themselves.
              const gapX = sameRow ? clamp(item.baseX - p.baseX - p.node.data.width, CARD_CLEARANCE, 150) : CARD_CLEARANCE;
              const gapY = sameRow ? CARD_CLEARANCE : clamp(item.baseY - p.baseY - p.node.data.height, CARD_CLEARANCE, 70);
              if (item.x + n.width + CARD_CLEARANCE <= p.x || item.x >= p.x + p.node.width + gapX ||
                  item.y + n.height + CARD_CLEARANCE <= p.y || item.y >= p.y + p.node.height + gapY) continue;
              if (sameRow) item.x = p.x + p.node.width + gapX;
              else item.y = p.y + p.node.height + gapY;
              moved = true;
            }
          } while (moved);
          item.affected = changed || item.x !== item.baseX || item.y !== item.baseY;
          placed.push(item);
        }
        start = end;
      }
    }
    let moved = false;
    for (const {node, x, y} of items) {
      if (node.x === x && node.y === y) continue;
      node.x = x; node.y = y;
      applyPosition(node);
      moved = true;
    }
    if (moved && !routeFrame) routeFrame = requestAnimationFrame(drawEdges);
  }

  function positionVoicePanel() {
    let expanded = false;
    for (const [id, slot] of detailSlots) {
      const node = nodes.get(id);
      if (!node) continue;
      layoutDetail(node, slot);
      expanded ||= !slot.body.hidden;
    }
    // Restore displaced nodes when the last detail closes before positioning the recorder.
    if (expanded || detailSpaceReserved || positions.size || previews.size) placeDetailNodes(expanded);
    detailSpaceReserved = expanded;
    positionRecorder();
  }

  function toggleDetails(id, open) {
    const node = nodes.get(id), slot = detailSlots.get(id);
    if (!node || !slot) return;
    if (open) {
      const fullSize = phoneReader(slot);
      slot.unit = 1 / (fullSize ? view.scale : Math.max(.7, view.scale));
      slot.body.style.setProperty("--bc-panel-type-scale", fullSize ? 1 : 1 / slot.unit);
    }
    positionVoicePanel();
    if (!open) { restorePhoneOverview(); return; }
    reveal(node);
  }
  function restorePhoneOverview() {
    if (readOnly && !previews.size && !detailSpaceReserved) fit();
  }
  function reveal(node) {
    viewMode = "manual";
    const inset = 8;
    const x = width/2 + (node.x-view.x)*view.scale, y = height/2 + (node.y-view.y)*view.scale;
    const dx = x < inset ? x-inset : Math.min(x-inset, Math.max(0, x + node.width*view.scale - width + inset));
    const dy = y < inset ? y-inset : Math.min(y-inset, Math.max(0, y + node.height*view.scale - height + inset));
    if (dx || dy) {
      view = {...view, x: view.x + dx/view.scale, y: view.y + dy/view.scale};
      transform();
    }
  }

  function save() {
    if (readOnly) return;
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ nodes: [...positions].map(([id, p]) =>
        [id, ...p]), view: viewMode === "manual" ? view : null, fullView: viewMode === "fit" }));
    } catch { /* Persistence is optional. */ }
  }
  function transform() {
    world.setAttribute("transform", "translate(" + width/2 + " " + height/2 + ") scale(" +
      view.scale + ") translate(" + (-view.x) + " " + (-view.y) + ")");
    if (lastZoom !== view.scale) {
      lastZoom = view.scale;
      onZoomChange?.(view.scale);
      if (nodes.size && !routeFrame) routeFrame = requestAnimationFrame(drawEdges);
    }
    positionVoicePanel();
    updateMinimapView();
    depth?.render();
  }
  function updateMinimapView() {
    if (!minimap) return;
    minimap.toggleAttribute("hidden", !graphBounds || !width || !height);
    if (minimap.hasAttribute("hidden")) return;
    const w = width / view.scale, h = height / view.scale;
    const x = view.x - w / 2, y = view.y - h / 2;
    miniView.setAttribute("x", x);
    miniView.setAttribute("y", y);
    miniView.setAttribute("width", w);
    miniView.setAttribute("height", h);
    // Keep the viewport and the graph visible even when panning into empty space.
    const left = Math.min(graphBounds.left, x), top = Math.min(graphBounds.top, y);
    const spanX = Math.max(graphBounds.right, x + w) - left;
    const spanY = Math.max(graphBounds.bottom, y + h) - top;
    const pad = Math.max(spanX, spanY) * .045;
    minimap.setAttribute("viewBox", [left - pad, top - pad, spanX + 2 * pad, spanY + 2 * pad].join(" "));
  }
  function centerView(x, y) {
    viewMode = "manual";
    view = { ...view, x: clamp(x, -MAX_COORD, MAX_COORD), y: clamp(y, -MAX_COORD, MAX_COORD) };
    transform();
    save();
  }
  function applyPosition(n) {
    nodeGroups.get(n.id).setAttribute("transform", "translate(" + n.x + " " + n.y + ")");
  }
  function playbackTarget(event) {
    const action = describeHandoff(event);
    if (!action) return null;
    if (action.node) {
      const group = nodeGroups.get(action.node);
      return group ? { action, group } : null;
    }
    const edge = edges.find(item =>
      (item.source === action.source && item.target === action.target) ||
      (item.bidirectional && item.source === action.target && item.target === action.source));
    const group = edgeGroups.get(edge?.id);
    return group && nodes.has(action.source) && nodes.has(action.target)
      ? { action, group, reverse: edge.source !== action.source, line: group.querySelector(".bc-edge-line") } : null;
  }
  function finishFlight(completed) {
    if (!flight) return;
    const f = flight;
    flight = null;
    cancelAnimationFrame(f.frame);
    clearTimeout(f.timer);
    f.group?.classList.remove("is-playing");
    f.overlay?.remove();
    if (f.group && !routeFrame) routeFrame = requestAnimationFrame(drawEdges);
    f.resolve(completed && !!f.group);
  }
  function positionDot(f) {
    const point = f.line.getPointAtLength(f.length * (f.reverse ? 1 - f.progress : f.progress));
    f.dot.setAttribute("cx", point.x);
    f.dot.setAttribute("cy", point.y);
  }
  function positionFlight() {
    if (!flight?.line) return;
    const f = flight;
    f.length = f.line.getTotalLength();
    positionDot(f);
    const label = f.group.querySelector(".bc-edge-label");
    const mid = f.line.getPointAtLength(f.length/2);
    f.label.setAttribute("x", label.getAttribute("x") ?? mid.x);
    f.label.setAttribute("y", label.getAttribute("y") ?? mid.y);
  }
  function holdFlight() {
    const f = flight;
    if (!f) return;
    cancelAnimationFrame(f.frame);
    clearTimeout(f.timer);
    f.progress = 1;
    positionFlight();
    f.timer = setTimeout(() => finishFlight(true), 1300);
  }
  function playHandoff(event) {
    finishFlight(false);
    const target = playbackTarget(event);
    return new Promise(resolve => {
      const f = flight = { ...target, event, resolve, progress: 0, frame: 0, timer: 0 };
      if (!target) { holdFlight(); return; }
      f.overlay = element("g", { class: "bc-handoff", "data-event-key": event.key,
        "data-kind": event.kind, "aria-hidden": "true", "pointer-events": "none" });
      f.label = element("text", { class: "bc-handoff-label", "text-anchor": "middle",
        "dominant-baseline": "central" }, f.action.label);
      f.group.classList.add("is-playing");
      f.group.append(f.overlay);
      if (!f.line) {
        const n = nodes.get(f.action.node);
        f.label.setAttribute("x", (n.width - (n.tokenBadge ? BADGE_INSET : 0)) / 2);
        f.label.setAttribute("y", -13);
        f.overlay.append(f.label);
        drawEdges();
        holdFlight();
        return;
      }
      f.dot = element("circle", { class: "bc-handoff-dot", r: 4.9 });
      f.overlay.append(f.label, f.dot);
      drawEdges();
      if (reducedMotion.matches) { holdFlight(); return; }
      const started = performance.now();
      const duration = clamp(f.length * 4.1, 880, 1900);
      function tick(now) {
        if (flight !== f) return;
        f.progress = clamp((now-started)/duration, 0, 1);
        positionDot(f);
        if (f.progress < 1) f.frame = requestAnimationFrame(tick);
        else f.timer = setTimeout(() => finishFlight(true), 250);
      }
      f.frame = requestAnimationFrame(tick);
    });
  }
  function narrowView() {
    return width <= 680 || (width <= 960 && height < 480 && matchMedia("(pointer: coarse)").matches);
  }
  function drawEdges() {
    if (routeFrame) cancelAnimationFrame(routeFrame);
    routeFrame = 0;
    const blocks = [...nodes.values()].map(n => rectangle(n, 7));
    for (const n of nodes.values()) {
      if (n.tokenBadge) blocks.push([n.x + n.width - BADGE_INSET - 4, n.y - BADGE_RISE - 4, n.x + n.width, n.y]);
    }
    const lanes = branchLanes(edges, nodes, blocks);
    const labelBlocks = blocks.slice();
    if (flight?.action?.node && flight.label?.isConnected) {
      const n = nodes.get(flight.action.node), b = flight.label.getBBox();
      if (n) labelBlocks.push([n.x+b.x-3, n.y+b.y-3, n.x+b.x+b.width+3, n.y+b.y+b.height+3]);
    }
    const tracks = [], labels = [];
    const trackPad = Math.max(2, .5 / view.scale + 1); // Edge strokes keep their screen width when zoomed out.
    const routes = [], miniEdges = [];
    const seen = new Set();
    for (const e of edges) {
      const source = nodes.get(e.source), target = nodes.get(e.target);
      if (!source || !target || seen.has(e.id)) continue;
      seen.add(e.id);
      let group = edgeGroups.get(e.id);
      if (!group) {
        group = element("g", { class: "bc-edge", "data-edge-id": e.id });
        group.append(element("path", { class: "bc-edge-hit", fill: "none", stroke: "transparent",
          "stroke-width": 12 }), element("path", { class: "bc-edge-line", fill: "none", stroke: "currentColor",
          "marker-end": "url(#" + markerId + ")" }), element("text", { class: "bc-edge-label",
          "text-anchor": "middle", "dominant-baseline": "central" }));
        edgeGroups.set(e.id, group);
        edgesLayer.append(group);
      }
      const originalRoute = source.x === source.data.x && source.y === source.data.y &&
        target.x === target.data.x && target.y === target.data.y;
      let routed = e;
      if (target.preview) {
        const fork = source.x + source.width + 30, headerY = target.y + 21;
        routed = {...e, toPort: 21 / target.height, via: target.x > fork + 30 ?
          [[fork, source.y + source.data.height / 2], [fork, headerY]] : []};
      }
      const points = edgeRoute(routed, source, target, blocks, originalRoute || !!target.preview, lanes.get(e));
      routes.push(...points);
      const line = group.children[1];
      if (e.bidirectional) line.setAttribute("marker-start", "url(#" + markerId + ")");
      else line.removeAttribute("marker-start");
      for (const [x, y] of e.bidirectional ? [points[0], points.at(-1)] : [points.at(-1)]) {
        labelBlocks.push([x-9, y-9, x+9, y+9]);
      }
      for (let i = 1; i < points.length; i++) {
        const [ax, ay] = points[i - 1], [bx, by] = points[i];
        tracks.push({id: e.id, box: [Math.min(ax, bx) - trackPad, Math.min(ay, by) - trackPad,
          Math.max(ax, bx) + trackPad, Math.max(ay, by) + trackPad]});
      }
      const d = points.map((p,i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ");
      if (minimap) miniEdges.push(d);
      group.classList.toggle("is-active", !!e.active);
      group.children[0].setAttribute("d", d);
      line.setAttribute("d", d);
      const label = String(e.label ?? ""), text = group.children[2];
      if (text.textContent !== label) text.textContent = label;
      const displayed = flight?.group === group && flight.line ? flight.label : text;
      if (displayed.textContent) labels.push({id: e.id, points, text, displayed});
    }
    // Measure together before writing positions, including text substituted during playback.
    for (const item of labels) {
      const el = item.displayed, b = el.getBBox();
      const x = b.x - Number(el.getAttribute("x")), y = b.y - Number(el.getAttribute("y"));
      if (b.width > 0) item.ink = [x - 3, y - 3, x + b.width + 3, y + b.height + 3];
    }
    const usedLeaders = new Set();
    for (const {id, points, text, ink} of labels) {
      if (!ink) continue;
      const place = labelPoint(points, ink, labelBlocks.concat(tracks.filter(track => track.id !== id).map(track => track.box)));
      labelBlocks.push(place.box);
      if (place.anchor) {
        let line = leaders.get(id);
        if (!line) {
          line = element("line", {"data-label-for": id});
          leadersLayer.append(line);
          leaders.set(id, line);
        }
        const [ax, ay] = place.anchor;
        const bx = clamp(ax, place.box[0], place.box[2]), by = clamp(ay, place.box[1], place.box[3]);
        line.setAttribute("x1", ax); line.setAttribute("y1", ay);
        line.setAttribute("x2", bx); line.setAttribute("y2", by);
        labelBlocks.push([Math.min(ax,bx)-1, Math.min(ay,by)-1, Math.max(ax,bx)+1, Math.max(ay,by)+1]);
        usedLeaders.add(id);
      }
      routes.push([place.box[0], place.box[1]], [place.box[2], place.box[3]]);
      text.setAttribute("x", place.x);
      text.setAttribute("y", place.y);
    }
    for (const [id, line] of leaders) {
      if (!usedLeaders.has(id)) { line.remove(); leaders.delete(id); }
    }
    for (const [id, group] of edgeGroups) {
      if (!seen.has(id)) { group.remove(); edgeGroups.delete(id); }
    }
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    const miniNodes = [];
    for (const n of nodes.values()) {
      left = Math.min(left, n.x); right = Math.max(right, n.x + n.width);
      top = Math.min(top, n.y - (n.tokenBadge ? BADGE_RISE : 0)); bottom = Math.max(bottom, n.y + n.height);
      if (minimap) miniNodes.push(`M${n.x} ${n.y}h${n.width}v${n.height}h${-n.width}Z`);
    }
    for (const [x, y] of routes) {
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    graphBounds = nodes.size ? {left, right, top, bottom} : null;
    depth?.render();
    if (minimap) {
      minimap.querySelector(".bc-mini-edges").setAttribute("d", miniEdges.join(" "));
      minimap.querySelector(".bc-mini-nodes").setAttribute("d", miniNodes.join(" "));
      updateMinimapView();
    }
    if (flight?.group) {
      const target = playbackTarget(flight.event);
      if (target?.group !== flight.group || !flight.overlay.isConnected) finishFlight(false);
      else positionFlight();
    }
  }
  function move(n, x, y) {
    lastMoved = n.id;
    n.x = clamp(x, -MAX_COORD, MAX_COORD);
    n.y = clamp(y, -MAX_COORD, MAX_COORD);
    if (n.preview) { n.data.x = n.x; n.data.y = n.y; }
    else {
      positions.delete(n.id);
      positions.set(n.id, [n.x, n.y]);
    }
    applyPosition(n);
    positionVoicePanel();
    if (!routeFrame) routeFrame = requestAnimationFrame(drawEdges);
  }
  function fitView() {
    if (!width || !height || !graphBounds) { transform(); return; }
    if (viewMode === "initial" && narrowView()) {
      const entry = nodes.get("channel:mail");
      const main = nodes.get("session:main");
      const anchor = entry || main || nodes.values().next().value;
      const scale = clamp(width / 430, .85, .95);
      const left = Math.min(anchor.x, main?.x ?? anchor.x);
      const top = Math.min(anchor.y, main?.y ?? anchor.y);
      const insetX = Math.min(24, width * .05), insetY = clamp(height * .05, 18, 38);
      view = { x: left + (width/2 - insetX)/scale, y: top + (height/2 - insetY)/scale, scale };
      transform();
      return;
    }
    const {left: l, right: r, top: t, bottom: b} = graphBounds;
    const margin = Math.min(36, width * 0.055, height * 0.055);
    view = { x: (l+r)/2, y: (t+b)/2, scale: clamp(Math.min((width-2*margin)/Math.max(1,r-l),
      (height-2*margin)/Math.max(1,b-t)), readOnly ? 0 : 0.1, 1.25) };
    transform();
  }
  function fit() {
    if (routeFrame) drawEdges();
    viewMode = "fit";
    fitView();
    save();
  }
  function resize() {
    // The desktop SVG can be tilted in 3D. Measure its unprojected viewport.
    const rect = viewport.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (width === rect.width && height === rect.height) return;
    width = rect.width; height = rect.height;
    svg.setAttribute("viewBox", [0,0,width,height].join(" "));
    if (nodes.size) drawEdges();
    if (viewMode !== "manual") fitView(); else transform();
  }
  function placePreview(item, project, occupied) {
    item.x = project.x + project.width + Math.max(120, Array.from(item.title).length * 15 + 40);
    item.y = project.y;
    for (const other of [...occupied].sort((a,b) => a.y - b.y)) {
      if (item.x < other.x + other.width + 20 && item.x + item.width + 20 > other.x &&
          item.y < other.y + other.height + 24 && item.y + item.height + 24 > other.y) {
        item.y = other.y + other.height + 24;
      }
    }
  }
  function openArtifact(owner, revision) {
    const project = nodes.get(owner);
    if (!project || !revision.id) return;
    const id = "preview:" + revision.id;
    if (!previews.has(id)) {
      const scale = Math.max(.7, view.scale);
      const w = clamp(width * .72 / scale, 300, 760);
      const h = clamp(height * .65 / scale, 180, 480);
      const item = {id, owner, preview: revision, kind: "document", title: revision.title, width: w, height: h};
      placePreview(item, project, nodes.values());
      previews.set(id, item);
      // Adding a preview changes graph bounds. Keep the scale even after Fit was selected.
      viewMode = "manual";
      update(baseGraph);
    }
    reveal(nodes.get(id));
    nodeGroups.get(id).focus({preventScroll: true});
  }
  function closePreview(id) {
    const owner = previews.get(id)?.owner;
    previews.delete(id);
    if (lastMoved === id) lastMoved = null;
    viewMode = "manual";
    update(baseGraph);
    const project = nodes.get(owner);
    if (project) {
      reveal(project);
      detailSlots.get(owner)?.toggle.focus({preventScroll: true});
    }
    restorePhoneOverview();
  }
  function previewGroup(n) {
    const group = element("g", {class: "bc-node bc-preview", "data-node-id": n.id,
      role: "group", tabindex: 0, "aria-label": n.title});
    const shape = element("rect", {class: "bc-shape", rx: 6});
    const slot = element("foreignObject");
    const card = document.createElement("section");
    card.className = "bc-preview-card";
    const header = document.createElement("header");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "artifact-close";
    close.setAttribute("aria-label", "关闭" + n.title);
    close.append(LoomIcons.create("x"));
    close.addEventListener("click", () => closePreview(n.id));
    header.append(close);
    const body = document.createElement("div");
    body.className = "bc-preview-media";
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "bc-preview-resize";
    handle.setAttribute("aria-label", "调整" + n.title + "的大小");
    handle.title = "拖动调整大小，也可使用方向键";
    handle.addEventListener("keydown", e => {
      const delta = {ArrowRight: [32,0], ArrowLeft: [-32,0], ArrowUp: [0,-32], ArrowDown: [0,32]}[e.key];
      if (!delta) return;
      e.preventDefault();
      const node = nodes.get(n.id);
      resizePreview(node, node.width + delta[0], node.height + delta[1]);
    });
    card.append(header, body, handle);
    slot.append(card);
    group.append(shape, slot);
    n.data.dispose = mountArtifact(body, n.preview);
    return group;
  }
  function sizePreviewGroup(group, node) {
    for (const el of group.children) {
      el.setAttribute("width", node.width);
      el.setAttribute("height", node.height);
    }
  }
  function resizePreview(node, w, h) {
    lastMoved = node.id;
    node.width = node.data.width = clamp(w, 240, 3000);
    node.height = node.data.height = clamp(h, 150, 2400);
    sizePreviewGroup(nodeGroups.get(node.id), node);
    positionVoicePanel();
    if (!routeFrame) routeFrame = requestAnimationFrame(drawEdges);
  }
  function update(graph) {
    baseGraph = graph;
    exampleLayer = graph?.exampleLayer;
    const incoming = [...(graph?.nodes ?? [])];
    edges = (Array.isArray(graph?.edges) ? graph.edges : []).filter(e => e && e.id != null);
    const owners = new Set(incoming.filter(n => n?.project).map(n => n.id));
    for (const [id, item] of previews) {
      if (!owners.has(item.owner)) { previews.delete(id); continue; }
      incoming.push(item);
      edges.push({id: "project-" + id, source: item.owner, target: id, label: item.title,
        fromSide: "right", toSide: "left"});
    }
    const next = new Map();
    for (const data of incoming) {
      if (!data || typeof data.id !== "string" || next.has(data.id) ||
          !validCoord(data.x) || !validCoord(data.y) || !Number.isFinite(data.width) ||
          !Number.isFinite(data.height) || data.width <= 0 || data.height <= 0) continue;
      const [x,y] = positions.get(data.id) || [data.x,data.y];
      const n = { ...data, x, y, data };
      next.set(n.id, n);
      const previous = nodes.get(n.id);
      if (onVoiceInput && n.sessionId && !n.poolState && isInteractiveChat(n.sessionId)) {
        n.voice = previous?.voice ?? createSessionControl(n, false, onVoiceInput);
      } else previous?.voice?.remove();
      if (depth && sessionChat && n.sessionId && !n.poolState && isInteractiveChat(n.sessionId)) {
        n.keyboard = previous?.keyboard ?? createSessionControl(n, true, depth.openChat);
      } else previous?.keyboard?.remove();
      if (previous && previous.data.width === data.width && previous.data.height === data.height) {
        n.width = previous.width;
        n.height = previous.height;
      }
      if (n.openCodeToken) n.tokenBadge = previous?.tokenBadge ?? createCodeTokenBadge(n, readOnly);
      else previous?.tokenBadge?.remove();
      let group = nodeGroups.get(n.id);
      if (n.preview) {
        if (!group) {
          group = previewGroup(n);
          nodeGroups.set(n.id, group);
          nodesLayer.append(group);
        }
        sizePreviewGroup(group, n);
        applyPosition(n);
        continue;
      }
      if (group && details && (detailSlots.get(n.id)?.kind === "joke") !== (n.jokeReady !== undefined)) {
        detailSlots.get(n.id)?.dispose?.();
        detailSlots.delete(n.id);
        group.remove();
        group = null;
        n.width = data.width;
        n.height = data.height;
      }
      if (!group) {
        group = element("g", { class: "bc-node", "data-node-id": n.id, role: "group" });
        if (!readOnly) group.setAttribute("tabindex", "0");
        group.append(element("g"));
        const sharedKind = sharedDetailKind(n);
        const kind = sharedKind ?? (n.jokeReady !== undefined ? "joke" : n.sessionId ? "activity" :
          n.id === "call-queue" ? "queue" : null);
        const getDetail = sharedKind ? sharedDetails : details?.get;
        if (getDetail && kind) {
          const view = getDetail(kind, n, {openArtifact, toggleDetails, readOnly});
          const {toggle, body} = view;
          const summary = element("foreignObject", {class: "bc-summary-slot"});
          const panel = element("foreignObject", {class: "bc-panel-slot", width: 0, height: 0});
          summary.append(view.controls ?? toggle);
          panel.append(body);
          group.append(summary, panel);
          const headerToggle = kind !== "activity" && (!!sharedKind || kind === "joke");
          detailSlots.set(n.id, {...view, kind, summary, panel, headerToggle, unit: 1});
          if (kind === "queue") for (const child of body.children) queueObserver.observe(child);
        }
        nodeGroups.set(n.id, group);
        nodesLayer.append(group);
      }
      if (n.voice && n.voice.parentNode !== group) group.append(n.voice);
      if (n.keyboard && n.keyboard.parentNode !== group) group.append(n.keyboard);
      if (n.tokenBadge && n.tokenBadge.parentNode !== group) group.append(n.tokenBadge);
      detailSlots.get(n.id)?.update?.(n);
      // Descriptions follow the stored records even when visible counts stay stable.
      if (n.detail && group.getAttribute("aria-description") !== n.detail) group.setAttribute("aria-description", n.detail);
      else if (!n.detail) group.removeAttribute("aria-description");
      const signature = JSON.stringify([n.kind, n.width, n.height, n.title, n.subtitle, n.state, n.statusTag, n.callSummary, n.callMetrics, n.sideMetric, n.needsAttention, n.sessionInfo, !!n.voice, !!n.tokenBadge]);
      if (signature !== group.dataset.appearance) {
        renderNode(group, n, n.voice, detailSlots.get(n.id));
        if (flight?.group === group && !flight.line) {
          flight.label.setAttribute("x", (n.width - (n.tokenBadge ? BADGE_INSET : 0)) / 2);
          group.append(flight.overlay);
        }
        group.dataset.appearance = signature;
      }
      applyPosition(n);
    }
    for (const [id, group] of nodeGroups) {
      if (!next.has(id)) {
        if (nodes.get(id)?.preview) nodes.get(id).data.dispose?.();
        const slot = detailSlots.get(id);
        slot?.dispose?.();
        if (slot?.kind === "queue") for (const child of slot.body.children) queueObserver.unobserve(child);
        group.remove();
        nodeGroups.delete(id);
        detailSlots.delete(id);
      }
    }
    nodes = next;
    const geometry = JSON.stringify([...nodes.values()].map(n => [n.id,n.data.x,n.data.y,n.data.width,n.data.height]));
    const signature = JSON.stringify([geometry, exampleLayer, incoming.find(n => n?.openCodeToken)?.id, edges.map(e =>
      [e.id,e.source,e.target,e.label,e.fromSide,e.toSide,e.fromPort,e.toPort,e.via,e.branchOffset,!!e.active,!!e.bidirectional])]);
    if (signature !== previousSignature) {
      previousSignature = signature;
      drawEdges();
      if (viewMode !== "manual" && geometry !== previousGeometry) fitView();
      previousGeometry = geometry;
    }
    resize();
    positionVoicePanel();
    if (depth?.active) depth.render();
    depth?.syncChatStatus();
  }

  function localPoint(event) {
    const box = svg.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }
  function zoomBy(factor, point = [width/2, height/2]) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const old = view.scale, scale = clamp(old * factor, 0.1, 4);
    if (old === scale) return;
    viewMode = "manual";
    view = { x: view.x + (point[0]-width/2) * (1/old-1/scale),
      y: view.y + (point[1]-height/2) * (1/old-1/scale), scale };
    transform();
    save();
  }
  function touchSpan() {
    const [a, b] = touches.values();
    return { x: (a[0]+b[0])/2, y: (a[1]+b[1])/2, distance: Math.hypot(b[0]-a[0], b[1]-a[1]) };
  }
  function startPinch() {
    nodeGroups.get(gesture?.id)?.classList.remove("is-dragging");
    gesture = null;
    svg.classList.add("is-panning");
    const span = touchSpan();
    pinch = { distance: Math.max(1, span.distance), scale: view.scale,
      x: view.x + (span.x-width/2)/view.scale, y: view.y + (span.y-height/2)/view.scale };
    viewMode = "manual";
  }
  function updatePinch() {
    const span = touchSpan();
    const scale = clamp(pinch.scale * span.distance / pinch.distance, 0.1, 4);
    view = { x: pinch.x - (span.x-width/2)/scale, y: pinch.y - (span.y-height/2)/scale, scale };
    transform();
  }
  function press(e) {
    const targetNode = e.target.closest?.(".bc-node");
    const touched = nodes.get(targetNode?.dataset.nodeId);
    const resizeHandle = e.target.closest?.(".bc-preview-resize");
    const movable = !readOnly || touched?.preview || sharedDetailKind(touched);
    const button = e.target.closest?.(CANVAS_BUTTON);
    if (!button && !movable && !detailSpaceReserved && !previews.size) return;
    if ((e.button !== 0 && e.button !== 1) ||
        e.target.closest?.(".bc-detail-body, .bc-preview-media, .bc-preview-card header button")) return;
    if (buttonPress?.active && e.pointerId !== buttonPress.id) {
      buttonPress.cancelled = true;
      return;
    }
    if (button) {
      if (e.button !== 0) return;
      buttonPress = {id: e.pointerId, x: e.clientX, y: e.clientY, active: true,
        cancelled: !e.isPrimary || !!gesture || !!pinch};
      // Retain the native button click and keyboard behavior. The canvas must not capture this pointer.
      try { button.setPointerCapture(e.pointerId); } catch { /* Pointer already ended. */ }
      return;
    }
    const [x,y] = localPoint(e);
    if (e.pointerType === "touch") {
      if (gesture && !touches.has(gesture.pointer)) return;
      touches.set(e.pointerId, [x,y]);
    } else if (gesture || pinch || e.isPrimary === false) return;
    // A pointer can disappear before the browser has delivered its cancellation.
    try { svg.setPointerCapture(e.pointerId); } catch { /* The cancel event will clear the gesture. */ }
    if (touches.size >= 2) {
      if (touches.size === 2) startPinch();
      e.preventDefault();
      return;
    }
    const id = e.button === 0 ? e.target.closest?.(".bc-node")?.dataset.nodeId : null;
    const n = movable ? nodes.get(id) : null;
    gesture = { pointer: e.pointerId, id: n?.id, x, y, resize: !!resizeHandle, w: n?.width, h: n?.height, startX: n?.x ?? view.x,
      startY: n?.y ?? view.y, dragged: false };
    if (n) nodeGroups.get(id).focus({ preventScroll: true });
    else if (sessionChat?.element.matches("[data-floating]:focus-within")) svg.focus({preventScroll:true});
    e.preventDefault();
  }
  function track(e) {
    if (buttonPress?.active && buttonPress.id === e.pointerId) {
      if (Math.hypot(e.clientX - buttonPress.x, e.clientY - buttonPress.y) >= 4) buttonPress.cancelled = true;
      return;
    }
    if (touches.has(e.pointerId)) {
      touches.set(e.pointerId, localPoint(e));
      if (pinch) {
        updatePinch();
        e.preventDefault();
        return;
      }
    }
    if (!gesture || e.pointerId !== gesture.pointer) return;
    const g = gesture, [x,y] = localPoint(e);
    const dx = x-g.x, dy = y-g.y;
    if (!g.dragged && Math.hypot(dx,dy) < 4) return;
    if (!g.dragged) {
      g.dragged = true;
      svg.classList.add("bc-gesture");
      viewMode = "manual";
      if (g.id != null) nodeGroups.get(g.id)?.classList.add("is-dragging");
      else svg.classList.add("is-panning");
    }
    if (g.id != null) {
      const n = nodes.get(g.id);
      if (n && g.resize) resizePreview(n, g.w + dx/view.scale, g.h + dy/view.scale);
      else if (n) move(n, g.startX + dx/view.scale, g.startY + dy/view.scale);
    } else {
      view = { ...view, x: g.startX - dx/view.scale, y: g.startY - dy/view.scale };
      transform();
    }
    e.preventDefault();
  }
  function finish(e) {
    if (buttonPress?.active && buttonPress.id === e.pointerId) {
      track(e);
      buttonPress.cancelled ||= e.type !== "pointerup";
      buttonPress.active = false;
      return;
    }
    if (e.type === "lostpointercapture" && e.target !== svg) return;
    if (pinch && touches.has(e.pointerId)) {
      if (e.type === "pointerup") track(e);
      touches.delete(e.pointerId);
      if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
      if (touches.size >= 2) startPinch();
      else {
        pinch = null;
        // The finger still on the glass may continue panning, never select or move a node.
        const [pointer, [x,y]] = touches.entries().next().value;
        gesture = { pointer, x, y, startX: view.x, startY: view.y, dragged: true };
        save();
      }
      return;
    }
    if (!gesture || e.pointerId !== gesture.pointer) return;
    if (e.type === "pointerup") track(e);
    touches.delete(e.pointerId);
    const g = gesture;
    gesture = null;
    if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    nodeGroups.get(g.id)?.classList.remove("is-dragging");
    svg.classList.remove("is-panning", "bc-gesture");
    if (g.dragged) {
      if (routeFrame) drawEdges();
      save();
    } else if (e.type === "pointerup" && detailSlots.get(g.id)?.headerToggle) {
      detailSlots.get(g.id).toggle.click();
    }
  }
  function wheel(e) {
    if ((readOnly && !detailSpaceReserved && !previews.size) || !e.deltaY || gesture || pinch ||
        e.target.closest?.(".bc-detail-body, .bc-preview-media")) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
    zoomBy(Math.exp(clamp(-e.deltaY * unit * 0.0015, -1.3, 1.3)), localPoint(e));
  }
  function key(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey ||
        e.target.closest?.("button, .bc-detail-body")) return;
    const n = nodes.get(e.target.closest?.(".bc-node")?.dataset.nodeId);
    if (!n) return;
    const slot = detailSlots.get(n.id);
    if (slot?.headerToggle && slot.kind !== "joke" && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      slot.toggle.click();
      return;
    }
    if (readOnly && !n.preview) return;
    const dir = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[e.key];
    if (!dir) return;
    e.preventDefault();
    viewMode = "manual";
    const step = e.shiftKey ? 40 : 8;
    move(n, n.x + dir[0]*step, n.y + dir[1]*step);
    save();
  }
  const events = new AbortController();
  const listener = { signal: events.signal };
  if (voicePanel) {
    const stage = voicePanel.parentElement;
    const rememberPointer = event => {
      lastPointer = event.pointerType === "touch" ? null : {x: event.clientX, y: event.clientY};
    };
    for (const type of ["pointerdown", "pointermove", "wheel"]) {
      stage.addEventListener(type, rememberPointer, {...listener, capture: true, passive: true});
    }
    stage.addEventListener("pointerleave", () => { lastPointer = null; }, listener);
  }
  if (minimap) {
    minimap.addEventListener("click", event => {
      const matrix = minimap.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      centerView(point.x, point.y);
    }, listener);
    minimap.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const dir = {ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]}[event.key];
      if (!dir) return;
      event.preventDefault();
      centerView(view.x + dir[0] * width / view.scale / 4, view.y + dir[1] * height / view.scale / 4);
    }, listener);
  }
  if (!readOnly || sharedDetails) {
    svg.addEventListener("click", e => {
      const button = e.target.closest?.(CANVAS_BUTTON);
      if (button && e.detail && (buttonPress?.cancelled || (button.matches(".bc-voice-button") && e.detail > 1))) {
        e.stopPropagation();
        e.preventDefault();
      }
    }, {...listener, capture: true});
    svg.addEventListener("pointerdown", press, listener);
    svg.addEventListener("pointermove", track, listener);
    svg.addEventListener("pointerup", finish, listener);
    svg.addEventListener("pointercancel", finish, listener);
    svg.addEventListener("lostpointercapture", finish, listener);
    svg.addEventListener("keydown", key, listener);
    svg.addEventListener("wheel", wheel, { ...listener, passive: false });
  }
  reducedMotion.addEventListener("change", e => {
    if (e.matches && flight?.line) holdFlight();
  }, listener);
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  const queueObserver = new ResizeObserver(entries => {
    if (entries.some(entry => entry.target.closest(".bc-detail-body")?.hidden === false)) positionVoicePanel();
  });
  function reset() {
    lastMoved = null;
    positions.clear();
    placeDetailNodes(detailSpaceReserved, false);
    const occupied = [...nodes.values()].filter(node => !node.preview);
    for (const item of previews.values()) {
      const node = nodes.get(item.id), project = nodes.get(item.owner);
      if (!node || !project) continue;
      placePreview(item, project, occupied);
      node.x = item.x;
      node.y = item.y;
      applyPosition(node);
      occupied.push(node);
    }
    viewMode = "manual";
    drawEdges();
    positionRecorder();
    save();
  }
  function destroy() {
    depth?.destroy();
    finishFlight(false);
    for (const slot of detailSlots.values()) slot.dispose?.();
    for (const item of previews.values()) item.dispose?.();
    events.abort();
    observer.disconnect();
    queueObserver.disconnect();
    if (routeFrame) cancelAnimationFrame(routeFrame);
    svg.replaceChildren();
  }
  resize();
  return { update, fit, zoomBy, reset, resize, destroy, leaveDepth: () => depth?.leave(), leaveChat: () => depth?.leaveChat(), toggleDetails, positionVoicePanel, playHandoff, clearPlayback: () => finishFlight(false) };
}
