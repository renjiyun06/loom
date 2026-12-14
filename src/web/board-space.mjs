import {BoardScene} from './board-scene.mjs';
import {mountBoardEditor} from './chat-board.mjs';

const $ = id => document.getElementById('bs'+id);
const keyOf = b => b.chat+'/'+b.id;
const pathOf = b => 'board-space/'+keyOf(b);
const active = state => state==='queued' || state==='running';
const storageKey = 'loom:board-space:1';
const post = body => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const width = 284, height = 208, gap = 28;
const stepX = width+gap, stepY = height+gap;
const constrain = k => Math.min(2.5,Math.max(.001,k));
const size = (a,b) => Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
const middle = (a,b) => ({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

function notice(message='') {
  $('Notice').textContent=message;
  $('Notice').hidden=!message;
}

// Thumbnails never mount editing listeners, play recordings or start a 3D renderer.
class BoardPreview extends BoardScene {
  display(doc) {
    if (doc.spatial && doc.spatialPoster) {
      const image=document.createElement('img');
      image.src=doc.spatialPoster;
      image.alt='';
      this.replaceChildren(image);
    } else if (!doc.marks.length && !doc.geometry.nodes.length) {
      this.textContent=doc.spatial ? '三维画板' : '空白画板';
    } else {
      this.surface=document.createElementNS('http://www.w3.org/2000/svg','svg');
      this.replaceChildren(this.surface);
      this.fitDocument(doc);
      this.renderDocument(doc);
      if (this.fitAnnotationWidth()) this.renderDocument(doc);
    }
  }
}
customElements.define('loom-board-preview',BoardPreview);

function gallery(api) {
  const canvas=$('Canvas'),world=$('World'),search=$('Search');
  let camera, positions={}, undo, filter='', beforeFilter, generation=0;
  const cards=new Map(), pointers=new Map();
  const waiting=new Set();
  let gesture, loading=0, loaded=false;
  const columns=()=>Math.max(1,Math.floor((canvas.clientWidth-gap)/stepX));
  const grid=i=>[i%columns()*stepX,Math.floor(i/columns())*stepY];
  const origin=()=>{
    const k=Math.max(.35,Math.min(1,(canvas.clientWidth-32)/width));
    return {x:Math.round((canvas.clientWidth-(columns()*stepX-gap)*k)/2),y:24,k};
  };
  function remember() {
    if (!camera || filter) return;
    try {localStorage.setItem(storageKey,JSON.stringify({positions,camera}));} catch { /* Private browsing. */ }
  }
  function restore() {
    try {
      const saved=JSON.parse(localStorage.getItem(storageKey));
      if (saved?.positions && [saved.camera.x,saved.camera.y,saved.camera.k].every(Number.isFinite)) {
        camera={...saved.camera,k:constrain(saved.camera.k)};
        positions=saved.positions;
      }
    } catch { /* Use the initial grid. */ }
    camera??=origin();
  }
  function paint() {
    const {x,y,k}=camera;
    world.style.transform='translate('+x+'px,'+y+'px) scale('+k+')';
    const pitch=24*k*2**Math.ceil(Math.log2(.65/k));
    canvas.style.backgroundSize=pitch+'px '+pitch+'px';
    canvas.style.backgroundPosition=(x-pitch/2)+'px '+(y-pitch/2)+'px';
    $('Zoom').textContent=(k<.01 ? '<1' : Math.round(k*100))+'%';
    $('Undo').hidden=!undo || !!filter;
    $('Arrange').disabled=!!filter || !cards.size;
  }
  function place(tile, point) {
    tile.point=point;
    tile.style.transform='translate('+point[0]+'px,'+point[1]+'px)';
  }
  function layout() {
    let count=0;
    for (const [key,tile] of cards) {
      tile.hidden=!!filter && !tile.data.title.toLowerCase().includes(filter);
      if (tile.hidden) continue;
      place(tile,filter ? grid(count) : positions[key]);
      count++;
    }
    $('Count').textContent=filter ? count+' / '+cards.size : String(count);
    notice(count ? '' : filter ? '没有找到匹配的画板' : '还没有画板。可以在会话里说「我们去画板上讨论」。');
    paint();
  }
  function zoom(scale,at={x:canvas.clientWidth/2,y:canvas.clientHeight/2},from=at) {
    const k=constrain(scale);
    camera={k,x:at.x-(from.x-camera.x)*k/camera.k,y:at.y-(from.y-camera.y)*k/camera.k};
    paint();
  }
  function fit() {
    const shown=[...cards.values()].filter(tile=>!tile.hidden);
    if (!shown.length) return;
    const xs=shown.map(tile=>tile.point[0]),ys=shown.map(tile=>tile.point[1]);
    const x=Math.min(...xs), y=Math.min(...ys);
    const w=Math.max(...xs)-x+width, h=Math.max(...ys)-y+height;
    const k=constrain(Math.min(1.4,(canvas.clientWidth-48)/w,(canvas.clientHeight-104)/h));
    camera={k,x:(canvas.clientWidth-w*k)/2-x*k,y:(canvas.clientHeight-64-h*k)/2-y*k};
    paint(); remember();
  }
  function arrange() {
    undo={positions,camera:{...camera}};
    positions=Object.fromEntries([...cards.keys()].map((key,i)=>[key,grid(i)]));
    camera=origin();
    layout(); remember();
  }
  $('Arrange').onclick=arrange;
  $('Undo').onclick=()=>{
    if (!undo) return;
    ({camera,positions}=undo);
    undo=null;
    layout(); remember();
  };
  $('Fit').onclick=fit;
  $('In').onclick=()=>{zoom(camera.k*1.22);remember();};
  $('Out').onclick=()=>{zoom(camera.k/1.22);remember();};
  $('Zoom').onclick=()=>{camera=origin();paint();remember();};
  search.oninput=()=>{
    const query=search.value.trim().toLowerCase();
    if (!filter && query) beforeFilter={...camera};
    camera=query ? origin() : beforeFilter ?? camera;
    filter=query;
    if (loaded) layout();
  };
  function drain() {
    while (waiting.size && loading<4) {
      const tile=waiting.values().next().value;
      waiting.delete(tile);
      if (tile.hidden || !tile.isConnected || tile.previewing || tile.drawn===tile.data.revision) continue;
      const data=tile.data;
      loading++; tile.previewing=true;
      api(pathOf(data)).then(result=>{
        if (!tile.isConnected || tile.hidden || tile.data.revision!==data.revision) return;
        tile.preview.display(result.document);
        tile.drawn=data.revision;
      }).catch(()=>{tile.preview.textContent='预览暂不可用';}).finally(()=>{
        loading--; tile.previewing=false;
        if (tile.data.revision!==data.revision && tile.visible) waiting.add(tile);
        drain();
      });
    }
  }
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const tile=entry.target;
      tile.visible=entry.isIntersecting;
      if (tile.visible) waiting.add(tile); else waiting.delete(tile);
    }
    drain();
  },{root:canvas,rootMargin:'120px'});
  function makeCard(data) {
    const tile=document.createElement('a');
    tile.href='#boards/'+keyOf(data);
    tile.draggable=false;
    tile.className='bs-tile';
    tile.style.width=width+'px'; tile.style.height=height+'px';
    tile.preview=document.createElement('loom-board-preview');
    tile.preview.setAttribute('aria-hidden','true');
    tile.caption=document.createElement('strong');
    tile.tag=document.createElement('small');
    tile.append(tile.preview,tile.caption,tile.tag);
    tile.addEventListener('focus',event=>{
      if (!tile.matches(':focus-visible') || !tile.point || gesture) return;
      const box=canvas.getBoundingClientRect(), rect=event.currentTarget.getBoundingClientRect();
      if (rect.left<box.left || rect.right>box.right || rect.top<box.top || rect.bottom>box.bottom-58) {
        camera.x=canvas.clientWidth/2-(tile.point[0]+width/2)*camera.k;
        camera.y=canvas.clientHeight/2-(tile.point[1]+height/2)*camera.k;
        paint();
      }
    });
    return tile;
  }
  function populate(boards) {
    const ordered=[], known=boards.filter(b=>positions[keyOf(b)]), fresh=boards.length-known.length;
    if (fresh) undo=null;
    const top=known.length ? Math.min(...known.map(b=>positions[keyOf(b)][1]))-Math.ceil(fresh/columns())*stepY : 0;
    let added=0;
    for (const data of boards) {
      const key=keyOf(data);
      if (!positions[key]) {
        const [x,y]=grid(added++);
        positions[key]=[x,y+top];
      }
      const tile=cards.get(key) ?? makeCard(data);
      tile.data=data;
      tile.caption.textContent=tile.title=data.title;
      tile.tag.textContent=active(data.state)?'处理中':data.state==='failed'?'提交未完成':data.draft?'草稿':'';
      tile.tag.hidden=!tile.tag.textContent;
      ordered.push([key,tile]);
      if (tile.visible && tile.drawn!==data.revision) waiting.add(tile);
    }
    const next=new Map(ordered);
    for (const [key,tile] of cards) if (!next.has(key)) {
      observer.unobserve(tile); tile.remove(); delete positions[key];
    }
    cards.clear();
    for (const [key,tile] of ordered) {
      cards.set(key,tile);
      if (!tile.isConnected) { world.append(tile); observer.observe(tile); }
    }
    if (fresh && known.length && !filter) camera={...origin(),y:24-top*origin().k};
    loaded=true;
    layout();remember();drain();
  }
  async function show() {
    const serial=++generation;
    if (!camera) restore();
    if (loaded) layout(); else notice('正在读取画板…');
    try {
      const response=await api('board-space');
      if (serial===generation && !gesture) populate(response.boards);
    } catch (e) { if (serial===generation) notice(e.message); }
  }
  function hide() {
    generation++;
    pointers.clear(); gesture=null;
    delete canvas.dataset.drag;
    waiting.clear();
  }
  const local=e=>{
    const r=canvas.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  };
  let suppressClick=false;
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();
    if (!camera || gesture) return;
    zoom(camera.k*Math.exp(-Math.sign(e.deltaY)*.12),local(e));remember();
  },{passive:false});
  canvas.onpointerdown=e=>{
    if (!camera || e.button!==0 || pointers.size>=2) return;
    const point=local(e);
    pointers.set(e.pointerId,point);
    suppressClick=pointers.size>1;
    const tile=e.target.closest('.bs-tile');
    if (pointers.size===1) {
      gesture={start:point,tile:filter ? null : tile};
      if (tile) {
        tile.style.zIndex=String(++level);
        gesture.point=tile.point;
      }
    } else gesture={pinch:true};
    (tile ?? canvas).setPointerCapture(e.pointerId);
  };
  let level=0;
  canvas.onpointermove=e=>{
    if (!pointers.has(e.pointerId)) return;
    const point=local(e),previous=pointers.get(e.pointerId);
    const pair=[...pointers.values()];
    pointers.set(e.pointerId,point);
    if (pointers.size===2) {
      const current=[...pointers.values()];
      zoom(camera.k*size(...current)/size(...pair),middle(...current),middle(...pair));
      return;
    }
    if (gesture.pinch) return;
    const {start,tile}=gesture;
    if (!gesture.dragging && size(start,point)<5) return;
    suppressClick=true;
    const last=gesture.dragging ? previous : start;
    gesture.dragging=true;
    canvas.dataset.drag='true';
    if (tile) {
      const pos=[gesture.point[0]+(point.x-start.x)/camera.k,gesture.point[1]+(point.y-start.y)/camera.k];
      positions[keyOf(tile.data)]=pos;
      place(tile,pos);
      undo=null; $('Undo').hidden=true;
    } else {
      camera.x+=point.x-last.x;
      camera.y+=point.y-last.y;
      paint();
    }
  };
  canvas.onclick=e=>{if (suppressClick && e.detail) e.preventDefault();};
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{
    if (!pointers.delete(e.pointerId)) return;
    if (!pointers.size) {
      gesture=null; delete canvas.dataset.drag;remember();
    }
  };
  canvas.onkeydown=e=>{
    if (e.key==='+' || e.key==='=') $('In').click();
    else if (e.key==='-') $('Out').click();
    else if (e.key==='0') fit();
    else {
      const delta=({ArrowLeft:[84,0],ArrowRight:[-84,0],ArrowDown:[0,-84],ArrowUp:[0,84]})[e.key];
      if (!delta || !camera) return;
      camera.x+=delta[0];camera.y+=delta[1];paint();remember();
    }
    e.preventDefault();
  };
  return {show,hide};
}

