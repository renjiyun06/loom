// Owned by the GT process. Closing its stdin requests an ordered shutdown.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import net from 'node:net';
import {createHmac, randomBytes} from 'node:crypto';
import {startWorldMonitorText} from './world-monitor-text.mjs';
import {decide} from './jev.mjs';
import {runSchedules, schedules} from './world-monitor-schedules.mjs';
import {PUBLIC_DATA_SCOPE} from '../../third_party/worldmonitor/scripts/_loom-public-data.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const project = path.join(root, 'third_party/worldmonitor');
const runtime = path.join(root, 'runtime/worldmonitor');
const state = path.join(root, 'state/worldmonitor');
const logs = path.join(root, 'logs/worldmonitor');
const redisDir = path.join(root, 'runtime/redis/Redis-7.4.11-Windows-x64-msys2');
const convexDir = path.join(root, 'state/convex');
const convexExe = path.join(root, 'runtime/convex/precompiled-2026-11-30-e48d3c8/backend/convex-local-backend.exe');
const relay = 'http://127.0.0.1:8079';
const interval = 30 * 60 * 1000;
const collectors = ['earthquakes', 'natural-events', 'weather-alerts', 'ecb-fx-rates', 'climate-news', 'insights'];
const execute = promisify(execFile);
const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const lifetime = new AbortController();
const stop = () => { lifetime.abort(); process.stdin.pause(); };
process.stdin.on('end', stop).on('error', stop).resume();
process.on('SIGTERM', stop).on('SIGINT', stop);
fs.mkdirSync(logs, {recursive:true});
function log(message) {
  fs.appendFileSync(path.join(logs, 'service.log'), new Date().toISOString() + ' ' + message + '\n');
}

