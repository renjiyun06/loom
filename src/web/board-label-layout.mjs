// All coordinates are CSS pixels in the drawing surface. Broad-phase bins keep
// label placement local even on boards containing long lines or many points.
const tile = 32;
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

function crosses(x, y, u, v, box) {
  let lo = 0, hi = 1;
  for (const [origin, delta, near, far] of [[x, u-x, box.x, box.r], [y, v-y, box.y, box.b]]) {
    if (!delta) { if (origin < near || origin > far) return false; continue; }
    const a = (near-origin)/delta, b = (far-origin)/delta;
    lo = Math.max(lo, Math.min(a,b)); hi = Math.min(hi, Math.max(a,b));
    if (lo > hi) return false;
  }
  return true;
}

export class LabelSpace {
  constructor(width, height) {
    this.width = width; this.height = height; this.cells = new Map(); this.labels = []; this.points = [];
    this.columns = Math.ceil(width/tile) + 1;
  }
  visit(box, fn) {
    const right = Math.floor(Math.min(box.r, this.width)/tile);
    const bottom = Math.floor(Math.min(box.b, this.height)/tile);
    for (let j = Math.max(0, Math.floor(box.y/tile)); j <= bottom; j++)
      for (let i = Math.max(0, Math.floor(box.x/tile)); i <= right; i++)
        if (fn(j*this.columns+i)) return true;
    return false;
  }
  add(box) {
    this.visit(box, key => {
      let entries = this.cells.get(key);
      if (!entries) this.cells.set(key, entries = []);
      entries.push(box);
    });
  }
  line(x, y, u, v, radius = 2) {
    const box = {x: Math.min(x,u)-radius, y: Math.min(y,v)-radius, r: Math.max(x,u)+radius, b: Math.max(y,v)+radius,
      segment: [x,y,u,v], radius};
    this.add(box);
  }
  occupied(box) {
    return this.visit(box, key => this.cells.get(key)?.some(item => {
      if (item.r < box.x || item.x > box.r || item.b < box.y || item.y > box.b) return false;
      if (!item.segment) return true;
      const pad = item.radius;
      return crosses(...item.segment, {x:box.x-pad,y:box.y-pad,r:box.r+pad,b:box.b+pad});
    }));
  }
  place(label, previous) {
    const {x,y,w,h,ax,ay,pad=3} = label;
    const tryAt = (dx,dy,nearOnly = false) => {
      const box = {x:x+dx-pad,y:y+dy-pad,r:x+dx+w+pad,b:y+dy+h+pad};
      if (box.x < 1 || box.y < 1 || box.r > this.width-1 || box.b > this.height-1 || this.occupied(box)) return null;
      const end = {x:clamp(ax,box.x,box.r),y:clamp(ay,box.y,box.b)};
      // Judge attachment by the distance to the actual glyph, independently of
      // which side of the point the original baseline happened to be on.
      const distance = (px,py) => Math.hypot(px-clamp(px,box.x+pad,box.r-pad),py-clamp(py,box.y+pad,box.b-pad));
      const own = distance(ax,ay);
      const nearby = !label.measure && own <= 21 && !this.points.some(p =>
        p.id !== label.id && distance(p.x,p.y) < own+4);
      if (nearOnly && !nearby) return null;
      const leader = label.measure ? Math.hypot(dx,dy) > 6 : !nearby;
      if (leader) {
        if(this.labels.some(other=>crosses(ax,ay,end.x,end.y,other)))return null;
        this.line(ax,ay,end.x,end.y,0.8);
      }
      this.labels.push(box); this.add(box);
      return {dx,dy,end,leader};
    };
    if (!label.measure) {
      let near = previous && tryAt(previous.dx,previous.dy,true);
      if (near) return near;
      for (const gap of [8,12,16,20]) {
        for (const [sx,sy] of [[1,-1],[-1,-1],[1,1],[-1,1],[1,0],[-1,0],[0,-1],[0,1]]) {
          const dx = ax-x+(sx>0 ? gap : sx<0 ? -w-gap : -w/2);
          const dy = ay-y+(sy>0 ? gap : sy<0 ? -h-gap : -h/2);
          near = tryAt(dx,dy,true);
          if (near) return near;
        }
      }
    }
    let found = previous && tryAt(previous.dx,previous.dy);
    if (found) return found;
    found = tryAt(0,0);
    if (found) return found;
    for (const radius of [6,12,19,27,36,48,64,84]) {
      for (let j=0;j<16;j++) {
        const a = j * Math.PI/8;
        found = tryAt(Math.round(radius*Math.cos(a)),Math.round(radius*Math.sin(a)));
        if (found) return found;
      }
    }
    // Use the nearest free margin slot before moving a label to the wrapping key.
    const left = pad+2-x, right = this.width-pad-2-w-x;
    const top = pad+2-y, bottom = this.height-pad-2-h-y;
    const edges = [[left,0],[right,0],[0,top],[0,bottom]].sort((a,b)=>Math.hypot(...a)-Math.hypot(...b));
    for (const [dx,dy] of edges) {
      const vertical = dx !== 0;
      const step = vertical ? h+2*pad : w+2*pad;
      const extent = vertical ? this.height : this.width;
      for (let shift=0;shift<extent;shift+=Math.max(4,step))
        for (const sign of shift ? [1,-1] : [1]) {
          found = tryAt(dx+(vertical?0:shift*sign),dy+(vertical?shift*sign:0));
          if (found) return found;
        }
    }
    return null;
  }
}
