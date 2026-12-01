import fs from 'node:fs/promises';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const safeId = /^[A-Za-z0-9_-]{1,96}$/;
const safeFileName = /^[^\\/:<>"|?*\x00-\x1f]+$/;

async function optionalJson(file) {
  try {
    return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function transcriptOf(job) {
  return job?.state === 'completed' && typeof job.transcript === 'string' ? job.transcript.trim() : '';
}

function recordingStatus(job, transcript) {
  if (!job) return '找不到原音';
  if (job.state === 'completed') return transcript ? null : '未识别到语音';
  if (job.state === 'failed') return typeof job.error === 'string' ? job.error || null : '转录失败';
  if (job.state === 'unknown') return '转录结果待核对';
  return null;
}

async function isPlayable(directory, name) {
  if (typeof name !== 'string' || !safeFileName.test(name) || name.endsWith('.') || name.endsWith(' ')) return false;
  try {
    return (await fs.lstat(path.join(directory, name))).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

const recordsSql = (selection) => `
  SELECT m.id, m.sequence, m.audio_id AS audioId,
    json_extract(m.data, '$.text') AS text,
    json_extract(m.data, '$.createdAt') AS createdAt,
    json_type(m.data, '$.priority') = 'true' AS priority,
    CASE WHEN json_type(m.data, '$.corrections') = 'array'
      THEN json_extract(m.data, '$.corrections') ELSE '[]' END AS corrections,
    r.id IS NOT NULL AS replied,
    json_extract(r.data, '$.text') AS replyText,
    json_extract(r.data, '$.completedAt') AS completedAt,
    COALESCE(json_extract(r.data, '$.ok'), 1) AS replyOk,
    (SELECT json_group_array(json_object('id', id, 'name', name))
      FROM (SELECT a.id, json_extract(a.data, '$.name') AS name
        FROM json_each(m.data, '$.attachmentIds') AS ids
        JOIN attachments a ON a.id = ids.value AND a.message_id = m.id
        ORDER BY ids.key)) AS attachments
  FROM (${selection}) AS m
  LEFT JOIN replies r ON r.id = m.id
  ORDER BY m.sequence`;

export function createConversationReader({directory, audioDirectory, runtimeDirectory, pageSize = 30}) {
  const count = Number.isInteger(pageSize) ? Math.max(1, Math.min(pageSize, 200)) : 50;
  const statusPath = path.join(runtimeDirectory, 'runtime-status.json');
  const activePath = path.join(runtimeDirectory, 'web-conversation-state.json');
  let database;
  let queries;

  function close() {
    database?.close();
    database = queries = undefined;
  }

  function open() {
    if (database) return;
    database = new DatabaseSync(path.join(directory, 'conversation.sqlite'), {readOnly: true});
    try {
      database.exec('PRAGMA busy_timeout = 200');
      queries = {
        latest: database.prepare(recordsSql('SELECT id, sequence, audio_id, data FROM messages ORDER BY sequence DESC LIMIT ?')),
        history: database.prepare(recordsSql('SELECT id, sequence, audio_id, data FROM messages WHERE sequence < ? ORDER BY sequence DESC LIMIT ?')),
        message: database.prepare(recordsSql('SELECT id, sequence, audio_id, data FROM messages WHERE id = ?')),
        pending: database.prepare('SELECT m.id, m.audio_id AS audioId FROM messages m WHERE NOT EXISTS (SELECT 1 FROM replies r WHERE r.id = m.id)'),
        latestReply: database.prepare('SELECT id FROM replies ORDER BY rowid DESC LIMIT 1'),
      };
    } catch (error) {
      close();
      throw error;
    }
  }

  function snapshot(before, currentId) {
    open();
    database.exec('BEGIN');
    try {
      let result;
      if (before === undefined) {
        const rows = queries.latest.all(count + 1);
        const pending = queries.pending.all();
        const latestReplyId = queries.latestReply.get()?.id ?? null;
        const activeMessageId = pending.some(row => row.id === currentId) ? currentId : null;
        const pageIds = new Set(rows.slice(Math.max(rows.length - count, 0)).map(row => row.id));
        const olderMessage = id => id && !pageIds.has(id) ? queries.message.get(id) : null;
        // The newest page stays contiguous so its history cursor and DOM reconciliation are unchanged.
        result = {rows, pending, latestReplyId, activeMessageId,
          olderActive: olderMessage(activeMessageId), olderLatestReply: olderMessage(latestReplyId)};
      } else {
        result = {rows: queries.history.all(before, count + 1)};
      }
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  async function activeMessage() {
    const [runtime, active] = await Promise.all([optionalJson(statusPath), optionalJson(activePath)]);
    return runtime?.status === 'ready' && typeof runtime.sessionControl === 'string' &&
      active?.session === runtime.sessionControl && typeof active.currentId === 'string' ? active.currentId : null;
  }

  function jobReader() {
    const jobs = new Map();
    return (audioId) => {
      if (typeof audioId !== 'string' || !safeId.test(audioId)) return null;
      if (!jobs.has(audioId)) {
        jobs.set(audioId, optionalJson(path.join(audioDirectory, audioId, 'message.json'))
          .then(job => job?.id === audioId && typeof job.state === 'string' ? job : null));
      }
      return jobs.get(audioId);
    };
  }

  async function renderRow(row, currentId, jobFor) {
    const user = {
      id: row.id + '-user', role: 'user', sequence: row.sequence, text: row.text ?? '',
      at: row.createdAt, attachments: JSON.parse(row.attachments),
      corrections: JSON.parse(row.corrections).filter(text => typeof text === 'string'),
    };
    if (!row.replied && row.id === currentId) user.processing = true;
    let canQueue = true;
    if (row.audioId != null) {
      const [job, correction] = await Promise.all([
        jobFor(row.audioId),
        safeId.test(row.id) ? optionalJson(path.join(directory, 'corrections', row.id + '.json')) : null,
      ]);
      let state = job?.state ?? 'missing';
      let transcript = transcriptOf(job);
      let error = recordingStatus(job, transcript);
      canQueue = job !== null && correction?.ok !== false && !['failed', 'unknown'].includes(state) &&
        (state !== 'completed' || Boolean(transcript));
      if (correction?.ok === true) {
        state = 'corrected';
        transcript = typeof correction.text === 'string' ? correction.text : '';
        error = null;
      } else if (correction?.ok === false) {
        state = 'correctionFailed';
        error = '纠正失败';
      } else if (!row.replied && transcript) {
        if (user.processing) state = 'correcting';
        transcript = '';
        error = null;
      }
      if (transcript) user.text = user.text ? user.text + '\n' + transcript : transcript;
      const playable = job ? await isPlayable(path.join(audioDirectory, row.audioId), job.original) : false;
      user.audio = {id: row.audioId, state, error, playable};
    }
    if (row.replied) {
      return [user, {
        id: row.id + '-assistant', role: 'assistant', sequence: row.sequence, text: row.replyText ?? '',
        at: row.completedAt, ok: Boolean(row.replyOk),
      }];
    }
    if (!user.processing && canQueue) {
      user.queued = true;
      if (row.priority) user.priority = true;
    }
    return [user];
  }

  async function renderPage(rows, currentId, jobFor) {
    const hasOlder = rows.length > count;
    const page = hasOlder ? rows.slice(1) : rows;
    const messages = (await Promise.all(page.map(row => renderRow(row, currentId, jobFor)))).flat();
    return {messages, nextBefore: hasOlder ? page[0].sequence : null};
  }

  async function state() {
    const currentId = await activeMessage();
    const {rows, pending, latestReplyId, activeMessageId, olderActive, olderLatestReply} = snapshot(undefined, currentId);
    const jobFor = jobReader();
    let busy = activeMessageId !== null || pending.some(row => row.audioId == null);
    if (!busy) {
      for (const {audioId} of pending) {
        if (transcriptOf(await jobFor(audioId))) {
          busy = true;
          break;
        }
      }
    }
    const [page, olderActiveMessages, olderLatestReplyMessages] = await Promise.all([
      renderPage(rows, activeMessageId, jobFor),
      olderActive ? renderRow(olderActive, activeMessageId, jobFor) : null,
      olderLatestReply ? renderRow(olderLatestReply, activeMessageId, jobFor) : null,
    ]);
    return {...page, activities: [], busy, latestReplyId, activeMessageId,
      ...(olderActiveMessages ? {olderActiveMessages} : {}),
      ...(olderLatestReplyMessages ? {olderLatestReplyMessages} : {})};
  }

  async function history(before) {
    if (!Number.isSafeInteger(before) || before < 1) throw new RangeError('Invalid history cursor');
    const currentId = await activeMessage();
    return renderPage(snapshot(before).rows, currentId, jobReader());
  }

  return {state, history, close};
}
