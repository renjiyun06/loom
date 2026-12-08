const SNAPSHOT_VERSION = 1;
const ANGLE_TOLERANCE = 1e-12;
const DISTANCE_TOLERANCE = 1e-10;

const CONSTRUCTIONS = new Map([
  ["point", { kind: "point", parents: [] }],
  ["line", { kind: "line", parents: ["point", "point"] }],
  ["segment", { kind: "line", parents: ["point", "point"] }],
  ["circle", { kind: "circle", parents: ["point", "point"] }],
  ["arc", { kind: "arc", parents: ["point", "point"] }],
  ["compass", { kind: "circle", parents: ["point", "segment"] }],
  ["extension", { kind: "line", parents: ["segment", "point"] }],
  ["midpoint", { kind: "point", parents: ["point", "point"] }],
  ["parallel", { kind: "line", parents: ["point", "line"] }],
  ["perpendicular", { kind: "line", parents: ["point", "line"] }],
  ["foot", { kind: "point", parents: ["point", "line"] }],
  ["intersection", { kind: "point", parents: ["curve", "curve"] }],
  ["rotation", { kind: "image", parents: ["object", "point"] }],
  ["translation", { kind: "image", parents: ["object", "point", "point"] }],
  ["reflection", { kind: "image", parents: ["object", "line"] }],
  ["dilation", { kind: "image", parents: ["object", "point"] }],
  ["length", { kind: "measure", parents: ["segment"] }],
  ["ratio", { kind: "measure", parents: ["segment", "segment"] }],
  ["angle", { kind: "measure", parents: ["point", "point", "point"] }],
  ["equalAngles", { kind: "measure", parents: Array(6).fill("point") }],
  ["rightAngle", { kind: "measure", parents: ["point", "point", "point"] }],
  ["ticks", { kind: "measure", parents: ["segment"] }],
  ["arrows", { kind: "measure", parents: ["segment"] }],
]);

export function parentCount(type) {
  return CONSTRUCTIONS.get(type).parents.length;
}

function point(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) ? { kind: "point", x, y } : null;
}

function copyNode(node) {
  return { ...node, parents: [...node.parents] };
}

function requireRecord(value, name) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }
}

function validateCoordinates(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new TypeError("Point coordinates must be finite numbers.");
  }
}

function storePointCoordinates(node, x, y) {
  validateCoordinates(x, y);
  // JSON represents either sign of zero as 0.
  node.x = x === 0 ? 0 : x;
  node.y = y === 0 ? 0 : y;
}

function validateParents(type, parents, typeOf) {
  const construction = CONSTRUCTIONS.get(type);
  if (!construction) throw new RangeError(`Unknown construction type: ${type}.`);
  if (!Array.isArray(parents) || parents.length !== construction.parents.length) {
    throw new TypeError(`${type} requires ${construction.parents.length} parent objects.`);
  }
  for (const [index, required] of construction.parents.entries()) {
    const parentType = typeOf(parents[index]);
    const actual = CONSTRUCTIONS.get(parentType)?.kind;
    const curve = actual === "line" || actual === "circle" || actual === "arc";
    const compatible = actual === required || parentType === required ||
      (required === "curve" && curve) || (required === "object" && (curve || actual === "point"));
    if (!compatible) {
      throw new TypeError(`Parent ${index + 1} of ${type} must be an existing ${required}.`);
    }
  }
}

