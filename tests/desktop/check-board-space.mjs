import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';
import {boardOperation,pendingBoardChanges} from '../../src/tools/chat-boards.mjs';
import {createWorkspaceBoard,claimTurn,failTurn,finishTurn,workspaceBoard} from '../../src/tools/board-workspace.mjs';
import {createHandler} from '../../src/web/server.mjs';
import {LoginSessions} from '../../src/web/login-sessions.mjs';
import {boardContext} from '../../src/tools/board-context.mjs';
import {regionSamples} from '../../src/web/board-region-samples.mjs';
import spatialFormat from '../../src/web/spatial/project-format.js';

const puppeteer=createRequire(join(root,'runtime/mermaid/package.json'))('puppeteer-core');
const temp=mkdtempDisposableSync(join(tmpdir(),'loom-space-'));
const businessRoot=temp.path;
const create=(chat,key,title)=>boardOperation(businessRoot,chat,{operation:'create',message:'test',key,
  document:{title,marks:[{id:'mA',type:'text',x:0,y:0,text:'桌子'}]}});
create('private','hidden','未注册会话');
create('main','other','聊天中的客厅');
const {id:chatId}=create('cedar','study','聊天中的书房');
const marks=[{id:'mA',type:'text',x:0,y:0,text:'桌子'}];
await createWorkspaceBoard(businessRoot,'main',{title:'客厅布局',marks});
const {id}=await createWorkspaceBoard(businessRoot,'cedar',{title:'书房布局',marks});
const calls=[];
// Exercise the same activity reader and event stream as Chat. Keep the
// last selected chat (main) distinct from the board being edited (cedar).
const overviewDatabase=join(businessRoot,'activity.sqlite');
const activity=new DatabaseSync(overviewDatabase);
activity.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE loom_activities(seq INTEGER PRIMARY KEY, visible INTEGER, data TEXT, change_revision INTEGER, call_id TEXT, item_id TEXT);
  CREATE INDEX loom_activity_revision ON loom_activities(change_revision);
  CREATE TABLE calls(request_id TEXT PRIMARY KEY,state TEXT,request_json TEXT,result_json TEXT);
  INSERT INTO calls VALUES('main','started','{"prompt":"主会话的任务","clientKey":"main-key","action":"ask"}',NULL),
    ('cedar','started','{"prompt":"检查书房布局","clientKey":"cedar-key","action":"ask"}',NULL);
  CREATE TABLE loom_sessions(id TEXT PRIMARY KEY,client_key TEXT);
  INSERT INTO loom_sessions VALUES('main','main-key'),('cedar','cedar-key');
  CREATE TABLE loom_web_activity_owner(client_key TEXT,seq INTEGER,PRIMARY KEY(client_key,seq)) WITHOUT ROWID;`);
function publish(session,seq,item) {
  activity.exec('BEGIN');
  activity.prepare('INSERT INTO loom_activities VALUES(?,1,?,?,?,?)')
    .run(seq,JSON.stringify({at:new Date().toISOString(),status:'completed',...item}),seq,session,String(seq));
  activity.prepare('INSERT INTO loom_web_activity_owner VALUES(?,?)').run(session+'-key',seq);
  activity.exec('COMMIT');
}
publish('main',1,{type:'agentMessage',phase:'commentary',text:'主会话的进度'});
publish('cedar',2,{type:'agentMessage',phase:'commentary',text:'正在查看**书桌**的位置。'});
const bridge={
  state:async()=>({messages:[],busy:false}),
  // Hold the first request in the queue while the user navigates the board.
  dispatchBoard:async token=>calls.push({token,turn:calls.length ? claimTurn(businessRoot,token) : null}),
};
const loginSessions=new LoginSessions(':memory:');
const server=createServer();
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const Authorization='Bearer '+loginSessions.issue(origin);
server.on('request',createHandler({origin,username:'test',passwordSalt:'00'.repeat(16),
  passwordHash:'00'.repeat(32),loginSessions,businessRoot,overviewDatabase},bridge));
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
const page=await browser.newPage();
const errors=[];
const chatBoardRequests=[];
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
  const createPost=(data,headers={Authorization})=>fetch(api,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(data),
  });
  const valid={session:'main',title:'空白画板'};
  assert.equal((await createPost(valid,{})).status,401);
  assert.equal((await createPost(valid,{Authorization,Origin:'https://other.invalid'})).status,403);
  for (const invalid of [{session:'private'},{session:null},{title:'  '},{title:'长'.repeat(161)},{title:42}])
    assert.equal((await createPost({...valid,...invalid})).status,400);
  assert.equal((await fetch(api,{headers:{Authorization,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(api+'/main/'+id,{headers:{Authorization}})).status,404);
  assert.equal((await fetch(api+'/cedar/'+chatId,{headers:{Authorization}})).status,404);
  assert.equal((await fetch(api+'/cedar/'+id+'/submit',{headers:{Authorization}})).status,405);
  assert.equal((await fetch(api+'/archived')).status,401);
  const archiveURL=api+'/cedar/'+id+'/archive';
  const lockURL=api+'/cedar/'+id+'/zoom-lock';
  assert.equal((await fetch(lockURL,{headers:{Authorization}})).status,405);
  assert.equal((await fetch(lockURL,{method:'POST',headers:{Origin:origin}})).status,401);
  assert.equal((await fetch(lockURL,{method:'POST',headers:{Authorization,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await fetch(archiveURL,{headers:{Authorization}})).status,405);
  assert.equal((await fetch(archiveURL,{method:'POST',headers:{Authorization,Origin:'https://other.invalid'}})).status,403);
  await page.setViewport({width:1280,height:800});
  await page.evaluateOnNewDocument(token=>localStorage.setItem('loom-web-session',token),Authorization.slice(7));
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const url=new URL(req.url());
    if (/^\/api\/(chat\/[^/]+\/)?boards?\//.test(url.pathname)) chatBoardRequests.push(url.pathname);
    if (url.origin!==origin) return req.abort();
    if (url.pathname.startsWith('/api/') && !/^\/api\/(state|sessions|board-space|chat-activity)(\/|$)/.test(url.pathname))
      return req.respond({contentType:'application/json',body:'{}'});
    return req.continue();
  });
  await page.goto(origin+'/');
  await page.waitForSelector('#navBoards',{visible:true});
  await page.click('#navBoards');
  const card='.bs-cover[href="#boards/cedar/'+id+'"]';
  const other='.bs-cover[href^="#boards/main/"]';
  const primary='.bs-tile:has('+card+')', secondary='.bs-tile:has('+other+')';
  const box=async selector=>(await page.$(selector)).boundingBox();
  const grip=(tile,edge)=>tile+' .bs-resize[data-edge="'+edge+'"]';
  const resize=async(tile,edge,dx,dy)=>{
    const r=await box(grip(tile,edge));
    await drag(r.x+r.width/2,r.y+r.height/2,dx,dy);
  };
  const checkDragOnly=async tile=>{
    const corner=grip(tile,'se'), before=await box(tile);
    await page.hover(corner);
    assert.deepEqual(await page.$eval(corner,el=>{
      const style=getComputedStyle(el);
      return [el.matches(':hover'),el.localName,el.tabIndex,style.cursor,style.backgroundColor,style.boxShadow];
    }),[true,'span',-1,'nwse-resize','rgba(0, 0, 0, 0)','none']);
    await page.click(corner);
    await page.click(corner,{count:2});
    assert.deepEqual(await box(tile),before,'Clicks on the resize corner must leave the dimensions unchanged');
  };
  const checkCanvas=async()=>{
    const stage=await box('#boardSpace'), tools=await box('.bs-toolbar');
    assert.equal(stage.y,0);
    assert.equal(await page.$('#bsBack, #boardSpace > header'),null);
    assert.ok(await page.$('#bsCreate[aria-label="新建画板"] svg use[href="#lucide-square-plus"]'));
    assert.ok(tools.x>=stage.x && (await box('#bsCreate')).width>24);
    assert.ok(await page.$('#bsArrange[aria-label="排列整齐"] svg use[href="#lucide-layers"]'));
    assert.equal(await page.$eval('#bsArrange',el=>el.textContent.trim()),'');
    assert.equal((await box('#bsArrange')).width,(await box('#bsFindToggle')).width);
    assert.ok(Math.abs(stage.x+stage.width-tools.x-tools.width)<=6);
    assert.ok(Math.abs(stage.height-tools.y-tools.height)<=6);
    assert.ok(await page.$eval('.bs-title',title=>{
      const s=getComputedStyle(title), parent=getComputedStyle(title.closest('main'));
      return s.fontWeight===parent.getPropertyValue('--weight-medium').trim() &&
        s.fontFamily.includes('Noto Sans SC') && parseFloat(s.fontSize)===(innerWidth>832 ? 15 : 17);
    }));
  };
  await page.waitForSelector(card+' svg [data-object]');
  assert.equal(await page.$$eval('.bs-tile',cards=>cards.length),2);
  assert.equal(await page.$eval(card+' .bs-owner',n=>n.textContent),'cedar');
  assert.equal(await page.$eval(other+' .bs-owner',n=>n.textContent),'main');
  await checkCanvas();
  assert.equal(await page.$('.bs-toolbar [title]'),null);
  const ownerField='#bsCreateForm loom-select.settings-select .picker-field';
  const ownerMenu='#bsCreateDialog > .field-options[role="listbox"][aria-label="所属会话"]';
  const checkOwnerMenu=async()=>{
    await page.waitForSelector(ownerMenu,{visible:true});
    const field=await box(ownerField), heading=await box('#bsCreateTitle'), menu=await box(ownerMenu);
    assert.equal(field.width,heading.width);
    assert.equal(field.height,heading.height);
    assert.equal(field.x,heading.x);
    assert.ok(Math.abs(menu.x-field.x)<1 && Math.abs(menu.width-field.width)<1);
    assert.ok(menu.y+menu.height<=field.y || menu.y>=field.y+field.height);
    assert.ok(await page.$eval(ownerField,button=>{
      const icon=button.nextElementSibling.getBoundingClientRect();
      const field=button.getBoundingClientRect(), style=getComputedStyle(button);
      const inset=parseFloat(style.paddingLeft)+parseFloat(style.borderLeftWidth);
      return Math.abs(field.right-icon.right-inset)<1 &&
        Math.abs(icon.top+icon.height/2-field.top-field.height/2)<1 &&
        style.paddingLeft===getComputedStyle(document.querySelector('#bsCreateTitle')).paddingLeft;
    }));
    assert.deepEqual(await page.$$eval(ownerMenu+' [role="option"]',rows=>rows.map(row=>
      [row.textContent,row.getAttribute('aria-selected'),getComputedStyle(row.querySelector('svg')).visibility])),
      [['main','true','visible'],['cedar','false','hidden']]);
  };
  await page.click('#bsCreate');
  await page.waitForSelector(ownerField+':enabled',{visible:true});
  assert.ok(await page.$('#bsCreateSession[hidden]'));
  assert.equal(await page.$eval(ownerField,b=>b.getAttribute('aria-label')),'所属会话，main');
  assert.deepEqual(await page.$eval('#bsCreateSession',s=>[s.value,...Array.from(s.options,o=>o.value)]),['main','main','cedar']);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'bsCreateTitle');
  await page.type('#bsCreateTitle','   ');
  assert.ok(await page.$('#bsCreateSubmit:disabled'));
  await page.keyboard.press('Home');
  await page.type('#bsCreateTitle','新项目草图');
  await snap('create');
  await page.click(ownerField);
  await checkOwnerMenu();
  await snap('create-menu');
  await page.keyboard.press('Escape');
  assert.ok(await page.$(ownerField+':focus[aria-expanded="false"]'));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(ownerField,b=>b.textContent),'cedar');
  assert.equal(await page.$eval('#bsCreateSession',s=>s.value),'cedar');
  await page.keyboard.press('Escape');
  assert.equal(await page.$('#bsCreateDialog[open]'),null);
  const selectTool=tile=>page.click(tile+' [data-tool="select"]');
  const shortcut=async key=>{
    await page.keyboard.down('Control');
    try { await page.keyboard.press(key); } finally { await page.keyboard.up('Control'); }
  };
  const checkHand=async tile=>{
    assert.ok(await page.$(tile+' .board-tools button:first-child[data-tool="hand"][aria-pressed="true"] use[href="#lucide-hand"]'));
    assert.equal(await page.$(tile+' .board-controls [title]'),null);
    assert.equal(await page.$(tile+' .bs-handle [title]'),null);
  };
  await snap('overview');
  // Three zoom-out steps show 55%. Opening a board must preserve the
  // underlying transform, not just the rounded percentage on the button.
  const overview=()=>page.$eval('#bsWorld',world=>world.style.transform);
  const maximize=' [aria-label="铺满画板区"]', restorePanel=' [aria-label="还原画板窗口"]';
  const drawerGap=viewer=>page.$eval(viewer,board=>
    board.getBoundingClientRect().bottom-board.querySelector('.bs-activity-drawer').getBoundingClientRect().bottom);
  const checkMaximized=async board=>{
    await page.waitForSelector(board+restorePanel,{visible:true});
    assert.deepEqual(await box(board),await box('#boardSpace'));
    assert.equal(await box('.bs-toolbar'),null);
    assert.ok(await page.$eval(board,b=>!document.fullscreenElement && !b.hasAttribute('data-fullscreen') &&
      !b.screenFrame.hasAttribute('data-turned') && !b.hasAttribute('popover') &&
      b.querySelector('.bs-activity-drawer').checkVisibility()));
  };
  for (let i=0;i<3;i++) await page.click('#bsOut');
  assert.equal(await page.$eval('#bsZoom',n=>n.textContent),'55%');
  const viewAt55=await overview(), neighborAt55=await box(secondary);
  await page.click('#bsZoomLock');
  assert.ok(await page.$eval('#bsZoomLock',b=>b.ariaPressed==='true' &&
    ['bsIn','bsOut','bsZoom','bsFit'].every(id=>document.getElementById(id).disabled)));
  await page.focus('#bsCanvas');
  for (const key of ['=', '-', '0']) await page.keyboard.press(key);
  const wheelOver=async selector=>{
    await page.hover(selector);
    await page.$eval(selector,n=>{
      window.wheelHandled=new Promise(resolve=>n.addEventListener('wheel',e=>resolve(e.defaultPrevented),{once:true}));
    });
    await page.mouse.wheel({deltaY:-120});
    assert.equal(await page.evaluate(()=>window.wheelHandled),true);
  };
  await wheelOver('#bsCanvas');
  assert.equal(await overview(),viewAt55);
  const boardLock=' [aria-label="锁定画布缩放"]';
  const toggleBoardLock=async(tile,locked)=>{
    await page.click(tile+boardLock);
    await page.waitForSelector(tile+boardLock+'[aria-pressed="'+locked+'"]:not([aria-disabled])');
  };
  for (let cycle=0;cycle<2;cycle++) {
    await page.click(card+' .bs-title');
    await page.waitForSelector(primary+' .bs-editor [data-object="mA"]');
    await checkHand(primary);
    if (!cycle) {
      assert.ok(await page.$eval(primary+' loom-chat-board',v=>v.fitted && v.zoomLocked &&
        v.zoomLock.ariaPressed==='true' && v.zoomControls.every(b=>b.disabled)));
      const initial=await page.$eval(primary+' loom-chat-board',v=>v.scale);
      await wheelOver(primary+' .board-surface');
      assert.equal(await page.$eval(primary+' loom-chat-board',v=>v.scale),initial);
      await toggleBoardLock(primary,false);
      assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').zoomLocked,false);
      assert.equal(await page.$eval('#bsZoomLock',b=>b.ariaPressed),'true');
      // At 55% zoom the grip still tracks the pointer in screen pixels.
      const tab=primary+' .bs-activity-toggle', slot=primary+' .bs-activity-drawer';
      const row=await box(tab), center=row.x+row.width/2, y=row.y+row.height/2;
      await page.mouse.move(center,y);
      await page.mouse.down();
      await page.mouse.move(center,y-48,{steps:4});
      assert.ok(Math.abs(row.y-(await box(slot)).y-48)<2);
      await page.mouse.up();
      await page.waitForSelector(tab+'[aria-expanded="true"]');
      const before=await box(primary), board=primary+' loom-chat-board';
      await page.click(primary+maximize);
      await checkMaximized(board);
      assert.equal(await box(secondary),null);
      assert.ok((await box('#navBoards')).width>0 && (await box(board)).x>0);
      assert.equal(await page.$eval(tab,b=>b.ariaExpanded),'true');
      await snap('maximized');
      // Escape belongs to the focused drawer first, then the board.
      await page.focus(tab);
      await page.keyboard.press('Escape');
      await page.waitForSelector(tab+'[aria-expanded="false"]');
      await checkMaximized(board);
      await page.keyboard.press('Escape');
      assert.deepEqual(await box(primary),before);
    } else assert.equal(await page.$eval(primary+boardLock,b=>b.ariaPressed),'false');
    assert.equal(await overview(),viewAt55);
    assert.deepEqual(await box(secondary),neighborAt55);
    await page.click(primary+' .bs-collapse');
    assert.equal(await overview(),viewAt55);
  }
  await page.click('#bsZoomLock');
  await page.click('#bsZoom');
  await page.click('#bsIn');
  const magnified=await overview();
  await page.click(card);
  await page.waitForSelector(primary+' .bs-collapse');
  assert.equal(await overview(),magnified);
  await page.click(primary+' .bs-collapse');
  await page.click('#bsZoom');
  const original=await box(primary), otherBox=await box(secondary);
  await resize(primary,'se',104,64);
  const larger={...original,width:original.width+104,height:original.height+64};
  assert.deepEqual(await box(primary),larger);
  assert.deepEqual(await box(secondary),otherBox);
  assert.equal(await page.$('.bs-panel'),null);
  await page.click('#bsArrange');
  const sorted=await box(primary);
  assert.deepEqual(sorted,original);
  assert.ok(sorted.x+sorted.width<=(await box(secondary)).x);
  await page.click('#bsUndo');
  await page.reload();
  await page.waitForSelector(card+' svg [data-object]');
  assert.deepEqual(await box(primary),larger);
  await resize(primary,'nw',24,16);
  assert.deepEqual(await box(primary),{x:larger.x+24,y:larger.y+16,width:larger.width-24,height:larger.height-16});
  await resize(primary,'nw',-24,-16);
  await page.click('#bsIn');
  const zoomed=await box(primary);
  await resize(primary,'e',61,18);
  const wider=await box(primary);
  assert.equal(Math.round(wider.width-zoomed.width),61);
  assert.equal(wider.height,zoomed.height);
  await page.click('#bsZoom');
  const customCover=await box(primary);
  assert.equal(customCover.width,larger.width+50);
  await checkDragOnly(primary);
  await resize(primary,'se',original.width-customCover.width,original.height-customCover.height);
  assert.deepEqual(await box(primary),original);
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').revision,1);
  const tile=await page.$(primary);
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
  await page.click('#bsFindToggle');
  await page.type('#bsSearch','书房');
  assert.equal(await page.$$eval('.bs-tile:not([hidden])',tiles=>tiles.length),1);
  await page.type('#bsSearch','无匹配');
  assert.equal(await page.$eval('#bsNotice',n=>n.innerText),'没有找到匹配的画板');
  await page.keyboard.press('Escape');
  await page.click('#bsArrange');
  await page.click('#bsZoom');
  const neighbor=await box(secondary);
  await page.click(other);
  await page.waitForSelector(secondary+' .bs-editor [data-object="mA"]');
  await checkHand(secondary);
  await selectTool(secondary);
  await page.locator(secondary+' .bs-editor [data-object="mA"]').click();
  await page.waitForSelector(secondary+' .bs-editor [data-board-selected]');
  assert.equal(await page.$eval('#bsZoom',n=>n.textContent),'100%');
  const openNeighbor=await box(secondary);
  assert.equal(openNeighbor.x,neighbor.x);
  assert.equal(openNeighbor.y,neighbor.y);
  assert.deepEqual(await box(primary),start);
  await page.click(card);
  await page.waitForSelector(primary+' .bs-editor [data-object="mA"]');
  assert.equal(page.url(),origin+'/#boards');
  assert.equal(await page.$$eval('.bs-panel',els=>els.length),2);
  // The newly opened board owns the shortcut, even with an existing selection next door.
  await shortcut('a');
  assert.ok(await page.$(primary+' .board-surface[data-mode="select"] [data-object="mA"].selected'));
  assert.ok(await page.$(secondary+' .board-surface [data-object="mA"].selected'));
  assert.equal(await page.evaluate(()=>getSelection().toString()),'');
  const primaryArea=await box(primary+' .board-surface');
  await page.mouse.click(primaryArea.x+60,primaryArea.y+90);
  await page.keyboard.press('Escape');
  const summaryTitle=' .bs-activity-toggle .chat-activity-current > .chat-summary-row > .chat-summary-title';
  const waitForSummary=(tile,name)=>page.waitForFunction((selector,name)=>{
    const title=document.querySelector(selector);
    return title?.checkVisibility() && title.textContent===name;
  },{},tile+summaryTitle,name);
  await waitForSummary(primary,'更新进度');
  await waitForSummary(secondary,'更新进度');
  // Mount a receiver after the initial page without changing the saved drawing.
  const station=primary+' .board-station';
  const receiver=regionSamples.find(s=>s.title==='星港信号站');
  await page.$eval(primary+' loom-chat-board',(b,region)=>b.regions.draw([
    {id:'mReceiver',type:'stroke',points:[[-5,4],[5,4],[5,-4],[-5,-4]],region},
  ]),receiver);
  assert.deepEqual(await page.$eval(station,n=>[n.inert,n.querySelector('b').textContent,n.querySelectorAll('li').length]),
    [true,'cedar',1]);
  await page.$eval(primary+' .bs-activity-toggle',button=>{
    new MutationObserver(changes=>{
      if (changes.some(change=>[...change.addedNodes].some(node=>node.classList?.contains('chat-activity-outgoing'))))
        button.dataset.rolls=String(Number(button.dataset.rolls || 0)+1);
    }).observe(button,{subtree:true,childList:true});
  });
  publish('cedar',3,{type:'dynamicToolCall',tool:'read_board',status:'inProgress',arguments:{code:'TEST_PRIVATE'}});
  await waitForSummary(primary,'read_board');
  await page.waitForSelector(station+' li:first-child[data-state=running]');
  await page.waitForSelector(primary+' .bs-activity-toggle[data-rolls="1"][aria-expanded="false"]');
  activity.prepare("UPDATE loom_activities SET change_revision=4, data=json_set(data,'$.status','completed','$.durationMs',320) WHERE seq=3").run();
  await page.waitForSelector(primary+' .bs-activity-toggle .chat-summary-status[data-state="completed"]');
  assert.deepEqual(await page.$$eval(station+' li',rows=>rows.map(row=>row.lastChild.textContent)),['320 ms','—']);
  assert.equal(await page.$eval(primary+' .bs-activity-toggle',n=>n.dataset.rolls),'1');
  publish('cedar',5,{type:'dynamicToolCall',tool:'read_board',status:'inProgress'});
  await page.waitForSelector(primary+' .bs-activity-toggle[data-rolls="2"] .chat-summary-status[data-state="running"]');
  await waitForSummary(primary,'read_board');
  assert.equal(await page.$eval(secondary+summaryTitle,n=>n.textContent),'更新进度');
  assert.equal(await page.$('.bs-activity-panel .chat-turn'),null);
  assert.equal(calls.length,0);
  assert.ok(!await page.$eval(primary+' .bs-activity-toggle',n=>n.textContent.includes('TEST_PRIVATE')));
  assert.deepEqual(await page.$$eval(station+' li',rows=>rows.map(row=>row.children[1].textContent)),
    ['read_board','read_board','更新进度']);
  assert.doesNotMatch(await page.$eval(station,n=>n.textContent),/TEST_PRIVATE|主会话的进度|书桌/);
  await page.$eval(primary+' loom-chat-board',b=>b.regions.draw(b.record.doc.marks));
  const expanded=await box(primary);
  assert.equal(expanded.x,start.x);
  assert.equal(expanded.y,start.y);
  assert.ok(expanded.x+expanded.width>openNeighbor.x);
  assert.deepEqual(await box(secondary),openNeighbor);
  await resize(primary,'s',45,-80);
  assert.deepEqual(await box(primary),{...expanded,height:expanded.height-80});
  assert.deepEqual(await box(secondary),openNeighbor);
  assert.ok(await page.$(secondary+' .bs-editor [data-board-selected]'));
  await checkDragOnly(primary);
  await resize(primary,'se',0,80);
  assert.deepEqual(await box(primary),expanded);
  await drag(expanded.x+40,expanded.y+18,-105,50);
  const pulled=await box(primary);
  assert.equal(Math.round(pulled.x-expanded.x),-105);
  assert.deepEqual(await box(secondary),openNeighbor);
  await snap('overlap');
  // A pending paste on either board must prevent closing both.
  await page.$eval(secondary+' loom-chat-board',v=>{v.webPages.pasting=Promise.resolve();});
  await page.click('#bsArrange');
  await page.waitForFunction(()=>document.querySelector('#bsNotice').textContent.includes('客厅布局'));
  assert.equal(await page.$$eval('.bs-panel',nodes=>nodes.length),2);
  await page.$eval(secondary+' loom-chat-board',v=>{v.webPages.pasting=null;});
  await page.click('#bsArrange');
  await page.waitForSelector('.bs-panel',{hidden:true});
  assert.equal(await page.$('loom-chat-board[data-standalone]'),null);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('loom:board-space:2:open')),'[]');
  const a=await box(primary),b=await box(secondary);
  assert.deepEqual(a,original);
  assert.deepEqual(b,otherBox);
  await snap('arranged');
  await page.click('#bsUndo');
  await page.waitForSelector(secondary+' .bs-editor [data-board-selected]');
  assert.deepEqual(await box(primary),pulled);
  assert.deepEqual(await box(secondary),openNeighbor);
  assert.ok(await page.$(secondary+' .bs-editor [data-board-selected]'));
  assert.equal(await page.$(primary+' .bs-editor [data-board-selected]'),null);
  await page.click(secondary+' .bs-collapse');
  // The collapsed tile still overlaps the other board's top-right controls.
  await page.click(primary+' .bs-panel .bs-title');
  assert.equal(await page.$$eval('.bs-panel',els=>els.length),1);
  const beforeEdit=await box(primary);
  await resize(primary,'se',94,46);
  const resized=await box(primary);
  assert.deepEqual(resized,{...beforeEdit,width:beforeEdit.width+94,height:beforeEdit.height+46});
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').revision,1);
  await page.click('.bs-collapse');
  assert.equal((await box(primary)).width,original.width);
  await page.click(card);
  await page.waitForSelector(primary+' .bs-editor [data-object="mA"]');
  assert.deepEqual(await box(primary),resized);
  await checkDragOnly(primary);
  await resize(primary,'se',-94,-46);
  assert.deepEqual(await box(primary),beforeEdit);
  assert.equal(await page.$('.bs-question, .bs-panel > textarea'),null);
  assert.equal(await page.$eval('.bs-panel .bs-owner',n=>n.textContent),'cedar');
  const submit='.bs-editor .board-command-items .board-head .bs-submit';
  const ready=submit+'[aria-busy="false"]:enabled';
  const busy=submit+'[aria-busy="true"]:disabled .loom-loading-spinner';
  const waitForDraft=async()=>{
    await page.waitForFunction(()=>{
      const record=document.querySelector('.bs-editor loom-chat-board').record;
      return !record.dirty && !record.saving && !record.error;
    });
    assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').draft,true);
  };
  const checkSubmit=async icon=>{
    await page.waitForSelector(icon==='working' ? busy : ready+' use[href="#lucide-'+icon+'"]',{visible:true});
    assert.equal(await page.$('.bs-handle .bs-submit, .bs-panel .bs-status'),null);
    assert.equal(await page.$$eval('.bs-panel .bs-submit',buttons=>buttons.length),1);
    const b=await box(submit), full=await box('.bs-editor [aria-label="全屏"]'), view=await box('.bs-editor .board-surface');
    assert.ok(b.x>=full.x+full.width-1 && Math.abs(b.y-full.y)<1 && Math.abs(b.width-full.width)<1);
    assert.ok(b.y>view.y && b.y-view.y<18 && view.x+view.width-b.x-b.width<18);
    const style=await page.$eval(submit,button=>{
      const css=getComputedStyle(button);
      return {color:css.color,stroke:getComputedStyle(button.querySelector('svg')).stroke,
        ink:getComputedStyle(button.parentNode).color,background:css.backgroundColor,
        shadow:css.boxShadow,focused:button.matches(':focus')};
    });
    assert.equal(style.color,style.ink);
    assert.equal(style.stroke,style.ink);
    assert.equal(style.background,'rgba(0, 0, 0, 0)');
    assert.equal(style.shadow,'none');
    assert.equal(style.focused,false);
    assert.ok(await page.$eval(submit,(button,icon)=>{
      const r=button.getBoundingClientRect();
      return !button.title && (icon==='working' ?
        !button.closest('loom-chat-board').inert && getComputedStyle(button).opacity==='1' :
        button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)));
    },icon));
    assert.doesNotMatch(await page.$eval('.bs-activity-toggle',n=>n.innerText),/处理中|已交回|草稿已保存|可重试/);
    return b;
  };
  await checkSubmit('send');
  assert.equal(await page.$eval(submit,n=>n.ariaLabel),'交给 cedar 处理');
  assert.ok(!await page.$eval('.bs-panel',n=>n.innerText.includes('提交')));
  const toggle='.bs-activity-toggle', history='.bs-activity-panel';
  const drawer='.bs-activity-drawer', arrow=toggle+' .queue-chevron';
  // Compare layout in the editor's axes, including when the phone stays portrait.
  const localBox=selector=>page.$eval(selector,node=>{
    if (!node.getClientRects().length) return null;
    const r=node.getBoundingClientRect();
    return node.closest('[data-turned]') ?
      {x:r.top,y:innerWidth-r.right,width:r.height,height:r.width} :
      {x:r.x,y:r.y,width:r.width,height:r.height};
  });
  async function settleDrawer(open) {
    await page.waitForFunction((selector,open)=>{
      const el=document.querySelector(selector);
      return el.hasAttribute('data-panel-open')===open &&
        el.querySelector('button').ariaExpanded===String(open) &&
        el.querySelector('.bs-activity-panel').hidden!==open && !el.getAnimations().length;
    },{},drawer,open);
  }
  async function checkSummary() {
    await settleDrawer(false);
    const bar=await localBox(toggle), icon=await localBox(toggle+' .activity-icon'), chevron=await localBox(arrow);
    const left=icon.x-bar.x, right=bar.x+bar.width-chevron.x-chevron.width;
    assert.ok(Math.abs(left-right)<2 && right<=10,JSON.stringify({left,right}));
    assert.ok(await page.$eval(toggle,button=>{
      const rect=button.querySelector('.queue-chevron').getBoundingClientRect();
      return button.querySelector('.sr-only').textContent.includes('展开活动记录') &&
        ![...button.querySelectorAll('span')].some(n=>n.textContent.includes('活动记录') && n.offsetWidth>1) &&
        button.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    }));
  }
  async function checkGrip() {
    await settleDrawer(true);
    const handle=await localBox(toggle), body=await localBox(history);
    assert.ok(handle.width<=52 && handle.height<=26);
    assert.ok(Math.abs(handle.x+handle.width/2-body.x-body.width/2)<1);
    assert.ok(Math.abs(handle.y+handle.height/2-body.y)<1);
    assert.equal(await box(arrow),null);
    assert.equal(await box(toggle+' .chat-activity-summary'),null);
    assert.equal(await page.$(toggle+' .bs-status'),null);
    assert.equal(await page.$eval(toggle,button=>button.ariaLabel),'收起活动记录');
    assert.deepEqual(await page.$eval(toggle,button=>{
      const s=getComputedStyle(button);
      return [s.borderStyle,s.outlineStyle,s.boxShadow,s.backgroundColor];
    }),['none','none','none','rgba(0, 0, 0, 0)']);
  }
  const checkFullscreenActivity=async open=>{
    await page.waitForSelector('loom-chat-board:fullscreen .bs-activity-toggle',{visible:true});
    if (open) await checkGrip(); else await checkSummary();
    assert.ok(await page.evaluate(()=>{
      const board=document.fullscreenElement;
      const drawer=board.querySelector('.bs-activity-drawer').getBoundingClientRect();
      const canvas=board.surface.getBoundingClientRect(), turned=board.screenFrame.hasAttribute('data-turned');
      const tools=board.querySelector('.board-tools').getBoundingClientRect();
      return document.querySelectorAll('.bs-activity-drawer').length===1 &&
        (turned ? Math.abs(drawer.left)<1 && Math.abs(drawer.height-innerHeight)<1 &&
          canvas.left>=drawer.right-1 && tools.left>=drawer.right :
          Math.abs(drawer.bottom-innerHeight)<1 && Math.abs(drawer.width-innerWidth)<1 &&
          canvas.bottom<=drawer.top+1 && tools.bottom<=drawer.top);
    }));
    if (open) {
      await page.waitForSelector('loom-chat-board:fullscreen '+history+' .chat-turn[data-turn-id="cedar"]',{visible:true});
      assert.equal(await page.$eval(history,n=>n.innerText.includes('主会话')),false);
    }
  };
  assert.equal(await page.$eval(toggle,n=>n.getAttribute('aria-expanded')),'false');
  assert.equal(await page.$eval(history,n=>n.hidden),true);
  const bar=await box(toggle);
  assert.ok(Math.abs(bar.y+bar.height-beforeEdit.y-beforeEdit.height)<2);
  const checkFloatingTools=async()=>{
    const canvas=await box('.bs-editor .board-surface'), zoom=await box('.bs-editor .board-command-items');
    const dock=await box('.bs-editor .board-tools'), stage=await box('.bs-editor .board-stage');
    assert.equal(canvas.height,stage.height);
    assert.ok(Math.abs(dock.x+dock.width/2-canvas.x-canvas.width/2)<1 && dock.width<canvas.width);
    for(const inset of [zoom.y-canvas.y,canvas.x+canvas.width-zoom.x-zoom.width,canvas.y+canvas.height-dock.y-dock.height])
      assert.ok(inset>0 && inset<=12,JSON.stringify({canvas,zoom,dock}));
  };
  await checkFloatingTools();
  await checkSummary();
  await snap('detail');
  const baseCamera=await overview();
  await drag(bar.x+bar.width/2,bar.y+bar.height/2,0,-90);
  await checkGrip();
  await page.hover(toggle);
  assert.ok(await page.$eval(toggle,button=>button.matches(':hover')));
  await checkGrip();
  const grab=await box(toggle);
  await drag(grab.x+grab.width/2,grab.y+grab.height/2,0,90);
  await checkSummary();
  assert.equal(await overview(),baseCamera);
  assert.deepEqual(await box(primary),beforeEdit);
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await page.focus(toggle);
  await page.keyboard.press('ArrowUp');
  await checkGrip();
  assert.ok(await page.$eval(toggle,button=>button.matches(':focus-visible') &&
    getComputedStyle(button,'::before').backgroundColor===getComputedStyle(button).color));
  await page.keyboard.press('ArrowDown');
  await checkSummary();
  await page.emulateMediaFeatures([]);
  const more='.bs-editor .board-more', palette='.bs-editor .board-palette';
  const beforeMenu=await box('.bs-editor .board-surface');
  await page.click(more);
  assert.deepEqual(await box('.bs-editor .board-surface'),beforeMenu);
  assert.deepEqual(await page.$$eval(palette+' .board-palette-title',nodes=>nodes.map(n=>n.textContent)),['几何作图','变换','测量与标记']);
  const menu=await box(palette), dock=await box('.bs-editor .board-tools');
  assert.ok(menu.y>=beforeMenu.y && menu.y+menu.height<dock.y);
  await snap('tools');
  await page.click(palette+' [data-tool="rotation"]');
  assert.equal(await page.$eval(palette,n=>n.hidden),true);
  assert.equal(await page.$eval('.bs-editor .board-parameter input',n=>n.value),'60');
  await page.click('.bs-editor [data-tool="select"]');
  await page.click(more);
  await page.click('.bs-panel .bs-handle');
  assert.equal(await page.$eval(more,n=>n.ariaExpanded),'false');
  assert.deepEqual(await box('.bs-editor .board-surface'),beforeMenu);
  await page.click('.bs-editor [aria-label="全屏"]');
  await page.waitForSelector('loom-chat-board:fullscreen .bs-submit',{visible:true});
  await checkFullscreenActivity(false);
  await snap('fullscreen-summary');
  await page.click(arrow);
  await checkFullscreenActivity(true);
  await snap('fullscreen-activity');
  await page.keyboard.press('ArrowDown');
  await checkFullscreenActivity(false);
  assert.equal(await overview(),baseCamera);
  await page.click(submit);
  await page.waitForSelector('loom-chat-board:fullscreen .bs-message:not([hidden])',{visible:true});
  assert.ok(await page.$eval(submit,b=>!b.disabled && b.ariaBusy==='false'));
  await page.click('.bs-editor [aria-label="退出全屏"]');
  await page.waitForFunction(()=>!document.fullscreenElement);
  assert.equal(calls.length,0);
  await checkSubmit('send');
  await page.click('.bs-editor [data-tool="stroke"]');
  // A redraw can replace SVG elements between locating one and reading its style.
  const toolCursor=target=>page.evaluate(s=>getComputedStyle(document.querySelector(s)).cursor,primary+' .bs-editor '+target);
  const pencil=await toolCursor('.board-surface');
  assert.match(pencil,/^url\("data:image\/svg\+xml,.*"\) 2 22, crosshair$/);
  assert.equal(await toolCursor('[data-object="mA"]'),pencil);
  await page.evaluate(async cursor=>{
    const icon=new Image();
    icon.src=cursor.match(/^url\("([^"]+)"\)/)[1];
    await icon.decode();
    if (icon.width!==24 || icon.height!==24) throw Error('Invalid pencil cursor');
  },pencil);
  const area=await (await page.$('.bs-editor .board-surface')).boundingBox();
  assert.ok(area.height>300);
  await drag(area.x+135,area.y+145,90,65);
  await waitForDraft();
  assert.equal(await toolCursor('.board-stroke'),pencil);
  const strokeStyle=()=>page.evaluate(selector=>{
    const style=getComputedStyle(document.querySelector(selector));
    return [style.outlineStyle,style.strokeWidth];
  },primary+' .bs-editor .board-stroke');
  assert.deepEqual(await strokeStyle(),['none','2px']);
  publish('cedar',6,{type:'dynamicToolCall',tool:'inspect_layout',status:'completed'});
  await waitForSummary(primary,'inspect_layout');
  await checkSubmit('send');
  await snap('draft-summary');
  assert.equal(calls.length,0);
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').document.marks.length,2);
  assert.deepEqual(pendingBoardChanges(businessRoot,'cedar'),[]);
  await page.reload();
  await page.waitForSelector('.bs-editor .board-stroke');
  await checkHand(primary);
  await selectTool(primary);
  assert.deepEqual(await strokeStyle(),['none','3px']);
  const groupText=primary+' .bs-editor [data-object="mA"]';
  const textBox=await box(groupText);
  await page.keyboard.down('Shift');
  await page.mouse.click(textBox.x+textBox.width/2,textBox.y+textBox.height/2);
  await page.keyboard.up('Shift');
  const groupSelector=primary+' .board-group-selection';
  await page.waitForSelector(groupSelector,{visible:true});
  assert.deepEqual(await strokeStyle(),['none','2px']);
  assert.equal(await page.$eval(groupText,n=>getComputedStyle(n).outlineStyle),'none');
  assert.equal(await page.$$eval(primary+' .diagram-selection',nodes=>nodes.length),1);
  const beforeGroup=workspaceBoard(businessRoot,'cedar',id,'read');
  const originalFrame=await box(groupSelector);
  await snap('selection');
  // Drag from the empty padding of the frame. Escape must drop the preview without saving.
  const gap=[originalFrame.x+2,originalFrame.y+2];
  assert.ok(await page.evaluate(p=>document.elementFromPoint(...p)?.matches('.board-group-selection'),gap));
  await page.mouse.move(...gap);
  await page.mouse.down();
  await page.mouse.move(gap[0]-20,gap[1]+12,{steps:3});
  const previewFrame=await box(groupSelector);
  assert.ok(Math.abs(previewFrame.x-originalFrame.x+20)<1 && Math.abs(previewFrame.y-originalFrame.y-12)<1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await box(groupSelector),originalFrame);
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').revision,beforeGroup.revision);
  await drag(textBox.x+textBox.width/2,textBox.y+textBox.height/2,30,-14);
  await waitForDraft();
  const movedGroup=workspaceBoard(businessRoot,'cedar',id,'read');
  const movedFrame=await box(groupSelector);
  assert.equal(movedGroup.revision,beforeGroup.revision+1);
  assert.ok(Math.abs(movedFrame.x-originalFrame.x-30)<1 && Math.abs(movedFrame.y-originalFrame.y+14)<1);
  const [initialNote,beforeStroke]=beforeGroup.document.marks,[movedNote,movedStroke]=movedGroup.document.marks;
  const dx=movedNote.x-initialNote.x,dy=movedNote.y-initialNote.y;
  assert.ok(dx>0 && dy>0);
  assert.deepEqual(movedStroke.points,beforeStroke.points.map(([x,y])=>[x+dx,y+dy]));
  await page.click(primary+' [aria-label="撤销"]');
  await waitForDraft();
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read').document,beforeGroup.document);
  assert.ok(await page.$(groupSelector));
  const idleButton=await checkSubmit('send');
  await page.hover(submit);
  assert.ok(await page.$eval(submit,b=>getComputedStyle(b).boxShadow!=='none'));
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/submit') && r.ok()),page.click(submit)]);
  assert.deepEqual(await checkSubmit('working'),idleButton);
  assert.equal(await page.$(primary+' [aria-label="归档画板"]'),null);
  await snap('processing');
  await page.$eval(submit,b=>b.click());
  assert.equal(calls.length,1);
  const camera=tile=>page.$eval(tile+' loom-chat-board',v=>[v.zoomValue.textContent,v.scale,...v.center]);
  const checkViewOnly=async()=>{
    await checkHand(primary);
    assert.ok(await page.$eval(primary+' loom-chat-board',v=>
      !v.inert && v.editActions.hidden && v.moreButton.disabled &&
      v.toolButtons.every(b=>b.disabled===(b.dataset.tool!=='hand')) &&
      [...v.querySelectorAll('.board-zoom button')].every(b=>!b.disabled)));
  };
  await checkViewOnly();
  const queued=workspaceBoard(businessRoot,'cedar',id,'read');
  assert.equal(queued.state,'queued');
  const spinnerStyle=selector=>page.$eval(selector,n=>{
    const {width,height,stroke,strokeWidth}=getComputedStyle(n);
    return {width,height,stroke,strokeWidth};
  });
  const editorSpinner=await spinnerStyle(busy);
  const checkBusyCover=async state=>{
    const status=card+' .bs-status[data-state="'+state+'"]';
    const spinner=status+' [aria-label="处理中"] .loom-loading-spinner';
    await page.waitForSelector(spinner,{visible:true});
    assert.equal(await page.$eval(status,n=>n.innerText),'');
    assert.deepEqual(await spinnerStyle(spinner),editorSpinner);
  };
  await page.click(primary+' .bs-collapse');
  await checkBusyCover('queued');
  await snap('queued-cover');
  await page.click(card);
  await checkSubmit('working');
  const writes=[];
  const trackWrite=r=>{ if (r.method()==='POST' && r.url().includes('/api/board-space/')) writes.push(r.url()); };
  page.on('request',trackWrite);
  const moveTarget=primary+' .bs-editor [data-object="mA"]';
  const startView=await camera(primary);
  const surface=await box(primary+' .board-surface');
  await page.mouse.move(surface.x+surface.width/2,surface.y+surface.height/2);
  await page.mouse.wheel({deltaY:100});
  await page.waitForFunction((s,scale)=>document.querySelector(s).scale<scale,{},primary+' loom-chat-board',startView[1]);
  await page.click(primary+' [aria-label="适应画布"]');
  await page.click(primary+' .board-zoom-value');
  assert.equal((await camera(primary))[0],'100%');
  await page.click(primary+' [aria-label="放大画布"]');
  assert.equal((await camera(primary))[0],'125%');
  await page.click(primary+' [aria-label="缩小画布"]');
  assert.equal((await camera(primary))[0],'100%');
  const beforeFull=await camera(primary);
  await page.click(primary+maximize);
  await checkMaximized(primary+' loom-chat-board');
  await page.click(primary+' [aria-label="全屏"]');
  await page.waitForSelector('loom-chat-board:fullscreen [aria-label="退出全屏"]',{visible:true});
  assert.equal(await box(primary+restorePanel),null);
  await checkFullscreenActivity(false);
  await page.click(toggle);
  await checkFullscreenActivity(true);
  await snap('fullscreen-waiting');
  await page.click(primary+' [aria-label="退出全屏"]');
  await page.waitForFunction(()=>!document.fullscreenElement);
  await checkMaximized(primary+' loom-chat-board');
  await page.click(primary+restorePanel);
  assert.deepEqual(await camera(primary),beforeFull);
  await checkGrip();
  await page.click(toggle);
  await checkSummary();
  await page.waitForFunction((s,w)=>Math.abs(document.querySelector(s).getBoundingClientRect().width-w)<1,{},primary+' .board-surface',surface.width);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const target=await box(moveTarget), mx=target.x+target.width/2, my=target.y+target.height/2;
  await page.mouse.click(mx,my,{count:2});
  assert.equal(await page.$('.bs-editor .board-text-editor:not([hidden])'),null);
  await shortcut('a');
  assert.equal(await page.evaluate(()=>getSelection().toString()),'');
  await checkHand(primary);
  await page.keyboard.press('Delete');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await drag(mx,my,21,17);
  const afterPan=await box(moveTarget);
  assert.ok(Math.abs(afterPan.x-target.x-21)<2 && Math.abs(afterPan.y-target.y-17)<2,JSON.stringify({target,afterPan}));
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),queued);
  const [{token}]=calls, turn=claimTurn(businessRoot,token);
  const running=workspaceBoard(businessRoot,'cedar',id,'read');
  assert.equal(running.state,'running');
  await page.click(primary+' [aria-label="缩小画布"]');
  const waitingView=await camera(primary);
  assert.equal(waitingView[0],'80%');
  assert.equal(turn.session,'cedar');
  assert.equal(turn.id,id);
  assert.equal('question' in turn,false);
  assert.equal(turn.previous.marks.length,1);
  assert.equal(turn.userChanges.added.length,1);
  assert.deepEqual(turn.selectedIds,[beforeStroke.id,'mA']);
  await page.waitForSelector(toggle+' .chat-summary-row',{visible:true});
  await page.click(arrow);
  await page.waitForSelector(history+' .chat-turn[data-turn-id="cedar"] strong',{visible:true});
  assert.equal(await page.$eval(history+' strong',n=>n.textContent),'书桌');
  assert.ok(!await page.$eval(history,n=>n.innerText.includes('主会话')));
  assert.equal(await page.$eval(toggle,n=>n.getAttribute('aria-expanded')),'true');
  assert.deepEqual(await box(primary),beforeEdit);
  publish('cedar',7,{type:'dynamicToolCall',tool:'runtime_eval',status:'inProgress',arguments:{code:'TEST_PRIVATE'}});
  await page.waitForFunction(()=>document.querySelector('.bs-activity-panel .chat-turn-live')?.innerText.includes('runtime_eval'));
  assert.ok(!await page.$eval(history,n=>n.textContent.includes('TEST_PRIVATE')));
  await checkGrip();
  await snap('activity');
  await page.keyboard.press('Escape');
  await checkSummary();
  await page.waitForFunction(()=>document.querySelector('.bs-activity-toggle .chat-summary-title')?.textContent==='runtime_eval');
  await page.reload();
  await page.waitForSelector(busy);
  await checkSubmit('working');
  await checkViewOnly();
  assert.deepEqual(await camera(primary),waitingView);
  await page.click(toggle);
  await page.waitForSelector(history+' .chat-turn[data-turn-id="cedar"]',{visible:true});
  // Keep the pan active across the arrival of the new document.
  const hoverX=idleButton.x+idleButton.width/2, hoverY=idleButton.y+idleButton.height/2;
  await page.mouse.move(hoverX-12,hoverY+48);
  await page.mouse.down();
  await page.mouse.move(hoverX,hoverY,{steps:6});
  const finalView=await camera(primary);
  assert.notDeepEqual(finalView,waitingView);
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),running);
  page.off('request',trackWrite);
  assert.deepEqual(writes,[]);
  assert.equal(calls.length,1);
  turn.document.marks.push({id:'mB',type:'text',x:2,y:3,text:'放在这里'});
  await finishTurn(businessRoot,token,turn.document);
  await page.waitForSelector('.bs-editor [data-object="mB"]');
  assert.equal(await page.$eval(primary+' loom-chat-board',v=>v.drag?.action),'pan');
  await page.mouse.up();
  await checkSubmit('send');
  assert.deepEqual(await camera(primary),finalView);
  assert.equal(await page.$(primary+' .board-tools button:disabled'),null);
  await page.mouse.move(idleButton.x+idleButton.width/2+2,idleButton.y+idleButton.height/2);
  assert.ok(await page.$eval(submit,b=>getComputedStyle(b).boxShadow!=='none'));
  assert.equal(await page.$eval(history,n=>n.hidden),false);
  await page.click(toggle);
  publish('cedar',8,{type:'dynamicToolCall',tool:'after_return',status:'completed'});
  await waitForSummary(primary,'after_return');
  assert.equal(await page.$eval(history,n=>n.hidden),true);
  await snap('returned');
  assert.equal(calls.length,1);
  assert.equal(await page.$('.bs-question'),null);
  assert.equal(await page.$('.bs-editor [data-board-selected]'),null);
  assert.deepEqual(pendingBoardChanges(businessRoot,'cedar'),[]);
  await checkHand(primary);
  await selectTool(primary);
  await page.locator('.bs-editor [data-object="mB"]').click();
  await page.click('.bs-submit');
  await page.waitForSelector(busy);
  await page.waitForResponse(r=>r.url().endsWith('/status') && r.ok());
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].turn.previous,turn.document);
  assert.deepEqual(calls[1].turn.selectedIds,['mB']);
  assert.ok(failTurn(businessRoot,calls[1].token));
  await checkSubmit('rotate-cw');
  assert.equal(await page.$(primary+' .board-tools button:disabled'),null);
  assert.equal(await page.$eval(submit,b=>b.ariaLabel),'重新交给 cedar 处理');
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/submit') && r.ok()),page.click(submit)]);
  await checkSubmit('working');
  assert.equal(calls.length,3);
  assert.deepEqual(calls[2].turn.selectedIds,['mB']);
  await page.click('.bs-collapse');
  await checkBusyCover('running');
  await page.waitForSelector('#bsWorld [data-object="mB"]');
  await page.click('#navChat');
  // The simulated phone starts with a fresh layout, independent of this desktop's saved panel width.
  await page.evaluate(()=>localStorage.removeItem('loom:board-space:2'));
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.waitForSelector('#phoneChatTools #navBoards',{visible:true});
  await page.tap('#navBoards');
  await page.waitForSelector(card+' svg [data-object]');
  await page.tap('#bsArrange');
  await checkCanvas();
  await checkBusyCover('running');
  await snap('phone');
  const compact=await box(primary);
  const x=compact.x+compact.width-8,y=compact.y+compact.height-8;
  await page.touchscreen.touchStart(x,y);
  await page.touchscreen.touchMove(x+15,y+21);
  await page.touchscreen.touchMove(x+30,y+42);
  // Release at rest. Chromium suppresses taps immediately after a fling.
  await new Promise(resolve=>setTimeout(resolve,140));
  await page.touchscreen.touchEnd();
  assert.equal(await page.$('.bs-panel'),null);
  assert.deepEqual(await box(primary),{...compact,width:compact.width+30,height:compact.height+42});
  await page.tap(card);
  await page.waitForSelector('.bs-editor [data-object="mB"]');
  assert.ok(await page.$eval('.bs-editor [data-object="mB"]',n=>n.getBoundingClientRect().right<=innerWidth));
  assert.equal(await page.$('.bs-question'),null);
  assert.equal(await page.$eval('.bs-panel .bs-owner',n=>n.textContent),'cedar');
  publish('cedar',9,{type:'dynamicToolCall',tool:'phone_activity',status:'inProgress'});
  await waitForSummary(primary,'phone_activity');
  await checkSubmit('working');
  await checkViewOnly();
  const phoneBefore=workspaceBoard(businessRoot,'cedar',id,'read');
  await page.evaluate(()=>{
    window.orientationCalls=[];
    Object.defineProperties(screen.orientation,{
      lock:{configurable:true,value:async mode=>{orientationCalls.push(mode);throw new Error('Orientation locked by device');}},
      unlock:{configurable:true,value:()=>orientationCalls.push('unlock')},
    });
  });
  await page.tap(primary+maximize);
  await checkMaximized(primary+' loom-chat-board');
  assert.deepEqual(await page.evaluate(()=>orientationCalls),[]);
  await snap('phone-maximized');
  await page.tap(primary+restorePanel);
  await page.tap(primary+' [aria-label="全屏"]');
  await checkFullscreenActivity(false);
  assert.deepEqual(await page.evaluate(()=>orientationCalls),['landscape']);
  assert.deepEqual(await page.evaluate(()=>{
    const frame=document.fullscreenElement.screenFrame;
    return [frame.clientWidth,frame.clientHeight];
  }),[844,390]);
  // WebKit can report the SVG origin but omit the CSS rotation of its parent.
  // Compare the visible mark with the finger, independently of the board camera.
  await page.evaluate(()=>{
    const svg=document.fullscreenElement.surface;
    svg.getScreenCTM=()=>{
      const {right,top}=svg.getBoundingClientRect();
      return new DOMMatrix([1,0,0,1,right,top]);
    };
  });
  const startMark=await box(moveTarget);
  await page.touchscreen.touchStart(200,400);
  for (const [dx,dy] of [[0,-64],[0,0],[64,0],[0,0]]) {
    await page.touchscreen.touchMove(200+dx,400+dy);
    await page.waitForFunction((selector,x,y)=>{
      const mark=document.querySelector(selector).getBoundingClientRect();
      return Math.abs(mark.x-x)<1 && Math.abs(mark.y-y)<1;
    },{},moveTarget,startMark.x+dx,startMark.y+dy);
  }
  await page.touchscreen.touchEnd();
  await page.evaluate(()=>{delete document.fullscreenElement.surface.getScreenCTM;});
  publish('cedar',10,{type:'dynamicToolCall',tool:'fullscreen_progress',status:'inProgress'});
  await waitForSummary(primary,'fullscreen_progress');
  const fullBar=await box(toggle), gripX=fullBar.x+fullBar.width/2, gripY=fullBar.y+fullBar.height/2;
  await page.touchscreen.touchStart(gripX,gripY);
  for (const offset of [20,50,100]) await page.touchscreen.touchMove(gripX+offset,gripY);
  await page.touchscreen.touchEnd();
  await checkFullscreenActivity(true);
  publish('cedar',11,{type:'dynamicToolCall',tool:'fullscreen_result',status:'completed'});
  await page.waitForFunction(()=>document.querySelector('loom-chat-board:fullscreen .chat-turn-live')?.innerText.includes('fullscreen_result'));
  await snap('phone-fullscreen-activity');
  await page.tap(toggle);
  await checkFullscreenActivity(false);
  await page.tap(primary+' [aria-label="退出全屏"]');
  await page.waitForFunction(()=>!document.fullscreenElement);
  await page.waitForSelector(primary+' [aria-label="全屏"]');
  assert.deepEqual(await page.evaluate(()=>orientationCalls),['landscape']);
  await page.evaluate(()=>{delete screen.orientation.lock;delete screen.orientation.unlock;});
  await checkSummary();
  const viewport=await box(primary+' .board-surface'), startScale=(await camera(primary))[1];
  const touchSession=await page.createCDPSession();
  const pinch=(type,offsets)=>touchSession.send('Input.dispatchTouchEvent',{
    type,touchPoints:offsets.map((dx,i)=>({x:viewport.x+viewport.width/2+dx,y:viewport.y+viewport.height/2,id:i+1})),
  });
  await pinch('touchStart',[-36,36]);
  await pinch('touchMove',[-24,24]);
  await pinch('touchEnd',[]);
  await touchSession.detach();
  assert.ok((await camera(primary))[1]<startScale*.8);
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),phoneBefore);
  assert.ok(failTurn(businessRoot,calls[2].token));
  await checkSubmit('rotate-cw');
  await checkFloatingTools();
  await snap('phone-detail');
  await page.tap(more);
  await page.waitForSelector(palette,{visible:true});
  await snap('phone-tools');
  const phoneMenu=await box(palette), phoneView=await box('.bs-editor .board-command-items');
  assert.ok(phoneMenu.y>=phoneView.y+phoneView.height);
  if(await page.$eval(palette,n=>n.scrollHeight>n.clientHeight)){
    const x=phoneMenu.x+phoneMenu.width/2, y=phoneMenu.y+phoneMenu.height*.75;
    await page.touchscreen.touchStart(x,y);
    for(const dy of [25,60,100]) await page.touchscreen.touchMove(x,y-dy);
    await page.touchscreen.touchEnd();
    await page.waitForFunction(s=>document.querySelector(s).scrollTop>0,{},palette);
  }
  await page.tap(more);
  await checkSummary();
  await page.tap(arrow);
  await page.waitForSelector(history+' .chat-turn[data-turn-id="cedar"]',{visible:true});
  await checkGrip();
  const activityBox=await box(history);
  assert.ok(activityBox.height>150 && activityBox.x+activityBox.width<=390 && activityBox.y+activityBox.height<=844);
  await snap('phone-activity');
  await page.tap(toggle);
  await checkSummary();
  for (const dy of [-100,100]) {
    const h=await box(toggle), x=h.x+h.width/2, y=h.y+h.height/2;
    await page.touchscreen.touchStart(x,y);
    for (const t of [.25,.5,1]) await page.touchscreen.touchMove(x,y+dy*t);
    await page.touchscreen.touchEnd();
    if (dy<0) await checkGrip(); else await checkSummary();
  }
  const phonePanel=await box(primary);
  const px=phonePanel.x+phonePanel.width-9,py=phonePanel.y+phonePanel.height-9;
  await page.touchscreen.touchStart(px,py);
  await page.touchscreen.touchMove(px-48,py-70);
  await new Promise(resolve=>setTimeout(resolve,140));
  await page.touchscreen.touchEnd();
  assert.deepEqual(await box(primary),{...phonePanel,width:phonePanel.width-48,height:phonePanel.height-70});
  await checkFloatingTools();
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').state,'failed');
  assert.equal(calls.length,3);
  const rect=await (await page.$('.bs-submit')).boundingBox();
  assert.ok(rect.x+rect.width<=390 && rect.y+rect.height<=844);
  await checkHand(primary);
  await snap('phone-hand');
  const checkInline=async()=>{
    await page.waitForSelector(primary+' .board-text-editor textarea:focus');
    assert.ok(await page.$eval(primary+' .board-text-editor textarea',input=>{
      const s=getComputedStyle(input);
      return s.appearance==='none' && s.backgroundColor==='rgba(0, 0, 0, 0)' && s.backgroundImage==='none' &&
        s.borderWidth==='0px' && s.boxShadow==='none' && s.outlineStyle==='none' && s.caretColor===s.color &&
        s.scrollbarWidth==='none';
    }));
    assert.equal(await box(primary+' .board-text-tools'),null);
    assert.ok(await page.$eval(primary+' .board-tools',n=>n.checkVisibility()));
  };
  const checkOverflow=async()=>{
    const longLine='文字块'.repeat(40);
    await page.keyboard.sendCharacter(longLine+'\n短行'.repeat(40)+'\n'+longLine);
    await checkInline();
    const field=primary+' .board-text-editor textarea';
    assert.ok(await page.$eval(field,n=>n.scrollWidth>n.clientWidth && n.scrollHeight>n.clientHeight &&
      n.clientWidth===n.offsetWidth && n.clientHeight===n.offsetHeight));
    const editor=await box(field), commands=await box(primary+' .board-commands'), dock=await box(primary+' .board-tools');
    assert.ok(editor.y>=commands.y+commands.height && editor.y+editor.height<=dock.y);
    // The caret can still reveal either end without visible scrollbars.
    await shortcut('Home');
    await page.waitForFunction(s=>{const n=document.querySelector(s);return !n.scrollTop && !n.scrollLeft;},{},field);
    await shortcut('End');
    await page.waitForFunction(s=>{const n=document.querySelector(s);return n.scrollTop>0 && n.scrollLeft>0;},{},field);
    await shortcut('a');
  };
  await page.tap(primary+' [data-tool="text"]');
  const phoneCanvas=await box(primary+' .board-surface');
  await page.tap(primary+' .board-surface');
  await checkInline();
  await checkOverflow();
  await page.keyboard.sendCharacter('直接输入');
  await page.keyboard.press('Enter');
  await page.keyboard.sendCharacter('手机换行');
  await checkInline();
  assert.deepEqual(await box(primary+' .board-surface'),phoneCanvas);
  await snap('phone-inline');
  // A single tap commits the previous block and transfers typing to this spot.
  await page.touchscreen.tap(Math.round(phoneCanvas.x+65),Math.round(phoneCanvas.y+95));
  await checkInline();
  assert.ok(await page.$(primary+' [data-tool="text"][aria-pressed="true"]'));
  assert.equal(await page.$eval(primary+' .board-text-editor textarea',n=>n.value),'');
  await page.keyboard.sendCharacter('第二块');
  // Switching tools by touch should accept the text and switch on that same tap.
  await page.tap(primary+' [data-tool="stroke"]');
  await page.waitForSelector(primary+' [data-tool="stroke"][aria-pressed="true"]');
  await waitForDraft();
  const pair=workspaceBoard(businessRoot,'cedar',id,'read').document.marks.slice(-2);
  assert.deepEqual(pair.map(m=>m.text),['直接输入\n手机换行','第二块']);
  assert.notEqual(pair[0].id,pair[1].id);
  await page.tap(primary+' [aria-label="撤销"]');
  await waitForDraft();
  // On a phone the first swipe must draw a selection immediately. A second
  // finger switches to navigation without saving a box, shape or pen stroke.
  const touchBefore=workspaceBoard(businessRoot,'cedar',id,'read');
  async function checkTouchSelection() {
    const touch=await page.createCDPSession();
    const fingers=(type,...points)=>touch.send('Input.dispatchTouchEvent',{
      type,touchPoints:points.map(([x,y],i)=>({x,y,id:i+1})),
    });
    const canvas=await box(primary+' .board-surface');
    const start=[canvas.x+14,canvas.y+48];
    const end=[canvas.x+canvas.width-14,canvas.y+canvas.height-60];
    const blank=[canvas.x+20,canvas.y+canvas.height*.43];
    const chosen=()=>page.$$eval(primary+' .bs-editor .board-surface [data-object].selected',list=>list.map(el=>el.dataset.object));
    const marquee=primary+' .board-marquee';
    for (const tool of ['stroke','rectangle','select']) {
      const button=primary+' [data-tool="'+tool+'"]';
      await page.tap(button);
      await page.waitForSelector(button+'[aria-pressed="true"]');
      const scale=(await camera(primary))[1];
      const step=[blank[0]+22,blank[1]+25];
      await fingers('touchStart',blank);
      await fingers('touchMove',step);
      if (tool==='select') await page.waitForSelector(marquee,{visible:true});
      await fingers('touchStart',step,[step[0]+60,step[1]]);
      await fingers('touchMove',step,[step[0]+80,step[1]]);
      // Let the pinch settle so Chromium accepts the next toolbar tap.
      await new Promise(resolve=>setTimeout(resolve,140));
      await fingers('touchEnd');
      assert.equal(await page.$(marquee),null);
      assert.ok((await camera(primary))[1]>scale);
      assert.ok(await page.$(button+'[aria-pressed="true"]'));
    }
    assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),touchBefore);
    await page.tap(primary+' [aria-label="适应画布"]');
    const selectionView=await camera(primary);
    await fingers('touchStart',end);
    await fingers('touchMove',start);
    await page.waitForSelector(marquee,{visible:true});
    await snap('phone-marquee');
    await fingers('touchEnd');
    const selected=await chosen();
    assert.ok(selected.includes('mA') && selected.includes('mB'),JSON.stringify(selected));
    assert.deepEqual(await camera(primary),selectionView);
    assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),touchBefore);
    const textOnPhone=primary+' .bs-editor [data-object="mA"]';
    const targetOnPhone=await box(textOnPhone);
    const tx=targetOnPhone.x+targetOnPhone.width/2,ty=targetOnPhone.y+targetOnPhone.height/2;
    await fingers('touchStart',[tx,ty]);
    await fingers('touchMove',[tx+14,ty+17]);
    await new Promise(resolve=>setTimeout(resolve,140));
    await fingers('touchEnd');
    await waitForDraft();
    assert.deepEqual(await chosen(),selected);
    assert.deepEqual(await camera(primary),selectionView);
    const shifted=workspaceBoard(businessRoot,'cedar',id,'read');
    assert.equal(shifted.revision,touchBefore.revision+1);
    for (const key of ['mA','mB']) {
      const position=board=>board.document.marks.find(m=>m.id===key);
      assert.ok(position(shifted).x>position(touchBefore).x && position(shifted).y<position(touchBefore).y);
    }
    await page.tap(primary+' [aria-label="撤销"]');
    await waitForDraft();
    // Refused native fullscreen in a scaled/translated tile. Verify real
    // pointer coordinates and selection bounds after the quarter turn.
    const viewer=primary+' .bs-editor loom-chat-board';
    await page.$eval(viewer,b=>{b.requestFullscreen=async()=>{throw new Error('Blocked');};});
    // The phone's home indicator only borders the maximized editor. The
    // ordinary tile stays flush, and fullscreen handles rotation itself.
    await touch.send('Emulation.setSafeAreaInsetsOverride',{insets:{bottom:34}});
    assert.equal(await drawerGap(viewer),0);
    await page.tap(primary+maximize);
    await checkMaximized(viewer);
    await checkSummary();
    assert.equal(await drawerGap(viewer),34);
    await page.tap(arrow);
    await checkGrip();
    assert.equal(await drawerGap(viewer),34);
    await page.tap(toggle);
    await checkSummary();
    await page.tap(primary+' [aria-label="全屏"]');
    await page.waitForSelector(viewer+'[data-fullscreen="page"] .board-screen[data-turned]',{visible:true});
    assert.equal(await drawerGap(viewer),34);
    assert.deepEqual(await box(viewer),{x:0,y:0,width:390,height:844});
    assert.deepEqual(await camera(primary),selectionView);
    assert.deepEqual(await chosen(),selected);
    assert.ok(await page.$eval(viewer+' .board-group-selection',g=>g.getBBox().width>0 && g.getBBox().height>0));
    await page.tap(primary+' [data-tool="stroke"]');
    await page.waitForSelector(primary+' [data-tool="stroke"][aria-pressed="true"]');
    await fingers('touchStart',[200,180]);
    await fingers('touchMove',[175,240]);
    await new Promise(resolve=>setTimeout(resolve,140));
    await fingers('touchEnd');
    await waitForDraft();
    const ink=workspaceBoard(businessRoot,'cedar',id,'read').document.marks.at(-1);
    assert.equal(ink.type,'stroke');
    const s=selectionView[1];
    assert.ok(Math.abs((ink.points.at(-1)[0]-ink.points[0][0])*s-60)<1);
    assert.ok(Math.abs((ink.points.at(-1)[1]-ink.points[0][1])*s+25)<1);
    await snap('phone-page-landscape');
    await page.tap(primary+' [aria-label="撤销"]');
    await waitForDraft();
    await page.tap(primary+' [aria-label="退出全屏"]');
    await page.waitForSelector(primary+' [aria-label="全屏"]',{visible:true});
    await checkMaximized(viewer);
    assert.equal(await drawerGap(viewer),34);
    await touch.send('Emulation.setSafeAreaInsetsOverride',{insets:{}});
    assert.ok(Math.abs(await drawerGap(viewer)-8.8)<.1);
    await page.tap(primary+restorePanel);
    assert.deepEqual(await box(primary+' .board-surface'),canvas);
    assert.equal(await page.$(viewer+'[popover], '+viewer+' [data-turned]'),null);
    await page.$eval(viewer,b=>{delete b.requestFullscreen;});
    await touch.detach();
  }
  await checkTouchSelection();
  const afterTyping=workspaceBoard(businessRoot,'cedar',id,'read');
  assert.deepEqual(afterTyping.document,touchBefore.document);
  assert.equal(afterTyping.document.marks.at(-1).text,'直接输入\n手机换行');
  assert.equal(afterTyping.state,'idle');
  await page.tap('.bs-collapse');
  await page.waitForSelector(card+' .bs-status[data-state="idle"]',{visible:true});
  assert.equal(await page.$eval(card+' .bs-status',n=>n.innerText),'草稿');
  assert.equal(await page.$(card+' .loom-loading-spinner'),null);
  await page.tap('.bs-chat');
  await page.waitForSelector('#chat',{visible:true});
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForSelector(primary+' .bs-editor [data-object="mB"]',{visible:true});
  assert.equal((await box(primary)).width,phonePanel.width-48);
  await page.tap('.bs-collapse');
  await page.waitForFunction(()=>location.hash==='#boards');
  for (let i=0;i<3;i++) await page.tap('#bsOut');
  const phoneZoom=await overview();
  assert.equal(await page.$eval('#bsZoom',n=>n.textContent),'55%');
  await page.tap(card);
  await page.waitForSelector(primary+' .bs-collapse');
  assert.equal(await overview(),phoneZoom);
  await page.tap(primary+' .bs-collapse');
  assert.equal(await overview(),phoneZoom);
  assert.equal(page.url(),origin+'/#boards');
  // Each inner viewport belongs to one board, independently of the overview.
  await page.setViewport({width:1280,height:800,isMobile:false,hasTouch:false});
  await page.waitForSelector('#bsZoom',{visible:true});
  await page.waitForSelector(other,{visible:true});
  await page.click('#bsZoom');
  await page.click('#bsArrange');
  const openForEdit=async(tile,cover)=>{
    await page.waitForSelector(cover,{visible:true});
    await page.click(cover);
    await page.waitForSelector(tile+' .bs-editor [data-object="mA"]');
  };
  await openForEdit(secondary,other);
  assert.equal(await page.$eval(secondary+boardLock,b=>b.ariaPressed),'true');
  await toggleBoardLock(secondary,false);
  await page.click(secondary+' .board-zoom-value');
  await page.click(secondary+' [aria-label="放大画布"]');
  const secondaryView=await camera(secondary);
  assert.equal(secondaryView[0],'125%');
  await page.click(secondary+' .bs-collapse');
  await openForEdit(primary,card);
  await page.click(primary+' .board-zoom-value');
  for(let i=0;i<3;i++) await page.click(primary+' [aria-label="缩小画布"]');
  const canvas=primary+' .board-surface', textInput=primary+' .board-text-editor textarea';
  await toggleBoardLock(primary,true);
  const lockedCamera=await camera(primary);
  await wheelOver(canvas);
  assert.deepEqual(await camera(primary),lockedCamera);
  assert.equal(await page.$eval('#bsZoomLock',b=>b.ariaPressed),'false');
  await checkHand(primary);
  const textTarget=primary+' .bs-editor [data-object="mA"]';
  const handStart=await box(textTarget);
  const handX=handStart.x+handStart.width/2, handY=handStart.y+handStart.height/2;
  const unchanged=await page.$eval(primary+' loom-chat-board',v=>[v.record.revision,v.record.doc,v.record.undo.length,v.selected]);
  const outerView=await overview();
  const cursor=()=>page.$eval(textTarget,n=>getComputedStyle(n).cursor);
  await page.mouse.move(handX,handY);
  assert.equal(await cursor(),'grab');
  await page.mouse.down();
  await page.mouse.move(handX+26,handY+15,{steps:6});
  assert.equal(await cursor(),'grabbing');
  await page.mouse.up();
  assert.equal(await cursor(),'grab');
  const handEnd=await box(textTarget);
  assert.ok(Math.abs(handEnd.x-handStart.x-26)<2 && Math.abs(handEnd.y-handStart.y-15)<2);
  assert.equal(await overview(),outerView);
  assert.deepEqual(await page.$eval(primary+' loom-chat-board',v=>[v.record.revision,v.record.doc,v.record.undo.length,v.selected]),unchanged);
  assert.equal(await page.$(primary+' .board-marquee'),null);
  await snap('hand');
  const primaryView=await camera(primary);
  assert.equal(primaryView[0],'51%');
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),{...afterTyping,zoomLocked:true});
  // A stale browser preference cannot override the saved lock or discard the local camera.
  await page.$eval(primary+' loom-chat-board',v=>{
    const view=JSON.parse(localStorage.getItem(v.viewKey));
    localStorage.setItem(v.viewKey,JSON.stringify({...view,zoomLocked:false}));
  });
  await page.click('#bsZoomLock');
  await page.reload();
  await page.waitForSelector(primary+' .bs-editor [data-object="mA"]');
  assert.deepEqual(await camera(primary),primaryView);
  assert.equal(await page.$eval(primary+boardLock,b=>b.ariaPressed),'true');
  assert.equal(await page.$eval('#bsZoomLock',b=>b.ariaPressed),'true');
  await page.click('#bsZoomLock');
  assert.equal(await page.$eval('#bsZoom',el=>el.textContent),'100%');
  await page.click(primary+' .bs-collapse');
  await openForEdit(secondary,other);
  assert.deepEqual(await camera(secondary),secondaryView);
  assert.equal(await page.$eval(secondary+boardLock,b=>b.ariaPressed),'false');
  await page.click(secondary+' .bs-collapse');
  await openForEdit(primary,card);
  assert.deepEqual(await camera(primary),primaryView);
  const drawing=await box(canvas), cx=drawing.x+105, cy=drawing.y+135;
  await page.click(primary+' [data-tool="rectangle"]');
  await drag(cx,cy,110,55);
  await page.waitForSelector(primary+' .diagram-paper');
  assert.deepEqual(await camera(primary),primaryView);
  await toggleBoardLock(primary,false);
  assert.equal(await box(textInput),null);
  await waitForDraft();
  await checkSubmit('send');
  const beforeText=await box(canvas);
  await page.click(primary+' [data-tool="text"]');
  for (const target of ['.board-surface','.diagram-paper','[data-object="mA"]'])
    assert.equal(await toolCursor(target),'text');
  const writeY=cy+85;
  await page.mouse.click(cx,writeY);
  await checkInline();
  await checkOverflow();
  await page.keyboard.sendCharacter('在这里写字');
  await shortcut('a');
  assert.deepEqual(await page.$eval(textInput,n=>[n.selectionStart,n.selectionEnd]),[0,'在这里写字'.length]);
  assert.equal(await page.$(primary+' .board-group-selection'),null);
  // Confirming a Chinese IME candidate must not submit the text.
  await page.$eval(textInput,n=>n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));
  await checkInline();
  const inline=await box(textInput);
  assert.ok(Math.abs(inline.x-cx)<2 && inline.y<=writeY && inline.y+inline.height>=writeY);
  assert.deepEqual(await box(canvas),beforeText);
  await snap('text-inline');
  // Zoom the active editor as well as the saved mark. The outer board space
  // is still at 100%, so one 20px row on a 20% board occupies four pixels.
  const setScale=scale=>page.$eval(primary+' loom-chat-board',(b,s)=>b.zoom(s/b.scale),scale);
  await setScale(10);
  assert.equal((await camera(primary))[0],'20%');
  const small=await box(textInput);
  assert.ok(Math.abs(small.height-4)<.01 && Math.abs(small.width-inline.width*10/primaryView[1])<.1);
  await page.keyboard.press('Enter');
  const written=primary+' text.board-annotation';
  await page.waitForFunction(s=>[...document.querySelectorAll(s)].some(n=>n.textContent==='在这里写字'),{},written);
  const textNode=await page.$eval(primary+' loom-chat-board',v=>v.record.doc.marks.at(-1).id);
  const savedText=primary+' [data-object="'+textNode+'"]';
  assert.equal(await page.$eval(savedText,n=>getComputedStyle(n).outlineStyle),'none');
  const anchor20=await page.$eval(savedText,n=>{
    const {a,e,f}=n.getScreenCTM();
    return {x:e,y:f,width:n.getComputedTextLength()*a};
  });
  assert.ok(Math.abs(small.x-anchor20.x)<.1 && Math.abs(small.width-anchor20.width)<.5);
  assert.ok(small.y<=anchor20.y && anchor20.y<=small.y+small.height);
  await setScale(primaryView[1]);
  await page.click(primary+' [aria-label="字体"]');
  await page.waitForSelector(primary+' .board-text-tools .picker-field',{visible:true});
  await page.keyboard.press('Escape');
  await page.click(primary+' [data-tool="text"]');
  await page.click(savedText);
  await checkInline();
  await page.keyboard.type('cancel');
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval(savedText,n=>n.textContent),'在这里写字');
  await page.click(primary+' [data-tool="text"]');
  await page.click(savedText);
  await page.keyboard.sendCharacter('修改后');
  const firstRow=await box(textInput);
  assert.ok(Math.abs(firstRow.height-20*primaryView[1]/50)<.01);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.keyboard.sendCharacter('  第三行');
  await checkInline();
  const blockBox=await box(textInput), blockText='修改后\n\n  第三行';
  assert.equal(blockBox.y,firstRow.y);
  assert.ok(Math.abs(blockBox.height-3*firstRow.height)<.01);
  assert.equal(await page.$eval(textInput,n=>n.value),blockText);
  await snap('text-multiline');
  await page.mouse.click(cx,cy+150);
  await checkInline();
  assert.equal(await page.$eval(textInput,n=>n.value),'');
  assert.ok(await page.$(primary+' [data-tool="text"][aria-pressed="true"]'));
  await waitForDraft();
  const readBlock=()=>workspaceBoard(businessRoot,'cedar',id,'read').document.marks.find(m=>m.id===textNode);
  const originalBlock=readBlock();
  assert.equal(originalBlock.text,blockText);
  // Skip an empty block, then click the first block to edit it again.
  const count=await page.$eval(primary+' loom-chat-board',b=>b.record.doc.marks.length);
  await page.mouse.click(cx+160,cy+150);
  await checkInline();
  assert.ok(Math.abs((await box(textInput)).x-cx-160)<2);
  await page.keyboard.sendCharacter('另一块');
  await page.click(savedText);
  await checkInline();
  assert.equal(await page.$eval(textInput,n=>n.value),blockText);
  await page.keyboard.type('cancel');
  await page.keyboard.press('Escape');
  await checkHand(primary);
  await waitForDraft();
  const blocks=workspaceBoard(businessRoot,'cedar',id,'read').document.marks;
  assert.equal(blocks.length,count+1);
  assert.equal(blocks.at(-1).text,'另一块');
  assert.deepEqual(readBlock(),originalBlock);
  await shortcut('z');
  await waitForDraft();
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'read').document.marks.length,count);
  assert.deepEqual(readBlock(),originalBlock);
  await page.reload();
  await page.waitForSelector(savedText);
  const blockRows=()=>page.$$eval(savedText+' tspan',nodes=>nodes.map(n=>n.textContent));
  assert.deepEqual(await blockRows(),['修改后','  第三行']);
  const rowGap=await page.$$eval(savedText+' tspan',([a,b])=>b.getBoundingClientRect().top-a.getBoundingClientRect().top);
  assert.ok(Math.abs(rowGap-2*firstRow.height)<1);
  assert.deepEqual(await camera(primary),primaryView);
  // The gap between the two rows should hit the same block, even after reopening.
  const existing=await box(savedText);
  await page.mouse.click(existing.x+existing.width/2,existing.y+existing.height/2,{count:2});
  await checkInline();
  assert.equal(await page.$eval(textInput,n=>n.value),blockText);
  assert.deepEqual(await box(textInput),blockBox);
  await page.keyboard.sendCharacter('插入');
  assert.equal(await page.$eval(textInput,n=>n.value),'修改后\n插入\n  第三行');
  await page.keyboard.press('Escape');
  assert.deepEqual(await blockRows(),['修改后','  第三行']);
  await selectTool(primary);
  // A double press followed by movement is still a drag.
  await page.mouse.move(existing.x+existing.width/2,existing.y+existing.height/2);
  await page.mouse.down({clickCount:2});
  await page.mouse.move(existing.x+existing.width/2+20,existing.y+existing.height/2);
  await page.mouse.up({clickCount:2});
  assert.equal(await box(textInput),null);
  assert.ok(Math.abs((await box(savedText)).x-existing.x-20)<2);
  await waitForDraft();
  const movedBlock=readBlock();
  assert.notEqual(movedBlock.x,originalBlock.x);
  assert.deepEqual({...movedBlock,x:originalBlock.x},originalBlock);
  await page.click(savedText);
  await page.keyboard.press('Enter');
  await checkInline();
  assert.deepEqual(await page.$eval(textInput,n=>[n.selectionStart,n.selectionEnd]),[blockText.length,blockText.length]);
  await page.keyboard.sendCharacter('续写');
  await page.keyboard.press('Enter');
  await waitForDraft();
  assert.deepEqual(readBlock(),{...movedBlock,text:blockText+'续写'});
  await shortcut('z');
  await waitForDraft();
  assert.deepEqual(readBlock(),movedBlock);
  await page.keyboard.press('Escape');
  await checkHand(primary);
  assert.equal(calls.length,3);
  // Start in the hand tool. The selection must not depend on the current zoom or toolbar mode.
  await waitForDraft();
  const beforeClear=workspaceBoard(businessRoot,'cedar',id,'read');
  await page.mouse.click(cx,cy);
  await shortcut('a');
  assert.ok(await page.$(primary+' .board-group-selection'));
  assert.equal(workspaceBoard(businessRoot,'cedar',id,'status').revision,beforeClear.revision);
  await page.keyboard.press('Delete');
  await waitForDraft();
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read').document.marks,[]);
  await shortcut('a');
  assert.equal(await page.evaluate(()=>getSelection().toString()),'');
  // Saving near the edge can pan this view, but must leave the world anchor intact.
  const edgeText='右下角文字块\n第二行\n第三行\n第四行\n第五行';
  const edgeCanvas=await box(canvas), edgeX=edgeCanvas.x+edgeCanvas.width, edgeY=edgeCanvas.y+edgeCanvas.height;
  await page.click(primary+' [data-tool="text"]');
  await page.mouse.click(edgeX-32,edgeY-60);
  await checkInline();
  const anchor=await page.$eval(primary+' loom-chat-board',v=>[v.note.x,v.note.y]);
  await page.keyboard.sendCharacter(edgeText);
  await page.keyboard.press('Enter');
  await waitForDraft();
  const edgeMark=workspaceBoard(businessRoot,'cedar',id,'read').document.marks[0];
  assert.equal(edgeMark.text,edgeText);
  assert.deepEqual([edgeMark.x,edgeMark.y],anchor);
  const edgeBox=await box(written);
  assert.ok(edgeBox.x+edgeBox.width<=edgeX+1 && edgeBox.y+edgeBox.height<=edgeY+1);
  assert.ok(edgeBox.y+edgeBox.height<=(await box(primary+' .board-tools')).y);
  await page.click(primary+' [aria-label="适应画布"]');
  const fittedText=await box(written);
  assert.ok(Math.abs(fittedText.y+fittedText.height/2-edgeCanvas.y-edgeCanvas.height/2)<firstRow.height);
  await shortcut('z');
  await waitForDraft();
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read').document.marks,[]);
  await shortcut('z');
  await waitForDraft();
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read').document,beforeClear.document);
  // Archive via the owning session. The editor header only offers collapse.
  const checkHeader=async()=>assert.deepEqual(await page.$$eval(primary+' .bs-handle button',
    buttons=>buttons.map(b=>b.ariaLabel)),['收起画板']);
  const archiveFromSession=async()=>{
    const ref=boardContext(businessRoot,{session:'cedar',action:'spaceIndex'}).recent.find(b=>b.id===id);
    assert.ok(boardContext(businessRoot,{session:'cedar',action:'archive',ref}).archived);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.waitForSelector(primary,{hidden:true});
  };
  const restoreButton='#bsArchiveList button';
  const current=workspaceBoard(businessRoot,'cedar',id,'read');
  assert.ok(current.draft);
  await checkHeader();
  await archiveFromSession();
  assert.ok(workspaceBoard(businessRoot,'cedar',id,'status').archivedAt);
  assert.equal((await (await fetch(api,{headers:{Authorization}})).json()).boards.length,1);
  await page.reload();
  await page.waitForSelector(other);
  assert.equal(await page.$(primary),null);
  await page.click('#bsArchives');
  await page.waitForSelector(restoreButton,{visible:true});
  assert.ok(await page.$eval('#bsArchiveList',l=>l.innerText.includes('cedar') && l.innerText.includes('含草稿')));
  await snap('archive');
  await page.type('#bsArchiveSearch','main');
  assert.equal(await page.$(restoreButton),null);
  await page.click('#bsArchiveSearch',{count:3});
  await page.type('#bsArchiveSearch','cedar');
  await page.click(restoreButton);
  await page.waitForSelector(savedText,{visible:true});
  assert.deepEqual(await blockRows(),['修改后','  第三行']);
  assert.deepEqual(workspaceBoard(businessRoot,'cedar',id,'read'),current);
  // Focus refresh and old links may not reopen an archived board.
  await archiveFromSession();
  await page.setViewport({width:390,height:780,isMobile:true,hasTouch:true});
  await page.goto(origin+'/#boards/cedar/'+id);
  await page.waitForFunction(()=>document.querySelector('#bsNotice').textContent.includes('已归档'));
  assert.equal(await page.$(primary),null);
  await page.tap('#bsArchives');
  await page.waitForSelector(restoreButton,{visible:true});
  await snap('archive-phone');
  await page.tap(restoreButton);
  await page.waitForSelector(primary+' .bs-collapse',{visible:true});
  await checkHeader();
  await archiveFromSession();
  assert.equal(new URL(page.url()).hash,'#boards');
  const spatial=await createWorkspaceBoard(businessRoot,'cedar',{title:'三维布局',marks,spatial:spatialFormat.blankSpatialProject()});
  await page.goto(origin+'/#boards/cedar/'+spatial.id);
  const studio='.bs-editor loom-chat-board[data-spatial-inline]';
  await page.waitForSelector(studio+' .board-spatial-frame[data-ready]',{visible:true});
  await page.tap(studio+' [aria-label="展开画板工具"]');
  const studioDocument=await page.$eval(studio,b=>b.querySelector('iframe').contentWindow.performance.timeOrigin);
  await page.tap(studio+maximize);
  await checkMaximized(studio);
  assert.ok(Math.abs(await drawerGap(studio)-8.8)<.1);
  await page.tap(studio+restorePanel);
  assert.equal(await page.$eval(studio,b=>b.querySelector('iframe').contentWindow.performance.timeOrigin),studioDocument);
  await page.tap(studio+' [aria-label="全屏"]');
  const fullStudio=studio+':fullscreen';
  await page.waitForSelector(fullStudio+' .bs-activity-toggle',{visible:true});
  await page.tap(fullStudio+' .bs-activity-toggle');
  await page.waitForFunction(s=>{
    const board=document.querySelector(s), drawer=board.querySelector('.bs-activity-drawer');
    const bounds=drawer.getBoundingClientRect();
    return board.screenFrame.clientWidth>board.screenFrame.clientHeight &&
      !board.querySelector('.bs-activity-panel').hidden && bounds.width>100 &&
      board.spatialSlot.getBoundingClientRect().left>=bounds.right-1 && Math.abs(bounds.left)<1;
  },{},fullStudio);
  await checkGrip();
  await page.waitForSelector(fullStudio+' .chat-turn[data-turn-id="cedar"] strong',{visible:true});
  publish('cedar',12,{type:'dynamicToolCall',tool:'spatial_progress',status:'inProgress'});
  await page.waitForFunction(()=>document.querySelector('loom-chat-board:fullscreen .chat-turn-live')?.innerText.includes('spatial_progress'));
  await snap('spatial-fullscreen-activity');
  await page.tap(fullStudio+' .bs-activity-toggle');
  await checkSummary(); // The 3D command row moves with the drawer as it settles.
  await page.tap(fullStudio+' [aria-label="退出全屏"]');
  await page.waitForFunction(()=>!document.fullscreenElement);
  await page.tap(studio+' [aria-label="收起画板工具"]');
  await checkSummary();
  // The overview stays clear after the last board is archived and on a fresh load.
  for (const ref of boardContext(businessRoot,{session:'cedar',action:'spaceIndex'}).recent)
    assert.ok(boardContext(businessRoot,{session:ref.session,action:'archive',ref}).archived);
  const checkEmpty=async()=>{
    await page.waitForFunction(()=>document.querySelector('#bsCount')?.textContent==='0');
    assert.equal(await page.$('.bs-tile'),null);
    assert.ok(await page.$eval('#bsNotice',n=>n.hidden && !n.textContent));
    assert.ok(await page.$eval('#bsArchives',n=>n.checkVisibility()));
  };
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await checkEmpty();
  await page.reload();
  await checkEmpty();
  await snap('empty');
  // On a phone creation also works from an empty overview and a nonmatching search.
  await page.tap('#bsFindToggle');
  await page.type('#bsSearch','没有匹配');
  await page.tap('#bsCreate');
  await page.waitForSelector(ownerField+':enabled',{visible:true});
  await page.type('#bsCreateTitle','  项目白板  ');
  await page.tap(ownerField);
  await checkOwnerMenu();
  await snap('create-menu-phone');
  await page.tap(ownerMenu+' [role="option"][data-id="1"]');
  assert.equal(await page.$eval(ownerField,b=>b.textContent),'cedar');
  await snap('create-phone');
  await page.tap('#bsCreateSubmit');
  await page.waitForSelector('.bs-panel .bs-submit:enabled');
  assert.equal(await page.$eval('.bs-panel .bs-title',el=>el.textContent),'项目白板');
  assert.equal(await page.$eval('.bs-panel .bs-owner',el=>el.textContent),'cedar');
  assert.ok(await page.$eval('#bsFind',el=>el.hidden));
  assert.match(page.url(),/#boards\/cedar\/[a-f0-9]{24}$/);
  const created=workspaceBoard(businessRoot,'cedar',page.url().split('/').at(-1),'read');
  assert.equal(created.revision,1);
  assert.deepEqual(created.document.marks,[]);
  assert.equal(created.zoomLocked,true);
  assert.deepEqual(await page.$eval('.bs-editor loom-chat-board',v=>[v.zoomLock.ariaPressed,v.zoomValue.textContent]),['true','100%']);
  assert.equal(await page.$$eval('.bs-tile',els=>els.length),1);
  await snap('new-board');
  await page.tap('#bsArrange');
  await page.waitForSelector('.bs-panel',{hidden:true});
  assert.equal(new URL(page.url()).hash,'#boards');
  await page.tap('#bsUndo');
  await page.waitForSelector('.bs-panel .bs-submit:enabled');
  assert.match(page.url(),/#boards\/cedar\/[a-f0-9]{24}$/);
  assert.equal(await page.$eval('.bs-panel'+boardLock,b=>b.ariaPressed),'true');
  await page.tap('.bs-panel'+boardLock);
  await page.waitForSelector('.bs-panel'+boardLock+'[aria-pressed="false"]:not([aria-disabled])');
  await page.$eval('.bs-editor loom-chat-board',v=>localStorage.removeItem(v.viewKey));
  await page.reload();
  await page.waitForSelector('.bs-panel .bs-submit:enabled');
  assert.equal(await page.$eval('.bs-panel'+boardLock,b=>b.ariaPressed),'false');
  assert.equal(workspaceBoard(businessRoot,'cedar',created.id,'status').zoomLocked,false);
  await page.tap('#bsArrange');
  await page.waitForSelector('.bs-panel',{hidden:true});
  await page.reload();
  await page.waitForSelector('.bs-cover',{visible:true});
  assert.equal(await page.$('.bs-panel'),null);
  assert.equal(await page.$eval('.bs-cover .bs-title',el=>el.textContent),'项目白板');
  // A session can disappear after the picker opens. Keep the draft and let Enter retry.
  await page.setViewport({width:1280,height:800,isMobile:false,hasTouch:false});
  await page.waitForSelector('#bsCreate:enabled',{visible:true});
  await page.click('#bsCreate');
  await page.waitForSelector(ownerField+':enabled',{visible:true});
  await page.type('#bsCreateTitle','画板二');
  await page.click(ownerField);
  await page.click(ownerMenu+' [data-id="1"]');
  activity.exec("DELETE FROM loom_sessions WHERE id='cedar'");
  await page.click('#bsCreateSubmit');
  await page.waitForSelector('#bsCreateError',{visible:true});
  assert.equal(await page.$eval('#bsCreateTitle',el=>el.value),'画板二');
  await page.click(ownerField);
  assert.equal(await page.$eval(ownerMenu+' [aria-selected="true"]',o=>o.textContent),'cedar');
  await page.click(ownerMenu+' [data-id="0"]');
  await page.focus('#bsCreateTitle');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.bs-panel .bs-submit:enabled');
  assert.equal(await page.$eval('.bs-panel .bs-owner',el=>el.textContent),'main');
  assert.equal(await page.$$eval('.bs-tile',els=>els.length),2);
  assert.equal(await page.$eval('.bs-panel .bs-title',el=>el.textContent),'画板二');
  assert.equal(calls.length,3);
  assert.deepEqual(chatBoardRequests,[]);
  assert.deepEqual(errors,[]);
  console.log('OK: authorization, standalone boards, owners, inline editors, independent resizing, overlapping drags, typography, toolbar, deep links, hand panning, object drag, per-board zoom restore, in-place text, arrange/undo, search, autosave, toolbar send, busy and retry states, collapsed owner activity, rolling summaries, grip, scaled drag, keyboard and live history, return, phone.');
} catch (error) {
  console.error(page.url(),errors,(await page.evaluate(()=>document.body.innerText)).slice(0,400));
  await snap('failure');
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  loginSessions.close();
  activity.close();
  temp.remove();
}
