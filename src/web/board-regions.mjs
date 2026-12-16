import {regionSamples,dialogTurns,dialogSkin,dialogHTML,isStation,isEngine} from './board-region-samples.mjs';
import {paperUnit} from './board-web.mjs';

// Only a raster data URL may cross from an authored region to the overview.
// Never parse arbitrary HTML in the editor to discover its cover.
const raster=/^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const posterHeader=/^<meta name="loom-poster" content="([^"]+)">\r?\n?/;
export function regionPoster(html) {
  const src=posterHeader.exec(html)?.[1];
  return src && raster.test(src) ? src : null;
}

// A backdrop keeps the authored stroke open and cannot cover its foreground
// controls by moving to the interaction layer on a double click.
export function isBackdrop(region) {
  return region?.html.replace(posterHeader,'').startsWith('<meta name="loom-backdrop">');
}

export function isOverlay(region) {
  return region?.html.startsWith('<meta name="loom-overlay">');
}

// Coordinates stay in the ordinary pen stroke. Closing it never changes its samples.
export function regionBounds(points) {
  if (points.length < 3) return null;
  let left=Infinity, right=-Infinity, top=-Infinity, bottom=Infinity, area=0;
  const [x0,y0]=points[0];
  for (let i=0;i<points.length;i++) {
    const [x,y]=points[i], [u,v]=points[(i+1)%points.length];
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.max(top,y); bottom=Math.min(bottom,y);
    area+=Math.abs((x-x0)*(v-y0)-(y-y0)*(u-x0));
  }
  const width=right-left, height=top-bottom;
  return width>0 && height>0 && area>0 ? {left,top,width,height} : null;
}

// One interior disk for placing controls in concave shapes. It affects the
// samples only. Rendering and hit testing use every point of the actual path.
export function insideDisk(points,w,h) {
  let best={x:w/2,y:h/2,radius:0};
  function sample(x,y) {
    let winding=0, distance=Infinity;
    for (let i=0,j=points.length-1;i<points.length;j=i++) {
      const [ax,ay]=points[j], [bx,by]=points[i];
      const dx=bx-ax, dy=by-ay, u=x-ax, v=y-ay;
      const t=Math.max(0,Math.min(1,(u*dx+v*dy)/(dx*dx+dy*dy || 1)));
      distance=Math.min(distance,(u-t*dx)**2+(v-t*dy)**2);
      if (ay<=y && by>y && dx*v>dy*u) winding++;
      if (ay>y && by<=y && dx*v<dy*u) winding--;
    }
    if (winding && distance>best.radius**2) best={x,y,radius:Math.sqrt(distance)};
  }
  sample(w/2,h/2);
  for (let i=0;i<20;i++) for(let j=0;j<20;j++) sample((i+.5)*w/20,(j+.5)*h/20);
  for (let step=Math.max(w,h)/40; step>.3; step/=2) {
    const {x,y}=best;
    for (const a of [-step,0,step]) for (const b of [-step,0,step]) sample(x+a,y+b);
  }
  return best;
}

let threeSource;
function loadThree() {
  return threeSource ??= fetch('/spatial/vendor/three.min.js').then(response=>{
    if (!response.ok) throw Error();
    return response.text();
  }).catch(error=>{ threeSource=null; throw error; });
}

