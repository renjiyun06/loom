import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {root} from '../../src/tools/paths.mjs';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {boardOperation} from '../../src/tools/chat-boards.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';

const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'loom-spatial-'));
const sessions=new LoginSessions(':memory:'), server=http.createServer();
const run=req=>boardOperation(fixture,'main',req);
const board=run({operation:'create',message:'one',key:'spatial',preset:'spatial'});
const messages=[{id:'one',role:'assistant',sequence:1,text:['```loom-board',board.id,'```'].join('\n')}];
const bridge={state:()=>({messages,busy:false,boardIndex:[],nextBefore:null}),history:()=>({messages:[],nextBefore:null}),
  toolbarStatus:()=>({}),callQueue:()=>({waiting:[]})};
bridge.forChat=()=>bridge;
let browser;
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  server.on('request',createHandler({origin,username:'loom',passwordSalt:'00'.repeat(16),passwordHash:'00'.repeat(32),
    loginSessions:sessions,businessRoot:fixture,overviewDatabase:path.join(fixture,'overview.sqlite'),
    sessionRequestsDatabase:path.join(fixture,'requests.sqlite')},bridge));
  const puppeteer=createRequire(path.join(root,'runtime/mermaid/package.json'))('puppeteer-core');
  browser=await puppeteer.launch({executablePath:chromiumPath(),pipe:true,headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',err=>errors.push(String(err)));
  await page.setViewport({width:1150,height:800});
  await page.setCookie({name:'__Host-loom-web',value:sessions.issue(origin),url:origin,secure:true,path:'/'});
  await page.goto(origin);
  const container='loom-chat-board[data-board-id="'+board.id+'"]';
  const read=()=>run({operation:'read',id:board.id});
  async function studio(){
    await page.waitForFunction(s=>Boolean(document.querySelector(s)?.spatialApi),{},container);
    return (await page.$(container+' .board-spatial-frame')).contentFrame();
  }
  async function saved(){
    await page.waitForFunction(s=>{const r=document.querySelector(s).record;return !r.dirty && !r.saving;},{},container);
    return read();
  }
  async function expectCanvasOnly(frame) {
    const visible=await frame.evaluate(()=>[...document.querySelectorAll('header,aside,.transport,button,select,input')]
      .filter(el=>el.checkVisibility() && el.getBoundingClientRect().width>0).map(el=>el.id || el.tagName));
    assert.deepEqual(visible,[]);
    assert.equal(await frame.$eval('#view',el=>el.clientWidth===innerWidth && el.clientHeight===innerHeight),true);
    assert.deepEqual(await page.$$eval(container+' button',buttons=>buttons.filter(el=>el.checkVisibility())
      .map(el=>el.getAttribute('aria-label'))),['展开画板工具']);
  }
  async function expand(){await page.click(container+' [aria-label="展开画板工具"]');}
  async function collapse(){await page.click(container+' [aria-label="收起画板工具"]');}
  async function edit(){await page.click(container+' button[aria-label="作图"]');}
  const editor=await studio();
  await editor.waitForFunction(()=>document.body.classList.contains('preview'));
  await expectCanvasOnly(editor);
  await editor.waitForFunction(()=>!document.body.classList.contains('preview') && document.querySelector('#play').textContent==='重播');
  assert.equal(read().revision,1,'Watching the construction must never write a board revision');
  assert.equal(await page.$('dialog[open]'),null);
  assert.equal(await editor.$eval('header',el=>el.inert),false);
  await expectCanvasOnly(editor);await expand();await edit();
  await editor.click('#palette button');
  const object=(await saved()).document.spatial.state.items.at(-1);
  // Project the actual model center into the inline canvas, then drag that model.
  const center=await editor.evaluate(o=>{
    const data=loomSpatialStudio.project.state.view.coords;
    const v=new THREE.Vector3(...data.slice(0,3)),[yaw,pitch,r]=data.slice(3,6);
    const bounds=document.querySelector('#view').getBoundingClientRect(),cam=new THREE.PerspectiveCamera(46,bounds.width/bounds.height,.06,180);
    cam.position.set(v.x+r*Math.sin(yaw)*Math.cos(pitch),v.y+r*Math.sin(pitch),v.z+r*Math.cos(yaw)*Math.cos(pitch));
    cam.lookAt(v);cam.updateMatrixWorld();
    const p=new THREE.Vector3(o.x,o.y+.55,o.z).project(cam);
    return [(p.x+1)*bounds.width/2,(1-p.y)*bounds.height/2];
  },object);
  const initialBox=await (await editor.$('#view')).boundingBox();
  const objectX=initialBox.x+center[0],objectY=initialBox.y+center[1];
  await page.mouse.move(objectX,objectY);await page.mouse.down();await page.mouse.move(objectX+32,objectY+8,{steps:5});await page.mouse.up();
  assert.notEqual((await saved()).document.spatial.state.items.at(-1).x,object.x);
  await editor.click('#record');
  await editor.select('#style','wash');
  const canvas=await (await editor.$('#view')).boundingBox();
  for(const [i,brush] of ['pencil','ink','wash'].entries()){
    await editor.select('#brush',brush);
    const x=canvas.x+canvas.width*.4,y=canvas.y+canvas.height*.65+i*9;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+45,y+5,{steps:5});await page.mouse.up();
  }
  await editor.click('#record');
  const painted=await saved();
  assert.deepEqual(Object.values(painted.document.spatial.lines).map(s=>s.brush),['pencil','ink','wash']);
  assert.equal(painted.document.spatial.state.style,'wash');
  assert.ok(painted.document.spatial.recording.frames.some(f=>f.patch.ink));
  assert.ok(painted.document.spatialPoster.startsWith('data:image/jpeg;base64,'));
  // Leave the saved result different from the recording's final frame.
  await editor.select('#style','clay');await saved();
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.reload();
  const reopened=await studio();
  const prior=read();
  await expectCanvasOnly(reopened);await expand();
  await page.click(container+' [aria-label="回放绘制过程"]');
  await page.click(container+' [aria-label="暂停回放"]');
  await page.$eval(container+' [aria-label="回放进度"]',el=>{
    el.value=Number(el.max)*.3;el.dispatchEvent(new Event('input'));
  });
  await page.click(container+' [aria-label="继续回放"]');await collapse();
  await reopened.waitForFunction(()=>!document.body.classList.contains('preview') && document.querySelector('#play').textContent==='重播');
  assert.equal(await reopened.$eval('#style',el=>el.value),'clay');
  assert.equal(await page.$('dialog[open]'),null);
  assert.equal(read().revision,prior.revision);
  await expectCanvasOnly(reopened);
  const phone=await (await reopened.$('#view')).boundingBox();
  await page.mouse.move(phone.x+25,phone.y+23);await page.mouse.down();
  await page.mouse.move(phone.x+63,phone.y+35,{steps:4});await page.mouse.up();
  const rotated=(await saved()).document.spatial.state.view.coords;
  assert.notDeepEqual(rotated,prior.document.spatial.state.view.coords);
  const touch=await page.createCDPSession();
  const pair=dist=>[-1,1].map((sign,i)=>({id:i+1,x:phone.x+phone.width/2+sign*dist,y:phone.y+phone.height*.36}));
  await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:pair(22)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pair(53)});
  await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.ok((await saved()).document.spatial.state.view.coords[5]<rotated[5]);
  await expand();await edit();await reopened.select('#boardContent','lesson');
  await reopened.focus('#offset');await page.keyboard.press('ArrowRight');
  const cut=await saved();assert.equal(cut.document.spatial.state.lesson.offset,1);
  assert.equal(cut.document.spatial.state.view.mode,'lesson');
  await collapse();await expectCanvasOnly(reopened);
  const rect=await (await reopened.$('#view')).boundingBox();
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+19,y-29,{steps:5});await page.mouse.up();
  const dragged=await saved();assert.notEqual(dragged.document.spatial.state.lesson.offset,1);
  const bad=structuredClone(cut.document);Object.values(bad.spatial.lines)[0].brush='unknown';
  assert.throws(()=>run({operation:'save',id:board.id,baseRevision:cut.revision,document:bad}),e=>e.status===400);
  await expand();await edit();await reopened.focus('#offset');
  const newer=structuredClone(dragged.document);newer.spatial.state.style='natural';
  run({operation:'save',id:board.id,baseRevision:dragged.revision,document:newer});
  await page.keyboard.press(dragged.document.spatial.state.lesson.offset===95?'ArrowLeft':'ArrowRight');
  await page.waitForFunction(s=>document.querySelector(s).record.conflict,{},container);
  assert.equal(read().document.spatial.state.style,'natural');
  assert.deepEqual(errors,[]);
  console.log('Passed inline autoplay, editable final scene, object drag, recording, phone rotation and pinch, cut adjustment, auto-save and conflict handling.');
} finally {
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  fs.rmSync(fixture,{recursive:true,force:true});
}
