import crypto from 'node:crypto';
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import https from 'node:https';
import {isIPv4} from 'node:net';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {paths, root} from '../tools/paths.mjs';
import {LoginSessions, sessionDatabase, sessionLifetime} from './login-sessions.mjs';
import {createSyncDiagnostics} from './sync-diagnostics.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/icons/apple-touch-icon.png', ['icons/apple-touch-icon.png', 'image/png']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
  ['/icons/icon-512.png', ['icons/icon-512.png', 'image/png']],
]);
const audioContentTypes = new Map([
  ['.wav', 'audio/wav'], ['.webm', 'audio/webm'], ['.m4a', 'audio/mp4'],
  ['.mp4', 'audio/mp4'], ['.ogg', 'audio/ogg'], ['.mp3', 'audio/mpeg'], ['.flac', 'audio/flac'],
]);
const imageContentTypes = new Map([
  ['.avif', 'image/avif'], ['.bmp', 'image/bmp'], ['.gif', 'image/gif'],
  ['.heic', 'image/heic'], ['.heif', 'image/heif'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'], ['.tif', 'image/tiff'], ['.tiff', 'image/tiff'], ['.webp', 'image/webp'],
]);
const uploadRoot = path.join(root, 'state', 'web', 'uploads');
const maxUpload = 128 * 1024 * 1024;
const cookieName = '__Host-loom-web';
const sessionToken = /^[A-Za-z0-9_-]{43}$/;
const scrypt = promisify(crypto.scrypt);
const nameDigest = name => crypto.createHash('sha256').update(name).digest();
const assetWindow = 15 * 60 * 1000;
const assetRoute = /^\/api\/(attachment|audio)\/([A-Za-z0-9_-]{1,96})$/;
const historyPageSize = 30;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const smalltalkString = value => `'${value.replaceAll("'", "''")}'`;
const smalltalkJson = value => `(STONJSON fromString: ${smalltalkString(JSON.stringify(value))})`;

class WebError extends Error {
  constructor(status, message, uncertain = false) {
    super(message);
    this.status = status;
    this.uncertain = uncertain;
  }
}

export async function readJson(file) {
  return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

// The web server uses only the fixed selectors below. These short-lived mailbox
// files do not go through the developer command archive.
async function gt(code, timeout = 6000) {
  const ready = await readJson(path.join(paths.ipc, 'runtime-status.json')).catch(() => null);
  if (ready?.status !== 'ready') throw new WebError(503, 'Loom 尚未就绪，请稍后重试。');
  const id = `${Date.now()}-web-${crypto.randomUUID()}`;
  const inbox = path.join(paths.ipc, 'mailbox');
  const pending = path.join(inbox, `${id}.tmp`);
  const command = path.join(inbox, `${id}.st`);
  const result = path.join(paths.ipc, 'results', `${id}.json`);
  await fs.writeFile(pending, code, {flag: 'wx'});
  await fs.rename(pending, command).catch(async error => {
    await fs.unlink(pending).catch(() => {});
    throw error;
  });
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    let response;
    try { response = await readJson(result); }
    catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      await delay(50);
      continue;
    }
    await fs.unlink(result).catch(() => {});
    if (!response.ok) throw new WebError(409, String(response.message || 'Loom 暂时无法处理。').slice(0, 240));
    return response.value;
  }
  // An outstanding submit may still be using its staged files.
  reapResult(result).catch(() => {});
  throw new WebError(504, 'Loom 处理超时，请先刷新对话核对是否完成。', true);
}

async function reapResult(file) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try { await fs.unlink(file); return; }
    catch (error) { if (error.code !== 'ENOENT') return; }
    await delay(2000);
  }
}

