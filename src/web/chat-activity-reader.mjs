// The GT Codex activity view reads these items from loom_activities. The owner
// index includes historical calls whose session is recovered from bindings.
const types = new Map([
  ['dynamicToolCall', ['tool', '工具调用']],
  ['mcpToolCall', ['tool', 'MCP 工具调用']],
  ['commandExecution', ['command', '执行命令']],
  ['fileChange', ['file', '修改文件']],
  ['webSearch', ['search', '网页搜索']],
  ['reasoning', ['reasoning', '思考']],
  ['contextCompaction', ['compaction', '压缩上下文']],
  ['agentMessage', ['message', '助手消息']],
  ['plan', ['plan', '更新计划']],
  ['collabAgentToolCall', ['tool', '协作工具']],
  ['imageView', ['tool', '查看图片']],
  ['imageGeneration', ['tool', '生成图片']],
  ['subAgentActivity', ['tool', '子代理活动']],
  ['sleep', ['tool', '等待']],
  ['enteredReviewMode', ['activity', '开始审查']],
  ['exitedReviewMode', ['activity', '结束审查']],
  ['functionCallOutput', ['tool', '工具响应']],
]);
const statuses = new Map([
  ['inProgress', 'running'], ['running', 'running'], ['started', 'running'],
  ['pending', 'pending'], ['queued', 'pending'], ['waiting', 'pending'],
  ['completed', 'completed'], ['done', 'completed'], ['success', 'completed'],
  ['failed', 'failed'], ['error', 'failed'], ['interrupted', 'interrupted'],
  ['cancelled', 'interrupted'], ['canceled', 'interrupted'], ['declined', 'interrupted'],
]);
const sessionKey = '(SELECT client_key FROM loom_sessions WHERE id=:sessionId)';
const toolName = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
export const maxChatActivityPageSize = 40;
const initialRequest = "a.item_id='web-call-request' AND json_extract(a.data,'$.type')='loomActivity' AND json_extract(a.data,'$.phase')='callRequest'";
const additionalInput = "json_extract(a.data,'$.type')='loomActivity' AND json_extract(a.data,'$.phase') IN ('callSteer','callResume')";
const isRequest = `((${initialRequest}) OR (${additionalInput}))`;
const isMessage = "json_extract(a.data,'$.type')='agentMessage'";
const phase = "json_extract(a.data,'$.phase')";
const published = `c.state='completed' AND json_extract(c.result_json,'$.ok')=1
  AND length(json_extract(a.data,'$.text'))>0 AND json_extract(c.result_json,'$.text')=json_extract(a.data,'$.text')`;
const legacyFinal = `(${isMessage} AND ${phase} IS NULL AND ${published})`;
const partial = `(${isMessage} AND ${phase}='partial_answer')`;
const visible = `((a.visible=1 AND json_extract(a.data,'$.type') NOT IN ('loomActivity','userMessage')) OR ${isRequest} OR ${partial} OR ${legacyFinal})`;
// Calls in each session run serially. A historical crash may leave a 'started'
// receipt behind even though a later ask has already used the same session.
const latestSessionAsk = `(SELECT rowid FROM calls WHERE CAST(json_extract(request_json,'$.clientKey') AS TEXT)=${sessionKey}
  AND json_extract(request_json,'$.action')='ask' ORDER BY rowid DESC LIMIT 1)`;
const turnStatus = `CASE WHEN c.state='started' AND c.rowid<${latestSessionAsk} THEN 'interrupted'
  WHEN c.state='started' THEN 'running'
  WHEN json_extract(c.result_json,'$.turnStatus') IN ('interrupted','cancelled','canceled') THEN 'interrupted'
  WHEN json_extract(c.result_json,'$.ok')=0 THEN 'failed' ELSE 'completed' END`;
// Project only actual request text and public assistant replies. Tool arguments,
// results, commands, private reasoning and unpublished drafts stay in SQLite.
const summaryColumns = `(${isRequest}) AS isRequest,
  CASE WHEN json_type(a.data,'$.beforeSeq')='integer' THEN CAST(json_extract(a.data,'$.beforeSeq') AS REAL) END AS beforeSeq,
  CASE WHEN json_type(a.data,'$.snapshotOrder')='integer' THEN CAST(json_extract(a.data,'$.snapshotOrder') AS REAL) END AS snapshotOrder,
  json_extract(a.data, '$.type') AS type,
  substr(json_extract(a.data, '$.tool'), 1, 129) AS tool,
  substr(json_extract(a.data, '$.server'), 1, 129) AS server,
  substr(json_extract(a.data, '$.phase'), 1, 32) AS phase,
  substr(json_extract(a.data, '$.status'), 1, 32) AS itemStatus,
  substr(json_extract(a.data, '$.execution.status'), 1, 32) AS executionStatus,
  json_type(a.data, '$.success') AS successType,
  CASE WHEN json_type(a.data, '$.exitCode')='integer' THEN json_extract(a.data, '$.exitCode') END AS exitCode,
  substr(json_extract(a.data, '$.at'), 1, 40) AS at,
  CASE WHEN json_type(a.data, '$.durationMs') IN ('integer','real') THEN json_extract(a.data, '$.durationMs')
    WHEN json_type(a.data, '$.execution.durationMs') IN ('integer','real') THEN json_extract(a.data, '$.execution.durationMs')
  END AS durationMs`;

