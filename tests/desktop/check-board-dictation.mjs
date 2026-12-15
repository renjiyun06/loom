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
import {createWorkspaceBoard,claimTurn,failTurn,finishTurn,workspaceBoard} from '../../src/tools/board-workspace.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';

const temp=mkdtempDisposableSync(join(tmpdir(),'loom-dictation-'));
const businessRoot=temp.path;
const doc={title:'客厅布局',marks:[{id:'mDesk',type:'text',x:1,y:0,text:'桌子'}]};
const {id}=await createWorkspaceBoard(businessRoot,'cedar',doc);
const chat=key=>boardOperation(businessRoot,'main',{operation:'create',message:'first',key,document:doc});
const c=chat('main'),other=chat('second');
boardOperation(businessRoot,'main',{operation:'save',id:other.id,baseRevision:1,document:{...other.document,title:'另一块'}},'user');
const messages=[{id:'msg',role:'assistant',sequence:1,text:['```loom-board',c.id,'```'].join('\n')}];
const turns=[],sent=[],audio=[],errors=[];
let transcript='只移动桌子';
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
  const note=' .board-dictation textarea';
  const record=async selector=>{
    await page.click(selector+' .board-mic');
    await page.waitForSelector(selector+' .board-mic-stop',{visible:true});
    await new Promise(resolve=>setTimeout(resolve,300));
  };
  const waitText=(selector,text)=>page.waitForFunction((s,t)=>document.querySelector(s)?.value===t,{},selector+note,text);
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForSelector(space+' .bs-submit:enabled',{visible:true});
  await record(space);
  assert.ok(await page.$(space+' .bs-submit:disabled'));
  await snap('dictating');
  await page.click(space+' [aria-label="取消本段语音"]');
  assert.equal(audio.length,0);
  await page.$eval(space,b=>{
    const doc=structuredClone(b.record.doc);
    doc.marks[0].x=2;
    b.commit(doc,'mDesk');
  });
  await record(space);
  await page.click(space+' .board-mic-stop');
  await waitText(space,transcript);
  assert.equal(audio.length,1);
  assert.ok(!existsSync(audio[0].file));
  assert.equal(turns.length,0);
  assert.equal(sent.length,0);
  await snap('dictated');
  transcript='往左一点';
  await record(space);
  await page.click(space+' .board-mic');
  await waitText(space,'只移动桌子\n往左一点');
  await page.focus(space+note);
  await page.keyboard.press('End');
  await page.keyboard.sendCharacter('。');
  await page.reload();
  await page.waitForSelector(space+' .bs-submit:enabled');
  await waitText(space,'只移动桌子\n往左一点。');
  assert.equal(turns.length,0);
  const submit=()=>Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/submit') && r.status()===202),
    page.click(space+' .bs-submit'),
  ]);
  await submit();
  await page.waitForSelector(space+' .bs-submit[aria-busy=true]');
  assert.equal(turns[0].turn.instruction,'只移动桌子\n往左一点。');
  assert.deepEqual(turns[0].turn.selectedIds,['mDesk']);
  assert.equal(turns[0].turn.document.marks[0].x,2);
  assert.equal(sent.length,0);
  failTurn(businessRoot,turns[0].token);
  await page.waitForSelector(space+' .bs-submit[data-icon=rotate-cw]');
  await waitText(space,turns[0].turn.instruction);
  await page.$eval(space,b=>{
    const doc=structuredClone(b.record.doc);
    doc.marks[0].x=3;
    b.commit(doc,'mDesk');
  });
  await page.waitForSelector(space+' .bs-submit[data-icon=send]:enabled');
  await waitText(space,turns[0].turn.instruction);
  await submit();
  assert.equal(turns[1].turn.instruction,turns[0].turn.instruction);
  assert.equal(turns[1].turn.document.marks[0].x,3);
  await finishTurn(businessRoot,turns[1].token,turns[1].turn.document);
  await page.waitForSelector(space+' .bs-submit[data-icon=send]:enabled');
  await waitText(space,'');
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').instruction,'');
  await page.goto(origin+'/#chat');
  await page.waitForSelector(chatView+' [data-object=mDesk]',{visible:true});
  await page.type('#composer textarea','keep this draft');
  await record(chatView);
  await page.click(chatView+' .board-mic-stop');
  await waitText(chatView,transcript);
  assert.equal(sent.length,0);
  await snap('chat-dictated');
  await page.click(chatView+' .board-note-send');
  await waitText(chatView,'');
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],transcript);
  assert.equal(sent[0][3].id,c.id);
  assert.equal(sent[0][3].alsoChanged,undefined);
  assert.equal(pendingBoardChanges(businessRoot,'main')[0].id,other.id);
  assert.equal(await page.$eval('#composer textarea',n=>n.value),'keep this draft');
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForSelector(space+' .bs-submit:enabled');
  await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('blocked','NotAllowedError');};});
  await page.click(space+' .board-mic');
  await page.waitForSelector(space+' .board-dictation[data-error]',{visible:true});
  await page.type(space+note,'keep');
  await snap('phone-draft');
  assert.equal(turns.length,2);
  assert.deepEqual(errors,[]);
  console.log('Passed board speech, cancel, editable draft, reload, frozen submission, retry, Chat isolation and phone fallback.');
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
