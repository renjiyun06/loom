import assert from 'node:assert/strict';
import {createHash, scryptSync} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {gunzipSync} from 'node:zlib';
import {root} from '../src/tools/paths.mjs';
import {recordDecision} from '../src/tools/decision-usage.mjs';
import {createHandler, startExtensionPanel} from '../src/web/server.mjs';
import {LoginSessions, sessionLifetime} from '../src/web/login-sessions.mjs';

const lan = 'https://192.168.1.3:8443';
const publicOrigin = 'https://8.134.166.10:10443';
const otherPort = 'https://8.134.166.10:10088';
const username = 'loom';
const password = 'web-public-test-password';
const salt = Buffer.alloc(16, 5);
const passwordSalt = salt.toString('hex');
const passwordHash = scryptSync(password, salt, 32).toString('hex');
const digest = token => createHash('sha256').update(token).digest('hex');

test('the saved board switch wins over either conflicting legacy narration preference', async t => {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'loom-playback-'));
  const file = path.join(folder, 'login-sessions.sqlite');
  t.after(async () => { await fs.unlink(file); await fs.rmdir(folder); });
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE playback_preferences (username TEXT PRIMARY KEY, rate REAL NOT NULL, revision INTEGER NOT NULL,
    auto_narrate INTEGER NOT NULL DEFAULT 0, auto_replay INTEGER NOT NULL DEFAULT 1);
    INSERT INTO playback_preferences VALUES ('on',1.25,7,0,1), ('off',1.5,4,1,0)`);
  legacy.close();
  const sessions = new LoginSessions(file);
  try {
    assert.deepEqual(sessions.playbackPreference('on'), {rate: 1.25, autoReplay: true, revision: 7});
    assert.deepEqual(sessions.playbackPreference('off'), {rate: 1.5, autoReplay: false, revision: 4});
    sessions.savePlaybackPreference('off', {rate: 2});
  } finally { sessions.close(); }
  const reopened = new LoginSessions(file);
  try {
    assert.deepEqual(reopened.playbackPreference('off'), {rate: 2, autoReplay: false, revision: 5});
  } finally { reopened.close(); }
});

test('public and LAN sessions remain isolated and signed media is scoped and revocable', async t => {
  const audioDir = path.join(root, 'state', 'audio');
  await fs.mkdir(audioDir, {recursive: true});
  const fixture = await fs.mkdtemp(path.join(audioDir, 'web-origin-test-'));
  await fs.mkdir(path.join(fixture, 'runtime/worldmonitor'), {recursive:true});
  await fs.writeFile(path.join(fixture, 'runtime/worldmonitor/dependencies.ready'), '');
  const file = path.join(fixture, 'recording.wav');
  const sessionFile = path.join(fixture, 'login-sessions.sqlite');
  const legacy = new DatabaseSync(sessionFile);
  legacy.exec("CREATE TABLE playback_preferences(username TEXT PRIMARY KEY, rate REAL NOT NULL, revision INTEGER NOT NULL); INSERT INTO playback_preferences VALUES ('old-user', 1.25, 7)");
  legacy.close();
  let loginSessions = new LoginSessions(sessionFile);
  assert.deepEqual(loginSessions.playbackPreference('old-user'), {rate: 1.25, autoReplay: true, revision: 7});
  t.after(async () => {
    loginSessions.close();
    await fs.unlink(path.join(fixture, 'runtime/worldmonitor/dependencies.ready'));
    await fs.rmdir(path.join(fixture, 'runtime/worldmonitor'));
    await fs.rmdir(path.join(fixture, 'runtime'));
    for (const entry of [file, sessionFile]) await fs.unlink(entry).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await fs.rmdir(fixture);
  });
  await fs.writeFile(file, '0123456789');

  let state = {messages: [{id: 'msg', audio: {id: 'recording'},
    attachments: [{id: 'contract'}, {id: 'image'}, {id: 'vector'}]}, {id: 'queued-user', queued: true}], activities: [], busy: true,
    activeMessageId: 'message-1', olderActiveMessages: [{id: 'message-1-user', audio: {id: 'recording'}}],
    olderLatestReplyMessages: [{id: 'message-2-user', attachments: [{id: 'contract'}]}]};
  const attachmentFiles = new Map();
  const page = {messages: [{id: 'old', sequence: 3, audio: {id: 'recording'}, attachments: [{id: 'contract'}]}],
    nextBefore: null};
  const historyCalls = [];
  const queuedCall = {id: 'mail-call', title: '拟定邮件回复', source: '邮件', selector: 'replyToMail:usingContext:', summary: '报价'};
  const queue = {paused: false, current: null, waiting: [queuedCall]};
  let queueReads = 0;
  const syncDiagnostics = [];
  let stateFailure;
  const defaultModel = {model: 'fixture-model', effort: 'medium', fast: false};
  const models = [{id: 'fixture-model', label: 'Fixture Model', efforts: ['medium', 'high'], defaultEffort: 'medium', fast: true}];
  let settings = {models, current: defaultModel, threadId: 'fixture-thread'};
  let contextPercent = 35;
  let switches = 0;
  const saved = [];
  const submissions = [];
  const cancellations = [];
  const readUpload = async file => ({name: path.basename(file), content: await fs.readFile(file, 'utf8')});
  const toolbarStatus = () => ({current: settings.current, modelLabel: 'Fixture Model', contextPercent,
    weeklyPercent: 20, canRotate: settings.threadId !== null});
  const jokeRuns = [];
  let codeToken = {holder:'main', revision:0, eligibleSessionIds:['main']};
  const transfers = [];
  let reminders = {revision:0, items:[]};
  const projectReminders = new Map(['alpha', '项目 & B'].map(id => [id, {revision:0, items:[]}]));
  const bridge = {
    mobiusRead: async spec => ({account:spec.account, project:spec.project, limit:spec.limit}),
    startJoke: id => { const run = {id, status: 'running'}; jokeRuns.push(run); return run; },
    jokeRuns: () => jokeRuns,
    codeToken: () => codeToken,
    transferCodeToken: (target, revision) => {
      transfers.push({target, revision});
      if (revision !== codeToken.revision) return null;
      codeToken = {...codeToken, holder:target, revision:revision + 1};
      return codeToken;
    },
    globalReminders: () => reminders,
    resizeWorldText: (group, desired) => { assert.equal(group, 'terra'); assert.equal(desired, 3); },
    saveGlobalReminders: (items, revision) => revision === reminders.revision ?
      (reminders = {revision:revision + 1, items}) : null,
    projectReminders: id => projectReminders.get(id) ?? null,
    saveProjectReminders: (id, items, revision) => {
      const current = projectReminders.get(id);
      if (!current) return null;
      if (JSON.stringify(current.items) === JSON.stringify(items)) return current;
      if (revision !== current.revision) return null;
      const next = {revision:revision + 1, items};
      projectReminders.set(id, next);
      return next;
    },
    state: () => {
      if (stateFailure) throw stateFailure;
      return state;
    },
    history: before => { historyCalls.push(before); return page; },
    sessionCallQueues: () => ({main: queue, sample: {current: queuedCall, waiting: []}}),
    setSessionPaused: (id, paused) => id === 'main' ? {paused: queue.paused = paused} : null,
    callQueue: () => { queueReads++; return queue; },
    activityPage: (id, before) => id === 'sample' ? {items: [], nextBefore: before} : null,
    activityDetail: (id, seq) => id === 'sample' && seq === 7 ? {seq, text: '正在读取榜单'} : null,
    audio: () => ({name: 'recording.wav', path: file}),
    attachment: id => attachmentFiles.get(id),
    submit: async (text, files, priority, board, modes) => {
      if (modes?.includes('sq') && modes.includes('eli5')) return {error:'模式冲突'};
      submissions.push({text, files: await Promise.all(files.map(readUpload)), priority, modes});
      return 'text-message';
    },
    submitAudio: async (audio, text, files, priority, board, modes) => {
      submissions.push({audio: await readUpload(audio), text, files: await Promise.all(files.map(readUpload)), priority, modes});
      return 'voice-message';
    },
    prioritizeMessage: messageId => {
      if (messageId !== 'queued') return {ok: false, error: '该消息已结束。'};
      state = {...state, messages: state.messages.map(message => message.queued ? {...message, priority: true} : message)};
      return {ok: true};
    },
    cancelMessage: messageId => {
      cancellations.push(messageId);
      return messageId === 'queued' ? {ok: true} : {ok: false, error: '消息已完成。'};
    },
    toolbarStatus,
    settings: () => settings,
    saveSettings: ({threadId, ...current}) => {
      saved.push({threadId, ...current});
      settings = {...settings, current};
      return settings;
    },
    newConversation: () => {
      switches++;
      settings = {models, current: defaultModel, threadId: null};
      contextPercent = null;
      return toolbarStatus();
    },
  };
  const freshHandler = () => createHandler({origin: lan, publicOrigin, username, passwordSalt, passwordHash, loginSessions,
    businessRoot: fixture, syncDiagnostic: entry => syncDiagnostics.push(entry)}, bridge);
  let handler = freshHandler();
  const server = http.createServer((request, response) => handler(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  function request(origin, pathname, {method = 'GET', headers = {}, body, endpoint = server} = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname: '127.0.0.1', port: endpoint.address().port, path: pathname, method,
        headers: {Host: new URL(origin).host, ...headers}}, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({status: response.statusCode, headers: response.headers, body: bytes.toString(), bytes});
        });
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  function login(origin, headerOrigin = origin, fields = {username, password}) {
    return request(origin, '/api/login', {method: 'POST', headers: {Origin: headerOrigin}, body: JSON.stringify(fields)});
  }

  assert.match((await request(publicOrigin, '/')).body, /data-public-session="true"/);
  for (const site of [lan, publicOrigin]) {
    const popup = await request(site, '/?view=extension-chat');
    const csp = popup.headers['content-security-policy'];
    assert.match(csp, /(?:^|; )frame-ancestors chrome-extension:\/\/[a-p]{32} chrome-extension:\/\/[a-p]{32}(?:;|$)/);
    const home = await request(site, '/');
    assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.match(home.headers['content-security-policy'], /; frame-src 'self'(?: |;|$)/);
    assert.doesNotMatch(home.headers['content-security-policy'], /frame-src [^;]* https:/);
    assert.doesNotMatch(csp, /frame-src [^;]* https:/);
    const extensions = csp.match(/chrome-extension:\/\/[a-p]{32}/g);
    assert.equal(home.headers['permissions-policy'],
      `microphone=(self "${extensions[0]}" "${extensions[1]}"), camera=(), geolocation=()`);
    for (const response of [popup, await request(site, '/extension-badge.html'), await request(site, '/spatial/index.html')]) {
      assert.equal(response.headers['permissions-policy'], 'microphone=(self), camera=(), geolocation=()');
    }
    assert.equal(popup.headers['cache-control'], 'private, max-age=300');
    assert.match(popup.body, /src="\/extension-chat\/app\.js"/);
    assert.match(popup.body, /href="\/extension-chat\/styles\.css"/);
    assert.match(popup.body, /href="\/extension-chat\/scrollbars\.css"/);
    const bars = await request(site, '/scrollbars.css');
    assert.equal(bars.status, 200);
    assert.equal((await request(site, '/extension-chat/scrollbars.css')).body, bars.body);
    assert.match((await request(site, '/spatial/index.html')).body, /href="\.\.\/scrollbars\.css"/);
    assert.match(popup.body, /href="\/extension-chat\/business-chat-tabs\.js"/);
    const script = await request(site, '/extension-chat/app.js', {headers: {'Accept-Encoding': 'gzip, deflate'}});
    assert.equal(script.headers['cache-control'], 'private, max-age=300');
    assert.equal(script.headers['content-encoding'], 'gzip');
    assert.equal(script.headers.vary, 'Accept-Encoding');
    assert.deepEqual(gunzipSync(script.bytes), (await request(site, '/app.js')).bytes);
    for (const route of ['/chat-board.mjs', '/vendor/chord-geometry.mjs']) {
      const module = await request(site, '/extension-chat' + route);
      assert.equal(module.headers['cache-control'], 'private, max-age=300');
      assert.deepEqual(module.bytes, (await request(site, route)).bytes);
    }
    assert.equal((await request(site, '/extension-chat/api/state')).status, 404);
    for (const route of ['/', '/app.js', '/chat-board.mjs', '/api/state?view=extension-chat']) {
      assert.equal((await request(site, route)).headers['cache-control'], 'no-store');
    }
  }
  assert.doesNotMatch((await request(lan, '/')).body, /data-public-session/);
  assert.equal((await request(otherPort, '/')).status, 421);
  assert.equal((await login(publicOrigin, otherPort)).status, 403);
  assert.equal((await login(publicOrigin, '')).status, 403);
  assert.equal((await login(publicOrigin, publicOrigin, {password})).status, 401);
  assert.equal((await login(publicOrigin, publicOrigin, {invite: 'x'.repeat(43)})).status, 401);
  assert.equal((await login(publicOrigin, publicOrigin, {username: 'other', password})).status, 401);
  assert.equal((await login(publicOrigin, publicOrigin, {username, password: 'wrong'})).status, 401);

  const start = Date.now();
  const lanLogin = await login(lan);
  assert.equal(lanLogin.status, 200);
  assert.equal(JSON.parse(lanLogin.body).token, undefined);
  const cookieHeader = lanLogin.headers['set-cookie'][0];
  assert.match(cookieHeader, /; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Strict$/);
  const Cookie = cookieHeader.split(';')[0];
  const lanToken = Cookie.split('=')[1];
  const publicLogin = await login(publicOrigin);
  assert.equal(publicLogin.status, 200);
  assert.equal(publicLogin.headers['set-cookie'], undefined);
  const {token} = JSON.parse(publicLogin.body);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const Authorization = `Bearer ${token}`;
  await t.test('the local panel binds only loopback and isolates login and media from HTTPS clients', async t => {
    const probe = http.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    const options = {extensionLoopbackPort:port, publicOrigin, username, passwordSalt, passwordHash,
      loginSessions, businessRoot:fixture};
    await assert.rejects(startExtensionPanel(options, bridge), {code:'EADDRINUSE'});
    await new Promise(resolve => probe.close(resolve));
    await assert.rejects(startExtensionPanel({...options, extensionLoopbackPort:0}, bridge), /端口/);
    const endpoint = await startExtensionPanel(options, bridge);
    t.after(() => new Promise(resolve => endpoint.close(resolve)));
    assert.equal(endpoint.address().address, '127.0.0.1');
    const local = 'http://127.0.0.1:' + port;
    const read = (path, headers) => request(local, path, {endpoint, headers});
    const post = (path, headers) => request(local, path, {endpoint, headers, method:'POST', body:JSON.stringify({username,password})});
    assert.match((await read('/?view=extension-chat')).body, /data-public-session="true"/);
    assert.equal((await request(publicOrigin, '/api/state', {endpoint, headers:{Authorization}})).status, 421);
    assert.equal((await request(local, '/api/state')).status, 421);
    assert.equal((await read('/api/state', {Cookie, Authorization})).status, 401);
    assert.equal((await post('/api/login', {})).status, 403);
    assert.equal((await post('/api/login', {Origin:publicOrigin})).status, 403);
    const result = await post('/api/login', {Origin:local});
    assert.equal(result.status, 200);
    assert.equal(result.headers['set-cookie'], undefined);
    const headers = {Authorization:'Bearer ' + JSON.parse(result.body).token};
    const response = await read('/api/state', headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal((await request(publicOrigin, '/api/state', {headers})).status, 401);
    const media = JSON.parse(response.body).messages[0].audio.url;
    assert.equal((await read(media, {Origin:local})).status, 200);
    assert.equal((await request(publicOrigin, media)).status, 401);
    assert.equal((await post('/api/logout', {...headers, Origin:local})).status, 200);
    assert.equal((await read(media)).status, 401);
    assert.equal((await read('/api/state', headers)).status, 401);
  });
  await t.test('Business shows aggregate decision usage behind the existing login', async () => {
    const route = '/api/business/sources';
    assert.equal((await request(lan, route)).status,401);
    recordDecision(fixture,{source:'world-event',judgments:2,cost:.000041,elapsedMs:160});
    recordDecision(fixture,{source:'zhihu-recommend',judgments:5,cost:.00012,elapsedMs:320});
    try {
      const response = await request(lan,route,{headers:{Cookie}});
      assert.equal(response.status,200);
      const {decisions} = JSON.parse(response.body);
      assert.equal(decisions.model,'typesafe/jev-1.14');
      assert.equal(decisions.total.calls,2);
      assert.equal(decisions.total.cost,.000161);
      assert.equal(decisions.sources.find(s=>s.id==='world-event').total.judgments,2);
      assert.equal(decisions.sources.find(s=>s.id==='zhihu-recommend').today.judgments,5);
    } finally {
      await fs.unlink(path.join(fixture,'state/decisions/usage.sqlite'));
      await fs.rmdir(path.join(fixture,'state/decisions'));
      await fs.rmdir(path.join(fixture,'state'));
    }
  });
  await t.test('World Monitor model groups accept same-origin authenticated, bounded changes', async () => {
    const submit = (group, desired, headers) => request(lan, '/api/business/world-monitor/pool', {
      method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify({group, desired})});
    assert.equal((await submit('terra', 3, {})).status, 401);
    assert.equal((await submit('terra', 3, {Cookie, Origin:otherPort})).status, 403);
    assert.equal((await submit('main', 3, {Cookie})).status, 400);
    for (const count of [-1, 11, 1.4, '3']) assert.equal((await submit('terra', count, {Cookie})).status, 400);
    const result = await submit('terra', 3, {Cookie});
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), {group:'terra', desired:3});
  });
  await t.test('the World Monitor reader serves a shared snapshot behind the existing login', async () => {
    assert.equal((await request(publicOrigin, '/api/zhihu/brief')).status,401);
    assert.equal((await request(lan, '/api/zhihu/brief',{headers:{Cookie,Origin:otherPort}})).status,403);
    const route = '/api/world-monitor/reader';
    assert.equal((await request(lan, route)).status,401);
    assert.equal((await request(lan, route,{headers:{Cookie,Origin:otherPort}})).status,403);
    assert.deepEqual(JSON.parse((await request(lan, route,{headers:{Cookie}})).body).items,[]);
    const directory = path.join(fixture,'state','worldmonitor'), snapshot = path.join(directory,'reader.json');
    await fs.mkdir(directory,{recursive:true});
    try {
      await fs.writeFile(snapshot,JSON.stringify({briefAt:100, brief:[{title:'港口恢复作业'}]}));
      const result = await request(publicOrigin,route,{headers:{Authorization}});
      assert.equal(result.status,200);
      assert.equal(JSON.parse(result.body).brief[0].title,'港口恢复作业');
    } finally {
      await fs.unlink(snapshot);
      await fs.rmdir(directory);
      await fs.rmdir(path.dirname(directory)).catch(err => { if (err.code !== 'ENOTEMPTY') throw err; });
    }
  });
  await t.test('Möbius project reads require a same-origin login and a fixed read operation', async () => {
    const route = '/api/business/mobius?account=renjiyun&operation=docs&project=nry&limit=20';
    assert.equal((await request(lan, route)).status, 401);
    assert.equal((await request(lan, route, {headers:{Cookie, Origin:otherPort}})).status, 403);
    assert.equal((await request(lan, route + '&operation=pair', {headers:{Cookie}})).status, 400);
    assert.equal((await request(lan, route.replace('docs','pair'), {headers:{Cookie}})).status, 400);
    assert.equal((await request(lan, route + '&url=somewhere', {headers:{Cookie}})).status, 400);
    assert.deepEqual(JSON.parse((await request(publicOrigin, route, {headers:{Authorization}})).body),
      {account:'renjiyun', project:'nry', limit:20});
  });
  await t.test('chat mode changes apply to the named chat and reject unknown choices', async () => {
    const modes = [{id:'default',label:'默认模式'},{id:'humor',label:'搞笑模式'},{id:'inquiry',label:'探究'}];
    const selections = new Map();
    function modeBridge(id) {
      return {
        modeSettings: () => ({modes,selectedIds:selections.get(id) ?? []}),
        selectMode: choice => {
          if (!modes.some(mode => mode.id === choice)) return null;
          selections.set(id,[choice]);
          return {selected:choice};
        },
        selectModes: choices => {
          if (choices.includes('sq') && choices.includes('eli5')) return {error:'模式冲突'};
          selections.set(id, choices);
          return {selectedIds:choices};
        },
      };
    }
    Object.assign(bridge,modeBridge('main'));
    bridge.forChat = modeBridge;
    const cedar = '/api/chat/cedar/mode';
    const change = body => request(publicOrigin,cedar,{method:'POST',
      headers:{Authorization,Origin:publicOrigin,'Content-Type':'application/json'}, body:JSON.stringify(body)});
    try {
      assert.equal((await request(publicOrigin,cedar)).status,401);
      assert.deepEqual(JSON.parse((await change({mode:'humor'})).body),{selected:'humor'});
      assert.equal((await change({mode:'unknown'})).status,400);
      assert.deepEqual(JSON.parse((await change({modes:['humor','inquiry']})).body),{selectedIds:['humor','inquiry']});
      assert.equal((await change({modes:['eli5','sq']})).status,400);
      assert.equal((await change({modes:'humor'})).status,400);
      assert.equal((await change({modes:[], mode:'humor'})).status,400);
      assert.deepEqual(JSON.parse((await request(publicOrigin,cedar,{headers:{Authorization}})).body),{modes,selectedIds:['humor','inquiry']});
      assert.deepEqual(JSON.parse((await request(publicOrigin,'/api/mode',{headers:{Authorization}})).body),{modes,selectedIds:[]});
    } finally { delete bridge.forChat; }
  });
  await t.test('registered material descriptions open by project and material, with live files and scoped relative links', async () => {
    const dir = await fs.mkdtemp(path.join(fixture,'description-'));
    const entry = path.join(dir,'说明.md'), notes = path.join(dir,'主题.txt');
    const endpoint = '/api/business/material-description?project=chord&material=book';
    let reference = null;
    bridge.materialDescription = (project,id) => project === 'chord' && id === 'book' ? {description:reference} : null;
    const open = () => request(publicOrigin,endpoint,{headers:{Authorization}});
    try {
      await fs.writeFile(entry,'# 资料说明\n\n[主题](主题.txt)');
      await fs.writeFile(notes,'原页与适用条件');
      assert.equal((await request(publicOrigin,endpoint)).status,401);
      assert.deepEqual(JSON.parse((await open()).body),{entry:null});
      reference = {file:entry};
      const single = JSON.parse((await open()).body).entry;
      assert.equal(single.name,'说明.md');
      const preview = (await request(publicOrigin,single.url)).body;
      assert.match(preview,/<h1>资料说明<\/h1>/);
      assert.ok(preview.includes((await request(publicOrigin,'/scrollbars.css')).body));
      const linked = url => new URL(encodeURIComponent('主题.txt'),publicOrigin+url).pathname;
      assert.equal((await request(publicOrigin,linked(single.url))).status,404);
      reference.directory = dir;
      const bundle = JSON.parse((await open()).body).entry;
      assert.equal((await request(publicOrigin,linked(bundle.url))).body,'原页与适用条件');
      await fs.writeFile(entry,'# 修订后的说明');
      assert.match((await request(publicOrigin,bundle.url)).body,/修订后的说明/);
      assert.match((await request(publicOrigin,bundle.url+'?download=1')).headers['content-disposition'],/attachment/);
      assert.equal((await request(lan,bundle.url)).status,403);
    } finally {
      await fs.unlink(entry); await fs.unlink(notes); await fs.rmdir(dir);
    }
  });
  await t.test('Cedar media uses its conversation directory and signs the complete scoped path', async () => {
    const directory = path.join(root, 'state', 'chat-sessions', 'cedar');
    await fs.mkdir(directory, {recursive: true});
    const assetDirectory = await fs.mkdtemp(path.join(directory, 'web-origin-test-'));
    const attachment = path.join(assetDirectory, 'sample.txt');
    await fs.writeFile(attachment, 'Cedar attachment');
    bridge.forChat = id => {
      assert.equal(id, 'cedar');
      return {state: () => ({messages: [{id: 'named', audio: {id: 'recording'}, attachments: [{id: 'sample'}]}]}),
        audio: bridge.audio, attachment: () => ({name: 'sample.txt', path: attachment})};
    };
    try {
      const response = await request(publicOrigin, '/api/chat/cedar/state', {headers: {Authorization}});
      const message = JSON.parse(response.body).messages[0];
      for (const item of [message.audio, message.attachments[0]]) {
        assert.ok(item.url.startsWith('/api/chat/cedar/'));
        assert.equal((await request(publicOrigin, item.url)).status, 200);
        assert.equal((await request(publicOrigin, item.url.replace('/chat/cedar', ''))).status, 401);
      }
      assert.equal((await request(publicOrigin, message.attachments[0].url)).body, 'Cedar attachment');
    } finally {
      delete bridge.forChat;
      await fs.unlink(attachment);
      await fs.rmdir(assetDirectory);
    }
  });
  await t.test('retired recommendation endpoints are unavailable', async () => {
    for (const path of ['/api/zhihu', '/api/zhihu/item', '/zhihu-reader.js']) {
      assert.equal((await request(lan, path, {headers:{Cookie}})).status, 404);
    }
    for (const path of ['/api/zhihu/select', '/api/zhihu/run', '/api/zhihu/rule']) {
      assert.equal((await request(lan, path, {method:'POST', headers:{Cookie, Origin:lan}})).status, 404);
    }
  });
  await t.test('the canvas only starts a joke for a valid same-origin submission', async () => {
    const route = '/api/business/joke-runs';
    const id = '4bcc72fb-4b5a-4bf8-b136-fea63ac116cb';
    const post = {method: 'POST', headers: {Cookie, Origin: lan, 'Content-Type': 'application/json'}, body: JSON.stringify({id})};
    assert.equal((await request(lan, route)).status, 401);
    assert.equal((await request(lan, route, {...post, headers: {...post.headers, Origin: publicOrigin}})).status, 403);
    assert.equal((await request(lan, route, {...post, body: '{"id":"bad"}'})).status, 400);
    assert.deepEqual(jokeRuns, []);
    const response = await request(lan, route, post);
    assert.equal(response.status, 202);
    assert.deepEqual(JSON.parse(response.body), {run: {id, status: 'running'}});
    assert.deepEqual(JSON.parse((await request(lan, route, {headers: {Cookie}})).body), {runs: jokeRuns});
  });
  await t.test('code token transfers are authenticated, global and limited to eligible chat sessions', async () => {
    const route = '/api/code-token';
    const read = (path = route, headers = {Cookie}) => request(lan, path, {headers});
    const save = (body, headers = {Cookie, Origin:lan}, path = route) => request(lan, path, {
      method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(body)});
    const {sessions} = JSON.parse((await read('/api/chat-entries')).body);
    const target = sessions.find(id => id !== 'main');
    const valid = {target, revision:0};
    assert.equal((await read(route, {})).status, 401);
    assert.equal((await save(valid, {Origin:lan})).status, 401);
    assert.equal((await read(route, {Cookie, Origin:publicOrigin})).status, 403);
    assert.equal((await read(route, {Cookie, 'Sec-Fetch-Site':'cross-site'})).status, 403);
    assert.equal((await save(valid, {Cookie, Origin:otherPort})).status, 403);
    assert.equal((await read('/api/chat/main/code-token')).status, 404);
    assert.equal((await save(valid, undefined, '/api/chat/main/code-token')).status, 404);
    assert.equal((await read(route + '?session=main')).status, 400);
    assert.equal((await save(valid, undefined, route + '?session=main')).status, 400);
    assert.equal((await save(valid, {Cookie, Origin:lan, 'Content-Type':'text/plain'})).status, 415);
    assert.equal((await save({target:'x'.repeat(1100), revision:0})).status, 413);
    assert.deepEqual(JSON.parse((await read()).body), codeToken);
    // Registration alone does not qualify a session excluded by the runtime (e.g. a pool worker).
    assert.equal((await save(valid)).status, 400);
    for (const body of [null, {}, {target:'main'}, {target:'main', revision:'0'}, {target:'main', revision:-1},
      {target:'main', revision:0.5}, {target:'main', revision:0, holder:'main'}, {target:'unregistered', revision:0}]) {
      assert.equal((await save(body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(transfers, []);
    if (!target) return; // A main-only installation cannot transfer to another chat.
    codeToken.eligibleSessionIds.push(target);
    const saved = await save(valid);
    assert.equal(saved.status, 200);
    const expected = {holder:target, revision:1, eligibleSessionIds:['main',target]};
    assert.deepEqual(JSON.parse(saved.body), expected);
    const takeBack = revision => request(publicOrigin, route, {method:'POST',
      headers:{Authorization, Origin:publicOrigin, 'Content-Type':'application/json'}, body:JSON.stringify({target:'main', revision})});
    assert.equal((await takeBack(0)).status, 409);
    assert.deepEqual(JSON.parse((await read()).body), expected);
    assert.equal((await takeBack(1)).status, 200);
    assert.deepEqual(JSON.parse((await read()).body), {...expected, holder:'main', revision:2});
    assert.deepEqual(transfers, [valid, {target:'main', revision:0}, {target:'main', revision:1}]);
  });
  await t.test('global reminders support authenticated editing and reject stale revisions', async () => {
    const route = '/api/business/global-reminders';
    const post = (revision, items) => ({method:'POST', headers:{Cookie, Origin:lan, 'Content-Type':'application/json'},
      body:JSON.stringify({revision, items})});
    assert.equal((await request(lan, route)).status, 401);
    assert.equal((await request(lan, route, {headers:{Cookie, Origin:publicOrigin}})).status, 403);
    assert.equal((await request(lan, route, post(0, ['one\ntwo']))).status, 400);
    const saved = await request(lan, route, post(0, [' first ', 'second']));
    assert.equal(saved.status, 200);
    assert.deepEqual(JSON.parse(saved.body), {revision:1, items:['first', 'second']});
    assert.equal((await request(lan, route, post(0, ['stale']))).status, 409);
    assert.deepEqual(JSON.parse((await request(lan, route, {headers:{Cookie}})).body), JSON.parse(saved.body));
    assert.deepEqual(JSON.parse((await request(lan, route, post(1, []))).body), {revision:2, items:[]});
  });
  await t.test('project reminders require authenticated same-origin access and one registered project', async () => {
    const route = '/api/business/project-reminders';
    const alpha = route + '?project=alpha';
    const valid = {revision:0, items:['first']};
    const read = path => request(lan, path, {headers:{Cookie}});
    const save = (path, body = valid, headers = {Cookie, Origin:lan}) => request(lan, path, {
      method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(body)});
    assert.equal((await request(lan, alpha)).status, 401);
    assert.equal((await save(alpha, valid, {Origin:lan})).status, 401);
    assert.equal((await request(lan, alpha, {headers:{Cookie, Origin:otherPort}})).status, 403);
    assert.equal((await request(publicOrigin, alpha, {headers:{Authorization, 'Sec-Fetch-Site':'cross-site'}})).status, 403);
    assert.equal((await save(alpha, valid, {Cookie, Origin:otherPort})).status, 403);
    for (const query of ['', '?project=', '?project=%20alpha', '?project=a%0Ab', '?project=a%00b',
      '?project=alpha&project=beta', '?project=alpha&extra=1']) {
      assert.equal((await read(route + query)).status, 400, query);
      assert.equal((await save(route + query)).status, 400, query);
    }
    assert.equal((await read(route + '?project=missing')).status, 404);
    assert.equal((await save(route + '?project=missing')).status, 404);
    assert.equal((await save('/api/business/global-reminders?project=alpha')).status, 400);
    for (const body of [{items:[]}, {...valid, revision:-1}, {...valid, revision:0.5}, {...valid, project:'beta'},
      ...['text', [1], ['  '], ['a\nb'], ['a\rb'], ['a\0b']].map(items => ({revision:0, items}))]) {
      assert.equal((await save(alpha, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await save(alpha, {revision:0, items:['x'.repeat(32768)]})).status, 413);
    assert.equal((await save(alpha, valid, {Cookie, Origin:lan, 'Content-Type':'text/plain'})).status, 415);
    assert.deepEqual(JSON.parse((await read(alpha)).body), {revision:0, items:[]});
  });
  await t.test('project edits, conflicts and clearing preserve other project and global reminders', async () => {
    const route = '/api/business/project-reminders?project=';
    const alpha = route + 'alpha', beta = route + encodeURIComponent('项目 & B');
    const globalRoute = '/api/business/global-reminders';
    const read = async path => {
      const response = await request(lan, path, {headers:{Cookie}});
      assert.equal(response.status, 200);
      return JSON.parse(response.body);
    };
    const save = (path, revision, items) => request(publicOrigin, path, {method:'POST',
      headers:{Authorization, Origin:publicOrigin, 'Content-Type':'application/json'}, body:JSON.stringify({revision, items})});
    const shared = await read(globalRoute);
    const first = await save(alpha, 0, [' first ', '第二条']);
    assert.equal(first.status, 200);
    const saved = {revision:1, items:['first', '第二条']};
    assert.deepEqual(JSON.parse(first.body), saved);
    assert.deepEqual(JSON.parse((await save(alpha, 0, saved.items)).body), saved);
    assert.deepEqual(await read(alpha), saved);
    assert.deepEqual(await read(globalRoute), shared);
    assert.deepEqual(await read(beta), {revision:0, items:[]});
    assert.equal((await save(beta, 0, ['独立提醒'])).status, 200);
    const edits = await Promise.all([save(alpha, 1, ['left']), save(alpha, 1, ['right'])]);
    assert.deepEqual(edits.map(edit => edit.status).sort(), [200, 409]);
    const winner = JSON.parse(edits.find(edit => edit.status === 200).body);
    assert.equal(winner.revision, 2);
    assert.deepEqual(await read(alpha), winner);
    assert.equal((await save(alpha, 2, [])).status, 200);
    assert.deepEqual(await read(alpha), {revision:3, items:[]});
    assert.deepEqual(await read(beta), {revision:1, items:['独立提醒']});
    assert.deepEqual(await read(globalRoute), shared);
  });
  await t.test('only authenticated same-origin reads share the main call queue snapshot', async () => {
    const queues = '/api/session-call-queues';
    assert.equal((await request(lan, queues)).status, 401);
    assert.equal((await request(lan, queues, {headers: {Cookie, Origin: publicOrigin}})).status, 403);
    assert.deepEqual(JSON.parse((await request(lan, queues, {headers: {Cookie}})).body),
      {main: queue, sample: {current: queuedCall, waiting: []}});
    const route = '/api/call-queue';
    assert.equal((await request(lan, route)).status, 401);
    assert.equal((await request(publicOrigin, route, {headers: {Cookie}})).status, 401);
    assert.equal((await request(lan, route, {headers: {Cookie, Origin: publicOrigin}})).status, 403);
    assert.equal((await request(publicOrigin, route, {headers: {Authorization, 'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.equal(queueReads, 0);
    const replies = await Promise.all([request(lan, route, {headers: {Cookie}}), request(publicOrigin, route, {headers: {Authorization}})]);
    for (const reply of replies) {
      assert.equal(reply.status, 200);
      assert.deepEqual(JSON.parse(reply.body), {...queue, next: queuedCall, suspended: null, pendingInputs: []});
    }
    assert.equal(queueReads, 1);
  });
  await t.test('the session switch bypasses the model queue and refreshes both views', async () => {
    const post = (session, paused) => request(lan, '/api/session-pause', {method: 'POST',
      headers: {Cookie, Origin: lan, 'Content-Type': 'application/json'}, body: JSON.stringify({session, paused})});
    assert.equal((await post('unknown', true)).status, 404);
    assert.equal((await post('main', 'false')).status, 400);
    for (const paused of [true, true, false]) {
      assert.deepEqual(JSON.parse((await post('main', paused)).body), {paused});
      const get = async route => JSON.parse((await request(lan, route, {headers: {Cookie}})).body);
      assert.equal((await get('/api/call-queue')).paused, paused);
      assert.equal((await get('/api/session-call-queues')).main.paused, paused);
    }
  });
  await t.test('activity history and detail are read-only, authenticated and session-scoped', async () => {
    const list = '/api/activity?session=sample';
    const detail = '/api/activity/detail?session=sample&seq=7';
    assert.equal((await request(publicOrigin, list)).status, 401);
    assert.equal((await request(lan, detail, {headers: {Authorization}})).status, 401);
    assert.equal((await request(lan, detail, {headers: {Cookie, Origin: publicOrigin}})).status, 403);
    assert.deepEqual(JSON.parse((await request(publicOrigin, list + '&before=12', {headers: {Authorization}})).body),
      {items: [], nextBefore: 12});
    assert.deepEqual(JSON.parse((await request(lan, detail, {headers: {Cookie}})).body), {seq: 7, text: '正在读取榜单'});
    assert.equal((await request(lan, detail.replace('sample', 'other'), {headers: {Cookie}})).status, 404);
    assert.equal((await request(lan, list + '&before=-1', {headers: {Cookie}})).status, 400);
    assert.equal((await request(lan, '/api/activity/detail?session=sample', {headers: {Cookie}})).status, 400);
    assert.equal((await request(lan, '/api/activity?session=invalid%2Fid', {headers: {Cookie}})).status, 400);
  });
  const stored = loginSessions.db.prepare('SELECT digest, origin, expires FROM sessions ORDER BY origin').all();
  assert.deepEqual(stored.map(row => [row.origin, row.digest]), [[lan, digest(lanToken)], [publicOrigin, digest(token)]]);
  assert(stored.every(row => row.expires >= start + sessionLifetime * 1000 && row.expires <= Date.now() + sessionLifetime * 1000));
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Cookie}})).status, 401);
  assert.equal((await request(lan, '/api/state', {headers: {Authorization}})).status, 401);
  assert.equal((await request(lan, '/api/state', {headers: {Cookie: `__Host-loom-web=${token}`}})).status, 401);
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Authorization: `Bearer ${lanToken}`}})).status, 401);

  await t.test('records only safe diagnostics for failed authenticated polls and recovers', async () => {
    stateFailure = Object.assign(new Error('fixture error containing message data'), {status: 504});
    try {
      const response = await request(publicOrigin, '/api/state?ignored=fixture-private', {headers: {Authorization}});
      assert.equal(response.status, 504);
      assert.equal(syncDiagnostics.length, 1);
      const [{elapsedMs, ...record}] = syncDiagnostics;
      assert(Number.isInteger(elapsedMs) && elapsedMs >= 0);
      assert.deepEqual(record, {operation: 'state', channel: 'public', kind: 'gt_timeout', status: 504});
    } finally {
      stateFailure = undefined;
    }
    assert.equal((await request(publicOrigin, '/api/state', {headers: {Authorization}})).status, 200);
    assert.equal(syncDiagnostics.length, 1);
  });

  await t.test('one multipart message carries the recording and attachments together', async () => {
    const audio = {name: 'recording.webm', content: 'recorded audio bytes'};
    const files = [
      {name: 'contract.txt', content: 'contract bytes'},
      {name: 'notes.txt', content: 'note bytes'},
    ];
    const form = new FormData();
    form.append('text', 'caption');
    const modes = ['inquiry','board-interaction'];
    form.set('modes', JSON.stringify(modes));
    form.append('priority', '1');
    for (const {name, content} of files) form.append('files', new Blob([content]), name);
    form.append('audio', new Blob([audio.content]), audio.name);
    const send = async () => {
      const payload = new Response(form);
      return request(publicOrigin, '/api/messages', {
        method: 'POST',
        headers: {Authorization, Origin: publicOrigin, 'Content-Type': payload.headers.get('content-type')},
        body: Buffer.from(await payload.arrayBuffer()),
      });
    };

    const combined = await send();
    assert.equal(combined.status, 201);
    assert.deepEqual(JSON.parse(combined.body), {id: 'voice-message'});
    assert.deepEqual(submissions, [{audio, text: 'caption', files, priority: true, modes}]);

    form.append('audio', new Blob(['second recording']), 'second.webm');
    assert.equal((await send()).status, 400);
    assert.equal(submissions.length, 1);

    form.delete('audio');
    form.delete('priority');
    const text = await send();
    assert.equal(text.status, 201);
    assert.deepEqual(JSON.parse(text.body), {id: 'text-message'});
    assert.deepEqual(submissions[1], {text: 'caption', files, priority: false, modes});
    form.set('modes', '["sq","eli5"]');
    assert.equal((await send()).status, 400);
    form.set('modes', '"inquiry"');
    assert.equal((await send()).status, 400);
    form.delete('modes');

    form.delete('files');
    form.delete('text');
    form.append('audio', new Blob([audio.content]), audio.name);
    const voice = await send();
    assert.equal(voice.status, 201);
    assert.deepEqual(JSON.parse(voice.body), {id: 'voice-message'});
    assert.deepEqual(submissions[2], {audio, text: '', files: [], priority: false, modes:undefined});

    form.delete('audio');
    form.append('text', 'prioritized text');
    form.append('priority', '1');
    assert.equal((await send()).status, 201);
    assert.deepEqual(submissions[3], {text: 'prioritized text', files: [], priority: true, modes:undefined});
    form.append('priority', '1');
    assert.equal((await send()).status, 400);
    form.set('priority', new Blob(['1']), 'priority.txt');
    assert.equal((await send()).status, 400);
    assert.equal(submissions.length, 4);
  });

  await t.test('the retired message amendment endpoint returns not found even for an authorized sender', async () => {
    const response = await request(publicOrigin, '/api/correction', {
      method: 'POST',
      headers: {Authorization, Origin: publicOrigin, 'Content-Type': 'application/json'},
      body: JSON.stringify({messageId: state.activeMessageId, text: 'Add a detail'}),
    });
    assert.equal(response.status, 404);
  });

  await t.test('only authenticated same-origin promotion updates the specified queued row and invalidates older reads', async () => {
    const headers = {Authorization, Origin: publicOrigin, 'Content-Type': 'application/json'};
    const send = (body, requestHeaders = headers) =>
      request(publicOrigin, '/api/messages/promote', {method: 'POST', headers: requestHeaders, body});
    const payload = JSON.stringify({messageId: 'queued'});
    assert.equal((await send(payload, {Origin: publicOrigin})).status, 401);
    assert.equal((await send(payload, {...headers, Origin: otherPort})).status, 403);
    assert.equal((await send(payload, {...headers, 'Content-Type': 'text/plain'})).status, 415);
    for (const invalid of ['{', 'null', '{}', '{"messageId":42}', '{"messageId":"../queued"}']) {
      assert.equal((await send(invalid)).status, 400);
    }
    assert.equal((await send(JSON.stringify({messageId: 'q'.repeat(4096)}))).status, 413);
    const stale = await send(JSON.stringify({messageId: 'already-answered'}));
    assert.equal(stale.status, 409);
    assert.equal(JSON.parse(stale.body).error, '该消息已结束。');
    assert.equal(state.messages[1].priority, undefined);

    handler = freshHandler();
    const readStarted = Promise.withResolvers();
    const previousSnapshot = Promise.withResolvers();
    const previousState = state;
    const originalRead = bridge.state;
    bridge.state = () => {
      bridge.state = originalRead;
      readStarted.resolve();
      return previousSnapshot.promise;
    };
    const olderRead = request(publicOrigin, '/api/state', {headers: {Authorization}});
    try {
      await readStarted.promise;
      const accepted = await send(payload);
      assert.equal(accepted.status, 200);
      assert.deepEqual(JSON.parse(accepted.body), {ok: true});
    } finally {
      previousSnapshot.resolve(previousState);
    }
    assert.equal(JSON.parse((await olderRead).body).messages[1].priority, undefined);
    const refreshed = await request(publicOrigin, '/api/state', {headers: {Authorization}});
    assert.equal(JSON.parse(refreshed.body).messages[1].priority, true);
  });

  await t.test('feedback writes one field on the selected chat and reports stale updates', async () => {
    const headers = {Authorization, Origin: publicOrigin, 'Content-Type': 'application/json'};
    const send = (data, auth = headers, path = '/api/messages/feedback') =>
      request(publicOrigin, path, {method: 'POST', headers: auth, body: JSON.stringify(data)});
    const calls = [];
    const feedback = {revision: 1, liked: true, text: ''};
    const feedbackBridge = chat => ({saveReplyFeedback(id, patch) {
      calls.push({chat, id, patch});
      return id === 'missing' ? null : {ok: id !== 'stale', feedback};
    }});
    bridge.saveReplyFeedback = feedbackBridge('main').saveReplyFeedback;
    bridge.forChat = feedbackBridge;
    try {
      const like = {messageId: 'answer', revision: 0, liked: true};
      assert.equal((await send(like, {Origin: publicOrigin})).status, 401);
      assert.equal((await send(like, {...headers, Origin: otherPort})).status, 403);
      for (const data of [{...like, liked: 1}, {...like, text: ''}, {...like, revision: -1},
        {...like, messageId: '../escape'}, ...['x'.repeat(2001), '\0', '\ud800'].map(text =>
          ({messageId: 'answer', revision: 0, text}))]) assert.equal((await send(data)).status, 400);
      assert.deepEqual(calls, []);
      assert.deepEqual(JSON.parse((await send(like)).body), {ok: true, feedback});
      assert.equal((await send({messageId: 'answer', revision: 1, text: ' 建议 '}, headers,
        '/api/chat/cedar/messages/feedback')).status, 200);
      assert.deepEqual(calls, [
        {chat: 'main', id: 'answer', patch: {revision: 0, liked: true}},
        {chat: 'cedar', id: 'answer', patch: {revision: 1, text: '建议'}},
      ]);
      assert.equal((await send({...like, messageId: 'missing'})).status, 404);
      const stale = await send({...like, messageId: 'stale'});
      assert.equal(stale.status, 409);
      assert.deepEqual(JSON.parse(stale.body).feedback, feedback);
    } finally {
      delete bridge.forChat;
      delete bridge.saveReplyFeedback;
    }
  });

  await t.test('cancellation targets a single message and requires the authenticated origin', async () => {
    const headers = {Authorization, Origin: publicOrigin, 'Content-Type': 'application/json'};
    const send = (id, auth = headers) => request(publicOrigin, '/api/messages/cancel',
      {method: 'POST', headers: auth, body: JSON.stringify({messageId: id})});
    assert.equal((await send('queued', {Origin: publicOrigin})).status, 401);
    assert.equal((await send('queued', {...headers, Origin: otherPort})).status, 403);
    assert.equal((await send('../queued')).status, 400);
    assert.deepEqual(cancellations, []);
    assert.equal((await send('queued')).status, 200);
    assert.equal((await send('finished')).status, 409);
    assert.deepEqual(cancellations, ['queued', 'finished']);
  });

  await t.test('toolbar and session settings use the authenticated origin and reflect changes', async () => {
    const auth = {Authorization, Origin: publicOrigin};
    const json = {...auth, 'Content-Type': 'application/json; charset=utf-8'};
    const configured = {threadId: 'fixture-thread', model: 'fixture-model', effort: 'high', fast: true};
    const read = (pathname, headers = auth) => request(publicOrigin, pathname, {headers});
    const save = (body, headers = json) => request(publicOrigin, '/api/settings', {method: 'POST', headers, body});
    const rotate = (headers = auth, body) => request(publicOrigin, '/api/new-conversation', {method: 'POST', headers, body});

    assert.equal((await read('/api/toolbar', {Cookie})).status, 401);
    assert.equal((await read('/api/settings', {})).status, 401);
    assert.equal((await save(JSON.stringify(configured), {Origin: publicOrigin})).status, 401);
    assert.equal((await save(JSON.stringify(configured), {...json, Origin: otherPort})).status, 403);
    assert.equal((await rotate({Authorization, Origin: publicOrigin, 'Sec-Fetch-Site': 'cross-site'})).status, 403);
    assert.equal((await rotate({Origin: publicOrigin})).status, 401);
    assert.equal((await rotate(auth, '{}')).status, 400);
    assert.equal((await save(JSON.stringify(configured), auth)).status, 415);
    for (const malformed of ['{', '{}', JSON.stringify({...configured, threadId: null}), JSON.stringify({...configured, fast: 'true'})]) {
      assert.equal((await save(malformed)).status, 400);
    }
    assert.equal((await save(JSON.stringify({...configured, ignored: 'x'.repeat(4096)}))).status, 413);
    assert.deepEqual(saved, []);
    assert.equal(switches, 0);

    const lanToolbar = await request(lan, '/api/toolbar', {headers: {Cookie}});
    assert.equal(lanToolbar.status, 200);
    assert.deepEqual(JSON.parse(lanToolbar.body), toolbarStatus());
    assert.deepEqual(JSON.parse((await read('/api/settings')).body), settings);

    const updated = await save(JSON.stringify({...configured, extra: 'ignored'}));
    assert.equal(updated.status, 200);
    assert.deepEqual(saved, [configured]);
    assert.deepEqual(JSON.parse(updated.body), settings);
    const toolbar = JSON.parse((await read('/api/toolbar')).body);
    assert.equal(toolbar.current.effort, 'high');
    assert.equal(toolbar.current.fast, true);
    assert.equal(toolbar.contextPercent, 35);
    assert.equal(toolbar.weeklyPercent, 20);

    const rotated = await rotate();
    assert.equal(rotated.status, 200);
    assert.equal(switches, 1);
    assert.deepEqual(JSON.parse(rotated.body), {...toolbarStatus(), canRotate: false, contextPercent: null});
    assert.equal(JSON.parse((await read('/api/settings')).body).threadId, null);
  });

  const publicState = await request(publicOrigin, '/api/state', {headers: {Authorization}});
  assert.equal(publicState.status, 200);
  const {messages: [message], olderActiveMessages, olderLatestReplyMessages} = JSON.parse(publicState.body);
  assert.match(message.attachments[0].url, /^\/api\/attachment\/contract\?media=/);
  assert.match(message.audio.url, /^\/api\/audio\/recording\?media=/);
  assert.equal(olderActiveMessages[0].audio.url, message.audio.url);
  assert.equal(olderLatestReplyMessages[0].attachments[0].url, message.attachments[0].url);
  assert.ok(!message.audio.url.includes(token));
  const lanState = await request(lan, '/api/state', {headers: {Cookie}});
  assert.deepEqual(JSON.parse(lanState.body), state);

  await t.test('only authorized raster attachments are served inline for preview', async previewTest => {
    const attachmentDir = path.join(root, 'state', 'conversation');
    await fs.mkdir(attachmentDir, {recursive: true});
    const folder = await fs.mkdtemp(path.join(attachmentDir, 'web-preview-test-'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/WLEAAAAASUVORK5CYII=', 'base64');
    const files = [
      ['image', 'original.PNG', 'screenshot.png', png],
      ['vector', 'original.svg', 'vector.png', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ['contract', 'original.txt', 'contract.txt', 'fixture document'],
    ];
    previewTest.after(async () => {
      for (const [id, basename] of files) {
        attachmentFiles.delete(id);
        await fs.unlink(path.join(folder, basename)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
      await fs.rmdir(folder);
    });
    for (const [id, basename, name, content] of files) {
      const filePath = path.join(folder, basename);
      await fs.writeFile(filePath, content);
      attachmentFiles.set(id, {path: filePath, name});
    }

    const url = message.attachments.find(item => item.id === 'image').url;
    const publicPreview = `${url}&preview=1`;
    const privatePreview = '/api/attachment/image?preview=1';
    for (const result of [
      await request(publicOrigin, publicPreview, {headers: {'Sec-Fetch-Site': 'same-origin'}}),
      await request(lan, privatePreview, {headers: {Cookie}}),
    ]) {
      assert.equal(result.status, 200);
      assert.equal(result.headers['content-type'], 'image/png');
      assert.equal(result.headers['content-disposition'], undefined);
      assert.equal(result.headers['x-content-type-options'], 'nosniff');
      assert.equal(result.headers['cross-origin-resource-policy'], 'same-origin');
      assert.deepEqual(result.bytes, png);
    }
    const head = await request(publicOrigin, publicPreview, {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'image/png');
    assert.equal(head.headers['content-length'], String(png.length));
    assert.equal(head.bytes.length, 0);
    assert.equal((await request(publicOrigin, privatePreview)).status, 401);
    assert.equal((await request(lan, privatePreview)).status, 401);
    assert.equal((await request(publicOrigin, publicPreview, {headers: {'Sec-Fetch-Site': 'cross-site'}})).status, 401);

    for (const [id, , name] of files) {
      const downloadUrl = message.attachments.find(item => item.id === id).url;
      const download = await request(publicOrigin, downloadUrl);
      assert.equal(download.status, 200);
      assert.equal(download.headers['content-type'], 'application/octet-stream');
      assert.equal(download.headers['content-disposition'], `attachment; filename*=UTF-8''${name}`);
      if (id !== 'image') {
        assert.equal((await request(publicOrigin, `${downloadUrl}&preview=1`)).status, 415);
      }
    }
  });

  assert.equal((await request(publicOrigin, '/api/history?before=4', {headers: {Cookie}})).status, 401);
  assert.equal((await request(lan, '/api/history?before=4', {headers: {Authorization}})).status, 401);
  for (const query of ['', '?before=0', '?before=1.5', '?before=9007199254740992']) {
    assert.equal((await request(publicOrigin, `/api/history${query}`, {headers: {Authorization}})).status, 400);
  }
  const publicHistory = await request(publicOrigin, '/api/history?before=4', {headers: {Authorization}});
  assert.equal(publicHistory.status, 200);
  const {messages: [oldMessage], nextBefore} = JSON.parse(publicHistory.body);
  assert.equal(nextBefore, null);
  assert.equal(oldMessage.sequence, 3);
  assert.match(oldMessage.attachments[0].url, /^\/api\/attachment\/contract\?media=/);
  assert.equal((await request(publicOrigin, oldMessage.audio.url)).status, 200);
  const lanHistory = await request(lan, '/api/history?before=4', {headers: {Cookie}});
  assert.equal(lanHistory.status, 200);
  assert.deepEqual(JSON.parse(lanHistory.body), page);
  assert.deepEqual(historyCalls, [4, 4]);

  const range = await request(publicOrigin, message.audio.url, {headers: {Range: 'bytes=2-4'}});
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], 'bytes 2-4/10');
  assert.equal(range.body, '234');
  assert.equal((await request(publicOrigin, message.audio.url.replace('/recording?', '/another?'))).status, 401);
  assert.equal((await request(publicOrigin, message.audio.url, {headers: {'Sec-Fetch-Site': 'same-site'}})).status, 401);
  assert.equal((await request(publicOrigin, message.audio.url, {headers: {Origin: otherPort}})).status, 401);
  assert.equal((await request(lan, message.audio.url)).status, 401);

  await t.test('recent chat visits persist across origins with a fixed six-tab limit', async () => {
    const change = (route, data, origin=publicOrigin) => request(publicOrigin,route,{
      method:'POST',headers:{Origin:origin, Authorization,'Content-Type':'application/json'},body:JSON.stringify(data)});
    const recents = '/api/business/recent-chats', preference = '/api/preferences/chat-tabs';
    assert.equal((await request(publicOrigin,recents)).status,401);
    assert.equal((await change(recents,{id:'main'},otherPort)).status,403);
    assert.equal((await change(recents,{id:'unknown'})).status,400);
    assert.equal((await request(publicOrigin,preference,{headers:{Authorization}})).status,404);
    assert.equal((await change(preference,{limit:3})).status,404);
    const touch = await change(recents,{id:'cedar'});
    assert.equal(touch.status,200);
    const saved = JSON.parse((await request(lan,recents,{headers:{Cookie}})).body);
    assert.equal(saved.limit,6);
    assert.ok(saved.sessions.find(row => row.id==='cedar').at >= JSON.parse(touch.body).at);
    assert.equal(saved.sessions.some(row => row.id==='zhihu'),false);
  });

  await t.test('the account playback rate is shared across origins and rejects unsupported speeds', async () => {
    const save = (rate, headers) => request(publicOrigin, '/api/preferences/playback', {
      method: 'POST', headers: {Origin: publicOrigin, 'Content-Type': 'application/json', ...headers},
      body: JSON.stringify({rate}),
    });
    assert.equal((await save(1.5, {})).status, 401);
    assert.equal((await save(1.5, {Authorization, Origin: otherPort})).status, 403);
    assert.equal((await save(99, {Authorization})).status, 400);
    assert.equal((await save(1.5, {Authorization})).status, 200);
    const other = await request(lan, '/api/state', {headers: {Cookie}});
    assert.equal(JSON.parse(other.body).playback.rate, 1.5);
    const playback = fields => request(publicOrigin, '/api/preferences/playback', {
      method: 'POST', headers: {Origin: publicOrigin, 'Content-Type': 'application/json', Authorization},
      body: JSON.stringify(fields),
    });
    assert.deepEqual(JSON.parse(other.body).playback, {rate: 1.5, autoReplay: true, revision: 1});
    assert.equal((await playback({autoNarrate: true})).status, 400);
    assert.equal((await playback({autoReplay: 'off'})).status, 400);
    assert.deepEqual(JSON.parse((await playback({autoReplay: false, autoNarrate: true})).body),
      {rate: 1.5, autoReplay: false, revision: 2});
    assert.equal(JSON.parse((await save(1.25, {Authorization})).body).autoReplay, false);
    assert.equal(JSON.parse((await save(1.5, {Authorization})).body).autoReplay, false);
  });
  loginSessions.close();
  loginSessions = new LoginSessions(sessionFile);
  assert.equal(loginSessions.playbackPreference(username).rate, 1.5);
  assert.equal(loginSessions.playbackPreference(username).autoReplay, false);
  handler = freshHandler();
  const restoredState = await request(publicOrigin, '/api/state', {headers: {Authorization}});
  assert.equal(restoredState.status, 200);
  assert.equal((await request(lan, '/api/state', {headers: {Cookie}})).status, 200);
  const restoredAudio = JSON.parse(restoredState.body).messages[0].audio.url;
  assert.equal((await request(publicOrigin, message.audio.url)).status, 401);
  assert.equal((await request(publicOrigin, restoredAudio)).status, 200);
  assert.equal((await request(publicOrigin, '/api/logout', {method: 'POST', headers: {Authorization, Origin: publicOrigin}})).status, 200);
  assert.equal((await request(publicOrigin, restoredAudio)).status, 401);
  handler = freshHandler();
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Authorization}})).status, 401);

  const expired = loginSessions.issue(publicOrigin);
  loginSessions.db.prepare('UPDATE sessions SET expires = ? WHERE digest = ?').run(Date.now(), digest(expired));
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Authorization: `Bearer ${expired}`}})).status, 401);
  const lanLogout = await request(lan, '/api/logout', {method: 'POST', headers: {Cookie, Origin: lan}});
  assert.equal(lanLogout.status, 200);
  assert.match(lanLogout.headers['set-cookie'][0], /; Max-Age=0;/);
  handler = freshHandler();
  assert.equal((await request(lan, '/api/state', {headers: {Cookie}})).status, 401);

  const attempts = await Promise.all(Array.from({length: 9}, () => login(lan, lan, {username, password: 'wrong'})));
  assert.deepEqual(attempts.map(response => response.status).sort(), [...Array(8).fill(401), 429]);
});
