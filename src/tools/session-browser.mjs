import {execFile, spawn} from 'node:child_process';
import {randomInt} from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {chromiumPath} from './chromium.mjs';
import {root} from './paths.mjs';

const run = promisify(execFile);
const firstPort = 29222, lastPort = 30222;
const stateDirectory = path.join(root, 'state');
const sessionColumns = 'session, profile, port, endpoint';

export function checkBrowserSession(session) {
  if (typeof session !== 'string' || !/^[a-z\d][a-z\d._-]{0,95}$/i.test(session) || session.endsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(session)) throw Error('无效的 Loom 浏览器会话标识。');
}

async function endpointAt(port) {
  try {
    const host = '127.0.0.1:' + port;
    const response = await fetch('http://' + host + '/json/version', {redirect:'error', signal:AbortSignal.timeout(700)});
    if (!response.ok) return;
    const endpoint = (await response.json()).webSocketDebuggerUrl;
    const address = new URL(endpoint);
    if (address.origin === 'ws://' + host && /^\/devtools\/browser\/[a-f\d-]+$/i.test(address.pathname) &&
        address.href === address.origin + address.pathname) return address.href;
  } catch { /* The registered instance may already be closed. */ }
}

// Look up only this profile's top-level process. This also recovers a launch
// interrupted between Chrome starting and the registry transaction committing.
async function profileOwner(profile) {
  const script = path.join(import.meta.dirname, 'find-session-browser.ps1');
  const {stdout} = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, profile],
    {windowsHide:true, timeout:10000});
  return stdout.trim() ? JSON.parse(stdout) : null;
}

async function freePort(port) {
  const socket = net.createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', error => ['EADDRINUSE', 'EACCES'].includes(error.code) ? resolve(false) : reject(error));
    socket.listen(port, '127.0.0.1', () => socket.close(() => resolve(true)));
  });
}

async function ownedEndpoint(port, pid, child) {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) return;
    if (!child) {
      try { process.kill(pid, 0); }
      catch (error) { if (error.code === 'ESRCH') return; throw error; }
    }
    const endpoint = await endpointAt(port);
    if (endpoint) {
      const {stdout} = await run('netstat.exe', ['-ano', '-p', 'tcp'], {windowsHide:true, maxBuffer:8 * 1024 * 1024});
      const matches = stdout.split(/\r?\n/).some(line => {
        const columns = line.trim().split(/\s+/);
        return columns[0] === 'TCP' && columns[1] === '127.0.0.1:' + port &&
          columns[2] === '0.0.0.0:0' && Number(columns.at(-1)) === pid;
      });
      if (!matches) throw Error('调试端口已被另一个进程占用。');
      return endpoint;
    }
    await delay(150);
  }
  throw Error('会话 Chrome 未能在指定的本机端口启动。');
}

async function selectPort(db, session, previous) {
  const reserved = new Set(db.prepare('SELECT port FROM browsers WHERE session <> ?').all(session).map(row => row.port));
  if (previous && !reserved.has(previous) && await freePort(previous)) return previous;
  const ports = Array.from({length:lastPort-firstPort+1}, (_, i) => firstPort+i).filter(port => !reserved.has(port));
  while (ports.length) {
    const index = randomInt(ports.length), port = ports[index];
    ports[index] = ports.at(-1);
    ports.pop();
    if (await freePort(port)) return port;
  }
  throw Error('29222–30222 范围内没有可用的会话浏览器端口。');
}

