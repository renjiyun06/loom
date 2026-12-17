import {BoardScene} from './board-scene.mjs';
import {mountBoardEditor, syncZoomLock} from './chat-board.mjs';
import {boardDictation} from './board-dictation.mjs';
import {boardCardSize} from './board-web.mjs';
import {BoardImages} from './board-images.mjs';
import {dialogTurns} from './board-region-samples.mjs';

const $ = id => document.getElementById('bs'+id);
const keyOf = b => b.session+'/'+b.id;
const pathOf = b => 'board-space/'+keyOf(b);
const active = state => state==='queued' || state==='running';
const storageKey = 'loom:board-space:2';
const post = body => ({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const {width, height} = boardCardSize, gap = 28;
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
  // Keep stills only on this card and only while the same region is present.
  posters=new Map();
  capture(regions) {
    for (const item of regions?.items.values() ?? []) {
      if (item.poster) this.posters.set(item.id,{html:item.region.html,three:item.region.three,src:item.poster});
    }
  }
  display(doc) {
    this.doc=null;
    for (const [id,poster] of this.posters) {
      const region=doc.marks.find(mark=>mark.id===id)?.region;
      if (!region || region.html!==poster.html || region.three!==poster.three) this.posters.delete(id);
    }
    this.images.retain(doc.marks);
    if (doc.spatial && doc.spatialPoster) {
      const image=document.createElement('img');
      image.src=doc.spatialPoster;
      image.alt='';
      this.replaceChildren(image);
    } else if (!doc.marks.length && !doc.geometry.nodes.length) {
      this.textContent=doc.spatial ? '三维画板' : '';
    } else {
      this.surface=document.createElementNS('http://www.w3.org/2000/svg','svg');
      this.replaceChildren(this.surface);
      this.doc=doc;
      this.refit();
    }
  }
  refit() {
    if (!this.doc || !this.clientWidth || !this.clientHeight) return;
    const scale=Math.min(1,Math.max(.5,this.clientWidth/(width*2)));
    this.surface.style.setProperty('--preview-scale',scale);
    this.fitDocument(this.doc);
    this.renderDocument(this.doc);
  }
}
customElements.define('loom-board-preview',BoardPreview);

// A single outstanding read serves all visible engine panels. An iframe
// never receives these readings, and collapsed previews never subscribe.
function machineFeed({api,onUnauthorized}) {
  const listeners=new Set();
  let request,timer;
  async function read() {
    const controller=request=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),5500);
    let sample=null;
    try { sample=await api('board-space/machine-load',{signal:controller.signal}); }
    catch (error) {
      if (error.status===401) onUnauthorized();
    } finally { clearTimeout(timeout); }
    if (controller!==request) return;
    request=null;
    timer=setTimeout(read,2000);
    for (const render of listeners) render(sample);
  }
  return (frame,render)=>{
    let visible=false;
    function sync() {
      if (visible && !document.hidden) {
        listeners.add(render);
        if (!request && !timer) read();
      } else if (listeners.delete(render)) {
        if (!listeners.size) {
          clearTimeout(timer);
          request?.abort();
          timer=request=null;
        }
        render(undefined);
      }
    }
    const observer=new IntersectionObserver(entries=>{
      visible=entries.at(-1).isIntersecting;
      sync();
    });
    observer.observe(frame);
    document.addEventListener('visibilitychange',sync);
    return ()=>{
      document.removeEventListener('visibilitychange',sync);
      observer.disconnect();
      visible=false;
      sync();
    };
  };
}

