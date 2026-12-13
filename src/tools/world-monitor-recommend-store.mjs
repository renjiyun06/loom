import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const historyWindow = 30 * 86400_000;
const starterRules = [
  ['数学', '数学原理、直观解释、证明、推导和实际应用。仅借数学话题做宣传的内容不收。'],
  ['AI 科技', '人工智能与计算机技术的工作原理、产品创新、实测、工程经验和真实使用体验。排除营销软文和只转述发布消息的内容。'],
  ['人生', '真实的人生经历、重要选择、成长和对生活的具体反思。排除名人八卦、猎奇和空泛的成功学。'],
];

export function inputError(message) {
  return Object.assign(new Error(message), {status:400});
}
export function field(value, length, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > length)
    throw inputError(label + '需填写 1 到 ' + length + ' 个字符');
  return value.trim();
}

const postFields = 'p.id,p.url,p.title,p.kind,p.author,p.excerpt,p.seenAt,p.read';
export function item(post) {
  const {id,url,title,kind,author,excerpt,seenAt,read} = post;
  return {id,url,title,kind,author,excerpt,seenAt,read:Boolean(read)};
}

export function openRecommendations(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      title TEXT NOT NULL, author TEXT NOT NULL, excerpt TEXT NOT NULL, seenAt INTEGER NOT NULL,
      read INTEGER NOT NULL DEFAULT 0, detail TEXT);
    CREATE INDEX IF NOT EXISTS recent ON posts(seenAt);
    CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, criteria TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS matches (
      rule TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
      post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      hit INTEGER, PRIMARY KEY (rule,post));
    CREATE INDEX IF NOT EXISTS stream ON matches(rule,hit,post DESC);
    CREATE INDEX IF NOT EXISTS byPost ON matches(post,hit);
    CREATE INDEX IF NOT EXISTS pending ON matches(post DESC) WHERE hit IS NULL;`);
  const get = key => JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value ?? 'null');
  const set = (key,value) => db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,JSON.stringify(value));
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // An empty list after deleting the last rule is deliberate.
  if (!get('initialized')) atomic(() => {
    for (const [name,criteria] of starterRules)
      db.prepare('INSERT INTO rules VALUES (?,?,?)').run(randomUUID(),name,criteria);
    set('initialized',true);
  });

  function prune(now) {
    // Never age a saved match out of a reading list. Drop the temporary pool
    // only after all decisions for an item are complete.
    db.prepare(`DELETE FROM posts WHERE seenAt < ? AND NOT EXISTS
      (SELECT 1 FROM matches WHERE post=posts.id AND (hit=1 OR hit IS NULL))`).run(now-historyWindow);
  }
  function record(batch, now = Date.now()) {
    if (!batch?.profile || !batch.rows?.length || !Number.isInteger(batch.scanned))
      throw Error('Invalid browser snapshot');
    if (get('profile') && get('profile') !== batch.profile) {
      set('state','accountChanged');
      return;
    }
    const unique = new Map();
    for (const row of batch.rows) {
      if (!/^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|(?:pin|zvideo)\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(row.url))
        continue;
      if (!unique.has(row.url)) unique.set(row.url,row);
    }
    if (!unique.size) throw Error('No valid recommendations');
    return atomic(() => {
      let added = 0;
      const insert = db.prepare(`INSERT INTO posts (url,kind,title,author,excerpt,seenAt)
        VALUES (?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING`);
      const schedule = db.prepare('INSERT INTO matches(rule,post) SELECT id,? FROM rules');
      // Descending id preserves the first card's rank within each collection.
      for (const row of [...unique.values()].reverse()) {
        const result = insert.run(row.url,row.kind,row.title,row.author ?? '',row.excerpt ?? '',now);
        if (result.changes) { schedule.run(result.lastInsertRowid); added++; }
      }
      set('profile',batch.profile);
      set('state','ready');
      set('success',now);
      set('added',added);
      set('scanned',batch.scanned);
      prune(now);
      return added;
    });
  }
  function saveRule(input,now = Date.now()) {
    const name = field(input.name,24,'名称');
    const criteria = field(input.criteria,500,'筛选标准');
    const id = input.id === undefined ? randomUUID() : field(input.id,64,'分类编号');
    const previous = db.prepare('SELECT criteria FROM rules WHERE id=?').get(id);
    if (input.id !== undefined && !previous) throw inputError('该分类已删除');
    if (db.prepare('SELECT 1 FROM rules WHERE name=? AND id<>?').get(name,id)) throw inputError('已有同名分类');
    atomic(() => {
      db.prepare(`INSERT INTO rules VALUES (?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,criteria=excluded.criteria`).run(id,name,criteria);
      if (previous?.criteria === criteria) return;
      // Re-evaluate previous hits too. Shared read state lives on the post.
      db.prepare('UPDATE matches SET hit=NULL WHERE rule=? AND hit=1').run(id);
      db.prepare(`INSERT INTO matches(rule,post) SELECT ?,id FROM posts WHERE seenAt>=?
        ON CONFLICT(rule,post) DO UPDATE SET hit=NULL`).run(id,now-historyWindow);
    });
    return id;
  }
  function removeRule(id) {
    if (!db.prepare('DELETE FROM rules WHERE id=?').run(field(id,64,'分类编号')).changes)
      throw inputError('该分类已删除');
  }
  function markRead({id,read}) {
    if (!Number.isSafeInteger(id) || typeof read !== 'boolean' ||
      !db.prepare('UPDATE posts SET read=? WHERE id=?').run(Number(read),id).changes)
      throw inputError('没有找到这篇内容');
  }
  function recent(now = Date.now()) {
    return db.prepare('SELECT * FROM posts WHERE seenAt>=? ORDER BY id DESC LIMIT 50').all(now-historyWindow);
  }

  function nextBatch() {
    // Recover exactly the same prompt while the Loom text worker is running.
    // A renamed/deleted/edited rule cannot receive stale results.
    const queued = get('batch');
    if (queued) {
      const active = db.prepare('SELECT 1 FROM rules WHERE id=? AND criteria=?');
      if (queued.rules.some(r => active.get(r.id,r.criteria))) return queued;
      set('batch',null);
    }
    const first = db.prepare('SELECT post FROM matches WHERE hit IS NULL ORDER BY post DESC LIMIT 1').get();
    if (!first) return null;
    const rules = db.prepare(`SELECT r.id,r.criteria FROM matches m JOIN rules r ON r.id=m.rule
      WHERE m.post=? AND m.hit IS NULL ORDER BY r.rowid LIMIT 8`).all(first.post);
    const posts = db.prepare(`SELECT p.* FROM matches m JOIN posts p ON p.id=m.post
      WHERE m.rule=? AND m.hit IS NULL ORDER BY m.post DESC LIMIT 50`).all(rules[0].id);
    const batch = {rules,posts};
    set('batch',batch);
    return batch;
  }
  function commit(batch, result, details=[]) {
    atomic(() => {
      const refine = [];
      const apply = db.prepare(`UPDATE matches SET hit=? WHERE post=? AND rule=? AND hit IS NULL
        AND EXISTS (SELECT 1 FROM rules WHERE id=matches.rule AND criteria=?)`);
      for (const [i,p] of batch.posts.entries()) {
        const detail = details.find(row=>row.url===p.url)?.body?.trim().slice(0,1700);
        if (detail && detail.length > p.excerpt.length) {
          db.prepare('UPDATE posts SET detail=? WHERE id=?').run(detail,p.id);
          refine.push({...p,detail});
          continue;
        }
        for (const [j,r] of batch.rules.entries())
          apply.run(Number(result[i].includes(j)),p.id,r.id,r.criteria);
      }
      set('batch',refine.length ? {posts:refine,rules:batch.rules,refining:true} : null);
      set('analysisFailed',false);
    });
  }
  function snapshot({rule,limit=40,unread=false,before} = {}) {
    const state = get('state') ?? 'waiting';
    const locked = state === 'accountChanged';
    const stats = locked ? [] : db.prepare(`SELECT r.id,r.name,r.criteria,count(p.id) total,
      coalesce(sum(1-p.read),0) unread FROM rules r
      LEFT JOIN matches m ON m.rule=r.id AND m.hit=1 LEFT JOIN posts p ON m.post=p.id
      GROUP BY r.rowid ORDER BY r.rowid`).all();
    const selected = stats.find(r=>r.id===rule)?.id ?? stats[0]?.id ?? null;
    const count = Math.max(1,Math.min(1000, Math.trunc(Number(limit)) || 40));
    const posts = selected ? db.prepare(`SELECT ${postFields} FROM matches m JOIN posts p ON p.id=m.post
      WHERE m.rule=? AND m.hit=1 AND m.post<? ${unread ? 'AND p.read=0' : ''}
      ORDER BY m.post DESC LIMIT ?`).all(selected,Number(before)||Number.MAX_SAFE_INTEGER,count+1) : [];
    const pending = locked ? 0 : db.prepare('SELECT count(DISTINCT post) n FROM matches WHERE hit IS NULL').get().n;
    return {state, lastAttempt:get('attempt'), lastSuccess:locked?null:get('success'),
      scanned:locked?0:get('scanned') ?? 0, added:locked?0:get('added') ?? 0,
      pending, analysisState:pending ? get('analysisFailed') ? 'unavailable' : 'pending' : 'ready',
      rules:stats, rule:selected, items:posts.slice(0,count).map(item), more:posts.length>count};
  }
  return {get,set,record,saveRule,removeRule,markRead,recent,nextBatch,commit,snapshot,prune,close:()=>db.close()};
}