function buildNode(id, type, parents, options, label, existing) {
  if (type === "equalAngles" && label === undefined) label = "";
  if (typeof label !== "string") throw new TypeError("A label must be a string.");
  const node = { id, type, parents: [...parents], label };
  if (options.auxiliary !== undefined) {
    if (typeof options.auxiliary !== "boolean") throw new TypeError("Invalid auxiliary flag.");
    if (options.auxiliary) node.auxiliary = true;
  }
  if (["angle", "rightAngle", "equalAngles"].includes(type) &&
      ["sweep", "largeArc", "reflex", "value", "angle"].some(key => Object.hasOwn(options, key)))
    throw new RangeError("三点角由两条射线确定，不能另行指定角度或绕行方向。");
  const parameter = type === "rotation" ? "angle" : type === "dilation" ? "factor" : null;
  if (parameter) {
    if (!Number.isFinite(options[parameter])) throw new TypeError("A finite transformation parameter is required.");
    node[parameter] = options[parameter];
  }
  if (type === "equalAngles") {
    const [a,o,b,c,v,d] = parents;
    if (new Set([a,o,b]).size < 3 || new Set([c,v,d]).size < 3 ||
        (o === v && ((a === c && b === d) || (a === d && b === c))))
      throw new RangeError("标等角需要两个不同的三点角，每组三点的第二点是顶点。");
  }
  if (type === "ticks" || type === "arrows" || type === "equalAngles") {
    let count = options.count ?? 1;
    if (type === "equalAngles" && options.count === undefined) {
      const pairs = existing.filter(n => n.type === type);
      count = [1,2,3].find(k => !pairs.some(n => n.count === k)) ?? (pairs.length % 3 + 1);
    }
    if (![1, 2, 3].includes(count)) throw new RangeError("Expected one to three marks.");
    node.count = count;
    if (type === "equalAngles") node.color = ["#197563","#75509a","#a85723"][count-1];
  }
  if (options.color !== undefined) {
    if (typeof options.color !== "string" || !/^#[0-9a-f]{6}$/i.test(options.color)) {
      throw new TypeError("A geometry color must use #RRGGBB.");
    }
    node.color = options.color.toLowerCase();
  }
  if (type === "arc") {
    node.sweep = options.sweep ?? 180;
    if (!Number.isFinite(node.sweep) || !node.sweep || Math.abs(node.sweep) >= 360) throw new RangeError("An arc needs a signed sweep below 360 degrees.");
  }
  if (type === "point") {
    storePointCoordinates(node, options.x, options.y);
  }
  if (type === "intersection") {
    const branch = options.branch === undefined ? 0 : options.branch;
    if (branch !== 0 && branch !== 1) throw new RangeError("Intersection branch must be 0 or 1.");
    node.branch = branch;
  }
  return node;
}

function nextPointLabel(nodes) {
  const used = new Set(nodes.map(node => node.label));
  for (let index = 0; ; index += 1) {
    const letter = String.fromCharCode(65 + index % 26);
    const cycle = Math.floor(index / 26);
    const label = cycle === 0 ? letter : `${letter}${cycle}`;
    if (!used.has(label)) return label;
  }
}

function cross(x1, y1, x2, y2) {
  return x1 * y2 - y1 * x2;
}

function dot(x1, y1, x2, y2) {
  return x1 * x2 + y1 * y2;
}

function average(first, second) {
  const sum = first + second;
  return Number.isFinite(sum) ? sum / 2 : first / 2 + second / 2;
}

function lineDetails(line) {
  if (![line.x1, line.y1, line.x2, line.y2].every(Number.isFinite)) return null;
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const scale = Math.max(Math.abs(dx), Math.abs(dy));
  if (scale === 0 || !Number.isFinite(scale)) return null;
  const sx = dx / scale;
  const sy = dy / scale;
  const norm = Math.hypot(sx, sy);
  const length = scale * norm;
  if (!Number.isFinite(length)) return null;
  return { x: line.x1, y: line.y1, ux: sx / norm, uy: sy / norm, length, segment: line.segment, ray: !!line.ray };
}

function containsParameter(line, distance) {
  if (!Number.isFinite(distance)) return false;
  const tolerance = DISTANCE_TOLERANCE * line.length;
  if (!line.segment) return !line.ray || distance >= -tolerance;
  return distance >= -tolerance && distance <= line.length + tolerance;
}

function pointOnLine(line, distance) {
  const offset = line.segment ? Math.max(0, Math.min(line.length, distance)) : distance;
  return point(line.x + line.ux * offset, line.y + line.uy * offset);
}

function collinearIntersection(first, second, dx, dy) {
  // Infinite collinear lines and overlapping segments have no unique intersection.
  if (!first.segment && !first.ray || !second.segment && !second.ray) return [];
  const tolerance = DISTANCE_TOLERANCE * Math.max(first.length, second.length);
  if (Math.abs(cross(dx, dy, first.ux, first.uy)) > tolerance) return [];
  const start = dot(dx, dy, first.ux, first.uy);
  const direction = dot(second.ux, second.uy, first.ux, first.uy);
  const end = start + (second.ray ? Infinity : second.length) * direction;
  const low = Math.max(0, Math.min(start, end));
  const high = Math.min(first.ray ? Infinity : first.length, Math.max(start, end));
  if (Math.abs(low - high) > tolerance) return [];
  const contact = pointOnLine(first, average(low, high));
  return contact ? [contact] : [];
}

