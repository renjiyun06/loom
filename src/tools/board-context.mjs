// Chat and Boards keep separate identities and lifetimes. Drafts stay local.
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {BoardError,touchChatBoard} from './chat-boards.mjs';
import {chatVersions,hasVersions,spaceVersions} from './board-versions.mjs';
import {readBoardChat} from './board-chat-history.mjs';

const fail=(status,text)=>{throw new BoardError(status,text);};
const validText=value=>typeof value==='string' && value.length<=1000;
const validItems=value=>Array.isArray(value) && value.length<=20 && value.every(validText);
const fields={goal:validText,confirmedConstraints:validItems,pending:validItems,summary:validText};

export function reviseWork(previous,update,origin) {
  const work=JSON.parse(previous) ?? {};
  if (update==null) return work;
  if (typeof update!=='object' || Array.isArray(update) || !Object.keys(update).length ||
      Object.entries(update).some(([key,value])=>!Object.hasOwn(fields,key) || !fields[key](value)))
    fail(400,'画板任务说明无效，请检查目标、要求、待办和进展。');
  // Preserve provenance when a later step only updates the progress summary.
  work.sources ??= {};
  for (const key of Object.keys(update)) work.sources[key]=origin;
  return Object.assign(work,update);
}

export function boardSummary(source,session,id,revision,title,work) {
  const {discussedAt,...fields}=JSON.parse(work) ?? {};
  for (const [key,origin] of Object.entries(fields.sources??{})) {
    if (origin.sourceRevision>revision) {
      delete fields[key];
      delete fields.sources[key];
    }
  }
  return {source,session,id,revision,title,goal:'',confirmedConstraints:[],pending:[],summary:'',
    ...fields};
}

function openStore(directory,source,write,fn) {
  const file=join(directory,'state',source==='space'?'board-space':'chat-boards','boards.sqlite');
  if (!existsSync(file)) return;
  const db=new DatabaseSync(file,{readOnly:!write});
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    const result=fn(db);
    db.exec('COMMIT');
    return result;
  } finally {db.close();}
}

function hasColumn(db,name) {
  return db.prepare('PRAGMA table_info(boards)').all().some(column=>column.name===name);
}
// Read-only lookups must also work before the first edit of an older store.
const archiveColumn=db=>hasColumn(db,'archivedAt')?'archivedAt':'NULL';

// Called inside the caller's write transaction. A conversation sees the published
// revision, whereas the editor sees the current draft revision. Neither changes here.
export function setBoardArchived(db,session,id,archive,{revision,baseRevision}) {
  const published=revision!==undefined, expected=published?revision:baseRevision;
  if (!Number.isSafeInteger(expected) || expected<1) fail(400,'请提供画板版本。');
  const board=db.prepare(`SELECT base,revision,state,${archiveColumn(db)} AS archivedAt
    FROM boards WHERE session=? AND id=?`).get(session,id);
  if (!board) fail(404,'找不到当前会话的画板。');
  if (['queued','running'].includes(board.state)) fail(409,'画板正在处理，请完成后再归档。');
  if (expected!==(published?board.base:board.revision)) fail(409,'画板已经变化，请先核对最新版。');
  if (archive!==(board.archivedAt!=null)) {
    if (!hasColumn(db,'archivedAt')) db.exec('ALTER TABLE boards ADD COLUMN archivedAt INTEGER');
    board.archivedAt=archive?Date.now():null;
    db.prepare('UPDATE boards SET archivedAt=? WHERE session=? AND id=?').run(board.archivedAt,session,id);
  }
  return {source:'space',session,id,revision:expected,archived:archive,archivedAt:board.archivedAt};
}
function hasChatContext(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='board_context'").get());
}

function remember(db,{ref,session,messageId,update}) {
  const {source,id,revision}=ref;
  if (!messageId || !update || !Number.isSafeInteger(revision)) fail(400,'缺少来源消息、版本或说明。');
  let row;
  if (source==='space') {
    if (!hasColumn(db,'work')) db.exec('ALTER TABLE boards ADD COLUMN work TEXT');
    row=db.prepare(`SELECT base AS revision,state,work,${archiveColumn(db)} AS archivedAt
      FROM boards WHERE session=? AND id=?`).get(session,id);
    if (row?.archivedAt!=null) fail(409,'画板已归档，请恢复后再更新说明。');
    if (row && ['queued','running'].includes(row.state)) fail(409,'画板处理中，请完成后再更新说明。');
  } else {
    touchChatBoard(db,session,id,revision);
    row=db.prepare(`SELECT revision,work FROM boards LEFT JOIN board_context USING(chat,id)
      WHERE chat=? AND id=? ORDER BY revision DESC LIMIT 1`).get(session,id);
  }
  if (!row) fail(404,'找不到当前会话的画板。');
  if (row.revision!==revision) fail(409,'画板已经变化，请先核对最新版。');
  const next=reviseWork(row.work,update,{sourceRevision:revision,sourceMessageId:messageId});
  delete next.discussedAt;
  const work=JSON.stringify(next);
  if (source==='space') db.prepare('UPDATE boards SET work=?,updated=? WHERE session=? AND id=?')
    .run(work,Date.now(),session,id);
  else db.prepare('UPDATE board_context SET work=? WHERE chat=? AND id=?').run(work,session,id);
  return {source,id,revision};
}

