import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {createReadStream, existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import {isIPv4} from 'node:net';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';
import {paths, root} from '../tools/paths.mjs';
import {sessionBrowser} from '../tools/session-browser.mjs';
import {LoginSessions, sessionDatabase, sessionLifetime} from './login-sessions.mjs';
import {createSyncDiagnostics} from './sync-diagnostics.mjs';
import {createChatBadgeStream, createOverviewStream, readSessionIds} from './overview-stream.mjs';
import {chatTabsScope, createChatActivityStream, parseChatActivityCursor} from './chat-activity-stream.mjs';
import {maxChatActivityPageSize} from './chat-activity-reader.mjs';
import {createConversationReader} from './conversation-reader.mjs';
import {sessionRequestDetail, sessionRequestsPage, sessionRequestTopology} from './session-requests-reader.mjs';
import {readBusinessSources} from './business-sources.mjs';
import {readerView} from '../tools/world-monitor-reader.mjs';
import {readFollow, readZhihuBrief, saveFollowFeedback} from './zhihu-brief.mjs';
import {openGithubFeed} from '../tools/github-trending-store.mjs';
import {readReplyCompletions} from './reply-completions.mjs';
import {recentChats} from './recent-chats.mjs';
import {createReplyPush, validPushSubscription} from './reply-push.mjs';
import {businessHandoffs} from './business-handoffs.mjs';
import {createMermaidRenderer} from './mermaid-renderer.mjs';
import {artifactFile, artifactCounts, projectArtifacts, sessionArtifacts, withReplyArtifacts} from '../tools/project-artifacts.mjs';
import {acknowledgeBoardChanges, boardOperation, checkedBoardOperation, BoardError, pendingBoardChanges} from '../tools/chat-boards.mjs';
import {createWorkspaceBoard, listBoards, workspaceBoard, boardImage, failTurn, pendingTurns} from '../tools/board-workspace.mjs';
import {boardImageLimit} from './board-images.mjs';
import {boardWebURL} from './board-web.mjs';
import {createLinkMetadata} from './board-link-metadata.mjs';
import {machineLoad} from './machine-load.mjs';
import {decisionUsage} from '../tools/decision-usage.mjs';
import {model as decisionModel} from '../tools/jev.mjs';
import {narrationAudio} from '../tools/board-narration.mjs';
import {createArtifactPreview} from './artifact-content.mjs';
import {createDescriptionPreview} from './material-description.mjs';

const chatEntryIds = await fs.readFile(path.join(root, 'config', 'chat-entries.json'), 'utf8')
  .then(JSON.parse, error => { if (error.code === 'ENOENT') return ['main']; throw error; });

// Chromium identifies unpacked extensions by their absolute directory, and portable builds by their public key.
const extensionManifest = JSON.parse(await fs.readFile(path.join(root, 'src/browser-extension/manifest.json'), 'utf8'));
const extensionFolder = path.join(root, 'runtime/browser-extension').replace(/^[a-z]:/, drive => drive.toUpperCase());
const chatExtensionOrigins = [
  Buffer.from(extensionFolder, process.platform === 'win32' ? 'utf16le' : 'utf8'),
  Buffer.from(extensionManifest.key, 'base64'),
].map(identity => {
  const chars = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 32);
  return 'chrome-extension://' + chars.replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
});
const chatPanelAncestors = chatExtensionOrigins.join(' ');
// The toolbar overlay is a child of the current page. Its iframe allow attribute
// cannot delegate microphone access if the Loom document limits it to self.
const chatPermissions = 'microphone=(self ' + chatExtensionOrigins.map(origin => `"${origin}"`).join(' ') +
  '), camera=(), geolocation=()';

