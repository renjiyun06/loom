// One capture per page. Multiple views of the same Chat board share its controls.
const sessions=new Map();
let capture;

function render(session) {
  for (const view of session.views) view();
}

function stopCapture(confirm=false) {
  const current=capture;
  if (!current) return;
  capture=null;
  const {session,recorder}=current;
  current.confirmed=confirm && Boolean(recorder && recorder.state!=='inactive');
  session.phase=current.confirmed?'sending':'';
  try { if (recorder && recorder.state!=='inactive') recorder.stop(); }
  catch {
    current.confirmed=false;
    session.phase='';
  }
  if (confirm && !current.confirmed) session.error='录音中断，请重新录音。';
  LoomVoiceRecorder.release(current);
  render(session);
}
window.addEventListener('pagehide',()=>stopCapture());
window.addEventListener('hashchange',()=>stopCapture());
window.addEventListener('loom-chat-mic',event=>{if (capture) event.preventDefault();});

// Chat boards send text with the board reference. Independent boards hand
// the audio directly to their worker and never wait for transcription here.
export async function transcribeBoardNote(api,audio,signal) {
  const {audioId}=await api('board-dictation',{method:'POST',body:audio,signal});
  if (!audioId) throw new Error('录音未能转写，请重新录音。');
  const deadline=Date.now()+10*60*1000;
  while (Date.now()<deadline) {
    signal.throwIfAborted();
    let result;
    try { result=await api('board-dictation/'+audioId,{signal}); }
    catch (error) {
      if (!(error.network || error.status>=500)) throw error;
      // Poll the existing job after a temporary disconnect. Never re-upload.
    }
    if (result?.state==='completed') {
      const text=result.text?.trim().replace(/\r\n?/g,'\n');
      if (!text) throw new Error('没听清，请重新录音。');
      if (text.length>8000) throw new Error('录音过长，请缩短后重试。');
      return text;
    }
    if (result?.error || ['unknown','failed'].includes(result?.state))
      throw new Error(result.error || '转写未完成，请重新录音。');
    await new Promise(resolve=>setTimeout(resolve,1500));
  }
  throw new Error('转写超时，请重新录音。');
}

async function start(session,send) {
  if (session.phase) return;
  session.error='';
  if (capture || !window.dispatchEvent(new Event('loom-board-mic',{cancelable:true}))) {
    session.error='请先结束另一段录音。';
    return render(session);
  }
  const current=capture={session,levels:new Uint8Array(48)};
  session.phase='starting';
  render(session);
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
      throw new Error('请用 HTTPS 或本机地址打开麦克风。');
    LoomVoiceRecorder.prepare(current);
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if (capture!==current) return LoomVoiceRecorder.releaseStream(stream);
    current.stream=stream;
    const recorder=current.recorder=LoomVoiceRecorder.create(stream);
    const chunks=[];
    recorder.ondataavailable=e=>{if (e.data.size) chunks.push(e.data);};
    const interrupted=()=>{
      if (capture!==current && !current.confirmed) return;
      session.error='录音中断，请重新录音。';
      current.confirmed=false;
      if (capture===current) stopCapture();
      else {session.phase='';render(session);}
    };
    recorder.onerror=interrupted;
    recorder.onstop=async()=>{
      // A lost microphone or a cancelled recording is never a confirmation.
      if (capture===current) return interrupted();
      if (!current.confirmed) return;
      current.confirmed=false;
      try {
        const audio=new Blob(chunks,{type:chunks[0]?.type || recorder.mimeType || 'audio/webm'});
        if (!audio.size) throw new Error('没有录到声音，请重新录音。');
        await send(audio);
      } catch (error) {session.error=error.message;}
      finally {session.phase='';render(session);}
    };
    recorder.start();
    current.phase=session.phase='recording';
    LoomVoiceRecorder.startMeter(current,current.levels,()=>{
      for (const view of session.views) view.wave(current.levels);
    });
    render(session);
  } catch (error) {
    if (capture!==current) return;
    session.error=error.name==='NotAllowedError'?'麦克风未获授权。':
      error.name==='Error'?error.message:'麦克风不可用。';
    stopCapture();
  }
}

