import {statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {requestPrefixColumn, requestPreview} from './session-requests-reader.mjs';

export const maxBusinessCursorLength = 2048;
const maxTracked = 40;
const kinds = ['submitted', 'workStarted', 'result', 'returnStarted', 'acknowledged', 'deliveryUnknown'];
const selectRows = `SELECT rowid AS position, id,sender AS "from",recipient AS "to",state,outcome,
  work_call_id AS workCall,notification_call_id AS returnCall,created_at AS createdAt,updated_at AS updatedAt,
  (state='running' AND returned_json IS NOT NULL OR outcome='succeeded' AND result_json IS NOT NULL) AS hasResult,
  (state='delivered' OR state='notifying' AND returned_json IS 'true') AS acknowledged,
  ${requestPrefixColumn}
  FROM session_requests`;

function withDatabase(file, table, read) {
  if (!file || !statSync(file, {throwIfNoEntry: false})) return read(null);
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    db.exec('BEGIN');
    const present = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
    return read(present ? db : null);
  } finally { db.close(); }
}

function decode(cursor) {
  const invalid = () => { throw new RangeError('交办活动游标无效。'); };
  if (typeof cursor !== 'string' || cursor.length > maxBusinessCursorLength || !/^[A-Za-z0-9_-]+$/.test(cursor)) invalid();
  let data;
  try { data = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { invalid(); }
  const uint = n => Number.isSafeInteger(n) && n >= 0;
  if (!Array.isArray(data) || data.length !== 4 || data[0] !== 1) invalid();
  const [, position, watch, scan] = data;
  if (!uint(position) || !Array.isArray(watch) || watch.length > maxTracked) invalid();
  let previous = 0;
  for (const pair of watch) {
    if (!Array.isArray(pair) || pair.length !== 2 || !uint(pair[0]) || pair[0] <= previous || pair[0] > position ||
        !uint(pair[1]) || pair[1] > 63) invalid();
    previous = pair[0];
  }
  if (scan !== null && (!Array.isArray(scan) || scan.length !== 2 || !scan.every(uint) ||
      scan[0] > position || scan[1] > scan[0] || (scan[1] && watch.length) || previous > scan[0])) invalid();
  return {position, watch, scan};
}

function encode(position, watch, scan) {
  return Buffer.from(JSON.stringify([1, position, watch, scan])).toString('base64url');
}

function lookupReceipts(db, rows) {
  const ids = new Set(rows.flatMap(r => [r.workCall,r.returnCall]).filter(Boolean));
  if (!db || !ids.size) return new Map();
  const activities = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='loom_activities'").get();
  const query = `SELECT c.request_id AS id,
    json_extract(c.request_json,'$.activityDescription.businessId') AS businessId,
    json_extract(c.request_json,'$.activityDescription.selector') AS selector,
    ${activities ? "coalesce(json_extract(a.data,'$.at'),json_extract(c.result_json,'$.startedAt'))" :
      "json_extract(c.result_json,'$.startedAt')"} AS at
    FROM json_each(?) wanted CROSS JOIN calls c ON c.request_id=wanted.value
    ${activities ? "LEFT JOIN loom_activities a ON a.call_id=c.request_id AND a.item_id='web-call-request'" : ''}
    WHERE c.state IN ('started','completed') AND json_extract(c.request_json,'$.action')='ask'
    AND json_extract(c.request_json,'$.activityDescription.businessType')='sessionRequest'`;
  return new Map(db.prepare(query).all(JSON.stringify([...ids])).map(row => [row.id,row]));
}

function trajectory(row, receipts) {
  const events = [];
  const add = (kind, at, outcome = null) => events.push({
    key: JSON.stringify([row.id,kind]), requestId: row.id, from: row.from, to: row.to, kind, at, outcome,
  });
  const admitted = (callId, selector, kind) => {
    const receipt = receipts.get(callId);
    // An explicitly prioritized subrequest can share an unrelated outer call.
    // Its outer admission time cannot date this particular business operation.
    if (receipt?.businessId === row.id && receipt.selector === selector) add(kind, receipt.at);
  };
  add('submitted', row.createdAt);
  admitted(row.workCall, 'handleSessionRequest:', 'workStarted');
  if (row.hasResult || row.outcome) {
    // Subsequent writes replace updated_at. A transport completion timestamp
    // and the instant the business return was saved can differ.
    add('result', row.state === 'running' ? row.updatedAt : null, row.outcome ?? 'succeeded');
  }
  admitted(row.returnCall, 'receiveSessionResponse:', 'returnStarted');
  if (row.acknowledged) add('acknowledged', row.updatedAt);
  if (row.state === 'notification_unknown') add('deliveryUnknown', row.updatedAt);
  return {id: row.id, from: row.from, to: row.to, state: row.state, outcome: row.outcome,
    hasResult: Boolean(row.hasResult), acknowledged: Boolean(row.acknowledged), createdAt: row.createdAt, updatedAt: row.updatedAt,
    requestPreview: requestPreview(row.requestPrefix), events};
}

// Normal cursors contain only row positions and observed phase bits. In the
// exceptional case of many unfinished requests we sweep their rowid interval
// in bounded pages. Such pages are reconciliation: stable event keys may recur.
export function businessHandoffs(requestsFile, sessionsFile, {cursor = null, limit = 20} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('交办活动条数无效。');
  const prior = cursor === null ? null : decode(cursor);
  return withDatabase(requestsFile, 'session_requests', db => {
    if (!db) return {recent: [], events: [], cursor: cursor ?? encode(0, [], null), hasMore: false};
    const latest = db.prepare(`${selectRows} ORDER BY julianday(updated_at) DESC,rowid DESC LIMIT ?`).all(limit);
    const high = db.prepare('SELECT coalesce(max(rowid),0) AS p FROM session_requests').get().p;
    const scanning = prior?.scan != null;
    let position = prior?.position ?? high;
    let hasMore = false;
    let scan = null;
    let candidates;
    if (!prior) {
      // Pick the oldest open positions first so the overflow sweep can start
      // there without silently omitting an old request that finishes later.
      candidates = db.prepare(`${selectRows} WHERE state <> 'delivered' ORDER BY rowid LIMIT ?`).all(maxTracked + 1);
    } else if (scanning) {
      candidates = db.prepare(`${selectRows} WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?`)
        .all(prior.scan[0], position, limit + 1);
    } else {
      const additions = db.prepare(`${selectRows} WHERE rowid>? ORDER BY rowid LIMIT ?`).all(position,limit + 1);
      hasMore = additions.length > limit;
      if (hasMore) additions.pop();
      if (additions.length) position = additions.at(-1).position;
      const tracked = prior.watch.length ? db.prepare(`${selectRows}
        WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify(prior.watch.map(pair => pair[0]))) : [];
      candidates = [...tracked,...additions];
    }
    if (scanning && candidates.length > limit) { candidates.pop(); hasMore = true; }
    return withDatabase(sessionsFile, 'calls', sessions => {
      const receipts = lookupReceipts(sessions, [...latest,...candidates]);
      const recent = latest.map(row => trajectory(row, receipts));
      const events = [];
      const masks = new Map(prior?.watch);
      let watch = scanning ? prior.watch.slice() : [];
      let overflow = scanning ? prior.scan[1] : 0;
      for (const row of candidates) {
        let mask = scanning ? 0 : (masks.get(row.position) ?? 0);
        for (const event of trajectory(row, receipts).events) {
          const bit = 1 << kinds.indexOf(event.kind);
          if (prior && !(mask & bit)) events.push(event);
          mask |= bit;
        }
        if (row.state === 'delivered' && (sessions || (!row.workCall && !row.returnCall))) continue;
        if (!overflow) {
          if (watch.length < maxTracked) watch.push([row.position,mask]);
          else { overflow = watch[0][0]; watch = []; }
        }
      }
      if (scanning && hasMore) {
        scan = [candidates.at(-1).position,overflow];
      } else if (overflow) {
        // Freeze the end of this pass. New submissions fall into the next
        // pass, even while old requests remain paused across many refreshes.
        if (scanning) position = high;
        scan = [overflow - 1,0];
      } else if (scanning) {
        hasMore = high > position;
      }
      return {recent, events, cursor: encode(position, watch, scan), hasMore,
        ...(scanning ? {reconciled: true} : {})};
    });
  });
}
