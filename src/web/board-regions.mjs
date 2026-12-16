import {regionSamples,dialogTurns} from './board-region-samples.mjs';
import {paperUnit} from './board-web.mjs';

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

// Only the editor's own controls can submit to the owning board. Authored
// iframes have no such message or API, and replies are always plain text.
function createDialog(board,id) {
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
      add('waiting','正在回复…');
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

export class BoardRegions {
  constructor(board, iconButton) {
    this.board=board;
    this.items=new Map();
    this.layer=document.createElement('div');
    this.layer.className='board-region-layer';
    board.surface.before(this.layer);
    this.exit=document.createElement('button');
    this.exit.type='button';
    this.exit.className='board-region-exit';
    this.exit.textContent='退出互动';
    this.exit.setAttribute('aria-keyshortcuts','Escape');
    this.exit.hidden=true;
    this.exit.onclick=()=>this.leave(true);
    this.editButton=iconButton('互动区域','code-xml',()=>this.edit(),'用这段笔迹框住网页、游戏或三维场景');
    this.playButton=iconButton('进入互动','play',()=>this.enter(board.selected),'双击区域进入，Esc 退出');
    this.playButton.setAttribute('aria-keyshortcuts','Enter');
    board.editActions.prepend(this.exit,this.playButton,this.editButton);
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
    if (this.active && e.target!==this.exit && !this.active.frame.contains(e.target)) this.leave();
  };
  syncDialogs(pending,busy) {
    this.pending=pending;
    this.busy=busy;
    for (const item of this.items.values()) this.renderDialog(item);
  }
  renderDialog(item) {
    item.talk?.render(item.turns,this.pending?.id===item.id ? this.pending : null,this.busy);
  }
  leave(focus=false) {
    const item=this.active;
    if (!item) return;
    this.active=null;
    this.exit.hidden=true;
    item.frame.inert=true;
    item.port?.postMessage({type:'active',value:false});
    this.board.status();
    if(focus) this.board.surface.focus({preventScroll:true});
  }
  enter(id) {
    const item=this.items.get(id);
    if(!item || this.board.viewOnly || this.board.record.conflict) return;
    if(!item.ready) return this.board.webPages.report(item.failed?'区域加载失败，请检查内容。':'互动区域正在加载。',true);
    this.leave();
    this.active=item;
    this.exit.hidden=false;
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
    const item=[...this.items.values()].find(i=>!i.talk && i.frame.contentWindow===event.source);
    if(!item || item.port) return;
    const port=item.port=event.ports[0];
    port.onmessage=({data})=>{
      if(data==='ready' && !item.failed) item.ready=true;
      if(data==='error') this.fail(item);
      if(data==='exit' && this.active===item) this.leave(true);
    };
    try {
      const {html,three}=item.region;
      const source=three ? await loadThree() : null;
      if(this.items.get(item.id)!==item) return;
      port.postMessage({type:'start',html,three:source,outline:item.outline,paper:item.paper,
        safe:insideDisk(item.outline,item.w,item.h)});
      item.started=true;
    } catch { this.fail(item); }
  };
  mount(mark,box) {
    const {left,top,width,height}=box, scale=720/Math.max(width,height);
    const w=Math.max(1,Math.round(width*scale)), h=Math.max(1,Math.round(height*scale));
    const outline=mark.points.map(([x,y])=>[(x-left)/width*w,(top-y)/height*h]);
    const turns=dialogTurns(mark.region);
    if (turns && this.board.sendDialog) {
      const talk=createDialog(this.board,mark.id), {frame}=talk;
      frame.inert=true;
      frame.style.clipPath='polygon('+outline.map(([x,y])=>x/w*100+'% '+y/h*100+'%').join(',')+')';
      const item={id:mark.id,region:mark.region,frame,w,h,outline,talk,turns,ready:true};
      this.items.set(mark.id,item);
      this.layer.append(frame);
      return item;
    }
    const frame=document.createElement('iframe');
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
    this.layer.append(frame);
    return item;
  }
  draw(marks) {
    const {surface,scale}=this.board;
    const regions=new Map(marks.filter(m=>m.region).map(m=>[m.id,m]));
    for (const item of this.items.values()) {
      const m=regions.get(item.id);
      if (!m) this.remove(item);
      else if (item.region.html!==m.region.html || item.region.three!==m.region.three) {
        const turns=item.talk && dialogTurns(m.region);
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
      if (item.talk) {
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
    this.playButton.hidden=!enabled || !mark.region;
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
    const index=regionSamples.findIndex(s=>currentDialog ? dialogTurns(s) :
      s.html===mark.region?.html && !!s.three===!!mark.region.three);
    sample.value=mark.region ? index<0?'custom':String(index) : '0';
    const init=mark.region;
    caption.value=init?.title??'';
    source.value=currentDialog?'':init?.html??'';
    three.checked=!!init?.three;
    sample.onchange=()=>{ custom.hidden=sample.value!=='custom'; source.setCustomValidity(''); };
    sample.onchange();
    source.oninput=()=>source.setCustomValidity('');
    form.onsubmit=e=>{e.preventDefault(); apply(true);};
    const apply=keep=>{
      const region=sample.value==='custom' ? {title:caption.value.trim()||'互动网页',html:source.value,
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
      else if (!currentDialog || !dialogTurns(region)) next.region={...region};
      if(new TextEncoder().encode(JSON.stringify(doc)).length>800000) {
        sample.setCustomValidity('画板容量不足，请精简网页内容。');
        sample.reportValidity();
        sample.setCustomValidity('');
        return;
      }
      modal.close();
      board.setMode('select');
      board.commit(doc,next.id);
      if(keep) board.webPages.report('双击进入互动，按 Esc 或点区域外退出。',true);
    };
    modal.onkeydown=e=>e.stopPropagation();
    modal.onclose=()=>{ this.dialog=null; modal.remove(); };
    board.screenFrame.append(modal);
    modal.showModal();
  }
}
