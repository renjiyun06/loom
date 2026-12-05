import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {requestBrowserAgent} from '../web/browser-agent.mjs';
import {chromiumPath} from './chromium.mjs';
import {root} from './paths.mjs';

const binary = path.join(root, 'workspace/.tools/browser-harness/Scripts/browser-harness.exe');
const state = path.join(root, 'state');

async function liveEndpoint(profile) {
  try {
    const [port, route] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    if (!/^\d{1,5}$/.test(port) || !/^\/devtools\/browser\/[a-f\d-]+$/i.test(route)) return;
    const origin = '127.0.0.1:' + port;
    const response = await fetch('http://' + origin + '/json/version', {redirect:'error', signal:AbortSignal.timeout(750)});
    const endpoint = 'ws://' + origin + route;
    if (response.ok && (await response.json()).webSocketDebuggerUrl === endpoint) return endpoint;
  } catch { /* A closed Chrome leaves its port file in the profile. */ }
}

async function sessionEndpoint(session, existingOnly) {
  const directory = path.join(state, 'browser-profiles');
  const profile = path.join(directory, session);
  if (!existingOnly) await fs.mkdir(profile, {recursive:true});
  if (!(await fs.readdir(directory)).includes(session)) throw Error('未找到与会话标识大小写完全一致的用户目录。');
  const existing = await liveEndpoint(profile);
  if (existing) return existing;
  if (existingOnly) throw Error('该会话当前没有可连接的浏览器。');
  const chrome = spawn(chromiumPath(), ['--user-data-dir=' + profile, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check'], {detached:true, stdio:'ignore'});
  let launchError;
  chrome.once('error', error => { launchError = error; });
  chrome.unref();
  for (let attempt = 0; attempt < 80; attempt++) {
    if (launchError) throw launchError;
    const endpoint = await liveEndpoint(profile);
    if (endpoint) return endpoint;
    await delay(150);
  }
  throw Error('指定会话的 Chrome 未开放本机连接，请检查该用户目录的浏览器。');
}

export async function runLoomBrowser(session, code, {businessDirectory, tabId, existingOnly, harnessState = path.join(state, 'browser-harness')} = {}) {
  if (typeof session !== 'string' || !/^[a-z\d][a-z\d._-]{0,95}$/i.test(session) || session.endsWith('.') ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(session)) throw Error('无效的 Loom 浏览器会话标识。');
  if (!code.trim()) throw Error('请从标准输入传入 Browser Harness 的 Python 操作。');
  await fs.access(binary);
  const lease = randomUUID();
  const target = businessDirectory && await requestBrowserAgent(businessDirectory, 'attach', lease, tabId);
  try {
    const endpoint = target ? target.endpoint : await sessionEndpoint(session, existingOnly);
    if (!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f\d-]+$/i.test(endpoint) || (target && !target.targetId))
      throw Error('浏览器连接未指向指定的本机实例或标签页。');
    // A restarted Chrome can reuse a port. Bind the daemon to that exact browser lifetime.
    const name = createHash('sha256').update(session + '\n' + endpoint).digest('hex').slice(0, 32);
    const env = {...process.env, PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8', BU_CDP_WS:endpoint,
      BU_NAME:name, BH_OWNER:name, BH_HOME:path.join(harnessState, session), BH_OWNS_BROWSER:'0',
      BH_TAB_MARKER:'0', BH_IDLE_TIMEOUT:'120', BH_TELEMETRY:'0', BH_UPDATE_CHECK:'0'};
    // The session owns its local state even if the parent shell is configured for another harness.
    for (const key of ['BU_CDP_URL', 'BU_BROWSER_ID', 'BH_TMP_DIR', 'BH_RUNTIME_DIR', 'BH_AGENT_WORKSPACE', 'BH_CONFIG_DIR'])
      delete env[key];
    if (target) code = 'switch_tab(' + JSON.stringify(target.targetId) + ')\n' + code;
    await new Promise((resolve, reject) => {
      const child = spawn(binary, [], {env, windowsHide:true, stdio:['pipe','inherit','inherit']});
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.once('close', status => status === 0 ? resolve() : reject(Error('Browser Harness 退出码 ' + status)));
      child.stdin.end(code, 'utf8');
    });
  } finally {
    if (target) await requestBrowserAgent(businessDirectory, 'release', lease);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [session, mode, tabId, ...extra] = process.argv.slice(2);
  if (!session || (mode && !['--business', '--existing'].includes(mode)) || (tabId && mode !== '--business') || extra.length)
    throw Error('用法：node loom-browser.mjs 会话标识 [--existing | --business [业务标签页 ID]]');
  process.stdin.setEncoding('utf8');
  let code = '';
  for await (const chunk of process.stdin) code += chunk;
  await runLoomBrowser(session, code, {
    businessDirectory: mode === '--business' && path.join(state, 'web/browser'), tabId, existingOnly:mode === '--existing'
  });
}
