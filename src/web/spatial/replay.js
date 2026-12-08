'use strict';
const StudioReplay = (() => {
  const $ = id => document.getElementById(id);
  const mix = (a,b,f) => a+(b-a)*f;
  const equal = (a,b) => a===b || JSON.stringify(a)===JSON.stringify(b);
  function interpolate(from,to,f) {
    const out={...from};
    for(const [key,next] of Object.entries(to)){
      const prev=from[key];
      if(key==='build') out.build=mix(prev,next,f);
      if(key==='view' && prev.mode===next.mode && prev.nav===next.nav){
        out.view={...prev,coords:prev.coords.map((n,i)=>mix(n,next.coords[i],f))};
      }
      if(key==='lesson' && prev.direction===next.direction){
        out.lesson={direction:next.direction,edge:mix(prev.edge,next.edge,f),offset:mix(prev.offset,next.offset,f)};
      }
      if(key==='ink'){
        out.ink=next.map(([id,count],i)=>[id,Math.round(mix(prev[i]?.[0]===id?prev[i][1]:0,count,f))]);
      }
      if(key==='items' && prev.length===next.length && prev.every((o,i)=>o.uid===next[i].uid)){
        out.items=prev.map((o,i)=>{
          const n={...o};
          for(const prop of ['x','y','z','angle','scale'])n[prop]=mix(o[prop],next[i][prop],f);
          return n;
        });
      }
    }
    return out;
  }
  function sampler(clip){
    let index=0,state=clip.start;
    return time=>{
      if(index && clip.frames[index-1].t>time){index=0;state=clip.start;}
      while(index<clip.frames.length && clip.frames[index].t<=time){
        state={...state,...clip.frames[index].patch};index++;
      }
      const next=clip.frames[index],begin=next && next.t-next.ease;
      if(next && next.ease>0 && time>begin){
        return [interpolate(state,next.patch,Math.min(1,(time-begin)/next.ease)),next.label];
      }
      return [state,index?clip.frames[index-1].label:clip.title];
    };
  }
  const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
  // Older boards may contain only the finished scene. Reveal their own geometry and strokes.
  function construction(state,lines) {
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
  function setup(api,demo){
    let own=null,draft=null,home=null,read=null,clip=demo,playing=false,time=0;
    let started=0,previousSample=0,lastState=null,playOrigin=0,playStart=0;
    const now=()=>performance.now()/1000;
    function ui(label){
      $('chapter').textContent=label || clip.title;
      $('clock').textContent=clock(time)+(draft?'':' / '+clock(clip.duration));
      $('scrub').max=draft?String(Math.max(.01,time)):String(clip.duration);
      $('scrub').value=String(time);
      $('scrub').disabled=Boolean(draft);
      $('play').textContent=playing?'暂停':time>=clip.duration?'重播':'播放';
      $('play').disabled=Boolean(draft);
      $('leave').hidden=!home;
      $('record').textContent=draft?'结束录制':'开始录制';
      $('record').disabled=Boolean(home);
      $('record').setAttribute('aria-pressed',String(Boolean(draft)));
      $('film').disabled=Boolean(draft);
      $('ownFilm').disabled=!own;
      api.playbackChanged?.();
    }
    function preview(){
      if(home)return;
      home=api.saveEditor();
      if(api.inline && !own)clip=construction(home.state,home.lines);
      api.lock(true);
      api.bindLines(clip.lines);
      read=sampler(clip);
    }
    function seek(t){
      preview();time=Math.min(clip.duration,Math.max(0,t));
      if(api.inline && time>=clip.duration){
        leave(true);return;
      }
      const [state,label]=read(time);
      api.apply(state);ui(label);
    }
    function leave(ended=false){
      if(!home)return;
      playing=false;
      api.lock(false);api.restoreEditor(home);home=null;read=null;time=ended?clip.duration:0;ui();
    }
    function capture(force=false){
      if(!draft)return;
      const t=now()-started;
      if(!force && t-previousSample<.09)return;
      const current=api.state(),patch={};
      for(const key of Object.keys(current))if(!equal(current[key],lastState[key]))patch[key]=current[key];
      const changed=Object.keys(patch);
      if(changed.length){
        api.collectLines(draft.lines,current.ink);
        const label=api.describe(patch,lastState);
        const prior=draft.frames.at(-1)?.t || 0;
        draft.frames.push({t,ease:Math.min(.18,t-previousSample,t-prior),label,patch});
        lastState=current;
      }
      previousSample=t;time=t;
      ui('录制中 · '+(draft.frames.at(-1)?.label || '开始绘制或搭建'));
    }
    function record(){
      if(draft){
        capture(true);draft.duration=Math.max(.1,time);
        own=draft;draft=null;clip=own;time=0;$('film').value='own';ui();return;
      }
      lastState=api.state();draft={title:'我的绘制过程',duration:0,start:lastState,lines:{},frames:[]};
      api.collectLines(draft.lines,lastState.ink);
      started=now();previousSample=0;time=0;ui('录制中 · 开始绘制或搭建');
    }
    $('record').onclick=record;
    $('leave').onclick=()=>leave();
    function scrub(t){playing=false;seek(t);}
    $('scrub').oninput=()=>scrub(Number($('scrub').value));
    $('play').onclick=()=>{
      if(playing){playing=false;seek(playStart+now()-playOrigin);return;}
      if(time>=clip.duration)time=0;
      playing=true;playStart=time;playOrigin=now();seek(time);
    };
    $('film').onchange=()=>{leave();clip=$('film').value==='own'&&own?own:demo;time=0;ui();};
    ui();
    return {
      capture,
      scrub,
      get status(){return {playing,preview:Boolean(home),recording:Boolean(draft),time,duration:clip.duration};},
      exit:()=>leave(),
      pause(){if(playing){playing=false;seek(playStart+now()-playOrigin);}},
      get playing(){return playing;},
      get previewing(){return Boolean(home);},
      tick(){
        if(draft){capture();return;}
        if(!playing)return;
        const t=playStart+now()-playOrigin;
        if(t>=clip.duration)playing=false;
        seek(t);
      },
      get own(){return own;},
      get recording(){return Boolean(draft);},
      load(stored){
        own=stored;clip=own || (api.inline?construction(api.state(),{}):demo);
        $('film').value=own?'own':'demo';time=0;ui();
      }
    };
  }
  return {setup};
})();
