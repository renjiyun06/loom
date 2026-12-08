import {LabelSpace} from './board-label-layout.mjs';
import {svg} from './board-diagram.mjs';

function bounds(element, matrix, pad = 0) {
  const {x,y,width,height} = element.getBBox();
  const corners = [[x,y],[x+width,y],[x,y+height],[x+width,y+height]].map(([a,b]) => matrix.transformPoint({x:a,y:b}));
  return {x:Math.min(...corners.map(p=>p.x))-pad, y:Math.min(...corners.map(p=>p.y))-pad,
    r:Math.max(...corners.map(p=>p.x))+pad, b:Math.max(...corners.map(p=>p.y))+pad};
}

function addOutline(space, el, m) {
  const tag = el.localName, rect = bounds(el,m,2);
  if (rect.r < 0 || rect.b < 0 || rect.x > space.width || rect.y > space.height) return;
  if (tag === 'circle' && el.closest('.board-point')) {
    const p = m.transformPoint({x:el.cx.baseVal.value,y:el.cy.baseVal.value});
    space.points.push({id:el.closest('[data-object]').dataset.object,x:p.x,y:p.y});
  }
  if (tag === 'text' || el.closest('.board-point') && tag === 'circle' || tag === 'g' ||
      (getComputedStyle(el).fill !== 'none' && !el.closest('.board-curve') && tag !== 'line')) {
    space.add(rect); return;
  }
  const scale = Math.max(Math.hypot(m.a,m.b), Math.hypot(m.c,m.d));
  const radius = Math.max(1, (parseFloat(getComputedStyle(el).strokeWidth)||1)*scale/2) + .75;
  const segment = (a,b) => space.line(a.x,a.y,b.x,b.y,radius);
  const point = (x,y) => m.transformPoint({x,y});
  if (tag === 'line') {
    segment(point(el.x1.baseVal.value,el.y1.baseVal.value),point(el.x2.baseVal.value,el.y2.baseVal.value)); return;
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const pts=Array.from(el.points,p=>point(p.x,p.y));
    for(let i=1;i<pts.length;i++)segment(pts[i-1],pts[i]);
    if(tag==='polygon'&&pts.length)segment(pts.at(-1),pts[0]);
    return;
  }
  if (tag==='circle' || tag==='ellipse') {
    const cx=el.cx.baseVal.value,cy=el.cy.baseVal.value;
    const rx=tag==='circle'?el.r.baseVal.value:el.rx.baseVal.value, ry=tag==='circle'?rx:el.ry.baseVal.value;
    const n=Math.min(512,Math.max(12,Math.ceil(Math.PI*Math.sqrt(Math.max(rx,ry)*scale))));
    let last=point(cx+rx,cy);
    for(let i=1;i<=n;i++){
      const a=i*2*Math.PI/n,next=point(cx+rx*Math.cos(a),cy+ry*Math.sin(a));segment(last,next);last=next;
    }
    return;
  }
  if (!el.getTotalLength) { space.add(rect); return; }
  const len=el.getTotalLength(), n=Math.min(512,Math.max(1,Math.ceil(len*scale/4)));
  let last=m.transformPoint(el.getPointAtLength(0));
  for(let i=1;i<=n;i++){const next=m.transformPoint(el.getPointAtLength(len*i/n));segment(last,next);last=next;}
}

export function describeBoardLabel(node, nodes, text) {
  const name=id=>nodes.get(id)?.label || id;
  const side=id=>{const n=nodes.get(id);return n?.type==='segment'?n.parents.map(name).join(''):name(id);};
  if(node.type==='angle')return '∠'+node.parents.map(name).join('')+'　'+text;
  if(node.type==='length')return side(node.parents[0])+'　'+text;
  if(node.type==='ratio')return node.parents.map(side).join(' / ')+'　'+text;
  return text+'（'+node.id+'）';
}

