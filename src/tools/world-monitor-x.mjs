import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {root} from './paths.mjs';
import {followingPlan} from './world-monitor-x-following.mjs';

// The dashboard can reload this service inside a long-lived Vite process.
const browserUrl=new URL('./world-monitor-x-browser.mjs',import.meta.url);
browserUrl.search=new URL(import.meta.url).search;
const {collectX}=await import(browserUrl.href);
const analysisUrl=new URL('./world-monitor-x-analysis.mjs',import.meta.url);
analysisUrl.search=new URL(import.meta.url).search;
const {analyzeX,explainX,relatedX,screenInWorker,xCriteria}=await import(analysisUrl.href);

const minute=60000, day=1440*minute;
const newestFirst=(a,b)=>b.at-a.at;
const invalid=()=>{throw Object.assign(Error('无效的 X 卡片操作'),{status:400});};

function reference({id,author,published,via,sources,partial,repos}) {
  return {id,author,published,via,sources,partial,repos,url:'https://x.com/'+author+'/status/'+id};
}

function publish(state,batch,cards,now) {
  const fresh=[];
  for (const c of cards) {
    const prev=c.prior && state.cards.find(v=>v.id===batch.prior[c.prior-1].id);
    if (c.prior && (!prev || prev.less)) continue;
    const refs=c.posts.map(i=>reference(batch.posts[i-1]));
    const card={
      id:prev?.id || refs[0].id, created:prev?.created || now, at:now,
      title:c.title, summary:c.summary, why:c.why, rule:c.rule, reason:c.reason, caveat:c.caveat, change:c.change, kind:c.kind,
      less:false, read:false, reviewed:false,
      sources:[...refs,...(prev?.sources ?? [])].slice(0,8),
      news:batch.news[c.news-1] ?? null,
      github:batch.repos.filter(repo=>refs.some(r=>r.repos.some(s=>s.toLowerCase()===repo.toLowerCase()))),
    };
    if (prev) state.cards.splice(state.cards.indexOf(prev),1);
    state.cards.push(card);
    fresh.push(card);
  }
  state.cards=[...fresh,...state.cards.filter(c=>!fresh.includes(c))];
}

const fromFollowing=card=>card.sources.some(s=>s.sources.includes('following'));

function validPost(p, now) {
  return /^\d{5,22}$/.test(p.id) && /^\w{1,15}$/.test(p.author) && typeof p.text==='string' &&
    p.published>=now-7*day && p.published<=now+5*minute && p.text.trim().length>=12;
}

