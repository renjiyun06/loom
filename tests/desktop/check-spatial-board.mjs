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
const board=run({operation:'create',message:'one',key:'spatial',preset:'blank'});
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
  await page.waitForSelector(container+' .board-tools-toggle',{visible:true});
  await page.click(container+' .board-tools-toggle');
  await page.click(container+' [aria-label="三维手绘"]');
  async function studio(){
    await page.waitForSelector(container+' .board-spatial-bar button:last-child:not(:disabled)');
    const handle=await page.$(container+' .board-spatial-dialog iframe');
    return handle.contentFrame();
  }
  const editor=await studio();
  await editor.click('#record');
  await editor.select('#style','wash');
  const canvas=await (await editor.$('#view')).boundingBox();
  for(const [i,brush] of ['pencil','ink','wash'].entries()){
    await editor.select('#brush',brush);
    const x=canvas.x+canvas.width*.4,y=canvas.y+canvas.height*.69+i*12;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+75,y+12,{steps:5});await page.mouse.up();
  }
  await editor.click('#record');
  await page.click(container+' .board-spatial-bar button:last-child');
  await page.waitForSelector(container+' .board-spatial-cover',{visible:true});
  const saved=run({operation:'read',id:board.id});
  assert.equal(saved.revision,2);
  assert.equal(saved.userChanges.spatialChanged,true);
  assert.deepEqual(Object.values(saved.document.spatial.lines).map(s=>s.brush),['pencil','ink','wash']);
  assert.deepEqual(saved.document.spatial.state.style,'wash');
  assert.ok(saved.document.spatial.recording.frames.some(f=>f.patch.ink));
  assert.match(saved.document.spatialPoster,/^data:image\/jpeg;base64,/);
  await page.setViewport({width:390,height:844});await page.reload();
  await page.waitForSelector(container+' .board-spatial-cover',{visible:true});await page.click(container+' .board-spatial-cover');
  const reopened=await studio();
  assert.equal(await reopened.$eval('#film',el=>el.value),'own');
  await reopened.click('#play');await reopened.click('#play');
  await reopened.$eval('#scrub',el=>{el.value=el.max;el.dispatchEvent(new Event('input'));});
  assert.equal(await reopened.$eval('#style',el=>el.value),'wash');
  await reopened.click('#leave');
  const bad=structuredClone(saved.document);Object.values(bad.spatial.lines)[0].brush='unknown';
  assert.throws(()=>run({operation:'save',id:board.id,baseRevision:2,document:bad}),e=>e.status===400);
  const newer=structuredClone(saved.document);newer.spatial.state.style='clay';
  run({operation:'save',id:board.id,baseRevision:2,document:newer});
  await page.click(container+' .board-spatial-bar button:last-child');
  await page.waitForFunction(s=>document.querySelector(s)?.textContent.includes('已有更新'),{},container+' .board-spatial-bar [role=status]');
  assert.equal(run({operation:'read',id:board.id}).document.spatial.state.style,'clay');
  assert.deepEqual(errors,[]);
  console.log('Passed native spatial editing, three brushes, recording, phone reopen, revision conflict and schema rejection.');
} finally {
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  fs.rmSync(fixture,{recursive:true,force:true});
}