// Measure the actual font and the visible SVG after the current replay frame.
// Keep authored coordinates intact for picking, dragging, serialization and replay.
export function layoutBoardLabels(scene) {
  const surface=scene.surface, root=surface.getScreenCTM();
  if(!root||!surface.clientWidth||!surface.clientHeight)return;
  const inverse=DOMMatrix.fromMatrix(root).inverse(), space=new LabelSpace(surface.clientWidth,surface.clientHeight);
  const size = space.width+'x'+space.height;
  if(scene.labelSize!==size){scene.labelPlacements=new Map();scene.labelSize=size;}
  const placements=scene.labelPlacements ??= new Map();
  const labels=[], overflow=[];
  const matrices=new Map(), visibleCache=new Map();
  const matrix=el=>{
    if(!matrices.has(el))matrices.set(el,inverse.multiply(el.getScreenCTM()));
    return matrices.get(el);
  };
  const visible=el=>{
    if(el===surface)return true;
    if(visibleCache.has(el))return visibleCache.get(el);
    const s=getComputedStyle(el);
    const yes=s.display!=='none' && s.visibility!=='hidden' && Number(s.opacity)>0 && visible(el.parentElement);
    visibleCache.set(el,yes);return yes;
  };
  for(const group of surface.querySelectorAll('[data-object]')){
    if(!visible(group))continue;
    const node=scene.labelNodes.get(group.dataset.object);
    if(!node) {
      if(group.localName==='text'||group.writing||group.querySelector('.diagram-paper'))space.add(bounds(group,matrix(group),2));
      else for(const el of group.matches('.board-stroke')?[group]:group.querySelectorAll('.diagram-ink,.diagram-label'))
        if(visible(el))addOutline(space,el,matrix(el));
      continue;
    }
    for(const el of group.querySelectorAll('text,circle,line,ellipse,polyline,path')){
      if(el.matches('.hit,.diagram-selection,.board-selected-path')||!visible(el.parentElement))continue;
      if(el.hasAttribute('data-label-ax')){
        if(!el.textContent || !visible(el.parentElement))continue;
        const parent=matrix(el.parentElement), rect=bounds(el,parent);
        const anchor=parent.transformPoint({x:Number(el.dataset.labelAx),y:Number(el.dataset.labelAy)});
        labels.push({id:node.id,node,el,parent,ax:anchor.x,ay:anchor.y,x:rect.x,y:rect.y,w:rect.r-rect.x,h:rect.b-rect.y,
          pad:Math.max(3,(parseFloat(getComputedStyle(el).strokeWidth)||0)/2+2),measure:el.classList.contains('board-annotation')});
      } else if(visible(el))addOutline(space,el,matrix(el));
    }
  }
  let leaders=scene.labelLeaders;
  if(!leaders||leaders.parentNode!==surface){
    leaders=scene.labelLeaders=svg('g',{class:'board-label-leaders','aria-hidden':'true'});
    surface.prepend(leaders);
  }
  const fragment=document.createDocumentFragment();
  labels.sort((a,b)=>Number(a.measure)-Number(b.measure));
  for(const item of labels){
    const {id,el,parent,ax,ay,node}=item;
    if(ax < -1 || ay < -1 || ax > space.width+1 || ay > space.height+1){
      el.setAttribute('data-label-outside','');continue;
    }
    el.removeAttribute('data-label-outside');
    const found=space.place(item,placements.get(id));
    el.toggleAttribute('data-label-in-key',!found);
    if(!found){
      overflow.push({id,description:describeBoardLabel(node,scene.labelNodes,el.textContent)});
      placements.delete(id);continue;
    }
    placements.set(id,{dx:found.dx,dy:found.dy});
    const inv=parent.inverse();
    const delta=inv.transformPoint({x:found.dx,y:found.dy}),zero=inv.transformPoint({x:0,y:0});
    if(found.dx||found.dy)el.setAttribute('transform','translate('+(delta.x-zero.x)+' '+(delta.y-zero.y)+')');
    else el.removeAttribute('transform');
    if(found.leader){
      const leader=svg('line',{x1:ax,y1:ay,x2:found.end.x,y2:found.end.y,'data-label-for':id});
      if(node.color)leader.style.stroke=node.color;
      fragment.append(leader);
    }
  }
  leaders.replaceChildren(fragment);
  const signature=JSON.stringify(overflow);
  if(scene.labelKeySignature!==signature||!scene.labelKey?.isConnected&&overflow.length){
    scene.labelKeySignature=signature;
    if(overflow.length){
      if(!scene.labelKey){
        scene.labelKey=document.createElement('ul');scene.labelKey.className='board-label-key';
        scene.labelKey.setAttribute('aria-label','图边标注');
      }
      (surface.closest('.board-stage')??surface).after(scene.labelKey);
      scene.labelKey.replaceChildren(...overflow.map(({id,description})=>{
        const li=document.createElement('li');li.textContent=description;li.dataset.labelFor=id;li.tabIndex=0;
        const focus=on=>surface.querySelector('[data-object="'+id+'"]')?.classList.toggle('board-key-focus',on);
        li.onfocus=li.onpointerenter=()=>focus(true); li.onblur=li.onpointerleave=()=>focus(false);
        return li;
      }));
    }else scene.labelKey?.remove();
  }
}
