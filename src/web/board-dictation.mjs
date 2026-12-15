// A board can appear in several Chat views. They share one unsent note, scoped
// by source/session/board. Stopping the microphone only populates that note.
const drafts=new Map();
let capture;
const storageKey=key=>'loom:board-note:'+key;

// The mask follows textarea (UTF-16) offsets. New typing, replacements and
// pasted text are protected. Only unedited speech can be corrected on send.
function edit(draft,text,selection) {
  const old=draft.text;
  let start=0,end=0;
  const head=selection?.start??old.length,tail=old.length-(selection?.end??0);
  while(start<head && old[start]===text[start]) start++;
  while(end<Math.min(tail,Math.min(old.length,text.length)-start) && old.at(-1-end)===text.at(-1-end)) end++;
  // A replacement may share a high/low surrogate with the old character.
  if (start && /[\uD800-\uDBFF]/.test(text[start-1])) start--;
  if (end && /[\uDC00-\uDFFF]/.test(text[text.length-end])) end--;
  const mask=draft.mask.padEnd(old.length,'0');
  draft.mask=mask.slice(0,start)+'0'.repeat(text.length-start-end)+mask.slice(old.length-end);
  draft.text=text;
}

function speechRanges(draft) {
  const start=draft.text.length-draft.text.trimStart().length;
  const end=draft.text.trimEnd().length;
  return Array.from(draft.mask.slice(start,end).matchAll(/1+/g),
    match=>[match.index,match.index+match[0].length]);
}

function replaceInstruction(draft,text,ranges=[]) {
  draft.text=text;
  const mask=Array(text.length).fill('0');
  for (const [start,end] of ranges) mask.fill('1',start,end);
  draft.mask=mask.join('');
}

function load(key) {
  if (!drafts.has(key)) {
    let saved;
    try { saved=JSON.parse(sessionStorage.getItem(storageKey(key))); } catch {}
    drafts.set(key,{key,text:saved?.text??'',mask:saved?.mask??'',audioId:saved?.audioId,sent:saved?.sent,
      restored:saved?.restored,views:new Set()});
  }
  return drafts.get(key);
}

function render(draft) {
  const {key,text,mask,audioId,sent,restored}=draft;
  try {
    if (text || audioId || sent || restored) sessionStorage.setItem(storageKey(key),JSON.stringify({text,mask,audioId,sent,restored}));
    else sessionStorage.removeItem(storageKey(key));
  } catch {}
  for (const view of draft.views) view();
}

function stopCapture(cancel) {
  const current=capture;
  if (!current) return;
  capture=null;
  const {draft,recorder}=current;
  current.cancelled=cancel;
  draft.phase=cancel?'':'transcribing';
  try { if (recorder && recorder.state!=='inactive') recorder.stop(); }
  catch {
    current.cancelled=true;
    draft.phase='';
    if (!cancel) draft.error='录音中断，请重试。';
  }
  LoomVoiceRecorder.release(current);
  render(draft);
}
window.addEventListener('pagehide',()=>stopCapture(true));
window.addEventListener('hashchange',()=>stopCapture(true));
window.addEventListener('loom-chat-mic',event=>{if (capture) event.preventDefault();});

