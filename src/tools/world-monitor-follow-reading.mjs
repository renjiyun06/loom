import {discover, day, historyDays} from './world-monitor-follow-discovery.mjs';
import {enrichInWorker} from './world-monitor-follow-browser.mjs';
import {analyzeInsights, makeInsightBatch, recentNews} from './world-monitor-follow-insights.mjs';

const cycle = 15*60_000;

export function openDiscovery(db,get,set) {
  db.exec('CREATE TABLE IF NOT EXISTS reading(url TEXT PRIMARY KEY, touched INTEGER NOT NULL, doc TEXT NOT NULL); ' +
    'CREATE TABLE IF NOT EXISTS preference(target TEXT, id TEXT, value TEXT NOT NULL, PRIMARY KEY(target,id))');
  const activities = db.prepare('SELECT observed,actionAt,data FROM activity WHERE observed>=? ORDER BY observed DESC, position LIMIT 30000');
  const read = db.prepare('SELECT doc FROM reading WHERE url=?');
  const write = db.prepare('INSERT OR REPLACE INTO reading VALUES (?,?,?)');
  const load = url => JSON.parse(read.get(url)?.doc ?? '{}');
  let cache;
  const invalidate = () => { cache = null; };

  function plan(now = Date.now()) {
    if (cache && now-cache.at < 5*60_000) return cache;
    const cutoff = now-historyDays*day;
    const rows = activities.all(cutoff).map(({observed,actionAt,data})=>({...JSON.parse(data),observed,actionAt}));
    const details = new Map(db.prepare('SELECT url, doc FROM reading WHERE touched>=?').all(cutoff)
      .map(({url,doc})=>[url,JSON.parse(doc)]));
    const feedback = new Map(db.prepare('SELECT * FROM preference').all().map(p=>[p.target+':'+p.id,p.value]));
    cache = {...discover(rows,details,feedback,now,get('profile')),at:now};
    return cache;
  }

  function feedback({target,id,value} = {}, now = Date.now()) {
    if (get('state') === 'accountChanged' || !['useful','less',null].includes(value) || typeof id !== 'string' || id.length > 350) return false;
    const {posts,people,related} = plan(now).view;
    const known = target === 'person' ? [...people,...related].some(p=>p.id === id) :
      target === 'topic' ? posts.some(p=>p.kind === '问题' && p.id === id) :
      target === 'post' && [...posts,...people,...related].some(p=>p.items.some(i=>i.url === id));
    if (!known) return false;
    if (value === null) db.prepare('DELETE FROM preference WHERE target=? AND id=?').run(target,id);
    else db.prepare('INSERT OR REPLACE INTO preference VALUES (?,?,?)').run(target,id,value);
    invalidate();
    return true;
  }

  function acceptReading(urls,rows,now) {
    for (const url of urls) {
      const doc = load(url);
      const row = rows.find(item=>item.url === url);
      doc.readAt = now;
      if (row) {
        if (row.authorKey && row.author) {
          if (doc.authorKey !== row.authorKey) doc.authorFollowed = null;
          Object.assign(doc,{authorKey:row.authorKey,author:row.author});
          if (typeof row.authorFollowed === 'boolean') doc.authorFollowed = row.authorFollowed;
        }
        if (row.body) {
          // Expanding a feed excerpt is not a revision of the original.
          if (doc.body && doc.body !== row.body) {
            doc.oldBody = doc.body;
            doc.changedAt = now;
          }
          doc.body = row.body;
        }
      }
      write.run(url,now,JSON.stringify(doc));
    }
    db.prepare('DELETE FROM reading WHERE touched<?').run(now-historyDays*day);
    invalidate();
  }

  async function run({signal,synthesize,PendingError,enrich = enrichInWorker,news = recentNews}, now = Date.now()) {
    if (signal.aborted || get('state') !== 'ready' || !get('profile')) return;
    let pending = get('pendingDiscovery');
    if (pending && now-pending.at > 2*60*60_000) {
      set('pendingDiscovery',null);
      pending = null;
    }
    if (!pending) {
      // Fill missing summaries on visible cards from already captured text.
      // Do not open extra browser pages or retry a failed job between cycles.
      const due = now-(get('lastDiscovery') ?? 0) >= cycle;
      if (!due && (get('discoveryState') === 'unavailable' || now-(get('lastFrontBatch') ?? 0) < 60_000)) return;
      if (due) set('lastDiscovery',now);
      const urls = due ? plan(now).read : [];
      if (urls.length) {
        let batch;
        try { batch = await enrich(urls,signal,get('profile')); }
        catch { /* still analyze the browser's feed excerpts */ }
        if (signal.aborted || get('state') !== 'ready') return;
        if (['login','accountChanged'].includes(batch?.state)) {
          set('state',batch.state);
          return;
        }
        if (batch?.state === 'ready') acceptReading(urls,batch.rows,now);
      }
      const docs = due ? plan(now).analyze : plan(now).front;
      if (!docs.length) return;
      set('lastFrontBatch',now);
      pending = {at:now,job:makeInsightBatch(docs,news()),versions:docs.map(doc=>doc.version)};
      set('pendingDiscovery',pending);
    }
    // Replay exactly the same job across restarts. A changed excerpt or
    // updated original invalidates its own result, not the whole batch.
    set('discoveryState','pending');
    try {
      const items = await analyzeInsights(synthesize,pending.job);
      if (signal.aborted) return;
      for (const [i,doc] of pending.job.docs.entries()) {
        const {url,...insight} = items[i];
        if (url !== doc.url) throw Error('Unexpected insight');
        const current = load(url);
        // An empty reason after review is valid. Do not keep resubmitting it.
        write.run(url,now,JSON.stringify({...current,version:pending.versions[i],insight,worthReviewed:true}));
      }
      invalidate();
      set('discoveryState','ready');
    } catch (error) {
      if (signal.aborted || error instanceof PendingError) return;
      set('discoveryState','unavailable');
    }
    set('pendingDiscovery',null);
  }
  return {invalidate,feedback,run,snapshot:(now)=>({...plan(now).view,analysisState:get('discoveryState') ?? 'waiting'})};
}