// The radio's pilot is a built-in sprite. No authored markup reaches this DOM.
export function skyPilot() {
  const sprite=document.createElement('span');
  sprite.className='sky-pilot';
  sprite.setAttribute('aria-hidden','true');
  sprite.innerHTML=`<svg viewBox="0 0 56 44" shape-rendering="crispEdges">
    <g fill="#10142b">
      <path d="M15 14V9h-2V3h2V1h6v2h2v4h2v5h6V7h2V3h2V1h6v2h2v6h-2v5h3v4h2v6h3v10h-3v2h-5v2h-4v2h-5v2H20v-2h-4v-2h-3v-2H9v-2H7V24h3v-6h2v-4z"/>
      <path d="M47 17h2v9h-2zM46 13h4v4h-4zM12 37h5v4h-5zM8 39h5v3H8z"/>
    </g>
    <path fill="#fff2c7" d="M15 3h6v4h2v6h-6V9h-2zM35 3h6v6h-2v4h-6V7h2z"/>
    <path fill="#ff927c" d="M17 5h2v2h2v5h-2V9h-2zM37 5h2v4h-2v3h-2V7h2z"/>
    <path fill="#a35437" d="M12 24v-6h2v-4h4v-2h20v2h4v4h2v7z"/>
    <path fill="#e99648" d="M14 19v-3h3v-2h4v-2h13v2h5v2h2v3z"/>
    <path fill="#ffda75" d="M18 14h5v1h-5zM26 12h4v3h-4z"/>
    <path fill="#572f37" d="M12 19h32v4H12z"/>
    <path fill="#efb381" d="M14 23h28v10h-2v2h-3v2H19v-2h-3v-2h-2z"/>
    <path fill="#fff4d6" d="M16 23h24v9h-2v2h-4v1H21v-1h-4v-2h-1z"/>
    <path fill="#ff957f" d="M17 30h4v2h-4zM35 30h4v2h-4z"/>
    <path fill="#241e33" class="sky-eyes" d="M20 26h3v4h-3zM33 26h3v4h-3z"/>
    <path fill="#64313c" d="M26 29h4v1h-1v1h-2v-1h-1zM25 31h2v1h-2zM29 31h2v1h-2z"/>
    <g fill="#382435"><path d="M16 16h2v-1h8v2h4v-2h8v1h2v7h-2v2h-8v-2h-4v2h-8v-2h-2z"/></g>
    <g fill="#ffbf52"><path d="M18 17h8v6h-8zM30 17h8v6h-8zM26 19h4v2h-4z"/></g>
    <path fill="#126187" d="M19 18h6v4h-6zM31 18h6v4h-6z"/>
    <path fill="#66edf3" d="M19 18h5v1h-1v1h-2v1h-2zM31 18h5v1h-1v1h-2v1h-2z"/>
    <path fill="#fffbea" d="M19 18h2v1h-2zM31 18h2v1h-2z"/>
    <path fill="#277e99" d="M11 23h4v12h-4v-2H9v-8h2zM41 23h4v2h2v8h-2v2h-4z"/>
    <path fill="#81f7e3" d="M11 24h3v2h-3v4h-1v-4h1zM42 24h3v2h-3v4h-1v-4h1zM46 14h3v2h-3z"/>
    <path fill="#ef9942" d="M11 27h2v5h-2zM43 27h2v5h-2z"/>
    <path fill="#22253c" d="M42 30h2v4H34v-2h8zM33 32h4v3h-4z"/>
    <path fill="#b63943" d="M17 36h21v3h-4v2H21v-1h-4zM9 39h5v-2h3v4H9z"/>
    <path fill="#ff6b4e" d="M19 36h17v2H19zM10 39h4v-2h2v2z"/>
    <path fill="#ffdf7b" d="M7 8H5V6H4v2H2v1h2v2h1V9h2zM52 5h-2V3h-1v2h-2v1h2v2h1V6h2zM5 20H3v-2H2v2H0v1h2v2h1v-2h2zM55 32h-1v-2h-1v2h-2v1h2v2h1v-2h1z"/>
  </svg>`;
  return sprite;
}

