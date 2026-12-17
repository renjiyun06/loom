import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempDisposableSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acknowledgeBoardChanges,boardOperation,checkedBoardOperation,documentOf,pendingBoardChanges} from '../src/tools/chat-boards.mjs';
import {boardContext} from '../src/tools/board-context.mjs';
import {dialogHTML,dialogTurns} from '../src/web/board-region-samples.mjs';
import {createWorkspaceBoard,workspaceBoard,boardImage,listBoards,claimTurn,attachBoardSpeech,correctBoardSpeech,finishTurn,failTurn,pendingTurns} from '../src/tools/board-workspace.mjs';

const doc={title:'书房',marks:[
  {id:'mDesk',type:'text',x:1,y:2,text:'桌子'},
  {id:'mOld',type:'text',x:4,y:2,text:'椅子'},
]};
function directory(t) {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'loom-board-'));
  t.after(()=>tmp.remove());
  return tmp.path;
}
async function workspace(t) {
  const root=directory(t);
  const {id}=await createWorkspaceBoard(root,'cedar',doc);
  const board=(op,input)=>workspaceBoard(root,'cedar',id,op,input);
  return {root,id,board,document:board('read').document};
}

test('a board dialog appends exactly one plain-text exchange to the addressed stroke',async t=>{
  const root=directory(t), points=[[0,0],[6,0],[6,8],[0,8]];
  const region={title:'画板对话',html:dialogHTML([])};
  const marks=['mFirst','mSecond'].map(id=>({id,type:'stroke',points,region}));
  marks[1].region={title:'云海电台',html:dialogHTML([],'sky')};
  const {id}=await createWorkspaceBoard(root,'main',{title:'讨论',marks});
  const board=(op,input)=>workspaceBoard(root,'main',id,op,input);
  const question='我能在这里问吗？', reply='可以。\n</script><b>你好</b>';
  const ask=(instruction,extra={})=>board('submit',{baseRevision:board('status').revision,
    selectedIds:['mSecond'],instruction,...extra}).token;
  const token=ask(question),turn=claimTurn(root,token);
  assert.deepEqual(turn.dialog,{id:'mSecond',turns:[]});
  assert.equal(board('read').dialogId,'mSecond');
  assert.equal(turn.instruction,question);
  await assert.rejects(finishTurn(root,token,turn.document),/文字回复/);
  const other=structuredClone(turn.document);
  other.marks.pop();
  await assert.rejects(finishTurn(root,token,other,null,false,reply),/保留/);
  await finishTurn(root,token,turn.document,{summary:'已答复'},false,reply);
  await assert.rejects(finishTurn(root,token,turn.document,null,false,reply),/已结束/);
  const [a,b]=board('read').document.marks;
  assert.deepEqual(a,marks[0]);
  assert.deepEqual(b.points,points);
  assert.ok(!b.region.html.includes('<b>'));
  assert.equal(b.region.html,dialogHTML([[question,reply]],'sky'));
  assert.deepEqual(dialogTurns(b.region),[[question,reply]]);
  assert.equal(dialogTurns({html:b.region.html+'<script></script>'}),null);
  const again=ask('接着说'), more=claimTurn(root,again);
  assert.deepEqual(more.dialog.turns,[[question,reply]]);
  await finishTurn(root,again,more.document,null,false,'好的');
  assert.equal(board('read').document.marks[1].region.html,dialogHTML([[question,reply],['接着说','好的']],'sky'));
  const plain=ask(''),edit=claimTurn(root,plain);
  assert.equal(edit.dialog,undefined);
  await assert.rejects(finishTurn(root,plain,edit.document,null,false,'多余'),/没有正在对话/);
  await finishTurn(root,plain,edit.document);
  const speech=ask('移动这个框',{speechRanges:[[0,5]]});
  assert.equal(claimTurn(root,speech).dialog,undefined);
  failTurn(root,speech);
});

const box={id:'mBox',type:'shape',shape:'rectangle',x:2,y:3,label:''};
test('paper pixels normalize once for both board kinds and do not constrain subsequent user edits',async t=>{
  const root=directory(t);
  const shape={...box,sizeAt100:{width:400,height:200}};
  const writing={...doc.marks[0],writing:{font:'mashanzheng'},sizeAt100:{fontSize:25}};
  const input={...doc,marks:[shape,writing, {...box,id:'mDefault'}]};
  const request={operation:'create',message:'m1',key:'dimensions',document:input};
  const saved=await checkedBoardOperation(root,'cedar',request);
  const {id}=await createWorkspaceBoard(root,'cedar',input);
  const space=workspaceBoard(root,'cedar',id,'read').document;
  assert.deepEqual(saved.document,space);
  assert.deepEqual(space.marks.map(m=>[m.width,m.height,m.writing?.size]),
    [[8,4,undefined],[undefined,undefined,.5],[2.4,1.16,undefined]]);
  assert.ok(space.marks.every(m=>!('sizeAt100' in m)));
  assert.equal(input.marks[0].width,undefined);
  assert.equal(writing.writing.size,undefined);
  const resized={...space,marks:[{...space.marks[0],width:40},...space.marks.slice(1)]};
  const save={operation:'save',id:saved.id,document:resized,baseRevision:1,instruction:'宽 400 像素'};
  await assert.rejects(checkedBoardOperation(root,'cedar',save),/mBox.*400.*2000/);
  assert.equal(boardOperation(root,'cedar',{operation:'read',id:saved.id}).revision,1);
  assert.equal(boardOperation(root,'cedar',save,'user').document.marks[0].width,40);
  assert.equal(workspaceBoard(root,'cedar',id,'save',{baseRevision:1,document:resized}).revision,2);
});

test('a wrong 100% size rejects the whole write, including a missing declaration on a clear single target',async t=>{
  const root=directory(t), large={...box,width:40,height:4}, document={...doc,marks:[large]};
  const req={operation:'create',message:'m2',key:'guard',document};
  for(const instruction of ['画一个宽 400 像素的矩形。','宽400','400 × 200 px','宽 400，高 200']) {
    await assert.rejects(checkedBoardOperation(root,'cedar',{...req,instruction}),/400.*2000/);
    await assert.rejects(createWorkspaceBoard(root,'cedar',document,instruction),/400.*2000/);
  }
  const conflict={...doc,marks:[{...large,sizeAt100:{width:400}}]};
  await assert.rejects(checkedBoardOperation(root,'cedar',{...req,document:conflict}),{status:400});
  await assert.rejects(createWorkspaceBoard(root,'cedar',conflict),/mBox.*400.*2000/);
  const stroke={type:'stroke',id:'mPen',points:[[0,0],[40,0],[40,4],[0,0]]};
  await assert.rejects(createWorkspaceBoard(root,'cedar',{...doc,marks:[stroke]},'宽 400 px'),/mPen.*400.*2000/);
  const writing={...doc.marks[0],writing:{font:'mashanzheng',size:2.5}};
  await assert.rejects(createWorkspaceBoard(root,'cedar',{...doc,marks:[writing]},'字号 25 像素'),/字号.*25.*125/);
  assert.equal(listBoards(root).length,0);
  for(const instruction of ['宽 2000 像素','宽 400 个画板单位','不要设为宽400','在旁边标注“宽400”','宽400，高200，另一个宽2000'])
    await createWorkspaceBoard(root,'cedar',document,instruction);
  const saved=await checkedBoardOperation(root,'cedar',{...req,instruction:'宽400',
    document:{...doc,marks:[{...large,width:8}]}});
  assert.equal(saved.revision,1);
  assert.equal(saved.document.marks[0].width,8);
});

