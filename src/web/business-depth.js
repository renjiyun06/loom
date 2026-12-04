const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const angle = n => ((n+180)%360+360)%360-180;
const mix = (a,b,t) => a + (b-a)*t;

export function createDepthView(svg, world, scene, onMode, mountSession, readExecution) {
  const stage = svg.closest(".desktop-business-stage"), find = s => stage?.querySelector(s);
  const toggle = find("#businessDepth"), input = find("#businessOrbit");
  if (!toggle || !input) return null;
  const drawing = svg.parentElement, options = find("#businessDepthOptions"), gap = find("#businessDepthGap");
  const hint = find(".bc-orbit-help"), home = find("#businessDepthHome");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController(), listen = (el, name, fn, extra) =>
    el.addEventListener(name, fn, {signal:listeners.signal, ...extra});
  const initial = () => ({yaw:-10, tilt:48, zoom:1, panX:0, panY:0});
  let camera=initial(), active=false, progress=0, frame=0, drag;
  let space, loading, disposed=false;

  function render() {
    const state=scene();
    toggle.disabled=(!state.bounds && !active) || !!loading;
    if (!progress) { space?.flat(); return; }
    space?.draw(state,camera,Number(gap.value)/100,progress);
  }
  async function open() {
    if (space) { setMode(true); return; }
    if (loading) return;
    const pending=import("./business-scene.js");
    loading=pending; render();
    try {
      const {createBusinessScene}=await pending;
      if (disposed || loading!==pending || !scene().bounds) return;
      space=createBusinessScene(svg,world,input,mountSession,(dx=0,dy=0)=>{
        camera.panX+=dx; camera.panY+=dy; render();
      }, readExecution);
      setMode(true);
    } catch (error) {
      if (disposed || loading!==pending) return;
      console.error("Business scene failed to open",error);
      const notice=find("#businessNotice");
      if (notice) { notice.textContent="立体视图加载失败，可再次点击重试。"; notice.hidden=false; }
    } finally {
      if (loading===pending) loading=null;
      if (!disposed) render();
    }
  }
  let resetAfterDock=false;
  function cleanup() {
    if (resetAfterDock) {camera=initial(); resetAfterDock=false;}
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
    if (!next) space?.closePanel();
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
  function back() {
    const faceOn=camera.tilt<=3;
    resetAfterDock=faceOn;
    setMode(false);
    toggle.focus({preventScroll:true});
  }
  listen(toggle,"click",()=>active?back():open());
  listen(home,"click",()=>{camera=initial(); gap.value="100"; render();});
  listen(gap,"input",render);
  listen(input,"pointerdown",e=>{
    if(!active || drag || e.target.closest(".bc-session-panel") || (e.button!==0 && e.button!==1)) return;
    const trigger=e.target.closest(".bc-session-target, .bc-depth-card");
    input.focus({preventScroll:true}); input.setPointerCapture(e.pointerId);
    drag={id:e.pointerId, x:e.clientX,y:e.clientY,pan:e.shiftKey||e.button===1,trigger,moved:false,...camera};
    input.classList.add("dragging"); e.preventDefault();
  });
  listen(input,"pointermove",e=>{
    if(!drag || e.pointerId!==drag.id) return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if (!drag.moved && Math.hypot(dx,dy)<4) return;
    drag.moved=true;
    if(drag.pan) {camera.panX=drag.panX+dx;camera.panY=drag.panY+dy;}
    else {camera.yaw=angle(drag.yaw+dx*.24);camera.tilt=clamp(drag.tilt-dy*.22,0,170);}
    render();
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture"])
    listen(input,name,e=>{if(drag?.id!==e.pointerId)return;
      const released=name==="pointerup" && !drag.pan;
      const trigger=released && !drag.moved && drag.trigger;
      const faceOn=released && drag.moved && camera.tilt<=3;
      finishDrag();
      if(trigger) activate(trigger); else if(faceOn) back();});
  function activate(trigger) {
    if (trigger.dataset.executionId) space.toggleExecution(trigger.dataset.executionId);
    else {
      const node=scene().nodes.get(trigger.dataset.sessionNode);
      if (node) space.toggleSession(node);
    }
  }
  listen(input,"click",e=>{
    const trigger=e.target.closest(".bc-session-target, .bc-depth-card");
    if (active && trigger && e.detail===0) activate(trigger);
  });
  function zoom(factor, dx=0, dy=0) {
    const old=camera.zoom; camera.zoom=clamp(old*factor,.45,5);
    const ratio=camera.zoom/old;
    camera.panX=dx+(camera.panX-dx)*ratio;camera.panY=dy+(camera.panY-dy)*ratio;render();
  }
  listen(input,"wheel",e=>{
    if(e.target.closest(".bc-session-panel")) return;
    e.preventDefault();const rect=input.getBoundingClientRect();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?rect.height:1);
    zoom(Math.exp(clamp(-dy*.0015,-1,1)),e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2);
  },{passive:false});
  listen(stage,"keydown",e=>{
    if(!active || e.defaultPrevented)return;
    if(e.key==="Escape"){e.preventDefault();if (space?.closePanel(true)) render(); else back();return;}
    if(e.target!==input)return;
    const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(dir){
      if(e.shiftKey){camera.panX+=dir[0]*32;camera.panY+=dir[1]*32;}
      else {camera.yaw=angle(camera.yaw+dir[0]*6);camera.tilt=clamp(camera.tilt-dir[1]*6,0,170);
        if(dir[1]>0 && camera.tilt<=3) {back();e.preventDefault();return;}}
      render();
    } else if (["+", "=", "-"].includes(e.key)) zoom(e.key==="-"?1/1.2:1.2);
    else return;
    e.preventDefault();
  });
  return {get active(){return active;}, render,
    leave(){loading=null; if(active||frame)setMode(false,true); else render();},
    destroy(){disposed=true; loading=null; cancelAnimationFrame(frame); listeners.abort(); finishDrag();
      space?.destroy(); cleanup();}};
}