// Only the editor's own controls can submit to the owning board. Authored
// iframes have no such message or API, and replies are always plain text.
function createDialog(board,id,skin) {
  const frame=document.createElement('section');
  frame.className='board-talk';
  frame.setAttribute('aria-label','画板对话');
  frame.innerHTML=`
    <header><strong>画板对话</strong><span></span></header>
    <div class="board-talk-log" role="log" aria-live="polite" aria-label="对话记录" tabindex="0"></div>
    <div class="board-talk-compose">
      <textarea rows="2" maxlength="8000" aria-label="画板消息" placeholder="输入消息…"></textarea>
      <button type="button" aria-label="发送画板消息" title="发送（Enter）"></button>
    </div>`;
  const input=frame.querySelector('textarea'),send=frame.querySelector('button');
  const log=frame.querySelector('[role=log]');
  frame.querySelector('header').prepend(window.LoomIcons.create('message-square-text'));
  frame.querySelector('header span').textContent=board.dialogSession==='main'?'主会话':board.dialogSession;
  send.append(window.LoomIcons.create('send'));
  const radio=skin==='sky';
  if (radio) {
    frame.dataset.skin=skin;
    frame.querySelector('strong').textContent='云海电台';
    frame.querySelector('header svg').outerHTML='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10 7h4v4h-1v3h1v3h2v3h-3v-2h-2v2H8v-3h2v-3h1v-3h-1zM7 4h2v2H7v6h2v2H7v-2H5V6h2zM15 4h2v2h2v6h-2v2h-2v-2h2V6h-2zM4 1h2v2H4v2H3v8h1v2h2v2H4v-2H2v-2H1V5h1V3h2zM18 1h2v2h2v2h1v8h-1v2h-2v2h-2v-2h2v-2h1V5h-1V3h-2z"/></svg>';
    frame.setAttribute('aria-label','云海电台 · 画板对话');
  }
  function sync() {
    send.disabled=input.readOnly || !input.value.trim();
  }
  function submit() {
    if (frame.inert || send.disabled || board.viewOnly || board.record.conflict) return;
    const text=input.value.trim();
    if (!text) return;
    // The button disables as soon as a turn starts. Keep Escape and the
    // next question in this control instead of dropping focus onto the page.
    input.focus({preventScroll:true});
    board.sendDialog({id,text});
  }
  send.onclick=submit;
  input.oninput=sync;
  frame.onkeydown=e=>{
    if (e.isComposing || e.keyCode===229) return e.stopPropagation();
    if (e.key==='Escape') return;
    e.stopPropagation();
    if (e.target===input && e.key==='Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) submit();
    }
  };
  function add(kind,text) {
    const p=document.createElement('p');
    p.className='talk-'+kind;
    p.textContent=text;
    log.append(p);
    return p;
  }
  let lastTurns,lastPending;
  function render(turns,pending,busy) {
    input.readOnly=busy;
    sync();
    if (lastTurns===turns && lastPending===pending) return;
    lastTurns=turns;
    lastPending=pending;
    if (radio) frame.dataset.signal=pending?.error?'failed':pending?'sending':turns.length?'received':'ready';
    log.replaceChildren();
    for (const [q,a] of turns) {
      add('question',q);
      add('answer',a);
    }
    if (pending?.error) {
      if (!input.value) input.value=pending.text;
      add('error',pending.error);
    } else if (pending) {
      if (input.value.trim()===pending.text) input.value='';
      add('question',pending.text);
      add('waiting',radio?'正在接收回电…':'正在回复…');
    } else if (!turns.length && radio) {
      add('intro','').append(skyPilot());
      add('hint','双击接通电台');
      add('online','收到！想聊点什么？');
    } else if (!turns.length) {
      const intro=add('intro','可以直接问我，也可以让我修改这块画板。');
      intro.prepend(window.LoomIcons.create('message-square-reply'));
      add('hint','双击框内开始对话');
    }
    sync();
    const last=log.lastElementChild;
    log.scrollTop=last.offsetTop;
  }
  return {frame,input,render};
}

