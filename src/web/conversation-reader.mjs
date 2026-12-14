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

const recordsSql = (selection, hasFeedback) => `
  SELECT m.id, m.sequence, m.audio_id AS audioId,
    json_extract(m.data, '$.role') AS role,
    json_extract(m.data, '$.text') AS text,
    json_extract(m.data, '$.createdAt') AS createdAt,
    json_extract(m.data, '$.board') AS board,
    json_type(m.data, '$.priority') = 'true' AS priority,
    CASE WHEN json_type(m.data, '$.corrections') = 'array'
      THEN json_extract(m.data, '$.corrections') ELSE '[]' END AS corrections,
    r.id IS NOT NULL AS replied,
    json_type(r.data, '$.cancelled') = 'true' AS cancelled,
    json_extract(r.data, '$.text') AS replyText,
    json_extract(r.data, '$.completedAt') AS completedAt,
    COALESCE(json_extract(r.data, '$.ok'), 1) AS replyOk,
    ${hasFeedback ? '(SELECT f.data FROM reply_feedback f WHERE f.message_id = r.id)' : 'NULL'} AS feedback,
    (SELECT json_group_array(json(updateRow)) FROM (
      SELECT json_object('id', p.id, 'text', json_extract(p.data,'$.text'), 'at', json_extract(p.data,'$.createdAt'),
        'afterFinal', julianday(json_extract(p.data,'$.createdAt')) > julianday(json_extract(r.data,'$.completedAt'))) AS updateRow
      FROM messages p WHERE json_extract(p.data,'$.replyTo') = m.id ORDER BY p.sequence)) AS progress,
    (SELECT json_group_array(json_object('id', id, 'name', name))
      FROM (SELECT a.id, json_extract(a.data, '$.name') AS name
        FROM json_each(m.data, '$.attachmentIds') AS ids
        JOIN attachments a ON a.id = ids.value AND a.message_id = m.id
        ORDER BY ids.key)) AS attachments
  FROM (${selection}) AS m
  LEFT JOIN replies r ON r.id = m.id
  ORDER BY m.sequence`;

// Walk closed fences just as the chat renderer does, including longer fences around literal examples.
function* embeddedBoards(text) {
  let marker, board, lines;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker && fence) {
      marker = fence[1];
      board = fence[2].trim().split(/\s+/, 1)[0].toLowerCase() === 'loom-board';
      lines = [];
    } else if (marker && fence?.[1].startsWith(marker) && !fence[2].trim()) {
      const id = lines.join('\n').trim();
      if (board && /^[a-f0-9]{24}$/.test(id)) yield id;
      marker = null;
    } else if (marker && board) lines.push(line);
  }
}

