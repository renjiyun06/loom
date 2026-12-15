import {BoardError,changes} from './chat-boards.mjs';

// A draft revision is an optimistic lock, not necessarily a change of hands.
// Use the submit transition's own number even when only speech was sent.
export function startBoardHistory(db,{id,base,document,work},created=null) {
  db.exec(`CREATE TABLE IF NOT EXISTS board_versions(
    id TEXT NOT NULL,revision INTEGER NOT NULL,kind TEXT NOT NULL,created INTEGER,
    document TEXT NOT NULL,work TEXT,details TEXT,PRIMARY KEY(id,revision))`);
  if (db.prepare('SELECT 1 FROM board_versions WHERE id=? AND revision=?').get(id,base)) return;
  db.prepare(`INSERT INTO board_versions(id,revision,kind,created,document,work)
    VALUES(?,?,?,?,?,?)`)
    .run(id,base,base===1?'initial':'baseline',created,document,work??null);
}

// Called under the same transaction and token check as publication. Old
// installations have only their most recent baseline. Never invent earlier rows.
export function recordBoardTurn(db,before,submission,turn,snapshot,notes,now) {
  startBoardHistory(db,before);
  const {id,revision,work}=before;
  const insert=db.prepare(`INSERT INTO board_versions(id,revision,kind,created,document,work,details)
    VALUES(?,?,?,?,?,?,?)`);
  insert.run(id,revision,'submission',submission?.submittedAt??null,before.draft??before.document,work,
    JSON.stringify({previousRevision:before.base,editedRevision:turn.editedRevision,
      ...(submission?.correctedInstruction?{originalInstruction:submission.instruction}:{}),
      instruction:turn.instruction,selectedIds:turn.selectedIds,changes:turn.userChanges}));
  insert.run(id,revision+1,'reply',now,snapshot,notes,
    JSON.stringify({previousRevision:revision,changes:turn.changes}));
}

export function hasVersions(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_versions'").get();
}

const authors={initial:'assistant',baseline:null,submission:'user',reply:'assistant'};
const limit=20;
const missing=()=>{throw new BoardError(404,'找不到已发布的画板版本。');};

// Fetch small previews first. A request for one specific revision returns
// the exact document, attribution, selection, changes and notes as of that handoff.
export function spaceVersions(db,board,{before=null,revision}) {
  const {id,base}=board;
  const saved=hasVersions(db) && db.prepare('SELECT 1 FROM board_versions WHERE id=? LIMIT 1').get(id);
  if (!saved) {
    const kind=base===1?'initial':'baseline';
    const version={kind,author:authors[kind],revision:base,createdAt:null};
    if (revision!=null) {
      if (revision!==base) missing();
      return {...board,document:db.prepare('SELECT document FROM boards WHERE id=?').get(id).document,version};
    }
    const versions=before==null || base<before?[{...version,title:board.title}]:[];
    return {versions,nextBefore:null,firstRevision:base,total:1};
  }
  if (revision!=null) {
    const row=db.prepare('SELECT * FROM board_versions WHERE id=? AND revision=?').get(id,revision);
    if (!row) missing();
    return {document:row.document,work:row.work,version:{revision,kind:row.kind,
      author:authors[row.kind],createdAt:row.created,...JSON.parse(row.details)}};
  }
  const info=db.prepare('SELECT min(revision) AS firstRevision,count(*) AS total FROM board_versions WHERE id=?').get(id);
  const rows=db.prepare(`SELECT revision,kind,created AS createdAt,json_extract(document,'$.title') AS title,
      substr(json_extract(details,'$.instruction'),1,180) AS instruction,
      CASE WHEN kind<>'submission' THEN substr(json_extract(work,'$.summary'),1,240) END AS summary
    FROM board_versions WHERE id=? AND revision<? ORDER BY revision DESC LIMIT ?`)
    .all(id,before??Number.MAX_SAFE_INTEGER,limit+1);
  return page(info,rows.map(row=>({...row,author:authors[row.kind]})));
}

// Chat already stores immutable snapshots. Reuse them, excluding unshared
// browser edits. There is no reliable timestamp on the old Chat rows.
export function chatVersions(db,session,id,visible,{before=null,revision}) {
  if (revision!=null) {
    const [row,previous]=db.prepare(`SELECT revision,author,doc FROM boards
      WHERE chat=? AND id=? AND revision<=? AND ${visible} ORDER BY revision DESC LIMIT 2`)
      .all(session,id,revision);
    if (row?.revision!==revision) missing();
    const version={revision,author:row.author,kind:'chat',createdAt:null};
    if (previous) {
      version.previousRevision=previous.revision;
      version.changes=changes(JSON.parse(previous.doc),JSON.parse(row.doc));
    }
    return {document:row.doc,version};
  }
  const info=db.prepare(`SELECT min(revision) AS firstRevision,count(*) AS total FROM boards
    WHERE chat=? AND id=? AND ${visible}`).get(session,id);
  if (!info.total) missing();
  const rows=db.prepare(`SELECT revision,author,'chat' AS kind,NULL AS createdAt,json_extract(doc,'$.title') AS title
    FROM boards WHERE chat=? AND id=? AND revision<? AND ${visible} ORDER BY revision DESC LIMIT ?`)
    .all(session,id,before??Number.MAX_SAFE_INTEGER,limit+1);
  return page(info,rows);
}

function page(info,rows) {
  const versions=rows.slice(0,limit);
  return {...info,versions,nextBefore:rows.length>limit?versions.at(-1).revision:null};
}