async function transcribe(draft,api,blob) {
  const controller=new AbortController(), signal=controller.signal;
  draft.controller=controller;
  draft.phase='transcribing';
  render(draft);
  try {
    if (blob) {
      if (!blob.size) throw new Error('没有录到声音，请重试。');
      const receipt=await api('board-dictation',{method:'POST',body:blob,signal});
      if (signal.aborted) return;
      draft.audioId=receipt.audioId;
      render(draft);
    }
    if (!draft.audioId) throw new Error('录音未能转写，请重试。');
    const deadline=Date.now()+10*60*1000;
    while (!signal.aborted) {
      let result;
      try { result=await api('board-dictation/'+draft.audioId,{signal}); }
      catch (error) {
        // A temporary disconnect must never upload the same audio again.
        if (!(error.network || error.status>=500) || Date.now()>deadline) throw error;
        await new Promise(resolve=>setTimeout(resolve,2500));
        continue;
      }
      if (signal.aborted) return;
      if (result.state==='completed') {
        if (!result.text?.trim()) throw new Error('没听清，请重新录音或输入文字。');
        const speech=result.text.trim().replace(/\r\n?/g,'\n');
        const prefix=draft.text?draft.text+'\n':'';
        draft.mask=draft.mask.padEnd(prefix.length,'0')+'1'.repeat(speech.length);
        draft.text=prefix+speech;
        draft.sent=null;
        break;
      }
      if (result.error || ['unknown','failed'].includes(result.state))
        throw new Error(result.error || '转写未完成，请重新录音或输入文字。');
      if (Date.now()>deadline) throw new Error('转写超时，请核对录音后再试。');
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
  } catch (error) {
    if (!signal.aborted) draft.error=error.message;
  } finally {
    if (draft.controller===controller) {
      draft.controller=null;
      draft.audioId=null;
      draft.phase='';
      render(draft);
    }
  }
}

async function start(draft,api) {
  if (draft.phase) return;
  draft.error='';
  if (capture || !window.dispatchEvent(new Event('loom-board-mic',{cancelable:true}))) {
    draft.error='请先结束另一段录音。';
    return render(draft);
  }
  const current=capture={draft,levels:new Uint8Array(48)};
  draft.phase='starting';
  render(draft);
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw new Error('请用 HTTPS 或本机地址打开麦克风，也可以直接输入文字。');
    LoomVoiceRecorder.prepare(current);
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if (capture!==current) return LoomVoiceRecorder.releaseStream(stream);
    current.stream=stream;
    const recorder=current.recorder=LoomVoiceRecorder.create(stream);
    const chunks=[];
    recorder.ondataavailable=e=>{if (e.data.size) chunks.push(e.data);};
    recorder.onerror=()=>{
      if (capture!==current) return;
      draft.error='录音中断，请重试。';
      stopCapture(true);
    };
    recorder.onstop=()=>{
      if (capture===current) stopCapture(false);
      if (!current.cancelled)
        void transcribe(draft,api,new Blob(chunks,{type:chunks[0]?.type || recorder.mimeType || 'audio/webm'}));
    };
    recorder.start();
    current.phase=draft.phase='recording';
    LoomVoiceRecorder.startMeter(current,current.levels,()=>{
      for (const view of draft.views) view.wave(current.levels);
    });
    render(draft);
  } catch (error) {
    if (capture!==current) return;
    draft.error=error.name==='NotAllowedError'?'麦克风未获授权，可直接输入文字。':
      error.name==='Error'?error.message:'麦克风不可用，可直接输入文字。';
    stopCapture(true);
  }
}

function button(label,icon,click) {
  const result=document.createElement('button');
  result.type='button';
  result.className='board-icon';
  result.setAttribute('aria-label',label);
  if (icon) result.append(LoomIcons.create(icon));
  else result.textContent=label;
  result.onclick=click;
  return result;
}

