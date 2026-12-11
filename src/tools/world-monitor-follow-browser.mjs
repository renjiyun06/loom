import {setTimeout as delay} from 'node:timers/promises';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {sessionBrowser} from './session-browser.mjs';

const followUrl = 'https://www.zhihu.com/follow';

// Runs inside the rendered /follow page. Only read the card's own permalink,
// never a question quoted inside a pin or the parent question of an answer.
export function readFollowPage() {
  const clean = (value, limit = 250) => (value ?? '').replace(/[\u200b-\u200d]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
  if (/\/(signin|account\/unhuman|captcha)(\/|$)/.test(location.pathname) ||
      document.querySelector('.SignFlow, .Captcha-container, .VerificationCode, iframe[src*="captcha"]') ||
      /安全验证|访问异常/.test(document.title)) return {state:'login'};
  if (location.origin !== 'https://www.zhihu.com' || !/^\/follow\/?$/.test(location.pathname)) return {state:'waiting'};
  const rows = [];
  for (const card of document.querySelectorAll('.TopstoryItem-isFollow')) {
    const source = card.querySelector('.FeedSource-firstline');
    const item = card.querySelector('.ContentItem');
    if (!source || !item) continue;
    const actors = [...source.querySelectorAll('.UserLink a[href]')];
    const line = source.cloneNode(true);
    line.querySelectorAll('.UserLink, img, svg').forEach(node => node.remove());
    const [action, when] = clean(line.textContent).split(/\s*[·•]\s*/);
    if (!action || !actors.length) continue;
    const heading = item.querySelector('.ContentItem-title');
    const anchor = item.matches('.PinItem') ? item.querySelector('.ContentItem-time a[href*="/pin/"]') :
      heading?.querySelector('a[href*="/answer/"], a[href*="zhuanlan.zhihu.com/p/"]') ?? heading?.querySelector('a[href]');
    const links = [...item.querySelectorAll('meta[itemprop="url"]')].map(node => node.content);
    if (anchor) links.push(anchor.href);
    const paths = links.flatMap(value => {
      try {
        const u = new URL(value, location.href);
        if (!['www.zhihu.com','zhuanlan.zhihu.com','zhihu.com'].includes(u.hostname)) return [];
        return [u.pathname.replace(/\/$/, '')];
      } catch { return []; }
    });
    const path = paths.find(p => /^\/question\/\d+\/answer\/\d+$/.test(p)) ??
      paths.find(p => /^\/(pin|p|question)\/\d+$/.test(p));
    if (!path) continue;
    const kind = path.includes('/answer/') ? '回答' : path.startsWith('/pin/') ? '想法' : path.startsWith('/p/') ? '文章' : '问题';
    const url = (kind === '文章' ? 'https://zhuanlan.zhihu.com' : 'https://www.zhihu.com') + path;
    const excerpt = clean(item.querySelector('.RichContent-inner .RichText, .RichContent-inner')?.textContent, 380);
    const title = clean(heading?.textContent) || excerpt.slice(0, 65) || kind;
    const author = clean(item.querySelector('.AuthorInfo meta[itemprop="name"]')?.content ||
      item.querySelector('.AuthorInfo .UserLink-link')?.textContent ||
      card.querySelector('.FeedSource-byline .UserLink-link')?.textContent);
    const published = item.querySelector('meta[itemprop="datePublished"]')?.content || '';
    for (const actor of actors) {
      rows.push({actor:clean(actor.textContent, 90), actorKey:new URL(actor.href).pathname,
        action:clean(action, 80), when:clean(when, 60), title, excerpt, url, kind,
        author:author || (/^(发布|回答|添加|发表)/.test(action) ? clean(actor.textContent, 90) : ''), published});
    }
  }
  if (rows.length) return {state:'ready', rows};
  if (document.querySelector('.AppHeader-login, .AppHeader-unlogin')) return {state:'login'};
  return {state:'waiting'};
}

async function connect(action, signal) {
  const {endpoint} = await sessionBrowser(action, 'main');
  signal.throwIfAborted();
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let serial = 0;
  const close = () => socket.close();
  signal.addEventListener('abort', close, {once:true});
  socket.onclose = () => {
    signal.removeEventListener('abort', close);
    for (const waiter of pending.values()) waiter.reject(Error('Browser disconnected'));
    pending.clear();
  };
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error) waiter.reject(Error(msg.error.message));
    else waiter.resolve(msg.result);
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(Error('Browser unavailable'));
  });
  return {close, command(method, params = {}, sessionId) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const id = ++serial;
      pending.set(id, {resolve, reject});
      socket.send(JSON.stringify({id, method, params, sessionId}));
    });
  }};
}

export async function openFollowLogin() {
  const connection = await connect('open', AbortSignal.timeout(20_000));
  try {
    const {targetInfos} = await connection.command('Target.getTargets');
    const existing = targetInfos.find(t => t.type === 'page' && (t.url === followUrl || t.url.startsWith('https://www.zhihu.com/signin')));
    if (existing) await connection.command('Target.activateTarget', {targetId:existing.targetId});
    else await connection.command('Target.createTarget', {url:followUrl});
  } finally { connection.close(); }
}

export const eventKey = row => JSON.stringify([row.actorKey, row.action, row.url]);

export async function collectFollowPage(previous, stopSignal) {
  const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(65_000)]);
  const connection = await connect('background', signal);
  // Closing this socket also releases its hidden target, even on timeout.
  try {
    const {targetId} = await connection.command('Target.createTarget', {url:'about:blank', hidden:true});
    const {sessionId} = await connection.command('Target.attachToTarget', {targetId, flatten:true});
    const page = (method, params) => connection.command(method, params, sessionId);
    const evaluate = async expression => {
      const reply = await page('Runtime.evaluate', {expression, returnByValue:true});
      if (reply.exceptionDetails) throw Error('Page read failed');
      return reply.result.value;
    };
    await page('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await page('Page.navigate', {url:followUrl});
    const seen = new Map();
    const expression = '(' + readFollowPage.toString() + ')()';
    for (let round = 0; round < 6; round++) {
      const size = seen.size;
      for (let poll = 0; poll < (round ? 6 : 30); poll++) {
        const result = await evaluate(expression);
        if (result?.state === 'login') return {state:'login'};
        for (const row of result?.rows ?? []) seen.set(eventKey(row), row);
        if (seen.size > size) break;
        await delay(450, undefined, {signal});
      }
      const overlap = [...seen.keys()].some(key => previous.has(key));
      if (!seen.size) throw Error('Follow feed unavailable');
      if (overlap || (!previous.size && seen.size >= 20) || (round && seen.size === size)) break;
      await evaluate('window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:"instant"})');
    }
    return {state:'ready', rows:[...seen.values()], gap:previous.size > 0 && ![...seen.keys()].some(key => previous.has(key))};
  } finally { connection.close(); }
}

// Vite can spend its first minute compiling the dashboard. Keep the browser's
// navigation, deadline and socket on an event loop independent of that work.
export function collectInWorker(previous, signal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL(import.meta.url), {workerData:{task:'zhihu-follow', previous:[...previous]}, execArgv:[]});
  return new Promise((resolve, reject) => {
    const cancel = () => { void worker.terminate(); };
    signal.addEventListener('abort', cancel, {once:true});
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      signal.removeEventListener('abort', cancel);
      reject(Error('Zhihu browser worker exited without a result'));
    });
  });
}

if (parentPort && workerData?.task === 'zhihu-follow') {
  const outcome = await collectFollowPage(new Set(workerData.previous), new AbortController().signal);
  parentPort.postMessage(outcome);
}
