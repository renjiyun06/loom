import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './paths.mjs';
import {BoardError, boardOperation, changes, checkedBoardOperation, documentOf} from './chat-boards.mjs';

// The board owner is the chat that created it. Layout belongs to the viewer.
// A draft is one replaceable snapshot, not an edit log or a chat attachment.
const filename = directory => join(directory,'state','chat-boards','boards.sqlite');
const busy = state => state === 'queued' || state === 'running';
const fail = (status, message) => { throw new BoardError(status, message); };

function transaction(directory, operation) {
  const db = new DatabaseSync(filename(directory));
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS board_workspace(
        chat TEXT NOT NULL,id TEXT NOT NULL,base INTEGER NOT NULL,writes INTEGER NOT NULL DEFAULT 0,
        draft TEXT,token TEXT UNIQUE,request TEXT,state TEXT NOT NULL DEFAULT 'idle',PRIMARY KEY(chat,id));
      BEGIN IMMEDIATE`);
    const result = operation(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

export function listBoards(directory, chats) {
  if (!existsSync(filename(directory))) return [];
  return transaction(directory, db => {
    const rows = db.prepare(`SELECT b.chat,b.id,b.revision+coalesce(w.writes,0) AS revision,
      json_extract(coalesce(w.draft,b.doc),'$.title') AS title, w.draft IS NOT NULL AS draft,
      coalesce(w.state,'idle') AS state
      FROM (SELECT chat,id,max(revision) AS last FROM boards GROUP BY chat,id) h
      JOIN boards b ON b.chat=h.chat AND b.id=h.id AND b.revision=h.last
      LEFT JOIN board_workspace w ON w.chat=b.chat AND w.id=b.id
      ORDER BY b.rowid DESC`).all();
    return rows.filter(row=>chats.includes(row.chat)).map(row=>({...row,draft:Boolean(row.draft)}));
  });
}

function details(head, work) {
  return {
    id:head.id, revision:head.revision + (work?.writes ?? 0),
    state:work?.state ?? 'idle', draft:!!work?.draft,
    stale:!!work?.draft && work.base !== head.revision,
    ...((work?.state==='failed') && {question:JSON.parse(work.request).question}),
  };
}

export function workspaceBoard(directory, chat, id, operation, input={}) {
  if (!/^[a-f0-9]{24}$/.test(id) || !existsSync(filename(directory))) fail(404,'找不到画板。');
  const current = operation==='read' && boardOperation(directory,chat,{operation:'read',id},'user');
  const draft = operation==='save' && JSON.stringify(documentOf(input.document,false));
  return transaction(directory,db=>{
    const head = db.prepare('SELECT id,revision FROM boards WHERE chat=? AND id=? ORDER BY revision DESC LIMIT 1').get(chat,id);
    if (!head) fail(404,'找不到画板。');
    const work = db.prepare('SELECT * FROM board_workspace WHERE chat=? AND id=?');
    const row = work.get(chat,id);
    const status = details(head,row);
    if (operation==='status') return status;
    if (operation==='read') {
      if (current.revision!==head.revision) fail(409,'画板刚刚更新，请重试。');
      return {...status,document:row?.draft ? JSON.parse(row.draft) : current.document,replayId:current.replayId};
    }
    if (busy(status.state)) fail(409,'这块画板已经提交，请等待会话交回。');
    if (status.revision!==input.baseRevision) fail(409,'画板已经变化，请先载入最新版。');
    if (operation==='discard') {
      db.prepare(`UPDATE board_workspace SET draft=NULL,request=NULL,state='idle',base=?,writes=writes+1 WHERE chat=? AND id=?`)
        .run(head.revision,chat,id);
      return details(head,work.get(chat,id));
    }
    if (status.stale) fail(409,'原画板已更新，草稿仍保留在这里。');
    db.prepare('INSERT OR IGNORE INTO board_workspace(chat,id,base) VALUES(?,?,?)').run(chat,id,head.revision);
    if (operation==='save') {
      db.prepare(`UPDATE board_workspace SET base=?,draft=?,writes=writes+1 WHERE chat=? AND id=?`)
        .run(head.revision,draft,chat,id);
      return details(head,work.get(chat,id));
    }
    if (operation!=='submit') fail(400,'未知画板操作。');
    const {question='',selectedIds=[]} = input;
    if (typeof question!=='string' || question.length>4000 || !Array.isArray(selectedIds) ||
        selectedIds.length>1250) fail(400,'画板问题或选择无效。');
    const doc = JSON.parse(row?.draft ?? db.prepare('SELECT doc FROM boards WHERE chat=? AND id=? AND revision=?')
      .get(chat,id,head.revision).doc);
    const ids = new Set([...doc.marks,...doc.geometry.nodes].map(n=>n.id));
    if (!selectedIds.every(key=>ids.has(key))) fail(409,'所选对象已经变化，请重新选择。');
    if (!row?.draft && !question.trim() && !selectedIds.length) fail(400,'请先修改画板、选择对象或写下问题。');
    const token = randomUUID();
    const request = JSON.stringify({question:question.trim(),selectedIds:[...new Set(selectedIds)]});
    db.prepare(`UPDATE board_workspace SET base=?,token=?,request=?,state='queued',writes=writes+1
      WHERE chat=? AND id=?`).run(head.revision,token,request,chat,id);
    return {...details(head,work.get(chat,id)),token};
  });
}

export function pendingTurns(directory) {
  if (!existsSync(filename(directory))) return [];
  return transaction(directory,db=>db.prepare("SELECT token FROM board_workspace WHERE state IN ('queued','running')").all());
}

export function failTurn(directory, token, queuedOnly=false) {
  return transaction(directory,db=>db.prepare(`UPDATE board_workspace SET state='failed',writes=writes+1
    WHERE token=? AND (state='queued' OR (state='running' AND ?))`).run(token,Number(!queuedOnly)).changes>0);
}

// Only the GT worker can claim a turn. Resolve the immutable base and its
// most recent assistant version here, never from identifiers supplied by the model.
export function claimTurn(directory, token) {
  return transaction(directory,db=>{
    const row = db.prepare("SELECT * FROM board_workspace WHERE token=? AND state='queued'").get(token);
    if (!row) return null;
    const {chat,id,base}=row;
    const origin=db.prepare('SELECT doc FROM boards WHERE chat=? AND id=? AND revision=?').get(chat,id,base);
    const prior=db.prepare(`SELECT doc,revision FROM boards WHERE chat=? AND id=? AND author='assistant'
      AND revision<=? ORDER BY revision DESC LIMIT 1`).get(chat,id,base);
    const previous=JSON.parse(prior?.doc ?? origin.doc);
    const document=JSON.parse(row.draft ?? origin.doc);
    db.prepare("UPDATE board_workspace SET state='running' WHERE token=?").run(token);
    return {chat,id,title:document.title,previousRevision:prior?.revision ?? base,
      previous,document,userChanges:changes(previous,document),...JSON.parse(row.request)};
  });
}

export async function finishTurn(directory, token, document) {
  const row=transaction(directory,db=>db.prepare("SELECT chat,id,base FROM board_workspace WHERE token=? AND state='running'").get(token));
  if (!row) fail(409,'这次提交已结束。');
  const answer=await checkedBoardOperation(directory,row.chat,{
    operation:'save',id:row.id,baseRevision:row.base,workspaceToken:token,document,
  });
  return {id:row.id,revision:answer.revision};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {operation,token,document}=JSON.parse(readFileSync(0,'utf8'));
    if (operation==='claim') console.log(JSON.stringify(claimTurn(root,token)));
    else if (operation==='finish') console.log(JSON.stringify(await finishTurn(root,token,document)));
    else if (operation==='fail') console.log(JSON.stringify(failTurn(root,token)));
    else fail(400,'不支持的画板请求。');
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