test('a size rejection keeps the claimed draft, speech correction and selection available for a corrected answer',async t=>{
  const {root,board,document}=await workspace(t);
  const draft={...document,marks:[{...box,width:2,height:4}]};
  board('save',{baseRevision:1,document:draft});
  const {token}=board('submit',{baseRevision:2,instruction:'宽四百',speechRanges:[[0,3]],selectedIds:[box.id]});
  const turn=claimTurn(root,token);
  correctBoardSpeech(root,token,['宽400']);
  const answer=width=>({...turn.document,marks:[{...turn.document.marks[0],width}]});
  await assert.rejects(finishTurn(root,token,answer(40)),/400.*2000/);
  assert.deepEqual(board('read').document,turn.document);
  await finishTurn(root,token,answer(8));
  assert.equal(board('read').document.marks[0].width,8);
});

test('paper checks cover writing, intrinsic image sizes, visible links, stroke bounds and camera leakage',()=>{
  const normalize=mark=>documentOf({...doc,marks:[mark]},true,{standalone:true}).marks[0];
  const sizeAt100={width:400,height:200};
  const image={id:'mPhoto',type:'image',x:1,y:2,asset:'a'.repeat(64),sizeAt100};
  assert.equal(normalize(image).width,8);
  assert.throws(()=>normalize({...image,height:20}),/高度.*200.*1000/);
  const web={id:'mLink',type:'web',x:1,y:2,url:'https://example.org/',sizeAt100:{width:400}};
  assert.equal(normalize(web).height,2);
  assert.throws(()=>normalize({...web,width:8,height:4}),/宽度.*400.*240/);
  assert.throws(()=>normalize({...web,width:40,height:4,sizeAt100:{width:240}}),/宽度.*240.*2000/);
  const points=[[0,0],[8,0],[8,4],[0,0]];
  const pen={id:'mOutline',type:'stroke',points,region:{title:'test',html:'<canvas></canvas>'},sizeAt100};
  assert.deepEqual(normalize(pen).points,points);
  assert.throws(()=>normalize({...pen,sizeAt100:{width:80}}),/80.*400/);
  assert.throws(()=>normalize({...doc.marks[0],writing:{font:'mashanzheng',size:2.5},sizeAt100:{fontSize:25}}),/字号.*25.*125/);
  for(const invalid of [{},{width:0},{width:'400'},{width:400,zoom:.2},null])
    assert.throws(()=>normalize({...box,sizeAt100:invalid}),/sizeAt100/);
  assert.throws(()=>normalize({...box,zoom:.2}),/倍率/);
  assert.throws(()=>documentOf({...doc,viewScale:10},true),/倍率/);
});

test('only standalone pen outlines can carry a local interactive page through drafts and replies',async t=>{
  const {root,board,document}=await workspace(t);
  const region={title:'旋转方块',html:'<canvas></canvas><script>window.started = !!THREE</script>',three:true};
  const pen={id:'mCloud',type:'stroke',points:[[0,0],[2,3],[4,1],[3,1],[2,0]],region};
  const view={...document,marks:[pen]};
  const save=fields=>board('save',{baseRevision:1,document:{...view,marks:[{...pen,...fields}]}});
  for(const region of [null,{},'url',{title:'',html:'test'},{title:'X',html:' '.repeat(10)},
      {title:'X',html:'a'.repeat(128001)},{title:'X',html:'hi',three:'yes'}])
    assert.throws(()=>save({region}),{status:400});
  for(const points of [[[1,0],[1,2]],[[0,0],[0,3],[0,1]],[[0,0],[1,1],[2,2]]])
    assert.throws(()=>save({points}),{status:400});
  assert.throws(()=>save({type:'text',x:0,y:0,text:'test'}),{status:400});
  assert.throws(()=>boardOperation(root,'cedar',{operation:'create',message:'m',key:'test',document:view}),/独立二维画板/);
  await assert.rejects(createWorkspaceBoard(root,'cedar',{...view,spatial:{}}),/独立二维画板/);
  const draft=save({region:{...region,sandbox:'ignored',url:'ignored'}});
  assert.deepEqual(board('read').document,view);
  const {token}=board('submit',{baseRevision:draft.revision,selectedIds:[pen.id]});
  const turn=claimTurn(root,token);
  assert.deepEqual(turn.document,view);
  const answer={...pen,region:{title:'游戏',html:'<button>开始</button>'}};
  await finishTurn(root,token,{...view,marks:[answer]});
  assert.deepEqual(board('read').document.marks,[answer]);
});

test('web pages round-trip as addresses and bounds only on independent 2D boards',async t=>{
  const {root,board,document}=await workspace(t);
  const page={id:'mSite',type:'web',url:'https://example.invalid/a?test=1#b',x:2,y:-4,width:3,height:2};
  const save=fields=>board('save',{baseRevision:1,document:{...document,marks:[{...page,...fields}]}});
  for (const url of [null,'javascript:alert(1)','data:text/html,x','//example.invalid','https://a b',
    'https://user:name@example.invalid','https://a\nhttps://b','https://example.invalid/'+'a'.repeat(8200)])
    assert.throws(()=>save({url}),{status:400});
  for (const bounds of [{x:1e13},{y:NaN},{width:0},{height:-1}]) assert.throws(()=>save(bounds),{status:400});
  assert.throws(()=>boardOperation(root,'cedar',{operation:'create',message:'m',key:'sample',
    document:{...document,marks:[page]}}),/独立二维画板/);
  await assert.rejects(createWorkspaceBoard(root,'cedar',{...document,marks:[page],spatial:{}}),/独立二维画板/);
  const draft=save({url:'https://EXAMPLE.invalid/a?test=1#b',srcdoc:'ignored',sandbox:'ignored'});
  assert.deepEqual(board('read').document.marks,[page]);
  const {token}=board('submit',{baseRevision:draft.revision,selectedIds:[page.id]});
  const turn=claimTurn(root,token);
  assert.deepEqual(turn.userChanges.added,[page.id]);
  assert.deepEqual(turn.selectedIds,[page.id]);
  await finishTurn(root,token,turn.document);
  assert.deepEqual(board('read').document.marks,[page]);
});