function launch(name, exe, args, cwd, env, logfile) {
  fs.mkdirSync(path.dirname(logfile), {recursive:true});
  if (fs.existsSync(logfile) && fs.statSync(logfile).size > 8 * 1024 * 1024)
    fs.renameSync(logfile, logfile + '.previous');
  const fd = fs.openSync(logfile, 'a');
  let child;
  try { child = spawn(exe, args, {cwd, env, windowsHide:true, stdio:['ignore', fd, fd]}); }
  finally { fs.closeSync(fd); }
  const done = new Promise(resolve => {
    child.on('error', error => log(name + ' ' + error.code));
    child.once('close', (code, signal) => resolve(code ?? signal ?? 'stopped'));
  });
  log(name + ' started pid=' + child.pid);
  return {name, child, done};
}
async function terminate(service) {
  const {child, done} = service;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      await execute(path.join(process.env.SystemRoot,'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        {windowsHide:true, timeout:4000});
    } catch { if (child.exitCode === null && child.signalCode === null) child.kill(); }
  }
  await done;
}
async function waitUntil(name, probe, signal, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try { if (await probe()) { log(name + ' ready'); return; } } catch {}
    await delay(350, null, {signal});
  }
  throw new Error(name + ' readiness timeout');
}
async function checkPort(port) {
  const server = net.createServer();
  await new Promise((resolve,reject) => {
    server.once('error', () => reject(new Error('Port already in use: ' + port)));
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}
const seedWrapper = path.join(root,'src/tools/world-monitor-seed.mjs');
async function runCollector(name, entry, env, timeout, signal) {
  signal.throwIfAborted();
  const job = launch(name, process.execPath, [seedWrapper, path.resolve(project, entry)], project, env,
    path.join(logs, 'collect-' + name + '.log'));
  let stopping;
  const cancel = () => { stopping ??= terminate(job).catch(error => log(name + ' stop: ' + error.message)); };
  const timer = setTimeout(cancel, timeout);
  signal.addEventListener('abort', cancel, {once:true});
  try {
    const code = await job.done;
    await stopping;
    return stopping ? 'interrupted' : code;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
async function collectReader(textEnv, signal) {
  const entry = path.join(root, 'src/tools/world-monitor-reader.mjs');
  while (!signal.aborted) {
    const next = Date.now() + 5 * 60_000;
    const result = await runCollector('reader', entry, {...process.env, ...textEnv}, 150_000, signal);
    if (result !== 0 && !signal.aborted) log('news reader refresh: ' + result);
    await delay(Math.max(1000, next - Date.now()), null, {signal});
  }
}
async function collect(env, textEnv, historyEnv, signal) {
  const file = path.join(state,'collection.json');
  while (!signal.aborted) {
    const now = Date.now();
    const report = {started:new Date(now).toISOString(), next:new Date(now + interval).toISOString(), jobs:{}};
    const save = () => {
      fs.writeFileSync(file + '.tmp', JSON.stringify(report, null, 2));
      fs.renameSync(file + '.tmp', file);
    };
    save();
    for (const name of collectors) {
      signal.throwIfAborted();
      const insights = name === 'insights';
      let workerEnv = env;
      if (insights) workerEnv = {...env, ...textEnv, API_BASE_URL:'http://127.0.0.1:3000'};
      if (name === 'earthquakes' || name === 'natural-events') workerEnv = {...env, ...historyEnv};
      report.jobs[name] = await runCollector(name, 'scripts/seed-' + name + '.mjs', workerEnv,
        insights ? 360000 : 240000, signal);
      signal.throwIfAborted();
      save();
    }
    report.finished = new Date().toISOString();
    save();
    log('collection ' + JSON.stringify(report.jobs));
    await delay(Math.max(1000, now + interval - Date.now()), null, {signal});
  }
}

async function run() {
  const keys = readJSON(path.join(state, 'private/access.json'));
  const historyFile = path.join(state, 'private/history.json');
  const embeddingFile = path.join(state, 'private/openrouter-embeddings.key');
  const history = fs.existsSync(historyFile) ? readJSON(historyFile) : null;
  const embeddingKey = fs.existsSync(embeddingFile) ? fs.readFileSync(embeddingFile, 'utf8').trim() : '';
  const historySite = 'http://127.0.0.1:3211';
  const historyWriter = history ? {CONVEX_SITE_URL:historySite, RELAY_SHARED_SECRET:history.ingest} : {};
  const historyReader = history ? {LOOM_WM_HISTORY_SITE_URL:historySite, LOOM_WM_HISTORY_READ_SECRET:history.read,
    WORLDMONITOR_VALID_KEYS:[process.env.WORLDMONITOR_VALID_KEYS, history.operator].filter(Boolean).join(',')} : {};
  const {instanceName, instanceSecret} = readJSON(path.join(convexDir, 'private/instance.json'));
  const layoutEnv = history ? {LOOM_LAYOUT_SECRET: createHmac('sha256', instanceSecret)
    .update('loom-world-monitor-layout-v1').digest('hex')} : {};
  const dbDir = path.join(convexDir,'data');
  const redisData = path.join(state,'redis');
  const proxy = path.join(runtime, 'proxy/redis-rest-proxy.mjs');
  const proxySource = path.join(project, 'docker/redis-rest-proxy.mjs');
  const vite = path.join(project, 'node_modules/vite/bin/vite.js');
  const redisConf = path.join(state,'private/redis.conf');
  for (const required of [proxySource, vite, convexExe, redisConf]) fs.accessSync(required);
  const redisEnv = {...process.env, REDISCLI_AUTH:keys.redis};
  const redisCommand = (...args) => execute(path.join(redisDir,'redis-cli.exe'), ['-h','127.0.0.1','-p','6379',...args],
    {env:redisEnv, windowsHide:true, timeout:10000});
  const env = {...process.env, NODE_USE_SYSTEM_CA:'1', UPSTASH_REDIS_REST_URL:relay, UPSTASH_REDIS_REST_TOKEN:keys.rest,
    UPSTASH_ALLOW_INSECURE_HTTP:'true', PATH:path.dirname(process.execPath) + path.delimiter + process.env.PATH};
  const failed = new AbortController();
  const signal = AbortSignal.any([lifetime.signal, failed.signal]);
  const services = [];
  function service(...args) {
    const entry = launch(...args);
    services.push(entry);
    entry.done.then(code => {
      if (!signal.aborted) log(entry.name + ' exited: ' + code);
      failed.abort(new Error(entry.name + ' exited: ' + code));
    });
    return entry;
  }
  let redisReady = false;
  let textBridge;
  try {
    for (const port of [6379,8079,3210,3211,3000]) await checkPort(port);
    signal.throwIfAborted();
    // The installed Redis client lives alongside the staged proxy.
    if (!fs.existsSync(proxy) || !fs.readFileSync(proxy).equals(fs.readFileSync(proxySource))) {
      fs.copyFileSync(proxySource, proxy + '.tmp');
      fs.renameSync(proxy + '.tmp', proxy);
    }
    // The MSYS build accepts POSIX-style relative paths from its data directory.
    service('redis', path.join(redisDir,'redis-server.exe'), ['../private/redis.conf'], redisData, process.env, path.join(logs,'redis/startup.log'));
    await waitUntil('redis', async () => (await redisCommand('PING')).stdout.trim() === 'PONG', signal);
    redisReady = true;
    service('redis-rest', process.execPath, [proxy], path.dirname(proxy),
      {...process.env, SRH_BIND_HOST:'127.0.0.1', PORT:'8079', SRH_TOKEN:keys.rest, REDIS_URL:'redis://:' + keys.redis + '@127.0.0.1:6379'}, path.join(logs,'redis/rest.log'));
    await waitUntil('redis-rest', async () => {
      const r = await fetch(relay, {method:'POST', headers:{Authorization:'Bearer ' + keys.rest, 'Content-Type':'application/json'},
        body:'["PING"]', signal:AbortSignal.timeout(2000)});
      return r.ok && (await r.json()).result === 'PONG';
    }, signal);
    service('convex', convexExe, ['--interface','127.0.0.1','--port','3210','--site-proxy-port','3211',
      '--convex-origin','http://127.0.0.1:3210','--convex-site','http://127.0.0.1:3211','--disable-beacon',
      '--instance-name',instanceName,'--instance-secret',instanceSecret,'--local-storage',path.join(dbDir,'storage'),
      path.join(dbDir,'convex.sqlite3')], dbDir, process.env, path.join(root,'logs/convex/backend.log'));
    await waitUntil('convex', async () => (await (await fetch('http://127.0.0.1:3210/instance_name',
      {signal:AbortSignal.timeout(2000)})).text()).trim() === instanceName, signal);
    textBridge = await startWorldMonitorText(path.join(state, 'text.sqlite'), {embeddingKey, judge:decide});
    const embeddingEnv = history ? {LOOM_WM_EMBED_URL:textBridge.url + '/embeddings',
      LOOM_WM_EMBED_TOKEN:textBridge.embeddingToken} : {};
    const textEnv = {LOOM_WM_TEXT_URL:textBridge.url, LOOM_WM_TEXT_TOKEN:textBridge.token,
      LOOM_WM_DIGEST_WARM_TOKEN:randomBytes(32).toString('hex')};
    service('dashboard', process.execPath, [vite,'--host','127.0.0.1','--port','3000','--strictPort'], project,
      {...env, ...textEnv, ...historyReader, ...embeddingEnv, ...layoutEnv, BROWSER:'none', WM_SESSION_SECRET:keys.session}, path.join(logs,'dashboard.log'));
    await waitUntil('dashboard', async () => {
      // A cold Vite entry graph can take longer than a minute to transform.
      const r = await fetch('http://127.0.0.1:3000/', {method:'HEAD', signal:AbortSignal.timeout(30000)});
      return r.ok && r.headers.get('content-type')?.includes('text/html');
    }, signal, 240000);
    const jobs = schedules(readJSON(path.join(project,'scripts/railway-services.json')),
      readJSON(path.join(project,'scripts/railway-native-autodeploy-fleet.json')));
    for (const job of jobs) fs.accessSync(path.join(project,job.entry));
    const workerEnv = {...env, ...textEnv, LOOM_WM_DATA_SCOPE:PUBLIC_DATA_SCOPE,
      LOOM_WM_SEED_WRAPPER:seedWrapper, API_BASE_URL:'http://127.0.0.1:3000'};
    const loops = [collectReader(textEnv, signal), collect(env, textEnv, {...historyWriter, ...embeddingEnv}, signal),
      runSchedules(jobs, path.join(state,'schedules.json'),
        job => runCollector(job.name, job.entry, workerEnv, job.timeout, signal), signal, log)];
    try { await Promise.all(loops); }
    finally { failed.abort(); await Promise.allSettled(loops); }
  } finally {
    await textBridge?.close();
    for (const entry of services.reverse()) {
      if (entry.name === 'redis' && redisReady && entry.child.exitCode === null && entry.child.signalCode === null) {
        try {
          await redisCommand('SHUTDOWN','SAVE');
          await Promise.race([entry.done, delay(1500, null, {ref:false})]);
        } catch {}
      }
      await terminate(entry);
    }
    if (services.length) log('service group stopped');
  }
}

while (!lifetime.signal.aborted) {
  try { await run(); }
  catch (error) { if (!lifetime.signal.aborted) log('service group: ' + error.message); }
  if (!lifetime.signal.aborted) await delay(5000, null, {signal:lifetime.signal}).catch(() => {});
}
