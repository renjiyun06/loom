// Runs in the offline Chromium preflight. Read ink and composed transforms from the
// production SVG, independently of the matrix used by the renderer.
import {onset} from '/board-tracks.mjs';

const dist = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const angle = (a,b) => Math.atan2(b.y-a.y,b.x-a.x);
const turn = d => Math.atan2(Math.sin(d),Math.cos(d));

export function sampleBodyMotion(scene, step, times) {
  const transition = scene.transitionDuration;
  const doc = scene.snapshot.document;
  const relevant = new Set(doc.guideRims);
  for (const body of doc.bodies ?? [])
    for (const id of [body.origin,body.axis,body.rim,body.noSlip?.track]) if (id) relevant.add(id);
  for (let i=doc.geometry.nodes.length-1;i>=0;i--) {
    const node = doc.geometry.nodes[i];
    if (relevant.has(node.id)) for (const parent of node.parents) relevant.add(parent);
  }
  const changes = scene.motionSteps[scene.index].filter(change=>relevant.has(change.id));
  const actions = [...changes,...(step.folds ?? []).filter(f=>f.targets.some(id=>relevant.has(id)))];
  // Include easing knots and the interiors of holds/moves, even if an entire
  // revolution finishes at the same screen position as it started.
  const totalAngle = changes.reduce((sum,a) => sum + Math.abs((a.to.angle ?? 0)-(a.from.angle ?? 0)),0);
  const count = Math.max(12,Math.ceil(totalAngle/15));
  if (count > 2048) throw Error('第 '+(scene.index+1)+' 步旋转圈数过多，请拆步后检查。');
  for (const action of actions) {
    const a = action.startMs ?? 0, b = action.endMs ?? transition;
    if (Array.isArray(action.pace)) for (const [t] of action.pace) times.add(a+(b-a)*t);
    for (let i=0;i<=count;i++) times.add(a+(b-a)*onset(i/count,action.pace));
  }
  // Independent display effects can also move a mark while the model is at rest.
  for (let i=0;i<=8;i++) times.add(transition*i/8);
}