test('pasted pixels stay local to one independent 2D board across drafts and replies',async t=>{
  const {root,id,board,document}=await workspace(t);
  const png=readFileSync(new URL('../src/web/icons/icon-192.png',import.meta.url));
  const upload=bytes=>boardImage(root,'cedar',id,{png:bytes});
  const corrupt=Buffer.from(png);
  corrupt[104]^=1;
  for (const bytes of [Buffer.from('<svg/>'),png.subarray(0,-2),Buffer.alloc(180),corrupt])
    assert.throws(()=>upload(bytes),{status:400});
  const {asset}=upload(png);
  assert.deepEqual(upload(png),{asset});
  assert.match(asset,/^[a-f0-9]{64}$/);
  assert.deepEqual(boardImage(root,'cedar',id,{asset}),png);
  assert.throws(()=>boardImage(root,'cedar',id,{asset:'../test'}),{status:404});
  assert.throws(()=>boardImage(root,'main',id,{asset}),{status:404});
  const other=await createWorkspaceBoard(root,'cedar',doc);
  assert.throws(()=>boardImage(root,'cedar',other.id,{asset}),{status:404});
  const image={id:'mScreen',type:'image',asset,x:-1,y:4,width:3,height:2};
  const withImage={...document,marks:[image]};
  const save=extra=>board('save',{baseRevision:1,document:{...document,marks:[{...image,...extra}]}});
  for (const bad of [{asset:'../file'},{asset:'0'.repeat(64)},{height:0},{x:Infinity},{width:-1}])
    assert.throws(()=>save(bad),{status:400});
  assert.throws(()=>workspaceBoard(root,'cedar',other.id,'save',{baseRevision:1,document:withImage}),{status:400});
  assert.throws(()=>boardOperation(root,'cedar',{operation:'create',message:'m',key:'sample',document:withImage}),/独立二维画板/);
  await assert.rejects(createWorkspaceBoard(root,'cedar',{...withImage,spatial:{}}),/独立二维画板/);
  const draft=save({url:'https://ignored.invalid',data:'ignored'});
  assert.deepEqual(board('read').document,withImage);
  const {token}=board('submit',{baseRevision:draft.revision,selectedIds:[image.id]});
  assert.throws(()=>upload(png),{status:409});
  const turn=claimTurn(root,token);
  assert.deepEqual(turn.document,withImage);
  assert.deepEqual(readFileSync(turn.imageFiles[asset]),png);
  assert.deepEqual(turn.userChanges.added,[image.id]);
  await assert.rejects(finishTurn(root,token,{...withImage,marks:[{...image,asset:'0'.repeat(64)}]}),{status:400});
  await finishTurn(root,token,turn.document);
  assert.deepEqual(board('read').document,withImage);
  assert.equal(board('read').imageFiles,undefined);
  assert.deepEqual(boardImage(root,'cedar',id,{asset}),png);
});

test('the zoom lock belongs to one board and never revises, reorders or submits its contents',async t=>{
  const {root,id,board}=await workspace(t);
  const other=await createWorkspaceBoard(root,'cedar',doc);
  const before=board('read'), list=listBoards(root);
  assert.equal(before.zoomLocked,true);
  for (const bad of [{},{zoomLocked:0},{zoomLocked:'false'},{zoomLocked:null},{zoomLocked:true,document:doc}])
    assert.throws(()=>board('zoom-lock',bad),{status:400});
  assert.throws(()=>workspaceBoard(root,'main',id,'zoom-lock',{zoomLocked:false}),{status:404});
  assert.deepEqual(board('zoom-lock',{zoomLocked:false}),{zoomLocked:false});
  assert.deepEqual(board('read'),{...before,zoomLocked:false});
  assert.deepEqual(listBoards(root),list);
  assert.equal(workspaceBoard(root,'cedar',other.id,'status').zoomLocked,true);
  assert.throws(()=>board('submit',{baseRevision:1}),{status:400});
  const saved=board('save',{baseRevision:1,document:{...before.document,title:'草稿'}});
  assert.equal(saved.zoomLocked,false);
  const {token}=board('submit',{baseRevision:saved.revision});
  const turn=claimTurn(root,token);
  const active=board('read');
  board('zoom-lock',{zoomLocked:true});
  assert.deepEqual(board('read'),{...active,zoomLocked:true});
  await finishTurn(root,token,turn.document);
  assert.equal(board('read').zoomLocked,true);
  const baseRevision=board('status').revision;
  board('archive',{baseRevision});
  assert.throws(()=>board('zoom-lock',{zoomLocked:false}),{status:423});
  board('restore',{baseRevision});
  assert.equal(board('read').zoomLocked,true);
});

test('older boards defer to the existing local zoom preference until the first explicit toggle',async t=>{
  const {root,board}=await workspace(t);
  const db=new DatabaseSync(join(root,'state','board-space','boards.sqlite'));
  try { db.exec('ALTER TABLE boards DROP COLUMN zoomLocked'); } finally {db.close();}
  assert.equal(board('read').zoomLocked,null);
  board('zoom-lock',{zoomLocked:false});
  assert.equal(board('status').zoomLocked,false);
  const next=await createWorkspaceBoard(root,'cedar',doc);
  assert.equal(workspaceBoard(root,'cedar',next.id,'read').zoomLocked,true);
});

test('a chat board never appears in the workspace, even under the same owner and title',async t=>{
  const root=directory(t);
  const chat=req=>boardOperation(root,'cedar',req);
  const before=chat({operation:'create',message:'first',key:'sample',document:doc});
  assert.deepEqual(listBoards(root),[]);
  await assert.rejects(createWorkspaceBoard(root,'../cedar',doc),{status:400});
  const {id}=await createWorkspaceBoard(root,'cedar',doc);
  assert.notEqual(id,before.id);
  await createWorkspaceBoard(root,'main',doc);
  assert.deepEqual(listBoards(root).map(r=>r.session),['main','cedar']);
  assert.throws(()=>workspaceBoard(root,'main',id,'read'),{status:404});
  assert.throws(()=>workspaceBoard(root,'cedar',before.id,'read'),{status:404});
  assert.throws(()=>chat({operation:'read',id}),{status:404});
  const {token}=workspaceBoard(root,'cedar',id,'submit',{baseRevision:1,selectedIds:['mDesk']});
  const turn=claimTurn(root,token);
  await finishTurn(root,token,{...turn.document,title:'新书房'});
  const unchanged=chat({operation:'read',id:before.id});
  assert.equal(unchanged.revision,before.revision);
  assert.deepEqual(unchanged.document,before.document);
  assert.deepEqual(pendingBoardChanges(root,'cedar'),[]);
});

test('owner archives only its independent board, retaining failed draft, published context and exact history',async t=>{
  const {root,board,document,id}=await workspace(t);
  const other=await createWorkspaceBoard(root,'main',doc);
  const chat=boardOperation(root,'cedar',{operation:'create',message:'m',key:'same',document:doc});
  const ref={source:'space',session:'cedar',id,revision:1};
  const query=(action,extra)=>boardContext(root,{session:'cedar',ref,action,...extra});
  const archive=()=>query('archive');
  query('remember',{update:{summary:'保留书桌'},messageId:'note'});
  const history=query('history');
  const edited={...document,title:'未发布的草稿'};
  const draft=board('save',{baseRevision:1,document:edited});
  const {token}=board('submit',{baseRevision:draft.revision,instruction:'重试这次修改'});
  assert.throws(archive,{status:409});
  claimTurn(root,token);
  assert.throws(archive,{status:409});
  failTurn(root,token);
  const before=board('read');
  assert.throws(()=>query('archive',{ref:{...ref,source:'chat',id:chat.id}}),{status:400});
  assert.throws(()=>query('archive',{session:'main'}),{status:403});
  assert.throws(()=>query('archive',{session:'main',ref:{...ref,session:'main'}}),{status:404});
  assert.throws(()=>query('archive',{ref:{...ref,revision:undefined}}),{status:400});
  assert.throws(()=>query('archive',{ref:{...ref,revision:21}}),{status:409});
  assert.throws(()=>board('archive',{baseRevision:1}),{status:409});
  const receipt=archive();
  assert.ok(receipt.archivedAt>0 && receipt.archived);
  assert.deepEqual(archive(),receipt);
  assert.equal(board('status').archivedAt,receipt.archivedAt);
  assert.deepEqual(listBoards(root).map(b=>b.id),[other.id]);
  assert.equal(listBoards(root,true)[0].title,edited.title);
  assert.deepEqual(query('spaceIndex').recent.map(b=>b.id),[other.id]);
  assert.deepEqual(query('index').recent.map(b=>b.id),[chat.id]);
  assert.equal(query('archived',{session:'main'}).total,0);
  assert.equal(query('archived',{query:edited.title}).total,0);
  const archived=query('archived',{query:'保留书桌'}).recent[0];
  assert.equal(archived.id,id);
  assert.equal(archived.archivedAt,receipt.archivedAt);
  assert.deepEqual(query('read').document,document);
  assert.equal(query('read').boardContext.archivedAt,receipt.archivedAt);
  assert.deepEqual(query('history').versions,history.versions);
  assert.throws(()=>query('restore',{session:'main'}),{status:403});
  for (const action of ['read','history','version'])
    assert.throws(()=>query(action,{session:'main',revision:1}),{status:404});
  assert.throws(()=>query('remember',{messageId:'blocked',update:{summary:'不能改'}}),{status:409});
  for (const operation of ['save','submit','prepareVoice'])
    assert.throws(()=>board(operation,{baseRevision:before.revision,document,instruction:'覆盖'}),{status:423});
  assert.equal(query('restore',{ref:archived}).archived,false);
  assert.deepEqual(board('read'),before);
  assert.deepEqual(query('history'),history);
  assert.equal(query('archived').total,0);
  assert.equal(query('spaceIndex').total,2);
  assert.equal(query('read').boardContext.summary,'保留书桌');
  assert.deepEqual(pendingTurns(root),[]);
});

