'use strict';
(() => {
const $ = id => document.getElementById(id);
for (const type of ['pointerover','pointerdown','pointermove']) {
  document.addEventListener(type, event => {
    document.documentElement.toggleAttribute('data-touch-input', event.pointerType !== 'mouse');
  }, {capture:true, passive:true});
}
const canvas = $('view');
const inline=document.documentElement.classList.contains('inline-board') || new URLSearchParams(location.search).get('view')==='board';
let boardChanged=null,playbackChanged=null,boardActive=true,needsRender=true,wheelTimer;
if(inline){
  document.documentElement.classList.add('inline-board');
  const aside=document.querySelector('aside'),label=document.createElement('label');
  const content=document.createElement('select');content.id='boardContent';
  content.add(new Option('庭院','scene'));content.add(new Option('正方体截面','lesson'));
  content.onchange=()=>changeMode(content.value);
  label.className='selectrow';label.append('场景',content);
  aside.prepend(label);aside.append($('viewmode'),$('resetView'),$('record'));
}
let replay=null, locked=false, pen=false, style='natural', build=1;
const uuid=()=>THREE.MathUtils.generateUUID();
let renderer;
try {
  renderer = new THREE.WebGLRenderer({canvas, antialias:true, powerPreference:'low-power'});
} catch {
  const error = $('renderError');
  error.hidden = false;
  error.textContent = '此视窗需要 WebGL。请在支持硬件加速的浏览器中打开此制品。';
  return;
}
const V = (x,y,z) => new THREE.Vector3(x,y,z);
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.8));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xd9e8df);
scene.fog = new THREE.FogExp2(0xd9e8df,.022);
const camera = new THREE.PerspectiveCamera(46,1,.06,180);
const skyLight=new THREE.HemisphereLight(0xfff6dc,0x8b9b89,2.1);
scene.add(skyLight);
const sunlight = new THREE.DirectionalLight(0xffe9c7,2.15);
sunlight.position.set(-9,15,8);
sunlight.castShadow = true;
Object.assign(sunlight.shadow.camera,{left:-17,right:17,top:17,bottom:-17,near:.1,far:58});
sunlight.shadow.mapSize.set(1536,1536);
sunlight.shadow.normalBias=.025; sunlight.shadow.bias=-.0003;
scene.add(sunlight);
const mats = new Map();
function surface(color) {
  if (!mats.has(color)) mats.set(color,new THREE.MeshStandardMaterial({color,roughness:.86}));
  return mats.get(color);
}
const pigments=new Map();
const unlitMaterials=new Map();
function unlitSurface(color){
  if(!unlitMaterials.has(color))unlitMaterials.set(color,new THREE.MeshBasicMaterial({color,fog:false}));
  return unlitMaterials.get(color);
}
function pigment(color){
  if(!pigments.has(color)){
    const mat=surface(color).clone();
    mat.userData.pigment=true;pigments.set(color,mat);
  }
  return pigments.get(color);
}
const unitBox = new THREE.BoxGeometry();
function mesh(parent,geo,mat,x=0,y=0,z=0) {
  const obj=new THREE.Mesh(geo,mat);
  obj.position.set(x,y,z); obj.castShadow=true; obj.receiveShadow=true; parent.add(obj); return obj;
}
function box(parent,x,y,z,w,h,d,color) {
  const obj=mesh(parent,unitBox,surface(color),x,y,z); obj.scale.set(w,h,d); return obj;
}
function arch(parent,x,z,width,height,thickness,color,detail=true) {
  const group=new THREE.Group(); parent.add(group); group.position.set(x,0,z);
  const radius=width*.355, spring=height*.49, w=width/2;
  const shape=new THREE.Shape();
  shape.moveTo(-w,0); shape.lineTo(-radius,0); shape.lineTo(-radius,spring);
  shape.absarc(0,spring,radius,Math.PI,0,true);
  shape.lineTo(radius,0); shape.lineTo(w,0); shape.lineTo(w,height); shape.lineTo(-w,height); shape.closePath();
  const extrude=(s,d)=>new THREE.ExtrudeGeometry(s,{depth:d,bevelEnabled:false,curveSegments:16});
  mesh(group,extrude(shape,thickness),surface(color),0,0,-thickness/2);
  if (detail) {
    for(let i=0;i<9;i++) {
      const a=i*Math.PI/9+.012,b=(i+1)*Math.PI/9-.012,outer=radius+width*.069;
      const tile=new THREE.Shape();
      tile.absarc(0,spring,radius,a,b,false); tile.absarc(0,spring,outer,b,a,true); tile.closePath();
      mesh(group,extrude(tile,.07),surface(i%2?0xd7b68c:0xe6ca9f),0,0,thickness/2);
    }
  }
  return group;
}
const cypressGeo = new THREE.IcosahedronGeometry(1,1);
const trunkGeo = new THREE.CylinderGeometry(.1,.14,1.25,8);
function tree(parent,x,z,h,color) {
  const g=new THREE.Group(); parent.add(g); g.position.set(x,0,z);
  mesh(g,trunkGeo,surface(0x846b4b),0,.62,0);
  const foliage=mesh(g,cypressGeo,surface(color),0,h*.56,0);
  foliage.scale.set(h*.18,h*.48,h*.17); foliage.rotation.y=(x+z)*.8;
  return g;
}
const world=new THREE.Group(); scene.add(world);
const stages=[];
let stageStart=0;
function endStage(begin,end){
  const children=world.children.slice(stageStart);
  children.forEach((obj,i)=>{
    const delay=children.length===1?0:(end-begin)*.63*i/(children.length-1);
    stages.push({obj,begin:begin+delay,end:children.length===1?end:begin+delay+(end-begin)*.37,
      y:obj.position.y,sy:obj.scale.y});
  });
  stageStart=world.children.length;
}
function setBuild(value){
  build=value;
  for(const s of stages){
    const f=THREE.MathUtils.smoothstep(value,s.begin,s.end);
    s.obj.visible=f>0;
    s.obj.position.y=s.y*f;s.obj.scale.y=Math.max(.001,s.sy*f);
  }
  $('build').value=String(value*100);$('buildOut').textContent=Math.round(value*100)+'%';
}
box(world,0,-.27,0,130,.45,130,0xb2c3a7);
stageStart=world.children.length;
// A tiled court, a shallow pool, and a traversable arcade give scale and depth.
const tileGeometry=new THREE.BoxGeometry(1.78,.13,1.78);
const tiles=new THREE.InstancedMesh(tileGeometry,surface(0xffffff),11*9);
const matrix=new THREE.Matrix4(),tileColors=[0xcac2a9,0xcfc6ad,0xc6bea6,0xd5cbb0];
for(let x=0;x<11;x++)for(let z=0;z<9;z++){
  const i=x*9+z; tiles.setMatrixAt(i,matrix.makeTranslation((x-5)*1.8,-.02,(z-4)*1.8));
  tiles.setColorAt(i,new THREE.Color(tileColors[(x*7+z*3+x*z)%4]));
}
tiles.receiveShadow=true;world.add(tiles);
endStage(0,.09);
for(let i=-2;i<=2;i++) arch(world,i*3,-5.8,3,4.3,.68,0xc98962);
box(world,0,4.37,-5.8,15.3,.18,1.02,0xe2b487);
box(world,0,4.53,-5.8,15.54,.14,1.15,0xc48d62);
for(let i=0;i<3;i++) arch(world,7.2,-3.97+i*2.62,2.62,3.18,.48,0xd6ab82,false).rotation.y=-Math.PI/2;
box(world,7.2,3.24,-1.35,.77,.18,7.99,0xe1bd96);
endStage(.09,.43);
for(const side of [-1,1])for(let i=0;i<4;i++)tree(world,side*(8.5+i%2*.5),-8+i*3.8,3.6+(i%3)*.5,i%2?0x4b6952:0x41634e);
for(let i=0;i<13;i++)tree(world,-18+i*3,-10.7-(i%3)*1.15,3+(i%4)*.65,i%2?0x56765a:0x738764);
const mountain=new THREE.ConeGeometry(1,1,7);
for(let i=0;i<10;i++){
  const rock=mesh(world,mountain,surface(i%2?0x9aafa0:0x8daba3),-46+i*10,1.2,-32-(i%3)*3);
  rock.scale.set(10+i%4,7+i%3*3,8); rock.rotation.y=i*.8; rock.castShadow=false;
}
endStage(.43,.69);
box(world,-5.6,.15,.3,2.62,.28,6.9,0x9d9e8b);
box(world,-5.6,.31,.3,2.24,.06,6.5,0x539994);
for(const side of [-1,1])box(world,-5.6+side*1.23,.31,.3,.2,.18,6.92,0xe1ceb2);
for(const side of [-1,1])box(world,-5.6,.31,.3+side*3.37,2.26,.18,.2,0xe1ceb2);
for(let k=0;k<8;k++)box(world,-5.6+(k%3-1)*.31,.347,-2.38+k*.72,.54,.01,.026,0xa3c6b5);
for(const x of [-4.3,4.4]){
  for(const dx of [-.75,.75])box(world,x+dx,.3,-3.8,.26,.55,.47,0xb49b7b);
  box(world,x,.63,-3.8,2.2,.16,.58,0xccae84);
}
endStage(.69,.88);
const pedestal=V(.45,.59,-.65);
box(world,pedestal.x,.14,pedestal.z,4.65,.22,4.65,0xa29982);
box(world,pedestal.x,.38,pedestal.z,4.34,.42,4.34,0xe2d8bf);
const lab=new THREE.Group();lab.position.copy(pedestal);world.add(lab);
endStage(.88,1);
const shell=mesh(lab,unitBox,new THREE.MeshStandardMaterial({color:0x43877d,transparent:true,opacity:.17,depthWrite:false,roughness:.4}));
shell.castShadow=false;shell.renderOrder=2;
const edges=new THREE.LineSegments(new THREE.EdgesGeometry(unitBox),new THREE.LineBasicMaterial({color:0x214c45}));lab.add(edges);edges.renderOrder=4;
const section=new THREE.Group();lab.add(section);
const planeMesh=mesh(section,new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({color:0xf1a75f,side:THREE.DoubleSide,transparent:true,opacity:.13,depthWrite:false}));
planeMesh.castShadow=false;planeMesh.renderOrder=1;
const polygonMesh=mesh(section,new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({color:0xd67835,side:THREE.DoubleSide,transparent:true,opacity:.84,depthWrite:false}));
polygonMesh.castShadow=false;polygonMesh.renderOrder=3;
const contour=new THREE.LineLoop(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0x793a1c}));section.add(contour);contour.renderOrder=4;
const dotGeo=new THREE.SphereGeometry(.037,12,8);
const dots=Array.from({length:6},()=>mesh(section,dotGeo,surface(0x793a1c)));
let cubeEdge=2;
function updateCut(){
  cubeEdge=Number($('edge').value);const h=cubeEdge/2;
  shell.scale.setScalar(cubeEdge);edges.scale.setScalar(cubeEdge);shell.position.y=edges.position.y=h;section.position.y=h;
  const dir=$('direction').value;
  const n=dir==='diagonal'?V(1,1,1).normalize():dir==='horizontal'?V(0,1,0):V(1,0,0);
  const range=h*(Math.abs(n.x)+Math.abs(n.y)+Math.abs(n.z)),f=Number($('offset').value)/100,k=f*range;
  const corners=Array.from({length:8},(_,i)=>V(i&1?h:-h,i&2?h:-h,i&4?h:-h));
  const points=[];
  for(let i=0;i<8;i++)for(const bit of [1,2,4]) {
    if(i&bit)continue;
    const a=corners[i],b=corners[i|bit],da=n.dot(a)-k,db=n.dot(b)-k;
    if(Math.abs(da-db)<1e-10 || da*db>1e-10)continue;
    const point=a.clone().lerp(b,da/(da-db));
    if(!points.some(p=>p.distanceToSquared(point)<1e-12))points.push(point);
  }
  const center=points.reduce((sum,p)=>sum.add(p),V(0,0,0)).multiplyScalar(1/points.length);
  const u=V(0,0,1).cross(n).normalize(),v=n.clone().cross(u);
  const angle=p=>{const d=p.clone().sub(center);return Math.atan2(d.dot(v),d.dot(u));};
  points.sort((a,b)=>angle(a)-angle(b));
  const tris=[];let area=0;
  for(let i=1;i+1<points.length;i++) {
    tris.push(points[0],points[i],points[i+1]);
    area+=points[i].clone().sub(points[0]).cross(points[i+1].clone().sub(points[0])).length()/2;
  }
  polygonMesh.geometry.dispose();polygonMesh.geometry=new THREE.BufferGeometry().setFromPoints(tris);
  contour.geometry.dispose();contour.geometry=new THREE.BufferGeometry().setFromPoints(points);
  dots.forEach((dot,i)=>{dot.visible=i<points.length;if(dot.visible)dot.position.copy(points[i]);});
  planeMesh.position.copy(n).multiplyScalar(k);planeMesh.quaternion.setFromUnitVectors(V(0,0,1),n);planeMesh.scale.setScalar(cubeEdge*1.85);
  $('edgeOut').textContent=cubeEdge.toFixed(1);$('offsetOut').textContent=f===0?'中心':(f>0?'+':'')+Math.round(f*100)+'%';
  $('vertices').textContent=points.length;$('area').textContent=area.toFixed(3)+' 平方单位';
  $('polygon').textContent=points.length===3?'等边三角形':points.length===4?'正方形':Math.abs(f)<.00001?'正六边形':'六边形';
}
for(const id of ['edge','direction','offset'])$(id).addEventListener('input',updateCut);
$('centerCut').onclick=()=>{$('offset').value=0;updateCut();};updateCut();
const catalog={
  cube:['方块','#cb8c64'],sphere:['球体','#437e76'],cylinder:['圆柱','#d4b17c'],
  cone:['圆锥','#a4674c'],arch:['拱门','#c48e6d'],tree:['树木','#4c6b4e']
};
const solids={
  cube:unitBox,sphere:new THREE.SphereGeometry(.62,32,24),
  cylinder:new THREE.CylinderGeometry(.48,.48,1.2,32),cone:new THREE.ConeGeometry(.6,1.45,32)
};
const heights={cube:.5,sphere:.62,cylinder:.6,cone:.725};
const objects=new THREE.Group();world.add(objects);
let models={},paper=null;
let selected=null,serial=1;
const selectionBox=new THREE.BoxHelper(new THREE.Object3D(),0x985d27);
selectionBox.visible=false;scene.add(selectionBox);
function makeObject(entry) {
  const type=entry.type, group=new THREE.Group(), color=new THREE.Color(entry.color).getHex();
  if(type==='model'){
    group.userData.definition=models[entry.model];
    for(const part of group.userData.definition){
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(part.vertices,3));
      geometry.setIndex(part.indices);geometry.computeVertexNormals();
      const materialFor=part.unlit ? unlitSurface : pigment;
      const child=mesh(group,geometry,materialFor(part.color ?? color));
      child.userData.unlit=part.unlit===true;
      if(part.unlit)child.castShadow=false;
      child.userData.fixedColor=part.color!==undefined;
      child.userData.drawOutline=part.outline!==false;
    }
  }
  else if(type==='arch')arch(group,0,0,2.15,2.85,.45,color,false);
  else if(type==='tree')tree(group,0,0,2.6,color);
  else mesh(group,solids[type],surface(color),0,heights[type],0);
  group.userData.entry={...entry,uid:entry.uid || uuid()};objects.add(group);applyTransform(group);
  if(style!=='natural')styleMeshes(group);
  return group;
}
function applyTransform(group){
  const o=group.userData.entry;group.position.set(o.x,o.y+.05,o.z);group.rotation.y=THREE.MathUtils.degToRad(o.angle);
  group.scale.setScalar(o.scale);
  if(selected===group)selectionBox.setFromObject(group);
}
const fields=[['x','X',-9,9,.1],['y','Y',0,6,.1],['z','Z',-7,7,.1],['angle','转角 °',-180,180,1],['scale','比例',.25,4,.05]];
const fieldInputs={};
for(const [key,name,min,max,step] of fields){
  const label=document.createElement('label');label.textContent=name;
  const input=document.createElement('input');input.type='number';input.min=min;input.max=max;input.step=step;
  input.onchange=()=>{if(!selected)return;const e=selected.userData.entry;
    const value=input.valueAsNumber;if(Number.isFinite(value))e[key]=THREE.MathUtils.clamp(value,min,max);
    input.value=e[key];applyTransform(selected);
  };
  fieldInputs[key]=input;label.append(input);$('objectFields').append(label);
}
function choose(group) {
  selected=group;selectionBox.visible=Boolean(group)&&mode==='scene';
  $('selected').replaceChildren();
  if(!objects.children.length)$('selected').add(new Option('尚无物体',''));
  for(const obj of objects.children)$('selected').add(new Option(obj.userData.entry.name,String(obj.id)));
  $('count').textContent=objects.children.length+' 个';$('properties').hidden=!group;
  if(!group)return;
  selectionBox.setFromObject(group);const e=group.userData.entry;
  $('selected').value=String(group.id);$('color').value=e.color;
  for(const [key] of fields)fieldInputs[key].value=e[key];
}
function discard(obj){
  objects.remove(obj);
  obj.traverse(child=>{
    if(child.isMesh && (obj.userData.definition || child.geometry.type==='ExtrudeGeometry')){
      child.geometry.dispose();blueprintEdges.get(child.geometry)?.dispose();
    }
  });
}
$('selected').onchange=()=>choose(objects.children.find(obj=>String(obj.id)===$('selected').value));
$('remove').onclick=()=>{if(selected){discard(selected);choose(objects.children.at(-1)||null);}};
$('color').oninput=()=>{if(!selected)return;const e=selected.userData.entry;e.color=$('color').value;
  paintObject(selected,e.color);};
