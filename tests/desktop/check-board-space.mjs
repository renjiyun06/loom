import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {boardOperation,pendingBoardChanges} from '../../src/tools/chat-boards.mjs';
import {claimTurn,failTurn,finishTurn,workspaceBoard} from '../../src/tools/board-workspace.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';

const puppeteer=createRequire(join(root,'runtime/mermaid/package.json'))('puppeteer-core');
const temp=mkdtempDisposableSync(join(tmpdir(),'loom-space-'));
const businessRoot=temp.path;
const create=(chat,key,title)=>boardOperation(businessRoot,chat,{operation:'create',message:'test',key,
  document:{title,marks:[{id:'mA',type:'text',x:0,y:0,text:'桌子'}]}});
create('private','hidden','未注册会话');
create('main','other','客厅布局');
const {id}=create('cedar','study','书房布局');
const calls=[];
const bridge={
  state:async()=>({messages:[],busy:false}),
  dispatchBoard:async token=>calls.push({token,turn:claimTurn(businessRoot,token)}),
};
const loginSessions=new LoginSessions(':memory:');
const server=createServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const Authorization='Bearer '+loginSessions.issue(origin);
server.on('request',createHandler({origin,username:'test',passwordSalt:'00'.repeat(16),
  passwordHash:'00'.repeat(32),loginSessions,businessRoot},bridge));
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
const page=await browser.newPage();
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.setDefaultTimeout(6000);
const snap=async name=>{
  if (process.env.LOOM_BOARD_SCREENSHOTS)
    await page.screenshot({path:join(process.env.LOOM_BOARD_SCREENSHOTS,name+'.png')});
};
async function drag(x,y,dx,dy) {
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+dx,y+dy,{steps:8});
  await page.mouse.up();
}
try {
  const api=origin+'/api/board-space';
  assert.equal((await fetch(api)).status,401);
  assert.equal((await fetch(api,{headers:{Authorization,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(api+'/main/'+id,{headers:{Authorization}})).status,404);
  assert.equal((await fetch(api+'/cedar/'+id+'/submit',{headers:{Authorization}})).status,405);
  await page.setViewport({width:1280,height:800});
  await page.evaluateOnNewDocument(token=>localStorage.setItem('loom-web-session',token),Authorization.slice(7));
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const url=new URL(req.url());
    if (url.origin!==origin) return req.abort();
    if (url.pathname.startsWith('/api/') && !/^\/api\/(state|board-space)(\/|$)/.test(url.pathname))
      return req.respond({contentType:'application/json',body:'{}'});
    return req.continue();
  });
  await page.goto(origin+'/');
  await page.waitForSelector('#navBoards',{visible:true});
  await page.click('#navBoards');
  const card='.bs-tile[href="#boards/cedar/'+id+'"]';
  await page.waitForSelector(card+' svg [data-object]');
  assert.equal(await page.$$eval('.bs-tile',cards=>cards.length),2);
  await snap('overview');
  const tile=await page.$(card);
  const start=await tile.boundingBox();
  await drag(start.x+60,start.y+65,70,85);
  assert.equal(page.url(),origin+'/#boards');
  const moved=await tile.boundingBox();
  assert.equal(Math.round(moved.x-start.x),70);
  await page.click('#bsArrange');
  assert.deepEqual(await tile.boundingBox(),start);
  await page.click('#bsUndo');
  assert.deepEqual(await tile.boundingBox(),moved);
  await page.click('#bsIn');
  assert.ok((await tile.boundingBox()).width>moved.width);
  await page.click('#bsZoom');
  await drag(130,550,60,40);
  assert.equal(Math.round((await tile.boundingBox()).x-moved.x),60);
  await page.type('#bsSearch','书房');
  assert.equal(await page.$$eval('.bs-tile:not([hidden])',tiles=>tiles.length),1);
  await page.click(card);
  await page.waitForSelector('#bsEditor [data-object="mA"]');
  await snap('detail');
  await page.click('#bsSubmit');
  await page.waitForSelector('#bsNotice:not([hidden])');
  assert.equal(calls.length,0);
  await page.click('#bsEditor [data-tool="stroke"]');
  const area=await (await page.$('#bsEditor .board-surface')).boundingBox();
  assert.ok(area.height>300);
  await drag(area.x+135,area.y+145,90,65);
  await page.waitForFunction(()=>document.getElementById('bsStatus').textContent==='草稿已保存');
  assert.equal(calls.length,0);
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').document.marks.length,2);
  assert.deepEqual(pendingBoardChanges(businessRoot,'cedar'),[]);
  await page.reload();
  await page.waitForSelector('#bsEditor .board-stroke');
  await page.locator('#bsEditor [data-object="mA"]').click();
  await page.type('#bsQuestion','可以换个位置吗？');
  await page.click('#bsSubmit');
  await page.waitForFunction(()=>document.getElementById('bsStatus').textContent.includes('等待'));
  assert.equal(calls.length,1);
  const [{token,turn}]=calls;
  assert.equal(turn.chat,'cedar');
  assert.equal(turn.id,id);
  assert.equal(turn.question,'可以换个位置吗？');
  assert.equal(turn.previous.marks.length,1);
  assert.equal(turn.userChanges.added.length,1);
  assert.ok(turn.selectedIds.includes('mA'));
  await page.reload();
  await page.waitForSelector('#bsEditor loom-chat-board[inert]');
  assert.equal(calls.length,1);
  turn.document.marks.push({id:'mB',type:'text',x:2,y:3,text:'放在这里'});
  await finishTurn(businessRoot,token,turn.document);
  await page.waitForSelector('#bsEditor [data-object="mB"]');
  assert.equal(await page.$eval('#bsQuestion',input=>input.value),'');
  assert.equal(await page.$('#bsEditor [data-board-selected]'),null);
  assert.deepEqual(pendingBoardChanges(businessRoot,'cedar'),[]);
  await page.type('#bsQuestion','再换个位置？');
  await page.click('#bsSubmit');
  await page.waitForSelector('#bsEditor loom-chat-board[inert]');
  await page.waitForResponse(r=>r.url().endsWith('/status') && r.ok());
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].turn.previous,turn.document);
  assert.deepEqual(calls[1].turn.selectedIds,[]);
  assert.ok(failTurn(businessRoot,calls[1].token));
  await page.waitForFunction(()=>document.getElementById('bsQuestion').value==='再换个位置？');
  assert.equal(await page.$eval('#bsSubmit',b=>b.disabled),false);
  await page.click('#bsBack');
  await page.waitForSelector('#bsWorld [data-object="mB"]');
  await page.click('#bsBack');
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.waitForSelector('#phoneHeaderGrip',{visible:true});
  await page.tap('#phoneHeaderGrip');
  await page.waitForSelector('#phoneChatTools #navBoards',{visible:true});
  await page.tap('#navBoards');
  await page.waitForSelector(card+' svg [data-object]');
  await page.tap('#bsArrange');
  await snap('phone');
  await page.tap(card);
  await page.waitForSelector('#bsEditor [data-object="mB"]');
  assert.ok(await page.$eval('#bsEditor [data-object="mB"]',n=>n.getBoundingClientRect().right<=innerWidth));
  assert.equal(await page.$eval('#bsQuestion',input=>input.value),'再换个位置？');
  await snap('phone-detail');
  const rect=await (await page.$('#bsSubmit')).boundingBox();
  assert.ok(rect.x+rect.width<=390 && rect.y+rect.height<=844);
  assert.deepEqual(errors,[]);
  console.log('OK: authorization, board navigation, pan, drag, zoom, arrange/undo, search, autosave, submit, return, phone.');
} catch (error) {
  console.error(page.url(),errors,(await page.evaluate(()=>document.body.innerText)).slice(0,400));
  await snap('failure');
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  loginSessions.close();
  temp.remove();
}