function intersectLines(first, second) {
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return [];
  const determinant = cross(first.ux, first.uy, second.ux, second.uy);
  if (Math.abs(determinant) <= ANGLE_TOLERANCE) {
    return collinearIntersection(first, second, dx, dy);
  }
  const firstDistance = cross(dx, dy, second.ux, second.uy) / determinant;
  const secondDistance = cross(dx, dy, first.ux, first.uy) / determinant;
  if (!containsParameter(first, firstDistance) || !containsParameter(second, secondDistance)) {
    return [];
  }
  const contact = pointOnLine(first, firstDistance);
  return contact ? [contact] : [];
}

function isCircle(circle) {
  return circle?.kind === "circle" && Number.isFinite(circle.x) && Number.isFinite(circle.y)
    && Number.isFinite(circle.r) && circle.r > 0;
}

function orderedBranches(first, second) {
  if (second) return [first, second];
  return first ? [first] : [];
}

function intersectLineAndCircle(line, circle) {
  const dx = circle.x - line.x;
  const dy = circle.y - line.y;
  const gap = Math.abs(cross(dx, dy, line.ux, line.uy));
  const center = dot(dx, dy, line.ux, line.uy);
  if (!Number.isFinite(gap) || !Number.isFinite(center)) return [];
  const radiusRatio = gap / circle.r;
  if (radiusRatio > 1 + DISTANCE_TOLERANCE) return [];
  if (radiusRatio >= 1 - DISTANCE_TOLERANCE) {
    const contact = containsParameter(line, center) && pointOnLine(line, center);
    return contact ? [contact] : [];
  }
  const offset = circle.r * Math.sqrt((1 - radiusRatio) * (1 + radiusRatio));
  const at = distance => containsParameter(line, distance) ? pointOnLine(line, distance) : null;
  return orderedBranches(at(center - offset), at(center + offset));
}

function intersectCircles(first, second) {
  const baseline = lineDetails({ x1: first.x, y1: first.y, x2: second.x, y2: second.y });
  if (!baseline) return [];
  const { length: separation, ux, uy } = baseline;

  // Scaling here keeps the squared lengths in the chord calculation finite.
  const scale = Math.max(first.r, second.r, separation);
  const r1 = first.r / scale;
  const r2 = second.r / scale;
  const distance = separation / scale;
  const sum = r1 + r2;
  const difference = Math.abs(r1 - r2);
  const outerTolerance = DISTANCE_TOLERANCE * Math.max(distance, sum);
  const innerTolerance = DISTANCE_TOLERANCE * Math.max(distance, difference);
  if (distance > sum + outerTolerance || distance < difference - innerTolerance) {
    return [];
  }
  const offset = r1 === r2 ? distance / 2 : (distance + (r1 - r2) * sum / distance) / 2;
  const x = first.x + ux * offset * scale;
  const y = first.y + uy * offset * scale;
  if (distance >= sum - outerTolerance || (difference > 0 && distance <= difference + innerTolerance)) {
    const contact = point(x, y);
    return contact ? [contact] : [];
  }
  const radiusRatio = Math.abs(offset) / r1;
  const halfChord = first.r * Math.sqrt(Math.max(0, (1 - radiusRatio) * (1 + radiusRatio)));
  return orderedBranches(
    point(x - uy * halfChord, y + ux * halfChord),
    point(x + uy * halfChord, y - ux * halfChord),
  );
}

/**
 * Finds the isolated intersections of constructed lines, segments, and circles.
 * Branches are ordered along the line from its first point to its second,
 * and for two circles start on the left of the first-to-second center line.
 * A clipped branch is null if a later branch survives. Absent trailing
 * branches are omitted, so no intersection is [] and tangency is [point].
 */
