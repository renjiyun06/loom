import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {openWorldMonitorEmbeddings} from './world-monitor-embeddings.mjs';
import {newsDecision} from './world-monitor-decisions.mjs';

const tiers = new Map(Object.entries({classify: 'luna', translate: 'terra', summarize: 'terra', synthesize: 'sol'}));
const roles = new Set(['system', 'user', 'assistant']);
const fields = new Set(['operation', 'messages', 'maxTokens', 'temperature', 'topP', 'responseFormat']);
const formats = new Set(['text', 'json_object', 'json_schema']);
const maxBytes = 512 * 1024;

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalize(input) {
  if (!record(input) || Object.keys(input).some(key => !fields.has(key)) || !tiers.has(input.operation))
    throw new RequestError(400, 'Invalid operation or fields');
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 128 ||
      !input.messages.every(m => record(m) && roles.has(m.role) && typeof m.content === 'string' &&
        Object.keys(m).every(key => key === 'role' || key === 'content')) ||
      !input.messages.some(m => m.role === 'user' && m.content.trim()))
    throw new RequestError(400, 'Invalid messages');
  const payload = {operation: input.operation, messages: input.messages.map(({role, content}) => ({role, content}))};
  if ('maxTokens' in input) {
    if (!Number.isSafeInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 131072)
      throw new RequestError(400, 'Invalid maxTokens');
    payload.maxTokens = input.maxTokens;
  }
  if ('temperature' in input) {
    if (!Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2)
      throw new RequestError(400, 'Invalid temperature');
    payload.temperature = input.temperature;
  }
  if ('topP' in input) {
    if (!Number.isFinite(input.topP) || input.topP < 0 || input.topP > 1)
      throw new RequestError(400, 'Invalid topP');
    payload.topP = input.topP;
  }
  if ('responseFormat' in input) {
    const f = input.responseFormat;
    if (!(formats.has(f) || (record(f) && formats.has(f.type))))
      throw new RequestError(400, 'Invalid responseFormat');
    payload.responseFormat = f;
  }
  return payload;
}

async function readJson(request, limit = maxBytes) {
  if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw new RequestError(415, 'Expected application/json');
  if (Number(request.headers['content-length']) > limit)
    throw new RequestError(413, 'Job exceeds size limit');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, 'Job exceeds size limit');
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
  catch { throw new RequestError(400, 'Invalid JSON'); }
}

async function readJob(request) {
  const input = await readJson(request);
  const stage = input?.stage;
  // Keep routing metadata out of the original GT prompt and validator.
  if (input?.operation === 'classify' && stage === 'classify-event') delete input.stage;
  const lunaOnly = input?.operation === 'classify' && input.lunaOnly === true;
  if (lunaOnly) delete input.lunaOnly;
  const job = normalize(input);
  try { return {job, stage, lunaOnly, payload: JSON.stringify(job)}; }
  catch (error) {
    if (error instanceof RangeError) throw new RequestError(400, 'Job exceeds nesting limit');
    throw error;
  }
}

function send(response, status, data) {
  if (status === 413) response.setHeader('Connection', 'close');
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'});
  response.end(JSON.stringify(data));
}

