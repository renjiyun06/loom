import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {crc32} from 'node:zlib';
import {boardImageEdge,boardImageLimit} from '../web/board-images.mjs';
import {dialogHTML,dialogTurns,dialogSkin} from '../web/board-region-samples.mjs';
import {root} from './paths.mjs';
import {BoardError,BoardSizeError,changes,checkDocumentLayout,checkRequestedSize,documentOf} from './chat-boards.mjs';
import {boardContext,boardSummary,reviseWork,setBoardArchived} from './board-context.mjs';
import {startBoardHistory,recordBoardTurn} from './board-versions.mjs';

// Editors use just the current baseline and a single replaceable draft.
// Only completed exchanges become visible in the independent board history.
const filename=directory=>join(directory,'state','board-space','boards.sqlite');
const busy=state=>state==='queued' || state==='running';
const fail=(status,message)=>{throw new BoardError(status,message);};

// Immutable files are shared by the draft, undo stack and all revisions of this board.
const imageFile=(directory,id,asset)=>join(directory,'state','board-space','images',id,asset+'.png');
// Accept the browser's non-interlaced, 8-bit RGB/RGBA output. Check the PNG
// chunks before publishing an immutable asset, without inflating it in Node.
function validPNG(png) {
  if (!Buffer.isBuffer(png) || png.length>boardImageLimit || png.length<57 ||
      png.toString('hex',0,16)!=='89504e470d0a1a0a0000000d49484452' ||
      ![png.readUInt32BE(16),png.readUInt32BE(20)].every(n=>n>0 && n<=boardImageEdge) ||
      png[24]!==8 || ![2,6].includes(png[25]) || png[26] || png[27] || png[28]) return false;
  let data=false;
  for (let offset=8;offset+12<=png.length;) {
    const length=png.readUInt32BE(offset),end=offset+8+length;
    if (end+4>png.length || crc32(png.subarray(offset+4,end))!==png.readUInt32BE(end)) return false;
    const type=png.toString('latin1',offset+4,offset+8);
    if (type==='IEND') return data && !length && end+4===png.length;
    if (type==='IDAT' && length) data=true;
    if (type==='IHDR' && offset!==8) return false;
    offset=end+4;
  }
  return false;
}

export function boardImage(directory,session,id,{asset,png}) {
  const status=workspaceBoard(directory,session,id,'status');
  if (status.archivedAt) fail(423,'画板已归档，请恢复后再打开。');
  if (asset!==undefined) {
    if (typeof asset!=='string' || !/^[a-f0-9]{64}$/.test(asset)) fail(404,'找不到画板图片。');
    const file=imageFile(directory,id,asset);
    if (!existsSync(file)) fail(404,'找不到画板图片。');
    return readFileSync(file);
  }
  if (busy(status.state)) fail(409,'正在等待会话交回画板。');
  if (!validPNG(png)) fail(400,'画板图片格式或大小无效。');
  const hash=createHash('sha256').update(png).digest('hex');
  const file=imageFile(directory,id,hash);
  if (!existsSync(file)) {
    mkdirSync(dirname(file),{recursive:true});
    const temporary=file+'.'+randomUUID()+'.tmp';
    writeFileSync(temporary,png,{flag:'wx'});
    renameSync(temporary,file);
  }
  return {asset:hash};
}

function checkImages(directory,id,document) {
  for (const mark of document.marks)
    if (mark.type==='image' && (!id || !existsSync(imageFile(directory,id,mark.asset))))
      fail(400,'请使用已粘贴到这块画板的图片。');
}

