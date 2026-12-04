import {Scene, Group, PerspectiveCamera, Vector3, Matrix4, CSS3DRenderer, CSS3DObject} from "./vendor/three-scene.r180.js";
import {businessSpaceLayout} from "./business-space-layout.js";

const rad=degrees=>degrees*Math.PI/180;
const orientation=new Matrix4().makeRotationX(-rad(39)).multiply(new Matrix4().makeRotationZ(rad(9)));
const heights={session:25,queue:20,project:12,page:7,screen:13,heading:1,index:8,port:10,tile:12};

function el(parent,tag,cls,text) {
  const child=document.createElement(tag);
  if (cls) child.className=cls;
  if (text) child.textContent=text;
  parent.append(child);
  return child;
}
function face(parent,cls,tag="div") {
  const node=document.createElement(tag);
  node.className=cls;
  const object=new CSS3DObject(node);
  parent.add(object);
  return object;
}
function solid(parent,cls) {
  const object=face(parent,cls+" bc-solid");
  const base=object.element;
  for (const side of ["north","south","west","east"]) el(base,"i","bc-wall bc-wall-"+side).ariaHidden="true";
  return object;
}
function size(object,w,h) {
  object.element.style.width=w+"px";
  object.element.style.height=h+"px";
}
function fit(w,h,sw,sh,focal) {
  let distance=0;
  for (const x of [-sw/2,sw/2]) for (const y of [-sh/2,sh/2]) for (const z of [-14,90]) {
    const p=new Vector3(x,y,z).applyMatrix4(orientation);
    distance=Math.max(distance,p.z+focal*Math.max(Math.abs(p.x)/Math.max(1,w/2-24),Math.abs(p.y)/Math.max(1,h/2-43)));
  }
  return Math.max(150,distance);
}