// A read-only state poll can outlive its HTTP caller. Keep its mailbox slot
// occupied until GT has finished, so retries cannot build a second queue.
export function createStateMailbox(directory, {timeout = 6000, pollInterval = 50, retryInterval = 250,
  name = 'state-web', code = `LMWebConversation stateWithLimit: ${historyPageSize}`, acceptLate = false} = {}) {
  const readyFile = path.join(directory, 'runtime-status.json');
  let slot;
  let reading;

  function failure(status, code, message) {
    return Object.assign(new WebError(status, message), {code});
  }

  async function currentEpoch() {
    const ready = await readJson(readyFile).catch(() => null);
    const epoch = ready?.sessionControl;
    if (ready?.status !== 'ready' || typeof epoch !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(epoch)) {
      throw failure(503, 'gt_not_ready', 'Loom 尚未就绪，请稍后重试。');
    }
    return epoch;
  }

  async function exists(file) {
    try { await fs.stat(file); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }

  async function start(epoch) {
    const id = `${name}-${epoch}`;
    const inbox = path.join(directory, 'mailbox');
    const command = path.join(inbox, `${id}.st`);
    const result = path.join(directory, 'results', `${id}.json`);
    // The same GT epoch can survive a restart of just the web process.
    if (await exists(command) || await exists(result)) return {epoch, command, result, expired: true, adopted: true};
    const pending = path.join(inbox, `${id}-${crypto.randomUUID()}.tmp`);
    await fs.writeFile(pending, code, {flag: 'wx'});
    try { await fs.rename(pending, command); }
    catch (error) { await fs.unlink(pending).catch(() => {}); throw error; }
    return {epoch, command, result, expired: false};
  }

  async function completed({command, result}) {
    let response;
    try { response = await readJson(result); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      if (!(error instanceof SyntaxError)) throw error;
      // GT may be writing a receipt. Retry after its command has disappeared.
      if (await exists(command)) return null;
      response = await readJson(result).catch(error => {
        if (error instanceof SyntaxError) return {ok: false};
        throw error;
      });
    }
    if (await exists(command)) return null;
    await fs.unlink(result);
    return response ?? {ok: false};
  }

  async function readState() {
    const deadline = performance.now() + timeout;
    let epoch;
    let nextEpochCheck = 0;
    try {
      while (performance.now() < deadline) {
        const now = performance.now();
        if (now >= nextEpochCheck) {
          epoch = await currentEpoch();
          nextEpochCheck = now + Math.min(500, timeout / 2);
        }
        if (slot?.epoch !== epoch) slot = await start(epoch);
        const response = await completed(slot);
        if (response !== null) {
          const finished = slot;
          slot = undefined;
          // Overview can use a late snapshot from this process. Chat requires a fresh poll.
          if ((finished.expired && (!acceptLate || finished.adopted)) || await currentEpoch() !== finished.epoch) {
            nextEpochCheck = 0;
            continue;
          }
          if (!response?.ok) throw failure(409, 'gt_state_error', 'Loom 暂时无法读取对话状态。');
          return response.value;
        }
        await delay(Math.min(slot.expired ? retryInterval : pollInterval, Math.max(0, deadline - performance.now())));
      }
      throw failure(504, 'gt_state_timeout', 'Loom 读取对话状态超时，请稍后重试。');
    } catch (error) {
      if (slot) slot.expired = true;
      throw error;
    }
  }

  return () => reading ??= readState().finally(() => { reading = undefined; });
}

const liveBridge = {
  state: createStateMailbox(paths.ipc),
  sessionOverview: createStateMailbox(paths.ipc, {
    name: 'overview-web', code: 'LMWebConversation sessionOverview', acceptLate: true,
  }),
  history: before => gt(`LMWebConversation pageWithLimit: ${historyPageSize} before: ${before}`),
  toolbarStatus: () => gt('LMWebConversation toolbarStatus'),
  settings: () => gt('LMWebConversation settings'),
  saveSettings: values => gt(`LMWebConversation saveSettings: ${smalltalkJson(values)}`),
  newConversation: () => gt('LMWebConversation newConversation', 15_000),
  submit: (text, files) => gt(`LMWebConversation submitText: ${smalltalkJson(text)} files: ${smalltalkJson(files)}`, 30_000),
  submitAudio: (file, text, files) => gt(`LMWebConversation submitAudioFile: ${smalltalkJson(file)} text: ${smalltalkJson(text)} files: ${smalltalkJson(files)}`, 90_000),
  attachment: id => gt(`LMWebConversation attachmentInfo: ${smalltalkJson(id)}`),
  audio: id => gt(`LMWebConversation audioInfo: ${smalltalkJson(id)}`),
};

async function bodyOf(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw new WebError(413, '上传内容太大。');
  const chunks = [];
  let size = 0;
  // Keep the socket usable for the error response when rejecting the body.
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    size += chunk.length;
    if (size > limit) throw new WebError(413, '上传内容太大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function settingsFrom(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new WebError(415, '设置请求必须使用 JSON。');
  }
  const bytes = await bodyOf(request, 4096);
  let settings;
  try { settings = JSON.parse(bytes); }
  catch { throw new WebError(400, '设置请求无效。'); }
  const {threadId, model, effort, fast} = settings ?? {};
  if (![threadId, model, effort].every(value => typeof value === 'string' && value.length <= 128 && value.trim()) ||
      typeof fast !== 'boolean') {
    throw new WebError(400, '请提供会话、模型、思考强度和 Fast 设置。');
  }
  return {threadId, model, effort, fast};
}

function fileName(name) {
  const sanitized = path.win32.basename(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .trim().slice(0, 140).replace(/[. ]+$/, '');
  if (!sanitized) return '附件';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(sanitized) ? `_${sanitized}` : sanitized;
}

async function stageMessage(request, origin, bridge) {
  const type = request.headers['content-type'] || '';
  if (!type.startsWith('multipart/form-data;')) throw new WebError(415, '需要使用网页发送消息。');
  const bytes = await bodyOf(request, maxUpload);
  let form;
  try { form = await new Request(origin, {method: 'POST', headers: {'content-type': type}, body: bytes}).formData(); }
  catch { throw new WebError(400, '消息上传格式有误。'); }
  const text = form.get('text') ?? '';
  const files = form.getAll('files');
  const recordings = form.getAll('audio');
  const uploads = [...files, ...recordings];
  if (typeof text !== 'string' || recordings.length > 1 ||
      uploads.some(file => typeof file?.arrayBuffer !== 'function' || !file.size)) {
    throw new WebError(400, '消息格式无效，每条消息最多包含一段录音。');
  }
  if (!text.trim() && !uploads.length) throw new WebError(400, '请输入消息。');
  if (!uploads.length) return bridge.submit(text, []);

  await fs.mkdir(uploadRoot, {recursive: true});
  const directory = await fs.mkdtemp(path.join(uploadRoot, 'message-'));
  const staged = [];
  const subdirectories = [];
  let retain = false;
  try {
    for (const [index, file] of uploads.entries()) {
      const folder = path.join(directory, String(index));
      await fs.mkdir(folder);
      subdirectories.push(folder);
      const target = path.join(folder, fileName(file.name));
      staged.push(target);
      await fs.writeFile(target, Buffer.from(await file.arrayBuffer()), {flag: 'wx'});
    }
    return await (recordings.length
      ? bridge.submitAudio(staged.at(-1), text, staged.slice(0, -1))
      : bridge.submit(text, staged));
  } catch (error) {
    retain = error.uncertain === true;
    throw error;
  } finally {
    if (!retain) {
      await Promise.all(staged.map(file => fs.unlink(file).catch(() => {})));
      await Promise.all(subdirectories.map(folder => fs.rmdir(folder).catch(() => {})));
      await fs.rmdir(directory).catch(() => {});
    }
  }
}

function inside(directory, target) {
  const relative = path.relative(directory, target);
  return relative && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function downloadName(name) {
  return encodeURIComponent(String(name).toWellFormed()).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
}

async function serveFile(request, response, info, {audio, preview}) {
  if (!info || typeof info.path !== 'string') throw new WebError(404, '文件不可用。');
  const base = audio ? path.join(root, 'state', 'audio') : path.join(root, 'state', 'conversation');
  const [resolvedBase, resolvedPath] = await Promise.all([fs.realpath(base), fs.realpath(info.path)])
    .catch(() => { throw new WebError(404, '文件不可用。'); });
  if (!inside(resolvedBase, resolvedPath)) throw new WebError(404, '文件不可用。');
  const file = await fs.stat(resolvedPath);
  if (!file.isFile()) throw new WebError(404, '文件不可用。');
  const extension = path.extname(resolvedPath).toLowerCase();
  const type = (audio ? audioContentTypes : preview ? imageContentTypes : null)?.get(extension);
  if (preview && !type) throw new WebError(415, '此附件无法预览。');
  response.setHeader('Content-Type', type || 'application/octet-stream');
  if (!type) response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${downloadName(info.name || path.basename(resolvedPath))}`);
  let start = 0;
  let end = file.size - 1;
  const range = audio && request.headers.range;
  if (audio) response.setHeader('Accept-Ranges', 'bytes');
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(Number(match[2]), end);
    } else if (match?.[2]) start = Math.max(0, file.size - Number(match[2]));
    if (!match || !match[1] && !match[2] || !Number.isSafeInteger(start) || start > end) {
      response.setHeader('Content-Range', `bytes */${file.size}`);
      response.writeHead(416).end();
      return;
    }
    response.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
  }
  response.writeHead(range ? 206 : 200, {'Content-Length': end - start + 1});
  if (request.method === 'HEAD' || file.size === 0) { response.end(); return; }
  await pipeline(createReadStream(resolvedPath, {start, end}), response);
}

function respond(response, status, value) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'}).end(JSON.stringify(value));
}

const overviewStates = new Set(['running', 'queued', 'idle', 'unbound']);

function sameOverviewSession(previous, current) {
  return previous?.state === current.state && previous.activity?.seq === current.activity?.seq &&
    previous.activity?.text === current.activity?.text;
}

function createSessionOverview(read) {
  const versions = new Map();
  let latest;
  let pending;
  let fetchedAt = 0;

  async function refresh(channel) {
    const source = await read(channel);
    if (!Array.isArray(source)) throw new Error('Loom 返回了无效的会话总览');
    const sessions = new Map();
    for (const {id, state, activity} of source) {
      if (typeof id !== 'string' || !id || !overviewStates.has(state) || sessions.has(id) ||
          (activity != null && (!Number.isSafeInteger(activity.seq) || typeof activity.text !== 'string'))) {
        throw new Error('Loom 返回了无效的会话总览');
      }
      sessions.set(id, {id, state, activity: activity == null ? null : {seq: activity.seq, text: activity.text}});
    }
    const previous = latest?.sessions;
    if (!previous || sessions.size !== previous.size ||
        [...sessions.values()].some(session => !sameOverviewSession(previous.get(session.id), session))) {
      const version = crypto.randomBytes(12).toString('base64url');
      latest = {version, sessions};
      versions.set(version, sessions);
      if (versions.size > 16) versions.delete(versions.keys().next().value);
    }
    fetchedAt = performance.now();
  }

  return async (since, channel) => {
    if (!latest || performance.now() - fetchedAt >= 700) {
      pending ??= refresh(channel).finally(() => { pending = undefined; });
      // Finish a shared refresh even when this chat response has to leave first.
      await Promise.race([pending, delay(700, undefined, {ref: false})]);
    }
    if (!latest) return undefined;
    const {version, sessions} = latest;
    if (since === version) return undefined;
    const previous = versions.get(since);
    if (!previous) return {version, reset: true, sessions: [...sessions.values()]};
    const changed = [...sessions.values()].filter(session => !sameOverviewSession(previous.get(session.id), session));
    const removed = [...previous.keys()].filter(id => !sessions.has(id));
    const update = {version, sessions: changed};
    if (removed.length) update.removed = removed;
    return update;
  };
}

export function createHandler({origin, publicOrigin, username, passwordSalt, passwordHash, loginSessions, syncDiagnostic},
  bridge = liveBridge) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(username) ||
      typeof passwordSalt !== 'string' || !/^[0-9a-f]{32}$/i.test(passwordSalt) ||
      typeof passwordHash !== 'string' || !/^[0-9a-f]{64}$/i.test(passwordHash)) {
    throw new Error('Loom Web 登录配置无效');
  }
  const expected = Buffer.from(passwordHash, 'hex');
  const salt = Buffer.from(passwordSalt, 'hex');
  const expectedUser = nameDigest(username);
  const host = new URL(origin).host;
  const publicUrl = publicOrigin === undefined ? undefined : new URL(publicOrigin);
  if (publicUrl && (publicUrl.protocol !== 'https:' || publicUrl.origin !== publicOrigin || publicUrl.host === host)) {
    throw new Error('Loom Web 公网入口需要独立且完整的 HTTPS 源');
  }
  const assetSessions = new Map();
  const assetSecret = crypto.randomBytes(32);
  const attempts = new Map();
  const readOverview = createSessionOverview(channel =>
    observeSync('overview', channel, undefined, () => bridge.sessionOverview()));
  let cachedState;
  let pendingState;
  let fetchedAt = 0;

  async function observeSync(operation, channel, response, read) {
    const started = performance.now();
    let reported = false;
    const report = (kind, status) => {
      if (reported) return;
      reported = true;
      try { syncDiagnostic?.({operation, channel, kind, status, elapsedMs: Math.round(performance.now() - started)}); }
      catch { /* Recording a problem must never delay or change the response. */ }
    };
    const onClose = () => report('client_closed', null);
    response?.once('close', onClose);
    try {
      const value = await read();
      if (performance.now() - started >= 2000) report('slow_reply', 200);
      return value;
    } catch (error) {
      const status = error.status ?? 500;
      const kind = status === 504 ? 'gt_timeout' : status === 503 ? 'gt_unready' :
        status === 409 ? 'gt_failure' : 'server_failure';
      report(kind, status);
      throw error;
    } finally {
      response?.off('close', onClose);
    }
  }

  function authorized(request, publicRequest, requestOrigin) {
    const token = publicRequest ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization)?.[1] :
      (request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.split('=')[1];
    if (!sessionToken.test(token)) return undefined;
    const expires = loginSessions.expiry(token, requestOrigin);
    if (!expires) return undefined;
    const assetId = publicRequest
      ? crypto.createHmac('sha256', assetSecret).update(`session:${token}`).digest('base64url').slice(0, 22)
      : undefined;
    return {token, expires, assetId};
  }

  function assetSignature(assetId, expires, pathname) {
    return crypto.createHmac('sha256', assetSecret).update(`${assetId}:${expires}:${pathname}`).digest('base64url');
  }

  // Native audio controls and download links cannot send an Authorization header.
  // Share only a short-lived capability for the particular file, never the session token.
  function withAssetUrls(state, session) {
    if (!Array.isArray(state?.messages)) return state;
    const now = Date.now();
    for (const [id, entry] of assetSessions) if (entry.expires <= now) assetSessions.delete(id);
    assetSessions.set(session.assetId, session);
    const expires = Math.min(session.expires, (Math.floor(now / assetWindow) + 2) * assetWindow);
    function view(item, kind) {
      if (!item?.id) return item;
      const pathname = `/api/${kind}/${encodeURIComponent(item.id)}`;
      const signature = assetSignature(session.assetId, expires, pathname);
      return {...item, url: `${pathname}?media=${session.assetId}.${expires}.${signature}`};
    }
    return {...state, messages: state.messages.map(message => ({...message,
      ...(Array.isArray(message.attachments) ? {attachments: message.attachments.map(item => view(item, 'attachment'))} : {}),
      ...(message.audio ? {audio: view(message.audio, 'audio')} : {}),
    }))};
  }

  function authorizedAsset(request, url) {
    if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') return false;
    if (request.headers.origin && request.headers.origin !== publicOrigin) return false;
    const ticket = /^([A-Za-z0-9_-]{22})\.(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(url.searchParams.get('media'));
    if (!ticket) return false;
    const [, assetId, expires, signature] = ticket;
    const session = assetSessions.get(assetId);
    const now = Date.now();
    if (!session || session.expires <= now || Number(expires) <= now || Number(expires) > session.expires) return false;
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(assetSignature(assetId, expires, url.pathname))) &&
      Boolean(loginSessions.expiry(session.token, publicOrigin));
  }

  async function route(request, response) {
    const publicRequest = !!publicUrl && request.headers.host === publicUrl.host;
    if (!publicRequest && request.headers.host !== host) throw new WebError(421, '请从已配置的 Loom 网页地址打开。');
    const requestOrigin = publicRequest ? publicOrigin : origin;
    const url = new URL(request.url, requestOrigin);
    if (url.origin !== requestOrigin) throw new WebError(421, '请从已配置的 Loom 网页地址打开。');
    const method = request.method;
    if (method === 'POST' && (request.headers['sec-fetch-site'] === 'cross-site' ||
        ((publicRequest || request.headers.origin) && request.headers.origin !== requestOrigin))) {
      throw new WebError(403, '请求来源不匹配。');
    }

    if (method === 'GET' && assets.has(url.pathname)) {
      const [name, type] = assets.get(url.pathname);
      let content = await fs.readFile(path.join(import.meta.dirname, name));
      if (publicRequest && name === 'index.html') {
        content = content.toString('utf8').replace('<html ', '<html data-public-session="true" ');
      }
      response.writeHead(200, {'Content-Type': type}).end(content);
      return;
    }

    if (method === 'POST' && url.pathname === '/api/login') {
      const ip = `${requestOrigin}:${request.socket.remoteAddress}`;
      const now = Date.now();
      for (const [address, attempt] of attempts) if (attempt.until <= now) attempts.delete(address);
      const attempt = attempts.get(ip) || {count: 0, until: now + 60_000};
      if (attempt.count >= (publicRequest ? 24 : 8)) throw new WebError(429, '登录尝试过多，请稍后重试。');
      attempt.count++;
      attempts.set(ip, attempt);
      let value;
      try { value = JSON.parse(await bodyOf(request, 4096)); }
      catch (error) { if (error instanceof WebError) throw error; throw new WebError(400, '登录请求无效。'); }
      const candidateUser = typeof value?.username === 'string' ? value.username : '';
      const candidatePassword = typeof value?.password === 'string' ? value.password : '';
      const actual = await scrypt(candidatePassword, salt, expected.length);
      const matchesPassword = crypto.timingSafeEqual(actual, expected);
      const matchesUser = crypto.timingSafeEqual(nameDigest(candidateUser), expectedUser);
      if (!matchesPassword || !matchesUser) throw new WebError(401, '登录名或密码不正确。');
      if (attempts.get(ip) === attempt) attempts.delete(ip);
      const token = loginSessions.issue(requestOrigin);
      if (!publicRequest) {
        response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; Max-Age=${sessionLifetime}; Secure; HttpOnly; SameSite=Strict`);
      }
      respond(response, 200, publicRequest ? {ok: true, token} : {ok: true});
      return;
    }

    if (!url.pathname.startsWith('/api/')) throw new WebError(404, '找不到这个页面。');
    const file = ['GET', 'HEAD'].includes(method) ? assetRoute.exec(url.pathname) : null;
    const session = authorized(request, publicRequest, requestOrigin);
    if (!session && !(publicRequest && file && authorizedAsset(request, url))) throw new WebError(401, '请先登录。');
    const channel = publicRequest ? 'public' : 'lan';
    if (method === 'POST' && url.pathname === '/api/logout') {
      loginSessions.revoke(session.token, requestOrigin);
      assetSessions.delete(session.assetId);
      if (!publicRequest) response.setHeader('Set-Cookie', `${cookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`);
      respond(response, 200, {ok: true});
    } else if (method === 'GET' && url.pathname === '/api/state') {
      const state = await observeSync('state', channel, response, async () => {
        if (!cachedState || Date.now() - fetchedAt > 700) {
          pendingState ??= Promise.resolve().then(() => bridge.state()).then(value => {
            cachedState = value;
            fetchedAt = Date.now();
          }).finally(() => { pendingState = undefined; });
          await pendingState;
        }
        return publicRequest ? withAssetUrls(cachedState, session) : cachedState;
      });
      if (response.destroyed) return;
      const overview = url.searchParams.get('overview') === '1'
        ? await readOverview(url.searchParams.get('overviewSince'), channel).catch(() => undefined)
        : undefined;
      if (!response.destroyed) respond(response, 200, overview ? {...state, overview} : state);
    } else if (method === 'GET' && url.pathname === '/api/history') {
      const cursor = url.searchParams.get('before');
      const before = Number(cursor);
      if (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(before)) {
        throw new WebError(400, '历史消息位置无效。');
      }
      const page = await observeSync('history', channel, response, async () => {
        const value = await bridge.history(before);
        return publicRequest ? withAssetUrls(value, session) : value;
      });
      if (!response.destroyed) respond(response, 200, page);
    } else if (method === 'GET' && url.pathname === '/api/toolbar') {
      respond(response, 200, await bridge.toolbarStatus());
    } else if (method === 'GET' && url.pathname === '/api/settings') {
      respond(response, 200, await bridge.settings());
    } else if (method === 'POST' && url.pathname === '/api/settings') {
      respond(response, 200, await bridge.saveSettings(await settingsFrom(request)));
    } else if (method === 'POST' && url.pathname === '/api/new-conversation') {
      if ((await bodyOf(request, 4096)).length) throw new WebError(400, '新会话请求无需发送内容。');
      respond(response, 200, await bridge.newConversation());
    } else if (method === 'POST' && url.pathname === '/api/messages') {
      const id = await stageMessage(request, requestOrigin, bridge);
      fetchedAt = 0;
      respond(response, 201, {id});
    } else {
      if (!file) throw new WebError(404, '找不到这个内容。');
      const audio = file[1] === 'audio';
      const preview = !audio && url.searchParams.get('preview') === '1';
      const info = await (audio ? bridge.audio(file[2]) : bridge.attachment(file[2]));
      await serveFile(request, response, info, {audio, preview});
    }
  }

  return (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    route(request, response).catch(error => {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      if (!request.complete) request.resume();
      const body = {error: error instanceof WebError ? error.message : 'Loom 网页服务暂时无法处理。'};
      if (error instanceof WebError && ['gt_state_timeout', 'gt_not_ready', 'gt_state_error'].includes(error.code)) {
        body.code = error.code;
      }
      respond(response, error.status ?? 500, body);
    });
  };
}

export async function start(config) {
  const {listenAddress, port, certificate, privateKey} = config;
  if (!isIPv4(listenAddress) || !/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(listenAddress) ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Loom Web 需要本机或局域网 IPv4 地址及有效端口');
  }
  const origin = `https://${listenAddress}${port === 443 ? '' : `:${port}`}`;
  const [cert, key] = await Promise.all([fs.readFile(path.resolve(root, certificate)), fs.readFile(path.resolve(root, privateKey))]);
  await fs.mkdir(path.dirname(sessionDatabase), {recursive: true});
  const loginSessions = new LoginSessions(sessionDatabase);
  try {
    const server = https.createServer({cert, key, minVersion: 'TLSv1.2', requestTimeout: 120_000},
      createHandler({...config, origin, loginSessions, syncDiagnostic: createSyncDiagnostics(paths.logs)}));
    server.once('close', () => loginSessions.close());
    await new Promise((resolve, reject) => server.listen(port, listenAddress, resolve).once('error', reject));
    return server;
  } catch (error) {
    loginSessions.close();
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(import.meta.dirname, 'server.mjs')) {
  await start(await readJson(path.join(root, 'config', 'web.local.json')));
}
