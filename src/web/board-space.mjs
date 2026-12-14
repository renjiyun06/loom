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

export function createBoardSpace({api,chatPath}) {
  const canvas=$('Canvas'),world=$('World'),search=$('Search');
  const gridStep=parseFloat(getComputedStyle(canvas).getPropertyValue('--business-grid-step'));
  // A panel may need more room than its thumbnail. Remember that offset only
  // in this tab, keeping the user's cross-visit layout in localStorage.
  const openKey=storageKey+':open';
  let opened=new Map();
  try { opened=new Map(JSON.parse(sessionStorage.getItem(openKey) ?? '[]')); } catch {}
  let camera, positions={}, undo, filter='', beforeFilter, generation=0;
  const cards=new Map(), pointers=new Map();
  const waiting=new Set();
  let gesture, loading=0, loaded=false, route, requested, front, level=0;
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
    const pitch=gridStep*k*2**Math.ceil(Math.log2(.75/k));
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
      place(tile,filter ? tile.filtered ?? grid(count) : opened.get(key) ?? positions[key]);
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
    const w=Math.max(...shown.map(t=>t.point[0]+t.offsetWidth))-x;
    const h=Math.max(...shown.map(t=>t.point[1]+t.offsetHeight))-y;
    const k=constrain(Math.min(1.4,(canvas.clientWidth-48)/w,(canvas.clientHeight-104)/h));
    camera={k,x:(canvas.clientWidth-w*k)/2-x*k,y:(canvas.clientHeight-64-h*k)/2-y*k};
    paint(); remember();
  }
  function arrange() {
    undo={positions,camera:{...camera},opened:new Map(opened)};
    positions={};
    // A row must clear the tallest open board, without closing any editors.
    let x=0,y=0,row=0,extent=0;
    for (const [key,tile] of cards) {
      if (opened.has(key)) opened.set(key,null);
      const w=tile.offsetWidth,h=tile.offsetHeight;
      if (x && x+w>canvas.clientWidth-2*gap) { x=0;y+=row+gap;row=0; }
      positions[key]=[x,y];
      extent=Math.max(extent,x+w);
      x+=w+gap;
      row=Math.max(row,h);
    }
    camera=origin();
    if (opened.size) camera.x=(canvas.clientWidth-extent*camera.k)/2;
    layout(); remember(); rememberOpen();
  }
  $('Arrange').onclick=arrange;
  $('Undo').onclick=()=>{
    if (!undo) return;
    ({camera,positions,opened}=undo);
    undo=null;
    layout(); remember(); rememberOpen();
  };
  $('Fit').onclick=fit;
  $('In').onclick=()=>{zoom(camera.k*1.22);remember();};
  $('Out').onclick=()=>{zoom(camera.k/1.22);remember();};
  $('Zoom').onclick=()=>{camera=origin();paint();remember();};
  search.oninput=()=>{
    const query=search.value.trim().toLowerCase();
    if (query===filter) return;
    for (const tile of cards.values()) tile.filtered=null;
    if (!filter && query) beforeFilter={...camera};
    camera=query ? origin() : beforeFilter ?? camera;
    filter=query;
    if (loaded) layout();
  };
  function find(open) {
    $('Find').hidden=!open;
    $('FindToggle').setAttribute('aria-expanded',String(open));
    if (open) search.focus();
    else {
      search.value='';
      search.oninput();
      $('FindToggle').focus({preventScroll:true});
    }
  }
  $('FindToggle').onclick=()=>find($('Find').hidden);
  search.onkeydown=e=>{if (e.key==='Escape') { e.preventDefault();find(false); }};
  function drain() {
    while (waiting.size && loading<4) {
      const tile=waiting.values().next().value;
      waiting.delete(tile);
      if (tile.hidden || tile.editor || !tile.isConnected || tile.previewing || tile.drawn===tile.data.revision) continue;
      const data=tile.data;
      loading++; tile.previewing=true;
      api(pathOf(data)).then(result=>{
        if (!tile.isConnected || tile.hidden || tile.editor || tile.data.revision!==data.revision) return;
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
  function raise(tile) {
    if (tile===front) return;
    front?.removeAttribute('data-front');
    front=tile;
    tile?.toggleAttribute('data-front',true);
    if (tile) tile.style.zIndex=String(++level);
  }
  function rememberOpen() {
    try { sessionStorage.setItem(openKey,JSON.stringify([...opened])); } catch {}
  }
  function sizeTile(tile,open) {
    tile.toggleAttribute('data-open',open);
    tile.cover.hidden=open;
    tile.style.width=open ? '' : width+'px';
    tile.style.height=open ? '' : height+'px';
  }
  function detach(tile) {
    tile.editor?.close();
    tile.editor=null;
    tile.panel?.remove();
    tile.panel=null;
    sizeTile(tile,false);
  }
  function collapse(tile) {
    const key=keyOf(tile.data);
    detach(tile);
    opened.delete(key);
    rememberOpen();
    undo=null;
    if (route==='#boards/'+key) {
      route='#boards';
      history.replaceState(history.state,'',route);
    }
    layout();
    tile.cover.focus({preventScroll:true});
    void reload();
  }
  // Grow from the existing thumbnail. Only the opened card moves to stay
  // inside the viewport. Its saved position changes on an explicit drag.
  function reveal(tile) {
    const [x,y]=tile.point;
    const at={x:camera.x+x*camera.k,y:camera.y+y*camera.k};
    if (camera.k<.8 || camera.k>1) zoom(1,at);
    const k=camera.k;
    const dock=$('Find').hidden ? $('FindToggle').closest('.bs-toolbar') : $('Find');
    const bottom=dock.getBoundingClientRect().top-canvas.getBoundingClientRect().top;
    const left=Math.max(8,Math.min(at.x,canvas.clientWidth-tile.offsetWidth*k-8));
    const top=Math.max(8,Math.min(at.y,bottom-tile.offsetHeight*k-8));
    const point=[(left-camera.x)/k,(top-camera.y)/k];
    if (filter) tile.filtered=point;
    else opened.set(keyOf(tile.data),point);
    place(tile,point);
    raise(tile);
  }
  function expand(tile,bringIntoView) {
    if (!tile.editor) {
      sizeTile(tile,true);
      tile.panel=$('Panel').content.firstElementChild.cloneNode(true);
      tile.append(tile.panel);
      tile.panel.querySelector('.bs-collapse').onclick=()=>collapse(tile);
      tile.editor=editBoard(tile.data,api,chatPath,tile.panel);
      if (!opened.has(keyOf(tile.data))) opened.set(keyOf(tile.data),null);
      undo=null;
    }
    if (bringIntoView) { reveal(tile); rememberOpen(); remember(); }
    else raise(tile);
    paint();
  }
  function makeCard(data) {
    const tile=document.createElement('article');
    tile.className='bs-tile';
    tile.cover=document.createElement('a');
    tile.cover.className='bs-cover';
    tile.cover.href='#boards/'+keyOf(data);
    tile.cover.draggable=false;
    sizeTile(tile,false);
    tile.preview=document.createElement('loom-board-preview');
    tile.preview.setAttribute('aria-hidden','true');
    tile.caption=document.createElement('strong');
    tile.caption.className='bs-title';
    tile.tag=document.createElement('small');
    tile.tag.className='bs-status';
    const heading=document.createElement('div');
    heading.className='bs-heading';
    heading.append(tile.caption,tile.tag);
    tile.cover.append(heading,tile.preview);
    tile.append(tile.cover);
    tile.cover.onclick=e=>{
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (suppressClick && e.detail) return;
      expand(tile,true);
      if (!e.detail) tile.panel.querySelector('.bs-collapse').focus({preventScroll:true});
    };
    tile.addEventListener('focusin',event=>{
      if (!event.target.matches(':focus-visible') || !tile.point || gesture) return;
      raise(tile);
      const box=canvas.getBoundingClientRect(), rect=tile.getBoundingClientRect();
      if (rect.left<box.left || rect.right>box.right || rect.top<box.top || rect.bottom>box.bottom-58) {
        camera.x=canvas.clientWidth/2-(tile.point[0]+tile.offsetWidth/2)*camera.k;
        camera.y=(canvas.clientHeight-58)/2-(tile.point[1]+tile.offsetHeight/2)*camera.k;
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
      tile.caption.textContent=tile.cover.title=data.title;
      tile.tag.textContent=active(data.state)?'处理中':data.state==='failed'?'提交未完成':data.draft?'草稿':'';
      tile.tag.dataset.state=data.state;
      tile.tag.hidden=!tile.tag.textContent;
      ordered.push([key,tile]);
      if (tile.visible && tile.drawn!==data.revision) waiting.add(tile);
    }
    const next=new Map(ordered);
    for (const [key,tile] of cards) if (!next.has(key)) {
      observer.unobserve(tile); detach(tile); opened.delete(key); tile.remove(); delete positions[key];
    }
    cards.clear();
    for (const [key,tile] of ordered) {
      cards.set(key,tile);
      if (!tile.isConnected) { world.append(tile); observer.observe(tile); }
    }
    if (fresh && known.length && !filter && !opened.size) camera={...origin(),y:24-top*origin().k};
    loaded=true;
    layout();
    for (const key of opened.keys()) {
      const tile=cards.get(key);
      if (!tile) opened.delete(key);
      else if (!tile.editor && !tile.hidden) expand(tile,false);
    }
    if (requested) {
      const tile=cards.get(requested);
      if (tile) {
        const r=tile.getBoundingClientRect(),bounds=canvas.getBoundingClientRect();
        if (r.right<=bounds.left || r.left>=bounds.right || r.bottom<=bounds.top || r.top>=bounds.bottom) {
          camera.x=16-tile.point[0]*camera.k;
          camera.y=24-tile.point[1]*camera.k;
        }
        expand(tile,true);
      }
      else notice('找不到这块画板。');
      requested=null;
    }
    remember();drain();
  }
  async function reload() {
    const serial=++generation;
    try {
      const response=await api('board-space');
      if (serial===generation && !gesture) populate(response.boards);
    } catch (e) { if (serial===generation) notice(e.message); }
  }
  function show(hash) {
    if (route===hash) return;
    route=hash;
    if (!camera) restore();
    if (loaded) layout(); else notice('正在读取画板…');
    requested=/^#boards\/([\w.-]+\/[a-f0-9]{24})$/.exec(hash)?.[1];
    if (requested && filter) find(false);
    void reload();
  }
  function hide() {
    route=null;
    generation++;
    pointers.clear(); gesture=null;
    for (const tile of cards.values()) if (tile.editor) detach(tile);
    raise(null);
    delete canvas.dataset.drag;
    waiting.clear();
  }
  const local=e=>{
    const r=canvas.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  };
  let suppressClick=false;
  canvas.addEventListener('wheel',e=>{
    if (e.defaultPrevented || e.target.closest('.bs-panel')) return;
    e.preventDefault();
    if (!camera || gesture) return;
    zoom(camera.k*Math.exp(-Math.sign(e.deltaY)*.12),local(e));remember();
  },{passive:false});
  // The editor can redraw and detach the original SVG target on pointerdown.
  // Decide who owns this gesture before that happens, leaving its capture intact.
  canvas.addEventListener('pointerdown',e=>{
    if (!camera || e.button!==0 || pointers.size>=2) return;
    const tile=e.target.closest('.bs-tile');
    if (tile) raise(tile);
    if (tile?.editor && (!e.target.closest('.bs-handle') || e.target.closest('button'))) return;
    const point=local(e);
    pointers.set(e.pointerId,point);
    suppressClick=pointers.size>1;
    if (pointers.size===1) {
      gesture={start:point,tile,point:tile?.point};
    } else gesture={pinch:true};
    (tile?.editor ? tile.panel : tile?.cover ?? canvas).setPointerCapture(e.pointerId);
  },true);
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
      if (filter) tile.filtered=pos;
      else {
        if (tile.editor) opened.set(keyOf(tile.data),null);
        positions[keyOf(tile.data)]=pos;
      }
      place(tile,pos);
      undo=null; $('Undo').hidden=true;
    } else {
      camera.x+=point.x-last.x;
      camera.y+=point.y-last.y;
      paint();
    }
  };
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{
    if (!pointers.delete(e.pointerId)) return;
    if (!pointers.size) {
      if (gesture?.dragging && gesture.tile?.editor) rememberOpen();
      gesture=null; delete canvas.dataset.drag;remember();
    }
  };
  canvas.onkeydown=e=>{
    if (!e.target.matches('#bsCanvas,.bs-cover') || e.ctrlKey || e.metaKey || e.altKey) return;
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
  function refresh() {
    if (!route || document.hidden) return;
    for (const tile of cards.values()) tile.editor?.poll();
    void reload();
  }
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(()=>{if (route && !document.hidden) void reload();},30000);
  return {show,hide};
}

function editBoard({chat,id,title},api,chatPath,panel) {
  const field=name=>panel.querySelector('.bs-'+name);
  const path=pathOf({chat,id}), question=field('question'), submit=field('submit'), discard=field('discard');
  const heading=field('title'), status=field('status'), message=field('message');
  function notice(text='') {
    message.textContent=text;
    message.hidden=!text;
  }
  const viewer=document.createElement('loom-chat-board');
  const draftKey='loom:question:'+path;
  let closed=false, submitting=false, polling=false, state=null, editor;
  heading.textContent=heading.title=title;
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
    if (result.document) heading.textContent=heading.title=result.document.title;
    status.dataset.state=result.state;
    if (result.state==='failed' && !question.value && result.question) question.value=result.question;
    if (first || returned || result.state==='idle') notice();
    const locked=active(result.state) || submitting;
    viewer.inert=locked || result.stale;
    question.disabled=submit.disabled=locked || result.stale;
    discard.hidden=locked || !result.stale;
    status.textContent=locked ? '等待会话交回…' : result.stale ? '原板已更新' :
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
        if (!submit.disabled && state.state==='idle' && state.draft) status.textContent='草稿已保存';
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
  field('editor').replaceChildren(viewer);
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
