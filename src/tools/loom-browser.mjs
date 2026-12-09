import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkBrowserSession, sessionBrowser} from './session-browser.mjs';
import {root} from './paths.mjs';

const binary = path.join(root, 'workspace/.tools/browser-harness/Scripts/browser-harness.exe');
const state = path.join(root, 'state');

export async function runLoomBrowser(session, code, {existingOnly, stateDirectory = state} = {}) {
  checkBrowserSession(session);
  if (!code.trim()) throw Error('请从标准输入传入 Browser Harness 的 Python 操作。');
  await fs.access(binary);
  const {endpoint} = await sessionBrowser(existingOnly ? 'existing' : 'open', session, stateDirectory);
  if (!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f\d-]+$/i.test(endpoint))
    throw Error('浏览器连接未指向指定的本机会话实例。');
  // A restarted Chrome can reuse a port. Bind the daemon to that exact browser lifetime.
  const name = createHash('sha256').update(session + '\n' + endpoint).digest('hex').slice(0, 32);
  const env = {...process.env, PYTHONUTF8:'1', PYTHONIOENCODING:'utf-8', BU_CDP_WS:endpoint,
    BU_NAME:name, BH_OWNER:name, BH_HOME:path.join(stateDirectory, 'browser-harness', session), BH_OWNS_BROWSER:'0',
    BH_TAB_MARKER:'0', BH_IDLE_TIMEOUT:'120', BH_TELEMETRY:'0', BH_UPDATE_CHECK:'0'};
  // The session owns its local state even if the parent shell is configured for another harness.
  for (const key of ['BU_CDP_URL', 'BU_BROWSER_ID', 'BH_TMP_DIR', 'BH_RUNTIME_DIR', 'BH_AGENT_WORKSPACE', 'BH_CONFIG_DIR'])
    delete env[key];
  await new Promise((resolve, reject) => {
    const child = spawn(binary, [], {env, windowsHide:true, stdio:['pipe','inherit','inherit']});
    child.once('error', reject);
    child.stdin.on('error', reject);
    child.once('close', status => status === 0 ? resolve() : reject(Error('Browser Harness 退出码 ' + status)));
    child.stdin.end(code, 'utf8');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [session, mode, ...extra] = process.argv.slice(2);
  if (!session || (mode !== undefined && mode !== '--existing') || extra.length)
    throw Error('用法：node loom-browser.mjs 会话标识 [--existing]');
  process.stdin.setEncoding('utf8');
  let code = '';
  for await (const chunk of process.stdin) code += chunk;
  await runLoomBrowser(session, code, {existingOnly:mode === '--existing'});
}