const assets = new Map([
  ...Object.entries({
    'index.html':'text/html','studio.css':'text/css','replay.js':'text/javascript','studio.js':'text/javascript',
    'handdrawn.js':'text/javascript','project-format.js':'text/javascript','vendor/three.min.js':'text/javascript','vendor/LICENSE.txt':'text/plain',
  }).map(([file,type])=>['/spatial/'+file,['spatial/'+file,type+'; charset=utf-8']]),
  ['/reply-worker.js', ['reply-worker.js', 'text/javascript; charset=utf-8']],
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/extension-badge.html', ['extension-badge.html', 'text/html; charset=utf-8']],
  ['/extension-badge.js', ['extension-badge.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/scrollbars.css', ['scrollbars.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/chat-board.mjs', ['chat-board.mjs', 'text/javascript; charset=utf-8']],
  ['/board-space.mjs', ['board-space.mjs', 'text/javascript; charset=utf-8']],
  ['/board-images.mjs', ['board-images.mjs', 'text/javascript; charset=utf-8']],
  ['/board-web.mjs', ['board-web.mjs', 'text/javascript; charset=utf-8']],
  ['/board-regions.mjs', ['board-regions.mjs', 'text/javascript; charset=utf-8']],
  ['/board-region-samples.mjs', ['board-region-samples.mjs', 'text/javascript; charset=utf-8']],
  ['/board-region.html', ['board-region.html', 'text/html; charset=utf-8']],
  ['/board-dictation.mjs', ['board-dictation.mjs', 'text/javascript; charset=utf-8']],
  ['/board-space.css', ['board-space.css', 'text/css; charset=utf-8']],
  ['/board-replay.mjs', ['board-replay.mjs', 'text/javascript; charset=utf-8']],
  ['/board-tracks.mjs', ['board-tracks.mjs', 'text/javascript; charset=utf-8']],
  ['/board-ink.mjs', ['board-ink.mjs', 'text/javascript; charset=utf-8']],
  ['/board-labels.mjs', ['board-labels.mjs', 'text/javascript; charset=utf-8']],
  ['/board-bodies.mjs', ['board-bodies.mjs', 'text/javascript; charset=utf-8']],
  ['/board-label-layout.mjs', ['board-label-layout.mjs', 'text/javascript; charset=utf-8']],
  ['/board-scene.mjs', ['board-scene.mjs', 'text/javascript; charset=utf-8']],
  ['/board-writing.mjs', ['board-writing.mjs', 'text/javascript; charset=utf-8']],
  ...Object.entries({
    'liujianmaocao.woff2': 'font/woff2', 'mashanzheng.woff2': 'font/woff2',
    'pen-paths.json': 'application/json', 'medians.json.gz': 'application/json',
    'liujianmaocao-OFL.txt': 'text/plain', 'mashanzheng-OFL.txt': 'text/plain', 'ARPHICPL.txt': 'text/plain',
  }).map(([name, type]) => {
    const file = 'vendor/board-writing/' + name;
    return ['/' + file, [file, type]];
  }),
  ['/board-diagram.mjs', ['board-diagram.mjs', 'text/javascript; charset=utf-8']],
  ...['latin', 'common', 'extended'].map(part => {
    const file = 'vendor/xiaolai-3.126/' + part + '.woff2';
    return ['/' + file, [file, 'font/woff2']];
  }),
  ['/vendor/xiaolai-3.126/OFL.txt', ['vendor/xiaolai-3.126/OFL.txt', 'text/plain; charset=utf-8']],
  ['/vendor/rough-4.6.6.mjs', ['vendor/rough-4.6.6.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/chord-geometry.mjs', ['vendor/chord-geometry.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/katex.min.js', ['node_modules/katex/dist/katex.min.js', 'text/javascript; charset=utf-8']],
  ['/artifact-viewer.js', ['artifact-viewer.js', 'text/javascript; charset=utf-8']],
  ['/code-token.js', ['code-token.js', 'text/javascript; charset=utf-8']],
  ['/business-page.js', ['business-page.js', 'text/javascript; charset=utf-8']],
  ['/business-playback.js', ['business-playback.js', 'text/javascript; charset=utf-8']],
  ['/business-components.js', ['business-components.js', 'text/javascript; charset=utf-8']],
  ['/material-index-card.js', ['material-index-card.js', 'text/javascript; charset=utf-8']],
  ['/mobius-card.js', ['mobius-card.js', 'text/javascript; charset=utf-8']],
  ['/metadata-row.js', ['metadata-row.js', 'text/javascript; charset=utf-8']],
  ['/business-canvas.js', ['business-canvas.js', 'text/javascript; charset=utf-8']],
  ['/business-depth.js', ['business-depth.js', 'text/javascript; charset=utf-8']],
  ['/business-chat-tabs.js', ['business-chat-tabs.js', 'text/javascript; charset=utf-8']],
  ['/business-scene.js', ['business-scene.js', 'text/javascript; charset=utf-8']],
  ['/vendor/three-scene.r180.js', ['vendor/three-scene.r180.js', 'text/javascript; charset=utf-8']],
  ['/business.css', ['business.css', 'text/css; charset=utf-8']],
  ['/session-activity.js', ['session-activity.js', 'text/javascript; charset=utf-8']],
  ['/phone-recommend.js', ['phone-recommend.js', 'text/javascript; charset=utf-8']],
  ['/phone-recommend.css', ['phone-recommend.css', 'text/css; charset=utf-8']],
  ['/phone-follow.js', ['phone-follow.js', 'text/javascript; charset=utf-8']],
  ['/phone-follow.css', ['phone-follow.css', 'text/css; charset=utf-8']],
  ['/world-monitor-reader.js', ['world-monitor-reader.js', 'text/javascript; charset=utf-8']],
  ['/call-queue.js', ['call-queue.js', 'text/javascript; charset=utf-8']],
  ['/pickers.js', ['pickers.js', 'text/javascript; charset=utf-8']],
  ['/voice-player.js', ['voice-player.js', 'text/javascript; charset=utf-8']],
  ['/voice-recorder.js', ['voice-recorder.js', 'text/javascript; charset=utf-8']],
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
const compress = promisify(gzip);
const runFile = promisify(execFile);
const nameDigest = name => crypto.createHash('sha256').update(name).digest();
const assetWindow = 15 * 60 * 1000;
const assetRoute = /^\/api\/(attachment|audio)\/([A-Za-z0-9_-]{1,96})$/;
const historyPageSize = 30;
const overviewFile = path.join(root, 'state', 'sessions', 'sessions.sqlite');
const sessionRequestsFile = path.join(root, 'state', 'session-requests', 'session-requests.sqlite');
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

async function readConversation(read) {
  try {
    return await read();
  } catch (error) {
    const baseCode = error.errcode & 0xff;
    const initializing = baseCode === 1 && /^no such table: (messages|replies|attachments)$/.test(error.message);
    if (error.code === 'ENOENT' || [5, 6, 14].includes(baseCode) || initializing) {
      throw Object.assign(new WebError(503, 'Loom 暂时无法读取对话，请稍后重试。'),
        {code: 'conversation_read_unavailable'});
    }
    throw error;
  }
}

const liveActions = {
  async mobiusRead(spec, signal) {
    const child = runFile('python', ['-B', '-X', 'utf8', path.join(root, 'src', 'runtime', 'mobius_reader.py')],
      {windowsHide:true, timeout:45000, maxBuffer:8 * 1024 * 1024, signal});
    child.child.stdin.on('error', () => {}); // A cancelled child may close its pipe first.
    child.child.stdin.end(JSON.stringify(spec));
    try { return JSON.parse((await child).stdout).data; }
    catch (error) {
      if (signal.aborted) throw error;
      throw new WebError(502, error.code === 1 && error.stderr?.trim() ? error.stderr.trim().slice(0, 200) : '暂时无法读取 Möbius。');
    }
  },
  businessInventory: () => gt('LMWebConversation businessInventory'),
  dispatchBoard: token => gt(`LoomBoardSpace dispatchTurn: ${smalltalkString(token)}`, 30000),
  startBoardDictation: file => gt(`LoomGtVoice startBoardDictation: ${smalltalkString(file)}`, 90000),
  boardDictation: id => gt(`LoomGtVoice boardDictation: ${smalltalkString(id)}`),
  worldTextStatus: () => gt('LoomWorldText status'),
  resizeWorldText: (group, desired) => gt(`LoomWorldText resize: ${smalltalkString(group)} to: ${desired}`, 30000),
  codeToken: () => gt('LoomCodeToken overview'),
  transferCodeToken: (target, revision) => gt(`LoomCodeToken transferTo: ${smalltalkString(target)} revision: ${revision}`),
  globalReminders: () => gt('LoomNativeCodexHost registry globalReminders'),
  saveGlobalReminders: (items, revision) => gt(`LoomNativeCodexHost registry saveGlobalReminders: ${smalltalkJson(items)} revision: ${revision}`),
  projectReminders: id => gt(`LoomNativeCodexHost registry projectRemindersFor: ${smalltalkString(id)}`),
  saveProjectReminders: (id, items, revision) => gt(`LoomNativeCodexHost registry saveProjectReminders: ${smalltalkJson(items)} for: ${smalltalkString(id)} revision: ${revision}`),
  projectSnapshot: id => gt(`LMWebConversation snapshotForProject: ${smalltalkString(id)}`),
  materialDescription: (project, material) => gt(`LMWebConversation descriptionForMaterial: ${smalltalkString(material)} inProject: ${smalltalkString(project)}`),
  jokeRuns: () => gt('LoomCanvasJokeRuns recent'),
  startJoke: id => gt(`LMWebConversation startCanvasJoke: ${smalltalkString(id)}`),
  sessionCallQueues: () => gt('LMWebConversation sessionCallQueues'),
  setSessionPaused: (id, paused) => gt(`LMWebConversation session: ${smalltalkString(id)} paused: ${paused}`),
  activityPage: (session, before) => gt(`LMWebConversation activityPageFor: ${smalltalkString(session)} before: ${before ?? 'nil'}`),
  activityDetail: (session, seq) => gt(`LMWebConversation activityDetailFor: ${smalltalkString(session)} sequence: ${seq}`),
};

function withChatSelection(board, modes, expression) {
  if (modes !== undefined) expression = `LMConversationMode withSelection: ${smalltalkJson(modes)} during: [${expression}]`;
  return board ? `LoomChatBoardInput value: ${smalltalkJson(board)} during: [${expression}]` : expression;
}

function chatActions(run) {
  return {
    callQueue: () => run('LMWebConversation callQueue'),
    toolbarStatus: () => run('LMWebConversation toolbarStatus'),
    modeSettings: () => run('LMWebConversation modeSettings'),
    selectMode: id => run(`LMWebConversation selectMode: ${smalltalkString(id)}`),
    selectModes: ids => run(`LMWebConversation selectModes: ${smalltalkJson(ids)}`),
    settings: () => run('LMWebConversation settings'),
    saveSettings: values => run(`LMWebConversation saveSettings: ${smalltalkJson(values)}`),
    newConversation: () => run('LMWebConversation newConversation', 15_000),
    submit: (text, files, priority = false, board, modes) => run(withChatSelection(board, modes, `LMWebConversation submitText: ${smalltalkJson(text)} files: ${smalltalkJson(files)} priority: ${priority === true}`), 30_000),
    submitAudio: (file, text, files, priority = false, board, modes) => run(withChatSelection(board, modes, `LMWebConversation submitAudioFile: ${smalltalkJson(file)} text: ${smalltalkJson(text)} files: ${smalltalkJson(files)} priority: ${priority === true}`), 90_000),
    prioritizeMessage: id => run(`LMWebConversation prioritizeMessage: ${smalltalkJson(id)}`),
    cancelMessage: id => run(`LMWebConversation cancelMessage: ${smalltalkJson(id)}`),
    saveReplyFeedback: (id, change) => run(`LMWebConversation saveReplyFeedback: ${smalltalkJson(change)} forMessage: ${smalltalkString(id)}`),
    attachment: id => run(`LMWebConversation attachmentInfo: ${smalltalkJson(id)}`),
    audio: id => run(`LMWebConversation audioInfo: ${smalltalkJson(id)}`),
  };
}

function conversationDirectory(id, main = path.join(root, 'state', 'conversation')) {
  return id === 'main' ? main : path.join(path.dirname(main), 'chat-sessions', id);
}

export function createLiveBridge(conversationStorage = {
  directory: path.join(root, 'state', 'conversation'),
  audioDirectory: path.join(root, 'state', 'audio'),
  runtimeDirectory: paths.ipc,
}) {
  const readers = new Map();
  function forChat(id) {
    if (!chatEntryIds.includes(id)) throw new WebError(404, '这个会话未注册 Chat 入口。');
    if (readers.has(id)) return readers.get(id).actions;
    const main = id === 'main';
    const reader = createConversationReader({...conversationStorage, pageSize: historyPageSize,
      directory: conversationDirectory(id, conversationStorage.directory),
      activeFile: main ? undefined : `web-conversation-state-${id}.json`});
    const run = main ? gt : (expression, timeout) => gt(`LMChatEntries in: ${smalltalkString(id)} do: [${expression}]`, timeout);
    const actions = {...chatActions(run),
      state: () => readConversation(() => reader.state()),
      history: before => readConversation(() => reader.history(before))};
    readers.set(id, {actions, reader});
    return actions;
  }
  return {...liveActions, ...forChat('main'), forChat,
    close() { for (const {reader} of readers.values()) reader.close(); }};
}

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

async function jsonBody(request, limit, description) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new WebError(415, `${description}请求必须使用 JSON。`);
  }
  const bytes = await bodyOf(request, limit);
  try { return JSON.parse(bytes); }
  catch { throw new WebError(400, `${description}请求无效。`); }
}

// Keep browser login and homepage collection local to the dashboard. Never
// forward the web session's headers or an arbitrary destination to the worker.
async function zhihuRecommendations(request, params, action = '') {
  if (request.method !== (action ? 'POST' : 'GET')) throw new WebError(405, '不支持的推荐流操作。');
  const target = new URL('http://127.0.0.1:3000/api/loom-zhihu-recommend' + action);
  for (const key of ['rule', 'limit', 'before', 'unread']) {
    if (params.has(key)) target.searchParams.set(key, params.get(key));
  }
  const headers = {'x-loom-follow':'1'};
  let body;
  if (action) {
    const input = await jsonBody(request, 8192, '推荐流');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WebError(400, '推荐流请求无效。');
    headers['content-type'] = 'application/json';
    body = JSON.stringify(input);
  }
  const result = await fetch(target, {method:request.method, headers, body, redirect:'error',
    signal:AbortSignal.timeout(8000)}).catch(() => null);
  const data = await result?.json().catch(() => null);
  if (result?.status === 400 && typeof data?.error === 'string') throw new WebError(400, data.error);
  if (!result?.ok || !data) throw new WebError(503, '知乎推荐暂时无法连接，请稍后重试。');
  return data;
}

async function settingsFrom(request) {
  const settings = await jsonBody(request, 4096, '设置');
  const {threadId, model, effort, fast} = settings ?? {};
  if (![threadId, model, effort].every(value => typeof value === 'string' && value.length <= 128 && value.trim()) ||
      typeof fast !== 'boolean') {
    throw new WebError(400, '请提供会话、模型、思考强度和 Fast 设置。');
  }
  return {threadId, model, effort, fast};
}

function activitySessionId(id) {
  if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id)) throw new WebError(400, '会话标识无效。');
  return id;
}

function sessionRequestsResponse(file, url) {
  const detail = url.pathname.endsWith('/detail');
  const params = url.searchParams;
  const allowed = detail ? ['id'] : ['before', 'limit', 'watch'];
  for (const key of params.keys()) {
    if (!allowed.includes(key) || params.getAll(key).length !== 1) throw new WebError(400, '交办查询参数无效。');
  }
  const id = params.get(detail ? 'id' : 'watch');
  if ((detail || id !== null) && (!id?.trim() || id.includes('\0'))) throw new WebError(400, '交办编号无效。');
  const positiveInteger = (key, fallback, max) => {
    const value = params.get(key);
    if (value === null) return fallback;
    const number = Number(value);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(number) || number > max) {
      throw new WebError(400, '交办历史分页参数无效。');
    }
    return number;
  };
  const before = positiveInteger('before', null, Number.MAX_SAFE_INTEGER);
  const limit = positiveInteger('limit', 30, 100);
  let value;
  try { value = detail ? sessionRequestDetail(file, id) : sessionRequestsPage(file, before, limit, id); }
  catch { throw new WebError(503, '交办记录暂时无法读取，请稍后重试。'); }
  if (!value) throw new WebError(404, '找不到这条交办记录。');
  return value;
}

function targetMessageId(value) {
  const id = value?.messageId;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(id)) throw new WebError(400, '消息 ID 无效。');
  return id;
}

