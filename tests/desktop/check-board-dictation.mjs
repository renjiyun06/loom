// No microphone, paid speech service, user data or live model is used here.
// Chromium supplies synthetic audio to its real MediaRecorder.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempDisposableSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {boardOperation,pendingBoardChanges} from '../../src/tools/chat-boards.mjs';
import {createWorkspaceBoard,claimTurn,attachBoardSpeech,correctBoardSpeech,failTurn,finishTurn,workspaceBoard} from '../../src/tools/board-workspace.mjs';
import {boardContext} from '../../src/tools/board-context.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';
import spatialFormat from '../../src/web/spatial/project-format.js';

const temp=mkdtempDisposableSync(join(tmpdir(),'loom-dictation-'));
const businessRoot=temp.path;
const doc={title:'客厅布局',marks:[{id:'mDesk',type:'text',x:1,y:0,text:'桌子'}]};
const {id}=await createWorkspaceBoard(businessRoot,'cedar',doc);
const spatial=await createWorkspaceBoard(businessRoot,'cedar',{...doc,title:'三维布局',spatial:spatialFormat.blankSpatialProject()});
const chat=key=>boardOperation(businessRoot,'main',{operation:'create',message:'first',key,document:doc});
const c=chat('main'),other=chat('second');
boardOperation(businessRoot,'main',{operation:'save',id:other.id,baseRevision:1,document:{...other.document,title:'另一块'}},'user');
const messages=[{id:'msg',role:'assistant',sequence:1,text:['```loom-board',c.id,'```'].join('\n')}];
const turns=[],sent=[],audio=[],errors=[];
let transcript='只移动桌字',transcribing=false;
const bridge={
  state:()=>({messages,busy:false,boardIndex:[{id:c.id,messageId:'msg',sequence:1}]}),
  callQueue:()=>({waiting:[]}),toolbarStatus:()=>({}),
  submit(...args){sent.push(args);return 'ok';},
  dispatchBoard(token){turns.push({token,turn:claimTurn(businessRoot,token)});},
  startBoardDictation(file){
    assert.ok(statSync(file).size>32);
    const audioId=randomUUID();
    audio.push({file,audioId});
    return {audioId};
  },
  boardDictation(audioId){
    assert.ok(audio.some(item=>item.audioId===audioId));
    if (transcribing) return {state:'processing'};
    return {state:'completed',text:transcript};
  },
};
const loginSessions=new LoginSessions(':memory:');
const server=createServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port,token=loginSessions.issue(origin);
server.on('request',createHandler({origin,username:'test',passwordSalt:'00'.repeat(16),
  passwordHash:'00'.repeat(32),loginSessions,businessRoot},bridge));
