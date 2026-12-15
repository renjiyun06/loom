// A board can appear in several Chat views. They share one unsent note, scoped
// by source/session/board. Stopping the microphone only populates that note.
const drafts=new Map();
let capture;
const storageKey=key=>'loom:board-note:'+key;
const release=stream=>stream?.getTracks().forEach(track=>track.stop());

function load(key) {
  if (!drafts.has(key)) {
    let saved;
    try { saved=JSON.parse(sessionStorage.getItem(storageKey(key))); } catch {}
    drafts.set(key,{key,text:saved?.text??'',audioId:saved?.audioId,sent:saved?.sent,
      restored:saved?.restored,views:new Set()});
  }
  return drafts.get(key);
}

function render(draft) {
  const {key,text,audioId,sent,restored}=draft;
  try {
    if (text || audioId || sent || restored) sessionStorage.setItem(storageKey(key),JSON.stringify({text,audioId,sent,restored}));
    else sessionStorage.removeItem(storageKey(key));
  } catch {}
  for (const view of draft.views) view();
}

function stopCapture(cancel) {
  const current=capture;
  if (!current) return;
  capture=null;
  const {draft,recorder,stream}=current;
  clearInterval(current.timer);
  current.cancelled=cancel;
  draft.phase=cancel?'':'transcribing';
  if (recorder && recorder.state!=='inactive') recorder.stop();
  release(stream);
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
        draft.text=[draft.text,result.text.trim()].filter(Boolean).join('\n');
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
  if (capture?.draft===draft) return stopCapture(!capture.recorder);
  draft.error='';
  if (capture || !window.dispatchEvent(new Event('loom-board-mic',{cancelable:true}))) {
    draft.error='请先结束另一段录音。';
    return render(draft);
  }
  const current=capture={draft};
  draft.phase='starting';
  render(draft);
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw new Error('请用 HTTPS 或本机地址打开麦克风，也可以直接输入文字。');
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if (capture!==current) return release(stream);
    current.stream=stream;
    const mimeType=['audio/webm;codecs=opus','audio/mp4','audio/webm','audio/ogg;codecs=opus']
      .find(type=>MediaRecorder.isTypeSupported?.(type));
    const recorder=current.recorder=new MediaRecorder(stream,mimeType?{mimeType}:undefined);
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
    draft.phase='recording';
    draft.seconds=0;
    current.timer=setInterval(()=>{
      draft.seconds++;
      render(draft);
    },1000);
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
  const mic=button('给画板添加语音说明','mic',()=>start(draft,api));
  mic.classList.add('board-mic');
  const panel=document.createElement('div'), status=document.createElement('span');
  panel.className='board-dictation';
  panel.hidden=true;
  status.setAttribute('role','status');
  const input=document.createElement('textarea');
  input.setAttribute('aria-label','画板说明');
  input.placeholder='补充说明，随画板一起发送';
  input.rows=1;
  input.maxLength=8000;
  input.oninput=()=>{
    draft.text=input.value;
    draft.sent=null;
    draft.error='';
    render(draft);
  };
  const done=button('完成录音',null,()=>stopCapture(false));
  done.className='board-mic-stop';
  const cancel=button('取消录音','x',()=>{
    if (capture?.draft===draft) return stopCapture(true);
    if (draft.phase) {
      draft.controller?.abort();
      return;
    }
    draft.text='';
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
      draft.text='';
    } catch (error) {draft.error=error.message;}
    finally {draft.phase='';render(draft);}
  });
  submit.classList.add('board-note-send');
  panel.append(status,input,done,cancel);
  if (send) panel.append(submit);
  let locked=false,lastBusy=false;
  function update() {
    const {phase,seconds,text,error}=draft;
    const recording=phase==='recording', active=recording || phase==='starting';
    const working=active || phase==='transcribing';
    if (lastBusy!==working) {
      lastBusy=working;
      onBusy?.(working);
    }
    const timer=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    const message=recording?'录音中 '+timer:phase==='starting'?'正在打开麦克风…':
      phase==='transcribing'?'正在转写…':phase==='sending'?'正在发送…':
      text.length>8000?'说明超过 8000 字，请删减后发送。':error;
    panel.hidden=!(text || message || input===document.activeElement);
    panel.toggleAttribute('data-error',Boolean(error || text.length>8000));
    mic.disabled=locked || Boolean(phase && !active);
    mic.setAttribute('aria-pressed',String(active));
    mic.setAttribute('aria-label',recording?'结束录音并转写':active?'取消打开麦克风':text?'追加语音说明':'给画板添加语音说明');
    status.textContent=message || '';
    status.hidden=!message;
    done.hidden=!recording;
    cancel.disabled=locked || phase==='sending';
    const label=working?'取消本段语音':'清除画板说明';
    cancel.setAttribute('aria-label',label);
    if (input.value!==text) input.value=text;
    input.hidden=working;
    input.readOnly=locked || phase==='sending';
    submit.hidden=working;
    submit.disabled=Boolean(phase || !text.trim() || text.length>8000);
  }
  return {mic,panel,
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
    get working(){return Boolean(draft.phase);},
    lock(value){locked=value;update();},
    submitted(revision){draft.sent=revision;render(draft);},
    sync(result){
      // The server keeps the submitted note through failure and reload. A
      // successful return clears only the note belonging to that submission.
      if (result.instructionRevision && result.instructionRevision!==draft.restored) {
        draft.restored=result.instructionRevision;
        if (!draft.text && !draft.phase) draft.text=result.instruction;
        if (draft.text.trim()===result.instruction) draft.sent=result.instructionRevision;
      }
      if (result.state==='failed') draft.sent=null;
      if (result.state==='idle' && result.instructionRevision===null) {
        if (draft.sent && result.revision>draft.sent) {
          draft.text='';draft.sent=null;draft.error='';
        }
        draft.restored=null;
      }
      render(draft);
    },
  };
}
