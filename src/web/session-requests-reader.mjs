import {statSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const closedStates = "('delivered','notification_unknown')";
const previewLimit = 160;
// A non-BMP code point may occupy two six-character Unicode escapes in JSON.
const stringPrefixLimit = 1 + (previewLimit + 1) * 12;
// During work a staged return already survives a restart. During notification
// returned_json instead holds the acknowledgement. A transport call ID only
// identifies an attempt; the outcome and acknowledgement have separate evidence.
const hasResult = "(state='running' AND returned_json IS NOT NULL) OR (outcome='succeeded' AND result_json IS NOT NULL)";
const columns = `id, sender AS "from", recipient AS "to", state, outcome,
  (${hasResult}) AS hasResult,
  (state='delivered' OR (state='notifying' AND returned_json='true')) AS acknowledged,
  origin_call_id AS originCallId, work_call_id AS workCallId, notification_call_id AS notificationCallId,
  created_at AS createdAt, updated_at AS updatedAt,
  CASE WHEN substr(request_json,1,1)='"'
    THEN substr(request_json,1,${stringPrefixLimit})
    ELSE substr(request_json,1,${previewLimit + 1}) END AS requestPrefix`;

function requestPreview(prefix) {
  let text = prefix;
  if (prefix.startsWith('"')) {
    // The prefix may end mid-escape. Decode only complete string characters,
    // without asking SQLite or Node to parse the entire request on a list poll.
    const complete = /^"(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/.exec(prefix)[0];
    text = JSON.parse(complete + '"');
  }
  const chars = Array.from(text);
  return chars.length > previewLimit ? chars.slice(0, previewLimit).join('') + '…' : text;
}

function summary(row) {
  return {id: row.id, from: row.from, to: row.to, state: row.state, outcome: row.outcome,
    hasResult: Boolean(row.hasResult), acknowledged: Boolean(row.acknowledged),
    originCallId: row.originCallId, workCallId: row.workCallId, notificationCallId: row.notificationCallId,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    requestPreview: requestPreview(row.requestPrefix)};
}

function readSnapshot(file, empty, read) {
  if (!statSync(file, {throwIfNoEntry: false})) return empty;
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    db.exec('BEGIN');
    const initialized = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_requests'").get();
    const result = initialized ? read(db) : empty;
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

// Read active and historical rows at the same instant, even if the dispatcher
// is finishing a delivery between the two queries. rowid is submission order.
export function sessionRequestsPage(file, before, limit, watch = null) {
  const empty = {active: [], history: [], nextBefore: null};
  if (watch !== null) empty.watched = null;
  return readSnapshot(file, empty, db => {
    const active = db.prepare(`SELECT ${columns} FROM session_requests WHERE state NOT IN ${closedStates}
      ORDER BY rowid DESC`).all();
    const cursor = before === null ? '' : ' AND rowid < ?';
    const args = before === null ? [limit + 1] : [before, limit + 1];
    const history = db.prepare(`SELECT rowid AS position, ${columns} FROM session_requests
      WHERE state IN ${closedStates}${cursor} ORDER BY rowid DESC LIMIT ?`).all(...args);
    const nextBefore = history.length > limit ? history[limit - 1].position : null;
    const page = {active: active.map(summary), history: history.slice(0, limit).map(summary), nextBefore};
    // Only supplement off-page records. Keep the history cursor and page size
    // independent of selection, and never load the selected payload on polls.
    if (watch !== null && !page.active.some(row => row.id === watch) && !page.history.some(row => row.id === watch)) {
      const row = db.prepare(`SELECT ${columns} FROM session_requests WHERE id=?`).get(watch);
      page.watched = row ? summary(row) : null;
    }
    return page;
  });
}

export function sessionRequestDetail(file, id) {
  return readSnapshot(file, null, db => {
    const row = db.prepare(`SELECT ${columns}, request_json AS requestJson, error, notification_error AS notificationError,
      CASE WHEN state='running' THEN returned_json WHEN outcome='succeeded' THEN result_json END AS resultJson
      FROM session_requests WHERE id=?`).get(id);
    if (!row) return null;
    return {...summary(row), request: JSON.parse(row.requestJson),
      result: row.resultJson === null ? null : JSON.parse(row.resultJson), error: row.error, notificationError: row.notificationError};
  });
}
