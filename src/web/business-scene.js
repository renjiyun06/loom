import { Scene, Group, Object3D, PerspectiveCamera, Vector3, Matrix4, CSS3DRenderer, CSS3DObject } from "./vendor/three-scene.r180.js";

const homeYaw = -10, homeTilt = 48;
const screenNormal = new Vector3(0,0,1);
const rad = degrees => degrees * Math.PI / 180;
const mix = (a,b,t) => a + (b-a)*t;
const sampleWidth = 150, sampleHeight = 48;

function svgChild(parent, tag, cls, text) {
  const el = document.createElementNS("http://www.w3.org/2000/svg",tag);
  if (cls) el.setAttribute("class",cls);
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}

function surface(parent, cls) {
  const el = document.createElement("div");
  el.className = cls;
  const object = new CSS3DObject(el);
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

export function createBusinessScene(svg, world) {
  const drawing = svg.parentElement;
  const renderer = new CSS3DRenderer();
  const host = renderer.domElement;
  host.className = "bc-scene";
  host.setAttribute("aria-hidden","true");
  drawing.append(host);
  const scene = new Scene(), camera = new PerspectiveCamera(40,1,.1,1000000);
  const rig = new Group(), graph = new Group(), top = new Group(), bottom = new Group();
  scene.add(rig); rig.add(graph); graph.add(bottom,top);
  const lowerGraphic = surface(bottom,"bc-lower-surface");
  const lowerSvg = svgChild(lowerGraphic.element,"svg","bc-depth-plane");
  const lower = svgChild(lowerSvg,"polygon","bc-sheet bc-sheet-lower");
  const lowerTitle = svgChild(lowerSvg,"text","bc-sheet-title");
  const sample = svgChild(lowerSvg,"g","bc-example-node");
  const sampleShape = svgChild(sample,"rect");
  sampleShape.setAttribute("width",sampleWidth);
  sampleShape.setAttribute("height",sampleHeight);
  sampleShape.setAttribute("rx",6);
  const sampleText = svgChild(sample,"text");
  sampleText.setAttribute("x",sampleWidth/2);
  sampleText.setAttribute("y",sampleHeight/2);
  sampleText.setAttribute("text-anchor","middle");
  sampleText.setAttribute("dominant-baseline","central");
  const upperGraphic = surface(top,"bc-upper-surface");
  const orbit = svgChild(svg,"g","bc-orbit-world");
  moveCanvas(orbit,world);
  const decor = svgChild(world,"g","bc-depth-decor");
  world.prepend(decor);
  const upper = svgChild(decor,"polygon","bc-sheet bc-sheet-upper");
  const upperTitle = svgChild(decor,"text","bc-sheet-title","业务层");
  const anchors = svgChild(world,"g","bc-depth-anchors");
  const pin = new Object3D(), port = new Object3D();
  top.add(pin); bottom.add(port);
  const ribbon = surface(graph,"bc-depth-link");
  const marker = svgChild(anchors,"circle","bc-depth-pin");
  marker.setAttribute("r",3.5);
  let mounted = false;
  const place = (el,x,y) => el.setAttribute("transform",`translate(${x} ${y})`);
  function flat() {
    if (mounted) { moveCanvas(drawing,svg); mounted=false; }
    host.hidden = true;
    orbit.removeAttribute("transform"); decor.style.display = anchors.style.display = "none";
  }
  flat();
  function draw({bounds,nodes,exampleLayer,view,width:w,height:h}, controls, spacing, progress, chat) {
    if (!bounds || !w || !h) { flat(); return; }
    host.hidden = false;
    const l=bounds.left-32, r=bounds.right+32, t=bounds.top-32, b=bounds.bottom+32;
    const gx=r-l, gy=b-t, mx=(l+r)/2, my=(t+b)/2;
    const unit = Math.max(.001,Math.min(w/gx,h/gy));
    const halfGap = Math.min(gx,gy)*.27;
    const size = renderer.getSize();
    if (size.width!==w || size.height!==h) renderer.setSize(w,h);
    const focal = h/(2*Math.tan(rad(20)));
    camera.aspect=w/h; camera.zoom=mix(1,controls.zoom,progress);
    camera.position.z=mix(focal,chat ? focal : fitDistance(w,h,gx*unit/2,gy*unit/2,halfGap*unit,focal),progress);
    const verticalOffset = chat ? chat.height / 2 - 8 : 0;
    camera.setViewOffset(w,h,-controls.panX*progress,-(controls.panY + verticalOffset)*progress,w,h);
    rig.rotation.set(-rad(controls.tilt*progress),0,-rad(homeYaw*progress));
    // Turn the tilted stack around the screen normal, keeping all layers together.
    rig.rotateOnWorldAxis(screenNormal,rad(controls.roll*progress));
    const anchorX = chat ? chat.node.x + chat.node.width / 2 : mx;
    const anchorY = chat ? chat.node.y + 2 : my;
    const scale = chat ? Math.min(1, w / (chat.node.width * 2.8)) : unit;
    rig.scale.setScalar(mix(view.scale,scale,progress));
    top.position.z=halfGap*spacing*progress;
    bottom.position.z=-top.position.z;
    graph.position.set(-mix(view.x,anchorX,progress),mix(view.y,anchorY,progress),chat ? -top.position.z : 0);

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
    lowerTitle.textContent = exampleLayer?.title ?? "";
    sampleText.textContent = exampleLayer?.nodeTitle ?? "";
    sample.style.display = exampleLayer ? "" : "none";
    const sampleX = l + gx*.60 - sampleWidth/2, sampleY = b - sampleHeight - 45;
    place(sample,sampleX,sampleY);
    const source = nodes.get(exampleLayer?.source);
    ribbon.visible = !!source;
    marker.style.display = source ? "" : "none";
    if (source) {
      const x = source.x + source.width, y = source.y + source.height*.6;
      pin.position.set(x,-y,0);
      marker.setAttribute("cx",x); marker.setAttribute("cy",y);
      port.position.set(sampleX+sampleWidth/2,-sampleY,0);
      ribbon.element.title = exampleLayer.relation;
      ribbon.element.style.opacity = progress;
      connect(ribbon,pin,port,graph,graph.worldToLocal(camera.position.clone()));
    }
    renderer.render(scene,camera);
    if (!mounted) { moveCanvas(upperGraphic.element,svg); mounted=true; }
    if (chat) {
      // Project the actual card attachment point into the interactive HTML layer.
      const point = top.localToWorld(new Vector3(anchorX,-anchorY,0)).project(camera);
      return {x:(point.x + 1) * w / 2, y:(1 - point.y) * h / 2};
    }
  }
  return { draw, flat, destroy() {
    flat(); decor.remove(); anchors.remove();
    moveCanvas(svg,world); orbit.remove(); host.remove(); scene.clear();
  }};
}