export function createBoardSpace(activityClient) {
  const {api}=activityClient;
  const watchActivity=window.LoomSessionActivity.createSummaryFeed(activityClient,6);
  const watchLoad=machineFeed(activityClient);
  const canvas=$('Canvas'),world=$('World'),search=$('Search');
  const maximized=()=>world.querySelector('loom-chat-board[data-maximized]');
  const gridStep=parseFloat(getComputedStyle(canvas).getPropertyValue('--business-grid-step'));
  // A panel may need more room than its thumbnail. Remember that offset only
  // in this tab, keeping the user's cross-visit layout in localStorage.
  const openKey=storageKey+':open';
  let opened=new Map();
  try { opened=new Map(JSON.parse(sessionStorage.getItem(openKey) ?? '[]')); } catch {}
  let camera, zoomLocked=false, positions={}, sizes={}, undo, filter='', beforeFilter, generation=0;
  const cards=new Map(), pointers=new Map();
  const waiting=new Set();
  let gesture, loading=0, loaded=false, route, requested, front, level=0, arranging=false;
  const columns=()=>Math.max(1,Math.floor((canvas.clientWidth-gap)/stepX));
  const grid=(i,cols=columns())=>[i%cols*stepX,Math.floor(i/cols)*stepY];
  const origin=()=>{
    const k=zoomLocked ? camera.k : Math.max(.35,Math.min(1,(canvas.clientWidth-32)/width));
    return {x:Math.round((canvas.clientWidth-(columns()*stepX-gap)*k)/2),y:24,k};
  };
  function remember() {
    if (!camera) return;
    const layout={positions,sizes,camera:filter ? beforeFilter : camera,zoomLocked};
    try {localStorage.setItem(storageKey,JSON.stringify(layout));} catch { /* Private browsing. */ }
  }
  function restore() {
    try {
      const saved=JSON.parse(localStorage.getItem(storageKey));
      if (saved?.positions && [saved.camera.x,saved.camera.y,saved.camera.k].every(Number.isFinite)) {
        camera={...saved.camera,k:constrain(saved.camera.k)};
        zoomLocked=saved.zoomLocked===true;
        positions=saved.positions;
        sizes=saved.sizes ?? {};
      }
    } catch { /* Use the initial grid. */ }
    camera??=origin();
    updateZoomLock();
  }
  function updateZoomLock() {
    syncZoomLock($('ZoomLock'),zoomLocked,[$('Out'),$('Zoom'),$('In'),$('Fit')]);
  }
  function paint() {
    const {x,y,k}=camera;
    world.style.transform='translate('+x+'px,'+y+'px) scale('+k+')';
    const pitch=gridStep*k*2**Math.ceil(Math.log2(.75/k));
    canvas.style.backgroundSize=pitch+'px '+pitch+'px';
    canvas.style.backgroundPosition=(x-pitch/2)+'px '+(y-pitch/2)+'px';
    $('Zoom').textContent=(k<.01 ? '<1' : Math.round(k*100))+'%';
    $('Zoom').setAttribute('aria-label','当前缩放 '+$('Zoom').textContent+(zoomLocked ? '，已锁定' : '，还原缩放'));
    $('Undo').hidden=!undo || !!filter;
    $('Arrange').disabled=arranging || !!filter || !cards.size;
  }
  function place(tile, point) {
    tile.point=point;
    tile.style.transform='translate('+point[0]+'px,'+point[1]+'px)';
  }
  function layout() {
    let count=0;
    const current=maximized();
    for (const [key,tile] of cards) {
      tile.hidden=!!filter && !tile.data.title.toLowerCase().includes(filter);
      if (tile.hidden) {
        // A title change can remove the current board from the search results.
        if (current && tile.contains(current)) current.setMaximized(false);
        continue;
      }
      place(tile,filter ? tile.filtered ?? grid(count) : opened.get(key) ?? positions[key]);
      count++;
    }
    $('Count').textContent=filter ? count+' / '+cards.size : String(count);
    notice(filter && !count ? '没有找到匹配的画板' : '');
    paint();
  }
  function zoom(scale,at={x:canvas.clientWidth/2,y:canvas.clientHeight/2},from=at) {
    const k=zoomLocked ? camera.k : constrain(scale);
    camera={k,x:at.x-(from.x-camera.x)*k/camera.k,y:at.y-(from.y-camera.y)*k/camera.k};
    paint();
  }
  function fit() {
    if (zoomLocked) return;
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
  async function arrange() {
    const start=route;
    arranging=true;
    paint();
    try {
      // Finish drafts before closing any panel, even when it is off screen.
      if (opened.size) {
        await Promise.all([...opened.keys()].map(key=>cards.get(key)?.editor?.beforeArrange()));
        if (route!==start) return;
        await reload();
      }
      if (!route || route!==start || filter || gesture || !cards.size) return;
      if ([...cards.values()].some(tile=>tile.editor?.pendingEdits()))
        return notice('请先完成画板上的操作，再排列。');
      undo={positions,sizes,camera,opened,route,front};
      positions={...positions};
      sizes={...sizes};
      opened=new Map();
      requested=null;
      if (route!=='#boards') {
        route='#boards';
        history.replaceState(history.state,'',route);
      }
      raise(null);
      const cols=columns();
      let i=0;
      for (const [key,tile] of cards) {
        // Reset only the thumbnail. Keep custom editor sizes for next time.
        if (sizes[key]?.panel) sizes[key]={panel:sizes[key].panel};
        else delete sizes[key];
        detach(tile);
        positions[key]=grid(i++,cols);
        if (tile.visible) waiting.add(tile);
      }
      camera=origin();
      layout(); remember(); rememberOpen(); drain();
    } catch (e) { notice(e.message); }
    finally { arranging=false; paint(); }
  }
  $('Arrange').onclick=arrange;
  $('Undo').onclick=()=>{
    if (!undo) return;
    if (zoomLocked) undo.camera.k=camera.k;
    const previous=undo;
    ({camera,positions,sizes,opened}=previous);
    undo=null;
    if (route!==previous.route) {
      route=previous.route;
      history.replaceState(history.state,'',route);
    }
    for (const [key,tile] of cards) if (!opened.has(key)) sizeTile(tile,false);
    for (const key of opened.keys()) expand(cards.get(key),false);
    raise(previous.front);
    layout(); remember(); rememberOpen();
  };
  $('Fit').onclick=fit;
  $('In').onclick=()=>{zoom(camera.k*1.22);remember();};
  $('Out').onclick=()=>{zoom(camera.k/1.22);remember();};
  $('Zoom').onclick=()=>{camera=origin();paint();remember();};
  $('ZoomLock').onclick=()=>{
    zoomLocked=!zoomLocked;
    if (zoomLocked && filter) beforeFilter.k=camera.k;
    updateZoomLock();
    paint(); remember();
  };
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

  const create=$('CreateDialog');
  const title=$('CreateTitle'), owner=$('CreateSession'), submit=$('CreateSubmit'), error=$('CreateError');
  const ownerPicker=owner.closest('loom-select');
  let sessionRequest=0, creating=false;
  function createState(message='') {
    error.textContent=message;
    error.hidden=!message;
    title.disabled=$('Create').disabled=$('CreateClose').disabled=$('CreateCancel').disabled=creating;
    owner.disabled=creating || !owner.value;
    ownerPicker?.sync();
    submit.disabled=creating || !title.value.trim() || !owner.value;
    submit.textContent=creating ? '创建中…' : '创建';
  }
  $('CreateClose').onclick=$('CreateCancel').onclick=()=>create.close();
  create.oncancel=e=>{if (creating) e.preventDefault();};
  title.oninput=()=>createState(owner.value ? '' : error.textContent);
  owner.onchange=()=>createState();
  $('Create').onclick=async()=>{
    const serial=++sessionRequest;
    title.value='';
    owner.replaceChildren(new Option('正在读取会话…',''));
    createState();
    create.showModal();
    try {
      const {sessions}=await api('sessions');
      if (!create.open || serial!==sessionRequest) return;
      owner.replaceChildren(...sessions.map(id=>new Option(id,id)));
      createState(sessions.length ? '' : '暂无可用会话。');
    } catch (e) {
      if (!create.open || serial!==sessionRequest) return;
      owner.replaceChildren();
      createState(e.message);
    }
  };
  $('CreateForm').onsubmit=async e=>{
    e.preventDefault();
    if (submit.disabled) return;
    creating=true;
    createState();
    try {
      const data=await api('board-space',post({title:title.value.trim(),session:owner.value}));
      if (!create.open) return;
      create.close();
      if (!$('Find').hidden) find(false);
      location.hash='#boards/'+keyOf(data);
    } catch (e) { createState(e.message); }
    finally { creating=false; createState(error.textContent); }
  };
  createState();

  // Load only titles and owners on demand. Archived boards never mount previews or editors.
  const archives=$('ArchiveDialog');
  if (archives) {
    const list=$('ArchiveList'), query=$('ArchiveSearch'), hint=$('ArchiveHint');
    const date=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
    let items=[], request=0;
    function render() {
      const term=query.value.trim().toLowerCase();
      const matches=items.filter(row=>(row.title+' '+row.session).toLowerCase().includes(term));
      hint.textContent=matches.length?'':items.length?'没有找到匹配的画板':'还没有归档画板。';
      list.replaceChildren();
      for (const data of matches) {
        const li=document.createElement('li'), info=document.createElement('div');
        const title=document.createElement('strong'), meta=document.createElement('small');
        title.textContent=data.title;
        meta.textContent=data.session+' · '+date.format(data.archivedAt)+(data.draft?' · 含草稿':'');
        info.append(title,meta);
        const button=document.createElement('button');
        button.type='button';
        button.className='quiet';
        button.textContent='恢复';
        button.setAttribute('aria-label','恢复 '+data.title+'（'+data.session+'）');
        button.onclick=async()=>{
          const serial=request;
          button.disabled=true;
          try {
            await api(pathOf(data)+'/restore',post({baseRevision:data.revision}));
            if (!route) return;
            if (serial===request && archives.open) {
              archives.close();
              if (filter) find(false);
              requested=keyOf(data);
            }
            await reload();
          } catch (e) {
            button.disabled=false;
            if (serial===request) hint.textContent=e.message;
          }
        };
        li.append(info,button);
        list.append(li);
      }
    }
    $('ArchiveClose').onclick=()=>archives.close();
    query.oninput=render;
    $('Archives').onclick=async()=>{
      const serial=++request;
      items=[]; query.value=''; list.replaceChildren();
      hint.textContent='正在读取归档…';
      archives.showModal();
      try {
        const result=await api('board-space/archived');
        if (!archives.open || serial!==request) return;
        items=result.boards;
        render();
      } catch (e) { if (serial===request) hint.textContent=e.message; }
    };
  }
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
      tile.editor?.syncActivity();
      if (tile.visible) waiting.add(tile); else waiting.delete(tile);
    }
    drain();
  },{root:canvas,rootMargin:'120px'});
  const previewResize=new ResizeObserver(entries=>{
    for (const {target} of entries) target.refit();
  });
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
  // Both frames are local layout. Resizing never scales document coordinates,
  // saves a draft, or changes the dimensions of the other frame.
  function sizeTile(tile,open) {
    tile.toggleAttribute('data-open',open);
    tile.cover.hidden=open;
    const saved=sizes[keyOf(tile.data)]?.[open ? 'panel' : 'cover'];
    const [w,h]=saved ?? (open ? [] : [width,height]);
    tile.style.width=w ? w+'px' : '';
    tile.style.height=h ? h+'px' : '';
  }
  function resizeStart(tile,edge) {
    const style=getComputedStyle(tile);
    return {tile,edge,point:tile.point,w:tile.offsetWidth,h:tile.offsetHeight,
      minW:parseFloat(style.minWidth),minH:parseFloat(style.minHeight)};
  }
  function resizeTile({tile,edge,point,w,h,minW,minH},dx,dy) {
    const west=edge.includes('w'), north=edge.includes('n');
    const nextW=Math.max(minW,Math.round(w+(west ? -dx : edge.includes('e') ? dx : 0)));
    const nextH=Math.max(minH,Math.round(h+(north ? -dy : edge.includes('s') ? dy : 0)));
    const key=keyOf(tile.data);
    const frames=sizes[key]??={};
    frames[tile.editor ? 'panel' : 'cover']=[nextW,nextH];
    tile.style.width=nextW+'px';
    tile.style.height=nextH+'px';
    if (west || north) {
      const pos=[point[0]+(west ? w-nextW : 0),point[1]+(north ? h-nextH : 0)];
      if (filter) tile.filtered=pos;
      else if (tile.editor) opened.set(key,pos);
      else positions[key]=pos;
      place(tile,pos);
    }
    undo=null; $('Undo').hidden=true;
  }
  function addGrips(tile) {
    for (const edge of ['n','e','s','w','nw','ne','sw','se']) {
      const grip=document.createElement('span');
      grip.className='bs-resize';
      grip.dataset.edge=edge;
      tile.append(grip);
    }
  }
  function detach(tile) {
    tile.editor?.close();
    tile.editor=null;
    tile.panel?.remove();
    tile.panel=null;
    sizeTile(tile,false);
  }
  function collapse(tile) {
    if (tile.editor?.pasting()) return;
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
  // Move only the opened card, never the overview camera. On oversized
  // panels keep the top-right collapse control within reach.
  function reveal(tile) {
    const [x,y]=tile.point;
    const {k}=camera;
    const dock=$('Find').hidden ? $('FindToggle').closest('.bs-toolbar') : $('Find');
    const bottom=dock.getBoundingClientRect().top-canvas.getBoundingClientRect().top;
    const left=Math.min(Math.max(8,camera.x+x*k),canvas.clientWidth-tile.offsetWidth*k-8);
    const top=Math.max(8,Math.min(camera.y+y*k,bottom-tile.offsetHeight*k-8));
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
      tile.editor=editBoard(tile,activityClient,watchActivity,watchLoad,reload);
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
    tile.data=data;
    tile.cover=document.createElement('a');
    tile.cover.className='bs-cover';
    tile.cover.href='#boards/'+keyOf(data);
    tile.cover.draggable=false;
    sizeTile(tile,false);
    tile.preview=document.createElement('loom-board-preview');
    tile.preview.images=new BoardImages(api,pathOf(data));
    tile.preview.setAttribute('aria-hidden','true');
    tile.caption=document.createElement('strong');
    tile.caption.className='bs-title';
    tile.tag=document.createElement('small');
    tile.tag.className='bs-status';
    const heading=document.createElement('div');
    heading.className='bs-heading';
    const owner=document.createElement('span');
    owner.className='bs-owner';
    owner.textContent=data.session;
    heading.append(tile.caption,tile.tag,owner);
    tile.cover.append(heading,tile.preview);
    tile.append(tile.cover);
    addGrips(tile);
    previewResize.observe(tile.preview);
    tile.cover.onclick=e=>{
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (suppressClick && e.detail) return;
      expand(tile,true);
      if (!e.detail) tile.panel.querySelector('.bs-collapse').focus({preventScroll:true});
      else tile.editor.focusCanvas();
    };
    tile.addEventListener('focusin',event=>{
      if (!event.target.matches(':focus-visible') || !tile.point || gesture) return;
      raise(tile);
      if (event.target.closest('loom-chat-board[data-maximized]')) return;
      // Pasting focuses the hovered canvas for Delete/Undo. Keep the pointer anchor stationary.
      if (event.target.matches('.board-surface:hover')) return;
      const box=canvas.getBoundingClientRect(), rect=tile.getBoundingClientRect();
      if (rect.left<box.left || rect.right>box.right || rect.top<box.top || rect.bottom>box.bottom-58) {
        camera.x=canvas.clientWidth/2-(tile.point[0]+tile.offsetWidth/2)*camera.k;
        camera.y=(canvas.clientHeight-58)/2-(tile.point[1]+tile.offsetHeight/2)*camera.k;
        paint();
      }
    });
    return tile;
  }
  function updateCoverStatus(tag,{state,draft}) {
    tag.dataset.state=state;
    if (active(state)) {
      if (!tag.firstElementChild) {
        const icon=document.createElement('span');
        icon.className='board-icon';
        icon.setAttribute('role','img');
        icon.setAttribute('aria-label','处理中');
        icon.append(window.LoomLoading.icon());
        tag.replaceChildren(icon);
      }
    } else tag.textContent=state==='failed'?'可重试':draft?'草稿':'';
    tag.hidden=!tag.hasChildNodes();
  }
  function populate(boards) {
    const ordered=[], known=boards.filter(b=>positions[keyOf(b)]), fresh=boards.length-known.length;
    if (fresh) undo=null;
    // A replaced collection should not inherit a camera pointing at removed boards.
    if (fresh && !known.length && !filter) camera=origin();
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
      tile.caption.textContent=data.title;
      updateCoverStatus(tile.tag,data);
      ordered.push([key,tile]);
      if (tile.visible && tile.drawn!==data.revision) waiting.add(tile);
    }
    const next=new Map(ordered);
    for (const [key,tile] of cards) if (!next.has(key)) {
      // Another device or the owning session may archive while a local edit is in progress.
      if (tile.editor?.hasLocalEdits()) {
        ordered.push([key,tile]);
        continue;
      }
      if (front===tile) raise(null);
      waiting.delete(tile);
      undo=null;
      opened.delete(key);
      if (route==='#boards/'+key) {
        route='#boards';
        history.replaceState(history.state,'',route);
      }
      observer.unobserve(tile); previewResize.unobserve(tile.preview);
      detach(tile); tile.preview.images.retain([]); tile.remove();
    }
    // Keep the same local frame if a board is restored. Arrange may assign it a new position.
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
      else {
        const key=requested;
        notice('找不到这块画板。');
        api('board-space/'+key+'/status').then(data=>{
          if (data.archivedAt && route==='#boards/'+key && !cards.has(key))
            notice('这块画板已归档，可在右下角的归档盒中恢复。');
        }).catch(()=>{});
      }
      requested=null;
    }
    rememberOpen();remember();drain();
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
    maximized()?.setMaximized(false);
    route=hash;
    if (!camera) restore();
    if (loaded) layout(); else notice('正在读取画板…');
    requested=/^#boards\/([\w.-]+\/[a-f0-9]{24})$/.exec(hash)?.[1];
    if (requested && filter) find(false);
    void reload();
  }
  function hide() {
    route=null;
    if (create.open) create.close();
    if (archives?.open) archives.close();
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
    if (!camera || zoomLocked || gesture) return;
    zoom(camera.k*Math.exp(-Math.sign(e.deltaY)*.12),local(e));remember();
  },{passive:false});
  // The editor can redraw and detach the original SVG target on pointerdown.
  // Decide who owns this gesture before that happens, leaving its capture intact.
  canvas.addEventListener('pointerdown',e=>{
    if (!camera || e.button!==0 || pointers.size>=2) return;
    const tile=e.target.closest('.bs-tile');
    const grip=e.target.closest('.bs-resize');
    if (gesture?.edge || (grip && pointers.size)) {
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (tile) raise(tile);
    if (!grip && tile?.editor && (!e.target.closest('.bs-handle') || e.target.closest('button'))) return;
    const point=local(e);
    pointers.set(e.pointerId,point);
    suppressClick=pointers.size>1;
    if (grip) {
      e.preventDefault();
      gesture={start:point,...resizeStart(tile,grip.dataset.edge)};
      grip.setPointerCapture(e.pointerId);
      return;
    }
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
    if (gesture.edge) {
      resizeTile(gesture,(point.x-start.x)/camera.k,(point.y-start.y)/camera.k);
      return;
    }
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
      // A click on the title bar targets the same editor as a click on its drawing.
      if (e.type==='pointerup' && !gesture?.dragging && !gesture?.edge && !gesture?.pinch)
        gesture?.tile?.editor?.focusCanvas();
      if (gesture?.dragging && gesture.tile?.editor) rememberOpen();
      gesture=null; delete canvas.dataset.drag;remember();
    }
  };
  canvas.onkeydown=e=>{
    if (!e.target.matches('#bsCanvas,.bs-cover') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (maximized()) return;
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
    if (!route) return;
    for (const tile of cards.values()) tile.editor?.syncActivity();
    if (document.hidden) return;
    for (const tile of cards.values()) tile.editor?.poll();
    void reload();
  }
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(()=>{if (route && !document.hidden) void reload();},30000);
  return {show,hide};
}

function editBoard(tile,activityClient,watchActivity,watchLoad,reload) {
  const {session,id,title}=tile.data, {panel}=tile, {api,renderReply,onUnauthorized}=activityClient;
  const field=name=>panel.querySelector('.bs-'+name);
  const path=pathOf({session,id}), heading=field('title'), message=field('message');
  const announcement=field('announcement'), submit=document.createElement('button');
  submit.type='button';
  submit.className='board-icon bs-submit';
  // Re-enabling the editor can trigger :hover under a stationary pointer.
  submit.onpointermove=e=>{
    if (!submit.disabled && e.pointerType==='mouse') submit.removeAttribute('data-suppress-hover');
  };
  function notice(text='') {
    message.textContent=text;
    message.hidden=!text;
  }
  const viewer=document.createElement('loom-chat-board');
  viewer.images=new BoardImages(api,path);
  let closed=false, submitting=false, polling=false, state=null, editor;
  const note=boardDictation(path,{send:submitBoard,onBusy:()=>syncSubmit()});
  let retry,question;
  viewer.dialogSession=session;
  viewer.watchLoad=watchLoad;
  viewer.sendDialog=dialog=>submitBoard(null,dialog);
  // A read started before a click must not undo the click when its response arrives.
  let lockChange=0;
  viewer.onZoomLockChange=async zoomLocked=>{
    lockChange++;
    // Keep keyboard focus in the editor so the next wheel event still belongs to it.
    viewer.zoomLock.setAttribute('aria-disabled','true');
    try {
      await api(path+'/zoom-lock',{...post({zoomLocked}),keepalive:true});
    } catch (e) {
      if (!closed) {
        viewer.setZoomLocked(!zoomLocked);
        viewer.rememberView();
        notice('缩放锁未能保存，已恢复原状态。'+e.message);
      }
    } finally {
      lockChange++;
      viewer.zoomLock.removeAttribute('aria-disabled');
    }
  };
  async function readBoard(url) {
    const version=lockChange;
    const result=await api(url);
    if (!closed && version===lockChange && !viewer.zoomLock.hasAttribute('aria-disabled') &&
        typeof result.zoomLocked==='boolean' && viewer.zoomLocked!==result.zoomLocked) {
      viewer.setZoomLocked(result.zoomLocked);
      viewer.rememberView();
    }
    return result;
  }
  const tray=field('activity-drawer'), toggle=field('activity-toggle'), body=field('activity-panel');
  const label=toggle.querySelector('.chat-activity-summary');
  body.id='bs-activity-'+id;
  toggle.setAttribute('aria-controls',body.id);
  const {createRollingSummary,createTranscript,bindActivityDrawer}=window.LoomSessionActivity;
  const summary=createRollingSummary();
  label.replaceChildren(summary.element);
  const activity=createTranscript({api,renderReply,onUnauthorized,body,sessionId:session});
  viewer.openActivity=()=>{
    if (body.hidden) toggle.click();
    toggle.focus({preventScroll:true});
  };
  function updateActivity(item,notice,live,recent) {
    summary.update(item,notice || '暂无活动记录',live && body.hidden,Boolean(notice));
    viewer.regions?.syncActivity(recent,notice);
    if (!body.hidden && live) activity.refresh();
  }
  function syncActivity() {
    const visible=!closed && !document.hidden && (viewer.hasAttribute('data-fullscreen') || (tile.visible && !tile.hidden));
    watchActivity(session,updateActivity,visible);
    if (visible && !body.hidden) activity.show();
    else activity.hide();
  }
  heading.textContent=title;
  field('owner').textContent=session;
  function syncSubmit() {
    const busy=submitting || active(state?.state);
    const failed=state?.state==='failed' && !state.recordingFailed;
    const icon=busy ? 'working' : failed ? 'rotate-cw' : 'send';
    viewer.setViewOnly(busy);
    note.lock(!state || busy);
    submit.disabled=!state || busy || note.working;
    viewer.regions?.syncDialogs(question,submit.disabled);
    submit.setAttribute('aria-busy',String(busy));
    if (submit.dataset.icon===icon) return;
    submit.dataset.icon=icon;
    if (busy) submit.setAttribute('data-suppress-hover','');
    submit.setAttribute('aria-label',busy ? session+' 正在处理画板' : (failed?'重新交给 ':'交给 ')+session+' 处理');
    submit.replaceChildren(busy ? window.LoomLoading.icon() : window.LoomIcons.create(icon));
    announcement.textContent=busy ? session+' 正在处理画板' : '';
  }
  function update(result) {
    if (closed || (state && result.revision<state.revision)) return;
    const returned=active(state?.state) && result.state==='idle';
    const first=!state;
    state=result;
    if (result.document) {
      heading.textContent=result.document.title;
      retry=result.instruction ? {instruction:result.instruction,speechRanges:result.speechRanges??[]} : null;
      if (result.state==='idle' && !submitting) question=null;
      if (retry && !retry.speechRanges.length && !result.correctedInstruction && !result.recordingFailed &&
          (active(result.state) || result.state==='failed')) {
        const dialogs=result.document.marks.filter(m=>dialogTurns(m.region));
        const id=result.dialogId ?? question?.id ?? (dialogs.length===1 ? dialogs[0].id : null);
        if (id && dialogs.some(m=>m.id===id)) {
          question={id,text:retry.instruction};
          if (result.state==='failed') question.error='回复未完成，可以修改后重发。';
        }
      }
    }
    if (first || returned || result.state==='idle') notice();
    syncSubmit();
    syncActivity();
    if (result.recordingFailed) notice('录音未能转写，请重新录音。');
    else if (retry && !active(result.state)) notice('上次处理未完成。提交时会沿用上次说明，也可以重新录音。');
    else if (result.state==='failed') notice('处理未完成，画板仍在。可以继续编辑或重试。');
    if (returned) {
      announcement.textContent=session+' 已完成画板处理';
      editor.resetSelection();
      if (!viewer.zoomLocked && !viewer.savedView && !viewer.drag) viewer.fitted=false;
    }
  }
  async function send(_url,options) {
    const result=options ? await api(path,options) : await readBoard(path);
    update(result);
    return result;
  }
  async function poll() {
    if (closed || polling || submitting || document.hidden) return;
    polling=true;
    try {
      const result=await readBoard(path+'/status');
      if (closed || submitting) return;
      if (result.archivedAt) { await reload(); return; }
      if (!state || result.revision!==state.revision) {
        await editor.refresh();
      } else if (result.state!==state.state || result.correctedInstruction!==state.correctedInstruction) update(result);
    } catch (e) { if (!closed) notice('同步暂时中断，正在重试。'); }
    finally {polling=false;}
  }
  submit.onclick=()=>submitBoard();
  async function submitBoard(audio,dialog) {
    if (submitting || !state || active(state.state) || (!audio && note.working)) return;
    submitting=true;
    if (dialog) question=dialog;
    else if (audio || !retry) question=null;
    notice();
    try {
      // Finish any open input before blocking edits, including while the draft flushes.
      const pending=editor.prepare();
      syncSubmit();
      const selection=await pending;
      if (closed) return;
      let options;
      if (audio) {
        const body=new FormData();
        body.set('selection',JSON.stringify(selection));
        body.set('audio',audio,'录音.webm');
        options={method:'POST',body};
      } else if (dialog) {
        const mark=viewer.record.doc.marks.find(m=>m.id===dialog.id);
        if (!dialogTurns(mark?.region)) throw new Error('对话框已变化，请重新打开。');
        options=post({baseRevision:selection.baseRevision,selectedIds:[dialog.id],instruction:dialog.text});
      } else {
        if (!selection.selectedIds.length && !state.draft && !retry)
          throw new Error('请先修改画板、选中对象或录音。');
        if (retry && question) selection.selectedIds=[question.id];
        options=post({...selection,...retry});
      }
      update(await api(path+'/submit',options));
    } catch (e) {
      if (dialog) question={...dialog,error:'未能发送，消息已保留。'};
      if (!closed) notice(e.message);
    } finally {
      submitting=false;
      if (!closed) {
        syncSubmit();
        void poll();
      }
    }
  }
  field('editor').replaceChildren(viewer);
  const linkMetadata=(url,resolve)=>api('board-space/link-metadata',post({url,resolve}));
  editor=mountBoardEditor(viewer,session,id,send,path,[note.trigger,submit],note,linkMetadata);
  syncSubmit();
  // Keep the same drawer, scroll position and subscription inside the fullscreen element.
  viewer.screenFrame.prepend(announcement,message);
  viewer.screenFrame.append(tray);
  viewer.addEventListener('board-fullscreen-change',syncActivity);
  const drawer=bindActivityDrawer({
    drawer:tray,toggle,content:body,frame:viewer.screenFrame,
  },body,open=>{
    body.hidden=!open;
    syncActivity();
    activity.disclosure(open);
  });
  // Drawer navigation and transcript shortcuts must never edit the drawing.
  tray.addEventListener('keydown',event=>{
    if (event.key!=='Escape' || !viewer.hasAttribute('data-maximized')) event.stopPropagation();
  });
  const timer=setInterval(()=>{if (active(state?.state)) void poll();},2000);
  const pasting=()=>viewer.webPages.pasting;
  const unsent=()=>[...viewer.regions?.items.values() ?? []].some(item=>item.talk?.input.value.trim());
  const busy=()=>note.working || submitting || pasting() || viewer.drag;
  const pendingEdits=()=>busy() || viewer.record.dirty || viewer.record.saving ||
    !viewer.noteForm.hidden || viewer.spatialApi?.editing || unsent();
  async function beforeArrange() {
    if (busy())
      throw new Error('请先完成「'+heading.textContent+'」上的操作，再排列。');
    if (unsent())
      throw new Error('「'+heading.textContent+'」有未发送的消息，请先发送或清空。');
    if (pendingEdits()) return editor.prepare();
  }
  function hasLocalEdits() {
    const pending=pendingEdits();
    if (pending) notice('这块画板已归档。请先在归档盒中恢复，再继续编辑。');
    return Boolean(pending);
  }
  return {poll,syncActivity,hasLocalEdits,pasting,beforeArrange,pendingEdits,focusCanvas:()=>viewer.surface.focus({preventScroll:true}),close(){
    closed=true;
    tile.preview.capture(viewer.regions);
    drawer.disconnect();
    syncActivity();
    clearInterval(timer);
    editor.close();
    viewer.images.retain([]);
    submit.onclick=null;
  }};
}