export function bodyInspector(scene, doc, still) {
  const surface = scene.surface, marks = new Map(doc.marks.map(m => [m.id,m]));
  const auxiliary = new Set(doc.geometry.nodes.filter(n=>n.auxiliary).map(n=>n.id));
  const history = new Map();
  function projected(p) {
    const [x,y] = scene.screen([p.x,p.y]);
    return new DOMPoint(x,y);
  }
  function read(el, p) {
    const matrix = surface.getScreenCTM().inverse().multiply(el.getScreenCTM());
    return new DOMPoint(p.x,p.y).matrixTransform(matrix);
  }
  const attr = (el,name) => el[name].baseVal.value;
  return (step,time) => {
    const values = scene.frameValues ?? still;
    const where = (step ? '第 '+step+' 步 '+Math.round(time)+' 毫秒' : '编辑视图')+'（'+surface.clientWidth+' 像素宽）';
    const fail = (id,message) => { throw Error(where+'，'+id+' '+message+'。'); };
    function ink(id, selector) {
      const group = surface.querySelector('[data-object="'+id+'"]');
      if (!group && !step && auxiliary.has(id)) return null;
      const el = selector ? group?.querySelector(selector) : group;
      if (!el) fail(id,'缺少用于核对运动的实际图形');
      return el.getClientRects().length ? el : null;
    }
    function point(id) {
      const v = values.get(id);
      if (v?.kind !== 'point') fail(id,'定位点在这一帧不存在');
      const expected = projected(v), el = ink(id,'circle:not(.hit)');
      if (el && dist(read(el,{x:attr(el,'cx'),y:attr(el,'cy')}),expected)>.25) fail(id,'实际点位偏离几何位置');
      return expected;
    }
    function circle(id) {
      const v = values.get(id);
      if (v?.kind !== 'circle' || !(v.r > 0)) fail(id,'圆在这一帧退化或缺失');
      const center = projected(v), r = v.r*scene.scale, el = ink(id,'circle:not(.hit)');
      if (!el) return {center,r};
      const local = {x:attr(el,'cx'),y:attr(el,'cy')}, c = read(el,local);
      const start = read(el,el.getPointAtLength(0));
      const ninety = read(el,{x:local.x,y:local.y+attr(el,'r')});
      if (dist(center,c)>.25 || Math.abs(dist(c,start)-r)>.25 || Math.abs(dist(c,ninety)-r)>.25)
        fail(id,'实际圆心或半径偏离几何位置');
      return {center:c,r,el,start};
    }
    function rimPhase(wheel) {
      let heading = angle(wheel.center,wheel.start);
      const style = getComputedStyle(wheel.el);
      if (style.strokeDasharray !== 'none' && !wheel.el.closest('[data-tracing]'))
        heading -= parseFloat(style.strokeDashoffset)/wheel.r;
      return heading;
    }
    function fixedPhase(id,rail) {
      if (rail.el && Math.abs(turn(rimPhase(rail)))*rail.r>.25) fail(id,'参考圆的刻线方向发生变化');
    }
    for (const id of doc.guideRims ?? []) if (values.get(id)?.kind === 'circle') fixedPhase(id,circle(id));
    for (const body of doc.bodies ?? []) {
      const center = point(body.origin), axis = point(body.axis), heading = angle(center,axis);
      const baseLength = dist(projected(still.get(body.origin)),projected(still.get(body.axis)));
      if (!dist(center,axis) || Math.abs(dist(center,axis)-baseLength)>.05) fail(body.axis,'材料点到刚体原点的距离改变');
      const c = Math.cos(heading), s = Math.sin(heading), scale = scene.scale;
      const expected = (x,y) => ({x:center.x+scale*(c*x+s*y),y:center.y+scale*(s*x-c*y)});
      const check = (id,p,q) => { if (dist(p,q)>.25) fail(id,'附着标记偏离刚体 '+body.origin+' 的位置或方向'); };
      for (const id of body.marks) {
        const m = marks.get(id), el = ink(id);
        if (!el) continue;
        if (m.type === 'stroke') {
          for (const i of new Set([0,Math.floor(m.points.length/2),m.points.length-1]))
            check(id,read(el,el.points.getItem(i)),expected(...m.points[i]));
        } else {
          const anchor = m.writing ? {x:0,y:0} : {x:attrText(el,'x'),y:attrText(el,'y')};
          const p = read(el,anchor), q = read(el,{x:anchor.x+1,y:anchor.y});
          check(id,p,expected(m.x,m.y));
          if (Math.abs(turn(angle(p,q)-heading))>.003) fail(id,'文字朝向偏离刚体');
        }
      }
      if (!body.rim) continue;
      const wheel = circle(body.rim), r = wheel.r;
      check(body.rim,wheel.center,center);
      if (Math.abs(r-still.get(body.rim).r*scale)>.05) fail(body.rim,'刚体轮缘的半径发生变化');
      let phase = heading;
      if (wheel.el) {
        phase = rimPhase(wheel);
        if (Math.abs(turn(phase-heading))*r>.25) fail(body.rim,'轮缘刻线与材料点 '+body.axis+' 的夹角改变');
      }
      if (!body.noSlip) continue;
      const {track,side} = body.noSlip, base = still.get(track);
      let coordinate, factor;
      const circular = side !== 'line';
      if (circular) {
        const rail = circle(track), orbit = dist(center,rail.center);
        fixedPhase(track,rail);
        if (dist(rail.center,projected(base))>.05 || Math.abs(rail.r-base.r*scale)>.05) fail(track,'滚动轨道发生移动');
        const radius = side === 'inside' ? rail.r-r : rail.r+r;
        if (!(radius>0) || Math.abs(orbit-radius)>.1) fail(body.rim,'与圆轨道 '+track+' 未保持相切');
        coordinate = angle(rail.center,center);
        factor = (side === 'inside' ? 1 : -1)*radius;
      } else {
        const v = values.get(track), el = ink(track,'line:not(.hit)');
        if (v?.kind !== 'line') fail(track,'直线轨道缺失');
        const a = projected({x:base.x1,y:base.y1}), b = projected({x:base.x2,y:base.y2});
        const len = dist(a,b), ux = (b.x-a.x)/len, uy = (b.y-a.y)/len;
        const normal = p => (p.y-a.y)*ux-(p.x-a.x)*uy;
        for (const i of [1,2]) {
          if (Math.hypot(v['x'+i]-base['x'+i],v['y'+i]-base['y'+i])*scale>.1) fail(track,'直线轨道发生移动');
          const p = el ? read(el,{x:attr(el,'x'+i),y:attr(el,'y'+i)}) : projected({x:v['x'+i],y:v['y'+i]});
          if (Math.abs(normal(p))>.1) fail(track,'直线轨道发生移动');
        }
        if (Math.abs(Math.abs(normal(center))-r)>.1) fail(body.rim,'与直线轨道 '+track+' 未保持相切');
        coordinate = (center.x-a.x)*ux+(center.y-a.y)*uy;
        factor = Math.sign(normal(center));
      }
      const prior = history.get(body);
      let drift = prior?.drift ?? 0, distance = prior?.distance ?? 0;
      if (prior) {
        const delta = coordinate-prior.coordinate, travel = factor*(circular ? turn(delta) : delta);
        const slip = travel+r*turn(phase-prior.phase);
        drift += slip;
        distance += Math.abs(travel);
        if (factor*prior.factor<0 || Math.abs(slip)>.08+Math.abs(travel)*.001 || Math.abs(drift)>.12+distance*.0001)
          fail(body.rim,'在轨道 '+track+' 接触处打滑');
      }
      history.set(body,{coordinate,phase,factor,drift,distance});
    }
  };
}

function attrText(el,name) { return el[name].baseVal.getItem(0).value; }
