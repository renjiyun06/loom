// Chat and the independent workspace keep separate board identities and document
// lifetimes. Only the last published workspace baseline is visible from Chat.
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {BoardError,touchChatBoard} from './chat-boards.mjs';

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

function hasWork(db) {
  return db.prepare('PRAGMA table_info(boards)').all().some(column=>column.name==='work');
}
function hasChatContext(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='board_context'").get());
}

function remember(db,{ref,session,messageId,update}) {
  const {source,id,revision}=ref;
  if (!messageId || !update || !Number.isSafeInteger(revision)) fail(400,'缺少来源消息、版本或说明。');
  let row;
  if (source==='space') {
    if (!hasWork(db)) db.exec('ALTER TABLE boards ADD COLUMN work TEXT');
    row=db.prepare('SELECT base AS revision,state,work FROM boards WHERE session=? AND id=?').get(session,id);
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

function index(db,source,session,query,rows) {
  const space=source==='space',notes=!space && hasChatContext(db);
  const pending=!space && db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pending_changes'").get();
  // A second edit can arrive before the pinned send is acknowledged. Only
  // that acknowledged revision, or a later assistant version, is shared.
  const sql=space ? `SELECT id,base AS revision,updated,${hasWork(db)?'work':'NULL'} AS work,
      json_extract(document,'$.title') AS title FROM boards WHERE session=?
      ${query?"AND (instr(lower(document),lower(?)) OR instr(lower(coalesce(work,'')),lower(?)))":''}`
    : `SELECT b.id,b.revision,${notes?'c.updated,c.work':'0 AS updated,NULL AS work'},
       json_extract(b.doc,'$.title') AS title FROM boards b
       JOIN (SELECT id,max(revision) AS revision FROM boards
         ${notes?'LEFT JOIN board_context USING(chat,id)':''}
         WHERE chat=? ${pending?`AND (author='assistant' ${notes?'OR revision<=shared':''}
          OR id NOT IN (SELECT id FROM pending_changes WHERE chat=?))`:''}
         GROUP BY id) h USING(id,revision)
       ${notes?'LEFT JOIN board_context c ON c.chat=b.chat AND c.id=b.id':''}
       WHERE b.chat=? ${query?"AND (instr(lower(b.doc),lower(?)) OR instr(lower(coalesce(work,'')),lower(?)))":''}
       ORDER BY b.rowid DESC`;
  const args=space?[session]:pending?[session,session,session]:[session,session];
  if (query) args.push(query,query);
  for (const row of db.prepare(sql).iterate(...args))
    rows.push({info:compact(boardSummary(source,session,row.id,row.revision,row.title,row.work)),
      updated:JSON.parse(row.work)?.discussedAt ?? row.updated ?? 0});
}

export function boardContext(directory,request) {
  const {session,action='index',ref,pinned,query=''}=request;
  if (typeof session!=='string' || !session) fail(400,'画板缺少所属会话。');
  if (action==='read' || action==='remember') {
    if (!['chat','space'].includes(ref?.source) || !/^[a-f0-9]{24}$/.test(ref.id) ||
        (ref.session!=null && ref.session!==session)) fail(400,'画板引用无效。');
    const {source,id,revision}=ref;
    const result=openStore(directory,source,action==='remember',db=>{
      if (action==='remember') return remember(db,request);
      if (source==='space') {
        const row=db.prepare(`SELECT base,document,${hasWork(db)?'work':'NULL'} AS work FROM boards
            WHERE session=? AND id=?`).get(session,id);
        if (!row) return;
        if (revision!=null && revision!==row.base) fail(409,'独立画板已更新，请重新核对版本。');
        const document=JSON.parse(row.document);
        return {document,boardContext:boardSummary(source,session,id,row.base,document.title,row.work)};
      }
      const row=db.prepare(`SELECT doc,revision FROM boards WHERE chat=? AND id=?
         AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1`).get(session,id,revision??null,revision??null);
      if (!row) return;
      const document=JSON.parse(row.doc);
      const work=hasChatContext(db) && db.prepare('SELECT work FROM board_context WHERE chat=? AND id=?').get(session,id)?.work;
      return {document,boardContext:boardSummary(source,session,id,row.revision,document.title,work||null)};
    });
    return result ?? fail(404,'找不到当前会话的画板。');
  }
  if (action!=='index' || typeof query!=='string') fail(400,'无效的画板查询。');
  const rows=[];
  for (const source of ['space','chat']) openStore(directory,source,false,db=>index(db,source,session,query.trim(),rows));
  rows.sort((a,b)=>b.updated-a.updated);
  const recent=rows.slice(0,query.trim()?30:6).map(row=>row.info);
  // References are pinned at send time. Do not substitute a newer revision,
  // even when a second browser already changed the board.
  const refs=pinned?[pinned,...(pinned.alsoSelected??[]),...(pinned.alsoChanged??[])]:[];
  const references=refs.map(({id,revision,selected,selectedIds})=>{
    const info=rows.find(row=>row.info.source==='chat' && row.info.id===id)?.info;
    return {source:'chat',session,id,revision,selected,selectedIds,...(info?.revision===revision?{title:info.title}:{})};
  });
  return {session,current:references[0]??null,references,recent,total:rows.length};
}
