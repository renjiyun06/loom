// The +x axis points from the body's origin to a material point. Decoration
// coordinates are in board units in that frame; an unbound mark uses board coordinates.
export function bodyPose(body, values) {
  const o = values.get(body.origin), a = values.get(body.axis);
  if (o?.kind !== 'point' || a?.kind !== 'point') return null;
  const dx = a.x - o.x, dy = a.y - o.y, length = Math.hypot(dx, dy);
  return length > 0 ? {x:o.x, y:o.y, c:dx/length, s:dy/length, length} : null;
}

export function bodyToWorld(pose, [x,y]) {
  return [pose.x + pose.c*x - pose.s*y, pose.y + pose.s*x + pose.c*y];
}

export function worldToBody(pose, [x,y]) {
  const dx = x-pose.x, dy = y-pose.y;
  return [pose.c*dx + pose.s*dy, -pose.s*dx + pose.c*dy];
}

export function markOwners(bodies) {
  const owners = new Map();
  for (const body of bodies ?? []) for (const id of body.marks) owners.set(id, body);
  return owners;
}