test('an explicit archive at the end of a board turn shares its commit and preserves normal version reads',async t=>{
  const {root,board,document,id}=await workspace(t);
  const {token}=board('submit',{baseRevision:1,instruction:'画好后归档'});
  claimTurn(root,token);
  await assert.rejects(finishTurn(root,token,document,{summary:4},true),{status:400});
  assert.equal(listBoards(root).length,1);
  assert.deepEqual(listBoards(root,true),[]);
  const done=await finishTurn(root,token,{...document,title:'完成版'},{summary:'已完成'},true);
  assert.deepEqual(listBoards(root),[]);
  const ref=boardContext(root,{session:'cedar',action:'archived',query:'书房'}).recent[0];
  assert.equal(ref.id,id);
  assert.equal(ref.matchedRevision,2); // The submitted document still has its original title.
  assert.equal(ref.title,'完成版');
  assert.equal(ref.revision,done.revision);
  assert.equal(boardContext(root,{session:'cedar',action:'history',ref}).total,3);
  assert.throws(()=>board('restore',{baseRevision:1}),{status:409});
  assert.equal(board('restore',{baseRevision:done.revision}).archived,false);
  assert.equal(board('read').document.title,'完成版');
  await assert.rejects(finishTurn(root,token,document,{},true),{status:409});
  assert.equal(listBoards(root)[0].id,id);
});

test('old stores remain readable before their first archive and support owner-only archive pagination',async t=>{
  const {root,id}=await workspace(t);
  const db=new DatabaseSync(join(root,'state','board-space','boards.sqlite'));
  try { db.exec('ALTER TABLE boards DROP COLUMN archivedAt'); } finally {db.close();}
  const query=(action,extra)=>boardContext(root,{session:'cedar',action,...extra});
  assert.equal(query('archived').total,0);
  const ref=query('spaceIndex').recent[0];
  assert.equal(ref.id,id);
  query('archive',{ref});
  for (let i=0;i<30;i++) {
    const item=await createWorkspaceBoard(root,'cedar',doc);
    workspaceBoard(root,'cedar',item.id,'archive',{baseRevision:item.revision});
  }
  const first=query('archived'),last=query('archived',{offset:first.nextOffset});
  assert.equal(first.total,31);
  assert.equal(first.nextOffset,30);
  assert.equal(last.nextOffset,null);
  assert.equal(new Set([...first.recent,...last.recent].map(b=>b.id)).size,31);
  assert.deepEqual(listBoards(root),[]);
});

test('only the running board can look up completed owner Chat messages, including corrected voice',async t=>{
  const {root,id,board}=await workspace(t);
  const past=new Date(Date.now()-60000).toISOString(),future=new Date(Date.now()+3600000).toISOString();
  const long='早期讨论。'.repeat(90)+'北窗边是榫卯柜。';
  const chat=join(root,'state','chat-sessions','cedar');
  mkdirSync(join(chat,'corrections'),{recursive:true});
  const file=join(chat,'conversation.sqlite');
  const db=new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE messages(id TEXT PRIMARY KEY,sequence INTEGER UNIQUE,audio_id TEXT,data TEXT); CREATE TABLE replies(id TEXT PRIMARY KEY,data TEXT)');
    const pair=(n,data={},reply={})=>{
      const key='msg'+n;
      db.prepare('INSERT INTO messages VALUES(?,?,?,?)').run(key,n,data.audioId??null,
        JSON.stringify({createdAt:past,text:'布局 '+n,attachmentIds:['unrelated'],...data}));
      if (reply) db.prepare('INSERT INTO replies VALUES(?,?)').run(key,
        JSON.stringify({ok:true,completedAt:past,text:'Desk '+n,invocation:{token:'private'},...reply}));
    };
    pair(1,{audioId:'recording',text:'手动补充'});
    for(let n=2;n<=8;n++) pair(n);
    pair(9,{text:'待答'},null);
    pair(10,{text:'失败'},{ok:false});
    pair(11,{text:'撤销'},{cancelled:true});
    pair(12,{text:'不应读到晚到的回复'},{completedAt:future});
    pair(13,{text:'未来消息',createdAt:future});
    pair(14,{role:'assistant',replyTo:'msg2'});
  } finally {db.close();}
  writeFileSync(join(chat,'corrections','msg1.json'),JSON.stringify({ok:true,text:long,threadId:'old-thread'}));
  const original=readFileSync(file);
  const ref={source:'space',id,revision:1};
  boardContext(root,{action:'remember',session:'cedar',ref,messageId:'msg1',update:{goal:'摆家具',summary:'讨论了柜子'}});
  for (const voice of [false,true]) {
    const {token}=board('submit',{baseRevision:board('status').revision,selectedIds:['mDesk'],
      ...(voice?{instruction:'损卯柜',speechRanges:[[0,3]]}:{})});
    const history=(lookup,query='',extra={})=>boardContext(root,{session:'cedar',id,token,action:'turnChat',lookup,query,...extra});
    assert.throws(()=>history('linked'),{status:403});
    const turn=claimTurn(root,token);
    assert.ok(!JSON.stringify(turn).includes('榫卯柜'));
    assert.throws(()=>boardContext(root,{action:'turnChat',lookup:'search',session:'cedar',ref}),{status:403});
    assert.throws(()=>history('search','',{session:'main'}),{status:403});
    assert.throws(()=>history('search','',{id:'b'.repeat(24)}),{status:403});
    assert.throws(()=>history('read','msg1',{token:'another-turn'}),{status:403});
    assert.throws(()=>history('search','',{before:-1}),{status:400});
    assert.deepEqual(history('linked').map(row=>row.id),['msg1']);
    const first=history('search');
    assert.deepEqual(first.messages.map(row=>row.sequence),[8,7,6,5,4,3]);
    assert.equal(first.nextBefore,3);
    assert.deepEqual(history('search','desk',{before:first.nextBefore}).messages.map(row=>row.sequence),[2,1]);
    assert.equal(history('search','布局').messages.length,6);
    const hit=history('search','北窗');
    assert.equal(hit.nextBefore,null);
    assert.equal(hit.messages.length,1);
    assert.ok(hit.messages[0].correctedTranscript.endsWith('北窗边是榫卯柜。'));
    assert.deepEqual(history('read','msg1'),{id:'msg1',sequence:1,text:'手动补充',correctedTranscript:long,createdAt:past,replyText:'Desk 1'});
    for(const n of [9,10,11,12,13,14]) assert.equal(history('read','msg'+n),null);
    if (voice) correctBoardSpeech(root,token,['榫卯柜']);
    await finishTurn(root,token,turn.document);
    assert.throws(()=>history('linked'),{status:403});
    assert.deepEqual(readFileSync(file),original);
    assert.ok(!JSON.stringify(board('read')).includes('北窗'));
    const published=boardContext(root,{action:'read',session:'main',ref:{source:'space',session:'cedar',id}});
    assert.ok(!JSON.stringify(published).includes('北窗'));
  }
});

