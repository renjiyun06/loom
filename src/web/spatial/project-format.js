'use strict';
function validateSpatialProject(data){
  const require=ok=>{if(!ok)throw Error('invalid project');};
  const number=(v,min,max)=>Number.isFinite(v) && v>=min && v<=max;
  const idOK=id=>typeof id==='string' && /^[a-z0-9-]{1,80}$/i.test(id) && !Object.hasOwn(Object.prototype,id);
  const colorOK=c=>typeof c==='string' && /^#[0-9a-f]{6}$/i.test(c);
  require(data.version===2);
  require(data.paper===undefined || colorOK(data.paper));
  const models=data.models ?? {};
  require(typeof models==='object' && !Array.isArray(models));
  for(const [key,parts] of Object.entries(models)){
    require(idOK(key) && Array.isArray(parts) && parts.length>0 && parts.length<=128);
    for(const part of parts){
      require(part && (part.color===undefined || colorOK(part.color)) && (part.outline===undefined || typeof part.outline==='boolean'));
      require(part.unlit===undefined || typeof part.unlit==='boolean');
      require(Array.isArray(part.vertices) && part.vertices.length>=9 && part.vertices.length%3===0 &&
        part.vertices.every(n=>number(n,-100,100)));
      require(Array.isArray(part.indices) && part.indices.length>=3 && part.indices.length%3===0 &&
        part.indices.every(i=>Number.isInteger(i) && i>=0 && i<part.vertices.length/3));
    }
  }
  function checkLines(bank){
    require(bank && typeof bank==='object' && !Array.isArray(bank));
    for(const [id,s] of Object.entries(bank)){
      require(idOK(id) && s && colorOK(s.color) && ['scene','lesson'].includes(s.mode) && Array.isArray(s.points));
      require(s.brush===undefined || ['fine','pencil','ink','wash'].includes(s.brush));
      require(s.width===undefined || number(s.width,.001,2));
      require(s.normal===undefined || (Array.isArray(s.normal) && s.normal.length===3 && s.normal.every(n=>number(n,-1,1)) && Math.hypot(...s.normal)>.9));
      require(s.pressure===undefined || (Array.isArray(s.pressure) && s.pressure.length===s.points.length/3 && s.pressure.every(n=>number(n,0,1))));
      require(s.points.length>=3 && s.points.length%3===0 && s.points.every(n=>number(n,-100,100)));
    }
  }
  const channels=['style','build','view','lesson','items','ink'];
  function checkState(s,bank,complete){
    require(s && typeof s==='object' && !Array.isArray(s));
    require(Object.keys(s).every(k=>channels.includes(k)) && (!complete || channels.every(k=>Object.hasOwn(s,k))));
    if('style' in s)require(['natural','blueprint','clay','pencil','wash'].includes(s.style));
    if('build' in s)require(number(s.build,0,1));
    if('view' in s){
      const v=s.view;require(['scene','lesson'].includes(v.mode) && ['orbit','walk'].includes(v.nav) && (v.mode!=='lesson' || v.nav==='orbit'));
      require(Array.isArray(v.coords) && v.coords.length===11 && v.coords.every(Number.isFinite) && v.coords[5]>0);
    }
    if('lesson' in s)require(['diagonal','horizontal','vertical'].includes(s.lesson.direction) && number(s.lesson.edge,1,4) && number(s.lesson.offset,-95,95));
    if('items' in s){
      require(Array.isArray(s.items) && s.items.length<=80);
      for(const o of s.items){
        require(o && (o.type==='model' ? idOK(o.model) && Object.hasOwn(models,o.model) :
          ['arch','tree','cube','sphere','cone','cylinder'].includes(o.type)) && colorOK(o.color) &&
          typeof o.name==='string' && o.name.trim() && o.name.length<=40);
        require(o.fixed===undefined || typeof o.fixed==='boolean');
        require(number(o.x,-9,9) && number(o.y,0,6) && number(o.z,-7,7) && number(o.scale,.25,4) && number(o.angle,-180,180));
      }
      require(s.items.every(o=>idOK(o.uid)) && new Set(s.items.map(o=>o.uid)).size===s.items.length);
    }
    if('ink' in s){
      require(Array.isArray(s.ink) && s.ink.every(e=>Array.isArray(e) && e.length===2 && idOK(e[0]) && Object.hasOwn(bank,e[0]) &&
        Number.isInteger(e[1]) && number(e[1],0,bank[e[0]].points.length/3)));
      require(new Set(s.ink.map(e=>e[0])).size===s.ink.length);
    }
  }
  checkLines(data.lines);checkState(data.state,data.lines,true);
  const clip=data.recording;
  if(clip!=null){
    require(typeof clip.title==='string' && number(clip.duration,.001,Number.MAX_SAFE_INTEGER) && Array.isArray(clip.frames));
    checkLines(clip.lines);checkState(clip.start,clip.lines,true);
    if(clip.steps!==undefined) spatialReplaySteps(clip);
    let prior=0;
    for(const f of clip.frames){
      require(number(f.t,prior,clip.duration+.000001) && number(f.ease,0,f.t-prior+.000001) && typeof f.label==='string');
      checkState(f.patch,clip.lines,false);prior=f.t;
    }
  }
  return data;
}

