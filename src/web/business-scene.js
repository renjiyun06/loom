import { Scene, Group, Object3D, PerspectiveCamera, Vector3, Matrix4, CSS3DRenderer, CSS3DObject } from "./vendor/three-scene.r180.js";

const homeYaw = -10, homeTilt = 48;
const rad = degrees => degrees * Math.PI / 180;
const mix = (a,b,t) => a + (b-a)*t;
const samples = [
  {label:"主题筛选", x:.32, y:.82, sources:["zhihu", "session:main"]},
  {label:"阅读记录", x:.69, y:.82, sources:["browser", "zhihu"]},
];

function svgChild(parent, tag, cls, text) {
  const el = document.createElementNS("http://www.w3.org/2000/svg",tag);
  if (cls) el.setAttribute("class",cls);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}

function surface(parent, cls, text, tag = "div") {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  const object = new CSS3DObject(el);
  el.style.pointerEvents = "none";
  parent.add(object);
  return object;
}

function moveCanvas(parent, svg) {
  // A state-preserving move keeps live media and embedded controls connected.
  if (parent.moveBefore) parent.moveBefore(svg,null);
  else parent.append(svg);
}

const homeRotation = new Matrix4().makeRotationX(-rad(homeTilt)).multiply(new Matrix4().makeRotationZ(-rad(homeYaw)));
function fitDistance(w,h,halfWidth,halfHeight,halfGap,focal) {
  let distance = Math.hypot(halfWidth,halfHeight,halfGap*1.45)*1.05;
  const point = new Vector3();
  for (const x of [-halfWidth,halfWidth]) for (const y of [-halfHeight,halfHeight]) {
    for (const z of [-halfGap,halfGap]) {
      point.set(x,y,z).applyMatrix4(homeRotation);
      const horizontal = Math.abs(point.x)/Math.max(1,w/2-40);
      const vertical = Math.abs(point.y)/Math.max(1,h/2-55);
      distance = Math.max(distance,point.z+focal*Math.max(horizontal,vertical));
    }
  }
  return distance;
}

// Give the ribbon a real length and orientation between two scene objects.
// Its narrow side turns toward the viewer so it remains legible edge-on.
function connect(line, source, target, space, eye) {
  const a = space.worldToLocal(source.getWorldPosition(new Vector3()));
  const b = space.worldToLocal(target.getWorldPosition(new Vector3()));
  const along = b.clone().sub(a);
  const length = along.length();
  if (!length) { line.visible = false; return; }
  along.divideScalar(length);
  line.position.addVectors(a,b).multiplyScalar(.5);
  const side = new Vector3().crossVectors(eye.clone().sub(line.position),along);
  if (side.lengthSq() < 1e-12) {
    side.crossVectors(Math.abs(along.y)<.9 ? new Vector3(0,1,0) : new Vector3(1,0,0),along);
  }
  side.normalize();
  line.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(along,side,new Vector3().crossVectors(along,side)));
  line.element.style.width = length+"px";
}

