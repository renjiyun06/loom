import {DatabaseSync} from 'node:sqlite';
import {EMBED_DIMS, EMBED_MODEL, OPENROUTER_EMBEDDINGS_URL} from '../../third_party/worldmonitor/scripts/lib/brief-dedup-consts.mjs';

const capacity = 4;

export function openWorldMonitorEmbeddings(filename, credential, fetchImpl = fetch) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS embedding_totals(
      id INTEGER PRIMARY KEY CHECK(id=1), since INTEGER NOT NULL, capacity INTEGER NOT NULL,
      calls INTEGER DEFAULT 0, succeeded INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
      interrupted INTEGER DEFAULT 0, elapsed_ms INTEGER DEFAULT 0, vectors INTEGER DEFAULT 0,
      queued INTEGER DEFAULT 0, running INTEGER DEFAULT 0);
  `);
  db.prepare(`INSERT INTO embedding_totals(id,since,capacity) VALUES(1,?,?)
    ON CONFLICT(id) DO UPDATE SET capacity=excluded.capacity,
      interrupted=interrupted+running,queued=0,running=0`).run(Date.now(), capacity);
  const queued = db.prepare('UPDATE embedding_totals SET queued=queued+1');
  const withdrawn = db.prepare('UPDATE embedding_totals SET queued=queued-1');
  const started = db.prepare('UPDATE embedding_totals SET calls=calls+1,queued=queued-1,running=running+1');
  const finished = db.prepare(`UPDATE embedding_totals SET running=running-1,
    succeeded=succeeded+?,failed=failed+?,elapsed_ms=elapsed_ms+?,vectors=vectors+?`);
  const waiting = new Set();
  const active = new Set();
  const closing = new AbortController();

  function pump() {
    while (active.size < capacity && waiting.size && !closing.signal.aborted) {
      const work = waiting.values().next().value;
      waiting.delete(work);
      work();
    }
  }

  function request(payload, clientSignal) {
    if (!credential) throw Object.assign(new Error('Embedding provider unavailable'), {status:503});
    if (payload?.model !== EMBED_MODEL || payload.dimensions !== EMBED_DIMS ||
        !Array.isArray(payload.input) || !payload.input.length || payload.input.length > 2048 ||
        !payload.input.every(s => typeof s === 'string' && s.trim()) ||
        Object.keys(payload).some(k => !['model','dimensions','input'].includes(k)))
      throw Object.assign(new Error('Invalid embedding request'), {status:400});
    if (waiting.size >= 64) throw Object.assign(new Error('Embedding queue full'), {status:429});
    const signal = AbortSignal.any([clientSignal, closing.signal, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    const received = performance.now();
    queued.run();
    return new Promise((resolve,reject) => {
      function cancelWaiting() {
        if (waiting.delete(work)) { withdrawn.run(); reject(signal.reason); }
      }
      function work() {
        signal.removeEventListener('abort',cancelWaiting);
        started.run();
        const task = forward();
        active.add(task);
        task.then(resolve,reject).finally(() => { active.delete(task); pump(); });
      }
      async function forward() {
        let vectors = 0;
        try {
          const upstream = await fetchImpl(OPENROUTER_EMBEDDINGS_URL, {
            method:'POST', redirect:'error', signal,
            headers:{Authorization:'Bearer ' + credential,'Content-Type':'application/json',
              'HTTP-Referer':'https://worldmonitor.app','X-Title':'World Monitor'},
            body:JSON.stringify(payload),
          });
          if (!upstream.ok) {
            await upstream.body?.cancel();
            throw Object.assign(new Error('Embedding provider returned an error'), {status:upstream.status});
          }
          const result = await upstream.json();
          const indices = new Set();
          if (!Array.isArray(result?.data) || result.data.length !== payload.input.length ||
              !result.data.every((row,i) => {
                const index = row?.index ?? i;
                if (!Number.isInteger(index) || index < 0 || index >= payload.input.length || indices.has(index)) return false;
                indices.add(index);
                return Array.isArray(row?.embedding) && row.embedding.length === EMBED_DIMS && row.embedding.every(Number.isFinite);
              })) throw Object.assign(new Error('Invalid embedding provider response'), {status:502});
          vectors = result.data.length;
          return result;
        } finally {
          finished.run(vectors ? 1 : 0, vectors ? 0 : 1, vectors ? Math.round(performance.now()-received) : 0, vectors);
        }
      }
      waiting.add(work);
      signal.addEventListener('abort',cancelWaiting,{once:true});
      pump();
    });
  }
  return {request, async close() {
    closing.abort();
    await Promise.allSettled([...active]);
    db.close();
  }};
}