export function arcFraction(arc, target) {
  const angle = Math.atan2(target.y - arc.y, target.x - arc.x);
  const turn = 2 * Math.PI;
  let distance = (Math.sign(arc.sweep) * (angle - arc.start) % turn + turn) % turn;
  if (turn - distance < ANGLE_TOLERANCE) distance = 0;
  return distance / Math.abs(arc.sweep);
}

export function intersections(first, second) {
  if (!first || !second) return [];
  if (first.kind === "arc" || second.kind === "arc") {
    const circleOf = v => v.kind === "arc" ? {...v, kind: "circle"} : v;
    return intersections(circleOf(first), circleOf(second)).map(p => p &&
      [first, second].every(v => v.kind !== "arc" || arcFraction(v, p) <= 1 + ANGLE_TOLERANCE) ? p : null);
  }
  const firstLine = first?.kind === "line" ? lineDetails(first) : null;
  const secondLine = second?.kind === "line" ? lineDetails(second) : null;
  if (firstLine && secondLine) return intersectLines(firstLine, secondLine);
  if (firstLine && isCircle(second)) return intersectLineAndCircle(firstLine, second);
  if (secondLine && isCircle(first)) return intersectLineAndCircle(secondLine, first);
  if (isCircle(first) && isCircle(second)) return intersectCircles(first, second);
  return [];
}

function lineThrough(first, second, segment = false) {
  const line = { kind: "line", x1: first.x, y1: first.y, x2: second.x, y2: second.y, segment };
  return lineDetails(line) ? line : null;
}

function lineInDirection(origin, reference, perpendicular) {
  const line = lineDetails(reference);
  if (!line) return null;
  const dx = perpendicular ? -line.uy : line.ux;
  const dy = perpendicular ? line.ux : line.uy;
  const step = Math.max(1, Math.max(Math.abs(origin.x), Math.abs(origin.y)) * Number.EPSILON * 4);
  const end = point(origin.x + dx * step, origin.y + dy * step)
    ?? point(origin.x - dx * step, origin.y - dy * step);
  return end ? lineThrough(origin, end) : null;
}

function transformPoint(node, first, second, third) {
  switch (node.type) {
    case "translation":
      return point(first.x + (third.x - second.x), first.y + (third.y - second.y));
    case "rotation": {
      const radians = (node.angle % 360) * Math.PI / 180;
      const dx = first.x - second.x, dy = first.y - second.y;
      return point(second.x + dx * Math.cos(radians) - dy * Math.sin(radians),
        second.y + dx * Math.sin(radians) + dy * Math.cos(radians));
    }
    case "dilation":
      return point(second.x + node.factor * (first.x - second.x), second.y + node.factor * (first.y - second.y));
    case "reflection": {
      const axis = lineDetails(second);
      const height = cross(axis.ux, axis.uy, first.x - axis.x, first.y - axis.y);
      const k = 1 - foldScale(node);
      return point(first.x + k * height * axis.uy, first.y - k * height * axis.ux);
    }
  }
}

// This override belongs to a replay frame. Saved reflection nodes remain exact mirrors.
function foldScale(node) {
  if (node.foldProgress === undefined) return -1;
  return node.foldProgress === 0.5 ? 0 : Math.cos(Math.PI * node.foldProgress);
}

function transformObject(node, [object, reference, end]) {
  const transform = p => transformPoint(node, p, reference, end);
  if (object.kind === "point") return transform(object);
  if (object.kind === "arc") {
    const sample = t => transform({x: object.x + object.r * Math.cos(object.start + t * object.sweep),
      y: object.y + object.r * Math.sin(object.start + t * object.sweep)});
    if (node.type === "reflection" && node.foldProgress > 0 && node.foldProgress < 1)
      return {kind: "polyline", points: Array.from({length: 65}, (_, i) => sample(i / 64))};
    const center = transform(object), start = sample(0);
    if (!center || !start) return null;
    const r = Math.hypot(start.x - center.x, start.y - center.y);
    return r ? {...center, kind: "arc", r, start: Math.atan2(start.y - center.y, start.x - center.x),
      sweep: object.sweep * (node.type === "reflection" && node.foldProgress !== 0 ? -1 : 1)} : null;
  }
  if (object.kind === "circle") {
    const center = transform(object);
    const radius = object.r * (node.type === "dilation" ? Math.abs(node.factor) : 1);
    if (center && node.type === "reflection" && node.foldProgress > 0 && node.foldProgress < 1) {
      const axis = lineDetails(reference);
      return {...center, kind: "ellipse", rx: radius, ry: Math.abs(foldScale(node)) * radius, ux: axis.ux, uy: axis.uy};
    }
    return center && Number.isFinite(radius) && radius > 0 ? {...center, kind: "circle", r: radius} : null;
  }
  const a = transform({x: object.x1, y: object.y1}), b = transform({x: object.x2, y: object.y2});
  const line = a && b ? lineThrough(a, b, object.segment) : null;
  return line && object.ray ? {...line, ray: true} : line;
}