function fileName(name) {
  const sanitized = path.win32.basename(name).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .trim().slice(0, 140).replace(/[. ]+$/, '');
  if (!sanitized) return '附件';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(sanitized) ? `_${sanitized}` : sanitized;
}

const dictationLimit=32*1024*1024;
async function stageDictation(contentType,read,bridge) {
  const type=(contentType || '').split(';')[0].trim().toLowerCase();
  const ext=new Map([['audio/webm','webm'],['audio/mp4','m4a'],['audio/ogg','ogg'],
    ['audio/wav','wav'],['audio/mpeg','mp3'],['audio/x-m4a','m4a']]).get(type);
  if (!ext) throw new WebError(415,'请选择 WebM、M4A、OGG、WAV 或 MP3 录音。');
  const bytes=await read();
  if (bytes.length>dictationLimit) throw new WebError(413,'录音过长，请缩短后重试。');
  if (!bytes.length) throw new WebError(400,'没有录到声音。');
  await fs.mkdir(uploadRoot,{recursive:true});
  const file=path.join(uploadRoot,'dictation-'+crypto.randomUUID()+'.'+ext);
  await fs.writeFile(file,bytes,{flag:'wx'});
  try { return await bridge.startBoardDictation(file); }
  finally { await fs.unlink(file).catch(()=>{}); }
}

async function submitBoardRecording(request,origin,bridge,directory,session,id) {
  const bytes=await bodyOf(request,dictationLimit+192*1024);
  let form,selection;
  try {
    form=await new Request(origin,{method:'POST',headers:{'content-type':request.headers['content-type']},body:bytes}).formData();
    selection=JSON.parse(form.get('selection'));
  } catch {throw new WebError(400,'画板录音格式无效。');}
  const audio=form.get('audio');
  if (!selection || typeof selection!=='object' || Array.isArray(selection) ||
      form.getAll('selection').length!==1 || form.getAll('audio').length!==1 || !(audio instanceof Blob))
    throw new WebError(400,'画板录音格式无效。');
  const {submittedAt}=workspaceBoard(directory,session,id,'prepareVoice',selection);
  const {audioId}=await stageDictation(audio.type,async()=>Buffer.from(await audio.arrayBuffer()),bridge);
  return workspaceBoard(directory,session,id,'submit',selection,{audioId,submittedAt});
}

async function stageMessage(request, origin, bridge, resolveBoards) {
  const type = request.headers['content-type'] || '';
  if (!type.startsWith('multipart/form-data;')) throw new WebError(415, '需要使用网页发送消息。');
  const bytes = await bodyOf(request, maxUpload);
  let form;
  try { form = await new Request(origin, {method: 'POST', headers: {'content-type': type}, body: bytes}).formData(); }
  catch { throw new WebError(400, '消息上传格式有误。'); }
  const text = form.get('text') ?? '';
  const files = form.getAll('files');
  const recordings = form.getAll('audio');
  const priorities = form.getAll('priority');
  const refs = form.getAll('board');
  let ref;
  if (refs.length) {
    try { if (refs.length === 1 && typeof refs[0] === 'string' && refs[0].length < 262144) ref = JSON.parse(refs[0]); } catch {}
    if (!ref || !Number.isSafeInteger(ref.revision)) throw new WebError(400, '消息画板引用无效。');
  }
  const uploads = [...files, ...recordings];
  if (typeof text !== 'string' || recordings.length > 1 ||
      uploads.some(file => typeof file?.arrayBuffer !== 'function' || !file.size)) {
    throw new WebError(400, '消息格式无效，每条消息最多包含一段录音。');
  }
  if (priorities.length > 1 || (priorities.length === 1 && priorities[0] !== '1')) {
    throw new WebError(400, '消息优先级无效。');
  }
  const priority = priorities.length === 1;
  if (!text.trim() && !uploads.length) throw new WebError(400, '请输入消息。');
  let shownChanges;
  if (form.has('boardChanges')) {
    try {
      const value = form.get('boardChanges');
      if (typeof value !== 'string' || value.length > 262144) throw Error();
      const entries = JSON.parse(value);
      shownChanges = new Map(entries.map(({id, revision}) => {
        if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || !Number.isSafeInteger(revision) || revision < 1) throw Error();
        return [id, revision];
      }));
    } catch { throw new WebError(400, '待发送的画板改动无效。'); }
  }
  const board = resolveBoards(ref, shownChanges);
  let context = board ? [board] : [];
  if (form.has('modes')) {
    const values = form.getAll('modes');
    let ids;
    if (values.length === 1 && typeof values[0] === 'string' && values[0].length <= 512) {
      try { ids = JSON.parse(values[0]); } catch {}
    }
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new WebError(400, '消息的对话模式无效。');
    context = [board, ids];
  }
  if (!uploads.length) return bridge.submit(text, [], priority, ...context);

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
      ? bridge.submitAudio(staged.at(-1), text, staged.slice(0, -1), priority, ...context)
      : bridge.submit(text, staged, priority, ...context));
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

