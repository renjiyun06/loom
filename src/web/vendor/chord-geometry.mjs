const SNAPSHOT_VERSION = 1;
const ANGLE_TOLERANCE = 1e-12;
const DISTANCE_TOLERANCE = 1e-10;

const CONSTRUCTIONS = new Map([
  ["point", { kind: "point", parents: [] }],
  ["line", { kind: "line", parents: ["point", "point"] }],
  ["segment", { kind: "line", parents: ["point", "point"] }],
  ["circle", { kind: "circle", parents: ["point", "point"] }],
  ["midpoint", { kind: "point", parents: ["point", "point"] }],
  ["parallel", { kind: "line", parents: ["point", "line"] }],
  ["perpendicular", { kind: "line", parents: ["point", "line"] }],
  ["intersection", { kind: "point", parents: ["curve", "curve"] }],
]);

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

function validateParents(type, parents, kindOf) {
  const construction = CONSTRUCTIONS.get(type);
  if (!construction) throw new RangeError(`Unknown construction type: ${type}.`);
  if (!Array.isArray(parents) || parents.length !== construction.parents.length) {
    throw new TypeError(`${type} requires ${construction.parents.length} parent objects.`);
  }
  for (const [index, required] of construction.parents.entries()) {
    const actual = kindOf(parents[index]);
    const compatible = required === "curve"
      ? actual === "line" || actual === "circle"
      : actual === required;
    if (!compatible) {
      throw new TypeError(`Parent ${index + 1} of ${type} must be an existing ${required}.`);
    }
  }
}

function buildNode(id, type, parents, options, label) {
  if (typeof label !== "string") throw new TypeError("A label must be a string.");
  const node = { id, type, parents: [...parents], label };
  if (options.color !== undefined) {
    if (typeof options.color !== "string" || !/^#[0-9a-f]{6}$/i.test(options.color)) {
      throw new TypeError("A geometry color must use #RRGGBB.");
    }
    node.color = options.color.toLowerCase();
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
  return { x: line.x1, y: line.y1, ux: sx / norm, uy: sy / norm, length, segment: line.segment };
}

function containsParameter(line, distance) {
  if (!Number.isFinite(distance)) return false;
  if (!line.segment) return true;
  const tolerance = DISTANCE_TOLERANCE * line.length;
  return distance >= -tolerance && distance <= line.length + tolerance;
}

function pointOnLine(line, distance) {
  const offset = line.segment ? Math.max(0, Math.min(line.length, distance)) : distance;
  return point(line.x + line.ux * offset, line.y + line.uy * offset);
}

function collinearIntersection(first, second, dx, dy) {
  // Infinite collinear lines and overlapping segments have no unique intersection.
  if (!first.segment || !second.segment) return [];
  const tolerance = DISTANCE_TOLERANCE * Math.max(first.length, second.length);
  if (Math.abs(cross(dx, dy, first.ux, first.uy)) > tolerance) return [];
  const start = dot(dx, dy, first.ux, first.uy);
  const end = start + second.length * dot(second.ux, second.uy, first.ux, first.uy);
  const low = Math.max(0, Math.min(start, end));
  const high = Math.min(first.length, Math.max(start, end));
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
export function intersections(first, second) {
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

function evaluateNode(node, parents) {
  if (node.type === "point") return point(node.x, node.y);
  if (parents.includes(null)) return null;
  const [first, second] = parents;
  switch (node.type) {
    case "line":
      return lineThrough(first, second);
    case "segment":
      return lineThrough(first, second, true);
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
    case "intersection":
      return intersections(first, second)[node.branch] ?? null;
  }
}

export class Geometry {
  #nodes = [];
  #nextId = 1;

  get nodes() {
    return this.#nodes.map(copyNode);
  }

  add(type, parents = [], options = {}) {
    requireRecord(options, "Construction options");
    validateParents(type, parents, id => {
      const parent = this.#nodes.find(node => node.id === id);
      return CONSTRUCTIONS.get(parent?.type)?.kind;
    });
    if (this.#nextId >= Number.MAX_SAFE_INTEGER) throw new RangeError("No geometry IDs remain.");
    const id = `g${this.#nextId}`;
    const defaultLabel = CONSTRUCTIONS.get(type).kind === "point" ? nextPointLabel(this.#nodes) : "";
    const label = options.label === undefined ? defaultLabel : options.label;
    this.#nodes.push(buildNode(id, type, parents, options, label));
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
      return false;
    });
    return this.#nodes.length !== originalCount;
  }

  evaluate() {
    const values = new Map();
    for (const node of this.#nodes) {
      const parents = node.parents.map(id => values.get(id));
      values.set(node.id, evaluateNode(node, parents));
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

    const kinds = new Map();
    const nodes = [];
    let nextId = 1;
    for (const saved of snapshot.nodes) {
      requireRecord(saved, "Geometry node");
      const match = typeof saved.id === "string" && /^g([1-9]\d*)$/.exec(saved.id);
      const number = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(number) || number >= Number.MAX_SAFE_INTEGER || kinds.has(saved.id)) {
        throw new TypeError("The snapshot has a duplicate or invalid node ID.");
      }
      validateParents(saved.type, saved.parents, id => kinds.get(id));
      const node = buildNode(saved.id, saved.type, saved.parents, saved, saved.label);
      nodes.push(node);
      kinds.set(node.id, CONSTRUCTIONS.get(node.type).kind);
      nextId = Math.max(nextId, number + 1);
    }
    if (snapshot.nextId !== undefined) {
      if (!Number.isSafeInteger(snapshot.nextId) || snapshot.nextId < nextId) {
        throw new TypeError("The snapshot has an invalid next node ID.");
      }
      nextId = snapshot.nextId;
    }
    this.#nodes = nodes;
    this.#nextId = nextId;
    return this;
  }
}