function interiorAngle(first, second, third) {
  const ax = first.x - second.x, ay = first.y - second.y, bx = third.x - second.x, by = third.y - second.y;
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (!la || !lb) return null;
  const ux = ax / la, uy = ay / la, vx = bx / lb, vy = by / lb;
  const det = ux * vy - uy * vx, dot = ux * vx + uy * vy;
  // Opposite rays use the same half-plane even if the endpoints are swapped.
  const horizontal = ux - vx, vertical = uy - vy;
  const direction = Math.abs(horizontal) >= Math.abs(vertical) ? horizontal : vertical;
  const sweep = dot < 0 && Math.abs(det) < 1e-15 ? Math.sign(direction) * Math.PI : Math.atan2(det, dot);
  return {kind:"measure", x:second.x, y:second.y, start:Math.atan2(ay,ax), sweep,
    value:Math.abs(sweep * 180 / Math.PI), armLength:Math.min(la,lb)};
}

function evaluateNode(node, parents) {
  if (node.type === "point") return point(node.x, node.y);
  // Circle-based constructions are defined again when the projected outline becomes a circle.
  if (parents.some(parent => !parent || parent.kind === "ellipse" || parent.kind === "polyline")) return null;
  if (CONSTRUCTIONS.get(node.type).kind === "image") return transformObject(node, parents);
  const [first, second, third] = parents;
  switch (node.type) {
    case "length":
    case "ratio":
    case "arrows":
    case "ticks": {
      const side = lineDetails(first);
      const value = node.type === "ratio" ? side.length / lineDetails(second).length : side.length;
      return Number.isFinite(value) ? {kind: "measure", x: average(first.x1, first.x2),
        y: average(first.y1, first.y2), ux: side.ux, uy: side.uy, value} : null;
    }
    case "angle":
    case "rightAngle": {
      const angle = interiorAngle(first, second, third);
      return angle && (node.type !== "rightAngle" || Math.abs(angle.value-90) <= 1e-7) ? angle : null;
    }
    case "equalAngles": {
      // Like equal-length ticks, the relation is authored. Dragging updates its
      // two angle shapes without inferring new pairs from rounded readings.
      const a = interiorAngle(first, second, third), b = interiorAngle(parents[3], parents[4], parents[5]);
      return a && b ? {kind: "measure", x:a.x, y:a.y, angles:[a,b]} : null;
    }
    case "line":
      return lineThrough(first, second);
    case "segment":
      return lineThrough(first, second, true);
    case "extension": {
      const a = {x: first.x1, y: first.y1}, b = {x: first.x2, y: first.y2};
      const other = second.x === a.x && second.y === a.y ? b : second.x === b.x && second.y === b.y ? a : null;
      if (!other) return null;
      const ray = lineThrough(second, {x: second.x + second.x - other.x, y: second.y + second.y - other.y});
      return ray ? {...ray, ray: true} : null;
    }
    case "compass": {
      const r = lineDetails(second)?.length;
      return r ? {kind: "circle", x: first.x, y: first.y, r} : null;
    }
    case "arc": {
      const r = Math.hypot(second.x - first.x, second.y - first.y);
      return r > 0 && Number.isFinite(r) ? {kind: "arc", x: first.x, y: first.y, r,
        start: Math.atan2(second.y - first.y, second.x - first.x), sweep: node.sweep * Math.PI / 180} : null;
    }
    case "circle": {
      const r = Math.hypot(second.x - first.x, second.y - first.y);
      return Number.isFinite(r) && r > 0 ? { kind: "circle", x: first.x, y: first.y, r } : null;
    }
    case "midpoint":
      return point(average(first.x, second.x), average(first.y, second.y));
    case "parallel":
      return lineInDirection(first, second, false);
    case "perpendicular":
      return lineInDirection(first, second, true);
    case "foot": {
      const line = lineDetails(second);
      const along = dot(first.x - line.x, first.y - line.y, line.ux, line.uy);
      const foot = point(line.x + along * line.ux, line.y + along * line.uy);
      if (!foot) return null;
      const before = along < 0, outside = second.segment && !containsParameter(line, along);
      return {...foot, normalFrom: [first.x, first.y], baseDirection: [line.ux, line.uy],
        extensionFrom: outside ? (before ? [second.x1, second.y1] : [second.x2, second.y2]) : null};
    }
    case "intersection":
      return intersections(first, second)[node.branch] ?? null;
  }
}