const puppeteer=createRequire(join(root,'runtime/mermaid/package.json'))('puppeteer-core');
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true,
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
const page=await browser.newPage();
page.setDefaultTimeout(6500);
page.on('pageerror',e=>errors.push(e.message));
const snap=async name=>{
  if (process.env.LOOM_BOARD_SCREENSHOTS)
    await page.screenshot({path:join(process.env.LOOM_BOARD_SCREENSHOTS,name+'.png')});
};
try {
  const path=origin+'/api/board-dictation';
  const headers={Authorization:'Bearer '+token,Origin:origin};
  assert.equal((await fetch(path,{method:'POST',headers:{Origin:origin}})).status,401);
  assert.equal((await fetch(path,{method:'POST',headers:{...headers,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(path,{method:'POST',headers,body:'abc'})).status,415);
  assert.equal((await fetch(path,{method:'POST',headers:{...headers,'Content-Type':'audio/webm'}})).status,400);
  await page.setViewport({width:1280,height:800});
  await page.evaluateOnNewDocument((token,id)=>{
    const start=MediaRecorder.prototype.start;
    MediaRecorder.prototype.start=function(...args){window.currentRecorder=this;return start.apply(this,args);};
    localStorage.setItem('loom-web-session',token);
    localStorage.setItem('loom-board-played:main/'+id,'1');
  },token,c.id);
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const url=new URL(req.url());
    if (url.origin!==origin) return req.abort();
    if (url.pathname.startsWith('/api/') && !/^\/api\/(state|board-space|boards|board-dictation|messages)(\/|$)/.test(url.pathname))
      return req.respond({contentType:'application/json',body:'{}'});
    return req.continue();
  });
  const space='.bs-editor loom-chat-board', chatView='#messageList loom-chat-board';
  const noEditor=async()=>assert.equal(await page.$('.board-dictation textarea,.board-note-send,textarea[aria-label="画板说明"]'),null);
  const checkMic=async (selector,send='.bs-submit')=>{
    const appearance=button=>page.$eval(selector+' '+button,el=>{
      const css=getComputedStyle(el),icon=getComputedStyle(el.querySelector('svg'));
      return [css.color,css.opacity,icon.stroke,icon.strokeWidth,icon.width,icon.height];
    });
    assert.deepEqual(await appearance('.board-mic:enabled'),await appearance(send+':enabled'));
  };
  const record=async selector=>{
    await page.click(selector+' .board-mic');
    await page.waitForSelector(selector+' .board-mic-stop:enabled',{visible:true});
    await new Promise(resolve=>setTimeout(resolve,300));
  };
  const submit=(button='.board-mic-stop')=>Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/submit') && r.status()===202),
    page.click(space+' '+button),
  ]);
  const style=selector=>page.$eval(selector+' .recording',strip=>{
    const box=getComputedStyle(strip.parentElement.parentElement);
    const waves=[...strip.querySelectorAll('.recording-wave')].map(el=>{
      const bar=getComputedStyle(el.firstElementChild);
      return [el.childElementCount,bar.backgroundColor,bar.height,bar.borderRadius];
    });
    const buttons=[...strip.querySelectorAll('button')].map(el=>{
      const css=getComputedStyle(el),svg=el.querySelector('svg:not([hidden])'),icon=getComputedStyle(svg);
      return [el.offsetWidth,el.offsetHeight,css.backgroundColor,css.borderRadius,icon.width,icon.height,
        icon.stroke,icon.strokeWidth,svg.querySelector('use').getAttribute('href')];
    });
    return {waves,buttons,box:[box.backgroundColor,box.border,box.borderRadius,box.padding]};
  });
  const pause=async selector=>{
    const levels=()=>page.$$eval(selector+' .recording-wave span',els=>els.map(el=>el.style.transform));
    await page.waitForFunction(sel=>[...document.querySelectorAll(sel+' .recording-wave span')]
      .some(node=>node.style.transform!=='scaleY(0.15)'),{},selector);
    await page.click(selector+' .board-mic-toggle[aria-label="暂停录音"]');
    await page.waitForSelector(selector+' .board-mic-toggle[aria-label="继续录音"]',{visible:true});
    const frozen=await levels();
    assert.equal(frozen.length,48);
    await new Promise(resolve=>setTimeout(resolve,180));
    assert.deepEqual(await levels(),frozen);
  };
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForSelector(space+' .bs-submit:enabled',{visible:true});
  await checkMic(space);
  await snap('toolbar');
  await record(space);
  assert.ok(await page.$(space+' .bs-submit:disabled'));
  const boardStyle=await style(space);
  await snap('dictating');
  await pause(space);
  await snap('paused');
  assert.equal(audio.length,0);
  assert.ok(await page.$(space+' .bs-submit:disabled'));
  await page.click(space+' .board-mic-toggle');
  await page.waitForSelector(space+' .board-mic-toggle[aria-label="暂停录音"]');
  await page.click(space+' [aria-label="取消本段语音"]');
  await record(space);
  await page.evaluate(()=>window.currentRecorder.stop());
  await page.waitForSelector(space+' .board-dictation[data-error]',{visible:true});
  assert.equal(audio.length,0);
  assert.equal(turns.length,0);
  await noEditor();
  await page.$eval(space,b=>{
    const doc=structuredClone(b.record.doc);
    doc.marks[0].x=2;
    b.commit(doc,'mDesk');
  });
  await record(space);
  await pause(space);
  await submit();
  await page.waitForSelector(space+' .bs-submit[aria-busy=true]');
  await noEditor();
  assert.equal(audio.length,1);
  assert.ok(!existsSync(audio[0].file));
  assert.equal(turns.length,1);
  assert.equal(turns[0].turn.dictationId,audio[0].audioId);
  assert.equal(turns[0].turn.instruction,'');
  await snap('submitted');
  await page.reload();
  await page.waitForSelector(space+' .bs-submit[aria-busy=true]',{visible:true});
  await noEditor();
  assert.equal(turns.length,1);
  assert.equal(audio.length,1);
  const speech=attachBoardSpeech(businessRoot,turns[0].token,transcript);
  assert.deepEqual(speech,{instruction:transcript,speechFragments:[transcript]});
  assert.deepEqual(turns[0].turn.selectedIds,['mDesk']);
  assert.equal(turns[0].turn.document.marks[0].x,2);
  assert.equal(sent.length,0);
  failTurn(businessRoot,turns[0].token);
  await page.waitForSelector(space+' .bs-submit[data-icon=rotate-cw]');
  await noEditor();
  await page.$eval(space,b=>{
    const doc=structuredClone(b.record.doc);
    doc.marks[0].x=3;
    b.commit(doc,'mDesk');
  });
  await page.waitForSelector(space+' .bs-submit[data-icon=send]:enabled');
  await noEditor();
  await submit('.bs-submit');
  assert.equal(turns[1].turn.instruction,speech.instruction);
  assert.equal(turns[1].turn.document.marks[0].x,3);
  assert.deepEqual(turns[1].turn.speechFragments,speech.speechFragments);
  assert.equal(audio.length,1);
  const corrected=correctBoardSpeech(businessRoot,turns[1].token,['只移动桌子']);
  assert.equal(corrected,'只移动桌子');
  await noEditor();
  assert.equal(sent.length,0);
  await snap('corrected');
  await finishTurn(businessRoot,turns[1].token,turns[1].turn.document);
  await page.waitForSelector(space+' .bs-submit[data-icon=send]:enabled');
  await noEditor();
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').instruction,'');
  const latest=boardContext(businessRoot,{session:'cedar',action:'read',ref:{source:'space',id}});
  assert.equal(latest.boardContext.lastTurn.instruction,corrected);
  assert.equal(sent.length,0);
  await page.goto(origin+'/#chat');
  await page.waitForSelector(chatView+' [data-object=mDesk]',{visible:true});
  await page.click('#recordButton');
  await page.waitForSelector('#inlineVoice #toggleRecording:enabled',{visible:true});
  assert.deepEqual(boardStyle,await style('#inlineVoice'));
  await page.click('#cancelRecording');
  await page.type('#composer textarea','keep this draft');
  transcript='往左一点';
  transcribing=true;
  await record(chatView);
  const polled=page.waitForResponse(r=>r.url().includes('/board-dictation/') && r.ok());
  await page.click(chatView+' .board-mic-stop');
  await polled;
  await page.waitForSelector(chatView+' .board-mic:disabled[aria-busy=true]',{visible:true});
  await noEditor();
  assert.equal(sent.length,0);
  const posted=page.waitForResponse(r=>r.url().includes('/messages') && r.ok() && r.request().method()==='POST');
  transcribing=false;
  await posted;
  await page.waitForSelector(chatView+' .board-mic:enabled',{visible:true});
  await noEditor();
  await snap('chat-sent');
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],transcript);
  assert.equal(sent[0][3].id,c.id);
  assert.equal(sent[0][3].alsoChanged,undefined);
  assert.equal(pendingBoardChanges(businessRoot,'main')[0].id,other.id);
  assert.equal(await page.$eval('#composer textarea',n=>n.value),'keep this draft');
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForSelector(space+' .bs-submit:enabled');
  await checkMic(space);
  await record(space);
  await pause(space);
  await snap('phone-paused');
  assert.ok(await page.$eval(space,el=>{
    const r=el.getBoundingClientRect();
    return [...el.querySelectorAll('.recording button')].every(button=>{
      const b=button.getBoundingClientRect();
      return b.left>=r.left && b.right<=r.right && b.height>=40;
    });
  }));
  await page.click(space+' .board-mic-cancel');
  await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('blocked','NotAllowedError');};});
  await page.click(space+' .board-mic');
  await page.waitForSelector(space+' .board-dictation[data-error]',{visible:true});
  await noEditor();
  await snap('phone-denied');
  assert.equal(audio.length,2);
  assert.equal(turns.length,2);
  await page.goto(origin+'/');
  await page.waitForSelector('#composer');
  await page.goto(origin+'/#boards/cedar/'+spatial.id);
  const studio=space+'[data-spatial-inline]';
  await page.waitForSelector(studio+' .board-controls[data-collapsed] .board-mic:enabled',{visible:true});
  await checkMic(studio);
  await snap('spatial-toolbar');
  transcript='书卓移到窗边';
  await record(studio);
  await pause(studio);
  await snap('spatial-paused');
  await page.click(studio+' .board-mic-toggle');
  await submit();
  await page.waitForSelector(studio+' .bs-submit[aria-busy=true]');
  await noEditor();
  assert.equal(turns[2].turn.dictationId,audio[2].audioId);
  assert.deepEqual(turns[2].turn.selectedIds,[]);
  failTurn(businessRoot,turns[2].token);
  await page.waitForSelector(studio+' .bs-submit[data-icon=send]:enabled');
  assert.match(await page.$eval(studio+' .bs-message',el=>el.textContent),/请重新录音/);
  await record(studio);
  await submit();
  assert.equal(turns.length,4);
  assert.equal(turns[3].turn.dictationId,audio[3].audioId);
  attachBoardSpeech(businessRoot,turns[3].token,transcript);
  const corrected3d=correctBoardSpeech(businessRoot,turns[3].token,['书桌移到窗边']);
  assert.equal(corrected3d,'书桌移到窗边');
  await finishTurn(businessRoot,turns[3].token,turns[3].turn.document);
  await page.waitForSelector(studio+' .bs-submit[data-icon=send]:enabled');
  await noEditor();
  // An explicit voice request can archive in the same commit as the reply.
  transcript='把这块画板归档';
  await record(studio);
  assert.equal(await page.$('.bs-panel:has('+studio+') [aria-label="归档画板"]'),null);
  await submit();
  const last=turns[4];
  attachBoardSpeech(businessRoot,last.token,transcript);
  correctBoardSpeech(businessRoot,last.token,[transcript]);
  await finishTurn(businessRoot,last.token,last.turn.document,{summary:'已归档'},true);
  await page.waitForSelector(studio,{hidden:true});
  assert.ok(workspaceBoard(businessRoot,'cedar',spatial.id,'status').archivedAt);
  assert.equal(sent.length,1);
  assert.deepEqual(errors,[]);
  console.log('Passed Chat style parity, waveform, pause/resume, cancel, interruption, one-click confirmation (paused and recording), no transcript editor, correction, reload, retry, Chat isolation, 3D and phone fallback.');
} catch (error) {
  console.error(errors,await page.$$eval('loom-chat-board',nodes=>nodes.map(n=>[n.className,n.querySelector('.board-dictation')?.innerText,n.querySelector('textarea[aria-label="画板说明"]')?.value])));
  await snap('failure');
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  loginSessions.close();
  temp.remove();
}
