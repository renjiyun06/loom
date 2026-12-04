// A camera over the live diagram. Only the example sheet and its links are synthetic.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mix = (a,b,t) => a + (b-a)*t;
const radians = angle => angle * Math.PI / 180;
const samples = [
  {label:"主题筛选", x:.32, y:.82, sources:["zhihu", "session:main"]},
  {label:"阅读记录", x:.69, y:.82, sources:["browser", "zhihu"]},
];
const homeYaw = -10, homeTilt = 48;

// Fit both sheets once at the home orientation. Orbiting keeps the eye at the
// same distance. Reserve room in front of it even at maximum layer spacing.
function cameraDistance(width, height, halfWidth, halfHeight, halfGap, focal) {
  const orientation = new DOMMatrix().rotateAxisAngle(1,0,0,homeTilt).rotate(homeYaw);
  let distance = Math.hypot(halfWidth, halfHeight, halfGap * 1.45) * 1.05;
  for (const x of [-halfWidth, halfWidth]) {
    for (const y of [-halfHeight, halfHeight]) {
      for (const z of [-halfGap, halfGap]) {
        const point = orientation.transformPoint({x, y, z});
        const horizontal = Math.abs(point.x) / Math.max(1, width/2 - 40);
        const vertical = Math.abs(point.y) / Math.max(1, height/2 - 55);
        distance = Math.max(distance, point.z + focal * Math.max(horizontal, vertical));
      }
    }
  }
  return distance;
}

