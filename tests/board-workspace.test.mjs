import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {boardOperation,pendingBoardChanges} from '../src/tools/chat-boards.mjs';
import {workspaceBoard,listBoards,claimTurn,finishTurn,failTurn,pendingTurns} from '../src/tools/board-workspace.mjs';

function workspace(t) {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'loom-board-'));
  t.after(()=>tmp.remove());
  const {path:root}=tmp;
  const doc={title:'书房',marks:[{id:'mDesk',type:'text',x:1,y:2,text:'桌子'},{id:'mOld',type:'text',x:2,y:2,text:'椅子'}]};
  const create=chat=>boardOperation(root,chat,{operation:'create',message:'first',key:'sample',document:doc});
  const {id,document}=create('cedar');
  const board=(op,input)=>workspaceBoard(root,'cedar',id,op,input);
  const chat=()=>boardOperation(root,'cedar',{operation:'read',id});
  return {root,id,document,create,board,chat};
}

test('overview respects registered sources; drafts and selections stay out of chat until the result', async t=>{
  const {root,id,document,create,board,chat}=workspace(t);
  create('main');create('private');
  assert.deepEqual(listBoards(root,['main','cedar']).map(r=>r.chat),['main','cedar']);
  assert.throws(()=>workspaceBoard(root,'main',id,'read'),{status:404});
  const next=structuredClone(document);
  next.marks[0].x=5;
  next.marks[1]={id:'mNote',type:'text',x:1,y:2,text:'桌子能挪开吗？'};
  const saved=board('save',{baseRevision:1,document:next});
  assert.ok(saved.draft);
  assert.equal(board('read').document.marks[0].x,5);
  assert.deepEqual(chat().document,document);
  assert.deepEqual(pendingBoardChanges(root,'cedar'),[]);
  assert.throws(()=>board('save',{baseRevision:1,document}),{status:409});
  const input={baseRevision:saved.revision,question:'看看这里',selectedIds:['mDesk']};
  assert.throws(()=>board('submit',{...input,selectedIds:['mOld']}),{status:409});
  const {token}=board('submit',input);
  assert.throws(()=>board('submit',input),{status:409});
  assert.equal(pendingTurns(root)[0].token,token);
  const turn=claimTurn(root,token);
  assert.equal(turn.chat,'cedar');
  assert.deepEqual(turn.selectedIds,['mDesk']);
  assert.equal(turn.question,input.question);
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
  assert.deepEqual(chat().document,turn.document);
  assert.deepEqual(pendingTurns(root),[]);
  assert.deepEqual(pendingBoardChanges(root,'cedar'),[]);
  await assert.rejects(finishTurn(root,token,document),{status:409});
  assert.throws(()=>board('submit',input),{status:409});
});

test('a question without edits can be retried; late answers cannot replace newer work',async t=>{
  const {root,board,document,id,chat}=workspace(t);
  assert.throws(()=>board('submit',{baseRevision:1}),{status:400});
  const {token}=board('submit',{baseRevision:1,question:'能再解释一下吗？'});
  assert.deepEqual(claimTurn(root,token).userChanges,{added:[],modified:[],removed:[]});
  assert.equal(failTurn(root,token,true),false);
  await assert.rejects(finishTurn(root,token,{title:'',marks:[]}),{status:400});
  assert.equal(failTurn(root,token),true);
  assert.equal(board('read').question,'能再解释一下吗？');
  const draft=board('save',{baseRevision:board('status').revision,document:{...document,title:'新布局'}});
  const retry=board('submit',{baseRevision:draft.revision});
  assert.notEqual(retry.token,token);
  const current=claimTurn(root,retry.token);
  await assert.rejects(finishTurn(root,token,document),{status:409});
  boardOperation(root,'cedar',{operation:'save',id,baseRevision:1,document:{...document,title:'另一端的修改'}});
  await assert.rejects(finishTurn(root,retry.token,current.document),{status:409});
  failTurn(root,retry.token);
  assert.equal(board('read').stale,true);
  assert.equal(chat().document.title,'另一端的修改');
  assert.equal(board('read').document.title,'新布局');
  board('discard',{baseRevision:board('status').revision});
  assert.equal(board('read').document.title,'另一端的修改');
});

test('each successful answer is the next baseline, even after an intervening chat edit',async t=>{
  const {root,id,board,document}=workspace(t);
  const user={...document,marks:document.marks.slice(0,1)};
  boardOperation(root,'cedar',{operation:'save',id,baseRevision:1,document:user},'user');
  const turn=board('submit',{baseRevision:2,question:'重新排布'});
  const r=claimTurn(root,turn.token);
  assert.deepEqual(r.previous,document);
  assert.deepEqual(r.userChanges.removed,['mOld']);
  await finishTurn(root,turn.token,{...r.document,title:'新书房'});
  const followup=board('submit',{baseRevision:board('status').revision,question:'换个想法'});
  const n=claimTurn(root,followup.token);
  assert.equal(n.previous.title,'新书房');
  assert.deepEqual(n.previous,n.document);
});