test('main history has its own store and a missing Chat never falls back to it',async t=>{
  const {root,id,board}=await workspace(t);
  const chat=join(root,'state','conversation');
  mkdirSync(chat,{recursive:true});
  const db=new DatabaseSync(join(chat,'conversation.sqlite'));
  const past=new Date(Date.now()-60000).toISOString();
  try {
    db.exec('CREATE TABLE messages(id TEXT PRIMARY KEY,sequence INTEGER UNIQUE,audio_id TEXT,data TEXT); CREATE TABLE replies(id TEXT PRIMARY KEY,data TEXT)');
    db.prepare("INSERT INTO messages VALUES('a',1,null,?)").run(JSON.stringify({text:'main only',createdAt:past}));
    db.prepare("INSERT INTO replies VALUES('a',?)").run(JSON.stringify({text:'ok',completedAt:past}));
  } finally {db.close();}
  const main=await createWorkspaceBoard(root,'main',doc);
  for(const [key,session] of [[id,'cedar'],[main.id,'main']]) {
    const {token}=workspaceBoard(root,session,key,'submit',{baseRevision:1,instruction:'更新'});
    claimTurn(root,token);
    const lookup=()=>boardContext(root,{action:'turnChat',id:key,session,token,lookup:'search'});
    assert.deepEqual(lookup().messages.map(m=>m.text),session==='main'?['main only']:[]);
    failTurn(root,token);
    assert.throws(lookup,{status:403});
  }
  assert.equal(board('status').state,'failed');
  assert.ok(!readdirSync(join(root,'state')).includes('chat-sessions'));
});

test('empty turns are rejected and selections belong to this draft',async t=>{
  const {root,id,document,board}=await workspace(t);
  assert.throws(()=>board('submit',{baseRevision:1}),{status:400});
  const next=structuredClone(document);
  next.marks[0].x=5;
  next.marks[1]={id:'mNote',type:'text',x:1,y:2,text:'桌子能挪开吗？'};
  const saved=board('save',{baseRevision:1,document:next});
  assert.ok(saved.draft);
  assert.equal(board('read').document.marks[0].x,5);
  assert.throws(()=>board('save',{baseRevision:1,document}),{status:409});
  const input={baseRevision:saved.revision,selectedIds:['mDesk','mDesk']};
  assert.throws(()=>board('submit',{...input,question:'看看这里'}),{status:400});
  assert.throws(()=>board('submit',{...input,selectedIds:['mOld']}),{status:409});
  const {token}=board('submit',input);
  assert.throws(()=>board('submit',input),{status:409});
  assert.equal(pendingTurns(root)[0].token,token);
  const turn=claimTurn(root,token);
  assert.equal(turn.session,'cedar');
  assert.equal(turn.id,id);
  assert.deepEqual(turn.selectedIds,['mDesk']);
  assert.equal('question' in turn,false);
  assert.deepEqual(turn.previous,document);
  assert.deepEqual(turn.userChanges,{added:['mNote'],modified:['mDesk'],removed:['mOld']});
  assert.deepEqual(turn.document,next);
  assert.equal(claimTurn(root,token),null);
  assert.throws(()=>board('save',{baseRevision:board('status').revision,document}),{status:409});
  turn.document.marks[0].y=4;
  await finishTurn(root,token,turn.document);
  assert.equal(failTurn(root,token),false);
  assert.equal(board('status').state,'idle');
  assert.equal(board('status').draft,false);
  assert.deepEqual(board('read').document,turn.document);
  assert.deepEqual(pendingTurns(root),[]);
});

test('failed turns keep edits and a late answer cannot replace a retry',async t=>{
  const {root,document,board}=await workspace(t);
  const next={...document,title:'新布局'};
  const draft=board('save',{baseRevision:1,document:next});
  const {token}=board('submit',{baseRevision:draft.revision});
  claimTurn(root,token);
  assert.equal(failTurn(root,token,true),false);
  await assert.rejects(finishTurn(root,token,{title:'',marks:[]}),{status:400});
  assert.equal(failTurn(root,token),true);
  assert.deepEqual(board('read').document,next);
  const retry=board('submit',{baseRevision:board('status').revision});
  assert.notEqual(retry.token,token);
  const current=claimTurn(root,retry.token);
  assert.deepEqual(current.previous,document);
  await assert.rejects(finishTurn(root,token,document),{status:409});
  assert.equal(board('status').state,'running');
  await finishTurn(root,retry.token,current.document);
  assert.deepEqual(board('read').document,next);
});

test('each answer replaces the baseline in place and preserves published exchanges outside Chat',async t=>{
  const {root,id,board,document}=await workspace(t);
  const first=board('save',{baseRevision:1,document:{...document,title:'临时草稿'}});
  const user={...document,marks:document.marks.slice(0,1)};
  const last=board('save',{baseRevision:first.revision,document:user});
  const turn=board('submit',{baseRevision:last.revision});
  const r=claimTurn(root,turn.token);
  assert.deepEqual(r.previous,document);
  assert.deepEqual(r.userChanges.removed,['mOld']);
  const answer={...r.document,title:'新书房'};
  const result=await finishTurn(root,turn.token,answer);
  const followup=board('submit',{baseRevision:result.revision,selectedIds:['mDesk']});
  const n=claimTurn(root,followup.token);
  assert.equal(n.previousRevision,result.revision);
  assert.deepEqual(n.previous,answer);
  assert.deepEqual(n.previous,n.document);
  await finishTurn(root,followup.token,answer);
  assert.deepEqual(readdirSync(join(root,'state')),['board-space']);
  const db=new DatabaseSync(join(root,'state','board-space','boards.sqlite'),{readOnly:true});
  try {
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>r.name),['board_versions','boards']);
    const rows=db.prepare('SELECT document,draft,selected,token FROM boards').all();
    assert.equal(rows.length,1);
    assert.deepEqual({...rows[0],document:JSON.parse(rows[0].document)},{document:answer,draft:null,selected:null,token:null});
  } finally {db.close();}
  const query=(action,extra)=>boardContext(root,{session:'cedar',action,ref:{source:'space',id},...extra});
  const history=query('history');
  assert.deepEqual(history.versions.map(v=>[v.revision,v.kind,v.author]),[
    [7,'reply','assistant'],[6,'submission','user'],[5,'reply','assistant'],[4,'submission','user'],[1,'initial','assistant']]);
  assert.equal(history.nextBefore,null);
  assert.deepEqual(query('version',{revision:1}).document,document);
  const sent=query('version',{revision:4});
  assert.deepEqual(sent.document,user);
  assert.deepEqual(sent.version.changes.removed,['mOld']);
  assert.equal(sent.version.previousRevision,1);
  assert.equal(sent.version.editedRevision,3);
  assert.deepEqual(query('version',{revision:5}).document,answer);
  assert.deepEqual(query('version',{revision:6}).version.selectedIds,['mDesk']);
  assert.throws(()=>query('version',{revision:2}),{status:404});
  assert.equal(query('spaceIndex',{query:'临时草稿'}).total,0);
});