const columns = `a.seq, a.change_revision AS revision,
  a.call_id AS turnId, ${turnStatus} AS turnStatus,
  CASE WHEN ${initialRequest} THEN json_extract(c.request_json,'$.prompt')
    WHEN ${additionalInput} THEN json_extract(a.data,'$.text')
    WHEN ${isMessage} AND (${phase} IN ('commentary','partial_answer')
      OR (${phase}='final_answer' AND json_extract(a.data,'$.status')='completed') OR ${legacyFinal})
    THEN json_extract(a.data,'$.text') END AS text, ${summaryColumns}`;

function activityCategory(row) {
  const [kind, category] = row.isRequest ? ['request', '调用消息'] : (types.get(row.type) ?? ['activity', 'Codex 活动']);
  let title = category;
  if (kind === 'tool' && row.tool && toolName.test(row.tool)) {
    title = row.type === 'mcpToolCall' && row.server && toolName.test(row.server) ? row.server + '.' + row.tool : row.tool;
  } else if (kind === 'message') {
    if (row.phase === 'commentary' || row.phase === 'partial_answer') title = '更新进度';
    if (row.phase === 'final_answer' || (row.phase == null && row.text != null)) title = '生成回复';
  }
  return {kind, title};
}

function publicItem(row) {
  const {kind, title} = activityCategory(row);
  const states = [statuses.get(row.itemStatus), statuses.get(row.executionStatus)];
  let status = states[0] ?? states[1] ?? 'unknown';
  if (states.includes('interrupted')) status = 'interrupted';
  else if (states.includes('failed') || row.successType === 'false' || (row.exitCode != null && row.exitCode !== 0)) status = 'failed';
  const time = typeof row.at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(row.at) ? Date.parse(row.at) : NaN;
  const item = {seq: row.seq, revision: row.revision, turnId: row.turnId, turnStatus: row.turnStatus,
    kind, title, status, at: Number.isFinite(time) ? new Date(time).toISOString() : null};
  // An item recovered from a terminal snapshot can precede an item with an
  // older database key. Its key still identifies the same record in every page.
  if (Number.isSafeInteger(row.beforeSeq) && row.beforeSeq > 0 && row.beforeSeq < row.seq &&
      Number.isSafeInteger(row.snapshotOrder) && row.snapshotOrder > 0) {
    item.beforeSeq = row.beforeSeq;
    item.snapshotOrder = row.snapshotOrder;
  }
  if (kind === 'message' && ['commentary','partial_answer','final_answer'].includes(row.phase)) item.phase = row.phase;
  if (kind === 'message' && row.phase == null && row.text != null) item.phase = 'final_answer';
  if (kind === 'request') item.phase = row.phase;
  if (typeof row.text === 'string') item.text = row.text;
  if (Number.isFinite(row.durationMs) && row.durationMs >= 0) item.durationMs = Math.round(row.durationMs);
  return item;
}

// Recovered items can precede their storage key. Once the newest ordinary
// item is reached, no earlier row can sort after it.
export function createLatestActivitySummary(db) {
  const recent = db.prepare(`SELECT ${summaryColumns}, a.seq, CASE WHEN ${legacyFinal} THEN '' END AS text
    FROM loom_web_activity_owner o CROSS JOIN loom_activities a ON a.seq=o.seq
    LEFT JOIN calls c ON c.request_id=a.call_id
    WHERE o.client_key=${sessionKey} AND ${visible} ORDER BY o.seq DESC`);
  return sessionId => {
    let latest;
    for (const row of recent.iterate({sessionId})) {
      const item = publicItem(row);
      const position = item.beforeSeq ?? item.seq;
      const best = latest?.beforeSeq ?? latest?.seq ?? 0;
      if (position > best || (position === best &&
          (item.beforeSeq == null || item.snapshotOrder > latest.snapshotOrder))) latest = item;
      if (item.beforeSeq == null) break;
    }
    if (!latest) return null;
    const {seq, kind, title, status, durationMs} = latest;
    return {seq, kind, title, status, durationMs};
  };
}