// Keep recent results small. The exact request and changed object IDs are
// available in the single-board read, never copied into every Chat prompt.
function compact(info) {
  const {lastTurn,sources,...result}=info;
  if (lastTurn) {
    const {revision,instruction,changes}=lastTurn;
    result.lastTurn={revision,instruction:instruction.slice(0,180),added:changes.added.length,
      modified:changes.modified.length,removed:changes.removed.length,spatialChanged:!!changes.spatialChanged};
  }
  result.summary=result.summary.slice(0,240);
  result.goal=result.goal.slice(0,180);
  delete result.confirmedConstraints;
  delete result.pending;
  return result;
}

// A second edit can arrive before the pinned send is acknowledged. Reuse the
// same visibility predicate for search, timeline and explicit version reads.
function visibleChat(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pending_changes'").get()) return '1';
  const shared=hasChatContext(db)?`OR revision<=(SELECT shared FROM board_context c
    WHERE c.chat=boards.chat AND c.id=boards.id)`:'';
  return `(author='assistant' ${shared} OR NOT EXISTS
    (SELECT 1 FROM pending_changes p WHERE p.chat=boards.chat AND p.id=boards.id))`;
}

function spaceIndex(db,session,query,rows,archived) {
  const work=hasColumn(db,'work')?'work':'NULL', archive=archiveColumn(db);
  // Search historical documents only on an explicit workspace lookup. An
  // object might have been renamed or removed since the discussion.
  const history=(!session || archived) && query && hasVersions(db);
  const match=history?`(SELECT max(v.revision) FROM board_versions v WHERE v.id=b.id AND
    (instr(lower(v.document),lower(:q)) OR instr(lower(v.work),lower(:q)) OR instr(lower(v.details),lower(:q))))`:'NULL';
  const sql=`SELECT id,session,base AS revision,updated,${work} AS work,${archive} AS archivedAt,json_extract(document,'$.title') AS title,
    ${query?`CASE WHEN instr(lower(document),lower(:q)) OR instr(lower(${work}),lower(:q))
      THEN base ELSE ${match} END`:'base'} AS matchedRevision
    FROM boards b WHERE ${archive} IS ${archived?'NOT ':''}NULL ${session?'AND session=:session':''} ORDER BY id`;
  const args={};
  if (session) args.session=session;
  if (query) args.q=query;
  for (const row of db.prepare(sql).iterate(args)) {
    if (row.matchedRevision==null) continue;
    const info=compact(boardSummary('space',row.session,row.id,row.revision,row.title,row.work));
    if (row.matchedRevision!==row.revision) info.matchedRevision=row.matchedRevision;
    if (archived) info.archivedAt=row.archivedAt;
    rows.push({info,updated:row.archivedAt ?? JSON.parse(row.work)?.discussedAt ?? row.updated});
  }
}

function chatIndex(db,session,query,rows) {
  const notes=hasChatContext(db);
  const sql=`SELECT b.id,b.revision,${notes?'c.updated,c.work':'0 AS updated,NULL AS work'},
       json_extract(b.doc,'$.title') AS title FROM boards b
       JOIN (SELECT id,max(revision) AS revision FROM boards
         WHERE chat=? AND ${visibleChat(db)} GROUP BY id) h USING(id,revision)
       ${notes?'LEFT JOIN board_context c ON c.chat=b.chat AND c.id=b.id':''}
       WHERE b.chat=? ${query?"AND (instr(lower(b.doc),lower(?)) OR instr(lower(coalesce(work,'')),lower(?)))":''}
       ORDER BY b.rowid DESC`;
  const args=[session,session];
  if (query) args.push(query,query);
  for (const row of db.prepare(sql).iterate(...args))
    rows.push({info:compact(boardSummary('chat',session,row.id,row.revision,row.title,row.work)),
      updated:JSON.parse(row.work)?.discussedAt ?? row.updated ?? 0});
}