test('context belongs to the named session, source and pinned revision, with no implicit current board',async t=>{
  const {root,id,board,document}=await workspace(t);
  const chat=req=>boardOperation(root,'cedar',req);
  const c=chat({operation:'create',message:'first',key:'desk',document:doc});
  const query=req=>boardContext(root,{session:'cedar',...req});
  const index=query({});
  assert.equal(index.current,null);
  assert.equal(index.recent.length,2);
  const space=index.recent.find(b=>b.source==='space'), ref=index.recent.find(b=>b.source==='chat');
  assert.equal(space.id,id);
  assert.equal(ref.id,c.id);
  assert.equal(query({session:'other'}).total,0);
  assert.throws(()=>query({action:'read',session:'other',ref}),{status:403});
  assert.throws(()=>query({action:'read',session:'other',ref:{...space,session:'other'}}),{status:404});
  assert.throws(()=>query({action:'read',ref:{...space,source:'chat'}}),{status:404});
  query({action:'remember',ref,update:{goal:'整理书房'},messageId:'chat1'});
  query({action:'remember',ref:space,update:{confirmedConstraints:['保留椅子']},messageId:'chat2'});
  assert.equal(query({query:'保留椅子'}).recent[0].source,'space');
  assert.equal(query({query:'桌子'}).total,2);
  chat({operation:'save',id:c.id,baseRevision:1,document:{...document,title:'书房新版'}});
  const pinned=query({pinned:{id:c.id,revision:1,selected:'mOld'}}).current;
  assert.equal(pinned.revision,1);
  assert.equal(pinned.selected,'mOld');
  const original=query({action:'read',ref:pinned});
  assert.equal(original.document.title,'书房');
  assert.equal(original.boardContext.goal,'整理书房');
  assert.deepEqual(original.boardContext.confirmedConstraints,[]);
  assert.throws(()=>query({action:'remember',ref:pinned,update:{goal:'覆盖'},messageId:'late'}),{status:409});
  assert.equal(board('status').revision,1);
});

test('recording confirmation freezes the board before transcription and accepts one worker receipt',async t=>{
  const {root,id,board,document}=await workspace(t);
  const selection={baseRevision:1,selectedIds:['mDesk']}, audioId=crypto.randomUUID();
  assert.throws(()=>board('submit',{...selection,dictationId:audioId}),{status:400});
  assert.throws(()=>board('prepareVoice',{...selection,speechRanges:[]}),{status:400});
  assert.throws(()=>board('prepareVoice',{...selection,selectedIds:['missing']}),{status:409});
  const recording={...board('prepareVoice',selection),audioId};
  assert.equal(board('status').state,'idle');
  const submit=()=>workspaceBoard(root,'cedar',id,'submit',selection,recording);
  board('save',{baseRevision:1,document});
  assert.throws(submit,{status:409});
  selection.baseRevision=board('status').revision;
  const {token}=submit();
  assert.equal(board('status').state,'queued');
  assert.throws(submit,{status:409});
  assert.throws(()=>attachBoardSpeech(root,token,'too early'),{status:409});
  const turn=claimTurn(root,token);
  assert.deepEqual(turn.selectedIds,selection.selectedIds);
  assert.equal(turn.submittedAt,recording.submittedAt);
  assert.equal(turn.dictationId,audioId);
  assert.ok(!JSON.stringify(board('read')).includes(audioId));
  await assert.rejects(finishTurn(root,token,document),{status:409});
  for (const value of ['  ',null,'文'.repeat(8001)])
    assert.throws(()=>attachBoardSpeech(root,token,value),{status:400});
  const text='把桌字\n移到左边';
  assert.deepEqual(attachBoardSpeech(root,token,' 把桌字\r\n移到左边 '),{instruction:text,speechFragments:[text]});
  assert.throws(()=>attachBoardSpeech(root,token,text),{status:409});
  await assert.rejects(finishTurn(root,token,document),{status:409});
  const corrected=correctBoardSpeech(root,token,['把桌子\n移到左边']);
  await finishTurn(root,token,document);
  const ref={source:'space',id};
  assert.equal(boardContext(root,{action:'read',session:'cedar',ref}).boardContext.lastTurn.instruction,corrected);
  assert.equal(board('read').instruction,'');
});

test('a failed recording is recoverable without allowing a late transcript to affect the next turn',async t=>{
  const {root,id,board}=await workspace(t);
  const record=()=>{
    const selection={baseRevision:board('status').revision};
    const receipt=workspaceBoard(root,'cedar',id,'submit',selection,{...board('prepareVoice',selection),audioId:crypto.randomUUID()});
    claimTurn(root,receipt.token);
    return receipt.token;
  };
  const first=record();
  failTurn(root,first);
  assert.equal(board('read').recordingFailed,true);
  const second=record();
  assert.throws(()=>attachBoardSpeech(root,first,'过期结果'),{status:409});
  attachBoardSpeech(root,second,'语音');
  failTurn(root,second);
  const failed=board('read');
  assert.equal(failed.recordingFailed,undefined);
  assert.equal(failed.instruction,'语音');
  assert.deepEqual(failed.speechRanges,[[0,2]]);
});

test('submit freezes speech, selection, document and work together. Only success publishes progress',async t=>{
  const {root,id,board,document}=await workspace(t);
  const ref={source:'space',id,revision:1};
  const query=req=>boardContext(root,{session:'cedar',ref,...req});
  const remember=update=>query({action:'remember',messageId:'chat-one',update});
  remember({goal:'布局',confirmedConstraints:['椅子不动'],pending:['移动桌子']});
  const edited=structuredClone(document);
  edited.marks[0].x=8;
  const draft=board('save',{baseRevision:1,document:edited});
  assert.deepEqual(query({action:'read'}).document,document);
  const input={baseRevision:draft.revision,instruction:'  再往左一点  ',selectedIds:['mDesk']};
  const {token}=board('submit',input);
  assert.throws(()=>remember({goal:'插队写入'}),{status:409});
  const turn=claimTurn(root,token);
  assert.equal(turn.instruction,'再往左一点');
  assert.equal(turn.revision,draft.revision);
  assert.deepEqual(turn.document,edited);
  assert.deepEqual(turn.selectedIds,['mDesk']);
  assert.deepEqual(turn.userChanges.modified,['mDesk']);
  assert.deepEqual(turn.boardContext.confirmedConstraints,['椅子不动']);
  assert.equal(turn.boardContext.sources.confirmedConstraints.sourceMessageId,'chat-one');
  assert.equal(failTurn(root,token),true);
  assert.equal(board('read').instruction,turn.instruction);
  assert.equal(query({action:'read'}).boardContext.lastTurn,undefined);
  const retry=board('submit',{...input,baseRevision:board('status').revision});
  claimTurn(root,retry.token);
  await assert.rejects(finishTurn(root,token,document,{goal:'迟到回复'}),{status:409});
  const answer=structuredClone(edited);
  answer.marks[0].x=7;
  const result=await finishTurn(root,retry.token,answer,{summary:'桌子已左移',pending:[]});
  assert.equal(board('read').instruction,'');
  assert.throws(()=>query({action:'read'}),{status:409});
  const latest=query({action:'read',ref:{...ref,revision:result.revision}});
  assert.equal(latest.document.marks[0].x,7);
  assert.equal(latest.boardContext.summary,'桌子已左移');
  assert.deepEqual(latest.boardContext.pending,[]);
  assert.deepEqual(latest.boardContext.confirmedConstraints,['椅子不动']);
  assert.deepEqual(latest.boardContext.lastTurn.changes.modified,['mDesk']);
  assert.equal(latest.boardContext.lastTurn.instruction,'再往左一点');
  assert.equal(query({}).recent[0].lastTurn.modified,1);
});

