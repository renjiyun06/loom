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
const messages=[
  {id:'history',role:'assistant',sequence:1,text:Array.from({length:40},(_,i)=>'聊天记录 '+i).join('\n\n')},
  {id:'one',role:'assistant',sequence:2,text:['```loom-board',board.id,'```'].join('\n')},
];
const bridge={state:()=>({messages,busy:false,boardIndex:[],nextBefore:null}),history:()=>({messages:[],nextBefore:null}),
  toolbarStatus:()=>({}),callQueue:()=>({waiting:[]})};
bridge.forChat=()=>bridge;
let browser;
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  // The numeric loopback origin is reserved for the extension bearer flow.
  const origin='http://localhost:'+server.address().port;
  server.on('request',createHandler({origin,username:'loom',passwordSalt:'00'.repeat(16),passwordHash:'00'.repeat(32),
    loginSessions:sessions,businessRoot:fixture,overviewDatabase:path.join(fixture,'overview.sqlite'),
    sessionRequestsDatabase:path.join(fixture,'requests.sqlite')},bridge));
  const puppeteer=createRequire(path.join(root,'runtime/mermaid/package.json'))('puppeteer-core');
  browser=await puppeteer.launch({executablePath:chromiumPath(),pipe:true,headless:true,args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const page=await browser.newPage(),errors=[];
  const speechRequests=[];
  sessions.savePlaybackPreference('loom',{autoReplay:true});
  page.on('request',r=>{ if(r.url().includes('speech='))speechRequests.push(r.url()); });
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
      .map(el=>el.getAttribute('aria-label'))),['给画板添加语音说明','展开画板工具','回放绘制过程']);
  }
  async function expand(){await page.click(container+' [aria-label="展开画板工具"]');}
  async function collapse(){await page.click(container+' [aria-label="收起画板工具"]');}
  async function edit(){await page.click(container+' button[aria-label="作图"]');}
  const editor=await studio();
  await page.waitForSelector(container+' loom-board-replay');
  assert.ok(run({operation:'readReplay',id:board.replayId}).steps.every(s=>s.caption===''));
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.boardAutoReplay),'true');
  assert.equal(await page.$eval(container+' .board-sound-toggle',button=>button.hidden),true);
  assert.equal(await page.$eval(container+' .board-step-count',e=>e.textContent),'1 / 1');
  assert.equal(await page.$eval(container+' .board-caption-toggle',e=>e.hidden),true);
  await editor.waitForFunction(()=>document.body.classList.contains('preview'));
  await page.waitForSelector(container+' loom-board-replay',{hidden:true});
  assert.deepEqual(speechRequests,[]);
  assert.equal(read().revision,1,'Watching the construction must never write a board revision');
  assert.equal(await page.$('dialog[open]'),null);
  assert.equal(await editor.$eval('header',el=>el.inert),false);
  await expectCanvasOnly(editor);
  const radius=()=>editor.evaluate(()=>loomSpatialStudio.project.state.view.coords[5]);
  const scrollPosition=()=>page.$eval('#messageScroll',el=>el.scrollTop);
  async function hoverScene(){
    const rect=await (await editor.$('#view')).boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  }
  async function scrollChatOverScene(){
    const before=await scrollPosition(),camera=await radius(),revision=read().revision;
    assert.ok(before>100);
    await hoverScene();
    await page.mouse.wheel({deltaY:-100});
    await page.waitForFunction(top=>document.querySelector('#messageScroll').scrollTop<=top-99,{timeout:5000},before);
    assert.equal(await radius(),camera);
    assert.equal(read().revision,revision);
  }
  await scrollChatOverScene();
  await hoverScene();await page.mouse.down();await page.mouse.up();
  const focusedTop=await scrollPosition(),focusedRadius=await radius();
  await page.mouse.wheel({deltaY:-60});
  await editor.waitForFunction(r=>loomSpatialStudio.project.state.view.coords[5]<r,{timeout:5000},focusedRadius);
  await page.waitForFunction(s=>document.querySelector(s).record.revision>1,{},container);
  assert.equal(await scrollPosition(),focusedTop);
  await page.click('#messageInput');
  await scrollChatOverScene();
  await expand();await edit();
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
  const latest=read(),duration=Math.round(latest.document.spatial.recording.duration*1000);
  assert.ok(run({operation:'readReplay',id:latest.replayId}).steps.every(s=>s.caption===''));
  const authored=[{caption:'同一个庭院可以呈现不同的质感。',endMs:Math.floor(duration/2)},
    {caption:'铅笔适合细节，墨线突出轮廓，淡彩表现明暗。',endMs:duration}];
  const author=steps=>run({operation:'replay',id:board.id,revision:latest.revision,steps});
  assert.throws(()=>author([authored[0],{caption:'绘制空间笔迹',endMs:duration}]),e=>e.status===400 && /第 2 步/.test(e.message));
  assert.equal(read().revision,latest.revision);
  assert.throws(()=>author([{caption:'提前结束',endMs:100}]),e=>e.status===400);
  const published=author(authored);
  assert.equal(author(authored).revision,published.revision);
  const frozen=run({operation:'readReplay',id:published.replayId});
  assert.deepEqual(frozen.steps.map(s=>s.caption),authored.map(s=>s.caption));
  assert.equal(author(frozen.steps).revision,published.revision);
  assert.equal(run({operation:'readReplay',id:board.replayId}).revision,1);
  // Hold the rendering library across a phone reload to observe the actual pre-script layout.
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.setCacheEnabled(false);
  await page.setRequestInterception(true);
  let releaseLibrary;
  const stalled=new Promise(resolve=>{
    page.on('request',request=>{
      if(!releaseLibrary && request.url().endsWith('/spatial/vendor/three.min.js')) {
        releaseLibrary=()=>request.continue();
        resolve();
      } else request.continue();
    });
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await stalled;
  const loadingFrame=await page.$(container+' .board-spatial-frame');
  assert.equal(await loadingFrame.evaluate(el=>getComputedStyle(el).visibility),'hidden');
  assert.equal(await page.$eval(container+' .board-spatial-viewport img',el=>!el.hidden && el.complete && el.naturalWidth>0),true);
  const loadingDocument=await loadingFrame.contentFrame();
  assert.equal(await loadingDocument.$eval('html',el=>el.classList.contains('inline-board')),true);
  assert.equal(await loadingDocument.$eval('header',el=>getComputedStyle(el).display),'none');
  await releaseLibrary();
  const reopened=await studio();
  assert.equal(await loadingFrame.evaluate(el=>el.hasAttribute('data-ready') && getComputedStyle(el).visibility==='visible'),true);
  assert.equal(await reopened.$eval('#style',el=>el.value),'clay');
  const prior=read();
  await expectCanvasOnly(reopened);
  const layout=()=>page.$eval(container,b=>{
    const frame=b.spatialFrame.getBoundingClientRect(), play=b.querySelector(b.replay?'loom-board-replay .board-play':'.board-replay-open').getBoundingClientRect();
    return [frame.width,frame.height,frame.right-play.right,frame.top-play.bottom,play.width,play.height];
  });
  const idle=await layout();
  assert.ok(idle[2]>0 && idle[2]<16 && idle[3]>=0, 'Play belongs to the toolbar just above the studio');
  assert.ok(await page.$(container+' .board-command-items .board-replay-open'));
  assert.equal(await page.$(container+' [aria-label="返回二维画板"]'),null);
  async function clickControl(label){
    const selector=container+' [aria-label="'+label+'"]';
    await page.waitForSelector(selector,{visible:true});
    await page.click(selector);
  }
  const replaySelector=container+' loom-board-replay';
  const speech=page.waitForResponse(r=>r.url().includes('speech=0'));
  speech.catch(()=>{});
  await page.evaluate(()=>{document.documentElement.dataset.boardAutoReplay='true';});
  await clickControl('回放绘制过程');
  await clickControl('暂停');
  assert.deepEqual(await layout(),idle);
  assert.equal(await page.$eval(replaySelector+' .board-replay-caption',e=>e.checkVisibility()),false);
  await clickControl('更多播放设置');
  await clickControl('显示字幕');
  assert.deepEqual(await layout(),idle);
  const audio=await speech;
  assert.equal(audio.status(),200);
  const wav=await audio.buffer();
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  const voiceButton=replaySelector+' .board-sound-toggle';
  const voicePaint=()=>page.$eval(voiceButton,b=>getComputedStyle(b).boxShadow);
  const restingVoice=await voicePaint();
  await page.tap(voiceButton);
  assert.equal(await voicePaint(),restingVoice,'A touch should not leave a hover tint on the narration button');
  assert.equal(await page.$eval(replaySelector+' .board-replay-caption',e=>e.textContent),authored[0].caption);
  assert.equal(await page.$eval(replaySelector+' .board-step-count',e=>e.textContent),'1 / 2');
  await clickControl('下一步');
  assert.equal(await page.$eval(replaySelector+' .board-replay-caption',e=>e.textContent),authored[1].caption);
  assert.equal(await page.$eval(replaySelector+' .board-step-count',e=>e.textContent),'2 / 2');
  await clickControl('上一步');
  await page.click(replaySelector+' .board-speed');
  await page.click(replaySelector+' .board-speed');
  assert.equal(await page.$eval(replaySelector,r=>r.rate),1.5);
  await clickControl('返回最新版');
  assert.equal(await reopened.$eval('#style',el=>el.value),'clay');
  await page.evaluate(()=>{document.documentElement.dataset.boardAutoReplay='false';});
  await clickControl('回放绘制过程');
  await page.waitForSelector(replaySelector);
  await page.waitForSelector(replaySelector,{hidden:true});
  assert.deepEqual(await layout(),idle);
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
  // Existing documents can also carry flat annotations. They remain on the same interactive scene.
  const mixed=read();
  mixed.document.marks.push({id:'m1',type:'text',x:0,y:0,text:'庭院'});
  const project=mixed.document.spatial;
  project.paper='#f4e7d2';
  project.models={roof:[{vertices:[0,0,0,0,1,0,1,0,0],indices:[0,1,2],unlit:true}]};
  project.state.items.push({type:'model',model:'roof',uid:'gable',name:'山墙',color:'#bb7755',x:1,y:0,z:1,scale:1,angle:0});
  const invalid=structuredClone(mixed.document);
  invalid.spatial.models.roof[0].indices[2]=3;
  assert.throws(()=>run({operation:'save',id:board.id,baseRevision:mixed.revision,document:invalid}),e=>e.status===400);
  invalid.spatial.models.roof[0].indices[2]=2;
  invalid.spatial.models.roof[0].unlit='true';
  assert.throws(()=>run({operation:'save',id:board.id,baseRevision:mixed.revision,document:invalid}),e=>e.status===400);
  run({operation:'save',id:board.id,baseRevision:mixed.revision,document:mixed.document});
  await page.reload();
  const modelEditor=await studio();
  const roundTrip=await modelEditor.evaluate(()=>loomSpatialStudio.project);
  assert.deepEqual(roundTrip.models,project.models);
  assert.equal(roundTrip.paper,project.paper);
  assert.deepEqual(roundTrip.state.items.at(-1),project.state.items.at(-1));
  await page.waitForSelector(container+' .board-surface [data-object="m1"]',{visible:true});
  assert.equal(await page.$eval(container+' .board-surface',el=>el.getBoundingClientRect().width>0),true);
  assert.equal(await page.$(container+' [aria-label="返回二维画板"]'),null);
  assert.deepEqual(errors,[]);
  console.log('Passed shared step controls, Mandarin audio, authored and legacy timelines, return to latest, mobile editing, mixed annotations and conflicts.');
} finally {
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  fs.rmSync(fixture,{recursive:true,force:true});
}
