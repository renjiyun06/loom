// A camera over the live diagram. Only the example sheet and its links are synthetic.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mix = (a,b,t) => a + (b-a)*t;
const radians = angle => angle * Math.PI / 180;
const samples = [
  {label:"主题筛选", x:.32, y:.82, sources:["zhihu", "session:main"]},
  {label:"阅读记录", x:.69, y:.82, sources:["browser", "zhihu"]},
];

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
  const orbit = make("g", svg, "bc-orbit-world");
  orbit.append(world); // The real nodes never leave this group, even when the view changes.
  const decor = make("g", svg, "bc-depth-decor");
  svg.insertBefore(decor, orbit);
  decor.setAttribute("aria-hidden","true");
  decor.style.display = "none";
  const lower = make("polygon", decor, "bc-sheet bc-sheet-lower");
  const upper = make("polygon", decor, "bc-sheet bc-sheet-upper");
  const lines = samples.map(() => make("line", decor, "bc-depth-link"));
  const badges = samples.map(s => {
    const g = make("g", decor, "bc-depth-card");
    const box = make("rect", g);
    for (const [k,v] of Object.entries({x:-45,y:-13,width:90,height:26,rx:5})) box.setAttribute(k,v);
    make("text", g, null, s.label);
    return g;
  });
  const anchors = make("g", svg, "bc-depth-anchors");
  anchors.style.display="none";
  anchors.setAttribute("aria-hidden","true");
  const markers = samples.map(() => {
    const g=make("g", anchors);
    make("circle", g, "bc-depth-pin").setAttribute("r",3.5);
    const name=make("text", g, "bc-depth-source");
    name.setAttribute("x",8); name.setAttribute("y",-4);
    return {g,name};
  });
  const upperName = make("text", decor, "bc-sheet-title", "业务层");
  const lowerName = make("text", decor, "bc-sheet-title", "示例层");
  const initial = () => ({yaw:-10, tilt:48, zoom:1, panX:0, panY:0});
  let camera = initial(), active = false, progress = 0, frame = 0, drag;

  function render() {
    toggle.disabled = !scene().bounds && !active;
    if (!progress) { orbit.removeAttribute("transform"); anchors.style.display = decor.style.display = "none"; return; }
    const {bounds, nodes, view, width:w, height:h} = scene();
    if (!bounds || !w || !h) { anchors.style.display = decor.style.display = "none"; orbit.removeAttribute("transform"); return; }
    anchors.style.display = decor.style.display = "";
    anchors.style.opacity = decor.style.opacity = progress;
    const l=bounds.left-32, r=bounds.right+32, t=bounds.top-32, b=bounds.bottom+32;
    const yaw = radians(camera.yaw*progress), tilt = radians(camera.tilt*progress);
    const co = Math.cos(yaw), si = Math.sin(yaw), ct = Math.cos(tilt);
    const gx = r-l, gy = b-t;
    const depth = Math.min(h*.33, 275) * Number(gap.value)/100 * Math.sin(tilt)/Math.sin(radians(48));
    const fit = Math.min((w-64)/(gx*Math.abs(co)+gy*Math.abs(si)),
      Math.max(48,h-120-depth)/((gx*Math.abs(si)+gy*Math.abs(co))*ct), 1.3);
    const scale = mix(view.scale, Math.max(.018,fit)*camera.zoom, progress);
    const cx=mix(view.x,(l+r)/2,progress), cy=mix(view.y,(t+b)/2,progress);
    const separation=depth*camera.zoom;
    const ox=w/2+camera.panX*progress, oy=h/2+(camera.panY+5)*progress-separation/2;
    const plane = new DOMMatrix([co*scale, si*ct*scale, -si*scale, co*ct*scale, ox, oy]).translate(-cx,-cy);
    const flat = new DOMMatrix().translate(w/2,h/2).scale(view.scale).translate(-view.x,-view.y);
    const m = plane.multiply(flat.inverse());
    orbit.setAttribute("transform", `matrix(${[m.a,m.b,m.c,m.d,m.e,m.f].join(" ")})`);
    const project = (x,y,z=0) => [plane.a*x+plane.c*y+plane.e, plane.b*x+plane.d*y+plane.f+z];
    const corners = [[l,t],[r,t],[r,b],[l,b]];
    for (const [el,z] of [[lower,separation],[upper,0]]) {
      el.setAttribute("points",corners.map(([x,y])=>project(x,y,z).join(",")).join(" "));
    }
    const place = (el, [x,y]) => el.setAttribute("transform", `translate(${x} ${y})`);
    place(upperName,project(l+12,t+12)); place(lowerName,project(l+12,b-8,separation));
    samples.forEach((sample,i) => {
      const source = sample.sources.map(id=>nodes.get(id)).find(Boolean);
      const dest = project(l+sample.x*gx,t+sample.y*gy,separation);
      place(badges[i],dest);
      const {g,name}=markers[i];
      g.style.display = lines[i].style.display = source ? "" : "none";
      if (!source) return;
      const [x,y]=project(source.x+source.width,source.y+source.height*.6);
      for (const [key,v] of Object.entries({x1:x,y1:y,x2:dest[0],y2:dest[1]})) lines[i].setAttribute(key,v);
      place(g,[x,y]);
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
    zoom(Math.exp(clamp(-dy*.0015,-1,1)),e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2-5);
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
    destroy(){cancelAnimationFrame(frame);listeners.abort();finishDrag();}};
}