function inspectBoard(db,owner,{action,ref,revision,before,session}) {
  const {source,id}=ref;
  const archive=action==='version' || action==='history';
  if (action==='version' && (!Number.isSafeInteger(revision) || revision<1) ||
      action==='history' && before!=null && (!Number.isSafeInteger(before) || before<1))
    fail(400,'画板版本无效。');
  const page=action==='history'?{before}:{revision};
  let row,archivedAt;
  if (source==='space') {
    const fields=archive?"json_extract(document,'$.title') AS title":'document';
    const board=db.prepare(`SELECT id,base,${fields},${hasColumn(db,'work')?'work':'NULL'} AS work,
      ${archiveColumn(db)} AS archivedAt FROM boards
      WHERE session=? AND id=?`).get(owner,id);
    if (!board || (board.archivedAt!=null && owner!==session)) return;
    archivedAt=board.archivedAt;
    if (!archive && ref.revision!=null && ref.revision!==board.base) fail(409,'独立画板已更新，请重新核对版本。');
    row=archive?spaceVersions(db,board,page):board;
  } else {
    const visible=visibleChat(db);
    row=archive?chatVersions(db,owner,id,visible,page):db.prepare(`SELECT doc AS document,revision FROM boards
      WHERE chat=? AND id=? AND (? IS NULL OR revision=?) AND ${visible} ORDER BY revision DESC LIMIT 1`)
      .get(owner,id,ref.revision??null,ref.revision??null);
    if (!row) return;
    if (action!=='history' && hasChatContext(db))
      row.work=db.prepare('SELECT work FROM board_context WHERE chat=? AND id=?').get(owner,id)?.work;
  }
  const visibility=archivedAt==null?{}:{archivedAt};
  if (action==='history') return {source,session:owner,id,...visibility,...row};
  const document=JSON.parse(row.document);
  const number=row.version?.revision ?? row.base ?? row.revision;
  return {document,boardContext:{...boardSummary(source,owner,id,number,document.title,row.work??null),...visibility},
    ...(row.version?{version:row.version}:{})};
}

export function boardContext(directory,request) {
  const {session,action='index',ref,pinned,query='',offset=0}=request;
  if (typeof session!=='string' || !session) fail(400,'画板缺少所属会话。');
  if (action==='turnChat') {
    // A public board reference alone never grants access to its owner's Chat.
    if (typeof request.token!=='string' || typeof request.id!=='string')
      fail(403,'查阅所属对话需要正在处理的画板。');
    const row=openStore(directory,'space',false,db=>db.prepare(`SELECT session,submission FROM boards
      WHERE token=? AND session=? AND id=? AND state='running'`).get(request.token,session,request.id));
    if (!row?.submission) fail(403,'只能在本次画板处理期间查阅所属对话。');
    return readBoardChat(directory,row.session,JSON.parse(row.submission),request);
  }
  const changeArchive=action==='archive' || action==='restore';
  if (changeArchive || ['read','remember','history','version'].includes(action)) {
    const owner=ref?.session??session;
    if (!['chat','space'].includes(ref?.source) || !/^[a-f0-9]{24}$/.test(ref.id) ||
        typeof owner!=='string' || !owner) fail(400,'画板引用无效。');
    // Other sessions share only their independent Boards. Never use a
    // foreign owner to open Chat data or write task notes.
    if (changeArchive && ref.source!=='space') fail(400,'只能归档或恢复独立画板。');
    const write=changeArchive || action==='remember';
    if (owner!==session && (ref.source!=='space' || write))
      fail(403,'跨会话查询仅支持读取「我的画板」中已发布的内容。');
    const result=openStore(directory,ref.source,write,db=>{
      if (changeArchive) return setBoardArchived(db,session,ref.id,action==='archive',{revision:ref.revision});
      return action==='remember'?remember(db,request):inspectBoard(db,owner,request);
    });
    return result ?? fail(404,'找不到指定画板。');
  }
  if (!['index','spaceIndex','archived'].includes(action) || typeof query!=='string' ||
      !Number.isSafeInteger(offset) || offset<0) fail(400,'无效的画板查询。');
  const rows=[],spaceOnly=action!=='index';
  openStore(directory,'space',false,db=>spaceIndex(db,action==='spaceIndex'?null:session,query.trim(),rows,action==='archived'));
  if (!spaceOnly) openStore(directory,'chat',false,db=>chatIndex(db,session,query.trim(),rows));
  rows.sort((a,b)=>b.updated-a.updated);
  const recent=rows.slice(offset,offset+(spaceOnly || query.trim()?30:6)).map(row=>row.info);
  if (spaceOnly) return {recent,total:rows.length,nextOffset:offset+recent.length<rows.length?offset+recent.length:null};
  // References are pinned at send time. Do not substitute a newer revision,
  // even when a second browser already changed the board.
  const refs=pinned?[pinned,...(pinned.alsoSelected??[]),...(pinned.alsoChanged??[])]:[];
  const references=refs.map(({id,revision,selected,selectedIds})=>{
    const info=rows.find(row=>row.info.source==='chat' && row.info.id===id)?.info;
    return {source:'chat',session,id,revision,selected,selectedIds,...(info?.revision===revision?{title:info.title}:{})};
  });
  return {session,current:references[0]??null,references,recent,total:rows.length};
}
