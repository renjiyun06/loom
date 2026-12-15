import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {BoardError} from './chat-boards.mjs';

const limit=6;
function correction(directory,id) {
  // Audio messages often have an empty caption. Only the published correction
  // is evidence for terminology. Never return the recording or the thread id.
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id)) return;
  try {
    const receipt=JSON.parse(readFileSync(join(directory,'corrections',id+'.json'),'utf8').replace(/^\uFEFF/,''));
    if (receipt?.ok===true && typeof receipt.text==='string') return receipt.text;
  } catch(error) {
    if (error.code!=='ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
}

function preview(record,term) {
  let matched=!term;
  for (const key of ['text','correctedTranscript','replyText']) {
    const text=record[key];
    if (!text) continue;
    const index=term ? text.toLowerCase().indexOf(term) : -1;
    if (index>=0) matched=true;
    if (text.length<=240) continue;
    // Center a hit even when it occurs near the end of a long voice message.
    let start=Math.min(Math.max(0,index-70),text.length-240),end=start+240;
    if (/[\uDC00-\uDFFF]/.test(text[start])) start--;
    if (/[\uD800-\uDBFF]/.test(text[end-1])) end++;
    record[key]=(start?'…':'')+text.slice(start,end)+(end<text.length?'…':'');
  }
  return matched;
}

// The caller supplies the owner and the snapshot from the active board row.
// This projection never selects attachments, model activity or chat drafts.
export function readBoardChat(directory,session,submission,{lookup,query='',before=null}) {
  if (!/^[A-Za-z0-9_][\w.-]{0,127}$/.test(session) || session.endsWith('.') ||
      !['linked','search','read'].includes(lookup) || typeof query!=='string' ||
      (lookup==='read' && !query) || (before!=null && (!Number.isSafeInteger(before) || before<1)))
    throw new BoardError(400,'无效的画板对话查询。');
  const {submittedAt,boardContext}=submission;
  const ids=lookup==='linked' ? [...new Set(Object.values(boardContext?.sources??{})
    .map(source=>source.sourceMessageId).filter(Boolean))] : lookup==='read' ? [query] : null;
  const empty=lookup==='linked' ? [] : lookup==='read' ? null : {messages:[],nextBefore:null};
  const chat=join(directory,'state',...(session==='main'?['conversation']:['chat-sessions',session]));
  const file=join(chat,'conversation.sqlite');
  if (ids?.length===0 || !Number.isSafeInteger(submittedAt) || !existsSync(file)) return empty;
  const term=lookup==='search' ? query.trim().toLowerCase() : '';
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=2000');
    // Exclude later replies even to a message sent before the board was queued.
    const rows=db.prepare(`SELECT m.id,m.sequence,m.audio_id AS audioId,
        json_extract(m.data,'$.createdAt') AS createdAt,coalesce(json_extract(m.data,'$.text'),'') AS text,
        coalesce(json_extract(r.data,'$.text'),'') AS replyText
      FROM messages m JOIN replies r ON r.id=m.id
      WHERE m.sequence<:before ${ids?'AND m.id IN (SELECT value FROM json_each(:ids))':''}
        AND json_extract(m.data,'$.replyTo') IS NULL AND json_extract(m.data,'$.role') IS NOT 'assistant'
        AND coalesce(json_extract(r.data,'$.ok'),1) AND NOT coalesce(json_extract(r.data,'$.cancelled'),0)
        AND julianday(json_extract(m.data,'$.createdAt'))<=julianday(:cutoff/1000.0,'unixepoch')
        AND julianday(json_extract(r.data,'$.completedAt'))<=julianday(:cutoff/1000.0,'unixepoch')
      ORDER BY m.sequence DESC`);
    const messages=[];
    for (const {audioId,...record} of rows.iterate({before:before??Number.MAX_SAFE_INTEGER,cutoff:submittedAt,
      ...(ids?{ids:JSON.stringify(ids)}:{})})) {
      if (audioId) {
        const text=correction(chat,record.id);
        if (text) record.correctedTranscript=text;
      }
      if (lookup==='read') return record;
      if (!preview(record,term)) continue;
      if (lookup==='search' && messages.length===limit) return {messages,nextBefore:messages.at(-1).sequence};
      messages.push(record);
    }
    if (lookup==='read') return null;
    return lookup==='linked'?messages:{messages,nextBefore:null};
  } finally {db.close();}
}
