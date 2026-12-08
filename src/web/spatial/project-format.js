'use strict';
function validateSpatialProject(data){
  const require=ok=>{if(!ok)throw Error('invalid project');};
  const number=(v,min,max)=>Number.isFinite(v) && v>=min && v<=max;
  const idOK=id=>typeof id==='string' && /^[a-z0-9-]{1,80}$/i.test(id) && !Object.hasOwn(Object.prototype,id);
  const colorOK=c=>typeof c==='string' && /^#[0-9a-f]{6}$/i.test(c);
  require(data.version===2);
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
        require(o && ['arch','tree','cube','sphere','cone','cylinder'].includes(o.type) && colorOK(o.color) &&
          typeof o.name==='string' && o.name.trim() && o.name.length<=40);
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
if(typeof module!=='undefined' && module.exports)module.exports={validateSpatialProject,blankSpatialProject};