export async function startWorldMonitorText(filename, {embeddingKey, embeddingFetch, judge} = {}) {
  const token = randomBytes(32).toString('base64url');
  const expected = Buffer.from('Bearer ' + token);
  const embeddingToken = randomBytes(32).toString('base64url');
  const embeddingAuth = Buffer.from('Bearer ' + embeddingToken);
  let embeddings;
  let db, get, insert, rejectResult;
  const deciding = new Map(), shutdown = new AbortController();
  function dispatchDecision(id, plan) {
    const task = (async () => {
      let content;
      try {
        const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(5000)]);
        const result = await judge(plan.spec, {source:plan.source,signal});
        content = JSON.stringify(plan.format(result.answers));
      } catch { /* service errors and ambiguous results share the original Luna queue */ }
      db.prepare(`UPDATE jobs SET tier=?, state=?, content=?, updated=?
        WHERE id=? AND tier='jev' AND state='queued'`)
        .run(content ? 'jev' : 'luna', content ? 'done' : 'queued', content ?? null, Date.now(), id);
    })();
    deciding.set(id,task);
    task.then(() => deciding.delete(id), () => {
      deciding.delete(id);
      console.error('World Monitor 无法保存语义决策结果。');
    });
  }
  function connect() {
    if (db) return;
    if (!existsSync(filename)) throw new RequestError(503, 'Text queue is not ready');
    const connection = new DatabaseSync(filename);
    try {
      connection.exec('PRAGMA busy_timeout=1000');
      // No GT worker owns the jev tier. Recover interrupted decisions without charging twice.
      connection.prepare("UPDATE jobs SET tier='luna' WHERE tier='jev' AND state='queued'").run();
      get = connection.prepare('SELECT state,tier,content,error,rejections FROM jobs WHERE id=?');
      insert = connection.prepare(`INSERT INTO jobs(id,tier,operation,payload,state,created,updated)
        VALUES(?,?,?,?,'queued',?,?) ON CONFLICT(id) DO NOTHING`);
      rejectResult = connection.prepare(`UPDATE jobs SET rejections=rejections+1,
        tier=CASE WHEN tier='jev' THEN 'luna' ELSE tier END,
        state=CASE rejections WHEN 0 THEN 'queued' ELSE 'failed' END,
        error=CASE rejections WHEN 0 THEN NULL ELSE 'Output rejected twice by caller' END,
        worker=NULL,content=NULL,updated=?
        WHERE id=? AND state='done' AND content=? AND rejections=?`);
      db = connection;
    } catch (error) { connection.close(); throw error; }
  }
  const server = createServer({headersTimeout: 5000, requestTimeout: 10000}, async (request, response) => {
    try {
      if (request.headers.host !== '127.0.0.1:' + server.address()?.port || request.headers.origin !== undefined ||
          request.headers['sec-fetch-site'] !== undefined) throw new RequestError(403, 'Server requests only');
      const supplied = Buffer.from(request.headers.authorization ?? '');
      const embed = request.url === '/embeddings' && request.method === 'POST';
      const auth = embed ? embeddingAuth : expected;
      if (supplied.length !== auth.length || !timingSafeEqual(supplied, auth))
        throw new RequestError(401, 'Unauthorized');
      if (embed) {
        if (!embeddings) throw new RequestError(503, 'Embedding relay unavailable');
        const cancelled = new AbortController();
        response.once('close', () => cancelled.abort());
        const payload = await readJson(request, 2*1024*1024);
        const result = await embeddings.request(payload, cancelled.signal);
        if (!response.destroyed) send(response, 200, result);
        return;
      }
      let id;
      if (request.method === 'POST' && (request.url === '/jobs' || request.url === '/jobs/lookup')) {
        const {job, stage, lunaOnly, payload} = await readJob(request);
        const {operation} = job;
        // Restricted callers must not share cached decisions with the default route.
        const prefix = lunaOnly ? 'loom-world-text-luna-v1\0' : 'loom-world-text-v1\0';
        id = createHash('sha256').update(prefix).update(payload).digest('hex');
        connect();
        if (request.url === '/jobs' && !get.get(id)) {
          const now = Date.now();
          const plan = !lunaOnly && judge && !shutdown.signal.aborted && deciding.size < 4 && newsDecision(job,stage);
          const row = insert.run(id, plan ? 'jev' : tiers.get(operation), operation, payload, now, now);
          if (row.changes && plan) dispatchDecision(id, plan);
        }
      } else if (request.method === 'POST' && /^\/jobs\/[0-9a-f]{64}\/reject$/.test(request.url)) {
        id = request.url.split('/')[2];
        const version = /^"([01])"$/.exec(request.headers['if-match'] ?? '');
        if (!version) throw new RequestError(428, 'Result version required');
        // Up to 100,000 characters from GT, including six-byte JSON escapes.
        const body = await readJson(request, 600 * 1024);
        if (!record(body) || typeof body.content !== 'string' || Object.keys(body).length !== 1)
          throw new RequestError(400, 'Expected the rejected content');
        connect();
        rejectResult.run(Date.now(), id, body.content, Number(version[1]));
      } else if (request.method === 'GET' && /^\/jobs\/[0-9a-f]{64}$/.test(request.url)) {
        id = request.url.slice('/jobs/'.length);
        connect();
      } else throw new RequestError(404, 'Unknown route');
      let row = get.get(id);
      if (!row) throw new RequestError(404, 'Unknown job');
      // A temporary database lock may have prevented dispatchDecision from saving.
      if (row.tier === 'jev' && row.state === 'queued' && !deciding.has(id)) {
        db.prepare("UPDATE jobs SET tier='luna',updated=? WHERE id=? AND tier='jev' AND state='queued'")
          .run(Date.now(),id);
        row = get.get(id);
      }
      const data = {id, tier: row.tier, state: row.state};
      if (row.state === 'done') {
        data.content = row.content;
        data.resultVersion = row.rejections;
      }
      if (row.error && ['failed', 'interrupted'].includes(row.state)) data.error = row.error;
      send(response, ['queued', 'running'].includes(row.state) ? 202 : 200, data);
    } catch (error) {
      if (!response.destroyed) send(response, error.status || 503, {error: error instanceof RequestError ? error.message : 'Model service unavailable'});
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try { if (embeddingKey !== undefined) embeddings = openWorldMonitorEmbeddings(filename,embeddingKey,embeddingFetch); }
  catch (error) { server.close(); throw error; }
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    token,
    embeddingToken,
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      shutdown.abort();
      await Promise.allSettled(deciding.values());
      await embeddings?.close();
      await closed;
      db?.close();
      db = null;
    },
  };
}
