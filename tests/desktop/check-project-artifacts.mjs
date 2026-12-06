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
  fs.writeFileSync(path.join(source,'index.html'),
    '<link rel="stylesheet" href="./assets/style.css"><button id="counter">0</button><output></output><canvas width="8" height="8"></canvas><script type="module" src="./assets/app.js"></script>');
  fs.writeFileSync(path.join(source,'assets','style.css'),'@keyframes pulse{to{opacity:.6}}canvas{animation:pulse 2s infinite alternate}');
  fs.writeFileSync(path.join(source,'assets','app.js'),
    'const button=document.querySelector("button");button.onclick=()=>button.textContent=Number(button.textContent)+1;'+
    'document.querySelector("canvas").getContext("2d").fillRect(0,0,8,8);'+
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
  const exercise = publishArtifact(db,{...spec,key:'exercise',title:'随堂练习',message:'exercise'});
  const messages = ['first','second'].map((id,i)=>({id:id+'-assistant',role:'assistant',sequence:i+1,text:'已交付'}));
  assert.equal(withReplyArtifacts(db,'cedar',{messages}).messages[0].artifacts,undefined);
  fs.rmSync(path.join(source,'assets','label.txt'));
  const data = {forChat:()=>data, state:()=>({messages,busy:false}), history:()=>({messages}), callQueue:()=>({waiting:[]}), toolbarStatus:()=>({}),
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
  async function checkFrame(label, selector = '#artifactBody iframe') {
    const iframe = await page.waitForSelector(selector);
    const frame = await iframe.contentFrame();
    await frame.waitForFunction(text=>document.querySelector('output')?.textContent === text,{},label);
    assert.equal(await frame.evaluate(()=>window.origin),'null');
    // Map the frame's local CSS pixels through the SVG canvas zoom for a real pointer click.
    const button = await frame.$eval('#counter', el => {
      const r = el.getBoundingClientRect();
      return {x:r.x + r.width/2, y:r.y + r.height/2};
    });
    const point = await iframe.evaluate((el, button) => {
      const box = el.getBoundingClientRect();
      return {x:box.x + (el.clientLeft + button.x) * box.width/el.offsetWidth,
        y:box.y + (el.clientTop + button.y) * box.height/el.offsetHeight};
    }, button);
    await page.mouse.click(point.x,point.y);
    assert.equal(await frame.$eval('#counter',el=>el.textContent),'1');
    return frame.url();
  }
  async function checkPhonePreviewHeader(header) {
    const actual = await page.$eval(header, bar => {
      const visible = [...bar.children].filter(el => el.checkVisibility());
      const close = bar.querySelector('.artifact-close'), icon = close.querySelector('svg');
      const style = el => {
        const css = getComputedStyle(el);
        return [Math.round(parseFloat(css.width)), Math.round(parseFloat(css.height)), css.strokeWidth, css.strokeLinecap, css.strokeLinejoin];
      };
      const bounds = close.getBoundingClientRect(), edge = bar.getBoundingClientRect();
      return {onlyClose:visible.length === 1 && visible[0] === close && !bar.innerText.trim(),
        accessible:close.getAttribute('aria-label').startsWith('关闭'),
        glyph:icon.querySelector('use').getAttribute('href'), artwork:style(icon), reference:style(document.querySelector('#imagePreviewClose svg')),
        touchSized:close.offsetWidth >= 44 && close.offsetHeight >= 44, rightAligned:bounds.left > edge.left + edge.width / 2};
    });
    assert.ok(actual.onlyClose && actual.accessible && actual.touchSized && actual.rightAligned,JSON.stringify(actual));
    assert.equal(actual.glyph,'#lucide-x');
    assert.deepEqual(actual.artwork,actual.reference);
  }
  await page.goto(origin);
  await page.waitForSelector('[data-id="first-assistant"] .artifact-card',{visible:true});
  await page.click('[data-id="first-assistant"] .artifact-card');
  const preview = await checkFrame('第一版');
  assert.ok(await page.$eval('#artifactTitle', el => el.checkVisibility()));
  assert.equal(await page.$eval('#artifactClose', el => el.innerText.trim()),'关闭');
  await page.click('#artifactClose');
  await page.click('#navBusiness');
  const project = '#businessCanvas [data-node-id="project:demo"]';
  const previewNode = id => '[data-node-id="preview:' + id + '"]';
  const graph = '#businessCanvas ';
  const previewCard = graph + previewNode(second.id);
  await page.waitForSelector(project,{visible:true});
  await page.click(project + ' .bc-reader-toggle');
  async function pick(root, title) {
    await page.waitForFunction((sel,title) => [...document.querySelectorAll(sel+' .artifact-list button')]
      .some(b => b.firstElementChild.textContent === title), {}, root, title);
    const buttons = await page.$$(root+' .artifact-list button');
    for (const b of buttons) if (await b.evaluate(el=>el.firstElementChild.textContent) === title) { await b.click(); return; }
  }
  const canvasScale = canvas => page.$eval(canvas+' .bc-world',world=>world.getScreenCTM().a);
  await page.click('#businessFit');
  for (let i=0; i<3; i++) await page.click('#businessZoomOut');
  const manualScale = await canvasScale('#businessCanvas');
  assert.ok(manualScale < .7);
  await pick(project,'几何课件');
  await checkFrame('第二版',previewCard+' iframe');
  assert.equal(await canvasScale('#businessCanvas'),manualScale,'Opening a preview preserves manual zoom');
  assert.equal(await page.$eval('#artifactViewer',el=>el.open),false);
  await page.click(previewCard+' button[aria-label="返回项目"]');
  assert.equal(await canvasScale('#businessCanvas'),manualScale);
  await page.click('#businessFit');
  const fittedScale = await canvasScale('#businessCanvas');
  await pick(project,'随堂练习');
  const exerciseCard = graph + previewNode(exercise.id);
  await checkFrame('第二版',exerciseCard+' iframe');
  assert.equal(await canvasScale('#businessCanvas'),fittedScale,'Adding a preview preserves the fitted scale');
  assert.equal(await page.$$eval(graph+'.bc-preview',els=>els.length),2);
  assert.deepEqual(await page.$$eval(graph+'[data-edge-id^="project-preview:"] .bc-edge-label',els=>els.map(e=>e.textContent).sort()),
    ['几何课件','随堂练习'].sort());
  const drag = async (selector,dx,dy) => {
    const box = await (await page.$(selector)).boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2+dy,{steps:5});
    await page.mouse.up();
  };
  await page.click('#businessFit');
  const geometry = () => page.$eval(exerciseCard,el=>[el.getAttribute('transform'),el.querySelector('.bc-shape').getBBox().width]);
  const before = await geometry();
  await drag(exerciseCard+' header strong',-35,-28);
  assert.notEqual((await geometry())[0],before[0]);
  await drag(exerciseCard+' .bc-preview-resize',30,22);
  assert.ok((await geometry())[1] > before[1]+5);
  const liveFrame = await (await page.$(exerciseCard+' iframe')).contentFrame();
  assert.equal(await liveFrame.$eval('#counter',el=>el.textContent),'1');
  assert.deepEqual(await liveFrame.$eval('canvas',el=>[el.getContext('2d').getImageData(1,1,1,1).data[3],
    getComputedStyle(el).animationName]),[255,'pulse']);
  await page.click(project + ' [role="tab"]:nth-child(2)');
  const resizedWidth = (await geometry())[1];
  const camera = () => page.$eval(graph + '.bc-world', el => el.getAttribute('transform'));
  const originalCamera = await camera();
  await page.click('#businessReset');
  assert.equal(await page.$eval(project+' .bc-reader-toggle',el=>el.getAttribute('aria-expanded')),'true');
  assert.equal(await page.$eval(project+' [role="tab"][aria-selected="true"]',el=>el.textContent),'资料');
  assert.equal(await page.$$eval(graph+'.bc-preview',els=>els.length),2);
  assert.equal(await page.$$eval(graph+'[data-edge-id^="project-preview:"]',els=>els.length),2);
  assert.deepEqual(await geometry(),[before[0],resizedWidth], 'Restore preview placement and retain its chosen size');
  assert.equal(await liveFrame.$eval('#counter',el=>el.textContent),'1');
  assert.equal(await camera(),originalCamera);
  await page.click(project + ' [role="tab"]:first-child');
  await page.click('#businessFit');
  const returnScale = await canvasScale('#businessCanvas');
  await page.click(exerciseCard+' button[aria-label="关闭随堂练习"]');
  assert.equal(await page.$(exerciseCard),null);
  assert.equal(await canvasScale('#businessCanvas'),returnScale,'Closing a preview preserves zoom');
  await pick(project,'几何课件');
  assert.equal(await canvasScale('#businessCanvas'),returnScale,'Reopening an existing preview preserves zoom');
  assert.equal(await page.$$eval(graph+'.bc-preview',els=>els.length),1);
  const originalFrame = await (await page.$(previewCard+' iframe')).contentFrame();
  assert.equal(await originalFrame.$eval('#counter',el=>el.textContent),'1');
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto(origin+'/#business');
  await page.waitForSelector('#phoneArtifactProjects button',{visible:true});
  await page.tap('#phoneArtifactProjects button');
  const phoneProject = '#phoneBusinessCanvas [data-node-id="project:demo"]';
  const phonePreview = '#phoneBusinessCanvas ' + previewNode(second.id);
  const phoneScale = await canvasScale('#phoneBusinessCanvas');
  await pick(phoneProject,'几何课件');
  await checkFrame('第二版',phonePreview+' iframe');
  await checkPhonePreviewHeader(phonePreview+' header');
  assert.equal(await canvasScale('#phoneBusinessCanvas'),phoneScale,'Opening a preview preserves phone zoom');
  await page.tap(phonePreview+' button[aria-label="关闭几何课件"]');
  const pdf = path.join(fixture,'讲义.pdf');
  await page.pdf({path:pdf});
  const handout = publishArtifact(db,{...spec,key:'notes',source:pdf,title:'课堂讲义',message:'notes'});
  await page.tap('#phoneArtifactProjects button');
  await page.tap(phoneProject+' [role="tab"]');
  await page.waitForSelector(phoneProject+' .bc-project-body', {hidden:true});
  await page.tap('#phoneArtifactProjects button');
  await pick(phoneProject,'课堂讲义');
  const pdfFrame = await page.waitForSelector('#phoneBusinessCanvas iframe[title="课堂讲义"]');
  const pdfUrl = await pdfFrame.evaluate(el=>el.src);
  const pdfResponse = await fetch(pdfUrl);
  assert.equal(pdfResponse.headers.get('content-type'),'application/pdf');
  assert.deepEqual(Buffer.from(await pdfResponse.arrayBuffer()),fs.readFileSync(pdf));
  assert.equal(handout.version,1);
  // A later delivery by another session must not replace the version listed for main.
  fs.writeFileSync(path.join(source,'assets','label.txt'),'第三版');
  const third = publishArtifact(db,{...spec,session:'cedar',message:'third'});
  await page.goto(origin+'/#chat');
  const replyCard = '[data-id="first-assistant"] .artifact-card';
  await page.waitForSelector(replyCard,{visible:true});
  await page.tap(replyCard);
  await page.waitForSelector('#artifactViewer[open]');
  assert.ok(await page.$eval('#artifactViewer header', header => header === document.activeElement &&
    [header, header.querySelector('#artifactClose')].every(el => getComputedStyle(el).outlineStyle === 'none')),
    'Opening the preview should not draw a focus frame around the close button or header');
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval('#artifactClose', button => button === document.activeElement &&
    button.matches(':focus-visible') && getComputedStyle(button).outlineStyle !== 'none'));
  await page.keyboard.press('Enter');
  await page.waitForSelector('#artifactViewer', {hidden:true});
  assert.ok(await page.$eval(replyCard, el=>el===document.activeElement));
  await page.tap(replyCard);
  await checkFrame('第一版');
  await checkPhonePreviewHeader('#artifactViewer header');
  await page.setViewport({width:844,height:390,isMobile:true,hasTouch:true});
  await checkPhonePreviewHeader('#artifactViewer header');
  await page.tap('#artifactClose');
  assert.ok(await page.$eval(replyCard, el=>el===document.activeElement));
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.waitForSelector('#phoneActivityToggle',{visible:true});
  await page.tap('#phoneActivityToggle');
  await page.waitForSelector('#phoneArtifactsTab',{visible:true});
  await page.tap('#phoneArtifactsTab');
  const drawerList = '#phoneArtifactsPanel';
  async function assertDrawerRows(expected) {
    await page.waitForFunction(count=>document.querySelectorAll('#phoneArtifactsPanel li').length===count,{},expected.length);
    const rows = await page.$$eval(drawerList+' li button', buttons => buttons.map(button => {
      const [title,date] = button.children;
      const a = title.getBoundingClientRect(), b = date.getBoundingClientRect();
      return {title:title.textContent, timestamp:date.dateTime, date:date.textContent, fields:button.childElementCount,
        compact:button.offsetHeight<=36 && a.right<=b.left && Math.abs((a.top+a.bottom-b.top-b.bottom)/2)<1,
        type:[getComputedStyle(title).fontFamily,getComputedStyle(title).fontSize,getComputedStyle(title).fontWeight]};
    }));
    const type = await page.$eval('#phoneActivityTab', tab => {
      const style = getComputedStyle(tab);
      return [style.fontFamily,style.fontSize,style.fontWeight];
    });
    assert.deepEqual(rows.map(row=>[row.title,row.timestamp]), expected.map(row=>[row.title,row.createdAt]));
    const dates = await page.evaluate(times=>times.map(time=>new Date(time).toLocaleDateString('zh-CN',
      {year:'numeric',month:'2-digit',day:'2-digit'})),expected.map(row=>row.createdAt));
    assert.deepEqual(rows.map(row=>row.date),dates);
    for (const row of rows) {
      assert.equal(row.fields,2);
      assert.ok(row.compact);
      assert.deepEqual(row.type,type);
    }
  }
  async function switchChat(id) {
    await page.tap('#chatSession');
    await page.tap('#chatOptions [data-id="'+id+'"]');
  }
  assert.equal(await page.$(drawerList+' select'),null);
  await assertDrawerRows([handout,exercise,second]);
  await pick(drawerList,'几何课件');
  await checkFrame('第二版');
  await checkPhonePreviewHeader('#artifactViewer header');
  await page.tap('#artifactClose');
  const returnedRow = drawerList+' button:focus';
  await page.waitForSelector(returnedRow);
  assert.equal(await page.$eval(returnedRow,button=>button.firstElementChild.textContent),'几何课件');
  // Touch browsers can mark a dialog's restored focus as keyboard-visible.
  const client = await page.createCDPSession();
  await client.send('DOM.enable');
  await client.send('CSS.enable');
  const {root:documentNode} = await client.send('DOM.getDocument');
  const {nodeId} = await client.send('DOM.querySelector',{nodeId:documentNode.nodeId,selector:returnedRow});
  await client.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:['focus-visible']});
  assert.equal(await page.$eval(returnedRow,button=>getComputedStyle(button).outlineStyle),'none');
  await client.send('CSS.forcePseudoState',{nodeId,forcedPseudoClasses:[]});
  await client.detach();
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Tab');
  assert.ok(await page.$eval(returnedRow,button=>button.firstElementChild.textContent==='几何课件' &&
    getComputedStyle(button).outlineStyle!=='none'));
  await switchChat('cedar');
  await assertDrawerRows([third]);
  await pick(drawerList,'几何课件');
  await checkFrame('第三版');
  await page.tap('#artifactClose');
  await switchChat('daily');
  await page.waitForFunction(()=>document.querySelector('#phoneArtifactsPanel [role=status]').textContent.includes('还没有交付'));
  assert.equal(await page.$$eval(drawerList+' li',rows=>rows.length),0);
  const updated = publishArtifact(db,{...spec,message:'fourth'});
  await switchChat('main');
  await assertDrawerRows([updated,handout,exercise]);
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