export async function sessionBrowser(action, session, directory = stateDirectory) {
  const listing = action === 'list' || action === 'status';
  if (!listing && !['open', 'existing', 'background'].includes(action)) throw Error('未知的会话浏览器操作。');
  if (!listing) checkBrowserSession(session);
  const db = new DatabaseSync(path.join(directory, 'session-browsers.sqlite'));
  try {
    // Yield while another caller is launching, including callers in this process.
    const deadline = Date.now() + 60000;
    for (;;) {
      try { db.exec('BEGIN IMMEDIATE'); break; }
      catch (error) {
        if (error.errcode !== 5 || Date.now() >= deadline) throw error;
        await delay(100);
      }
    }
    db.exec('CREATE TABLE IF NOT EXISTS browsers (' +
      'session TEXT PRIMARY KEY COLLATE NOCASE, profile TEXT UNIQUE NOT NULL, port INTEGER UNIQUE NOT NULL ' +
      'CHECK(port BETWEEN 29222 AND 30222), endpoint TEXT NOT NULL)');
    if (listing) {
      const rows = db.prepare('SELECT ' + sessionColumns + ' FROM browsers ORDER BY session').all();
      db.exec('COMMIT');
      if (action === 'list') return rows.map(({session, profile, port}) => ({session, profile, port}));
      return Promise.all(rows.map(async ({session, profile, port, endpoint}) =>
        ({session, profile, port, running:(await endpointAt(port)) === endpoint})));
    }
    const previous = db.prepare('SELECT ' + sessionColumns + ' FROM browsers WHERE session=?').get(session);
    const parent = path.join(directory, 'browser-profiles'), profile = path.join(parent, session);
    if (previous && (previous.session !== session || previous.profile !== profile)) throw Error('会话标识或用户目录不匹配。');
    if (previous && await endpointAt(previous.port) === previous.endpoint) return previous;
    if (action === 'open') await fs.mkdir(profile, {recursive:true});
    if (!(await fs.readdir(parent).catch(error => { if (error.code === 'ENOENT') return []; throw error; })).includes(session))
      throw Error('未找到与会话标识大小写完全一致的用户目录。');
    const owner = await profileOwner(profile);
    let port, endpoint;
    if (owner) {
      port = owner.port;
      if (port < firstPort || port > lastPort) {
        if (action !== 'existing')
          throw Error('该会话的旧 Chrome 仍在运行。请关闭它后再打开，原用户目录会继续使用。');
        // Allow existing-only operations, including cleanup, on pre-registry windows.
        if (!port) {
          const file = await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
          port = Number(file.split(/\r?\n/, 1)[0]);
        }
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('旧浏览器的调试端口无效。');
        const existing = await ownedEndpoint(port, owner.pid);
        if (!existing) throw Error('该会话当前没有可连接的浏览器。');
        return {session, profile, port, endpoint:existing};
      }
      endpoint = await ownedEndpoint(port, owner.pid);
    }
    if (!endpoint) {
      if (action === 'existing') throw Error('该会话当前没有可连接的浏览器。');
      port = await selectPort(db, session, previous?.port);
      const child = spawn(chromiumPath(), ['--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=' + port, '--no-first-run', '--no-default-browser-check',
        ...(action === 'background' ? ['--no-startup-window'] : [])], {detached:true, windowsHide:true, stdio:'ignore'});
      await new Promise((resolve, reject) => child.once('error', reject).once('spawn', resolve));
      child.unref();
      try {
        endpoint = await ownedEndpoint(port, child.pid, child);
        if (!endpoint) throw Error('会话 Chrome 在调试端口就绪前已退出。');
      } catch (error) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        throw error;
      }
    }
    db.prepare('INSERT INTO browsers(session,profile,port,endpoint) VALUES(?,?,?,?) ON CONFLICT(session) ' +
      'DO UPDATE SET port=excluded.port, endpoint=excluded.endpoint').run(session, profile, port, endpoint);
    // Existing profile consumers can still borrow this exact browser lifetime.
    const portFile = path.join(profile, 'DevToolsActivePort');
    await fs.writeFile(portFile + '.loom.tmp', port + '\n' + new URL(endpoint).pathname);
    await fs.rename(portFile + '.loom.tmp', portFile);
    db.exec('COMMIT');
    return {session, profile, port, endpoint};
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await sessionBrowser(process.argv[2], process.argv[3]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
