import assert from 'node:assert/strict';
import {mkdtempDisposableSync,readFileSync} from 'node:fs';
import {createLinkMetadata} from '../../src/web/board-link-metadata.mjs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {createWorkspaceBoard,workspaceBoard,claimTurn,finishTurn} from '../../src/tools/board-workspace.mjs';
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
const submissions=[];
const handler=createHandler({origin,username:'test',passwordSalt:'00'.repeat(16),
  passwordHash:'00'.repeat(32),loginSessions,businessRoot,linkMetadata},{
  state:async()=>({messages:[],busy:false}),
  dispatchBoard:async token=>submissions.push(token),
});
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
const pasteImage=(target='body',bad=false,width=180)=>page.evaluate(async (target,bad,width)=>{
  const canvas=document.createElement('canvas');
  canvas.width=width; canvas.height=width/2;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#217395';
  ctx.fillRect(0,0,120,90);
  const clipboardData=new DataTransfer();
  const blob=await new Promise(resolve=>canvas.toBlob(resolve));
  clipboardData.items.add(new File([bad?'invalid':blob],'截图.png',{type:'image/png'}));
  clipboardData.setData('text/plain','https://source.invalid/');
  return !document.querySelector(target).dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
},target,bad,width);
async function checkPixels(selector) {
  await page.waitForSelector(selector+'[href^="blob:"]',{visible:true});
  assert.deepEqual(await page.$eval(selector,async el=>{
    const image=new Image();
    image.src=el.href.baseVal;
    await image.decode();
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.drawImage(image,0,0);
    return [image.width,image.height,...ctx.getImageData(1,1,1,1).data,ctx.getImageData(160,1,1,1).data[3]];
  }),[180,90,33,115,149,255,0]);
}
const saved=()=>page.waitForFunction(()=>{
  const viewer=document.querySelector('.bs-editor loom-chat-board'), r=viewer?.record;
  return r?.revision && !r.dirty && !r.saving && !viewer.webPages.pasting;
});
const read=()=>workspaceBoard(businessRoot,'main',id,'read').document.marks;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1,JSON.stringify({actual:a,expected:b}));
async function checkPaperScale(viewer) {
  await page.click(viewer+' [aria-label="铺满画板区"]');
  const surface=await box(viewer+' .board-surface');
  const x=Math.round(surface.x+140), y=Math.round(surface.y+155);
  const zoom=percent=>page.$eval(viewer,(b,p)=>b.zoom(50*p/100/b.scale),percent);
  const baseline=read();
  // Work on blank paper, clear of the clickable links from the preceding tests.
  const center=await page.$eval(viewer,b=>{const old=b.center;b.center=[200,200];return old;});
  for (const percent of [20,80,100]) {
    await zoom(percent);
    await page.mouse.move(x,y);
    assert.equal(await pasteImage('body',false,400),true);
    await saved();
    const image=read().at(-1);
    assert.equal(image.type,'image');
    const selector=viewer+' [data-object="'+image.id+'"] image';
    near((await box(selector)).width,400*percent/100);
    await page.mouse.move(x+30,y+50);
    assert.equal(await paste(address),true);
    await page.$eval(viewer,v=>v.setMode('rectangle'));
    await page.mouse.click(x+480,y+160);
    await saved();
    const [link,shape]=read().slice(-2);
    assert.deepEqual([link.type,shape.type],['web','shape']);
    assert.deepEqual([image,link,shape].map(m=>[m.width,m.height]),[[8,4],[4.8,1.2],[2.4,1.16]]);
    await page.$eval(viewer,v=>v.setMode('text'));
    await page.mouse.click(x+480,y+60);
    await page.waitForSelector(viewer+' .board-text-editor textarea:focus');
    await page.keyboard.type('ABC');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Shift');
    await page.keyboard.type('ABC');
    await page.click(viewer+' [data-tool="hand"]'); // On touch devices Enter adds a line.
    await saved();
    assert.equal(read().at(-1).text,'ABC\nABC');
    await page.click(viewer+' .board-zoom-value');
    near((await box(selector)).width,400);
    near((await box(card+'[data-object="'+link.id+'"]')).width,240);
    const [fontSize,lineHeight]=await page.$eval(viewer+' .board-annotation[data-object]',text=>{
      const [first,second]=text.querySelectorAll('tspan');
      return [parseFloat(getComputedStyle(text).fontSize)*text.getScreenCTM().a,
        second.getBoundingClientRect().y-first.getBoundingClientRect().y];
    });
    near(fontSize,15);
    near(lineHeight,20);
    await zoom(percent);
    await page.$eval(viewer,v=>v.setMode('rectangle'));
    await drag(x+40,y+250,400,80);
    await saved();
    const manual=read().at(-1);
    near(manual.width*50,400*100/percent);
    near(manual.height*50,80*100/percent);
    await page.$eval(viewer,v=>{for (let i=0;i<5;i++) v.undo();});
    await saved();
    assert.deepEqual(read(),baseline);
  }
  await page.$eval(viewer,(b,c)=>{b.center=c;b.zoom(1);},center);
  await page.click(viewer+' [aria-label="还原画板窗口"]');
}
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
  assert.equal(await page.$eval('.bs-editor loom-chat-board',v=>v.scale),50);
  await page.click('.bs-editor [aria-label="锁定画布缩放"][aria-pressed="true"]');
  const canvas=await box('.bs-editor .board-surface');
  const x=Math.round(canvas.x+80), y=Math.round(canvas.y+90);
  await page.mouse.move(x,y);
  await page.mouse.move(10,10);
  assert.equal(await paste(address),false);
  assert.equal(await pasteImage(),false);
  await page.mouse.move(x,y);
  await page.$eval('.bs-editor loom-chat-board',v=>v.setViewOnly(true));
  assert.equal(await paste(address),false);
  assert.equal(await pasteImage(),false);
  await page.$eval('.bs-editor loom-chat-board',v=>v.setViewOnly(false));
  assert.equal(await paste('javascript:alert(1)'),false);
  assert.equal(await paste(address+'\n'+address),false);
  assert.equal(await paste(address,'.board-text-editor input'),false);
  assert.equal(await paste(address,'.board-text-editor textarea'),false);
  assert.equal(await pasteImage('.board-text-editor textarea'),false);
  assert.equal(await pasteImage('body',true),true);
  await saved();
  assert.deepEqual(read(),[]);
  assert.match(await page.$eval('.board-paste-feedback',n=>n.textContent),/无法读取图片/);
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
  const panel=await page.$eval('.bs-editor loom-chat-board',v=>({
    width:v.surface.clientWidth,height:v.surface.clientHeight,zoom:v.scale/50,
  }));
  const magnification=panel.zoom*small.width/panel.width;
  const k=Math.min(1,panel.width/480,panel.height/120);
  near(clipped.x,right); near(clipped.y,bottom);
  near(clipped.width,240*k*magnification); near(clipped.height,60*k*magnification);
  const link=card+':last-child';
  assert.deepEqual(await page.$eval(link,a=>[a.href,a.target,a.rel]),[site+'/blocked','_blank','noopener noreferrer']);
  await saved();
  assert.equal(read().length,2);
  near(read().at(-1).width*50,240*k);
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
  const photo='.bs-editor .diagram-image image';
  await page.mouse.move(right,bottom);
  assert.equal(await pasteImage('body',false,4608),true);
  await saved();
  const large=await box(photo);
  near(large.width,2*large.height);
  near(large.width,Math.min(panel.width,panel.height*2)*.6*magnification);
  assert.ok(large.x+large.width<small.x+small.width &&
    large.y+large.height<small.y+small.height);
  assert.equal(await page.$eval(photo,async el=>{
    const img=new Image();
    img.src=el.href.baseVal;
    await img.decode();
    return img.width;
  }),4096);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await saved();
  assert.deepEqual(read(),beforeClear);
  const px=Math.round(small.x+small.width*.31),py=Math.round(small.y+small.height*.42);
  await page.mouse.move(px,py);
  assert.equal(await pasteImage(),true);
  await saved();
  const pasted=read().at(-1);
  assert.equal(pasted.type,'image');
  near(pasted.width*50,180);
  const imageAPI=origin+'/api/board-space/main/'+id+'/images';
  const headers={Authorization:'Bearer '+loginSessions.issue(origin),Origin:origin};
  assert.equal((await fetch(imageAPI+'/'+pasted.asset)).status,401);
  assert.equal((await fetch(imageAPI+'/'+pasted.asset,{headers:{...headers,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(imageAPI,{method:'POST',headers,body:'not an image'})).status,415);
  assert.ok(!requests.includes('https://source.invalid/'));
  await checkPixels(photo);
  const pos=await box(photo);
  near(pos.x,px); near(pos.y,py); near(pos.width,2*pos.height);
  await drag(px+15,py+15,21,-14);
  await saved();
  const shifted=await box(photo);
  near(shifted.x,px+21); near(shifted.y,py-14);
  const corner=await box('.diagram-image [data-resize]');
  await drag(corner.x+corner.width/2,corner.y+corner.height/2,36,18);
  await saved();
  const resized=await box(photo);
  near(resized.x,shifted.x); near(resized.y,shifted.y);
  near(resized.width,shifted.width+36); near(resized.height,resized.width/2);
  await page.keyboard.press('Delete');
  await saved();
  assert.deepEqual(read(),beforeClear);
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await saved();
  await checkPixels(photo);
  await page.reload();
  await saved();
  await checkPixels(photo);
  const reopened=await box(photo);
  for (const key of ['x','y','width','height']) near(reopened[key],resized[key]);
  const submitted=page.waitForResponse(r=>r.url().endsWith('/'+id+'/submit'));
  await page.click('.bs-editor .bs-submit');
  assert.equal((await submitted).status(),202);
  await page.waitForSelector('.bs-editor .bs-submit[aria-busy="true"]');
  const [token]=submissions;
  const turn=claimTurn(businessRoot,token);
  assert.equal(turn.document.marks.at(-1).asset,pasted.asset);
  const png=readFileSync(turn.imageFiles[pasted.asset]);
  assert.equal(png.readUInt32BE(16),180);
  await finishTurn(businessRoot,token,turn.document);
  await page.waitForSelector('.bs-editor .bs-submit[aria-busy="false"]');
  await checkPixels(photo);
  // A webview which ignores fullscreen requests and lacks a popover top layer.
  await page.setViewport({width:390,height:780,hasTouch:true});
  await page.click('#bsFit');
  const viewer='.bs-editor loom-chat-board';
  await page.$eval(viewer,b=>{b.requestFullscreen=async()=>{};b.showPopover=undefined;});
  await page.tap(viewer+' [aria-label="全屏"]');
  await page.waitForSelector(viewer+' .board-screen[data-turned]',{visible:true});
  assert.deepEqual(await box(viewer),{x:0,y:0,width:390,height:780});
  await snap('legacy-landscape');
  assert.ok(await page.$eval(viewer,b=>b.contains(document.elementFromPoint(315,748))));
  await page.mouse.move(250,180);
  assert.equal(await pasteImage(),true);
  await saved();
  const rotated=await box('.bs-editor .diagram-image.selected image');
  near(rotated.y,180); near(rotated.x+rotated.width,250); near(rotated.height,2*rotated.width);
  await page.tap(viewer+' [aria-label="撤销"]');
  await saved();
  await page.tap(viewer+' [aria-label="退出全屏"]');
  await page.setViewport({width:1280,height:850,hasTouch:true});
  await page.click('#bsFit');
  await checkPaperScale(viewer);
  await page.click('.bs-collapse');
  await checkPixels('loom-board-preview .diagram-image image');
  assert.deepEqual(errors,[]);
  assert.deepEqual(visits,[undefined,undefined]);
  console.log('OK: paste, selection, move/resize, undo, reload, previews, rotation, 20/80/100% paper sizes and manual drags.');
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