function button(label,icon,click) {
  const result=document.createElement('button');
  result.type='button';
  result.className='board-icon';
  result.setAttribute('aria-label',label);
  result.append(LoomIcons.create(icon));
  result.onclick=click;
  return result;
}

export function boardDictation(key,{send,onBusy,showSending=false}) {
  if (!sessions.has(key)) sessions.set(key,{views:new Set()});
  const session=sessions.get(key);
  const mic=button('给画板添加语音说明','mic',async()=>{
    const focused=mic===document.activeElement;
    await start(session,send);
    if (focused && document.activeElement===document.body) controls?.toggle.focus({preventScroll:true});
  });
  mic.classList.add('board-mic');
  const micIcon=mic.firstChild;
  const trigger=document.createElement('div');
  trigger.className='workspace-voice board-voice';
  trigger.append(mic);
  let controls;
  function showRecorder() {
    const {strip,cancel,toggle,confirm,pause,resume}=LoomVoiceRecorder.controls();
    cancel.classList.add('board-mic-cancel');
    toggle.classList.add('board-mic-toggle');
    confirm.classList.add('board-mic-stop');
    confirm.setAttribute('aria-label','完成录音并提交画板');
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
    cancel.onclick=()=>{if(capture?.session===session) stopCapture();};
    confirm.onclick=()=>{if(capture?.session===session) stopCapture(true);};
    toggle.onclick=()=>{
      if(capture?.session!==session || !capture.recorder) return;
      try {
        LoomVoiceRecorder.togglePause(capture);
        session.phase=capture.phase;
        session.error='';
      } catch { session.error='无法暂停或继续录音，请重试。'; }
      render(session);
    };
    trigger.append(frame);
    return {frame,strip,bars,cancel,toggle,confirm,pause,resume};
  }
  const panel=document.createElement('div'),status=document.createElement('span');
  panel.className='board-dictation';
  panel.hidden=true;
  status.setAttribute('role','status');
  const dismiss=button('关闭录音提示','x',()=>{session.error='';render(session);});
  panel.append(status,dismiss);
  let locked=false,lastBusy=false;
  function update() {
    const {phase,error}=session;
    const paused=phase==='paused',starting=phase==='starting';
    const active=phase==='recording' || paused || starting;
    const working=Boolean(phase);
    if (lastBusy!==working) {
      lastBusy=working;
      onBusy?.(working);
    }
    panel.hidden=!error;
    panel.toggleAttribute('data-error',Boolean(error));
    status.textContent=error || '';
    mic.disabled=locked || working;
    mic.setAttribute('aria-label',phase==='sending'?'正在发送画板':'给画板添加语音说明');
    if (showSending && phase==='sending') {
      if (mic.firstChild===micIcon) mic.replaceChildren(LoomLoading.icon());
      mic.setAttribute('aria-busy','true');
    } else if (mic.firstChild!==micIcon) {
      mic.replaceChildren(micIcon);
      mic.removeAttribute('aria-busy');
    }
    mic.hidden=active;
    trigger.toggleAttribute('data-recording',active);
    if (active) {
      controls??=showRecorder();
      const {strip,toggle,confirm,pause,resume}=controls;
      strip.setAttribute('aria-busy',String(starting));
      strip.setAttribute('aria-label',starting?'正在打开麦克风':paused?'录音已暂停':'录音中');
      toggle.disabled=starting;
      confirm.disabled=starting || locked;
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
  }
  update.wave=levels=>{if(controls) LoomVoiceRecorder.drawWaveform(controls.bars,levels);};
  return {trigger,panel,
    connect(){
      session.views.add(update);
      update();
    },
    disconnect(){
      session.views.delete(update);
      if (!session.views.size && capture?.session===session) stopCapture();
    },
    get working(){return Boolean(session.phase);},
    lock(value){locked=value;update();},
  };
}