function add(type){
  if(objects.children.length>=80){$('hint').textContent='场景最多容纳 80 个可编辑物体。';return;}
  const i=objects.children.length;const x=(i%5-2)*1.48;
  const obj=makeObject({type,name:catalog[type][0]+' '+serial++,color:catalog[type][1],x,y:0,z:3.05+Math.floor(i%15/5)*1.05,scale:1,angle:0});
  choose(obj);
}
for(const [key,[name]] of Object.entries(catalog)){
  const b=document.createElement('button');b.textContent=name;b.onclick=()=>add(key);$('palette').append(b);
}
const seed=(type,x,z,scale,angle=0)=>makeObject({type,name:catalog[type][0]+' '+serial++,color:catalog[type][1],x,y:0,z,scale,angle});
let mode='scene',navigation='orbit';
seed('cone',3.85,1.35,1.55);seed('sphere',-2.9,2.25,1.07);seed('cylinder',4.5,-1.35,1.45);
choose(objects.children[0]);
const target=V(0,1,0);let yaw=.63,pitch=.47,radius=15,heading=0,lookPitch=0;
const walker=V(0,1.6,5.7),keys=new Set(),pointers=new Map();let gesture=null;
function syncCamera(){
  needsRender=true;
  if(navigation==='walk'){
    camera.position.copy(walker);
    camera.lookAt(walker.x+Math.sin(heading)*Math.cos(lookPitch),walker.y+Math.sin(lookPitch),walker.z-Math.cos(heading)*Math.cos(lookPitch));
  }else{
    camera.position.set(target.x+radius*Math.sin(yaw)*Math.cos(pitch),target.y+radius*Math.sin(pitch),target.z+radius*Math.cos(yaw)*Math.cos(pitch));
    camera.lookAt(target);
  }
}
function defaultView(){
  if(navigation==='walk'){walker.set(-2.2,1.65,5.8);heading=.22;lookPitch=-.015;}
  else if(mode==='lesson'){target.copy(pedestal).add(V(0,cubeEdge*.53,0));yaw=1.13;pitch=.32;radius=cubeEdge*1.8+3.35;}
  else{target.set(.1,.95,-1.2);yaw=-.48;pitch=.48;radius=16;}
  syncCamera();
}
function navigate(to){
  if(to==='walk' && pen)setPen(false);
  navigation=to;keys.clear();pointers.clear();gesture=null;
  $('orbit').setAttribute('aria-pressed',String(to==='orbit'));$('walk').setAttribute('aria-pressed',String(to==='walk'));$('pad').hidden=to!=='walk';
  $('placeDetail').textContent=mode==='lesson'?'截面实验':to==='walk'?'第一人称':'自由观察';
  $('hint').textContent=to==='walk'?'拖动转向 · WASD 或方向按钮移动':mode==='lesson'?'拖动转动视角 · 滚轮或双指缩放':'拖动旋转 · 滚轮或双指缩放 · 点选物体';
  defaultView();
  penHint();
}
function changeMode(to){
  mode=to;const lesson=to==='lesson';
  if(inline)$('boardContent').value=to;
  $('sceneTab').setAttribute('aria-pressed',String(!lesson));$('lessonTab').setAttribute('aria-pressed',String(lesson));
  $('lessonControls').hidden=!lesson;$('sceneControls').hidden=lesson;$('viewmode').hidden=lesson;
  section.visible=lesson;objects.visible=!lesson;selectionBox.visible=!lesson&&Boolean(selected);
  shell.material.opacity=lesson?.12:.55;$('placeName').textContent=lesson?'正方体剖切':'拱廊庭院';
  navigate('orbit');
  showInk(inkOrder);
}
$('orbit').onclick=()=>navigate('orbit');$('walk').onclick=()=>navigate('walk');$('sceneTab').onclick=()=>changeMode('scene');$('lessonTab').onclick=()=>changeMode('lesson');$('resetView').onclick=defaultView;
const raycaster=new THREE.Raycaster();
function setPointerRay(x,y){
  const r=canvas.getBoundingClientRect();raycaster.setFromCamera({x:2*(x-r.left)/r.width-1,y:1-2*(y-r.top)/r.height},camera);
}
function pick(x,y){
  setPointerRay(x,y);
  const hits=raycaster.intersectObjects(world.children,true).filter(hit=>hit.object.visible&&hit.object.isMesh&&hit.object.material.visible);
  for(const hit of hits){
    let ancestor=hit.object.parent;
    while(ancestor?.visible)ancestor=ancestor.parent;
    if(ancestor)continue;
    let g=hit.object;while(g!==world && g.parent!==objects && g.parent)g=g.parent;
    if(g.parent===objects){if(g.userData.entry.fixed)return;choose(g);return g;}
    if(!hit.object.material.transparent)break;
  }
}
const distance=()=>{const [a,b]=[...pointers.values()];return Math.hypot(a.x-b.x,a.y-b.y);};
function zoom(factor){radius=THREE.MathUtils.clamp(radius*factor,mode==='lesson'?2:3,mode==='lesson'?28:39);syncCamera();}
canvas.addEventListener('pointerdown',e=>{
  if(locked||e.button!==0)return;canvas.focus({preventScroll:true});canvas.setPointerCapture(e.pointerId);
  if(pen){startStroke(e);return;}
  pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pointers.size===1){
    gesture={x:e.clientX,y:e.clientY,moved:false};
    if(inline && mode==='lesson' && lab.visible){
      setPointerRay(e.clientX,e.clientY);
      const hit=raycaster.intersectObject(polygonMesh,false)[0];
      if(hit){
        const normal=V(0,0,1).applyQuaternion(planeMesh.quaternion);
        const range=cubeEdge*.5*(Math.abs(normal.x)+Math.abs(normal.y)+Math.abs(normal.z));
        const end=hit.point.clone().addScaledVector(normal,range).project(camera);
        const start=hit.point.clone().project(camera);
        let x=(end.x-start.x)*canvas.clientWidth/2,y=(start.y-end.y)*canvas.clientHeight/2;
        if(Math.hypot(x,y)<12){x=0;y=-canvas.clientHeight/3;}
        gesture.cut={x,y,offset:Number($('offset').value)};
      }
    }
    if(inline && mode==='scene' && navigation==='orbit'){
      const obj=pick(e.clientX,e.clientY);
      if(obj){
        const entry=obj.userData.entry,plane=new THREE.Plane(V(0,1,0),-obj.position.y);
        const point=strokePoint(e,plane);
        if(point)gesture.drag={obj,plane,point,x:entry.x,z:entry.z};
      }
    }
  }else if(gesture){gesture.drag=null;gesture.cut=null;gesture.moved=true;gesture.separation=distance();}
});
canvas.addEventListener('pointermove',e=>{
  if(locked)return;
  if(pen){extendStroke(e);return;}
  const prev=pointers.get(e.pointerId);if(!prev||!gesture)return;
  const dx=e.clientX-prev.x,dy=e.clientY-prev.y;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pointers.size>1){const d=distance();if(navigation==='orbit'&&gesture.separation&&d>1)zoom(gesture.separation/d);gesture.separation=d;return;}
  if(Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)>4)gesture.moved=true;
  if(!gesture.moved)return;
  if(gesture.cut){
    const {x,y,offset}=gesture.cut;
    const delta=(e.clientX-gesture.x)*x+(e.clientY-gesture.y)*y;
    $('offset').value=offset+100*delta/(x*x+y*y);updateCut();return;
  }
  if(gesture.drag){
    const {obj,plane,point,x,z}=gesture.drag,now=strokePoint(e,plane);
    if(now){
      const entry=obj.userData.entry;
      entry.x=THREE.MathUtils.clamp(x+now.x-point.x,-9,9);
      entry.z=THREE.MathUtils.clamp(z+now.z-point.z,-7,7);
      applyTransform(obj);fieldInputs.x.value=entry.x.toFixed(2);fieldInputs.z.value=entry.z.toFixed(2);
    }
    return;
  }
  if(navigation==='walk'){heading+=dx*.005;lookPitch=THREE.MathUtils.clamp(lookPitch-dy*.005,-1.28,1.28);}
  else{yaw-=dx*.008;pitch=THREE.MathUtils.clamp(pitch+dy*.007,.045,1.49);}
  syncCamera();
});
function finishPointer(e,click){
  if(activeStroke?.pointer===e.pointerId){if(click)extendStroke(e);activeStroke=null;replay?.capture(true);return;}
  if(!pointers.has(e.pointerId))return;
  if(click&&pointers.size===1&&gesture&&!gesture.moved&&mode==='scene')pick(e.clientX,e.clientY);
  pointers.delete(e.pointerId);if(!pointers.size)gesture=null;
}
canvas.addEventListener('pointerup',e=>finishPointer(e,true));canvas.addEventListener('pointercancel',e=>finishPointer(e,false));
canvas.addEventListener('lostpointercapture',e=>finishPointer(e,false));
// A focused canvas in a child document appears as the iframe in the board's document.
const wheelFocusTarget=inline ? window.frameElement?.closest('loom-chat-board') ?? canvas : null;
canvas.addEventListener('wheel',e=>{
  if(locked || navigation!=='orbit')return;
  if(wheelFocusTarget && !wheelFocusTarget.contains(wheelFocusTarget.ownerDocument.activeElement))return;
  e.preventDefault();
  zoom(Math.exp(THREE.MathUtils.clamp(e.deltaY,-250,250)*.0015));
  if(inline){clearTimeout(wheelTimer);wheelTimer=setTimeout(edited,180);}
},{passive:false});
const keyMap={w:'w',a:'a',s:'s',d:'d',arrowup:'w',arrowleft:'a',arrowdown:'s',arrowright:'d'};
window.addEventListener('keydown',e=>{if(locked||navigation!=='walk'||$('dataDialog').open||e.target.matches('input,select,textarea'))return;const key=keyMap[e.key.toLowerCase()];if(key){e.preventDefault();keys.add(key);}});
window.addEventListener('keyup',e=>keys.delete(keyMap[e.key.toLowerCase()]));window.addEventListener('blur',()=>keys.clear());
for(const b of $('pad').querySelectorAll('button')){
  b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);keys.add(b.dataset.key);};
  b.onpointerup=b.onpointercancel=b.onlostpointercapture=()=>keys.delete(b.dataset.key);
}
function canWalk(x,z){
  if(Math.abs(x)>9.2||z>7.7||z< -7.7)return false;
  if(Math.abs(x-pedestal.x)<2.43&&Math.abs(z-pedestal.z)<2.43)return false;
  if(Math.abs(x+5.6)<1.4&&Math.abs(z-.3)<3.5)return false;
  if(Math.abs(z+5.8)<.53&&Math.abs(x)<7.6&&Math.abs(x-3*Math.round(x/3))>.85)return false;
  if(Math.abs(x-7.2)<.42&&Math.abs(z+1.35)<4&&Math.abs(z+3.97-2.62*Math.round((z+3.97)/2.62))>.72)return false;
  return !objects.children.some(g=>g.userData.entry.y<1.7&&Math.hypot(x-g.position.x,z-g.position.z)<(g.userData.entry.type==='arch'?.3:.48)*g.scale.x+.15);
}
function step(dt){
  if(navigation!=='walk'||!keys.size)return;
  const f=Number(keys.has('w'))-Number(keys.has('s')),s=Number(keys.has('d'))-Number(keys.has('a')),speed=dt*3.35/Math.max(1,Math.hypot(f,s));
  const x=walker.x+(f*Math.sin(heading)+s*Math.cos(heading))*speed;
  const z=walker.z+(-f*Math.cos(heading)+s*Math.sin(heading))*speed;
  if(canWalk(x,walker.z))walker.x=x;if(canWalk(walker.x,z))walker.z=z;syncCamera();
}
function legacyObjects(data){
  if(data?.version!==1||!Array.isArray(data.objects)||data.objects.length>80)throw Error();
  return data.objects.map(o=>{
    if(!o||!Object.hasOwn(catalog,o.type)||typeof o.name!=='string'||!o.name.trim()||o.name.length>40||!/^#[0-9a-f]{6}$/i.test(o.color))throw Error();
    const clean={type:o.type,name:o.name,color:o.color};
    for(const [key,,min,max] of fields){if(!Number.isFinite(o[key])||o[key]<min||o[key]>max)throw Error();clean[key]=o[key];}
    return clean;
  });
}
const variants={blueprint:new Map(),clay:new Map(),pencil:new Map(),wash:new Map()};
const blueprintEdges=new WeakMap();
const blueprintInk=new THREE.LineBasicMaterial({color:0x9ed3e6});
function outline(obj){
  if(obj.userData.outline)return obj.userData.outline;
  let geometry=blueprintEdges.get(obj.geometry);
  if(!geometry){
    geometry=new THREE.EdgesGeometry(obj.geometry,18);blueprintEdges.set(obj.geometry,geometry);
  }
  if(obj.isInstancedMesh){
    const all=[],src=geometry.getAttribute('position'),transform=new THREE.Matrix4(),p=new THREE.Vector3();
    for(let i=0;i<obj.count;i++){
      obj.getMatrixAt(i,transform);
      for(let j=0;j<src.count;j++){
        p.fromBufferAttribute(src,j).applyMatrix4(transform);all.push(p.x,p.y,p.z);
      }
    }
    geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(all,3));
  }
  const line=new THREE.LineSegments(geometry,blueprintInk);obj.add(line);obj.userData.outline=line;
  return line;
}
function styleMeshes(root){
  root.traverse(obj=>{
    if(!obj.isMesh || obj.material.transparent || obj.userData.unlit)return;
    const base=obj.userData.baseMaterial || obj.material;
    obj.userData.baseMaterial=base;
    if(['blueprint','pencil','wash'].includes(style) && obj.userData.drawOutline!==false)outline(obj).visible=true;
    else if(obj.userData.outline)obj.userData.outline.visible=false;
    if(style==='natural'){obj.material=base;return;}
    const cache=variants[style];
    if(!cache.has(base)){
      const tone=base.color.getHSL({}).l;
      const mat=['pencil','wash'].includes(style)?StudioDrawing.material(base,style):style==='blueprint'
        ?new THREE.MeshBasicMaterial({color:new THREE.Color(0x19374c).lerp(new THREE.Color(0x33576b),tone),polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
        :new THREE.MeshStandardMaterial({color:new THREE.Color(0xa15c49).lerp(new THREE.Color(0xf2d2b6),tone),roughness:1});
      cache.set(base,mat);
    }
    obj.material=cache.get(base);
  });
}
function paintObject(obj,color){
  obj.traverse(child=>{
    if(child.isMesh && child.geometry!==trunkGeo && !child.userData.fixedColor){
      const materialFor=child.userData.unlit ? unlitSurface : obj.userData.definition ? pigment : surface;
      child.userData.baseMaterial=materialFor(new THREE.Color(color).getHex());
      child.material=child.userData.baseMaterial;
    }
  });
  styleMeshes(obj);
}
function setStyle(next){
  style=next;$('style').value=next;styleMeshes(world);
  const blueprint=next==='blueprint',clay=next==='clay';
  const hand=next==='pencil'||next==='wash';
  blueprintInk.color.setHex(blueprint?0x9ed3e6:next==='pencil'?0x645c50:0x706d5a);
  blueprintInk.transparent=hand;blueprintInk.opacity=next==='wash'?.41:next==='pencil'?.8:1;
  scene.background.setHex(blueprint?0x16344d:clay?0xe1c4af:next==='pencil'?0xf7f0df:next==='wash'?0xe5ecdc:0xd9e8df);
  if(hand && paper)scene.background.set(paper);
  world.children[0].visible=!(hand && paper);
  scene.fog.color.copy(scene.background);
  skyLight.color.setHex(clay?0xffdec3:0xfff6dc);
  edges.material.color.setHex(blueprint?0xc1edff:0x214c45);
  contour.material.color.setHex(blueprint?0xffdc86:0x793a1c);
  renderer.shadowMap.enabled=!blueprint&&!hand;
}
$('style').onchange=()=>setStyle($('style').value);
$('build').oninput=()=>setBuild(Number($('build').value)/100);
let lines={}, inkOrder=[], activeStroke=null;
const inkRoot=new THREE.Group(), inkMeshes=new Map();scene.add(inkRoot);
const tipGeometry=new THREE.SphereGeometry(.022,6,5);
function clearInkMeshes(){
  for(const part of inkMeshes.values()){
    inkRoot.remove(part.group);part.line.geometry.dispose();part.line.material.dispose();part.tip.material.dispose();
    if(part.ribbon){part.ribbon.mesh.geometry.dispose();part.ribbon.mesh.material.dispose();}
  }
  inkMeshes.clear();
}
function bindLines(bank){
  clearInkMeshes();lines=bank;inkOrder=[];lastApplied={};
}
function showInk(order){
  inkOrder=order;
  const activeIds=new Set(order.map(item=>item[0]));
  for(const [id,part] of inkMeshes)if(!activeIds.has(id))part.group.visible=false;
  for(const [id,count] of order){
    const stroke=lines[id];if(!stroke)continue;
    let part=inkMeshes.get(id);
    if(!part){
      const group=new THREE.Group();
      const line=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:stroke.color,depthTest:false,fog:false}));
      line.frustumCulled=false;line.renderOrder=12;
      const tip=new THREE.Mesh(tipGeometry,new THREE.MeshBasicMaterial({color:stroke.color,depthTest:false,fog:false}));tip.renderOrder=12;
      group.add(line,tip);inkRoot.add(group);part={group,line,tip,written:0};inkMeshes.set(id,part);
      if(stroke.brush && stroke.brush!=='fine'){
        part.ribbon=StudioDrawing.ribbon(stroke);group.add(part.ribbon.mesh);line.visible=false;
      }
    }
    const total=stroke.points.length/3;
    if(part.ribbon){
      part.ribbon.update(count);part.tip.visible=count===1;
      if(count>0)part.tip.position.fromArray(stroke.points,(count-1)*3);
      part.group.visible=count>0 && stroke.mode===mode;
      continue;
    }
    let attr=part.line.geometry.getAttribute('position');
    if(!attr || attr.count<total){
      const size=Math.max(32,2**Math.ceil(Math.log2(total)));
      // Dispose the old GPU buffers when expanding a live stroke.
      part.line.geometry.dispose();part.line.geometry=new THREE.BufferGeometry();
      attr=new THREE.BufferAttribute(new Float32Array(size*3),3);part.line.geometry.setAttribute('position',attr);part.written=0;
    }
    if(part.written<total){
      for(let i=part.written*3;i<total*3;i++)attr.array[i]=stroke.points[i];
      attr.needsUpdate=true;part.written=total;
    }
    part.line.geometry.setDrawRange(0,count);part.tip.position.fromArray(stroke.points,Math.max(0,count-1)*3);
    part.group.visible=count>0 && stroke.mode===mode;
  }
  $('undoInk').disabled=!order.some(([id])=>lines[id].mode===mode);
}
function penHint(){
  if(pen)$('hint').textContent=mode==='scene'?'在庭院地面拖动落笔 · 关闭画笔可旋转视角':'在正方体中心所在的观察平面上拖动标注';
}
function setPen(active){
  activeStroke=null;pen=active;$('pen').setAttribute('aria-pressed',String(active));
  canvas.dataset.pen=String(active);
  if(active && navigation==='walk')navigate('orbit');
  if(active)penHint();
  else $('hint').textContent=mode==='lesson'?'拖动转动视角 · 滚轮或双指缩放':'拖动旋转 · 滚轮或双指缩放 · 点选物体';
}
$('pen').onclick=()=>setPen(!pen);
$('brush').onchange=()=>{
  const colors={pencil:'#524b40',ink:'#252f35',wash:'#398e94',fine:'#dc6537'};
  $('penColor').value=colors[$('brush').value];
  setPen(true);
};
$('undoInk').onclick=()=>{
  const last=inkOrder.findLastIndex(([id])=>lines[id].mode===mode);
  if(last>=0)showInk(inkOrder.filter((_,i)=>i!==last));
};
function strokePoint(e,plane){
  const rect=canvas.getBoundingClientRect();
  raycaster.setFromCamera({x:(e.clientX-rect.left)*2/rect.width-1,y:1-(e.clientY-rect.top)*2/rect.height},camera);
  const point=raycaster.ray.intersectPlane(plane,V(0,0,0));
  return point && point.length()<80?point:null;
}
function startStroke(e){
  if(activeStroke)return;
  const plane=new THREE.Plane(V(0,1,0),-.09);
  if(mode==='lesson')plane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(V(0,0,0)),pedestal.clone().add(V(0,cubeEdge/2,0)));
  const p=strokePoint(e,plane);if(!p)return;
  const id=uuid();lines[id]={color:$('penColor').value,mode,points:p.toArray(),normal:plane.normal.toArray(),
    brush:$('brush').value,width:mode==='lesson'?.027:.07,pressure:[e.pointerType==='pen'?e.pressure:.5]};
  activeStroke={pointer:e.pointerId,id,plane,last:p};showInk([...inkOrder,[id,1]]);replay?.capture(true);
}
function extendStroke(e){
  if(!activeStroke || e.pointerId!==activeStroke.pointer)return;
  const p=strokePoint(e,activeStroke.plane);if(!p || p.distanceToSquared(activeStroke.last)<.00012)return;
  const stroke=lines[activeStroke.id];
  stroke.points.push(p.x,p.y,p.z);stroke.pressure.push(e.pointerType==='pen' && e.pressure>0?e.pressure:.5);activeStroke.last=p;
  inkOrder[inkOrder.length-1]=[activeStroke.id,stroke.points.length/3];showInk(inkOrder);
}
function collectLines(bank,order){
  for(const [id] of order)bank[id]=lines[id];
}
function state(){
  return {style,build,items:objects.children.map(g=>({...g.userData.entry})),ink:inkOrder.map(item=>[...item]),
    lesson:{direction:$('direction').value,edge:cubeEdge,offset:Number($('offset').value)},
    view:{mode,nav:navigation,coords:[...target.toArray(),yaw,pitch,radius,...walker.toArray(),heading,lookPitch]}};
}
function setItems(entries){
  const byId=new Map(objects.children.map(g=>[g.userData.entry.uid,g]));
  const wanted=new Set(entries.map(e=>e.uid));
  for(const [id,g] of byId)if(!wanted.has(id))discard(g);
  const list=entries.map(e=>{
    let g=byId.get(e.uid);
    if(!g || g.userData.entry.type!==e.type || (e.type==='model' && g.userData.definition!==models[e.model])){
      if(g)discard(g);
      return makeObject(e);
    }
    if(g.userData.entry.color!==e.color)paintObject(g,e.color);
    g.userData.entry={...e};applyTransform(g);return g;
  });
  objects.children.splice(0,objects.children.length,...list);
  choose(list.includes(selected)?selected:list[0] || null);
  if(locked)selectionBox.visible=false;
}
let lastApplied={};
function applyState(s){
  needsRender=true;
  if(lastApplied.style!==s.style)setStyle(s.style);
  if(lastApplied.build!==s.build)setBuild(s.build);
  const modeChange=s.view.mode!==mode;
  if(modeChange)changeMode(s.view.mode);
  if(s.view.nav!==navigation)navigate(s.view.nav);
  if(lastApplied.lesson!==s.lesson){
    $('direction').value=s.lesson.direction;$('edge').value=s.lesson.edge;$('offset').value=s.lesson.offset;updateCut();
  }
  if(lastApplied.view!==s.view){
    const a=s.view.coords;target.fromArray(a);[yaw,pitch,radius]=a.slice(3,6);
    walker.fromArray(a,6);[heading,lookPitch]=a.slice(9);syncCamera();
  }
  if(lastApplied.items!==s.items)setItems(s.items);
  if(lastApplied.ink!==s.ink || modeChange)showInk(s.ink);
  if(locked){selectionBox.visible=false;$('hint').textContent='拖动时间轴可查看任意一步';}
  lastApplied=s;
}
function lock(to){
  locked=to;document.body.classList.toggle('preview',to);
  for(const el of document.querySelectorAll('header,aside,#viewmode,#pad'))el.inert=to;
  if(inline)$('offset').disabled=to;
  $('viewmode').style.visibility=to?'hidden':'';$('pad').style.visibility=to?'hidden':'';
  if(to){setPen(false);keys.clear();pointers.clear();gesture=null;selectionBox.visible=false;}
}
function describe(patch,before){
  if(patch.style)return '切换到'+$('style').selectedOptions[0].text;
  if(patch.ink)return patch.ink.length<before.ink.length?'撤回笔触':'绘制空间笔触';
  if(patch.items){
    if(patch.items.length>before.items.length)return '添加'+patch.items.at(-1).name;
    if(patch.items.length<before.items.length)return '移除物体';
    return '调整物体属性';
  }
  if(patch.build!==undefined)return '搭建庭院';
  if(patch.lesson)return '调整正方体截面';
  return patch.view?.mode!==before.view.mode?'切换工作区':'移动观察视角';
}
function saveEditor(){return {state:state(),lines,models,paper,selected:selected?.userData.entry.uid,pen};}
function restoreEditor(saved){
  models=saved.models;paper=saved.paper;bindLines(saved.lines);lastApplied={};applyState(saved.state);
  choose(objects.children.find(g=>g.userData.entry.uid===saved.selected) || null);setPen(saved.pen);
  if(navigation==='walk')$('hint').textContent='拖动转向 · WASD 或方向按钮移动';
}
function exportProject(){
  keys.clear();if(replay.recording)$('record').click();
  const s=state(),bank={};collectLines(bank,s.ink);
  return {version:2,state:s,lines:bank,...(paper?{paper}:{}),...(Object.keys(models).length?{models}:{}),recording:replay.own};
}
$('dataBtn').onclick=()=>{$('dataStatus').textContent='';$('sceneData').value=JSON.stringify(exportProject(),null,2);$('dataDialog').showModal();};
$('copy').onclick=async()=>{const text=$('sceneData');text.focus();text.select();try{await navigator.clipboard.writeText(text.value);$('dataStatus').textContent='已复制场景数据。';}catch{$('dataStatus').textContent='已选中数据，可用系统复制操作保存。';}};
function readProject(data){
  if(data.version===1){
    return {state:{...initialState,items:legacyObjects(data).map(o=>({...o,uid:uuid()}))},lines:{},recording:null};
  }
  return validateSpatialProject(data);
}
function openProject(input){
  const data=readProject(input);
  models=data.models ?? {};paper=data.paper ?? null;bindLines(data.lines);applyState(data.state);setPen(false);
  if(inline)$('boardContent').options[0].text=Object.keys(models).length?'三维场景':'庭院';
  choose(objects.children[0]?.userData.entry.fixed ? null : objects.children[0] || null);
  serial=Math.max(serial,...data.state.items.map(o=>(Number(o.name.match(/ (\d+)$/)?.[1]) || 0)+1));
  replay.load(data.recording || null);
}
$('load').onclick=()=>{
  try{openProject(JSON.parse($('sceneData').value));$('dataDialog').close();}
  catch{$('dataStatus').textContent='场景或录制数据有误，请检查后重试。';}
};
function resize(){
  const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
  renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();needsRender=true;
}
new ResizeObserver(resize).observe(canvas);resize();changeMode('scene');setStyle('pencil');$('penColor').value='#524b40';
const initialState=state();
function makeDemo(){
  const start={...initialState,build:0,style:'pencil',items:[]};
  const orbit=(yaw,pitch,radius)=>({...initialState.view,coords:[.1,.95,-1.2,yaw,pitch,radius,...initialState.view.coords.slice(6)]});
  start.view=orbit(-.64,.69,18);
  const path=[[-7.3,5.6],[7.6,5.6],[7.6,-6.6],[-7.3,-6.6],[-7.3,5.6]];
  const points=[];
  for(let i=1;i<path.length;i++){
    const a=path[i-1],b=path[i];
    for(let k=0;k<24;k++){const f=k/24;points.push(a[0]+(b[0]-a[0])*f,.102,a[1]+(b[1]-a[1])*f);}
  }
  points.push(path[0][0],.102,path[0][1]);
  const ink=[['outline',points.length/3]];
  const lessonView={mode:'lesson',nav:'orbit',coords:[pedestal.x,pedestal.y+1,pedestal.z,1.13,.32,6.95,...start.view.coords.slice(6)]};
  const frames=[];
  const frame=(t,ease,label,patch)=>frames.push({t,ease,label,patch});
  frame(2.5,2.5,'用铅笔勾出庭院边界',{ink});
  frame(3.6,1.1,'铺设庭院地砖',{build:.09});
  frame(7.0,3.4,'逐座立起拱门',{build:.43,view:orbit(-.43,.46,16.5)});
  frame(9.2,2.2,'种下树木，升起远山',{build:.69});
  frame(9.3,0,'铺上第一层淡水彩',{style:'wash'});
  frame(11.6,2.3,'搭起水池和石凳',{build:.88,view:orbit(-.32,.41,15)});
  frame(13.2,1.6,'完成中央展台',{build:1});
  frame(13.6,0,'放入圆锥',{items:initialState.items.slice(0,1)});
  frame(14.2,0,'放入球体',{items:initialState.items.slice(0,2)});
  frame(14.8,0,'放入圆柱',{items:initialState.items});
  frame(15.6,0,'在自然光下观察庭院',{style:'natural',ink:[]});
  frame(17.1,1.5,'绕到庭院侧面',{view:orbit(.11,.38,13.6)});
  frame(17.6,0,'进入截面实验',{view:lessonView,lesson:{edge:2,direction:'diagonal',offset:-80}});
  frame(21.6,4,'移动切平面，三角形变为六边形',{lesson:{edge:2,direction:'diagonal',offset:0}});
  const curve=[];
  for(let i=0;i<=50;i++){
    const angle=i/50*Math.PI*1.78;
    curve.push(pedestal.x+Math.cos(angle)*1.56,pedestal.y+1.03+Math.sin(angle)*1.25,pedestal.z+1.07);
  }
  frame(23.4,1.8,'用墨笔圈出截面',{ink:[['section-ink',51]]});
  return {title:'手绘庭院与截面',duration:25,start,lines:{
    outline:{color:'#53483c',mode:'scene',brush:'pencil',normal:[0,1,0],width:.085,points},
    'section-ink':{color:'#934e3e',mode:'lesson',brush:'ink',normal:[0,0,1],width:.029,points:curve}
  },frames};
}
replay=StudioReplay.setup({inline,state,apply:applyState,saveEditor,restoreEditor,collectLines,bindLines,lock,describe,
  playbackChanged:()=>playbackChanged?.()},makeDemo());