async function serveFile(request, response, info, {audio, preview, chatId}) {
  if (!info || typeof info.path !== 'string') throw new WebError(404, '文件不可用。');
  const base = audio ? path.join(root, 'state', 'audio') : conversationDirectory(chatId);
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

async function readSnapshot(cache, read, maxAge = 700) {
  if (!cache.value || Date.now() - cache.fetchedAt > maxAge) {
    cache.pending ??= Promise.resolve().then(read).then(value => {
      cache.value = value;
      cache.fetchedAt = Date.now();
    }).finally(() => { cache.pending = undefined; });
    await cache.pending;
  }
  return cache.value;
}

export function createHandler({origin, publicOrigin, username, passwordSalt, passwordHash, loginSessions, syncDiagnostic, replyPush,
  overviewDatabase = overviewFile, sessionRequestsDatabase = sessionRequestsFile, businessRoot = root, mermaid,
  linkMetadata = createLinkMetadata(businessRoot)}, bridge = createLiveBridge()) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(username) ||
      typeof passwordSalt !== 'string' || !/^[0-9a-f]{32}$/i.test(passwordSalt) ||
      typeof passwordHash !== 'string' || !/^[0-9a-f]{64}$/i.test(passwordHash)) {
    throw new Error('Loom Web 登录配置无效');
  }
  const expected = Buffer.from(passwordHash, 'hex');
  function registeredSessions() {
    try { return readSessionIds(overviewDatabase); }
    catch { throw new WebError(503, '会话列表暂时无法读取，请稍后重试。'); }
  }
  const salt = Buffer.from(passwordSalt, 'hex');
  const expectedUser = nameDigest(username);
  const host = new URL(origin).host;
  const loopbackPanel = origin.startsWith('http://127.0.0.1:');
  const publicUrl = publicOrigin === undefined ? undefined : new URL(publicOrigin);
  if (publicUrl && (loopbackPanel || publicUrl.protocol !== 'https:' || publicUrl.origin !== publicOrigin || publicUrl.host === host)) {
    throw new Error('Loom Web 公网入口需要独立且完整的 HTTPS 源');
  }
  // Cookies would be sent to unrelated services on other loopback ports.
  // Use the existing origin-bound bearer flow, with a separate session for this port.
  const tokenOrigin = loopbackPanel ? origin : publicOrigin;
  const assetSessions = new Map();
  const assetSecret = crypto.randomBytes(32);
  const attempts = new Map();
  const overview = createOverviewStream(overviewDatabase);
  const chatBadge = createChatBadgeStream(overviewDatabase, chatEntryIds);
  const chatActivity = createChatActivityStream(overviewDatabase, {tabIds:chatEntryIds});
  const stateCaches = new Map();
  const queueCaches = new Map();
  function cacheFor(map, id) {
    if (!map.has(id)) map.set(id, {});
    return map.get(id);
  }
  let sessionQueuesCache = {};
  const inventoryCache = {};
  let worldTextCache = {};
  const decisionCache = {};
  const indexOverviewCache = {};
  const indexActivityCache = {};
  const indexQuotaCache = {};
  const artifactDatabase = artifactFile(businessRoot);
  const previews = createArtifactPreview(artifactDatabase, loginSessions);
  const hasWorldMonitor = existsSync(path.join(businessRoot, 'runtime/worldmonitor/dependencies.ready'));
  const descriptions = createDescriptionPreview(loginSessions);

  async function readIndex(mode, project = '', value = '', offset = '0') {
    try {
      const script = path.join(root, 'src', 'tools', 'material_index_view.py');
      const {stdout} = await runFile('python', ['-B','-X','utf8',script,businessRoot,mode,project,value,offset],
        {windowsHide:true, timeout:20000, maxBuffer:16 * 1024 * 1024});
      return JSON.parse(stdout);
    } catch {
      throw new WebError(503, '暂时无法读取资料索引。');
    }
  }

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
    response.once('close', onClose);
    try {
      const value = await read();
      if (performance.now() - started >= 2000) report('slow_reply', 200);
      return value;
    } catch (error) {
      const status = error.status ?? 500;
      const kind = error.code === 'conversation_read_unavailable' ? 'storage_unavailable' :
        status === 504 ? 'gt_timeout' : status === 503 ? 'gt_unready' :
        status === 409 ? 'gt_failure' : 'server_failure';
      report(kind, status);
      throw error;
    } finally {
      response.off('close', onClose);
    }
  }

  function authorized(request, tokenRequest, requestOrigin) {
    const token = tokenRequest ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization)?.[1] :
      (request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.split('=')[1];
    if (!sessionToken.test(token)) return undefined;
    const expires = loginSessions.expiry(token, requestOrigin);
    if (!expires) return undefined;
    const assetId = tokenRequest
      ? crypto.createHmac('sha256', assetSecret).update(`session:${token}`).digest('base64url').slice(0, 22)
      : undefined;
    return {token, expires, assetId};
  }

  function assetSignature(assetId, expires, pathname) {
    return crypto.createHmac('sha256', assetSecret).update(`${assetId}:${expires}:${pathname}`).digest('base64url');
  }

  // Native audio controls and download links cannot send an Authorization header.
  // Share only a short-lived capability for the particular file, never the session token.
  function withAssetUrls(state, session, prefix = '/api') {
    if (!Array.isArray(state?.messages)) return state;
    const now = Date.now();
    for (const [id, entry] of assetSessions) if (entry.expires <= now) assetSessions.delete(id);
    assetSessions.set(session.assetId, session);
    const expires = Math.min(session.expires, (Math.floor(now / assetWindow) + 2) * assetWindow);
    function view(item, kind) {
      if (!item?.id) return item;
      const pathname = `${prefix}/${kind}/${encodeURIComponent(item.id)}`;
      const signature = assetSignature(session.assetId, expires, pathname);
      return {...item, url: `${pathname}?media=${session.assetId}.${expires}.${signature}`};
    }
    const withMedia = messages => messages.map(message => ({...message,
      ...(Array.isArray(message.attachments) ? {attachments: message.attachments.map(item => view(item, 'attachment'))} : {}),
      ...(message.audio ? {audio: view(message.audio, 'audio')} : {}),
    }));
    const {messages, olderActiveMessages, olderSuspendedMessages, olderLatestReplyMessages, olderProgressMessages} = state;
    return {...state, messages: withMedia(messages),
      ...(olderActiveMessages ? {olderActiveMessages: withMedia(olderActiveMessages)} : {}),
      ...(olderSuspendedMessages ? {olderSuspendedMessages: withMedia(olderSuspendedMessages)} : {}),
      ...(olderProgressMessages ? {olderProgressMessages: withMedia(olderProgressMessages)} : {}),
      ...(olderLatestReplyMessages ? {olderLatestReplyMessages: withMedia(olderLatestReplyMessages)} : {})};
  }

  function authorizedAsset(request, url) {
    if (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') return false;
    if (request.headers.origin && request.headers.origin !== tokenOrigin) return false;
    const ticket = /^([A-Za-z0-9_-]{22})\.(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(url.searchParams.get('media'));
    if (!ticket) return false;
    const [, assetId, expires, signature] = ticket;
    const session = assetSessions.get(assetId);
    const now = Date.now();
    if (!session || session.expires <= now || Number(expires) <= now || Number(expires) > session.expires) return false;
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(assetSignature(assetId, expires, url.pathname))) &&
      Boolean(loginSessions.expiry(session.token, tokenOrigin));
  }

  async function route(request, response) {
    const publicRequest = !!publicUrl && request.headers.host === publicUrl.host;
    if (!publicRequest && request.headers.host !== host) throw new WebError(421, '请从已配置的 Loom 网页地址打开。');
    const requestOrigin = publicRequest ? publicOrigin : origin;
    const tokenRequest = requestOrigin === tokenOrigin;
    const url = new URL(request.url, requestOrigin);
    if (url.origin !== requestOrigin) throw new WebError(421, '请从已配置的 Loom 网页地址打开。');
    const method = request.method;
    if (url.pathname.startsWith('/material-description/') && ['GET','HEAD'].includes(method)) {
      await descriptions.serve(request,response,url);
      return;
    }
    if (url.pathname.startsWith('/artifact-content/') && ['GET','HEAD'].includes(method)) {
      await previews.serve(request,response,url);
      return;
    }
    if (method === 'POST' && (request.headers['sec-fetch-site'] === 'cross-site' ||
        ((tokenRequest || request.headers.origin) && request.headers.origin !== requestOrigin))) {
      throw new WebError(403, '请求来源不匹配。');
    }

    // A separate path lets relative module imports share the popup's cache policy.
    // Only static files in the asset map can be served under this prefix.
    const panelAsset = /^\/extension-chat(\/.+\.(?:css|m?js|png))$/.exec(url.pathname)?.[1];
    const asset = assets.get(panelAsset ?? url.pathname);
    if (method === 'GET' && asset) {
      const [name, type] = asset;
      const extensionView = name === 'index.html' && url.searchParams.get('view') === 'extension-chat';
      if (name === 'index.html' && !extensionView) response.setHeader('Permissions-Policy', chatPermissions);
      if (extensionView || name === 'extension-badge.html') {
        response.setHeader('Content-Security-Policy', response.getHeader('Content-Security-Policy')
          .replace("frame-ancestors 'none'", 'frame-ancestors ' + chatPanelAncestors));
      }
      if (name === 'spatial/index.html') response.setHeader('Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'none'");
      // Only this empty host runs authored HTML. Keep it opaque even if opened directly.
      if (name === 'board-region.html') {
        response.setHeader('Content-Security-Policy',
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
          "img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; frame-ancestors 'self'; form-action 'none'");
        response.setHeader('Permissions-Policy', 'microphone=(), camera=(), geolocation=(), display-capture=(), fullscreen=()');
      }
      let content = await fs.readFile(path.join(import.meta.dirname, name));
      if (name === 'index.html') {
        if (hasWorldMonitor) content = content.toString('utf8').replace('<html ', '<html data-world-monitor ');
        const frames = "frame-src 'self'" + (hasWorldMonitor ? ' http://127.0.0.1:3000' : '');
        response.setHeader('Content-Security-Policy', response.getHeader('Content-Security-Policy') + '; ' + frames);
      }
      if (name === 'spatial/index.html' && url.searchParams.get('view') === 'board')
        content = content.toString('utf8').replace('<html ', '<html class="inline-board" ');
      if (tokenRequest && (name === 'index.html' || name === 'extension-badge.html')) {
        content = content.toString('utf8').replace('<html ', '<html data-public-session="true" ');
      }
      if (extensionView) {
        content = content.toString('utf8')
          .replace(/(src|href)="(\/[^"?]+\.(?:css|js|png))"/g, '$1="/extension-chat$2"')
          .replace('</head>', '<link rel="modulepreload" href="/extension-chat/business-chat-tabs.js"></head>');
      }
      if (extensionView || panelAsset) {
        response.setHeader('Cache-Control', 'private, max-age=300');
        if (type.startsWith('text/')) {
          response.setHeader('Vary', 'Accept-Encoding');
          if (request.headers['accept-encoding']?.split(',').some(value => value.trim() === 'gzip')) {
            content = await compress(content, {level: 4});
            response.setHeader('Content-Encoding', 'gzip');
          }
        }
      }
      if (name.endsWith('.json.gz')) response.setHeader('Content-Encoding', 'gzip');
      if (type === 'font/woff2') response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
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
      if (!tokenRequest) {
        response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; Max-Age=${sessionLifetime}; Secure; HttpOnly; SameSite=Strict`);
      }
      respond(response, 200, tokenRequest ? {ok: true, token} : {ok: true});
      return;
    }

    if (!url.pathname.startsWith('/api/')) throw new WebError(404, '找不到这个页面。');
    const scoped = /^\/api\/chat\/([^/]+)\/(.+)$/.exec(url.pathname);
    const chatId = scoped?.[1] ?? 'main';
    const routePath = scoped ? '/api/' + scoped[2] : url.pathname;
    const file = ['GET', 'HEAD'].includes(method) ? assetRoute.exec(routePath) : null;
    const session = authorized(request, tokenRequest, requestOrigin);
    if (!session && !(tokenRequest && file && authorizedAsset(request, url))) throw new WebError(401, '请先登录。');
    if (scoped && (!chatEntryIds.includes(chatId) || (!file && ![
      'state','history','messages','messages/promote','messages/cancel','messages/feedback','settings','mode','toolbar','new-conversation','call-queue','boards'
    ].includes(scoped[2])))) throw new WebError(404, '找不到这个对话入口。');
    const chat = scoped ? bridge.forChat(chatId) : bridge;
    url.pathname = routePath;
    const recommendation = /^\/api\/zhihu\/recommend(\/(?:preview|save|delete|read))?$/.exec(routePath);
    const channel = publicRequest ? 'public' : 'lan';
    if (method === 'GET' && ['/api/sessions', '/api/overview/events', '/api/chat-activity/events', '/api/chat-activity',
      '/api/activity', '/api/activity/detail', '/api/call-queue', '/api/session-call-queues', '/api/code-token',
      '/api/session-requests', '/api/session-requests/detail', '/api/session-requests/topology',
      '/api/business/sources', '/api/business/recent-chats', '/api/business/handoffs', '/api/business/project-snapshot', '/api/business/joke-runs', '/api/business/session-browsers', '/api/business/material-index', '/api/business/global-reminders', '/api/business/project-reminders',
      '/api/world-monitor/status', '/api/world-monitor/reader', '/api/zhihu/brief', '/api/zhihu/recommend', '/api/github/trending',
      '/api/artifacts', '/api/artifacts/open', '/api/business/material-description', '/api/business/mobius', '/api/reply-completions'].includes(url.pathname) &&
        (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== requestOrigin))) {
      throw new WebError(403, '请求来源不匹配。');
    }
    const dictation=/^\/api\/board-dictation(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname);
    if (dictation) {
      if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== requestOrigin))
        throw new WebError(403,'请求来源不匹配。');
      if (method==='POST' && !dictation[1])
        return respond(response,202,await stageDictation(request.headers['content-type'],()=>bodyOf(request,dictationLimit),bridge));
      if (method==='GET' && dictation[1]) return respond(response,200,await bridge.boardDictation(dictation[1]));
      throw new WebError(405,'不支持的转写操作。');
    }
    if (url.pathname === '/api/board-space' || url.pathname.startsWith('/api/board-space/')) {
      if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== requestOrigin))
        throw new WebError(403,'请求来源不匹配。');
      if (url.pathname==='/api/board-space/machine-load' && method==='GET')
        return respond(response,200,machineLoad());
      if (method==='GET' && ['/api/board-space','/api/board-space/archived'].includes(url.pathname))
        return respond(response,200,{boards:listBoards(businessRoot,url.pathname.endsWith('/archived'))});
      if (url.pathname==='/api/board-space' && method==='POST') {
        const data=await jsonBody(request,2048,'画板');
        const title=typeof data?.title==='string' ? data.title.trim() : '';
        if (!title || title.length>160) throw new WebError(400,'请填写不超过 160 个字符的画板标题。');
        if (!registeredSessions().includes(data.session)) throw new WebError(400,'请选择已登记的 Loom 会话。');
        return respond(response,201,await createWorkspaceBoard(businessRoot,data.session,{title,marks:[]}));
      }
      if (url.pathname === '/api/board-space/link-metadata' && method === 'POST') {
        const data = await jsonBody(request, 16384, '网页卡片');
        const target = boardWebURL(data?.url);
        if (!target) throw new WebError(400, '请使用不含登录信息的 HTTP 或 HTTPS 网址。');
        return respond(response, 200, await linkMetadata(target, data.resolve === true));
      }
      const image = /^\/api\/board-space\/([\w.-]+)\/([a-f0-9]{24})\/images(?:\/([a-f0-9]{64}))?$/.exec(url.pathname);
      if (image) {
        const [,session,id,asset]=image;
        if (method==='GET' && asset) {
          const png=boardImage(businessRoot,session,id,{asset});
          response.writeHead(200,{'Content-Type':'image/png','Content-Length':png.length}).end(png);
          return;
        }
        if (method!=='POST' || asset) throw new WebError(405,'不支持的画板图片操作。');
        if (request.headers['content-type']!=='image/png') throw new WebError(415,'请上传 PNG 图片。');
        const png=await bodyOf(request,boardImageLimit);
        return respond(response,200,boardImage(businessRoot,session,id,{png}));
      }
      const route = /^\/api\/board-space\/([\w.-]+)\/([a-f0-9]{24})(?:\/(submit|status|archive|restore|zoom-lock))?$/.exec(url.pathname);
      if (!route) throw new WebError(404,'找不到画板。');
      const action = route[3] || (method === 'GET' ? 'read' : 'save');
      if (method !== (['read','status'].includes(action) ? 'GET' : 'POST')) throw new WebError(405,'不支持的画板操作。');
      let receipt;
      if (action==='submit' && request.headers['content-type']?.startsWith('multipart/form-data;')) {
        receipt=await submitBoardRecording(request,requestOrigin,bridge,businessRoot,route[1],route[2]);
      } else {
        const data = method === 'POST' ? await jsonBody(request,action === 'save' ? 8*1024*1024+65536 : 192*1024,'画板') : {};
        if (!data || typeof data !== 'object') throw new WebError(400,'画板内容无效。');
        receipt=workspaceBoard(businessRoot,route[1],route[2],action,data);
      }
      const {token,...result}=receipt;
      if (token) {
        try { await bridge.dispatchBoard(token); }
        catch {
          // A timed out mailbox request may already have been claimed.
          if (failTurn(businessRoot,token,true)) throw new WebError(503,'暂时无法联系所属会话，画板已保留，请重试。');
        }
      }
      return respond(response,token ? 202 : 200,result);
    } else if (url.pathname === '/api/boards') {
      if (request.headers['sec-fetch-site'] === 'cross-site' || (request.headers.origin && request.headers.origin !== requestOrigin))
        throw new WebError(403, '请求来源不匹配。');
      if (method === 'GET') {
        if (url.searchParams.has('replay')) {
          const replay = boardOperation(businessRoot, chatId, {operation: 'readReplay', id: url.searchParams.get('replay')}, 'user');
          if (url.searchParams.has('speech')) {
            const index = url.searchParams.get('speech');
            if (!/^(0|[1-9]\d{0,3})$/.test(index) || !replay.steps[index]?.caption?.trim()) throw new WebError(404, '找不到这一步讲解。');
            let audio;
            try { audio = await narrationAudio(businessRoot, replay.steps[index].caption); }
            catch { throw new WebError(503, '这一步的语音暂时不可用。'); }
            response.writeHead(200, {'Content-Type': 'audio/wav', 'Content-Length': audio.length}).end(audio);
            return;
          }
          return respond(response, 200, replay);
        }
        const id = url.searchParams.get('id');
        const revision = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined;
        respond(response,200,boardOperation(businessRoot,chatId,{operation:'read',id,revision},'user'));
      } else if (method === 'POST') {
        const {id,baseRevision,document} = await jsonBody(request,8 * 1024 * 1024 + 65536,'画板');
        const saved = await checkedBoardOperation(businessRoot,chatId,{operation:'save',id,baseRevision,document},'user');
        stateCaches.delete(chatId);
        respond(response,200,saved);
      } else throw new WebError(405, '不支持的画板操作。');
    } else if (method === 'POST' && url.pathname === '/api/logout') {
      loginSessions.revoke(session.token, requestOrigin);
      previews.revoke(session.token);
      descriptions.revoke(session.token);
      overview.revoke(session.token, requestOrigin);
      chatBadge.revoke(session.token, requestOrigin);
      chatActivity.revoke(session.token, requestOrigin);
      assetSessions.delete(session.assetId);
      if (!tokenRequest) response.setHeader('Set-Cookie', `${cookieName}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`);
      respond(response, 200, {ok: true});
    } else if (method === 'GET' && url.pathname === '/api/world-monitor/status' && hasWorldMonitor) {
      const service = await fetch('http://127.0.0.1:3000/', {method:'HEAD', redirect:'error',
        signal:AbortSignal.timeout(1500)}).catch(() => null);
      respond(response, 200, {ready: Boolean(service?.ok && service.headers.get('content-type')?.includes('text/html'))});
    } else if (method === 'GET' && url.pathname === '/api/chat-entries') {
      respond(response, 200, {sessions: chatEntryIds});
    } else if (url.pathname === '/api/code-token' && ['GET','POST'].includes(method)) {
      if (url.searchParams.size) throw new WebError(400, '代码修改权不接受查询参数。');
      if (method === 'GET') return respond(response, 200, await bridge.codeToken());
      const body = await jsonBody(request, 1024, '代码修改权');
      const {target, revision} = body ?? {};
      if (!Number.isSafeInteger(revision) || revision < 0 || !chatEntryIds.includes(target) ||
          Object.keys(body).some(key => key !== 'revision' && key !== 'target') ||
          !(await bridge.codeToken()).eligibleSessionIds.includes(target)) {
        throw new WebError(400, '请选择可接收代码修改权的交互会话，并提供当前版本号。');
      }
      const saved = await bridge.transferCodeToken(target, revision);
      if (!saved) throw new WebError(409, '代码修改权已在其他窗口转交，请刷新后重试。');
      respond(response, 200, saved);
    } else if (url.pathname === '/api/business/recent-chats' && method === 'GET') {
      respond(response, 200, recentChats(businessRoot, overviewDatabase, chatEntryIds, loginSessions.db, username));
    } else if (url.pathname === '/api/business/recent-chats' && method === 'POST') {
      const {id} = await jsonBody(request, 512, '最近会话') ?? {};
      if (!chatEntryIds.includes(id)) throw new WebError(400, '请选择已登记的聊天会话。');
      const at = Date.now();
      loginSessions.db.prepare(`INSERT INTO chat_visits VALUES (?,?,?) ON CONFLICT(username,chat)
        DO UPDATE SET opened_at=max(opened_at,excluded.opened_at)`).run(username,id,at);
      respond(response, 200, {id,at});
    } else if (replyPush && method === 'GET' && url.pathname === '/api/reply-push/key') {
      respond(response, 200, {key:(await replyPush.keys()).publicKey});
    } else if (replyPush && method === 'POST' && url.pathname === '/api/reply-push') {
      const data = await jsonBody(request, 8192, '通知订阅');
      if (data?.remove && typeof data.endpoint === 'string') replyPush.remove(data.endpoint, session.token);
      else if (validPushSubscription(data)) replyPush.subscribe({endpoint:data.endpoint, keys:data.keys}, session.token, requestOrigin);
      else throw new WebError(400, '浏览器通知订阅无效。');
      respond(response, 200, {ok:true});
    } else if (method === 'GET' && url.pathname === '/api/reply-completions') {
      const cursors = {};
      for (const [id, value] of url.searchParams) {
        if (!chatEntryIds.includes(id) || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) {
          throw new WebError(400, '会话通知游标无效。');
        }
        cursors[id] = Number(value);
      }
      respond(response, 200, readReplyCompletions(businessRoot, chatEntryIds, cursors));
    } else if (method === 'GET' && url.pathname === '/api/sessions') {
      respond(response, 200, {sessions:registeredSessions()});
    } else if (method === 'GET' && (url.pathname === '/api/overview/events' || url.pathname === '/api/chat-activity/events')) {
      const stream = url.pathname === '/api/chat-activity/events' ? chatActivity :
        url.searchParams.get('view') === 'chat-badge' ? chatBadge : overview;
      let resume, scope;
      if (stream === chatActivity) {
        scope = url.searchParams.get('view') === 'tabs' ? chatTabsScope : activitySessionId(url.searchParams.get('session') ?? 'main');
        const rawCursor = request.headers['last-event-id'] ?? url.searchParams.get('after');
        if (rawCursor != null) {
          resume = parseChatActivityCursor(rawCursor);
          if (!resume) throw new WebError(400, '活动游标无效。');
        }
      }
      let subscribed;
      try {
        subscribed = stream.subscribe(response, session, requestOrigin,
          () => Boolean(loginSessions.expiry(session.token, requestOrigin)), resume, scope);
      } catch {
        throw new WebError(503, '活动推送暂未就绪，请稍后重试。');
      }
      if (!subscribed) throw new WebError(404, '找不到这个会话。');
    } else if (method === 'GET' && url.pathname === '/api/chat-activity') {
      const scope = activitySessionId(url.searchParams.get('session') ?? 'main');
      const before = url.searchParams.get('before');
      const rawLimit = url.searchParams.get('limit');
      const after = url.searchParams.get('after');
      const cursor = parseChatActivityCursor(after);
      if (after !== null && (!cursor || before !== null || rawLimit !== null)) throw new WebError(400, '活动游标无效。');
      const limit = rawLimit === null ? maxChatActivityPageSize : Number(rawLimit);
      if (before !== null && (!/^[1-9][0-9]*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
        throw new WebError(400, '活动位置无效。');
      }
      if (rawLimit !== null && (!/^[1-9][0-9]*$/.test(rawLimit) || limit > maxChatActivityPageSize)) {
        throw new WebError(400, '活动条数无效。');
      }
      let page;
      try {
        page = chatActivity.read(reader => cursor ? reader.catchUp(cursor, scope) :
          reader.page(before === null ? null : Number(before), limit, scope));
      }
      catch { throw new WebError(503, '活动记录暂时无法读取，请稍后重试。'); }
      if (!page) throw new WebError(404, '找不到这个会话。');
      respond(response, 200, page);
    } else if (url.pathname === '/api/github/trending' || url.pathname === '/api/github/trending/read') {
      const write = url.pathname.endsWith('/read');
      if (method !== (write ? 'POST' : 'GET')) throw new WebError(405, '不支持的 GitHub 推荐操作。');
      const input = write ? await jsonBody(request,8192,'GitHub 推荐') : null;
      const feed = openGithubFeed(businessRoot);
      try {
        if (write) feed.react(input);
        respond(response,200,write ? {ok:true} : feed.snapshot(Object.fromEntries(url.searchParams)));
      } catch (error) {
        if (error.status === 400) throw new WebError(400,error.message);
        throw error;
      } finally { feed.close(); }
    } else if (method === 'GET' && url.pathname === '/api/zhihu/brief') {
      respond(response, 200, await readZhihuBrief(hasWorldMonitor ? readFollow : null));
    } else if (url.pathname === '/api/zhihu/brief/feedback') {
      if (method !== 'POST') throw new WebError(405,'请使用 POST 提交反馈。');
      if (!hasWorldMonitor) throw new WebError(503,'此站点尚未启用知乎关注。');
      const status = await saveFollowFeedback(await jsonBody(request,2048,'知乎关注反馈'));
      if (status === 400) throw new WebError(400,'知乎关注反馈无效。');
      if (status === 409) throw new WebError(409,'关注内容已变化，请刷新后重试。');
      if (status !== 200) throw new WebError(503,'反馈未保存，请稍后重试。');
      respond(response, 200, {ok:true});
    } else if (recommendation) {
      if (!hasWorldMonitor) throw new WebError(503, '此站点尚未启用知乎推荐。');
      respond(response, 200, await zhihuRecommendations(request, url.searchParams, recommendation[1]));
    } else if (method === 'GET' && url.pathname === '/api/business/mobius') {
      const params = url.searchParams;
      const spec = Object.fromEntries(params);
      const ops = ['projects','project','docs','issues','journal','credentials','publications','document','issue','event'];
      const projectRead = spec.operation !== 'projects';
      const itemRead = ['document','issue','event'].includes(spec.operation);
      if (Object.keys(spec).length !== params.size || !ops.includes(spec.operation) ||
          !['klein','renjiyun'].includes(spec.account) || projectRead !== params.has('project') ||
          itemRead !== params.has('id') || [spec.project,spec.id].some(id => id && (/[/\\?#%\x00-\x1f\x7f]/.test(id) || id === '.' || id === '..')) ||
          [...params].some(([key,value]) => !['operation','account','project','id','offset','limit'].includes(key) || !value || value.length > 255))
        throw new WebError(400, 'Möbius 查询参数无效。');
      for (const key of ['offset','limit']) if (key in spec) {
        if (['project','issue','event'].includes(spec.operation) || !/^\d{1,9}$/.test(spec[key])) throw new WebError(400, '分页参数无效。');
        spec[key] = Number(spec[key]);
        if (key === 'limit' && (!spec.limit || spec.limit > (spec.operation === 'document' ? 32000 : 100))) throw new WebError(400, '分页大小无效。');
      }
      const controller = new AbortController();
      response.once('close', () => controller.abort());
      const data = await bridge.mobiusRead(spec, controller.signal);
      if (!response.destroyed) respond(response, 200, data);
    } else if (method === 'GET' && url.pathname === '/api/world-monitor/reader') {
      const snapshot = await readJson(path.join(businessRoot, 'state', 'worldmonitor', 'reader.json')).catch(error => {
        if (error.code === 'ENOENT') return {};
        throw error;
      });
      respond(response, 200, readerView(snapshot));
    } else if (method === 'GET' && url.pathname === '/api/business/sources') {
      if (url.searchParams.size) throw new WebError(400, '业务数据不接受查询参数。');
      const [inventory, indexActivity, worldText, decisions] = await Promise.all([
        readSnapshot(inventoryCache, () => bridge.businessInventory(), 5000).catch(() => null),
        readSnapshot(indexActivityCache, () => readIndex('activity'), 4000).catch(() => null),
        hasWorldMonitor && bridge.worldTextStatus
          ? readSnapshot(worldTextCache, () => bridge.worldTextStatus(), 1200).catch(() => null) : null,
        readSnapshot(decisionCache, async () => ({model:decisionModel, ...decisionUsage(businessRoot)}), 1200)
          .catch(() => ({model:decisionModel, unavailable:true})),
      ]);
      const counts = artifactCounts(artifactDatabase);
      const projects = inventory?.projects?.map(p=>({...p, artifactCount:counts.get(p.id) ?? 0}));
      respond(response, 200, {...readBusinessSources(businessRoot), indexActivity, decisions,
        ...(hasWorldMonitor && {worldText: worldText ?? {unavailable:true}}),
        inventory:projects ? {...inventory,projects} : inventory});
    } else if (method === 'POST' && url.pathname === '/api/business/world-monitor/pool' && hasWorldMonitor) {
      const {group, desired} = await jsonBody(request, 1024, '文字会话数量') ?? {};
      if (!['luna', 'terra', 'sol'].includes(group) || !Number.isInteger(desired) || desired < 0 || desired > 10) {
        throw new WebError(400, '请选择模型组并输入 0 到 10 的整数。');
      }
      await bridge.resizeWorldText(group, desired);
      worldTextCache = {};
      respond(response, 200, {group, desired});
    } else if (method === 'GET' && url.pathname === '/api/artifacts' && url.searchParams.has('session')) {
      const owner = activitySessionId(url.searchParams.get('session'));
      respond(response,200,sessionArtifacts(artifactDatabase,owner,chatEntryIds));
    } else if (method === 'GET' && url.pathname === '/api/artifacts') {
      const id = url.searchParams.get('project');
      if (!id) throw new WebError(400,'请指定项目。');
      const inventory = await readSnapshot(inventoryCache, () => bridge.businessInventory(), 5000);
      const project = inventory?.projects?.find(p=>p.id===id);
      if (!project) throw new WebError(404,'找不到这个项目。');
      respond(response,200,{name:project.name,artifacts:projectArtifacts(artifactDatabase,id)});
    } else if (method === 'GET' && url.pathname === '/api/artifacts/open') {
      const preview = previews.open(url.searchParams.get('id'),session,requestOrigin);
      if (!preview) throw new WebError(404,'找不到这个制品版本。');
      respond(response,200,preview);
    } else if (method === 'GET' && url.pathname === '/api/business/material-description') {
      const project = url.searchParams.get('project'), material = url.searchParams.get('material');
      if (!project || !material || project.length > 128 || material.length > 128) throw new WebError(400,'请指定项目和资料。');
      const result = await bridge.materialDescription(project,material);
      if (!result) throw new WebError(404,'找不到这份项目资料。');
      let entry = null;
      if (result.description) {
        try { entry = await descriptions.open(result.description,[project,material],session,requestOrigin); }
        catch { throw new WebError(404,'已登记的资料说明文件不可用。'); }
      }
      respond(response,200,{entry});
    } else if (method === 'GET' && url.pathname === '/api/business/material-index') {
      const params = url.searchParams, mode = params.get('view') ?? 'overview';
      const project = params.get('project') ?? '', value = params.get(mode === 'entry' ? 'entry' : 'q') ?? '';
      const offset = params.get('offset') ?? '0';
      if (!['overview','search','entry','quota'].includes(mode) || project.length > 128 || value.length > 500 ||
          (mode === 'search' && !value.trim()) || (mode === 'entry' && (!project || !value)) ||
          !/^\d{1,8}$/.test(offset) || [project,value].some(s => s.includes('\0'))) {
        throw new WebError(400, '资料索引查询参数无效。');
      }
      const read = () => readIndex(mode, project, value, offset);
      const data = mode === 'overview' ? await readSnapshot(indexOverviewCache, read, 2000) :
        mode === 'quota' ? await readSnapshot(indexQuotaCache, read, 25000) : await read();
      if (data === null) throw new WebError(404, '找不到这个索引条目。');
      respond(response, 200, data);
    } else if (['/api/business/global-reminders','/api/business/project-reminders'].includes(url.pathname) &&
               ['GET','POST'].includes(method)) {
      const scoped = url.pathname === '/api/business/project-reminders';
      const project = url.searchParams.get('project');
      if (scoped) {
        if (url.searchParams.size !== 1 || !project || project !== project.trim() || /[\r\n\0]/.test(project))
          throw new WebError(400, '请指定一个项目。');
      } else if (url.searchParams.size) throw new WebError(400, '全局提醒不接受查询参数。');
      if (method === 'GET') {
        const data = scoped ? await bridge.projectReminders(project) : await bridge.globalReminders();
        if (!data) throw new WebError(404, '找不到这个项目。');
        return respond(response, 200, data);
      }
      const body = await jsonBody(request, 32 * 1024, scoped ? '项目提醒' : '全局提醒');
      if (!Number.isSafeInteger(body?.revision) || body.revision < 0 || !Array.isArray(body.items) ||
          Object.keys(body).some(k => k !== 'revision' && k !== 'items') ||
          !body.items.every(item => typeof item === 'string' && item.trim() && !/[\r\n\0]/.test(item))) {
        throw new WebError(400, '请将每条提醒单独写在一行。');
      }
      const items = body.items.map(item => item.trim());
      const saved = scoped ? await bridge.saveProjectReminders(project, items, body.revision) :
        await bridge.saveGlobalReminders(items, body.revision);
      if (scoped && !saved && !(await bridge.projectReminders(project))) throw new WebError(404, '找不到这个项目。');
      if (!saved) throw new WebError(409, '提醒已在其他窗口更新。');
      respond(response, 200, saved);
    } else if (url.pathname === '/api/business/session-browsers' && ['GET','POST'].includes(method)) {
      const ids = readSessionIds(overviewDatabase);
      const stateDirectory = path.join(businessRoot, 'state');
      if (method === 'GET') {
        const rows = await sessionBrowser('status', undefined, stateDirectory);
        const registry = new Map(rows.map(row => [row.session, row]));
        const sessions = [...new Set([...ids, ...registry.keys()])].map(id => ({
          session:id, launchable:ids.includes(id), ...(registry.get(id) ?? {profile:null, port:null, running:false})
        }));
        respond(response, 200, {sessions});
      } else {
        const body = await jsonBody(request, 1024, '会话浏览器');
        if (!ids.includes(body?.session)) throw new WebError(400, '请选择已登记的 Loom 会话。');
        let row;
        try { row = await sessionBrowser('open', body.session, stateDirectory); }
        catch (error) {
          console.error('Session browser launch:', error.message);
          throw new WebError(503, '会话浏览器启动失败，请核对原窗口和端口后重试。');
        }
        respond(response, 200, {session:row.session, profile:row.profile, port:row.port, running:true});
      }
    } else if (url.pathname === '/api/business/joke-runs' && (method === 'GET' || method === 'POST')) {
      if (url.searchParams.size) throw new WebError(400, '笑话运行记录不接受查询参数。');
      if (method === 'GET') {
        respond(response, 200, {runs: await bridge.jokeRuns()});
      } else {
        const body = await jsonBody(request, 1024, '运行编号');
        if (typeof body?.id !== 'string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(body.id)) {
          throw new WebError(400, '运行编号无效。');
        }
        const run = await bridge.startJoke(body.id.toLowerCase());
        if (!run) throw new WebError(409, 'LoomJoke 尚未就绪。');
        respond(response, run.status === 'running' ? 202 : 200, {run});
      }
    } else if (method === 'GET' && url.pathname === '/api/business/project-snapshot') {
      const id = url.searchParams.get('project');
      if (url.searchParams.size !== 1 || !id?.trim()) throw new WebError(400, '请指定项目。');
      const result = await bridge.projectSnapshot(id);
      if (!result) throw new WebError(404, '找不到这个项目。');
      respond(response, 200, result);
    } else if (method === 'GET' && url.pathname === '/api/business/handoffs') {
      if ([...url.searchParams.keys()].some(key => key !== 'cursor') || url.searchParams.getAll('cursor').length > 1) {
        throw new WebError(400, '交办动态查询参数无效。');
      }
      const cursor = url.searchParams.get('cursor');
      let data;
      try { data = businessHandoffs(sessionRequestsDatabase, overviewDatabase, {cursor}); }
      catch (error) {
        if (error instanceof RangeError) throw new WebError(400, '交办动态游标无效，需要重新读取。');
        throw new WebError(503, '交办动态暂时无法读取。');
      }
      respond(response, 200, data);
    } else if (method === 'GET' && url.pathname === '/api/session-requests/topology') {
      if (url.searchParams.size) throw new WebError(400, '交办拓扑不接受查询参数。');
      let topology;
      try { topology = sessionRequestTopology(sessionRequestsDatabase, overviewDatabase); }
      catch { throw new WebError(503, '交办拓扑暂时无法读取，请稍后重试。'); }
      respond(response, 200, topology);
    } else if (method === 'GET' && (url.pathname === '/api/session-requests' || url.pathname === '/api/session-requests/detail')) {
      respond(response, 200, sessionRequestsResponse(sessionRequestsDatabase, url));
    } else if (method === 'GET' && (url.pathname === '/api/activity' || url.pathname === '/api/activity/detail')) {
      const id = activitySessionId(url.searchParams.get('session'));
      const detail = url.pathname.endsWith('/detail');
      const index = url.searchParams.get(detail ? 'seq' : 'before');
      if ((detail || index !== null) && (!/^[1-9][0-9]*$/.test(index) || !Number.isSafeInteger(Number(index)))) {
        throw new WebError(400, '活动位置无效。');
      }
      const value = detail ? await bridge.activityDetail(id, Number(index)) :
        await bridge.activityPage(id, index === null ? null : Number(index));
      if (!value) throw new WebError(404, detail ? '找不到这条活动。' : '找不到这个会话。');
      respond(response, 200, value);
    } else if (method === 'POST' && url.pathname === '/api/session-pause') {
      const body = await jsonBody(request, 1024, '会话开关');
      if (typeof body?.session !== 'string' || typeof body?.paused !== 'boolean') {
        throw new WebError(400, '请指定会话和暂停状态。');
      }
      const state = await bridge.setSessionPaused(activitySessionId(body.session), body.paused);
      if (!state) throw new WebError(404, '找不到这个会话。');
      queueCaches.clear();
      sessionQueuesCache = {};
      respond(response, 200, state);
    } else if (method === 'GET' && url.pathname === '/api/session-call-queues') {
      const queues = await observeSync('session-call-queues', channel, response,
        () => readSnapshot(sessionQueuesCache, () => bridge.sessionCallQueues()));
      if (!response.destroyed) respond(response, 200, queues);
    } else if (method === 'GET' && url.pathname === '/api/call-queue') {
      const queue = await observeSync('call-queue', channel, response, () => readSnapshot(cacheFor(queueCaches, chatId), () => chat.callQueue()));
      // Already-open tabs still read these three fields from the previous queue format.
      if (!response.destroyed) respond(response, 200, {current: queue.current, waiting: queue.waiting, paused: queue.paused === true,
        next: queue.waiting[0] ?? null, suspended: null, pendingInputs: []});
    } else if (method === 'POST' && url.pathname === '/api/preferences/playback') {
      const {rate, autoReplay} = await jsonBody(request, 256, '画板回放设置') ?? {};
      if (rate === undefined && autoReplay === undefined) throw new WebError(400, '请指定画板回放设置。');
      if (rate !== undefined && ![1, 1.25, 1.5, 2].includes(rate)) throw new WebError(400, '请选择有效的画板播放速度。');
      if (autoReplay !== undefined && typeof autoReplay !== 'boolean') throw new WebError(400, '请指定是否自动播放画板。');
      respond(response, 200, loginSessions.savePlaybackPreference(username, {rate, autoReplay}));
    } else if (method === 'GET' && url.pathname === '/api/state') {
      const state = await observeSync('state', channel, response, async () => {
        const value = await readSnapshot(cacheFor(stateCaches, chatId), async () => {
          const state = withReplyArtifacts(artifactDatabase,chatId,await chat.state());
          const changes = pendingBoardChanges(businessRoot, chatId);
          return changes.length ? {...state, boardChanges: changes} : state;
        });
        return tokenRequest ? withAssetUrls(value, session, scoped ? '/api/chat/' + chatId : '/api') : value;
      });
      if (!response.destroyed) {
        const playback = loginSessions.playbackPreference(username);
        respond(response, 200, playback ? {...state, playback} : state);
      }
    } else if (method === 'GET' && url.pathname === '/api/history') {
      const cursor = url.searchParams.get('before');
      const before = Number(cursor);
      if (!/^[1-9][0-9]*$/.test(cursor) || !Number.isSafeInteger(before)) {
        throw new WebError(400, '历史消息位置无效。');
      }
      const page = await observeSync('history', channel, response, async () => {
        const value = withReplyArtifacts(artifactDatabase,chatId,await chat.history(before));
        return tokenRequest ? withAssetUrls(value, session, scoped ? '/api/chat/' + chatId : '/api') : value;
      });
      if (!response.destroyed) respond(response, 200, page);
    } else if (method === 'GET' && url.pathname === '/api/mode') {
      respond(response, 200, await chat.modeSettings());
    } else if (method === 'POST' && url.pathname === '/api/mode') {
      const choice = await jsonBody(request, 512, '对话模式');
      let result;
      if (Array.isArray(choice?.modes) && choice.mode === undefined && choice.modes.every(id => typeof id === 'string' && id.length <= 64)) {
        result = await chat.selectModes(choice.modes);
      } else if (choice?.modes === undefined && typeof choice?.mode === 'string' && choice.mode.length <= 64) {
        result = await chat.selectMode(choice.mode);
      } else throw new WebError(400, '请选择有效的对话模式。');
      if (!result) throw new WebError(400, '未知对话模式。');
      if (result.error) throw new WebError(400, result.error);
      respond(response, 200, result);
    } else if (method === 'GET' && url.pathname === '/api/toolbar') {
      respond(response, 200, await chat.toolbarStatus());
    } else if (method === 'GET' && url.pathname === '/api/settings') {
      respond(response, 200, await chat.settings());
    } else if (method === 'POST' && url.pathname === '/api/settings') {
      respond(response, 200, await chat.saveSettings(await settingsFrom(request)));
    } else if (method === 'POST' && url.pathname === '/api/new-conversation') {
      if ((await bodyOf(request, 4096)).length) throw new WebError(400, '重置模型上下文的请求须使用空正文。');
      respond(response, 200, await chat.newConversation());
    } else if (method === 'POST' && url.pathname === '/api/mermaid') {
      let value;
      try { value = JSON.parse(await bodyOf(request, 32 * 1024)); }
      catch (error) { if (error instanceof WebError) throw error; throw new WebError(400, 'Mermaid 请求无效。'); }
      if (typeof value?.source !== 'string' || !value.source.trim()) {
        throw new WebError(400, 'Mermaid 代码为空或格式无效。');
      }
      if (!mermaid) throw new WebError(503, 'Mermaid 渲染暂未就绪。');
      let image;
      try { image = await mermaid.render(value.source); }
      catch (error) {
        if (error.status === 503) throw new WebError(503, 'Mermaid 渲染暂时繁忙。');
        throw new WebError(422, 'Mermaid 图表无法渲染。');
      }
      if (!response.destroyed) response.writeHead(200, {'Content-Type': 'image/png'}).end(image);
    } else if (method === 'POST' && url.pathname === '/api/messages') {
      let pending = [], selectedBoards = [];
      const id = await stageMessage(request, requestOrigin, chat, (ref, shownChanges) => {
        const pin = (entry) => {
          if (!entry || !Number.isSafeInteger(entry.revision)) throw new WebError(400, '消息画板引用无效。');
          return boardOperation(businessRoot, chatId, {...entry, operation: 'reference'});
        };
        const focus = ref && pin(ref);
        const extra = ref?.alsoSelected ?? [];
        if (!Array.isArray(extra)) throw new WebError(400, '消息画板引用无效。');
        const selections = new Map(focus ? [[focus.id, focus]] : []);
        for (const entry of extra) {
          if (selections.has(entry?.id)) throw new WebError(400, '画板引用重复。');
          const saved = pin(entry);
          selections.set(saved.id, saved);
        }
        selectedBoards = [...selections.values()];
        pending = pendingBoardChanges(businessRoot, chatId);
        if (shownChanges) {
          // Send and acknowledge only revisions the composer showed. Later edits stay pending.
          pending = pending.flatMap(change => {
            const seen = Math.max(shownChanges.get(change.id) ?? 0, selections.get(change.id)?.revision ?? 0);
            return seen ? [{...change, revision: Math.min(seen, change.revision)}] : [];
          });
        }
        const primary = focus ?? pending[0];
        if (!primary) return null;
        selections.set(primary.id, primary);
        const alsoChanged = pending.filter(other => !selections.has(other.id) || other.revision > selections.get(other.id).revision);
        const alsoSelected = [...selections.values()].filter(other => other.id !== primary.id);
        return {...primary, ...(alsoSelected.length ? {alsoSelected} : {}), ...(alsoChanged.length ? {alsoChanged} : {})};
      });
      if (id?.error) throw new WebError(400, id.error);
      try { acknowledgeBoardChanges(businessRoot, chatId, pending, selectedBoards); }
      catch (error) { console.error('Could not acknowledge submitted board changes:', error.message); }
      stateCaches.delete(chatId);
      queueCaches.clear();
      sessionQueuesCache = {};
      respond(response, 201, {id});
    } else if (method === 'POST' && url.pathname === '/api/messages/feedback') {
      const input = await jsonBody(request, 16 * 1024, '回复反馈');
      const id = targetMessageId(input);
      const {revision, liked, text} = input;
      if (!Number.isSafeInteger(revision) || revision < 0 || Object.keys(input).length !== 3 ||
          !(typeof liked === 'boolean' || (typeof text === 'string' && text.length <= 2000 &&
            !text.includes('\0') && text.isWellFormed()))) {
        throw new WebError(400, '请提交点赞状态或不超过 2000 字的文字反馈。');
      }
      const change = liked === undefined ? {revision, text: text.trim()} : {revision, liked};
      const result = await chat.saveReplyFeedback(id, change);
      if (!result) throw new WebError(404, '找不到可反馈的最终回复。');
      stateCaches.delete(chatId);
      if (!result.ok) return respond(response, 409, {error: '这条反馈已在其他窗口更新，请核对后重试。', feedback: result.feedback});
      respond(response, 200, result);
    } else if (method === 'POST' && ['/api/messages/promote', '/api/messages/cancel'].includes(url.pathname)) {
      const cancel = url.pathname === '/api/messages/cancel';
      const action = cancel ? '取消' : '插队';
      const messageId = targetMessageId(await jsonBody(request, 4096, action));
      const result = cancel ? await chat.cancelMessage(messageId) : await chat.prioritizeMessage(messageId);
      stateCaches.delete(chatId);
      queueCaches.clear();
      sessionQueuesCache = {};
      if (result?.ok !== true) {
        throw new WebError(409, typeof result?.error === 'string' && result.error
          ? result.error.slice(0, 240) : `该消息当前无法${action}。`);
      }
      respond(response, 200, result);
    } else {
      if (!file) throw new WebError(404, '找不到这个内容。');
      const audio = file[1] === 'audio';
      const preview = !audio && url.searchParams.get('preview') === '1';
      const info = await (audio ? chat.audio(file[2]) : chat.attachment(file[2]));
      await serveFile(request, response, info, {audio, preview, chatId});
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
      const body = {error: error instanceof WebError || error instanceof BoardError ? error.message : 'Loom 网页服务暂时无法处理。'};
      if (error instanceof WebError && error.code === 'conversation_read_unavailable') {
        body.code = error.code;
      }
      respond(response, error.status ?? 500, body);
    });
  };
}

export async function startExtensionPanel(config, bridge) {
  const port = config.extensionLoopbackPort;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本机面板端口无效');
  const address = '127.0.0.1';
  const handler = createHandler({...config, origin: `http://${address}:${port}`, publicOrigin: undefined}, bridge);
  const panel = http.createServer({requestTimeout: 120_000}, handler);
  await new Promise((resolve, reject) => panel.listen(port, address, resolve).once('error', reject));
  return panel;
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
  const bridge = createLiveBridge();
  const mermaid = createMermaidRenderer();
  const loginSessions = new LoginSessions(sessionDatabase);
  const replyPush = createReplyPush(loginSessions.db, root, chatEntryIds, config.publicOrigin || origin);
  let server, panel;
  try {
    const options = {...config, origin, loginSessions, replyPush, mermaid, syncDiagnostic: createSyncDiagnostics(paths.logs)};
    server = https.createServer({cert, key, minVersion: 'TLSv1.2', requestTimeout: 120_000},
      createHandler(options, bridge));
    server.once('close', () => {
      panel?.close();
      panel?.closeAllConnections();
      replyPush.close();
      bridge.close();
      loginSessions.close();
      mermaid.close().catch(() => {});
    });
    await new Promise((resolve, reject) => server.listen(port, listenAddress, resolve).once('error', reject));
    if (config.extensionLoopbackPort !== undefined) {
      // A port conflict must not interrupt existing LAN or remote clients.
      try { panel = await startExtensionPanel(options, bridge); }
      catch (error) { console.error('本机面板启动失败', error.message); }
    }
    replyPush.start();
    try {
      for (const {token} of pendingTurns(root)) {
        bridge.dispatchBoard(token).catch(() => failTurn(root,token,true))
          .catch(error => console.error('画板提交恢复失败', error.message));
      }
    } catch (error) { console.error('无法读取待办画板', error.message); }
    return server;
  } catch (error) {
    if (server?.listening) server.close();
    else {
      bridge.close();
      loginSessions.close();
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(import.meta.dirname, 'server.mjs')) {
  await start(await readJson(path.join(root, 'config', 'web.local.json')));
}