export class Geometry {
  #nodes = [];
  #nextId = 1;
  #types = new Map();

  get nodes() {
    return this.#nodes.map(copyNode);
  }

  add(type, parents = [], options = {}) {
    requireRecord(options, "Construction options");
    validateParents(type, parents, id => this.#types.get(id));
    const resultType = CONSTRUCTIONS.get(type).kind === "image" ? this.#types.get(parents[0]) : type;
    if (this.#nextId >= Number.MAX_SAFE_INTEGER) throw new RangeError("No geometry IDs remain.");
    const id = `g${this.#nextId}`;
    const defaultLabel = CONSTRUCTIONS.get(resultType).kind === "point" ? nextPointLabel(this.#nodes) : "";
    const label = options.label === undefined ? defaultLabel : options.label;
    this.#nodes.push(buildNode(id, type, parents, options, label, this.#nodes));
    this.#types.set(id, resultType);
    this.#nextId += 1;
    return id;
  }

  movePoint(id, x, y) {
    const node = this.#nodes.find(candidate => candidate.id === id);
    if (node?.type !== "point") return false;
    storePointCoordinates(node, x, y);
    return true;
  }

  remove(id) {
    const removed = new Set([id]);
    const originalCount = this.#nodes.length;
    this.#nodes = this.#nodes.filter(node => {
      if (node.id !== id && !node.parents.some(parent => removed.has(parent))) return true;
      removed.add(node.id);
      this.#types.delete(node.id);
      return false;
    });
    return this.#nodes.length !== originalCount;
  }

  evaluate(overrides) {
    const values = new Map();
    for (const node of this.#nodes) {
      const parents = node.parents.map(id => values.get(id));
      const fields = overrides?.get(node.id);
      values.set(node.id, evaluateNode(fields ? {...node, ...fields} : node, parents));
    }
    return values;
  }

  snapshot() {
    return { version: SNAPSHOT_VERSION, nextId: this.#nextId, nodes: this.nodes };
  }

  load(snapshot) {
    requireRecord(snapshot, "Geometry snapshot");
    if (snapshot.version !== SNAPSHOT_VERSION || !Array.isArray(snapshot.nodes)) {
      throw new TypeError("Unsupported geometry snapshot.");
    }

    const types = new Map();
    const nodes = [];
    let nextId = 1;
    for (const saved of snapshot.nodes) {
      requireRecord(saved, "Geometry node");
      const match = typeof saved.id === "string" && /^g([1-9]\d*)$/.exec(saved.id);
      const number = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(number) || number >= Number.MAX_SAFE_INTEGER || types.has(saved.id)) {
        throw new TypeError("The snapshot has a duplicate or invalid node ID.");
      }
      validateParents(saved.type, saved.parents, id => types.get(id));
      const node = buildNode(saved.id, saved.type, saved.parents, saved, saved.label, nodes);
      nodes.push(node);
      types.set(node.id, CONSTRUCTIONS.get(node.type).kind === "image" ? types.get(node.parents[0]) : node.type);
      nextId = Math.max(nextId, number + 1);
    }
    if (snapshot.nextId !== undefined) {
      if (!Number.isSafeInteger(snapshot.nextId) || snapshot.nextId < nextId) {
        throw new TypeError("The snapshot has an invalid next node ID.");
      }
      nextId = snapshot.nextId;
    }
    this.#types = types;
    this.#nodes = nodes;
    this.#nextId = nextId;
    return this;
  }
}