function blankSpatialProject(){
  return {version:2,state:{style:'pencil',build:1,items:[],ink:[],
    lesson:{edge:2,direction:'diagonal',offset:0},
    view:{mode:'scene',nav:'orbit',coords:[.1,.95,-1.2,-.48,.48,16,0,1.6,5.7,0,0]}},lines:{},recording:null};
}
// Older boards may contain only the finished scene. Reveal their own geometry and strokes.
function spatialConstruction(state,lines) {
  const start={...state,build:0,items:[],ink:[]},frames=[];
  let t=0;
  if(state.build>0){
    t=4;frames.push({t,ease:t,label:'搭建庭院',patch:{build:state.build}});
  }
  state.items.forEach((item,i)=>{
    t+=Math.min(.55,5/state.items.length);
    frames.push({t,ease:0,label:'放置'+item.name,patch:{items:state.items.slice(0,i+1)}});
  });
  const batch=Math.max(1,Math.ceil(state.ink.length/40));
  for(let i=0;i<state.ink.length;i+=batch){
    const ease=Math.min(1.1,9/Math.ceil(state.ink.length/batch));t+=ease;
    frames.push({t,ease,label:'绘制空间笔迹',patch:{ink:state.ink.slice(0,i+batch)}});
  }
  return {title:'场景构建',start,lines,frames,duration:t+.65};
}

function spatialReplayClip(project) {
  return project.recording ?? spatialConstruction(project.state,project.lines);
}

// Time is stored in seconds in the camera recording and in milliseconds in board steps.
function spatialReplaySteps(clip) {
  const endMs=Math.min(Number.MAX_SAFE_INTEGER,Math.max(1,Math.round(clip.duration*1000)));
  let chapters=clip.steps;
  if(chapters===undefined) {
    chapters=[];
    for(const frame of clip.frames) {
      const end=Math.min(endMs,Math.round(frame.t*1000));
      if(end<=0)continue;
      const caption=frame.label.trim().slice(0,500) || '观察场景';
      const last=chapters.at(-1);
      if(last && (last.caption===caption || end<=last.endMs || chapters.length>=500))last.endMs=end;
      else chapters.push({caption,endMs:end});
    }
    if(!chapters.length)chapters.push({caption:clip.title.trim().slice(0,500) || '观察场景',endMs});
    chapters.at(-1).endMs=endMs;
  }
  if(!Array.isArray(chapters) || !chapters.length || chapters.length>500)throw Error('请提供 1 到 500 个回放步骤。');
  let startMs=0;
  const steps=chapters.map(chapter=>{
    const end=chapter?.endMs ?? startMs+chapter?.durationMs;
    if(typeof chapter?.caption!=='string' || !chapter.caption.trim() || chapter.caption.length>500 ||
       !Number.isSafeInteger(end) || end<=startMs || end>endMs ||
       (chapter.startMs!==undefined && chapter.startMs!==startMs) ||
       (chapter.durationMs!==undefined && chapter.durationMs!==end-startMs))
      throw Error('每步需要讲解文字和连续的播放时间（毫秒）。');
    // Frame labels delimit camera chapters, but only authored steps are narration.
    const step={caption:clip.steps===undefined?'':chapter.caption.trim(),startMs,durationMs:end-startMs};
    startMs=end;
    return step;
  });
  if(startMs!==endMs)throw Error('最后一步须覆盖整段录制。');
  return steps;
}
if(typeof module!=='undefined' && module.exports)module.exports={validateSpatialProject,blankSpatialProject,spatialReplayClip,spatialReplaySteps};
