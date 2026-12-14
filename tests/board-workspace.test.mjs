import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync,readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {boardOperation,pendingBoardChanges} from '../src/tools/chat-boards.mjs';
import {createWorkspaceBoard,workspaceBoard,listBoards,claimTurn,finishTurn,failTurn,pendingTurns} from '../src/tools/board-workspace.mjs';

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

test('only edits or selections can trigger a turn and selections belong to this draft',async t=>{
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

test('each answer replaces the baseline in place, without chat storage or a turn history',async t=>{
  const {root,board,document}=await workspace(t);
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
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name),['boards']);
    const rows=db.prepare('SELECT document,draft,selected,token FROM boards').all();
    assert.equal(rows.length,1);
    assert.deepEqual({...rows[0],document:JSON.parse(rows[0].document)},{document:answer,draft:null,selected:null,token:null});
  } finally {db.close();}
});