// This readout belongs to the editor. Neither the document nor a region's
// MessagePort carries activity data, and a mark cannot choose another owner.
function createStation(session) {
  const frame=document.createElement('section');
  frame.className='board-station';
  frame.setAttribute('aria-label',session+' 的会话活动');
  frame.innerHTML=`
    <header>
      <svg viewBox="0 0 28 26" fill="currentColor" aria-hidden="true" shape-rendering="crispEdges">
        <path d="M12 1h4v7h3v2h6v4h-6v2h-3v7h-4v-7H9v-2H3v-4h6V8h3zM22 1h2v2h2v2h-2v2h-2V5h-2V3h2zM3 18h2v2h2v2H5v2H3v-2H1v-2h2z"/>
        <path fill="#fffce2" d="M12 10h4v4h-4z"/>
      </svg>
      <strong>星港信号站</strong><b></b><span></span>
    </header>
    <div class="station-screen">
      <div class="station-line"><span>时间</span><span>会话活动</span><span>状态</span><span>耗时</span></div>
      <ol></ol><p></p>
    </div>
    <footer><i></i>双击查看完整记录<i></i></footer>`;
  frame.querySelector('b').textContent=session;
  const link=frame.querySelector('header span'), list=frame.querySelector('ol'), empty=frame.querySelector('p');
  const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const {stateLabel,activityGlyph}=window.LoomSessionActivity;
  function render(recent=[],notice='正在连接…') {
    frame.toggleAttribute('data-offline',Boolean(notice));
    link.textContent=notice ? notice.includes('重连')?'重连中':'连接中' : '已连接';
    empty.hidden=!!recent.length;
    empty.textContent=notice || '暂无活动记录';
    list.replaceChildren(...recent.map(item=>{
      const row=document.createElement('li');
      row.className='station-line';
      row.dataset.state=item.status;
      const time=document.createElement('time'), title=document.createElement('span'),
        status=document.createElement('span'), duration=document.createElement('span');
      const {label,iconName}=activityGlyph(item);
      time.textContent=item.at ? clock.format(new Date(item.at)) : '—';
      title.textContent=item.title || label;
      title.prepend(window.LoomIcons.create(iconName));
      status.textContent=stateLabel(item.status);
      const ms=item.durationMs;
      duration.textContent=Number.isFinite(ms) ? (ms<1000 ? ms+' ms' : +(ms/1000).toFixed(1)+' s') : '—';
      row.append(time,title,status,duration);
      return row;
    }));
  }
  return {frame,render};
}

function throughput(n) {
  if (!Number.isFinite(n)) return '—';
  if (n<1024) return n+' B/s';
  if (n<1048576) return Math.round(n/1024)+' KiB/s';
  return (n/1048576).toFixed(1)+' MiB/s';
}