export function createChatActivityReader(db) {
  const session = db.prepare('SELECT 1 FROM loom_sessions WHERE id=?');
  const hasSession = id => Boolean(session.get(id));
  const joinCall = 'LEFT JOIN calls c ON c.request_id=a.call_id';
  const owned = `EXISTS (SELECT 1 FROM loom_web_activity_owner o WHERE o.client_key=${sessionKey} AND o.seq=a.seq)`;
  const history = before => db.prepare(`SELECT ${columns}
    FROM loom_web_activity_owner o CROSS JOIN loom_activities a ON a.seq=o.seq ${joinCall}
    WHERE o.client_key=${sessionKey} ${before ? 'AND o.seq < ?' : ''} AND ${visible}
    ORDER BY o.seq DESC LIMIT ?`);
  const latest = history(false);
  const earlier = history(true);
  const head = db.prepare('SELECT change_revision AS revision, seq FROM loom_activities ORDER BY change_revision DESC, seq DESC LIMIT 1');
  const delta = db.prepare(`SELECT ${columns} FROM loom_activities a ${joinCall}
    WHERE (a.change_revision,a.seq) > (?,?) AND ${owned} AND ${visible}
    ORDER BY a.change_revision, a.seq LIMIT ?`);
  const tabDelta = db.prepare(`SELECT a.change_revision AS revision, a.seq, s.id, (${isRequest}) AS isRequest,
    json_extract(a.data,'$.type') AS type, substr(json_extract(a.data,'$.tool'),1,129) AS tool,
    substr(json_extract(a.data,'$.server'),1,129) AS server
    FROM loom_activities a CROSS JOIN loom_sessions s CROSS JOIN loom_web_activity_owner o
    ON o.seq=a.seq AND o.client_key=s.client_key ${joinCall}
    WHERE (a.change_revision,a.seq) > (?,?) AND s.id IN (SELECT value FROM json_each(?)) AND ${visible}
    ORDER BY a.change_revision,a.seq LIMIT ?`);
  const turn = db.prepare(`SELECT c.request_id AS id, json_extract(c.request_json,'$.prompt') AS prompt,
    ${turnStatus} AS status FROM calls c WHERE c.request_id=?`);
  const legacyInput = db.prepare(`SELECT json_extract(c.request_json,'$.prompt') AS prompt FROM calls c
    WHERE c.request_id=? AND NOT EXISTS (
      SELECT 1 FROM loom_activities a WHERE a.call_id=c.request_id AND a.item_id='web-call-request')`);
  const preceding = db.prepare(`SELECT ${columns} FROM loom_activities a ${joinCall}
    WHERE a.call_id=? AND a.seq<? AND ${owned} AND (${isRequest} OR (a.visible=1 AND ${isMessage}) OR ${partial} OR ${legacyFinal})
    ORDER BY a.seq`);
  function highWater() {
    const row = head.get();
    return row ? {revision: row.revision, seq: row.seq} : {revision: 0, seq: 0};
  }
  return {
    hasSession,
    page(before = null, limit = maxChatActivityPageSize, sessionId = 'main') {
      if (!Number.isInteger(limit) || limit < 1 || limit > maxChatActivityPageSize) throw new RangeError('Invalid Codex activity page size');
      db.exec('BEGIN');
      try {
        // Pin the page, its turn context and the stream handoff to one WAL snapshot.
        if (!hasSession(sessionId)) return null;
        const scope = {sessionId};
        const high = highWater();
        const rows = before === null ? latest.all(scope, limit + 1) : earlier.all(scope, before, limit + 1);
        const items = rows.slice(0, limit).reverse().map(publicItem);
        const turns = [], context = [];
        for (const id of new Set(items.map(item => item.turnId))) {
          const info = turn.get(scope, id);
          if (info) turns.push({...info});
          for (const row of preceding.iterate(scope, id, items[0].seq)) context.push(publicItem(row));
        }
        context.sort((left, right) => left.seq - right.seq);
        return {items, nextBefore: rows.length > limit ? items[0].seq : null, turns, context, cursor: high.revision + '-' + high.seq};
      } finally { db.exec('ROLLBACK'); }
    },
    highWater,
    tabChanges({revision, seq}, limit, ids) {
      return tabDelta.all(revision, seq, JSON.stringify(ids), limit).map(row => {
        const {kind, title} = activityCategory(row);
        return {revision:row.revision, seq:row.seq, id:row.id, kind, tool:kind === 'tool' ? title : undefined};
      });
    },
    changes({revision, seq}, limit = 64, sessionId = 'main') {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new RangeError('Invalid Codex activity batch size');
      const items = delta.all({sessionId}, revision, seq, limit).map(publicItem);
      // Older turns can lack an initial marker. A reconnect may first encounter
      // one of their tools, so supply the actual input on the first frame per batch.
      const seen = new Set();
      for (const item of items) {
        if (seen.has(item.turnId)) continue;
        seen.add(item.turnId);
        const input = legacyInput.get(item.turnId);
        if (typeof input?.prompt === 'string') item.prompt = input.prompt;
      }
      return items;
    },
  };
}
