import {createChatTabs} from "./business-chat-tabs.js";

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const angle = n => ((n+180)%360+360)%360-180;
const mix = (a,b,t) => a + (b-a)*t;

export function createDepthView(svg, world, scene, onMode, sessionChat, centerView) {
  const stage = svg.closest(".desktop-business-stage"), find = s => stage?.querySelector(s);
  const toggle = find("#businessDepth"), input = find("#businessOrbit");
  if (!toggle || !input) return null;
  const drawing = svg.parentElement;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController(), listen = (el, name, fn, extra) =>
    el.addEventListener(name, fn, {signal:listeners.signal, ...extra});
  const initial = () => ({roll:0, tilt:48, zoom:1, panX:0, panY:0});
  let camera=initial(), active=false, progress=0, frame=0, drag;
  let space, loading, disposed=false, chatNodeId, chatTrigger, savedCamera;
  let travel, travelFrame;
  const tabs = sessionChat?.ids && sessionChat.element.querySelector("#businessChatTabs") && createChatTabs(sessionChat,
    id => scene().nodes.get("project:" + id)?.title || id, switchChat);

  function attachment(node) {
    if (!travel) return node;
    const t = clamp((performance.now() - travel.start) / 300, 0, 1);
    if (t === 1) { travel = null; return node; }
    const eased = t * t * (3 - 2*t);
    return {x:mix(travel.x,node.x,eased), y:mix(travel.y,node.y,eased), width:mix(travel.width,node.width,eased)};
  }
  function animateTravel() {
    render();
    if (travel) travelFrame = requestAnimationFrame(animateTravel);
  }
  function switchChat(id) {
    const state = scene(), node = state.nodes.get("session:" + id);
    if (!active || !chatNodeId || !node?.keyboard || !sessionChat.canSwitch()) return false;
    if (chatNodeId === node.id) return true;
    const from = attachment(state.nodes.get(chatNodeId));
    cancelAnimationFrame(travelFrame);
    travel = reduced.matches ? null : {x:from.x, y:from.y, width:from.width, start:performance.now()};
    chatTrigger.setAttribute("aria-expanded","false");
    chatNodeId = node.id;
    chatTrigger = node.keyboard.firstElementChild;
    chatTrigger.setAttribute("aria-expanded","true");
    sessionChat.show(node);
    tabs.show(id);
    centerView(node.x + node.width/2, node.y + 22);
    animateTravel();
    return true;
  }

  function render() {
    const state=scene();
    toggle.disabled=(!state.bounds && !active) || !!loading;
    if (!progress) { space?.flat(); return; }
    const node = chatNodeId && state.nodes.get(chatNodeId);
    if (chatNodeId && !node?.keyboard) { setMode(false, true); return; }
    const panel = sessionChat?.element;
    const anchor = space?.draw(state,camera,1,progress,
      node ? {node:attachment(node), height:panel.offsetHeight} : null);
    if (anchor) {
      panel.style.left = anchor.x + "px";
      panel.style.top = anchor.y + "px";
      panel.style.transform = `translate(-50%, -100%) perspective(1000px) rotateX(${(1-progress)*76}deg) scale(${mix(.18,1,progress)}, ${progress})`;
      panel.style.visibility = "";
    }
  }
  function enter(nodeId) {
    if (nodeId) {
      const node = scene().nodes.get(nodeId);
      if (!node?.keyboard) return;
      chatNodeId = nodeId;
      chatTrigger = node.keyboard.firstElementChild;
      chatTrigger.setAttribute("aria-expanded","true");
      savedCamera = camera;
      camera = initial();
      sessionChat.element.style.visibility = "hidden";
      sessionChat.element.hidden = false;
      sessionChat.element.inert = false;
      sessionChat.show(node);
      tabs?.show(node.sessionId);
    }
    setMode(true);
  }
  async function open(nodeId) {
    if (space) { enter(nodeId); return; }
    if (loading) return;
    const pending=import("./business-scene.js");
    loading=pending; render();
    try {
      const {createBusinessScene}=await pending;
      if (disposed || loading!==pending || !scene().bounds) return;
      space=createBusinessScene(svg,world);
      enter(nodeId);
    } catch (error) {
      if (disposed || loading!==pending) return;
      console.error("Business scene failed to open",error);
      const notice=find("#businessNotice");
      if (notice) { notice.textContent="多层视图加载失败，可再次点击重试。"; notice.hidden=false; }
    } finally {
      if (loading===pending) loading=null;
      if (!disposed) render();
    }
  }
  let resetAfterDock=false;
  function cleanup() {
    if (chatNodeId) {
      tabs?.hide();
      travel = null;
      cancelAnimationFrame(travelFrame);
      sessionChat.element.hidden = true;
      sessionChat.hide();
      chatNodeId = undefined;
      chatTrigger?.setAttribute("aria-expanded","false");
      camera = savedCamera;
    }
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
    active=next; const target=next?1:0, start=progress, begin=performance.now();
    toggle.setAttribute("aria-pressed",String(next));
    toggle.title=next?"返回平面":"多层视图";
    if (next) { stage.dataset.depth="true"; drawing.inert=true; input.hidden=false; input.focus({preventScroll:true}); onMode(); }
    if (chatNodeId) sessionChat.element.inert = !next;
    const duration=instant||reduced.matches?0:(chatNodeId?460:340)*Math.abs(target-start);
    function step(now) {
      const t=duration?clamp((now-begin)/duration,0,1):1;
      progress=mix(start,target,t*t*(3-2*t)); render();
      if (active !== next) return;
      if(t<1) frame=requestAnimationFrame(step);
      else {
        frame=0;
        if (!active) {
          const restore = !instant && chatNodeId && (document.activeElement === input || document.activeElement === document.body);
          cleanup();
          if (restore) chatTrigger?.focus({preventScroll:true});
        } else if (chatNodeId && document.activeElement === input) sessionChat.input.focus({preventScroll:true});
      }
    }
    step(begin);
  }
  function back() {
    const fromChat = !!chatNodeId;
    const faceOn=camera.tilt<=3;
    resetAfterDock=!fromChat && faceOn;
    if (fromChat) input.focus({preventScroll:true});
    setMode(false);
    if (!fromChat) toggle.focus({preventScroll:true});
  }
  if (sessionChat) {
    listen(sessionChat.close,"click",back);
    let outsidePress;
    const outside = event => !event.composedPath().some(node => node === sessionChat.element || node.localName === "dialog");
    listen(document,"pointerdown",event=>{
      outsidePress = active && chatNodeId && event.isPrimary && event.button === 0 && outside(event)
        ? {id:event.pointerId, x:event.clientX, y:event.clientY} : null;
    },{capture:true});
    listen(document,"pointermove",event=>{
      if (outsidePress?.id === event.pointerId &&
          Math.hypot(event.clientX-outsidePress.x, event.clientY-outsidePress.y) > 5) outsidePress = null;
    },{capture:true});
    listen(document,"pointercancel",()=>{ outsidePress = null; },{capture:true});
    listen(document,"click",event=>{
      const press = outsidePress;
      outsidePress = null;
      if (press && active && chatNodeId && event.detail > 0 && outside(event)) back();
    });
  }
  listen(toggle,"click",()=>active?back():open());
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
    else {camera.roll=angle(drag.roll+dx*.24);camera.tilt=clamp(drag.tilt-dy*.22,0,170);}
    render();
  });
  for (const name of ["pointerup","pointercancel","lostpointercapture"])
    listen(input,name,e=>{if(drag?.id!==e.pointerId)return;
      const faceOn=name==="pointerup" && !drag.pan && camera.tilt<=3;
      finishDrag(); if(faceOn) back();});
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
    if(!active || e.isComposing || e.keyCode === 229 || e.defaultPrevented)return;
    if(e.key==="Escape"){
      if (chatNodeId && sessionChat.element.querySelector("#phoneActivityToggle[aria-expanded='true']")) return;
      e.preventDefault();back();return;
    }
    if(e.target!==input)return;
    const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(dir){
      if(e.shiftKey){camera.panX+=dir[0]*32;camera.panY+=dir[1]*32;}
      else {camera.roll=angle(camera.roll+dir[0]*6);camera.tilt=clamp(camera.tilt-dir[1]*6,0,170);
        if(dir[1]>0 && camera.tilt<=3) {back();e.preventDefault();return;}}
      render();
    } else if (["+", "=", "-"].includes(e.key)) zoom(e.key==="-"?1/1.2:1.2);
    else return;
    e.preventDefault();
  });
  return {get active(){return active;}, render, openChat:id=>open("session:" + id),
    leave(){loading=null; if(active||frame)setMode(false,true); else render();},
    destroy(){disposed=true; loading=null; cancelAnimationFrame(frame); listeners.abort(); finishDrag();
      space?.destroy(); cleanup();}};
}