export function boardDictation(key,api,{send,onBusy}={}) {
  const draft=load(key);
  const mic=button('给画板添加语音说明','mic',async()=>{
    const focused=mic===document.activeElement;
    await start(draft,api);
    if (focused && document.activeElement===document.body) controls?.toggle.focus({preventScroll:true});
  });
  mic.classList.add('board-mic');
  const trigger=document.createElement('div');
  trigger.className='workspace-voice board-voice';
  trigger.append(mic);
  let controls;
  function showRecorder() {
    const {strip,cancel,toggle,confirm,pause,resume}=LoomVoiceRecorder.controls();
    cancel.classList.add('board-mic-cancel');
    toggle.classList.add('board-mic-toggle');
    confirm.classList.add('board-mic-stop');
    confirm.setAttribute('aria-label','完成录音并转写');
    cancel.setAttribute('aria-label','取消本段语音');
    const frame=document.createElement('div'),group=document.createElement('div');
    frame.className='board-voice-frame';
    group.className='voice-strip-controls';
    group.append(strip);
    frame.append(group);
    const bars=[...strip.querySelectorAll('.recording-wave')].flatMap(wave=>{
      const items=Array.from({length:24},()=>document.createElement('span'));
      wave.replaceChildren(...items);
      return items;
    });
    cancel.onclick=()=>{if(capture?.draft===draft) stopCapture(true);};
    confirm.onclick=()=>{if(capture?.draft===draft) stopCapture(false);};
    toggle.onclick=()=>{
      if(capture?.draft!==draft || !capture.recorder) return;
      try {
        LoomVoiceRecorder.togglePause(capture);
        draft.phase=capture.phase;
        draft.error='';
      } catch { draft.error='无法暂停或继续录音，请重试。'; }
      render(draft);
    };
    trigger.append(frame);
    return {frame,strip,bars,cancel,toggle,confirm,pause,resume};
  }
  const panel=document.createElement('div'), status=document.createElement('span');
  panel.className='board-dictation';
  panel.hidden=true;
  status.setAttribute('role','status');
  const input=document.createElement('textarea');
  input.setAttribute('aria-label','画板说明');
  input.placeholder='补充说明，随画板一起发送';
  input.rows=1;
  input.maxLength=8000;
  let selection;
  input.onbeforeinput=event=>{
    selection=event.inputType.startsWith('insert')?{start:input.selectionStart,end:input.selectionEnd}:null;
  };
  input.oninput=()=>{
    edit(draft,input.value,selection);
    selection=null;
    draft.sent=null;
    draft.error='';
    render(draft);
  };
  const cancel=button('清除画板说明','x',()=>{
    if (draft.phase) {
      draft.controller?.abort();
      return;
    }
    replaceInstruction(draft,'');
    draft.error='';
    draft.sent=null;
    render(draft);
  });
  const submit=button('将说明和这块画板发到会话','send',async()=>{
    if (draft.phase || !draft.text.trim() || !send) return;
    draft.phase='sending';
    draft.error='';
    render(draft);
    try {
      await send(draft.text.trim());
      replaceInstruction(draft,'');
    } catch (error) {draft.error=error.message;}
    finally {draft.phase='';render(draft);}
  });
  submit.classList.add('board-note-send');
  panel.append(status,input,cancel);
  if (send) panel.append(submit);
  let locked=false,lastBusy=false;
  function update() {
    const {phase,text,error}=draft;
    const paused=phase==='paused', starting=phase==='starting';
    const active=phase==='recording' || paused || starting;
    const working=active || phase==='transcribing';
    if (lastBusy!==working) {
      lastBusy=working;
      onBusy?.(working);
    }
    const message=phase==='transcribing'?'正在转写…':phase==='sending'?'正在发送…':
      text.length>8000?'说明超过 8000 字，请删减后发送。':error;
    panel.hidden=active?!error:!(text || message || input===document.activeElement);
    panel.toggleAttribute('data-error',Boolean(error || text.length>8000));
    mic.disabled=locked || Boolean(phase);
    mic.setAttribute('aria-label',text?'追加语音说明':'给画板添加语音说明');
    mic.hidden=active;
    trigger.toggleAttribute('data-recording',active);
    if (active) {
      controls??=showRecorder();
      const {strip,toggle,confirm,pause,resume}=controls;
      strip.setAttribute('aria-busy',String(starting));
      strip.setAttribute('aria-label',starting?'正在打开麦克风':paused?'录音已暂停':'录音中');
      toggle.disabled=confirm.disabled=starting;
      toggle.setAttribute('aria-label',paused?'继续录音':'暂停录音');
      pause.toggleAttribute('hidden',paused);
      resume.toggleAttribute('hidden',!paused);
      update.wave(capture.levels);
    } else if (controls) {
      const focused=controls.frame.contains(document.activeElement);
      controls.frame.remove();
      controls=null;
      if (focused && !mic.disabled) mic.focus({preventScroll:true});
    }
    status.textContent=message || '';
    status.hidden=!message;
    cancel.hidden=active;
    cancel.disabled=locked || phase==='sending';
    const label=phase==='transcribing'?'取消转写':'清除画板说明';
    cancel.setAttribute('aria-label',label);
    if (input.value!==text) input.value=text;
    input.hidden=working;
    input.readOnly=locked || phase==='sending';
    submit.hidden=working;
    submit.disabled=Boolean(phase || !text.trim() || text.length>8000);
  }
  update.wave=levels=>{if(controls) LoomVoiceRecorder.drawWaveform(controls.bars,levels);};
  return {trigger,panel,
    connect(){
      draft.views.add(update);
      if (draft.audioId && !draft.controller) void transcribe(draft,api);
      update();
    },
    disconnect(){
      draft.views.delete(update);
      if (!draft.views.size && capture?.draft===draft) stopCapture(true);
    },
    get text(){return draft.text.trim();},
    get speechRanges(){return speechRanges(draft);},
    get working(){return Boolean(draft.phase);},
    lock(value){locked=value;update();},
    submitted(revision){draft.sent=revision;render(draft);},
    sync(result){
      // The server keeps the submitted note through failure and reload. A
      // successful return clears only the note belonging to that submission.
      if (result.instructionRevision && result.instructionRevision!==draft.restored) {
        draft.restored=result.instructionRevision;
        const text=result.correctedInstruction??result.instruction;
        if (!draft.text && !draft.phase) replaceInstruction(draft,text,result.speechRanges);
        if (draft.text.trim()===text) draft.sent=result.instructionRevision;
      }
      if (draft.sent && draft.sent===result.instructionRevision && result.correctedInstruction)
        replaceInstruction(draft,result.correctedInstruction);
      if (result.state==='failed') draft.sent=null;
      if (result.state==='idle' && result.instructionRevision===null) {
        if (draft.sent && result.revision>draft.sent) {
          replaceInstruction(draft,'');draft.sent=null;draft.error='';
        }
        draft.restored=null;
      }
      render(draft);
    },
  };
}