export function createConversationReader({directory, audioDirectory, runtimeDirectory, activeFile = 'web-conversation-state.json', pageSize = 30}) {
  const count = Number.isInteger(pageSize) ? Math.max(1, Math.min(pageSize, 200)) : 50;
  const statusPath = path.join(runtimeDirectory, 'runtime-status.json');
  const activePath = path.join(runtimeDirectory, activeFile);
  let database;
  let queries, boardVersion, boardIndex;

  function close() {
    database?.close();
    database = queries = boardVersion = boardIndex = undefined;
  }

  function open() {
    if (database) return;
    database = new DatabaseSync(path.join(directory, 'conversation.sqlite'), {readOnly: true});
    try {
      database.exec('PRAGMA busy_timeout = 200');
      // Older snapshots may be read before the GT store has installed the feedback table.
      const hasFeedback = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reply_feedback'").get();
      const records = selection => database.prepare(recordsSql(selection, hasFeedback));
      const pending = `NOT EXISTS (SELECT 1 FROM replies r WHERE r.id = m.id)
        AND json_extract(m.data, '$.role') IS NOT 'assistant'`;
      queries = {
        latest: records("SELECT id, sequence, audio_id, data FROM messages WHERE json_extract(data,'$.replyTo') IS NULL ORDER BY sequence DESC LIMIT ?"),
        history: records("SELECT id, sequence, audio_id, data FROM messages WHERE json_extract(data,'$.replyTo') IS NULL AND sequence < ? ORDER BY sequence DESC LIMIT ?"),
        message: records('SELECT id, sequence, audio_id, data FROM messages WHERE id = ?'),
        version: database.prepare('PRAGMA data_version'),
        // Keep the first publication as the source, even when a reply to an older question arrives later.
        boardMessages: database.prepare(`
          SELECT m.id, COALESCE(parent.sequence, m.sequence) AS sequence, json_extract(m.data,'$.text') AS text,
            CASE WHEN julianday(json_extract(m.data,'$.createdAt')) > julianday(json_extract(r.data,'$.completedAt'))
              THEN 2 ELSE 0 END AS phase, m.sequence AS withinPhase,
            julianday(coalesce(json_extract(m.data,'$.createdAt'), json_extract(parent.data,'$.createdAt'))) AS publishedAt
          FROM messages m LEFT JOIN messages parent ON parent.id = json_extract(m.data,'$.replyTo')
          LEFT JOIN replies r ON r.id = parent.id
          WHERE instr(lower(json_extract(m.data,'$.text')), 'loom-board') > 0
            AND ((json_extract(m.data,'$.role') = 'assistant' AND json_extract(m.data,'$.replyTo') IS NULL)
              OR (parent.id IS NOT NULL AND json_extract(parent.data,'$.role') IS NOT 'assistant'))
          UNION ALL
          SELECT r.id, m.sequence, json_extract(r.data,'$.text'), 1, m.sequence,
            julianday(coalesce(json_extract(r.data,'$.completedAt'), json_extract(m.data,'$.createdAt')))
          FROM replies r JOIN messages m ON m.id = r.id
          WHERE json_extract(m.data,'$.role') IS NOT 'assistant' AND json_type(r.data,'$.cancelled') IS NOT 'true'
            AND instr(lower(json_extract(r.data,'$.text')), 'loom-board') > 0
          ORDER BY publishedAt, sequence, phase, withinPhase`),
        recentParents: database.prepare(`SELECT DISTINCT parent FROM
          (SELECT json_extract(data,'$.replyTo') AS parent FROM messages ORDER BY sequence DESC LIMIT ?)
          WHERE parent IS NOT NULL`),
        isPending: database.prepare(`SELECT 1 FROM messages m WHERE m.id = ? AND ${pending}`),
        pending: database.prepare(`SELECT m.id, m.audio_id AS audioId FROM messages m WHERE ${pending}`),
        latestReply: database.prepare('SELECT id FROM replies ORDER BY rowid DESC LIMIT 1'),
      };
    } catch (error) {
      close();
      throw error;
    }
  }

  function conversationBoards() {
    const version = queries.version.get().data_version;
    if (version !== boardVersion) {
      const first = new Map();
      for (const row of queries.boardMessages.all()) {
        for (const id of embeddedBoards(row.text)) {
          if (!first.has(id)) first.set(id, {id, messageId: row.id + '-assistant', sequence: row.sequence});
        }
      }
      boardIndex = [...first.values()];
      boardVersion = version;
    }
    return boardIndex;
  }

  function snapshot(before, {currentId, suspendedId}) {
    open();
    database.exec('BEGIN');
    try {
      const pending = before === undefined ? queries.pending.all() : null;
      const isPending = id => id && (pending ? pending.some(row => row.id === id) : queries.isPending.get(id));
      const parentPending = isPending(suspendedId);
      // A committed priority answer can become visible before the runtime writes its next snapshot.
      const activeMessageId = isPending(currentId) ? currentId : parentPending ? suspendedId : null;
      const suspendedMessageId = parentPending && activeMessageId !== suspendedId ? suspendedId : null;
      let result;
      if (before === undefined) {
        const rows = queries.latest.all(count + 1);
        const latestReplyId = queries.latestReply.get()?.id ?? null;
        const pageIds = new Set(rows.slice(Math.max(rows.length - count, 0)).map(row => row.id));
        const olderMessage = id => id && !pageIds.has(id) ? queries.message.get(id) : null;
        // The newest page stays contiguous so its history cursor and DOM reconciliation are unchanged.
        const covered = new Set([...pageIds, activeMessageId, suspendedMessageId, latestReplyId]);
        const olderProgress = queries.recentParents.all(count).filter(({parent}) => !covered.has(parent))
          .map(({parent}) => queries.message.get(parent)).filter(Boolean);
        result = {rows, boardIndex: conversationBoards(), pending, latestReplyId, olderProgress, olderActive: olderMessage(activeMessageId),
          olderSuspended: olderMessage(suspendedMessageId), olderLatestReply: olderMessage(latestReplyId)};
      } else {
        result = {rows: queries.history.all(before, count + 1)};
      }
      database.exec('COMMIT');
      return {...result, activeMessageId, suspendedMessageId};
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  async function activeMessages() {
    const [runtime, active] = await Promise.all([optionalJson(statusPath), optionalJson(activePath)]);
    if (runtime?.status !== 'ready' || typeof runtime.sessionControl !== 'string' ||
        active?.session !== runtime.sessionControl || typeof active.currentId !== 'string') return {};
    return {currentId: active.currentId,
      suspendedId: typeof active.suspendedMessageId === 'string' ? active.suspendedMessageId : null};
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

  async function renderRow(row, {activeMessageId, suspendedMessageId}, jobFor) {
    if (row.role === 'assistant') {
      return [{id: row.id + '-assistant', role: 'assistant', sequence: row.sequence,
        text: row.text ?? '', at: row.createdAt, ok: true}];
    }
    const user = {
      id: row.id + '-user', role: 'user', sequence: row.sequence, text: row.text ?? '',
      at: row.createdAt, attachments: JSON.parse(row.attachments),
      corrections: JSON.parse(row.corrections).filter(text => typeof text === 'string'),
    };
    if (row.board) user.board = JSON.parse(row.board);
    if (!row.replied && row.id === activeMessageId) user.processing = true;
    if (!row.replied && row.id === suspendedMessageId) user.waitingToResume = true;
    if (!row.replied) user.cancellable = true;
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
      if (Number.isFinite(job?.duration) && job.duration > 0) user.audio.durationSeconds = job.duration;
    }
    const messages = [user], followUps = [];
    for (const update of JSON.parse(row.progress)) {
      (update.afterFinal ? followUps : messages).push({id: update.id + '-assistant', role: 'assistant',
        replyTo: row.id, sequence: row.sequence, text: update.text, at: update.at, ok: true});
    }
    if (row.cancelled) user.cancelled = true;
    else if (row.replied) {
      messages.push({
        id: row.id + '-assistant', role: 'assistant', sequence: row.sequence, text: row.replyText ?? '',
        at: row.completedAt, ok: Boolean(row.replyOk),
        ...(row.replyOk ? {feedback: row.feedback ? JSON.parse(row.feedback) : null} : {}),
      });
    } else if (!user.processing && !user.waitingToResume && canQueue) {
      user.queued = true;
      if (row.priority) user.priority = true;
    }
    return messages.concat(followUps);
  }

  async function renderPage({rows, ...activity}, jobFor) {
    const hasOlder = rows.length > count;
    const page = hasOlder ? rows.slice(1) : rows;
    const messages = (await Promise.all(page.map(row => renderRow(row, activity, jobFor)))).flat();
    return {messages, nextBefore: hasOlder ? page[0].sequence : null};
  }

  async function state() {
    const data = snapshot(undefined, await activeMessages());
    const {pending, latestReplyId, activeMessageId, suspendedMessageId, olderActive, olderSuspended, olderLatestReply} = data;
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
    const [page, olderActiveMessages, olderSuspendedMessages, olderLatestReplyMessages, updatedGroups] = await Promise.all([
      renderPage(data, jobFor),
      olderActive ? renderRow(olderActive, data, jobFor) : null,
      olderSuspended ? renderRow(olderSuspended, data, jobFor) : null,
      olderLatestReply ? renderRow(olderLatestReply, data, jobFor) : null,
      Promise.all(data.olderProgress.map(row => renderRow(row, data, jobFor))),
    ]);
    return {...page, ...(data.boardIndex.length ? {boardIndex: data.boardIndex} : {}), activities: [], busy, latestReplyId, activeMessageId,
      ...(suspendedMessageId ? {suspendedMessageId} : {}),
      ...(olderActiveMessages ? {olderActiveMessages} : {}),
      ...(olderSuspendedMessages ? {olderSuspendedMessages} : {}),
      ...(updatedGroups.length ? {olderProgressMessages: updatedGroups.flat()} : {}),
      ...(olderLatestReplyMessages ? {olderLatestReplyMessages} : {})};
  }

  async function history(before) {
    if (!Number.isSafeInteger(before) || before < 1) throw new RangeError('Invalid history cursor');
    return renderPage(snapshot(before, await activeMessages()), jobReader());
  }

  return {state, history, close};
}