function editBoard({chat,id},api,chatPath) {
  const path=pathOf({chat,id}), question=$('Question'), submit=$('Submit'), discard=$('Discard');
  const viewer=document.createElement('loom-chat-board');
  const draftKey='loom:question:'+path;
  let closed=false, submitting=false, polling=false, state=null, editor;
  $('Title').textContent='正在打开画板…';
  $('Status').textContent='';
  submit.disabled=question.disabled=true;
  discard.hidden=true;
  question.value=sessionStorage.getItem(draftKey) ?? '';
  question.oninput=()=>{
    if (!state?.stale) notice();
    if (question.value) sessionStorage.setItem(draftKey,question.value);
    else sessionStorage.removeItem(draftKey);
  };
  function update(result) {
    if (closed || (state && result.revision<state.revision)) return;
    const returned=active(state?.state) && result.state==='idle';
    const first=!state;
    state=result;
    if (result.document) $('Title').textContent=result.document.title;
    if (result.state==='failed' && !question.value && result.question) question.value=result.question;
    if (first || returned || result.state==='idle') notice();
    const locked=active(result.state) || submitting;
    viewer.inert=locked || result.stale;
    question.disabled=submit.disabled=locked || result.stale;
    discard.hidden=locked || !result.stale;
    $('Status').textContent=locked ? '等待会话交回…' : result.stale ? '原板已更新' :
      result.state==='failed' ? '未完成，可重试' : result.draft ? '草稿已保存' : returned ? '会话已交回' : '';
    if (result.stale && !locked) notice('另一处修改了原画板。当前保留你的草稿，载入原板会放弃这份草稿。');
    else if (result.state==='failed') notice('本次提交没有完成，内容仍在。可以继续编辑后重试。');
    if (returned) {
      editor.resetSelection();
      viewer.fitted=false;
    }
  }
  async function send(url,options) {
    if (url.includes('?replay=')) return api(url,options);
    const result=await api(path,options);
    update(result);
    return result;
  }
  async function poll() {
    if (closed || polling || submitting || document.hidden) return;
    polling=true;
    try {
      const result=await api(path+'/status');
      if (closed || submitting) return;
      if (!state || result.revision!==state.revision) {
        await editor.refresh();
      } else if (result.state!==state.state) update(result);
    } catch (e) { if (!closed) notice('同步暂时中断，正在重试。'); }
    finally {polling=false;}
  }
  submit.onclick=async()=>{
    if (submitting || !state || active(state.state)) return;
    submitting=true;
    submit.disabled=true;
    question.disabled=true;
    notice();
    try {
      const selection=await editor.prepare();
      if (closed) return;
      const text=question.value.trim();
      if (!text && !selection.selectedIds.length && !state.draft) throw new Error('请先修改画板、选择对象或写下问题。');
      viewer.inert=true;
      const result=await api(path+'/submit',post({...selection,question:text}));
      sessionStorage.removeItem(draftKey);
      if (closed) return;
      question.value='';
      update(result);
    } catch (e) {
      if (!closed) notice(e.message);
    } finally {
      submitting=false;
      if (!closed) {
        viewer.inert=active(state.state) || state.stale;
        submit.disabled=question.disabled=active(state.state) || state.stale;
        if (!submit.disabled && state.state==='idle' && state.draft) $('Status').textContent='草稿已保存';
        void poll();
      }
    }
  };
  discard.onclick=async()=>{
    if (!state?.stale || !confirm('放弃这份草稿，载入原画板的最新内容？')) return;
    try {
      await api(path+'/discard',post({baseRevision:state.revision}));
      if (!closed) { notice(); await editor.refresh(); }
    } catch (e) { if (!closed) notice(e.message); }
  };
  $('Editor').replaceChildren(viewer);
  editor=mountBoardEditor(viewer,chat,id,send,chatPath('boards',chat));
  const timer=setInterval(()=>{if (active(state?.state)) void poll();},2000);
  return {poll,close(){
    closed=true;
    clearInterval(timer);
    editor.close();
    question.value='';
    question.oninput=submit.onclick=discard.onclick=null;
  }};
}

export function createBoardSpace({api,chatPath}) {
  const space=document.getElementById('boardSpace'), overview=gallery(api);
  let route, editor;
  function hide() {
    route=null;
    overview.hide();
    editor?.close();
    editor=null;
  }
  function show(hash) {
    if (route===hash) return;
    hide();
    route=hash;
    const match=/^#boards\/([\w.-]+)\/([a-f0-9]{24})$/.exec(hash);
    const back=$('Back');
    space.toggleAttribute('data-editing',!!match);
    notice();
    back.href=match ? '#boards' : '#chat';
    back.title=match ? '返回我的画板' : '返回会话';
    back.setAttribute('aria-label',back.title);
    if (match) editor=editBoard({chat:match[1],id:match[2]},api,chatPath);
    else {
      $('Title').textContent='我的画板';
      $('Status').textContent='';
      void overview.show();
    }
  }
  function refresh() {
    if (!route || document.hidden) return;
    if (editor) void editor.poll();
    else void overview.show();
  }
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(()=>{if (route && !editor) refresh();},30000);
  return {show,hide};
}