export function createBusinessScene(svg, world, input, mountSession, redraw) {
  const drawing = svg.parentElement;
  const renderer = new CSS3DRenderer();
  const host = renderer.domElement;
  host.className = "bc-scene";
  input.append(host);
  const scene = new Scene(), camera = new PerspectiveCamera(40,1,.1,1000000);
  const rig = new Group(), graph = new Group(), top = new Group(), bottom = new Group();
  scene.add(rig); rig.add(graph); graph.add(bottom,top);
  const lowerGraphic = surface(bottom,"bc-lower-surface");
  const lowerSvg = svgChild(lowerGraphic.element,"svg","bc-depth-plane");
  const lower = svgChild(lowerSvg,"polygon","bc-sheet bc-sheet-lower");
  const lowerTitle = svgChild(lowerSvg,"text","bc-sheet-title","示例层");
  const upperGraphic = surface(top,"bc-upper-surface");
  upperGraphic.element.inert = true;
  lowerGraphic.element.setAttribute("aria-hidden","true");
  const orbit = svgChild(svg,"g","bc-orbit-world");
  moveCanvas(orbit,world);
  const decor = svgChild(world,"g","bc-depth-decor");
  world.prepend(decor);
  const upper = svgChild(decor,"polygon","bc-sheet bc-sheet-upper");
  const upperTitle = svgChild(decor,"text","bc-sheet-title","业务层");
  const anchors = svgChild(world,"g","bc-depth-anchors");
  const links = samples.map(sample=>{
    const pin = new Object3D(); top.add(pin);
    const badge = surface(bottom,"bc-depth-card",sample.label);
    const port = new Object3D(); port.position.y=24; badge.add(port);
    const ribbon = surface(graph,"bc-depth-link");
    const marker = svgChild(anchors,"g");
    svgChild(marker,"circle","bc-depth-pin").setAttribute("r",3.5);
    const label = svgChild(marker,"text","bc-depth-source");
    label.setAttribute("x",8); label.setAttribute("y",-4);
    return {sample,pin,badge,port,ribbon,marker,label};
  });
  const targets=new Map();
  let panel;
  function closePanel(focus=false) {
    if (!panel) return false;
    const current=panel;
    panel=undefined;
    current.release();
    current.object.removeFromParent();
    current.hinge.removeFromParent();
    const trigger=targets.get(current.id)?.element;
    trigger?.setAttribute("aria-expanded","false");
    if (focus) (trigger || input).focus({preventScroll:true});
    return true;
  }

  // The panel's lower edge is the hinge. Its local Y axis tilts toward +Z
  // in the business layer, so orbiting reveals its side and its attachment.
  function toggleSession(node) {
    const same=panel?.id===node.id;
    closePanel(true);
    if (same || !mountSession) return;
    const hinge=new Group();
    top.add(hinge);
    hinge.position.set(node.x+node.width/2,-node.y,.6);
    hinge.rotation.x=rad(78);
    const object=surface(hinge,"bc-session-panel");
    const el=object.element;
    el.style.pointerEvents="auto";
    el.setAttribute("role","region");
    el.setAttribute("aria-label",node.title+" · 会话详情");
    const card=document.createElement("div");
    card.className="bc-session-panel-card";
    const header=document.createElement("header");
    const title=document.createElement("strong");
    title.textContent=node.title;
    const close=document.createElement("button");
    close.type="button"; close.textContent="收起";
    close.setAttribute("aria-label","收起"+node.title+"详情");
    close.addEventListener("click",()=>closePanel(true));
    header.append(title,close); card.append(header); el.append(card);
    const release=mountSession(node,card,()=>closePanel(true));
    const {width,height}=renderer.getSize();
    el.style.width=Math.min(420,width*.66)+"px";
    const panelHeight=Math.min(290,height*.46);
    el.style.height=panelHeight+"px";
    object.position.y=panelHeight/2;
    // Set a readable size when opened, then let the panel follow scene zoom.
    const anchor=hinge.getWorldPosition(new Vector3()).applyMatrix4(camera.matrixWorldInverse);
    const pixelsPerUnit=height*.5*camera.projectionMatrix.elements[5]*rig.scale.x/Math.max(1,-anchor.z);
    hinge.scale.setScalar(Math.min(3,1/Math.max(.01,pixelsPerUnit)));
    panel={id:node.id,hinge,object,release};
    targets.get(node.id)?.element.setAttribute("aria-expanded","true");
    redraw();
    const rect=el.getBoundingClientRect(), bounds=input.getBoundingClientRect();
    const inset=16;
    const dx=Math.max(0,bounds.left+inset-rect.left)-Math.max(0,rect.right-bounds.right+inset);
    const dy=Math.max(0,bounds.top+inset-rect.top)-Math.max(0,rect.bottom-bounds.bottom+inset);
    if (dx || dy) redraw(dx,dy);
    close.focus({preventScroll:true});
  }

  function syncSessions(nodes) {
    if (!mountSession) return;
    for (const [id,target] of targets) if (!nodes.get(id)?.sessionId) {
      if (panel?.id===id) closePanel();
      target.removeFromParent(); targets.delete(id);
    }
    for (const node of nodes.values()) {
      if (!node.sessionId) continue;
      let target=targets.get(node.id);
      if (!target) {
        target=surface(top,"bc-session-target",null,"button");
        target.element.type="button"; target.element.dataset.sessionNode=node.id;
        target.element.style.pointerEvents="auto";
        target.element.setAttribute("aria-expanded","false");
        targets.set(node.id,target);
      }
      target.element.setAttribute("aria-label","查看"+node.title+"的活动和对话");
      target.element.style.width=node.width+"px"; target.element.style.height=node.height+"px";
      target.position.set(node.x+node.width/2,-node.y-node.height/2,.35);
      if (panel?.id===node.id) panel.hinge.position.set(node.x+node.width/2,-node.y,.6);
    }
  }
  let mounted = false;
  const place = (el,x,y) => el.setAttribute("transform",`translate(${x} ${y})`);
  function flat() {
    closePanel();
    if (mounted) { moveCanvas(drawing,svg); mounted=false; }
    host.hidden = true;
    orbit.removeAttribute("transform"); decor.style.display = anchors.style.display = "none";
  }
  flat();
  function draw({bounds,nodes,view,width:w,height:h}, controls, spacing, progress) {
    if (!bounds || !w || !h) { flat(); return; }
    host.hidden = false;
    const l=bounds.left-32, r=bounds.right+32, t=bounds.top-32, b=bounds.bottom+32;
    const gx=r-l, gy=b-t, mx=(l+r)/2, my=(t+b)/2;
    const unit = Math.max(.001,Math.min(w/gx,h/gy));
    const halfGap = Math.min(gx,gy)*.22;
    const size = renderer.getSize();
    if (size.width!==w || size.height!==h) renderer.setSize(w,h);
    const focal = h/(2*Math.tan(rad(20)));
    camera.aspect=w/h; camera.zoom=mix(1,controls.zoom,progress);
    camera.position.z=mix(focal,fitDistance(w,h,gx*unit/2,gy*unit/2,halfGap*unit,focal),progress);
    camera.setViewOffset(w,h,-controls.panX*progress,-controls.panY*progress,w,h);
    rig.rotation.set(-rad(controls.tilt*progress),0,-rad(controls.yaw*progress));
    rig.scale.setScalar(mix(view.scale,unit,progress));
    graph.position.set(-mix(view.x,mx,progress),mix(view.y,my,progress),0);
    top.position.z=halfGap*spacing*progress;
    bottom.position.z=-top.position.z;
    syncSessions(nodes);

    // Keep the actual business SVG (including expanded cards) on its scene
    // plane. The outer group adapts its current flat camera to the world units.
    upperGraphic.position.set(mx,-my,0); upperGraphic.scale.setScalar(1/unit);
    upperGraphic.element.style.width=w+"px"; upperGraphic.element.style.height=h+"px";
    const layout=new DOMMatrix().translate(w/2,h/2).scale(unit).translate(-mx,-my);
    const flatView=new DOMMatrix().translate(w/2,h/2).scale(view.scale).translate(-view.x,-view.y);
    orbit.setAttribute("transform",layout.multiply(flatView.inverse()).toString());
    lowerGraphic.position.set(mx,-my,0);
    lowerGraphic.element.style.width=gx+"px"; lowerGraphic.element.style.height=gy+"px";
    lowerSvg.setAttribute("viewBox",[l,t,gx,gy].join(" "));
    const corners=[[l,t],[r,t],[r,b],[l,b]].join(" ");
    upper.setAttribute("points",corners); lower.setAttribute("points",corners);
    place(upperTitle,l+12,t+22); place(lowerTitle,l+12,b-8);
    decor.style.display = anchors.style.display = "";
    decor.style.opacity = anchors.style.opacity = lowerGraphic.element.style.opacity = progress;
    const eye=graph.worldToLocal(camera.position.clone());
    for (const {sample,pin,badge,port,ribbon,marker,label} of links) {
      const source=sample.sources.map(id=>nodes.get(id)).find(Boolean);
      badge.position.set(l+sample.x*gx,-(t+sample.y*gy),.1);
      badge.element.style.opacity=ribbon.element.style.opacity=progress;
      ribbon.visible=!!source; marker.style.display=source?"":"none";
      if (!source) continue;
      const x=source.x+source.width, y=source.y+source.height*.6;
      pin.position.set(x,-y,0); place(marker,x,y);
      if (label.textContent!==source.title) label.textContent=source.title;
      connect(ribbon,pin,port,graph,eye);
    }
    renderer.render(scene,camera);
    if (!mounted) { moveCanvas(upperGraphic.element,svg); mounted=true; }
  }
  return { draw, flat, toggleSession, closePanel, destroy() {
    flat(); decor.remove(); anchors.remove();
    moveCanvas(svg,world); orbit.remove(); host.remove(); scene.clear();
  }};
}