export function startXWatch(call,Pending,{
  directory=join(root,'state/worldmonitor'),collect=collectX,screen=screenInWorker,related=relatedX,
  now=Date.now,tickMs=15000,
}={}) {
  const privateDir=join(directory,'private');
  mkdirSync(privateDir,{recursive:true});
  const db=new DatabaseSync(join(privateDir,'x-watch.sqlite'));
  db.exec('PRAGMA busy_timeout=1500; CREATE TABLE IF NOT EXISTS watch(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
  // Capture and analysis have separate lifecycles. Reposts have an event id
  // of their own, while the existing analysis deduplicates by original id.
  db.exec(`CREATE TABLE IF NOT EXISTS following (
    event_id TEXT PRIMARY KEY, post_id TEXT NOT NULL, event_at INTEGER NOT NULL,
    collected_at INTEGER NOT NULL, body TEXT NOT NULL, handled INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS following_by_time ON following(event_at DESC);
    CREATE INDEX IF NOT EXISTS following_pending ON following(handled, event_at DESC);
    CREATE INDEX IF NOT EXISTS following_post ON following(post_id)`);
  const add=db.prepare('INSERT OR IGNORE INTO following VALUES (?,?,?,?,?,?)');
  const finish=db.prepare('UPDATE following SET handled=1 WHERE post_id=?');
  const available=db.prepare('SELECT 1 FROM following WHERE handled=0 LIMIT 1');
  const candidates=db.prepare('SELECT body FROM following WHERE handled=0 ORDER BY event_at DESC LIMIT 25');
  // Reusing the exact prompt lets the existing text queue resume after a restart.
  const state=JSON.parse(db.prepare('SELECT data FROM watch WHERE id=1').get()?.data ?? 'null') ??
    {cards:[],seen:{},sources:[],lastAttempt:0,lastSuccess:0,scanned:0,filtered:0};
  const save=db.prepare('INSERT OR REPLACE INTO watch(id,data) VALUES(1,?)');
  const controller=new AbortController(), {signal}=controller;
  let verified=false, busy=false, phase='checking', error=false, retryAt=0;
  function persist() { if (!signal.aborted) save.run(JSON.stringify(state)); }
  if (!state.following) {
    // Old samples are not evidence of continuous coverage. Preserve cards
    // and feedback; do not submit unfinished mixed-source batches.
    state.following={start:now()-3*day,through:0,anchors:[]};
    state.sources=[];
    state.lastSuccess=state.scanned=0;
    if (state.batch?.posts.some(p=>!p.sources.includes('following'))) state.batch=null;
    persist();
  }
  // Discard only obsolete control fields. A pending batch still has to be
  // judged, even if it was saved when the old daily allowance was exhausted.
  for (const card of state.cards) delete card.watched;
  if (state.batch) {
    delete state.batch.remaining;
    for (const prior of state.batch.prior) delete prior.watched;
  }

  // Enrich pre-existing cards after account verification. Keep the current feed
  // available throughout, and never republish, reorder or reset read flags.
  const missing=state.cards.filter(c=>(!c.rule || c.reviewed===undefined) && !c.less && fromFollowing(c)).sort(newestFirst);
  const reviews=[];
  for (let i=0;i<missing.length;i+=25) reviews.push({group:missing.slice(i,i+25),attempts:0});
  const archived=db.prepare('SELECT body FROM following WHERE post_id=? ORDER BY collected_at LIMIT 1');
  function reviewInput(card) {
    const posts=card.sources.flatMap(source=>{
      const row=archived.get(source.id);
      return row ? [JSON.parse(row.body)] : [];
    });
    return {...card,posts};
  }
  // Bound the review work independently of the normal feed. A slow response
  // must neither hold up every later group nor make us forget the pending one.
  let explaining=0;
  async function explainSaved() {
    if (explaining>=2 || !reviews.length || !verified || signal.aborted) return;
    const job=reviews.shift();
    const {group}=job;
    explaining++;
    try {
      const reasons=await explainX(group.map(reviewInput),call);
      if (signal.aborted) return;
      if (!verified) return void reviews.unshift(job);
      // A concurrent publication replaces the old object, even for the same id.
      group.forEach((card,i)=>{
        if (!state.cards.includes(card) || card.less) return;
        if (reasons[i]) Object.assign(card,reasons[i],{reviewed:true});
        else reviews.push({group:[card],attempts:0});
      });
      persist();
    } catch (e) {
      // An identical prompt retrieves the original job after a timeout. If
      // validation repeatedly fails, isolate the affected rows in smaller jobs.
      if (e instanceof Pending || ++job.attempts<3) reviews.unshift(job);
      else if (group.length>5) {
        const middle=Math.ceil(group.length/2);
        reviews.push({group:group.slice(0,middle),attempts:0},{group:group.slice(middle),attempts:0});
      }
    } finally {explaining--;}
  }

  function snapshot() {
    const visible=verified && phase!=='accountChanged' && phase!=='login';
    const cards=visible ? state.cards.filter(c=>!c.less && fromFollowing(c)).sort(newestFirst) : [];
    return {state:phase,busy,analysisError:error,pending:visible ? state.batch?.posts.length ?? 0 : 0,
      sources:visible ? state.sources : [],lastSuccess:visible ? state.lastSuccess : 0,
      scanned:visible ? state.scanned : 0,filtered:visible ? state.filtered : 0,
      coverage:visible ? state.coverage ?? null : null,
      items:cards,criteria:xCriteria,
      reduced:visible ? state.cards.filter(c=>c.less && fromFollowing(c)).map(c=>({id:c.id,title:c.title})) : []};
  }

  async function scan() {
    const plan=followingPlan(state.following,now());
    const result=await collect(signal,state.profile,plan);
    signal.throwIfAborted();
    const changed=state.profile && result.profile && state.profile!==result.profile;
    if (changed || result.state!=='ready' || !result.profile) {
      phase=changed ? 'accountChanged' : result.state==='ready' ? 'unavailable' : result.state;
      if (phase==='login' || phase==='accountChanged') verified=false;
      return;
    }
    const time=now();
    verified=true;
    state.profile=result.profile;
    phase='ready';
    state.sources=['following'];
    state.cards=state.cards.filter(c=>c.at>time-30*day);
    for (const [id,t] of Object.entries(state.seen)) if (t<time-30*day) delete state.seen[id];
    const events=result.rows.filter(p=>p.sources?.length===1 && p.sources[0]==='following');
    const checkpoint=state.following;
    let inserted=0;
    // Commit the page data and its coverage mark together, before contacting
    // any model. A partial pass never advances the last confirmed boundary.
    const prior=JSON.stringify(state);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const p of events) {
        const at=p.eventAt ?? p.published;
        if (at>time+5*minute || at<checkpoint.start || !Number.isFinite(at)) continue;
        inserted+=add.run(p.eventId ?? p.id,p.id,at,time,JSON.stringify(p),
          Number(!!state.seen[p.id] || !validPost(p,time))).changes;
      }
      db.prepare('DELETE FROM following WHERE collected_at<?').run(time-30*day);
      if (!result.gap) {
        checkpoint.through=plan.started;
        if (events.length) checkpoint.anchors=events.slice(0,24).map(p=>p.eventId ?? p.id);
        state.lastSuccess=time;
      }
      state.scanned=events.length;
      state.coverage={first:plan.first,since:plan.since,through:checkpoint.through,gap:!!result.gap,
        oldest:result.oldest ?? null,pages:result.pages ?? 0,inserted,at:time};
      persist();
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state,JSON.parse(prior));
      throw e;
    }
  }

  async function prepareBatch() {
    const fresh=new Map(), ids=new Set();
    for (const {body} of candidates.all()) {
      const p=JSON.parse(body);
      ids.add(p.id);
      if (!fresh.has(p.id) && validPost(p,now()) && !state.seen[p.id]) fresh.set(p.id,p);
    }
    if (!ids.size) return;
    const posts=await screen([...fresh.values()],signal);
    signal.throwIfAborted();
    const prior=state.cards.filter(fromFollowing).sort(newestFirst).slice(0,30)
      .map(({id,title,summary,less})=>({id,title,summary,less}));
    const batch=posts.length ? {posts,prior,...related(directory,posts),attempts:0} : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of ids) finish.run(id);
      state.filtered=fresh.size-posts.length;
      for (const id of fresh.keys()) state.seen[id]=now();
      state.batch=batch;
      persist();
      db.exec('COMMIT');
    } catch (e) {db.exec('ROLLBACK');throw e;}
  }

  async function run(force=false) {
    if (busy || signal.aborted) return;
    const due=!state.lastAttempt || now()-state.lastAttempt>=(phase==='ready' && !state.coverage?.gap ? 60:10)*minute;
    const manual=force && (now()-state.lastAttempt>=minute || !verified);
    const scanNow=manual || due;
    if (!scanNow && !(verified && now()>=retryAt && (state.batch || available.get()))) return;
    busy=true;
    try {
      if (scanNow) {
        state.lastAttempt=now();
        await scan();
        persist();
      }
      if (!verified || signal.aborted || now()<retryAt) return;
      if (!state.batch) await prepareBatch();
      if (!state.batch || signal.aborted) return;
      const batch=state.batch;
      try {
        const cards=await analyzeX(batch,call);
        signal.throwIfAborted();
        publish(state,batch,cards,now());
        error=false;
        state.batch=null;
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof Pending) {error=false;return;}
        error=true;
        // A response can be ready even if polling failed. The bridge keys
        // jobs by exact prompt, so check again on the next ordinary tick.
        // Back off on a second error without stalling later batches.
        batch.attempts++;
        retryAt=batch.attempts===2 ? now()+minute : 0;
        if (batch.attempts>=3) state.batch=null;
      }
      persist();
    } catch {
      if (!signal.aborted) phase='unavailable';
    } finally {busy=false;}
  }
  function request(action='',input={}) {
    if (action==='refresh') void run(true);
    else if (action) {
      if (!verified || action!=='feedback' || typeof input?.value!=='boolean' ||
          !['less','read'].includes(input.field)) invalid();
      const card=state.cards.find(c=>c.id===input.id);
      if (!card) invalid();
      card[input.field]=input.value;
      persist();
    }
    return snapshot();
  }
  const tick=()=>void run().then(explainSaved);
  const timer=setInterval(tick,tickMs);
  timer.unref();
  // A new process must match the original account before serving prior cards.
  state.lastAttempt=0;
  tick();
  return {request,close() {
    if (signal.aborted) return;
    clearInterval(timer);
    controller.abort();
    db.close();
  }};
}