export function createDepthView(svg, world, scene, onMode) {
  const stage = svg.closest(".desktop-business-stage"), find = s => stage?.querySelector(s);
  const toggle = find("#businessDepth"), input = find("#businessOrbit");
  if (!toggle || !input) return null;
  const drawing = svg.parentElement, options = find("#businessDepthOptions"), gap = find("#businessDepthGap");
  const hint = find(".bc-orbit-help"), home = find("#businessDepthHome");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController(), listen = (el, name, fn, extra) =>
    el.addEventListener(name, fn, {signal:listeners.signal, ...extra});
  function make(tag, parent, cls, text) {
    const el = document.createElementNS(svg.namespaceURI, tag);
    if (cls) el.setAttribute("class", cls);
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  const lowerPlane = make("svg", drawing, "bc-depth-plane");
  const linkLayer = make("svg", drawing, "bc-depth-lines");
  drawing.insertBefore(lowerPlane, svg);
  drawing.insertBefore(linkLayer, svg);
  const lowerContent = make("g", lowerPlane);
  const decor = make("g", svg, "bc-depth-decor");
  const orbit = make("g", svg, "bc-orbit-world");
  orbit.append(world);
  const lower = make("polygon", lowerContent, "bc-sheet bc-sheet-lower");
  const upper = make("polygon", decor, "bc-sheet bc-sheet-upper");
  const lines = samples.map(() => make("line", linkLayer, "bc-depth-link"));
  const badges = samples.map(s => {
    const g = make("g", lowerContent, "bc-depth-card");
    const box = make("rect", g);
    for (const [k,v] of Object.entries({x:-84,y:-24,width:168,height:48,rx:6})) box.setAttribute(k,v);
    make("text", g, null, s.label);
    return g;
  });
  const anchors = make("g", svg, "bc-depth-anchors");
  const surfaces = [lowerPlane, linkLayer, decor, anchors];
  for (const el of surfaces) { el.setAttribute("aria-hidden","true"); el.style.display = "none"; }
  const markers = samples.map(() => {
    const g=make("g", anchors);
    make("circle", g, "bc-depth-pin").setAttribute("r",3.5);
    const name=make("text", g, "bc-depth-source");
    name.setAttribute("x",8); name.setAttribute("y",-4);
    return {g,name};
  });
  const upperName = make("text", decor, "bc-sheet-title", "业务层");
  const lowerName = make("text", lowerContent, "bc-sheet-title", "示例层");
  const initial = () => ({yaw:homeYaw, tilt:homeTilt, zoom:1, panX:0, panY:0});
  let camera = initial(), active = false, progress = 0, frame = 0, drag;

  function render() {
    const {bounds, nodes, view, width:w, height:h} = scene();
    toggle.disabled = !bounds && !active;
    if (!progress || !bounds || !w || !h) {
      for (const el of surfaces) el.style.display = "none";
      svg.style.removeProperty("transform"); orbit.removeAttribute("transform");
      return;
    }
    for (const el of surfaces) { el.style.display = ""; el.style.opacity = progress; }
    const l=bounds.left-32, r=bounds.right+32, t=bounds.top-32, b=bounds.bottom+32;
    const gx = r-l, gy = b-t;
    // First put the live SVG and the example graphics into the same world units.
    const unit = Math.max(.001, Math.min(w/gx, h/gy));
    const scale = mix(view.scale, unit, progress);
    const cx=mix(view.x,(l+r)/2,progress), cy=mix(view.y,(t+b)/2,progress);
    const layout = new DOMMatrix().translate(w/2,h/2).scale(scale).translate(-cx,-cy);
    const flat = new DOMMatrix().translate(w/2,h/2).scale(view.scale).translate(-view.x,-view.y);
    orbit.setAttribute("transform", layout.multiply(flat.inverse()).toString());
    for (const group of [decor, anchors, lowerContent]) group.setAttribute("transform", layout.toString());

    // A pinhole camera with a 40-degree vertical field of view. CSS projects
    // the original SVGs; the links use these exact matrices and the same w divide.
    const focal = h / (2 * Math.tan(radians(20)));
    const halfGap = Math.min(gx,gy) * unit * .22;
    const distance = mix(focal, cameraDistance(w,h,gx*unit/2,gy*unit/2,halfGap,focal), progress);
    const perspective = new DOMMatrix();
    perspective.m34 = -1/focal;
    const zoom = mix(1, camera.zoom, progress);
    const cameraMatrix = new DOMMatrix().translate(w/2 + camera.panX*progress, h/2 + camera.panY*progress)
      .scale(zoom,zoom).multiply(perspective).translate(0,0,focal-distance)
      .rotateAxisAngle(1,0,0,camera.tilt*progress).rotate(camera.yaw*progress);
    const elevation = halfGap * Number(gap.value)/100 * progress;
    const onPlane = z => cameraMatrix.translate(0,0,z).translate(-w/2,-h/2);
    const topMatrix = onPlane(elevation), bottomMatrix = onPlane(-elevation);
    svg.style.transform = topMatrix.toString();
    lowerPlane.style.transform = bottomMatrix.toString();
    const topWorld = topMatrix.multiply(layout), bottomWorld = bottomMatrix.multiply(layout);
    const project = (matrix,x,y) => {
      const p = matrix.transformPoint({x,y});
      return [p.x/p.w, p.y/p.w];
    };
    const corners = [[l,t],[r,t],[r,b],[l,b]];
    for (const el of [lower,upper]) el.setAttribute("points",corners.join(" "));
    const place = (el,x,y) => el.setAttribute("transform", `translate(${x} ${y})`);
    place(upperName,l+12,t+22); place(lowerName,l+12,b-8);
    samples.forEach((sample,i) => {
      const source = sample.sources.map(id=>nodes.get(id)).find(Boolean);
      const destX=l+sample.x*gx, destY=t+sample.y*gy;
      place(badges[i],destX,destY);
      const {g,name}=markers[i];
      g.style.display = lines[i].style.display = source ? "" : "none";
      if (!source) return;
      const sourceX=source.x+source.width, sourceY=source.y+source.height*.6;
      place(g,sourceX,sourceY);
      const [x1,y1]=project(topWorld,sourceX,sourceY);
      const [x2,y2]=project(bottomWorld,destX,destY-24);
      for (const [key,v] of Object.entries({x1,y1,x2,y2})) lines[i].setAttribute(key,v);
      if (name.textContent!==source.title) name.textContent=source.title;
    });
  }
  function cleanup() {
    drawing.inert=false; delete stage.dataset.depth; input.hidden=true;
    onMode();
  }
  function finishDrag() {
    if (!drag) return;
    const id=drag.id; drag=null; input.classList.remove("dragging");
    if (input.hasPointerCapture(id)) input.releasePointerCapture(id);
  }
  function setMode(next, instant=false) {
    if (next && !scene().bounds) return;
    cancelAnimationFrame(frame); frame=0; finishDrag();
    active=next; const target=next?1:0, start=progress, begin=performance.now();
    toggle.setAttribute("aria-pressed",String(next)); toggle.textContent=next?"返回平面":"立体视图";
    options.hidden=hint.hidden=!next;
    if (next) { stage.dataset.depth="true"; drawing.inert=true; input.hidden=false; input.focus({preventScroll:true}); onMode(); }
    const duration=instant||reduced.matches?0:340*Math.abs(target-start);
    function step(now) {
      const t=duration?clamp((now-begin)/duration,0,1):1;
      progress=mix(start,target,t*t*(3-2*t)); render();
      if(t<1) frame=requestAnimationFrame(step);
      else {frame=0;if(!active) cleanup();}
    }
    step(begin);
  }
  function back() {setMode(false);toggle.focus({preventScroll:true});}
  listen(toggle,"click",()=>active?back():setMode(true));
  listen(home,"click",()=>{camera=initial(); gap.value="100"; render();});
  listen(gap,"input",render);
  listen(input,"pointerdown",e=>{
    if(!active || drag || (e.button!==0 && e.button!==1)) return;
    input.focus({preventScroll:true}); input.setPointerCapture(e.pointerId);
    drag={id:e.pointerId, x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1,...camera};
    input.classList.add("dragging"); e.preventDefault();
  });
  listen(input,"pointermove",e=>{
    if(!drag || e.pointerId!==drag.id) return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if(drag.pan) {camera.panX=drag.panX+dx;camera.panY=drag.panY+dy;}
    else {camera.yaw=clamp(drag.yaw+dx*.24,-65,65);camera.tilt=clamp(drag.tilt-dy*.22,15,68);}
    render();
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture"])
    listen(input,name,e=>{if(drag?.id===e.pointerId) finishDrag();});
  function zoom(factor, dx=0, dy=0) {
    const old=camera.zoom; camera.zoom=clamp(old*factor,.45,5);
    const ratio=camera.zoom/old;
    camera.panX=dx+(camera.panX-dx)*ratio;camera.panY=dy+(camera.panY-dy)*ratio;render();
  }
  listen(input,"wheel",e=>{
    e.preventDefault();const rect=input.getBoundingClientRect();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?rect.height:1);
    zoom(Math.exp(clamp(-dy*.0015,-1,1)),e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2);
  },{passive:false});
  listen(stage,"keydown",e=>{
    if(!active)return;
    if(e.key==="Escape"){e.preventDefault();back();return;}
    if(e.target!==input)return;
    const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(dir){
      if(e.shiftKey){camera.panX+=dir[0]*32;camera.panY+=dir[1]*32;}
      else {camera.yaw=clamp(camera.yaw+dir[0]*6,-65,65);camera.tilt=clamp(camera.tilt-dir[1]*6,15,68);}
      render();
    } else if (["+", "=", "-"].includes(e.key)) zoom(e.key==="-"?1/1.2:1.2);
    else return;
    e.preventDefault();
  });
  return {get active(){return active;}, render, leave(){if(active||frame)setMode(false,true);},
    destroy(){cancelAnimationFrame(frame);listeners.abort();finishDrag();lowerPlane.remove();linkLayer.remove();
      svg.style.removeProperty("transform");cleanup();}};
}
