import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './paths.mjs';
import {BoardError,changes,checkDocumentLayout,documentOf} from './chat-boards.mjs';
import {boardContext,boardSummary,reviseWork} from './board-context.mjs';
import {startBoardHistory,recordBoardTurn} from './board-versions.mjs';

// Editors use just the current baseline and a single replaceable draft.
// Only completed exchanges become visible in the independent board history.
const filename=directory=>join(directory,'state','board-space','boards.sqlite');
const busy=state=>state==='queued' || state==='running';
const fail=(status,message)=>{throw new BoardError(status,message);};

function transaction(directory,operation) {
  const file=filename(directory);
  mkdirSync(dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS boards(
        id TEXT PRIMARY KEY,session TEXT NOT NULL,document TEXT NOT NULL,draft TEXT,
        base INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 1,updated INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'idle',token TEXT UNIQUE,selected TEXT,
        work TEXT,submission TEXT);
      BEGIN IMMEDIATE`);
    // Upgrade existing boards in place under the same write lock as the first operation.
    const columns=db.prepare('PRAGMA table_info(boards)').all().map(c=>c.name);
    if (!columns.includes('work')) db.exec('ALTER TABLE boards ADD COLUMN work TEXT');
    if (!columns.includes('submission')) db.exec('ALTER TABLE boards ADD COLUMN submission TEXT');
    const result=operation(db);
    db.exec('COMMIT');
    return result;
  } finally {db.close();}
}

// Only Loom can create a board. Neither the owning session nor the board ID
// can be changed by a browser edit or by a returned document.
export async function createWorkspaceBoard(directory,session,input) {
  if (typeof session!=='string' || !/^[A-Za-z0-9_][\w.-]{0,127}$/.test(session))
    fail(400,'画板需要所属会话。');
  const document=documentOf(input,true);
  await checkDocumentLayout(document);
  const id=randomBytes(12).toString('hex');
  return transaction(directory,db=>{
    const now=Date.now(),snapshot=JSON.stringify(document);
    db.prepare('INSERT INTO boards(id,session,document,updated) VALUES(?,?,?,?)')
      .run(id,session,snapshot,now);
    startBoardHistory(db,{id,base:1,document:snapshot},now);
    return {id,session,title:document.title,revision:1};
  });
}

export function listBoards(directory) {
  if (!existsSync(filename(directory))) return [];
  return transaction(directory,db=>db.prepare(`SELECT id,session,revision,state,
    json_extract(coalesce(draft,document),'$.title') AS title, draft IS NOT NULL AS draft
    FROM boards ORDER BY updated DESC,rowid DESC`).all().map(row=>({...row,draft:Boolean(row.draft)})));
}

export function workspaceBoard(directory,session,id,operation,input={}) {
  if (!/^[a-f0-9]{24}$/.test(id) || !existsSync(filename(directory))) fail(404,'找不到画板。');
  return transaction(directory,db=>{
    const lookup=db.prepare(`SELECT id,session,revision,state,draft IS NOT NULL AS draft
      FROM boards WHERE id=? AND session=?`);
    const status=()=>{
      const row=lookup.get(id,session);
      if (!row) fail(404,'找不到画板。');
      return {...row,draft:Boolean(row.draft)};
    };
    const current=status();
    const read=()=>JSON.parse(db.prepare('SELECT coalesce(draft,document) AS doc FROM boards WHERE id=?').get(id).doc);
    if (operation==='status') return current;
    if (operation==='read') {
      const submission=JSON.parse(db.prepare('SELECT submission FROM boards WHERE id=?').get(id).submission);
      return {...current,document:read(),instruction:submission?.instruction ?? '',
        instructionRevision:submission?submission.revision+1:null};
    }
    if (busy(current.state)) fail(409,'正在等待会话交回画板。');
    if (current.revision!==input.baseRevision) fail(409,'画板已经变化，请先载入最新版。');
    if (operation==='save') {
      const draft=JSON.stringify(documentOf(input.document,false));
      db.prepare(`UPDATE boards SET draft=nullif(?,document),revision=revision+1,updated=?,state='idle',
        work=json_insert(coalesce(work,'{}'),'$.discussedAt',updated) WHERE id=?`)
        .run(draft,Date.now(),id);
      return status();
    }
    if (operation!=='submit') fail(400,'未知画板操作。');
    const {selectedIds=[],instruction=''}=input;
    if (Object.keys(input).some(key=>!['baseRevision','selectedIds','instruction'].includes(key)) ||
        !Array.isArray(selectedIds) || selectedIds.length>1250) fail(400,'画板提交内容无效。');
    if (typeof instruction!=='string' || instruction.length>8000) fail(400,'画板说明最多 8000 字。');
    if (!current.draft && !selectedIds.length && !instruction.trim()) fail(400,'请先修改画板、选中对象或补充说明。');
    const doc=read();
    const ids=new Set([...doc.marks,...doc.geometry.nodes].map(n=>n.id));
    if (!selectedIds.every(key=>ids.has(key))) fail(409,'所选对象已经变化，请重新选择。');
    const token=randomUUID();
    const {work,base}=db.prepare('SELECT work,base FROM boards WHERE id=?').get(id);
    const submission={instruction:instruction.trim(),revision:current.revision,submittedAt:Date.now(),
      boardContext:boardSummary('space',session,id,base,doc.title,work)};
    db.prepare(`UPDATE boards SET token=?,selected=?,submission=?,state='queued',revision=revision+1 WHERE id=?`)
      .run(token,JSON.stringify([...new Set(selectedIds)]),JSON.stringify(submission),id);
    return {...status(),token};
  });
}

export function pendingTurns(directory) {
  if (!existsSync(filename(directory))) return [];
  return transaction(directory,db=>db.prepare("SELECT token FROM boards WHERE state IN ('queued','running')").all());
}

export function failTurn(directory,token,queuedOnly=false) {
  return transaction(directory,db=>db.prepare(`UPDATE boards SET state='failed',token=NULL,selected=NULL,revision=revision+1
    WHERE token=? AND (state='queued' OR (state='running' AND ?))`).run(token,Number(!queuedOnly)).changes>0);
}

export function claimTurn(directory,token) {
  return transaction(directory,db=>{
    const row=db.prepare("SELECT * FROM boards WHERE token=? AND state='queued'").get(token);
    if (!row) return null;
    const previous=JSON.parse(row.document);
    const document=JSON.parse(row.draft ?? row.document);
    db.prepare("UPDATE boards SET state='running' WHERE token=?").run(token);
    const submission=JSON.parse(row.submission) ?? {instruction:'',revision:row.revision-1,
      boardContext:boardSummary('space',row.session,row.id,row.base,document.title,row.work)};
    return {session:row.session,id:row.id,title:document.title,...submission,previousRevision:row.base,previous,document,
      userChanges:changes(previous,document),selectedIds:JSON.parse(row.selected)};
  });
}

export async function finishTurn(directory,token,answer,workUpdate) {
  const document=documentOf(answer,false);
  await checkDocumentLayout(document);
  // Verify the exact claim again after asynchronous validation. Replacing the
  // baseline and releasing the draft must succeed together.
  return transaction(directory,db=>{
    const before=db.prepare("SELECT * FROM boards WHERE token=? AND state='running'").get(token);
    if (!before) fail(409,'这次处理已结束，画板未被覆盖。');
    const submission=JSON.parse(before.submission);
    const work=reviseWork(before.work,workUpdate,{sourceRevision:before.revision+1,sourceTurnId:token});
    delete work.discussedAt;
    const submitted=JSON.parse(before.draft ?? before.document);
    work.lastTurn={revision:before.revision+1,submittedRevision:before.revision,
      editedRevision:submission?.revision??before.revision-1,
      instruction:submission?.instruction ?? '',selectedIds:JSON.parse(before.selected),
      userChanges:changes(JSON.parse(before.document),submitted),changes:changes(submitted,document)};
    const now=Date.now(),snapshot=JSON.stringify(document),notes=JSON.stringify(work);
    recordBoardTurn(db,before,submission,work.lastTurn,snapshot,notes,now);
    const row=db.prepare(`UPDATE boards SET document=?,work=?,submission=NULL,draft=NULL,token=NULL,selected=NULL,
      state='idle',base=revision+1,revision=revision+1,updated=?
      WHERE token=? AND state='running' RETURNING id,revision`).get(snapshot,notes,now,token);
    if (!row) fail(409,'这次处理已结束，画板未被覆盖。');
    return row;
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const request=JSON.parse(readFileSync(0,'utf8'));
    const {operation,token,session,document,workUpdate}=request;
    if (operation==='create') console.log(JSON.stringify(await createWorkspaceBoard(root,session,document)));
    else if (operation==='claim') console.log(JSON.stringify(claimTurn(root,token)));
    else if (operation==='finish') console.log(JSON.stringify(await finishTurn(root,token,document,workUpdate)));
    else if (operation==='context') console.log(JSON.stringify(boardContext(root,request)));
    else if (operation==='fail') console.log(JSON.stringify(failTurn(root,token)));
    else fail(400,'不支持的画板请求。');
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
