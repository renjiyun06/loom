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
  const {id,url,title,kind,author,excerpt,summary,seenAt,read} = post;
  return {id,url,title,kind,author,excerpt,summary:summary ?? null,seenAt,read:Boolean(read),feedback:post.feedback ?? null};
}

export function openRecommendations(file) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      title TEXT NOT NULL, author TEXT NOT NULL, excerpt TEXT NOT NULL, seenAt INTEGER NOT NULL,
      read INTEGER NOT NULL DEFAULT 0, detail TEXT, summary TEXT,
      combinedFeedback TEXT CHECK(combinedFeedback IN ('less','useful')),
      retryAt INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS recent ON posts(seenAt);
    CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, criteria TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS matches (
      rule TEXT NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
      post INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      hit INTEGER, legacy INTEGER NOT NULL DEFAULT 0, feedback TEXT CHECK(feedback IN ('less','useful')),
      PRIMARY KEY (rule,post));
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
  atomic(() => {
    // The old detail column and in-flight prompts could contain truncated text.
    // Recheck misses too, retaining the previous reading lists until reviewed.
    const columns = db.prepare('PRAGMA table_info(posts)').all().map(column=>column.name);
    if (!columns.includes('summary')) {
      db.exec(`ALTER TABLE posts ADD COLUMN summary TEXT;
        ALTER TABLE posts ADD COLUMN retryAt INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE posts ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE matches ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0;
        UPDATE posts SET detail=NULL;
        UPDATE matches SET legacy=(hit IS 1), hit=NULL;`);
      set('batch',null);
      set('analysisFailed',false);
    }
    if (!columns.includes('combinedFeedback'))
      db.exec("ALTER TABLE posts ADD COLUMN combinedFeedback TEXT CHECK(combinedFeedback IN ('less','useful'))");
    if (!db.prepare('PRAGMA table_info(matches)').all().some(column=>column.name==='feedback'))
      db.exec("ALTER TABLE matches ADD COLUMN feedback TEXT CHECK(feedback IN ('less','useful'))");
    // An empty list after deleting the last rule is deliberate.
    if (get('initialized')) return;
    for (const [name,criteria] of starterRules)
      db.prepare('INSERT INTO rules VALUES (?,?,?)').run(randomUUID(),name,criteria);
    set('initialized',true);
  });

  function prune(now) {
    // Never age a saved match out of a reading list. Drop the temporary pool
    // only after all decisions for an item are complete.
    db.prepare(`DELETE FROM posts WHERE seenAt < ? AND NOT EXISTS
      (SELECT 1 FROM matches WHERE post=posts.id AND
        (hit=1 OR legacy=1 OR (hit IS NULL AND posts.kind<>'视频')))`).run(now-historyWindow);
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
      if (!/^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|pin\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(row.url))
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
      db.prepare('UPDATE matches SET hit=NULL,legacy=0 WHERE rule=? AND (hit=1 OR legacy=1)').run(id);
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
  function setFeedback(rule,input) {
    const {id,feedback} = input ?? {};
    if (!Number.isSafeInteger(id) || id < 1 || !['less','useful',null].includes(feedback))
      throw inputError('无效的推荐反馈');
    // A vote in the combined view says nothing about which rule was a good fit.
    const result = rule==='all'
      ? db.prepare(`UPDATE posts SET combinedFeedback=? WHERE id=? AND EXISTS
          (SELECT 1 FROM matches WHERE post=posts.id AND (hit=1 OR legacy=1))`).run(feedback,id)
      : db.prepare('UPDATE matches SET feedback=? WHERE rule=? AND post=? AND (hit=1 OR legacy=1)')
          .run(feedback,field(rule,64,'分类编号'),id);
    if (!result.changes) throw inputError('这条推荐流中没有该内容');
  }
  function recent(now = Date.now()) {
    return db.prepare("SELECT * FROM posts WHERE seenAt>=? AND kind<>'视频' ORDER BY id DESC LIMIT 50").all(now-historyWindow);
  }

  const verdict = db.prepare('SELECT hit FROM matches WHERE rule=? AND post=?');
  function decision(ruleId,postId) {
    return verdict.get(ruleId,postId)?.hit ?? null;
  }
  function needsOriginals(now=Date.now(),limit=3) {
    return db.prepare(`SELECT p.url FROM matches m JOIN posts p ON p.id=m.post
      WHERE m.hit IS NULL AND p.detail IS NULL AND p.kind<>'视频' AND p.retryAt<=?
      GROUP BY m.post ORDER BY max(m.legacy) DESC,(p.retryAt>0) DESC,m.post DESC LIMIT ?`).all(now,limit).map(p=>p.url);
  }
  // A failure is not a negative decision. Back off from 15 minutes to a day
  // while allowing other originals and other model jobs to progress.
  const postpone = db.prepare(`UPDATE posts SET retryAt=?+min(86400000,900000 << min(attempt,7)),
    attempt=max(attempt,?)+1 WHERE url=? AND (detail IS NULL)=?`);
  function recordOriginals(urls, rows=[], now=Date.now()) {
    const bodies = new Map(rows.filter(row=>typeof row?.body==='string' && row.body.trim())
      .map(row=>[row.url,row.body.trim()]));
    atomic(() => {
      const save = db.prepare('UPDATE posts SET detail=?,retryAt=0,attempt=0 WHERE url=? AND detail IS NULL');
      for (const url of new Set(urls)) {
        if (bodies.has(url)) save.run(bodies.get(url),url);
        else postpone.run(now,0,url,1);
      }
    });
  }
  // Each parallel job finishes independently. Retain the other job's exact
  // input so that a restart picks up its existing result.
  function finishPart(batch) {
    const queued=get('batch');
    if (!queued) return;
    const done = new Set(batch.posts.map(p=>p.id));
    queued.posts = queued.posts.filter(p=>!done.has(p.id));
    set('batch',queued.posts.length ? queued : null);
  }
  function deferBatch(batch,now=Date.now()) {
    atomic(() => {
      for (const post of batch.posts) postpone.run(now,batch.attempt ?? 0,post.url,0);
      finishPart(batch);
    });
  }

  function nextBatch(maxPosts=50,maxChars=16000,now=Date.now()) {
    // Recover exactly the same prompt while the Loom text worker is running.
    // A renamed/deleted/edited rule cannot receive stale results.
    const queued = get('batch');
    if (queued) {
      const active = db.prepare('SELECT 1 FROM rules WHERE id=? AND criteria=?');
      if (queued.rules.some(r => active.get(r.id,r.criteria))) return queued;
      set('batch',null);
    }
    const first = db.prepare(`SELECT m.post FROM matches m JOIN posts p ON p.id=m.post
      WHERE m.hit IS NULL AND p.detail IS NOT NULL AND p.retryAt<=?
      ORDER BY m.legacy DESC,(p.retryAt>0) DESC,m.post DESC LIMIT 1`).get(now);
    if (!first) return null;
    const rules = db.prepare(`SELECT r.id,r.criteria FROM matches m JOIN rules r ON r.id=m.rule
      WHERE m.post=? AND m.hit IS NULL ORDER BY r.rowid LIMIT 8`).all(first.post);
    const ready = db.prepare(`SELECT p.* FROM matches m JOIN posts p ON p.id=m.post
      WHERE m.rule=? AND m.hit IS NULL AND p.detail IS NOT NULL AND p.retryAt<=?
      ORDER BY EXISTS(SELECT 1 FROM matches l WHERE l.post=m.post AND l.legacy=1) DESC,
        (p.retryAt>0) DESC,m.post DESC LIMIT ?`);
    const posts = [];
    let size=0, attempt=0;
    for (const post of ready.iterate(rules[0].id,now,maxPosts)) {
      // A long original goes in its own job; never trim it to fit the budget.
      if (posts.length && size+post.detail.length>maxChars) break;
      posts.push(post);
      size+=post.detail.length;
      attempt=Math.max(attempt,post.attempt);
    }
    const batch = {rules,posts,attempt};
    set('batch',batch);
    return batch;
  }
  function commit(batch, result, summaries) {
    if (!Array.isArray(result) || result.length!==batch.posts.length ||
        !Array.isArray(summaries) || summaries.length!==batch.posts.length)
      throw Error('Incomplete recommendation analysis');
    atomic(() => {
      const save = db.prepare(`UPDATE posts SET summary=coalesce(summary,?),retryAt=0,attempt=0
        WHERE id=? AND detail=?`);
      const apply = db.prepare(`UPDATE matches SET hit=?,legacy=0 WHERE post=? AND rule=? AND hit IS NULL
        AND EXISTS (SELECT 1 FROM rules WHERE id=matches.rule AND criteria=?)`);
      for (const [i,p] of batch.posts.entries()) {
        if (!p.detail?.trim() || typeof summaries[i]!=='string' || !summaries[i].trim() ||
            !Array.isArray(result[i]) || !result[i].every(j=>Number.isInteger(j) && j>=0 && j<batch.rules.length) ||
            !save.run(summaries[i].trim(),p.id,p.detail).changes)
          throw Error('Invalid recommendation analysis');
        for (const [j,r] of batch.rules.entries())
          apply.run(Number(result[i].includes(j)),p.id,r.id,r.criteria);
      }
      finishPart(batch);
      set('analysisFailed',false);
    });
  }
  function snapshot({rule,limit=40,unread=false,before} = {},now=Date.now()) {
    const state = get('state') ?? 'waiting';
    const locked = state === 'accountChanged';
    const stats = locked ? [] : db.prepare(`SELECT r.id,r.name,r.criteria,count(p.id) total,
      coalesce(sum(1-p.read),0) unread FROM rules r
      LEFT JOIN matches m ON m.rule=r.id AND (m.hit=1 OR m.legacy=1) LEFT JOIN posts p ON m.post=p.id
      GROUP BY r.rowid ORDER BY r.rowid`).all();
    // "all" is a view over existing matches, never a rule passed to the classifier.
    const combined = rule==='all' && stats.length>0;
    const selected = combined ? 'all' : stats.find(r=>r.id===rule)?.id ?? stats[0]?.id ?? null;
    const count = Math.max(1,Math.min(1000, Math.trunc(Number(limit)) || 40));
    const cursor = Number(before)||Number.MAX_SAFE_INTEGER;
    const filter = unread ? 'AND p.read=0' : '';
    let posts = [], combinedTotal, unreadIds;
    if (combined) {
      // The phone freezes the unread order on entry. An older post may pass
      // screening later, so neither a count nor the newest ID identifies arrivals.
      if (unread && !before) {
        unreadIds = db.prepare(`SELECT DISTINCT m.post FROM matches m JOIN posts p ON p.id=m.post
          WHERE (m.hit=1 OR m.legacy=1) AND p.read=0 ORDER BY m.post DESC`).all().map(row=>row.post);
        combinedTotal = unreadIds.length;
      } else {
        combinedTotal = db.prepare(`SELECT count(DISTINCT m.post) total FROM matches m JOIN posts p ON p.id=m.post
          WHERE (m.hit=1 OR m.legacy=1) ${filter}`).get().total;
      }
      // Group before LIMIT so overlapping hits occupy one slot, even across pages.
      posts = db.prepare(`SELECT ${postFields},p.combinedFeedback feedback,
        CASE WHEN max(m.hit)=1 THEN p.summary END AS summary, json_group_array(m.rule) sources
        FROM matches m JOIN posts p ON p.id=m.post
        WHERE (m.hit=1 OR m.legacy=1) AND m.post<? ${filter}
        GROUP BY m.post ORDER BY m.post DESC LIMIT ?`).all(cursor,count+1);
    } else if (selected) {
      posts = db.prepare(`SELECT ${postFields},m.feedback,CASE WHEN m.hit=1 THEN p.summary END AS summary
        FROM matches m JOIN posts p ON p.id=m.post
        WHERE m.rule=? AND (m.hit=1 OR m.legacy=1) AND m.post<? ${filter}
        ORDER BY m.post DESC LIMIT ?`).all(selected,cursor,count+1);
    }
    const items = posts.slice(0,count).map(post=>{
      if (!combined) return item(post);
      const ids = new Set(JSON.parse(post.sources));
      return {...item(post),sources:stats.filter(r=>ids.has(r.id)).map(r=>r.name)};
    });
    const {pending,deferred} = locked ? {pending:0,deferred:0} : db.prepare(`SELECT
      count(*) FILTER (WHERE retryAt<=?) pending, count(*) FILTER (WHERE retryAt>?) deferred
      FROM posts WHERE kind<>'视频' AND id IN (SELECT post FROM matches WHERE hit IS NULL)`).get(now,now);
    return {state, lastAttempt:get('attempt'), lastSuccess:locked?null:get('success'),
      scanned:locked?0:get('scanned') ?? 0, added:locked?0:get('added') ?? 0,
      pending,deferred, analysisState:pending ? get('analysisFailed') ? 'unavailable' : 'pending' : 'ready',
      rules:stats, rule:selected, ...(combined && {combinedTotal}), ...(unreadIds && {unreadIds}),
      items, more:posts.length>count};
  }
  return {get,set,record,saveRule,removeRule,markRead,setFeedback,recent,decision,needsOriginals,recordOriginals,
    nextBatch,deferBatch,commit,snapshot,prune,close:()=>db.close()};
}
