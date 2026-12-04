import http from 'node:http';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {root} from '../tools/paths.mjs';

// Local IPC only. Neither this handshake nor Chrome's endpoint is served by Business.
const descriptor = directory => path.join(directory, 'agent-control.json');
export async function startBrowserAgent(directory, workspace) {
  const id = randomUUID(), token = randomUUID();
  const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\loom-browser-' + id : path.join(os.tmpdir(), 'loom-browser-' + id);
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token || req.headers.origin)
      return res.writeHead(403).end();
    const match = /^\/(attach|release)\/([a-zA-Z0-9_-]{1,96})(?:\/([\da-f-]{36}))?$/.exec(req.url);
    if (!match) return res.writeHead(400).end();
    try {
      const result = await workspace.agent(match[1], match[2], match[3]);
      res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(error.status ?? 503).end('后台浏览器未就绪：' + error.message);
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
  const file = descriptor(directory), tmp = file + '.' + id;
  try {
    await fs.mkdir(directory, {recursive: true});
    await fs.writeFile(tmp, JSON.stringify({socketPath, token}), {flag:'wx', mode:0o600});
    await fs.rename(tmp, file);
  } catch (error) {
    server.close();
    await fs.rm(tmp, {force:true});
    throw error;
  }
  return {close() {server.closeAllConnections(); server.close();}};
}

export async function requestBrowserAgent(directory, action, session, tab) {
  const {socketPath, token} = JSON.parse(await fs.readFile(descriptor(directory), 'utf8'));
  return new Promise((resolve, reject) => {
    const parts = [action, session, ...(tab ? [tab] : [])].map(encodeURIComponent);
    const req = http.request({socketPath, method:'POST', path:'/' + parts.join('/'),
      headers:{Authorization:'Bearer ' + token}, agent:false}, res => {
      let data = '';
      res.setEncoding('utf8').on('data', chunk => {data += chunk;}).once('error', reject).once('end', () => {
        try {
          if (res.statusCode !== 200) throw Error(data || '无效的后台浏览器连接请求。');
          resolve(JSON.parse(data));
        } catch (error) {reject(error);}
      });
    });
    req.once('error', reject).setTimeout(60000, () => req.destroy(Error('连接后台浏览器超时。'))).end();
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(import.meta.dirname, 'browser-agent.mjs')) {
  const [action, session, tab] = process.argv.slice(2);
  if (!['attach','release'].includes(action) || !session) throw Error('用法：browser-agent.mjs attach|release 会话名 [业务标签页 ID]');
  console.log(JSON.stringify(await requestBrowserAgent(path.join(root, 'state/web/browser'), action, session, tab)));
}