test('an instruction may accompany an unchanged board and legacy rows are upgraded without a new baseline',async t=>{
  const {root,id,board,document}=await workspace(t);
  const db=new DatabaseSync(join(root,'state','board-space','boards.sqlite'));
  try { db.exec('ALTER TABLE boards DROP COLUMN work; ALTER TABLE boards DROP COLUMN submission'); }
  finally { db.close(); }
  assert.equal(boardContext(root,{session:'cedar',query:'书房'}).recent[0].id,id);
  for (const instruction of ['  ',42,'长'.repeat(8001)])
    assert.throws(()=>board('submit',{baseRevision:1,instruction}),{status:400});
  const turn=claimTurn(root,board('submit',{baseRevision:1,instruction:'标出入口'}).token);
  assert.equal(turn.instruction,'标出入口');
  assert.deepEqual(turn.previous,document);
  assert.deepEqual(turn.document,document);
});

test('a later unsubmitted chat edit stays out of shared context even when acknowledgement is delayed',t=>{
  const root=directory(t),session='cedar';
  const first=boardOperation(root,session,{operation:'create',key:'a',message:'m1',document:doc});
  const {id}=first;
  for (const baseRevision of [1,2])
    boardOperation(root,session,{operation:'save',id,baseRevision,document:{...first.document,title:'版本'+(baseRevision+1)}},'user');
  assert.equal(boardContext(root,{session}).recent[0].revision,1);
  acknowledgeBoardChanges(root,session,[{id,revision:2}]);
  assert.equal(boardContext(root,{session}).recent[0].revision,2);
  assert.equal(boardContext(root,{session,query:'版本3'}).total,0);
  assert.equal(pendingBoardChanges(root,session)[0].revision,3);
  const ref=boardContext(root,{session}).recent[0];
  const query=(action,extra)=>boardContext(root,{action,session,ref,...extra});
  assert.deepEqual(query('history').versions.map(v=>[v.revision,v.author]),[[2,'user'],[1,'assistant']]);
  assert.equal(query('version',{revision:2}).document.title,'版本2');
  assert.throws(()=>query('version',{revision:3}),{status:404});
  assert.throws(()=>query('read',{ref:{...ref,revision:3}}),{status:404});
  for (const action of ['history','read','version'])
    assert.throws(()=>query(action,{session:'main',revision:1}),{status:403});
});

test('all Boards are searchable by owner-independent text while foreign Chats and task writes stay private',async t=>{
  const {root,board,document,id}=await workspace(t);
  const second=await createWorkspaceBoard(root,'main',doc);
  boardOperation(root,'cedar',{operation:'create',message:'m',key:'s',document:{...doc,title:'只有聊天'}});
  const lookup=(query,offset=0)=>boardContext(root,{session:'main',action:'spaceIndex',query,offset});
  assert.equal(lookup('只有聊天').total,0);
  const candidates=lookup('书房');
  assert.equal(candidates.total,2);
  assert.deepEqual(new Set(candidates.recent.map(r=>r.id)),new Set([id,second.id]));
  const ref=candidates.recent.find(r=>r.session==='cedar');
  const query=(action,extra)=>boardContext(root,{session:'main',ref,action,...extra});
  assert.deepEqual(query('read').document,document);
  assert.throws(()=>query('remember',{messageId:'m1',update:{goal:'越权'}}),{status:403});
  assert.throws(()=>query('remember',{ref:{...ref,session:'main'},messageId:'m1',update:{goal:'换个名字'}}),{status:404});
  assert.equal(query('read').boardContext.goal,'');
  const edited=structuredClone(document);
  edited.marks[0].text='独特的旧位置';
  const draft=board('save',{baseRevision:1,document:edited});
  const token=board('submit',{baseRevision:draft.revision,instruction:'保留南边通道',selectedIds:['mDesk']}).token;
  claimTurn(root,token);
  assert.equal(lookup('独特的旧位置').total,0);
  assert.equal(lookup('保留南边通道').total,0);
  assert.equal(query('history').total,1);
  assert.deepEqual(query('read').document,document);
  const answer={...document,title:'第一次方案'};
  const result=await finishTurn(root,token,answer,{summary:'保留通道',confirmedConstraints:['南侧留空']});
  const next=board('submit',{baseRevision:result.revision,instruction:'撤回临时方案'});
  const turn=claimTurn(root,next.token);
  assert.equal(turn.revision,result.revision);
  await finishTurn(root,next.token,document,{summary:'恢复书房',confirmedConstraints:[]});
  const old=lookup('独特的旧位置').recent[0];
  assert.equal(old.revision,6);
  assert.equal(old.matchedRevision,3);
  assert.equal(lookup('保留南边通道').total,1);
  assert.equal(lookup('第一次方案').total,1);
  assert.throws(()=>query('read'),{status:409});
  assert.equal(query('read',{ref:old}).document.title,'书房');
  const sent=query('version',{revision:old.matchedRevision});
  assert.equal(sent.document.marks[0].text,'独特的旧位置');
  assert.equal(sent.version.instruction,'保留南边通道');
  assert.deepEqual(sent.version.selectedIds,['mDesk']);
  assert.ok(sent.version.createdAt>0);
  assert.deepEqual(sent.version.changes.modified,['mDesk']);
  assert.deepEqual(sent.boardContext.confirmedConstraints,[]);
  const reply=query('version',{revision:4});
  assert.deepEqual(reply.boardContext.confirmedConstraints,['南侧留空']);
  assert.equal(reply.boardContext.lastTurn.submittedRevision,sent.version.revision);
  assert.equal(reply.boardContext.lastTurn.editedRevision,sent.version.editedRevision);
  assert.deepEqual(reply.version.changes.modified,['mDesk']);
  assert.deepEqual(reply.document,answer);
  assert.equal(query('version',{revision:5}).version.instruction,'撤回临时方案');
  assert.equal(query('version',{revision:6}).version.previousRevision,5);
  assert.deepEqual(query('version',{revision:6}).boardContext.confirmedConstraints,[]);
  assert.throws(()=>query('version',{revision:null}),{status:400});
  assert.throws(()=>query('history',{before:-1}),{status:400});
});

