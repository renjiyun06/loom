import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {artifactFile, publishArtifact, projectArtifacts, withReplyArtifacts} from '../../src/tools/project-artifacts.mjs';
import {root} from '../../src/tools/paths.mjs';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';
import {createHandler} from '../../src/web/server.mjs';

const require = createRequire(path.join(root,'runtime/mermaid/package.json'));
const fixture = fs.mkdtempSync(path.join(os.tmpdir(),'loom-artifacts-'));
const db = artifactFile(fixture), source = path.join(fixture,'lesson');
const sessions = new LoginSessions(':memory:');
const server = http.createServer();
let browser;
try {
  fs.mkdirSync(path.join(source,'assets'),{recursive:true});
  fs.writeFileSync(path.join(source,'index.html'),'<button id="counter">0</button><output></output><script type="module" src="./assets/app.js"></script>');
  fs.writeFileSync(path.join(source,'assets','app.js'),
    'const button=document.querySelector("button");button.onclick=()=>button.textContent=Number(button.textContent)+1;'+
    'document.querySelector("output").textContent=await (await fetch("./assets/label.txt")).text()');
  const spec = {key:'lesson',project:'demo',title:'几何课件',source,session:'main',message:'first'};
  fs.writeFileSync(path.join(source,'assets','label.txt'),'第一版');
  const first = publishArtifact(db,spec);
  assert.equal(publishArtifact(db,spec).id,first.id);
  fs.writeFileSync(path.join(source,'assets','label.txt'),'第二版');
  assert.throws(()=>publishArtifact(db,spec),/其他内容/);
  assert.throws(()=>publishArtifact(db,{...spec,message:'missing',entry:'absent.html'}),/不存在/);
  const second = publishArtifact(db,{...spec,message:'second'});
  assert.equal(second.version,2);
  assert.deepEqual(projectArtifacts(db,'demo').map(r=>r.id),[second.id]);
  assert.deepEqual(projectArtifacts(db,'other'),[]);
  const messages = ['first','second'].map((id,i)=>({id:id+'-assistant',role:'assistant',sequence:i+1,text:'已交付'}));
  assert.equal(withReplyArtifacts(db,'cedar',{messages}).messages[0].artifacts,undefined);
  fs.rmSync(path.join(source,'assets','label.txt'));
  const data = {state:()=>({messages,busy:false}), history:()=>({messages}), callQueue:()=>({waiting:[]}), toolbarStatus:()=>({}),
    sessionCallQueues:()=>({}), businessInventory:()=>({projects:[{id:'demo',name:'示范项目',materialCount:0}],programs:[],schedules:[]})};
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:'+server.address().port;
  const publicOrigin = 'https://public.example.test';
  server.on('request',createHandler({origin,publicOrigin,username:'loom',passwordSalt:'00'.repeat(16),passwordHash:'00'.repeat(32),
    loginSessions:sessions,businessRoot:fixture,overviewDatabase:path.join(fixture,'overview.sqlite'),sessionRequestsDatabase:path.join(fixture,'requests.sqlite')},data));
  assert.equal((await fetch(origin+'/api/artifacts/open?id='+first.id)).status,401);
  const token = sessions.issue(origin);
  const publicToken = sessions.issue(publicOrigin);
  function publicGet(pathname, headers = {}) {
    return new Promise((resolve,reject)=>{
      http.get(origin+pathname,{headers:{Host:new URL(publicOrigin).host,...headers}},res=>{
        const chunks = [];
        res.on('data',chunk=>chunks.push(chunk));
        res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks)}));
      }).on('error',reject);
    });
  }
  const publicPreview = await publicGet('/api/artifacts/open?id='+first.id,{Authorization:'Bearer '+publicToken});
  assert.equal(publicPreview.status,200);
  const publicPath = JSON.parse(publicPreview.body).url;
  assert.equal((await publicGet(publicPath)).status,200);
  assert.equal((await fetch(origin+publicPath)).status,403);
  sessions.revoke(publicToken,publicOrigin);
  assert.equal((await publicGet(publicPath)).status,403);
  browser = await require('puppeteer-core').launch({executablePath:chromiumPath(),headless:true,pipe:true});
  const page = await browser.newPage();
  await page.setViewport({width:1280,height:800});
  await page.setCookie({name:'__Host-loom-web',value:token,url:origin,secure:true,path:'/'});
  async function checkFrame(label) {
    const frame = await (await page.waitForSelector('#artifactBody iframe')).contentFrame();
    await frame.waitForFunction(text=>document.querySelector('output')?.textContent === text,{},label);
    assert.equal(await frame.evaluate(()=>window.origin),'null');
    await frame.click('#counter');
    assert.equal(await frame.$eval('#counter',el=>el.textContent),'1');
    return frame.url();
  }
  await page.goto(origin);
  await page.waitForSelector('[data-id="first-assistant"] .artifact-card',{visible:true});
  await page.click('[data-id="first-assistant"] .artifact-card');
  const preview = await checkFrame('第一版');
  await page.click('#artifactClose');
  await page.click('#navBusiness');
  const project = '[data-node-id="artifacts:demo"]';
  await page.waitForSelector(project,{visible:true});
  await page.click(project);
  await page.waitForSelector('#artifactBody li button');
  await page.click('#artifactBody li button');
  await checkFrame('第二版');
  await page.click('#artifactBack');
  await page.waitForSelector('#artifactBody li button');
  await page.click('#artifactClose');
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto(origin+'/#business');
  await page.waitForSelector('#phoneArtifactProjects button',{visible:true});
  await page.tap('#phoneArtifactProjects button');
  await page.waitForSelector('#artifactBody li button');
  await page.tap('#artifactBody li button');
  await checkFrame('第二版');
  assert.ok(await page.$eval('#artifactViewer',el=>el.getBoundingClientRect().width >= innerWidth-1));
  await page.tap('#artifactClose');
  const pdf = path.join(fixture,'讲义.pdf');
  await page.pdf({path:pdf});
  const handout = publishArtifact(db,{...spec,key:'notes',source:pdf,title:'课堂讲义',message:'notes'});
  await page.tap('#phoneArtifactProjects button');
  await page.waitForFunction(()=>[...document.querySelectorAll('#artifactBody li button')].some(el=>el.textContent.includes('课堂讲义')));
  await page.tap('#artifactBody li:first-child button');
  const pdfFrame = await page.waitForSelector('#artifactBody iframe[title="课堂讲义"]');
  const pdfUrl = await pdfFrame.evaluate(el=>el.src);
  const pdfResponse = await fetch(pdfUrl);
  assert.equal(pdfResponse.headers.get('content-type'),'application/pdf');
  assert.deepEqual(Buffer.from(await pdfResponse.arrayBuffer()),fs.readFileSync(pdf));
  assert.equal(handout.version,1);
  const asset = new URL('./assets/label.txt',preview);
  const range = await fetch(asset,{headers:{Range:'bytes=0-2'}});
  assert.equal(range.status,206); assert.equal((await range.arrayBuffer()).byteLength,3);
  sessions.revoke(token,origin);
  assert.equal((await fetch(asset)).status,403);
  console.log('Artifact publishing, retry, immutable versions, chat and project entry points, mobile, module assets, byte ranges and logout passed.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve=>server.close(resolve));
  sessions.close();
  assert.equal(path.dirname(fixture),os.tmpdir());
  fs.rmSync(fixture,{recursive:true,force:true});
}