// Each cylinder has a fixed 0–100 scale. Missing samples break the trace
// instead of suggesting that the device was idle.
function createEngine(board) {
  const frame=document.createElement('section');
  frame.className='board-engine';
  frame.setAttribute('aria-label','云海动力舱 · 整机负载');
  frame.innerHTML=`
    <header><strong>整机负载</strong><span></span><b></b><b></b></header>
    <div class="engine-instruments">
      <svg class="engine-rotor" viewBox="-32 -32 64 64" aria-hidden="true">
        <circle r="30" fill="#081b34" stroke="#cb8149" stroke-width="3"/>
        <g fill="#65d8cc" stroke="#153456">
          ${Array.from({length:8},(_,i)=>'<path transform="rotate('+i*45+')" d="M-2 -6 Q-18 -23 -3 -26 L8 -25 Q1 -20 3 -8 Z"/>').join('')}
        </g>
        <circle r="8" fill="#ffc56b" stroke="#793f45" stroke-width="3"/>
        <circle r="3" fill="#fff8c2"/>
      </svg>
    </div>`;
  const [info,rx,tx]=frame.querySelectorAll('header > :not(strong)');
  const instruments=frame.querySelector('.engine-instruments');
  const gauges=[['cpu','CPU'],['memory','内存'],['gpu','GPU'],['disk','磁盘']].map(([key,label])=>{
    const meter=document.createElement('div');
    meter.className='engine-gauge';
    meter.innerHTML='<div><span></span><strong></strong></div><svg viewBox="0 0 120 26" preserveAspectRatio="none" aria-hidden="true"><path/></svg><i></i>';
    meter.querySelector('span').textContent=label;
    instruments.append(meter);
    const value=meter.querySelector('strong'), trace=meter.querySelector('path');
    const history=[];
    return sample=>{
      const n=sample?.[key], ok=Number.isFinite(n);
      if (!sample) history.length=0;
      else history.push(ok?n:null);
      if (history.length>30) history.shift();
      value.textContent=ok?n+'%':'—';
      meter.style.setProperty('--level',(ok?n:0)+'%');
      meter.toggleAttribute('data-hot',ok && n>=90);
      trace.setAttribute('d',history.map((v,i)=>{
        if (v===null) return '';
        return (history[i-1]==null?'M':'L')+(120*i/Math.max(1,history.length-1))+' '+(24-v*.22);
      }).join(' '));
    };
  });
  function render(sample) {
    const gib=n=>(n/1073741824).toFixed(1);
    info.textContent=sample ? '内存 '+gib(sample.used)+' / '+gib(sample.capacity)+' GiB' :
      sample===null?'暂时离线，正在重连':'正在采样…';
    rx.textContent='↓ '+throughput(sample?.received);
    tx.textContent='↑ '+throughput(sample?.sent);
    frame.toggleAttribute('data-running',Number.isFinite(sample?.cpu));
    frame.style.setProperty('--rotation',8/(1+(sample?.cpu || 0)/8)+'s');
    for (const draw of gauges) draw(sample);
  }
  render();
  return {frame,disconnect:board.watchLoad(frame,render)};
}

