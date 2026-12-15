import assert from 'node:assert/strict';
import {mkdtempDisposableSync,readFileSync} from 'node:fs';
import {createLinkMetadata} from '../../src/web/board-link-metadata.mjs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {createWorkspaceBoard,workspaceBoard} from '../../src/tools/board-workspace.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';

const puppeteer=createRequire(join(root,'runtime/mermaid/package.json'))('puppeteer-core');
const temp=mkdtempDisposableSync(join(tmpdir(),'loom-board-web-')), businessRoot=temp.path;
const {id}=await createWorkspaceBoard(businessRoot,'main',{title:'网页试用',marks:[]});
const loginSessions=new LoginSessions(':memory:'), server=createServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const site='http://library.test:'+server.address().port, address=site+'/hours#week', card='.board-web-card';
const requests=[], visits=[], title='云杉图书馆 · 开放时间';
const image='data:image/png;base64,'+readFileSync(join(root,'src/web/icons/icon-192.png')).toString('base64');
const linkMetadata=createLinkMetadata(businessRoot,async url=>{
  requests.push(url.href);
  if (url.pathname==='/blocked') throw Error('Site unavailable');
  return {title,image};
});
const handler=createHandler({origin,username:'test',passwordSalt:'00'.repeat(16),
  passwordHash:'00'.repeat(32),loginSessions,businessRoot,linkMetadata},{state:async()=>({messages:[],busy:false})});
server.on('request',(req,res)=>{
  if (req.headers.host!==new URL(site).host) return handler(req,res);
  if (req.url==='/hours') visits.push(req.headers.referer);
  res.setHeader('Content-Type','text/html');
  res.end('<!doctype html><title>Library</title>');
});
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true,
  args:['--no-proxy-server','--host-resolver-rules=MAP library.test 127.0.0.1']});