export function createBusinessScene(input,mountDetail,redraw) {
  const renderer=new CSS3DRenderer(), host=renderer.domElement;
  host.className="bc-scene"; input.append(host);
  const scene=new Scene(), camera=new PerspectiveCamera(40,1,.1,1000000);
  const rig=new Group(), graph=new Group();
  scene.add(rig); rig.add(graph);
  const targets=new Map(), bases=new Map();
  let state,layout,panel,lastNodes,spacing=1;

  function makeTarget(entry) {
    const object=solid(graph,"bc-space-block");
    const cap=el(object.element,"button","bc-space-cap");
    cap.type="button"; cap.dataset.spaceNode=entry.node.id;
    cap.setAttribute("aria-expanded","false");
    const glyph=window.LoomIcons.create(({channel:"mail",session:"message-square-text",project:"folder",records:"database",document:"file-text"})[entry.node.kind] || "component");
    glyph.classList.add("bc-space-glyph"); cap.append(glyph);
    const title=el(cap,"strong","bc-space-title"), sub=el(cap,"span","bc-space-sub");
    const marker=el(cap,"i","bc-space-mark"); marker.ariaHidden="true";
    return {object,cap,title,sub,marker};
  }
  function neighbors(id) {
    const related=new Map();
    for (const edge of state.edges) {
      const out=edge.source===id, incoming=edge.target===id;
      if (!out && !incoming) continue;
      const peer=out?edge.target:edge.source;
      const labels=related.get(peer)??[];
      if (edge.label && !labels.includes(edge.label)) labels.push(edge.label);
      related.set(peer,labels);
    }
    for (const [owner,q] of Object.entries(state.space.queues??{})) {
      const name="session:"+owner;
      if (!q.current && !q.waiting.length) continue;
      if (id==="call-queue") related.set(name,[q.paused?"队列已暂停":"会话调用"]);
      if (id===name) related.set("call-queue",["会话调用"]);
    }
    return related;
  }
  function syncRelations() {
    const related=panel ? neighbors(panel.id) : new Map();
    for (const [id,target] of targets) {
      target.cap.setAttribute("aria-expanded",String(id===panel?.id));
      target.object.element.toggleAttribute("data-related",related.has(id));
    }
    if (!panel) return;
    const entries=[...related].filter(([id])=>state.nodes.has(id)).map(([id,labels])=>[id,state.nodes.get(id).title,labels.join("、")]);
    const key=JSON.stringify(entries);
    if (key===panel.relationsKey) return;
    panel.relationsKey=key;
    const fragment=document.createDocumentFragment();
    for (const [id,title,label] of entries) {
      const button=el(fragment,"button","",label ? title+" · "+label : title);
      button.type="button"; button.title=label?title+" · "+label:title;
      button.addEventListener("click",()=>openNode(id));
    }
    panel.related.replaceChildren(fragment);
    panel.related.hidden=!entries.length;
  }
  function closePanel(focus=false) {
    if (!panel) return false;
    const {id,release,object,hinge}=panel; panel=undefined;
    release?.dispose?.(); object.removeFromParent(); hinge.removeFromParent();
    syncRelations();
    if (focus) (targets.get(id)?.cap??input).focus({preventScroll:true});
    return true;
  }
  function anchorPanel() {
    if (!panel) return;
    const target=targets.get(panel.id);
    if (!target) { closePanel(); return; }
    const entry=layout.cards.get(panel.id);
    const p=target.object.position;
    panel.hinge.position.set(p.x,p.y+entry.h/2,p.z+1);
  }
  function openNode(id) {
    const same=panel?.id===id, target=targets.get(id);
    closePanel();
    if (same || !target) { redraw(); return; }
    const node=state.nodes.get(id), hinge=new Group();
    graph.add(hinge); hinge.rotation.x=rad(70);
    const object=face(hinge,"bc-session-panel");
    object.element.dataset.owner=id; object.element.style.pointerEvents="auto";
    object.element.setAttribute("role","region"); object.element.setAttribute("aria-label",node.title+"详情");
    const card=el(object.element,"div","bc-session-panel-card");
    const header=el(card,"header","");
    el(header,"strong","",node.title);
    const close=el(header,"button","","收起"); close.type="button";
    close.setAttribute("aria-label","收起"+node.title+"详情");
    close.addEventListener("click",()=>{closePanel(true);redraw();});
    const body=el(card,"div","bc-space-detail");
    const related=el(card,"nav","bc-space-relations"); related.setAttribute("aria-label","相关业务组件");
    panel={id,object,hinge,related,body};
    panel.release=mountDetail(node,body,()=>{closePanel(true);redraw();},state.space);
    const {width,height}=renderer.getSize();
    const panelHeight=Math.min(340,height*.50);
    size(object,Math.min(id==="browser"?530:400,width*.77),panelHeight);
    object.position.y=panelHeight/2;
    anchorPanel();
    const loc=hinge.getWorldPosition(new Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const pixelScale=height*.5*camera.projectionMatrix.elements[5]*rig.scale.x/Math.max(1,-loc.z);
    hinge.scale.setScalar(1/Math.max(.08,pixelScale));
    syncRelations(); redraw();
    const r=object.element.getBoundingClientRect(), box=input.getBoundingClientRect(), pad=18;
    const dx=Math.max(0,box.left+pad-r.left)-Math.max(0,r.right-box.right+pad);
    const dy=Math.max(0,box.top+pad-r.top)-Math.max(0,r.bottom-box.bottom+pad);
    if (dx || dy) redraw(dx,dy);
    close.focus({preventScroll:true});
  }
  function syncPlate(plate,progress) {
    let base=bases.get(plate.id);
    if (!base) {
      base=solid(graph,"bc-space-plate");
      base.element.dataset.group=plate.id;
      if (plate.label) el(base.element,"span","bc-space-heading",plate.label);
      base.element.ariaHidden="true"; bases.set(plate.id,base);
    }
    const depth=(plate.level?5:12)*spacing;
    size(base,plate.w,plate.h); base.element.style.setProperty("--solid-depth",depth+"px");
    base.element.toggleAttribute("data-nested",!!plate.level);
    base.position.set(plate.x+plate.w/2,-plate.y-plate.h/2,(plate.level?7*spacing:0)*progress);
  }
  function syncBlock(entry,progress) {
    const {node,x,y,w,h,form,zone}=entry;
    let target=targets.get(node.id);
    if (!target) { target=makeTarget(entry); targets.set(node.id,target); }
    const {object,cap,title,sub,marker}=target, root=object.element;
    const depth=heights[form]*spacing*progress;
    const event=state.handoff;
    const live=event && [event.source,event.target,event.node].includes(node.id);
    const subtitle=live?event.label:node.id==="call-queue"?state.space.queueLabel:node.subtitle;
    root.toggleAttribute("data-handoff",!!live);
    if (form==="queue") {
      const queues=Object.values(state.space.queues??{});
      const current=queues.filter(q=>q.current).length, waiting=queues.reduce((n,q)=>n+q.waiting.length,0);
      const key=current+"/"+waiting;
      if (marker.dataset.count!==key) {
        marker.dataset.count=key; marker.replaceChildren();
        for (let i=0;i<Math.min(6,current+waiting);i++) el(marker,"i",i<current?"current":"waiting");
      }
    }
    if (title.textContent!==node.title) title.textContent=node.title;
    if (sub.textContent!==(subtitle||"")) sub.textContent=subtitle||"";
    root.dataset.form=form; root.dataset.zone=zone;
    root.toggleAttribute("data-working",node.state==="running");
    root.style.setProperty("--solid-depth",depth+"px");
    root.style.setProperty("--incline",(form==="screen"?-34:form==="page"?-9:0)*progress+"deg");
    size(object,w,h);
    object.position.set(x+w/2,-y-h/2,(zone.startsWith("family:")?8:1)*spacing+depth);
    cap.title=[node.title,subtitle].filter(Boolean).join(" · ");
  }
  function draw(next,controls,relief,progress) {
    if (!next.nodes.size || !next.width || !next.height) { flat(); return; }
    const changed=lastNodes!==next.nodes;
    state=next; spacing=relief;
    if (changed) { lastNodes=next.nodes; layout=businessSpaceLayout(next.nodes); }
    host.hidden=false;
    const {width:w,height:h}=next, sw=layout.width, sh=layout.height;
    const sizeNow=renderer.getSize();
    if (sizeNow.width!==w || sizeNow.height!==h) renderer.setSize(w,h);
    const focal=h/(2*Math.tan(rad(20)));
    camera.aspect=w/h; camera.zoom=controls.zoom;
    camera.position.z=fit(w,h,sw,sh,focal);
    camera.setViewOffset(w,h,-controls.panX,-controls.panY,w,h);
    rig.rotation.set(-rad(controls.tilt*progress),0,-rad(controls.yaw*progress));
    graph.position.set(-sw/2,sh/2,0);
    for (const plate of layout.plates) syncPlate(plate,progress);
    for (const entry of layout.cards.values()) syncBlock(entry,progress);
    if (changed) {
      const groups=new Set(layout.plates.map(p=>p.id));
      for (const [id,b] of bases) if (!groups.has(id)) { b.removeFromParent();bases.delete(id); }
      for (const [id,t] of targets) if (!layout.cards.has(id)) { t.object.removeFromParent();targets.delete(id); }
      anchorPanel(); syncRelations();
      if (panel) panel.release?.update?.(state.nodes.get(panel.id),state.space);
    }
    anchorPanel(); renderer.render(scene,camera);
    host.dataset.ready=String(progress===1);
  }
  function flat() { closePanel(); host.hidden=true; delete host.dataset.ready; }
  return {draw,flat,openNode,closePanel,destroy(){flat();host.remove();scene.clear();}};
}