// Ranges use the same UTF-16 positions as the textarea. Only these fragments
// are eligible for correction; never ask the model to reproduce typed text.
function voiceFragments(text,ranges) {
  if (!Array.isArray(ranges)) fail(400,'画板语音范围无效。');
  let cursor=0;
  return ranges.map(pair=>{
    if (!Array.isArray(pair) || pair.length!==2 || !pair.every(Number.isSafeInteger) ||
        pair[0]<cursor || pair[1]<=pair[0] || pair[1]>text.length)
      fail(400,'画板语音范围无效。');
    cursor=pair[1];
    const part=text.slice(...pair);
    if (!part.isWellFormed()) fail(400,'画板语音范围截断了文字。');
    return part;
  });
}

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
        work TEXT,submission TEXT,archivedAt INTEGER,zoomLocked INTEGER);
      BEGIN IMMEDIATE`);
    // Upgrade existing boards in place under the same write lock as the first operation.
    const columns=db.prepare('PRAGMA table_info(boards)').all().map(c=>c.name);
    if (!columns.includes('work')) db.exec('ALTER TABLE boards ADD COLUMN work TEXT');
    if (!columns.includes('submission')) db.exec('ALTER TABLE boards ADD COLUMN submission TEXT');
    if (!columns.includes('archivedAt')) db.exec('ALTER TABLE boards ADD COLUMN archivedAt INTEGER');
    // NULL keeps the existing browser preference until the user next toggles the lock.
    if (!columns.includes('zoomLocked')) db.exec('ALTER TABLE boards ADD COLUMN zoomLocked INTEGER');
    const result=operation(db);
    db.exec('COMMIT');
    return result;
  } finally {db.close();}
}

// The owner is chosen at creation. Neither the owning session nor the board ID
// can be changed by a browser edit or by a returned document.
export async function createWorkspaceBoard(directory,session,input,instruction) {
  if (typeof session!=='string' || !/^[A-Za-z0-9_][\w.-]{0,127}$/.test(session))
    fail(400,'画板需要所属会话。');
  const document=documentOf(input,true,{standalone:true});
  checkRequestedSize(document,instruction);
  checkImages(directory,null,document);
  await checkDocumentLayout(document);
  const id=randomBytes(12).toString('hex');
  return transaction(directory,db=>{
    const now=Date.now(),snapshot=JSON.stringify(document);
    db.prepare('INSERT INTO boards(id,session,document,updated,zoomLocked) VALUES(?,?,?,?,1)')
      .run(id,session,snapshot,now);
    startBoardHistory(db,{id,base:1,document:snapshot},now);
    return {id,session,title:document.title,revision:1};
  });
}

export function listBoards(directory,archived=false) {
  if (!existsSync(filename(directory))) return [];
  return transaction(directory,db=>db.prepare(`SELECT id,session,revision,state,
    ${archived?'archivedAt,':''}
    json_extract(coalesce(draft,document),'$.title') AS title, draft IS NOT NULL AS draft
    FROM boards WHERE archivedAt IS ${archived?'NOT ':''}NULL
    ORDER BY ${archived?'archivedAt':'updated'} DESC,rowid DESC`).all().map(row=>({...row,draft:Boolean(row.draft)})));
}

export function workspaceBoard(directory,session,id,operation,input={},recording=null) {
  if (!/^[a-f0-9]{24}$/.test(id) || !existsSync(filename(directory))) fail(404,'找不到画板。');
  return transaction(directory,db=>{
    if (operation==='archive' || operation==='restore')
      return setBoardArchived(db,session,id,operation==='archive',{baseRevision:input.baseRevision});
    const lookup=db.prepare(`SELECT id,session,revision,state,archivedAt,zoomLocked,draft IS NOT NULL AS draft,
      json_extract(submission,'$.correctedInstruction') AS correctedInstruction,
      json_extract(submission,'$.revision')+1 AS instructionRevision
      FROM boards WHERE id=? AND session=?`);
    const status=()=>{
      const row=lookup.get(id,session);
      if (!row) fail(404,'找不到画板。');
      if (row.zoomLocked!==null) row.zoomLocked=Boolean(row.zoomLocked);
      const {correctedInstruction,instructionRevision,archivedAt,...fields}=row;
      if (archivedAt!=null) {
        if (operation==='status') return {...fields,archivedAt,draft:Boolean(row.draft)};
        fail(423,'画板已归档，请恢复后再编辑。');
      }
      return {...fields,draft:Boolean(row.draft),...(correctedInstruction?{correctedInstruction,instructionRevision}:{})};
    };
    const current=status();
    if (operation==='zoom-lock') {
      if (typeof input?.zoomLocked!=='boolean' || Object.keys(input).length!==1)
        fail(400,'画板缩放锁状态无效。');
      // A view preference is independent of content, including during a running turn.
      db.prepare('UPDATE boards SET zoomLocked=? WHERE id=? AND session=?').run(Number(input.zoomLocked),id,session);
      return {zoomLocked:input.zoomLocked};
    }
    const read=()=>JSON.parse(db.prepare('SELECT coalesce(draft,document) AS doc FROM boards WHERE id=?').get(id).doc);
    if (operation==='status') return current;
    if (operation==='read') {
      const submission=JSON.parse(db.prepare('SELECT submission FROM boards WHERE id=?').get(id).submission);
      return {...current,document:read(),instruction:submission?.correctedInstruction ?? submission?.instruction ?? '',
        ...(submission?.dialogId?{dialogId:submission.dialogId}:{}),
        ...(submission?.dictationId && current.state==='failed'?{recordingFailed:true}:{}),
        ...(submission?.speechRanges && !submission.correctedInstruction?{speechRanges:submission.speechRanges}:{}),
        instructionRevision:submission?submission.revision+1:null};
    }
    if (busy(current.state)) fail(409,'正在等待会话交回画板。');
    if (current.revision!==input.baseRevision) fail(409,'画板已经变化，请先载入最新版。');
    if (operation==='save') {
      const document=documentOf(input.document,false,{standalone:true});
      checkImages(directory,id,document);
      const draft=JSON.stringify(document);
      db.prepare(`UPDATE boards SET draft=nullif(?,document),revision=revision+1,updated=?,state='idle',
        work=json_insert(coalesce(work,'{}'),'$.discussedAt',updated) WHERE id=?`)
        .run(draft,Date.now(),id);
      return status();
    }
    const voice=operation==='prepareVoice' || recording!=null;
    if (operation!=='submit' && operation!=='prepareVoice') fail(400,'未知画板操作。');
    if (voice && ('instruction' in input || 'speechRanges' in input)) fail(400,'录音不能与已有说明一起提交。');
    const {selectedIds=[],instruction='',speechRanges=[]}=input;
    if (Object.keys(input).some(key=>!['baseRevision','selectedIds','instruction','speechRanges'].includes(key)) ||
        !Array.isArray(selectedIds) || selectedIds.length>1250) fail(400,'画板提交内容无效。');
    if (typeof instruction!=='string' || instruction.length>8000) fail(400,'画板说明最多 8000 字。');
    voiceFragments(instruction.trim(),speechRanges);
    if (!voice && !current.draft && !selectedIds.length && !instruction.trim()) fail(400,'请先修改画板、选中对象或录音。');
    const doc=read();
    const ids=new Set([...doc.marks,...doc.geometry.nodes].map(n=>n.id));
    if (!selectedIds.every(key=>ids.has(key))) fail(409,'所选对象已经变化，请重新选择。');
    // Validate before importing audio, and recheck under the write lock after import.
    if (operation==='prepareVoice') return {submittedAt:Date.now()};
    if (recording && !/^[a-f0-9-]{36}$/.test(recording.audioId)) fail(400,'画板录音未能提交。');
    const token=randomUUID();
    const {work,base}=db.prepare('SELECT work,base FROM boards WHERE id=?').get(id);
    const submission={instruction:instruction.trim(),revision:current.revision,submittedAt:recording?.submittedAt??Date.now(),
      ...(recording?{dictationId:recording.audioId}:{}),
      ...(speechRanges.length?{speechRanges}:{}),
      boardContext:boardSummary('space',session,id,base,doc.title,work)};
    const dialog=dialogFor(doc,selectedIds,submission);
    if (dialog) submission.dialogId=dialog.id;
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

// Typed input with one selected native dialog is addressed to that dialog.
// Clicking the regular submit button or dictating an edit stays a board turn.
function dialogFor(document,selected,submission) {
  if (!submission?.instruction || submission.dictationId || submission.speechRanges ||
      submission.correctedInstruction || selected?.length!==1) return null;
  const id=selected[0], turns=dialogTurns(document.marks.find(m=>m.id===id)?.region);
  return turns && {id,turns};
}

export function claimTurn(directory,token) {
  return transaction(directory,db=>{
    const row=db.prepare("SELECT * FROM boards WHERE token=? AND state='queued'").get(token);
    if (!row) return null;
    const previous=JSON.parse(row.document);
    const document=JSON.parse(row.draft ?? row.document);
    // Only the owning worker receives paths, never the draft, browser or history.
    const images=document.marks.filter(m=>m.type==='image');
    const imageFiles=Object.fromEntries(images.map(m=>[m.asset,imageFile(directory,row.id,m.asset)]));
    db.prepare("UPDATE boards SET state='running' WHERE token=?").run(token);
    const submission=JSON.parse(row.submission) ?? {instruction:'',revision:row.revision-1,
      boardContext:boardSummary('space',row.session,row.id,row.base,document.title,row.work)};
    const selectedIds=JSON.parse(row.selected),dialog=dialogFor(document,selectedIds,submission);
    if (submission.speechRanges) {
      submission.speechFragments=voiceFragments(submission.instruction,submission.speechRanges);
      delete submission.speechRanges;
    }
    return {session:row.session,id:row.id,title:document.title,...submission,previousRevision:row.base,previous,document,
      ...(images.length?{imageFiles}:{}),userChanges:changes(previous,document),selectedIds,...(dialog?{dialog}:{})};
  });
}

// Only the worker that claimed this turn can supply the background transcript.
// Persist it before asking the model so a retry can reuse it without another upload.
export function attachBoardSpeech(directory,token,text) {
  return transaction(directory,db=>{
    const row=db.prepare("SELECT submission FROM boards WHERE token=? AND state='running'").get(token);
    const submission=row && JSON.parse(row.submission);
    if (!submission?.dictationId) fail(409,'本轮画板没有待转写的录音。');
    if (typeof text!=='string' || !text.trim() || text.trim().length>8000)
      fail(400,'画板语音说明应为 1 至 8000 字。');
    const instruction=text.trim().replace(/\r\n?/g,'\n');
    delete submission.dictationId;
    submission.instruction=instruction;
    submission.speechRanges=[[0,instruction.length]];
    db.prepare('UPDATE boards SET submission=? WHERE token=?').run(JSON.stringify(submission),token);
    return {instruction,speechFragments:[instruction]};
  });
}

// Publish once for the exact running turn. Re-reading the receipt after a
// lost response must return the same instruction, even across GT restarts.
export function correctBoardSpeech(directory,token,corrections) {
  return transaction(directory,db=>{
    const row=db.prepare("SELECT submission FROM boards WHERE token=? AND state='running'").get(token);
    if (!row) fail(409,'本轮画板处理已结束。');
    const submission=JSON.parse(row.submission);
    if (!submission?.speechRanges?.length) fail(400,'本次画板没有可纠正的语音。');
    if (submission.correctedInstruction) return submission.correctedInstruction;
    if (!Array.isArray(corrections) || corrections.length!==submission.speechRanges.length)
      fail(400,'请按顺序交回所有语音片段。');
    const {instruction,speechRanges}=submission;
    let cursor=0,corrected='';
    for (const [i,[start,end]] of speechRanges.entries()) {
      const part=corrections[i];
      if (typeof part!=='string' || !part.isWellFormed() || (!part.trim() && instruction.slice(start,end).trim()))
        fail(400,'请保留有效的语音内容。');
      corrected+=instruction.slice(cursor,start)+part;
      cursor=end;
    }
    corrected+=instruction.slice(cursor);
    if (!corrected.trim() || corrected.length>8000) fail(400,'纠正后的画板说明应为 1 至 8000 字。');
    submission.correctedInstruction=corrected;
    db.prepare('UPDATE boards SET submission=? WHERE token=?').run(JSON.stringify(submission),token);
    return corrected;
  });
}

export async function finishTurn(directory,token,answer,workUpdate,archive=false,dialogReply=null) {
  if (typeof archive!=='boolean') fail(400,'画板归档选项无效。');
  const document=documentOf(answer,false,{standalone:true});
  await checkDocumentLayout(document);
  // Verify the exact claim again after asynchronous validation. Replacing the
  // baseline and releasing the draft must succeed together.
  return transaction(directory,db=>{
    const before=db.prepare("SELECT * FROM boards WHERE token=? AND state='running'").get(token);
    if (!before) fail(409,'这次处理已结束，画板未被覆盖。');
    checkImages(directory,before.id,document);
    const submission=JSON.parse(before.submission);
    if (submission?.dictationId || (submission?.speechRanges?.length && !submission.correctedInstruction))
      fail(409,'画板语音说明尚未纠正。');
    const submitted=JSON.parse(before.draft ?? before.document);
    const instruction=submission?.correctedInstruction ?? submission?.instruction ?? '';
    const selectedIds=JSON.parse(before.selected);
    checkRequestedSize(document,instruction,submitted,selectedIds);
    const dialog=dialogFor(submitted,selectedIds,submission);
    if (dialog) {
      if (typeof dialogReply!=='string' || !dialogReply.trim() || dialogReply.length>12000 || !dialogReply.isWellFormed())
        fail(400,'请为画板对话提供 1 至 12000 字的文字回复。');
      const mark=document.marks.find(m=>m.id===dialog.id);
      if (!dialogTurns(mark?.region)) fail(400,'请保留本轮对话的画板区域。');
      // Take both the question and prior turns from the claimed revision.
      // Complete older exchanges remain available in the board history.
      const turns=[...dialog.turns.slice(-31),[instruction,dialogReply.trim()]];
      const skin=dialogSkin(submitted.marks.find(m=>m.id===dialog.id).region);
      while (turns.length>1 && dialogHTML(turns,skin).length>128000) turns.shift();
      mark.region.html=dialogHTML(turns,skin);
      if (mark.region.html.length>128000 || Buffer.byteLength(JSON.stringify(document))>800000)
        fail(400,'画板对话超出容量。');
    } else if (dialogReply!=null) fail(400,'本轮没有正在对话的画板区域。');
    const work=reviseWork(before.work,workUpdate,{sourceRevision:before.revision+1,sourceTurnId:token});
    delete work.discussedAt;
    work.lastTurn={revision:before.revision+1,submittedRevision:before.revision,
      editedRevision:submission?.revision??before.revision-1,instruction,selectedIds,
      userChanges:changes(JSON.parse(before.document),submitted),changes:changes(submitted,document)};
    const now=Date.now(),snapshot=JSON.stringify(document),notes=JSON.stringify(work);
    recordBoardTurn(db,before,submission,work.lastTurn,snapshot,notes,now);
    const row=db.prepare(`UPDATE boards SET document=?,work=?,submission=NULL,draft=NULL,token=NULL,selected=NULL,
      state='idle',base=revision+1,revision=revision+1,updated=?,archivedAt=?
      WHERE token=? AND state='running' RETURNING id,revision`).get(snapshot,notes,now,archive?now:null,token);
    if (!row) fail(409,'这次处理已结束，画板未被覆盖。');
    return row;
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const request=JSON.parse(readFileSync(0,'utf8'));
    const {operation,token,session,document,workUpdate}=request;
    if (operation==='create') console.log(JSON.stringify(await createWorkspaceBoard(root,session,document,request.instruction)));
    else if (operation==='claim') console.log(JSON.stringify(claimTurn(root,token)));
    else if (operation==='transcribe') console.log(JSON.stringify(attachBoardSpeech(root,token,request.text)));
    else if (operation==='correct') console.log(JSON.stringify({instruction:correctBoardSpeech(root,token,request.corrections)}));
    else if (operation==='finish') {
      try { console.log(JSON.stringify(await finishTurn(root,token,document,workUpdate,request.archive,request.dialogReply))); }
      catch (error) {
        if (!(error instanceof BoardSizeError) || !request.allowCorrection) throw error;
        console.log(JSON.stringify({sizeError:error.message}));
      }
    }
    else if (operation==='context') console.log(JSON.stringify(boardContext(root,request)));
    else if (operation==='fail') console.log(JSON.stringify(failTurn(root,token)));
    else fail(400,'不支持的画板请求。');
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