const page=await browser.newPage(), errors=[];
const box=async selector=>(await page.$(selector)).boundingBox();
const snap=async name=>{
  if (process.env.LOOM_BOARD_SCREENSHOTS)
    await page.screenshot({path:join(process.env.LOOM_BOARD_SCREENSHOTS,name+'.png')});
};
const drag=async (x,y,dx,dy)=>{
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+dx,y+dy,{steps:5});
  await page.mouse.up();
};
// Exercise the browser paste event without touching the user's clipboard.
const paste=(text,target='body')=>page.evaluate((text,target)=>{
  const clipboardData=new DataTransfer();
  clipboardData.setData('text/plain',text);
  return !document.querySelector(target).dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
},text,target);
const saved=()=>page.waitForFunction(()=>{
  const r=document.querySelector('.bs-editor loom-chat-board')?.record;
  return r?.revision && !r.dirty && !r.saving;
});
const read=()=>workspaceBoard(businessRoot,'main',id,'read').document.marks;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1,JSON.stringify({actual:a,expected:b}));
try {
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:1280,height:850,hasTouch:true});
  await page.evaluateOnNewDocument(token=>localStorage.setItem('loom-web-session',token),loginSessions.issue(origin));
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const url=new URL(req.url());
    if (url.origin!==origin) return req.abort();
    if (url.pathname.startsWith('/api/') && !/^\/api\/(state|board-space)(\/|$)/.test(url.pathname))
      return req.respond({contentType:'application/json',body:'{}'});
    return req.continue();
  });
  await page.goto(origin+'/#boards/main/'+id);
  await saved();
  const canvas=await box('.bs-editor .board-surface');
  const x=Math.round(canvas.x+80), y=Math.round(canvas.y+90);
  await page.mouse.move(x,y);
  await page.mouse.move(10,10);
  assert.equal(await paste(address),false);
  await page.mouse.move(x,y);
  await page.$eval('.bs-editor loom-chat-board',v=>v.setViewOnly(true));
  assert.equal(await paste(address),false);
  await page.$eval('.bs-editor loom-chat-board',v=>v.setViewOnly(false));
  assert.equal(await paste('javascript:alert(1)'),false);
  assert.equal(await paste(address+'\n'+address),false);
  assert.equal(await paste(address,'.board-text-editor input'),false);
  assert.equal(await paste(address,'.board-text-editor textarea'),false);
  assert.equal(await paste('  '+address+'\n'),true);
  await page.waitForSelector(card+' img',{visible:true});
  assert.equal(await page.$(card+' iframe'),null);
  assert.equal(await page.$(card+' > svg'),null,'the card is clickable without a separate arrow');
  assert.deepEqual(await page.$eval(card,a=>[a.href,a.target,a.rel,a.querySelector('strong').textContent,
    a.querySelector('small').textContent,a.querySelector('img').src]),
    [address,'_blank','noopener noreferrer',title,new URL(site).host,image]);
  const rect=await box(card);
  near(rect.x,x); near(rect.y,y); near(rect.width,240); near(rect.height,60);
  const bounds='.bs-editor .board-surface [data-object="'+await page.$eval(card,a=>a.dataset.object)+'"]';
  assert.equal(await page.$eval(bounds,n=>getComputedStyle(n).visibility),'hidden','no visible thumbnail behind the link');
  const hitBox=await box(bounds);
  for (const key of ['x','y','width','height']) near(hitBox[key],rect[key]);
  await snap('pasted');
  for (const action of ['click','tap']) {
    const target=browser.waitForTarget(t=>t.url()===address,{timeout:5000});
    await page[action](card+' strong');
    const tab=await (await target).page();
    assert.deepEqual(await tab.evaluate(()=>[window.opener===null,document.referrer]),[true,'']);
    await tab.close();
    await page.bringToFront();
  }
  await page.keyboard.down('Shift');
  await page.click(card);
  await page.click(card);
  await page.keyboard.up('Shift');
  await page.mouse.click(x-12,y-12);
  assert.equal(await page.$(card+'.selected'),null);
  await drag(x-8,y-8,rect.width+16,rect.height+16);
  assert.ok(await page.$(card+'.selected'),'the card can still be selected by its bounds');
  await drag(x+64,y+16,42,28);
  const moved=await box(card);
  near(moved.x,x+42); near(moved.y,y+28);
  await drag(moved.x+236,moved.y+56,52,13);
  const larger=await box(card);
  near(larger.x,moved.x); near(larger.y,moved.y);
  near(larger.width,292); near(larger.height,73);
  assert.deepEqual(visits,[undefined,undefined]);
  assert.deepEqual(requests,[site+'/hours']);
  await page.keyboard.press('Delete');
  assert.equal(await page.$(card),null);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await page.waitForSelector(card);
  await saved();
  const [stored]=read();
  assert.equal(stored.url,address);
  near((await box(card)).width,larger.width);
  await page.reload();
  await saved();
  await page.waitForSelector(card+' img',{visible:true});
  assert.equal(await page.$eval(card+' strong',n=>n.textContent),title);
  assert.equal(await page.$(card+' iframe'),null);
  assert.equal(requests.length,1);
  const restored=await box(card);
  for (const key of ['x','y','width','height']) near(restored[key],larger[key]);
  assert.deepEqual(read(),[stored]);
  await snap('restored');
  await page.click('.bs-collapse');
  await page.waitForSelector('loom-board-preview [data-object="'+stored.id+'"] rect',{visible:true});
  assert.equal(await page.$(card),null);
  assert.equal(await page.$('loom-board-preview iframe'),null);
  for(let i=0;i<3;i++) await page.click('#bsOut');
  await page.click('.bs-cover');
  await saved();
  const small=await box('.bs-editor .board-surface');
  const beforeZoom=await page.$eval('.bs-editor loom-chat-board',v=>v.scale);
  await drag(small.x+24,small.y+72,17,12);
  await page.mouse.wheel({deltaY:-100});
  await page.waitForFunction(z=>document.querySelector('.bs-editor loom-chat-board').scale>z,{},beforeZoom);
  const right=Math.floor(small.x+small.width-24),bottom=Math.floor(small.y+small.height-65);
  await page.mouse.move(right,bottom);
  assert.equal(await paste(site+'/blocked'),true);
  const clipped=await box(card+':last-child');
  const k=Math.min(1,small.width/480,small.height/120);
  near(clipped.x,right); near(clipped.y,bottom);
  near(clipped.width,240*k); near(clipped.height,60*k);
  const link=card+':last-child';
  assert.deepEqual(await page.$eval(link,a=>[a.href,a.target,a.rel]),[site+'/blocked','_blank','noopener noreferrer']);
  await saved();
  assert.equal(read().length,2);
  assert.equal(await page.$eval(link+' strong',n=>n.textContent),new URL(site).host);
  assert.deepEqual(requests,[site+'/hours',site+'/blocked']);
  await page.mouse.move(small.x+26,small.y+48);
  assert.equal(await paste('http://library.invalid/'),true);
  assert.equal(await page.$(card+':last-child iframe'),null);
  assert.equal(await page.$eval(link,a=>a.href),'http://library.invalid/');
  await saved();
  const beforeClear=read();
  await page.click('.bs-handle .bs-title');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  assert.equal(await page.$$eval(card+'.selected',nodes=>nodes.length),beforeClear.length);
  await page.keyboard.press('Delete');
  await saved();
  assert.deepEqual(read(),[]);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await saved();
  assert.deepEqual(read(),beforeClear);
  assert.deepEqual(errors,[]);
  assert.deepEqual(visits,[undefined,undefined]);
  console.log('OK: pointer paste, icon/title, new tab, shift selection, move/resize, undo, cached restoration, thumbnail, zoom and fallback.');
} catch (error) {
  console.error(page.url(),errors,requests,(await page.evaluate(()=>document.body.innerText)).slice(0,300));
  await snap('failure');
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  loginSessions.close();
  temp.remove();
}