test('an upgraded legacy board keeps its true baseline, with no fabricated edits or abandoned attempts',async t=>{
  const {root,id,board,document}=await workspace(t);
  const file=join(root,'state','board-space','boards.sqlite');
  const db=new DatabaseSync(file);
  try {
    db.exec('DROP TABLE board_versions; ALTER TABLE boards DROP COLUMN work; ALTER TABLE boards DROP COLUMN submission; UPDATE boards SET base=44,revision=44');
  } finally {db.close();}
  const ref={source:'space',session:'cedar',id,revision:44};
  const query=(action,extra)=>boardContext(root,{action,session:'main',ref,...extra});
  assert.equal(query('spaceIndex',{query:'书房'}).total,1);
  assert.equal(query('history').firstRevision,44);
  assert.equal(query('history').versions[0].kind,'baseline');
  assert.equal(query('version',{revision:44}).version.createdAt,null);
  assert.throws(()=>query('version',{revision:43}),{status:404});
  const fail=board('submit',{baseRevision:44,instruction:'放弃这次修改'});
  claimTurn(root,fail.token);
  failTurn(root,fail.token);
  const retry=board('submit',{baseRevision:board('status').revision,instruction:'只保留这次'});
  claimTurn(root,retry.token);
  await assert.rejects(finishTurn(root,fail.token,document),{status:409});
  await assert.rejects(finishTurn(root,retry.token,document,{summary:42}),{status:400});
  assert.equal(query('history').total,1);
  await finishTurn(root,retry.token,{...document,title:'新布局'},{summary:'已完成'});
  assert.deepEqual(query('history').versions.map(v=>v.revision),[48,47,44]);
  assert.deepEqual(query('version',{revision:44}).document,document);
  assert.equal(query('version',{revision:47}).version.instruction,'只保留这次');
  assert.equal(query('spaceIndex',{query:'放弃这次修改'}).total,0);
  assert.equal(query('history').versions.at(-1).author,null);
});

test('a storage failure between snapshots publishes neither half and leaves the token retryable',async t=>{
  const {root,id,board,document}=await workspace(t);
  const history=()=>boardContext(root,{session:'cedar',action:'history',ref:{source:'space',id}});
  const {token}=board('submit',{baseRevision:1,instruction:'演练'});
  claimTurn(root,token);
  const db=new DatabaseSync(join(root,'state','board-space','boards.sqlite'));
  try {
    db.exec(`CREATE TRIGGER reject_reply BEFORE INSERT ON board_versions WHEN NEW.kind='reply'
      BEGIN SELECT RAISE(ABORT,'simulated failure'); END`);
    await assert.rejects(finishTurn(root,token,document),/simulated failure/);
    assert.equal(board('status').state,'running');
    assert.equal(history().total,1);
    db.exec('DROP TRIGGER reject_reply');
    await finishTurn(root,token,document);
    assert.deepEqual(history().versions.map(v=>v.kind),['reply','submission','initial']);
  } finally {db.close();}
});

test('timeline cursor and workspace pages reach every match without copying full documents into lists',async t=>{
  const {root,id,board,document}=await workspace(t);
  const ref={source:'space',session:'cedar',id};
  const query=(action,extra)=>boardContext(root,{action,session:'other',ref,...extra});
  for(let i=0;i<10;i++) {
    const pending=board('submit',{baseRevision:board('status').revision,instruction:'测试'.repeat(200)+i});
    claimTurn(root,pending.token);
    await finishTurn(root,pending.token,document,{summary:'处理'+i});
  }
  const part=query('history');
  assert.equal(part.total,21);
  assert.equal(part.versions.length,20);
  assert.equal(part.versions[1].instruction.length,180);
  assert.equal('document' in part.versions[0],false);
  const older=query('history',{before:part.nextBefore});
  assert.equal(older.nextBefore,null);
  assert.deepEqual(older.versions.map(v=>v.revision),[1]);
  assert.equal(query('version',{revision:20}).version.instruction.length,401);
  for(let i=0;i<30;i++) await createWorkspaceBoard(root,'test'+i,doc);
  const first=query('spaceIndex',{query:''});
  const more=query('spaceIndex',{query:'',offset:first.nextOffset});
  assert.equal(first.total,31);
  assert.equal(more.nextOffset,null);
  assert.equal(new Set([...first.recent,...more.recent].map(b=>b.id)).size,31);
});

test('a board corrects just its spoken fragments and retains both versions outside Chat',async t=>{
  const {root,id,board,document}=await workspace(t);
  const instruction='🪑桌字向左，保留 3 cm。\n呃椅字不动';
  const ranges=[[2,6],[instruction.indexOf('呃'),instruction.length]];
  const submit=speechRanges=>board('submit',{baseRevision:board('status').revision,instruction,speechRanges});
  for (const invalid of [[[1,3]],[[2,4],[2,5]],[[2,200]],[[4,4]],[[-1,1]],[[3.1,5]],null,'x'])
    assert.throws(()=>submit(invalid),{status:400});
  const old=submit(ranges);
  const first=claimTurn(root,old.token);
  assert.deepEqual(first.speechFragments,['桌字向左','呃椅字不动']);
  assert.equal(first.document.marks[0].text,'桌子');
  assert.deepEqual(board('read').speechRanges,ranges);
  await assert.rejects(finishTurn(root,old.token,document),{status:409});
  failTurn(root,old.token);
  const {token}=submit(ranges);
  claimTurn(root,token);
  const correct=(parts,key=token)=>correctBoardSpeech(root,key,parts);
  assert.throws(()=>correct(['a','b'],old.token),{status:409});
  for (const invalid of ['string',['a'],['','b'],['a',{}],['a','字'.repeat(8000)]])
    assert.throws(()=>correct(invalid),{status:400});
  const corrected='🪑桌子向左，保留 3 cm。\n椅子不动';
  assert.equal(correct(['桌子向左','椅子不动']),corrected);
  assert.equal(correct(['覆盖','重试']),corrected);
  assert.equal(board('read').instruction,corrected);
  assert.equal(board('status').correctedInstruction,corrected);
  assert.equal(board('read').speechRanges,undefined);
  const query=(action,extra)=>boardContext(root,{session:'cedar',action,ref:{source:'space',id},...extra});
  assert.equal(query('history').total,1);
  assert.equal(query('read').boardContext.lastTurn,undefined);
  const done=await finishTurn(root,token,document);
  const sent=query('version',{revision:done.revision-1});
  assert.equal(sent.version.originalInstruction,instruction);
  assert.equal(sent.version.instruction,corrected);
  assert.equal(query('read').boardContext.lastTurn.instruction,corrected);
  assert.equal(board('read').instruction,'');
  assert.throws(()=>correct(['a','b']),{status:409});
  assert.deepEqual(readdirSync(join(root,'state')),['board-space']);
});

test('typed notes skip correction and a failed board keeps the already corrected draft',async t=>{
  const {root,board,document}=await workspace(t);
  const {token}=board('submit',{baseRevision:1,instruction:'桌字',speechRanges:[[0,2]]});
  claimTurn(root,token);
  correctBoardSpeech(root,token,['桌子']);
  failTurn(root,token);
  const failed=board('read');
  assert.equal(failed.instruction,'桌子');
  assert.equal(failed.speechRanges,undefined);
  const retry=board('submit',{baseRevision:failed.revision,instruction:failed.instruction+'向左',speechRanges:[]});
  const next=claimTurn(root,retry.token);
  assert.equal(next.speechFragments,undefined);
  assert.throws(()=>correctBoardSpeech(root,retry.token,['a']),{status:400});
  await finishTurn(root,retry.token,document);
});
