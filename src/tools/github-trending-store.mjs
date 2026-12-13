import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export const validName = value => typeof value === 'string' && /^[\w-]+\/[\w.-]+$/.test(value) &&
  !/\/\.{1,2}$/.test(value) && value.length <= 160;
export const dayInShanghai = now => new Date(now + 8*3600_000).toISOString().slice(0,10);

function invalid() {
  throw Object.assign(new Error('无效的 GitHub 阅读状态或反馈。'), {status:400});
}

export function openGithubFeed(root) {
  const folder = join(root,'state','github-trending');
  mkdirSync(folder,{recursive:true});
  const db = new DatabaseSync(join(folder,'repositories.sqlite'));
  try {
    // repositories is also read and written by LoomGitHubTrending. Its historical
    // analyses are not a feed and never acquire a publication date by migration.
    db.exec(`PRAGMA busy_timeout=2500;
      CREATE TABLE IF NOT EXISTS repositories (
        id INTEGER PRIMARY KEY, full_name TEXT NOT NULL, analysis TEXT NOT NULL, analyzed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feed_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT, repo INTEGER NOT NULL, full_name TEXT NOT NULL,
        edition TEXT NOT NULL, published_at INTEGER NOT NULL, release TEXT NOT NULL, payload TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0, feedback TEXT CHECK(feedback IN ('less','useful')), reason TEXT,
        UNIQUE(repo,release), UNIQUE(repo,edition));
      CREATE INDEX IF NOT EXISTS feed_repo ON feed_cards(repo,id DESC);
      CREATE INDEX IF NOT EXISTS feed_date ON feed_cards(edition);
      CREATE TABLE IF NOT EXISTS feed_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  } catch (error) { db.close(); throw error; }
  const get = key => JSON.parse(db.prepare('SELECT value FROM feed_state WHERE key=?').get(key)?.value ?? 'null');
  const set = (key,value) => db.prepare('INSERT OR REPLACE INTO feed_state VALUES (?,?)').run(key,JSON.stringify(value));
  const latest = id => db.prepare('SELECT release,edition,published_at AS publishedAt FROM feed_cards WHERE repo=? ORDER BY id DESC LIMIT 1').get(id);
  const count = day => db.prepare('SELECT count(*) AS n FROM feed_cards WHERE edition=?').get(day).n;

  function publish(cards,day,now=Date.now()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const insert = db.prepare(`INSERT INTO feed_cards(repo,full_name,edition,published_at,release,payload)
        VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`);
      const archive = db.prepare(`INSERT INTO repositories(id,full_name,analysis,analyzed_at)
        VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING`);
      let total = count(day);
      // Newest card ID is shown first. Keep the editor's choice at the front.
      for (const card of cards.slice(0,Math.max(0,5-total)).reverse()) {
        const {repositoryId:id,fullName,release,analysis,updateNote} = card;
        if (!validName(fullName) || !Number.isSafeInteger(id) || id<1) throw Error('Invalid repository');
        const prior = latest(id);
        if (prior && (!release || !updateNote || release===prior.release)) continue;
        const payload = JSON.stringify({...analysis,updateNote:prior ? updateNote : null});
        if (!insert.run(id,fullName,day,now,release,payload).changes) continue;
        archive.run(id,fullName,JSON.stringify({...analysis,repositoryId:id}),new Date(now).toISOString());
        total++;
      }
      set('pending',null);
      db.exec('COMMIT');
      return total;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  // A new release replaces the previous edition in the visible feed. Keep
  // earlier feedback and accept delayed receipts against the original card ID.
  function snapshot({before,limit}={}) {
    const cursor = Number(before) || Number.MAX_SAFE_INTEGER;
    const size = Math.min(100,Math.max(1,Math.trunc(Number(limit))||30));
    const unread = `read=0 AND NOT EXISTS
      (SELECT 1 FROM feed_cards newer WHERE newer.repo=c.repo AND newer.id>c.id)`;
    const rows = db.prepare(`SELECT id,full_name,payload,feedback,reason FROM feed_cards c
      WHERE ${unread} AND id<? ORDER BY id DESC LIMIT ?`).all(cursor,size+1);
    const items = rows.slice(0,size).map(r=>({...JSON.parse(r.payload),id:r.id,fullName:r.full_name,
      url:'https://github.com/'+r.full_name,read:false,feedback:r.feedback,feedbackReason:r.reason}));
    const unreadIds = before ? undefined : db.prepare(`SELECT id FROM feed_cards c WHERE ${unread}
      ORDER BY id DESC`).all().map(row=>row.id);
    return {state:'ready',items,unreadIds,more:rows.length>size,pending:Number(Boolean(get('pending')))};
  }

  function react(input) {
    const {id,read,feedback,feedbackReason:reason}=input??{};
    if (!Number.isSafeInteger(id) || id<1) invalid();
    let result;
    if (read!==undefined) {
      if (read!==true || feedback!==undefined || reason!==undefined) invalid();
      result=db.prepare('UPDATE feed_cards SET read=1 WHERE id=?').run(id);
    } else {
      if (!['less','useful',null].includes(feedback) || (reason!=null &&
          (feedback!=='less' || typeof reason!=='string' || reason.length>500))) invalid();
      result=db.prepare('UPDATE feed_cards SET feedback=?,reason=? WHERE id=?').run(feedback,reason?.trim()||null,id);
    }
    if (!result.changes) invalid();
  }
  return {get,set,latest,count,publish,snapshot,react,close:()=>db.close()};
}