if(inline)replay.load(null);
for(const event of ['click','input','change']){
  document.addEventListener(event,e=>{if(e.target.closest('aside,header,#viewmode') && !$('dataDialog').open)replay.capture(true);});
}
// The same-origin board editor reads and writes the same format as the standalone work.
function snapshot(){
  if(locked)$('leave').click();
  const project=exportProject(),thumb=document.createElement('canvas');
  const factor=Math.min(480/Math.max(1,canvas.width),420/Math.max(1,canvas.height));
  thumb.width=Math.max(1,Math.round(canvas.width*factor));thumb.height=Math.max(1,Math.round(canvas.height*factor));
  const selectedVisible=selectionBox.visible;
  selectionBox.visible=false;
  try{renderer.render(scene,camera);thumb.getContext('2d').drawImage(canvas,0,0,thumb.width,thumb.height);}
  finally{selectionBox.visible=selectedVisible;needsRender=true;}
  return {project,poster:thumb.toDataURL('image/jpeg',.70)};
}
function edited(){
  needsRender=true;
  if(boardChanged && !locked && !replay.recording && !activeStroke && !pointers.size)boardChanged();
}
if(inline){
  for(const name of ['click','change'])document.addEventListener(name,e=>{
    if(e.target.closest('aside,header,#viewmode,#pad,#load'))edited();
  });
  document.addEventListener('input',()=>{needsRender=true;});
  for(const name of ['pointerup','pointercancel','lostpointercapture']){
    canvas.addEventListener(name,edited);
    $('pad').addEventListener(name,edited);
  }
  canvas.addEventListener('pointermove',()=>{needsRender=true;});
  window.addEventListener('keyup',edited);
}
window.loomSpatialStudio={
  open(input){
    clearTimeout(wheelTimer);replay.exit();openProject(input);
    resize();renderer.render(scene,camera);needsRender=false;
  },
  onEdit(callback){boardChanged=callback;},
  onPlayback(callback){playbackChanged=callback;},
  setTools(open){document.body.classList.toggle('tools-open',open);},
  get recording(){return replay.recording;},
  beginReplay(project){
    const clip=spatialReplayClip(project),sample=StudioReplay.sampler(clip),home=saveEditor();
    models=project.models ?? {};paper=project.paper ?? null;lock(true);bindLines(clip.lines);
    return {
      paint(step,elapsed){
        const milliseconds=step.startMs+Math.min(step.durationMs,elapsed);
        const time=milliseconds>=Math.round(clip.duration*1000)?clip.duration:milliseconds/1000;
        applyState(sample(time)[0]);needsRender=true;
      },
      close(){lock(false);restoreEditor(home);needsRender=true;}
    };
  },
  get editing(){return Boolean(replay.recording || activeStroke || pointers.size);},
  finishEdits(){
    if(locked || pointers.size || activeStroke)return;
    if(replay.recording)$('record').click();
    clearTimeout(wheelTimer);edited();
  },
  get project(){return locked || replay.recording?null:exportProject();},
  setActive(value){
    boardActive=value;
    if(!value){replay.pause();keys.clear();}
    needsRender=true;
  },
  dispose(){
    clearTimeout(wheelTimer);boardChanged=playbackChanged=null;renderer.setAnimationLoop(null);renderer.dispose();renderer.forceContextLoss();
  },
  save:snapshot
};
let previous=performance.now();
renderer.setAnimationLoop(now=>{
  const dt=Math.min(.05,Math.max(0,(now-previous)/1000));previous=now;
  if(document.hidden || !boardActive)return;
  if(!locked)step(dt);
  const playing=replay.playing;replay.tick();
  if(!inline || needsRender || playing){renderer.render(scene,camera);needsRender=false;}
});
})();