export class BoardRegions {
  constructor(board, iconButton) {
    this.board=board;
    this.items=new Map();
    this.layer=document.createElement('div');
    this.layer.className='board-region-layer';
    board.surface.before(this.layer);
    this.editButton=iconButton('互动区域','code-xml',()=>this.edit(),'用这段笔迹框住网页、游戏或三维场景');
    this.playButton=iconButton('进入互动','play',()=>this.enter(board.selected),'双击区域进入，Esc 退出');
    this.playButton.setAttribute('aria-keyshortcuts','Enter');
    board.editActions.prepend(this.playButton,this.editButton);
  }
  connect() {
    window.addEventListener('message',this.receive);
    document.addEventListener('pointerdown',this.outside,true);
  }
  disconnect() {
    window.removeEventListener('message',this.receive);
    document.removeEventListener('pointerdown',this.outside,true);
    this.dialog?.close();
    for(const item of this.items.values()) this.remove(item);
  }
  outside = e => {
    if (this.active && !this.active.frame.contains(e.target)) this.leave();
  };
  syncDialogs(pending,busy) {
    this.pending=pending;
    this.busy=busy;
    for (const item of this.items.values()) this.renderDialog(item);
  }
  syncActivity(recent,notice) {
    this.recent=recent;
    this.connection=notice;
    for (const item of this.items.values()) item.station?.render(recent,notice);
  }
  renderDialog(item) {
    item.talk?.render(item.turns,this.pending?.id===item.id ? this.pending : null,this.busy);
  }
  leave(focus=false) {
    const item=this.active;
    if (!item) return;
    this.active=null;
    item.frame.inert=true;
    item.port?.postMessage({type:'active',value:false});
    this.board.status();
    if(focus) this.board.surface.focus({preventScroll:true});
  }
  enter(id) {
    const item=this.items.get(id);
    if (item?.engine || isBackdrop(item?.region)) return;
    if (item?.station) {
      this.leave();
      return this.board.openActivity();
    }
    if(!item || this.board.viewOnly || this.board.record.conflict) return;
    if(!item.ready) return this.board.webPages.report(item.failed?'区域加载失败，请检查内容。':'互动区域正在加载。',true);
    this.leave();
    this.active=item;
    item.frame.setAttribute('aria-keyshortcuts','Escape');
    item.frame.inert=false;
    this.board.status();
    if (item.talk) {
      // A double tap can synthesize a mouse press on the newly active log
      // after pointerup. A new, real pointer gesture must still work normally.
      item.frame.onmousedown=e=>{ e.preventDefault(); item.frame.onmousedown=null; };
      item.frame.onpointerdown=()=>{ item.frame.onmousedown=null; };
      item.talk.input.focus({preventScroll:true});
    } else item.frame.focus({preventScroll:true});
    item.port?.postMessage({type:'active',value:true});
  }
  remove(item) {
    if (this.active===item) this.leave();
    this.items.delete(item.id);
    item.engine?.disconnect();
    item.port?.close();
    item.frame.remove();
  }
  fail(item) {
    if (item.failed || this.items.get(item.id)!==item) return;
    item.failed=true;
    item.ready=false;
    if (this.active===item) this.leave();
    this.board.webPages.report('互动区域运行出错，请选中轮廓，打开「互动区域」检查内容。',true);
  }
  receive = async event => {
    if(event.data!=='loom-region-ready' || event.origin!=='null' || event.ports.length!==1) return;
    const item=[...this.items.values()].find(i=>i.frame instanceof HTMLIFrameElement && i.frame.contentWindow===event.source);
    if(!item || item.port) return;
    const port=item.port=event.ports[0];
    port.onmessage=({data})=>{
      if(data==='ready' && !item.failed) item.ready=true;
      if(data==='error') this.fail(item);
      if(data==='exit' && this.active===item) this.leave(true);
      if(!item.poster && typeof data?.poster==='string' && data.poster.length<=90000 && raster.test(data.poster))
        item.poster=data.poster;
    };
    try {
      const {html,three}=item.region;
      const source=three ? await loadThree() : null;
      if(this.items.get(item.id)!==item) return;
      port.postMessage({type:'start',html,three:source,outline:item.outline,paper:item.paper,capture:!regionPoster(html),
        safe:insideDisk(item.outline,item.w,item.h)});
      item.started=true;
    } catch { this.fail(item); }
  };
  mount(mark,box) {
    const {left,top,width,height}=box, scale=720/Math.max(width,height);
    const w=Math.max(1,Math.round(width*scale)), h=Math.max(1,Math.round(height*scale));
    const outline=mark.points.map(([x,y])=>[(x-left)/width*w,(top-y)/height*h]);
    const turns=dialogTurns(mark.region);
    const station=isStation(mark.region) && this.board.openActivity ? createStation(this.board.dialogSession) : null;
    const engine=isEngine(mark.region) && this.board.watchLoad ? createEngine(this.board) : null;
    if (engine || station || (turns && this.board.sendDialog)) {
      const talk=turns && createDialog(this.board,mark.id,dialogSkin(mark.region)), {frame}=engine || station || talk;
      if (station) station.render(this.recent,this.connection);
      frame.inert=true;
      frame.style.clipPath='polygon('+outline.map(([x,y])=>x/w*100+'% '+y/h*100+'%').join(',')+')';
      const item={id:mark.id,region:mark.region,frame,w,h,outline,talk,turns,station,engine,ready:true};
      this.items.set(mark.id,item);
      this.layer.append(frame);
      return item;
    }
    const frame=document.createElement('iframe');
    if (isOverlay(mark.region)) frame.style.background='transparent';
    frame.inert=true;
    frame.loading='lazy';
    frame.title=mark.region.title;
    frame.width=w; frame.height=h;
    frame.setAttribute('sandbox','allow-scripts');
    frame.referrerPolicy='no-referrer';
    frame.style.clipPath='polygon('+outline.map(([x,y])=>x+'px '+y+'px').join(',')+')';
    frame.src='/board-region.html';
    const item={id:mark.id,region:mark.region,frame,w,h,outline};
    this.items.set(mark.id,item);
    if (isBackdrop(mark.region)) this.layer.prepend(frame);
    else this.layer.append(frame);
    return item;
  }
  draw(marks) {
    const {surface,scale}=this.board;
    const regions=new Map(marks.filter(m=>m.region).map(m=>[m.id,m]));
    for (const item of this.items.values()) {
      const m=regions.get(item.id);
      if (!m) this.remove(item);
      else if (item.region.html!==m.region.html || item.region.three!==m.region.three) {
        const turns=item.talk && dialogSkin(m.region)===dialogSkin(item.region) && dialogTurns(m.region);
        if (!turns) this.remove(item);
        else { item.turns=turns; item.region=m.region; }
      }
    }
    if(!regions.size) return;
    // Keep the SVG (and all editable annotations) over the previews. Transform
    // the existing iframes rather than resetting a running game on every pan.
    this.layer.style.backgroundSize=surface.style.backgroundSize;
    this.layer.style.backgroundPosition=surface.style.backgroundPosition;
    for(const mark of regions.values()) {
      const bounds=regionBounds(mark.points);
      if(!bounds) continue;
      const {left,top,width,height}=bounds;
      let item=this.items.get(mark.id);
      if (item && (item.outline.length!==mark.points.length ||
        mark.points.some(([x,y],i)=>Math.abs((x-left)/width*item.w-item.outline[i][0])>.001 ||
          Math.abs((top-y)/height*item.h-item.outline[i][1])>.001))) {
        this.remove(item);
        item=null;
      }
      item??=this.mount(mark,bounds);
      // Keep the legacy local viewport. Only an actual edit to the outline
      // changes how many local pixels represent one pixel on the 100% sheet.
      const w=width*paperUnit, h=height*paperUnit;
      if (!item.paper || Math.abs(item.paper.width-w)>w*1e-8 || Math.abs(item.paper.height-h)>h*1e-8) {
        item.paper={width:w,height:h,px:Math.max(item.w,item.h)/Math.max(w,h)};
        if (item.started) item.port.postMessage({type:'paper',paper:item.paper});
      }
      const [x,y]=this.board.screen([left,top]);
      item.frame.title=mark.region.title;
      if (item.talk || item.station || item.engine) {
        item.frame.style.width=w+'px';
        item.frame.style.height=h+'px';
        item.frame.style.transform='translate('+x+'px,'+y+'px) scale('+scale/paperUnit+')';
        this.renderDialog(item);
        continue;
      }
      item.frame.style.transform='translate('+x+'px,'+y+'px) scale('+width*scale/item.w+','+height*scale/item.h+')';
    }
  }
  status(mark) {
    const {record,viewOnly,noteForm}=this.board;
    const enabled=mark?.type==='stroke' && !record.doc?.spatial && !viewOnly && !record.conflict &&
      noteForm.hidden && !record.doc?.bodies?.some(b=>b.marks.includes(mark.id)) && regionBounds(mark.points);
    this.editButton.hidden=!enabled;
    this.playButton.hidden=!enabled || !mark.region || isBackdrop(mark.region) || isEngine(mark.region);
    if (viewOnly || record.conflict) {
      if (record.conflict || !this.active?.talk) this.leave();
      this.dialog?.close();
    }
  }
  edit() {
    const board=this.board, original=board.record.doc;
    const mark=original.marks.find(m=>m.id===board.selected);
    if(!mark || this.editButton.hidden || this.dialog) return;
    this.leave();
    const modal=this.dialog=document.createElement('dialog');
    modal.className='board-region-dialog';
    modal.setAttribute('aria-label','互动区域');
    modal.innerHTML=`
      <form method="dialog">
        <strong>互动区域</strong>
        <p>画板会连起笔迹的首尾。双击进入，按 Esc 或点区域外退出。</p>
        <label>内容<select name="sample"></select></label>
        <div class="region-source">
          <label>名称<input name="caption" maxlength="80" placeholder="互动网页"></label>
          <label>HTML<textarea name="source" spellcheck="false" placeholder="在这里粘贴 HTML、样式和内联脚本"></textarea></label>
          <label><input type="checkbox" name="three"> 加载内置 Three.js</label>
          <p>仅使用可信代码。区域独立运行，不能直接加载外部资源。可用 loomRegion.outline 读取轮廓，loomRegion.safe 读取内接圆。</p>
        </div>
        <footer><button type="button" value="clear">只留轮廓</button><button type="button" value="cancel">取消</button><button type="submit" value="apply">应用</button></footer>
      </form>`;
    const form=modal.querySelector('form'), fields=form.elements;
    const {sample,caption,source,three}=fields;
    const custom=modal.querySelector('.region-source');
    const clear=modal.querySelector('[value=clear]');
    clear.hidden=!mark.region;
    clear.onclick=()=>apply(false);
    modal.querySelector('[value=cancel]').onclick=()=>modal.close();
    for(const [index,s] of regionSamples.entries()) sample.add(new Option(s.title,String(index)));
    sample.add(new Option('自定义网页','custom'));
    const currentDialog=dialogTurns(mark.region);
    const index=regionSamples.findIndex(s=>currentDialog ? dialogTurns(s) && dialogSkin(s)===dialogSkin(mark.region) :
      s.html===mark.region?.html && !!s.three===!!mark.region.three);
    sample.value=mark.region ? index<0?'custom':String(index) : '0';
    const init=mark.region;
    caption.value=init?.title??'';
    const poster=regionPoster(init?.html);
    source.value=currentDialog?'':poster?init.html.replace(posterHeader,''):init?.html??'';
    const originalSource=source.value;
    three.checked=!!init?.three;
    sample.onchange=()=>{ custom.hidden=sample.value!=='custom'; source.setCustomValidity(''); };
    sample.onchange();
    source.oninput=()=>source.setCustomValidity('');
    form.onsubmit=e=>{e.preventDefault(); apply(true);};
    const apply=keep=>{
      // Keep image bytes out of the source editor. Invalidate the still if the scene changes.
      const html=poster && source.value===originalSource && three.checked===!!init.three ? init.html : source.value;
      const region=sample.value==='custom' ? {title:caption.value.trim()||'互动网页',html,
        ...(three.checked?{three:true}:{})}:regionSamples[Number(sample.value)];
      if(keep && (!region.html.trim() || region.html.length>128000)) {
        source.setCustomValidity('请输入 1 至 128000 字符的网页内容。');
        return source.reportValidity();
      }
      if (board.viewOnly || board.record.doc!==original || board.record.conflict) {
        modal.close();
        return board.webPages.report('画板已更新，请重新选择笔迹。',true);
      }
      const doc=structuredClone(original), next=doc.marks.find(m=>m.id===mark.id);
      if(!keep) delete next.region;
      else if (currentDialog && dialogTurns(region)) {
        const skin=dialogSkin(region);
        if (skin!==dialogSkin(mark.region)) {
          const html=dialogHTML(currentDialog,skin);
          if (html.length>128000) {
            sample.setCustomValidity('现有对话过长，无法切换外观。');
            sample.reportValidity();
            sample.setCustomValidity('');
            return;
          }
          next.region={...region,html};
        }
      }
      else next.region={...region};
      if(new TextEncoder().encode(JSON.stringify(doc)).length>800000) {
        sample.setCustomValidity('画板容量不足，请精简网页内容。');
        sample.reportValidity();
        sample.setCustomValidity('');
        return;
      }
      modal.close();
      board.setMode('select');
      board.commit(doc,next.id);
      if (keep && !isBackdrop(region) && !isEngine(region)) board.webPages.report(isStation(region)
        ? '双击信号站查看完整活动记录。' : '双击进入互动，按 Esc 或点区域外退出。',true);
    };
    modal.onkeydown=e=>e.stopPropagation();
    modal.onclose=()=>{ this.dialog=null; modal.remove(); };
    board.screenFrame.append(modal);
    modal.showModal();
  }
}
