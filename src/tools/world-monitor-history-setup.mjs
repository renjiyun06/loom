// One-time setup (or explicit upgrade) of the Loom-owned local history deployment.
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const project = path.join(root, 'third_party/worldmonitor');
const privateDir = path.join(root, 'state/worldmonitor/private');
const file = path.join(privateDir, 'history.json');
const instance = JSON.parse(fs.readFileSync(path.join(root, 'state/convex/private/instance.json'), 'utf8'));
const url = 'http://127.0.0.1:3210';
const response = await fetch(url + '/instance_name', { signal: AbortSignal.timeout(3000) });
if (!response.ok || (await response.text()).trim() !== instance.instanceName)
  throw new Error('Expected the Loom-managed Convex instance on port 3210');

if (!fs.existsSync(file)) {
  const key = () => randomBytes(32).toString('base64url');
  const temp = file + '.' + key() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ ingest: key(), read: key(), operator: key() }), { flag: 'wx', mode: 0o600 });
  try { fs.linkSync(temp, file); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { fs.unlinkSync(temp); }
}
const secrets = JSON.parse(fs.readFileSync(file, 'utf8'));
const layoutSecret = createHmac('sha256', instance.instanceSecret).update('loom-world-monitor-layout-v1').digest('hex');
const env = { ...process.env, CONVEX_SELF_HOSTED_URL: url, CONVEX_SELF_HOSTED_ADMIN_KEY: instance.adminKey };
delete env.CONVEX_DEPLOY_KEY;
delete env.CONVEX_DEPLOYMENT;
function convex(args, input) {
  const result = spawnSync(process.execPath, [path.join(project, 'node_modules/convex/bin/main.js'), ...args], {
    cwd: path.join(project, 'local-history'), env, encoding: 'utf8', input, windowsHide: true,
  });
  if (result.status !== 0) {
    let reason = result.error?.message || result.stderr || 'Convex command failed';
    for (const value of [instance.adminKey, instance.instanceSecret, layoutSecret, ...Object.values(secrets)]) {
      reason = reason.replaceAll(value, '[redacted]');
    }
    throw new Error(reason);
  }
}
convex(['deploy', '--yes', '--codegen', 'disable', '--typecheck', 'disable']);
convex(['env', 'set', 'RELAY_SHARED_SECRET'], secrets.ingest);
convex(['env', 'set', 'CONVEX_SERVER_SHARED_SECRET'], secrets.read);
convex(['env', 'set', 'LOOM_LAYOUT_SECRET'], layoutSecret);
convex(['run', 'intelHistory:_seedAppendLock', '{}']);
console.log('Local World Monitor history schema, routes and append lock are ready.');
