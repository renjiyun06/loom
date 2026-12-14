import {setTimeout as delay} from 'node:timers/promises';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {sessionBrowser} from './session-browser.mjs';

const followUrl = 'https://www.zhihu.com/follow';

// Serialized into the browser. Keep the actor, the writer and the subject
// of the post distinct, even on pages containing several other answers.
export function readFollowPage(profile = null, original = null) {
  const clean = (value, limit = 250) => (value ?? '').replace(/[\u200b-\u200d]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
  if (/\/(signin|account\/unhuman|captcha)(\/|$)/.test(location.pathname) ||
      document.querySelector('.SignFlow, .Captcha-container, .VerificationCode, iframe[src*="captcha"]') ||
      /安全验证|访问异常/.test(document.title)) return {state:'login'};
  if (document.querySelector('.AppHeader-login, .AppHeader-unlogin')) return {state:'login'};
  function identity(link) {
    if (!link) return null;
    try {
      const url = new URL(link.href || link.content, location.href);
      const key = url.pathname.replace(/\/$/, '');
      if (url.origin === 'https://www.zhihu.com' && /^\/(people|org)\/[\w.~-]+$/.test(key) &&
          !/^\/people\/(0|anonymous)$/.test(key)) return key;
    } catch {}
    return null;
  }
  function writer(item, card) {
    // The follow page places the byline outside .ContentItem, with a
    // separate, empty avatar link before the actual name.
    const info = [...item.querySelectorAll('.AuthorInfo')].find(node =>
      !node.closest('.RichText, .CommentItem') && node.closest('.ContentItem, article.Post-Main, .QuestionHeader') === item)
      ?? card?.querySelector('.FeedSource-byline');
    const links = [...(info?.querySelectorAll('.UserLink-link[href]') ?? [])];
    const link = links.find(a => clean(a.textContent)) ?? links[0];
    const author = clean(link?.textContent) || clean(info?.querySelector('meta[itemprop="name"]')?.content);
    const authorKey = identity(link ?? info?.querySelector('meta[itemprop="url"]'));
    const control = (info?.closest('.Post-Author, .PinItem-author') ?? info)?.querySelector('button.FollowButton');
    const label = clean(control?.textContent).replace(/\s/g,'');
    const authorFollowed = !authorKey ? null : /^(已关注|互相关注|取消关注)$/.test(label) ? true :
      /^\+?关注(他|她|它)?$/.test(label) ? false : null;
    return {author, authorKey, authorFollowed};
  }
  function publication(item) {
    const meta = item.querySelector('meta[itemprop="datePublished"], meta[itemprop="dateCreated"]');
    const label = item.querySelector('.ContentItem-time a[data-tooltip]')?.dataset.tooltip;
    return meta?.content || /^发布于\s*(\d{4}-\d\d-\d\d \d\d:\d\d)/.exec(label)?.[1] || '';
  }
  // Content metadata may also contain a link to the writer or a quoted
  // post. Only consider permalinks on the requested item itself.
  function pathsFor(item, anchor) {
    const links = [...item.querySelectorAll('meta[itemprop="url"]')].filter(node =>
      !node.closest('.RichText') && node.closest('.ContentItem, article.Post-Main') === item).map(node => node.content);
    if (anchor && !anchor.closest('.RichText') && anchor.closest('.ContentItem, article.Post-Main') === item) links.unshift(anchor.href);
    return links.flatMap(value => {
      try {
        const u = new URL(value, location.href);
        if (!['www.zhihu.com','zhuanlan.zhihu.com','zhihu.com'].includes(u.hostname)) return [];
        return [u.pathname.replace(/\/$/, '')];
      } catch { return []; }
    });
  }
  if (original) {
    const path = location.pathname.replace(/\/$/, '');
    if (location.origin + path !== original || document.readyState === 'loading') return {state:'waiting'};
    let item, text;
    if (path.startsWith('/p/')) {
      item = document.querySelector('article.Post-Main');
      const links = item && pathsFor(item).filter(url => /^\/p\/\d+$/.test(url));
      if (links?.length && !links.includes(path)) return {state:'waiting'};
      text = item?.querySelector('.Post-RichText');
    } else if (path.includes('/answer/') || path.startsWith('/pin/')) {
      const selector = path.startsWith('/pin/') ? '.ContentItem.PinItem' : '.ContentItem.AnswerItem';
      item = [...document.querySelectorAll(selector)].find(el =>
        pathsFor(el,el.querySelector('.ContentItem-time a[href]')).includes(path));
      text = item?.querySelector('.RichContent-inner .RichText, .CopyrightRichText-richText, .PinItem-content .RichText');
    } else if (/^\/question\/\d+$/.test(path)) {
      item = document.querySelector('.QuestionHeader');
      text = item?.querySelector('.QuestionHeader-detail .RichText');
    }
    if (!item) return {state:'waiting'};
    const body = clean(text?.innerText || text?.textContent, 6000);
    return {state:'ready', row:{url:original, ...writer(item), body, published:publication(item)}};
  }
  if (location.origin !== 'https://www.zhihu.com') return {state:'waiting'};
  const root = profile ? document.querySelector('#Profile-activities') : document;
  const owner = profile && clean(document.querySelector('.ProfileHeader-name')?.textContent, 90);
  if (profile) {
    const selected = document.querySelector('.Profile-main .Tabs-link.is-active');
    if (!root || location.pathname.replace(/\/$/,'') !== profile || selected?.getAttribute('href') !== profile ||
        clean(root.querySelector('.List-headerText')?.textContent) !== '我的动态' || !owner) return {state:'waiting'};
  } else if (!/^\/follow\/?$/.test(location.pathname)) return {state:'waiting'};
  const rows = [];
  for (const card of root.querySelectorAll(profile ? '.List-item' : '.TopstoryItem-isFollow')) {
    const source = card.querySelector(profile ? '.ActivityItem-meta' : '.FeedSource-firstline');
    const item = card.querySelector('.ContentItem');
    if (!source || !item) continue;
    let actors, action, when;
    if (profile) {
      actors = [{actor:owner, actorKey:profile}];
      const label = source.querySelector('.ActivityItem-metaTitle');
      action = clean(label?.textContent);
      when = clean(label?.nextElementSibling?.textContent);
    } else {
      actors = [...source.querySelectorAll('.UserLink a[href]')]
        .map(a => ({actor:clean(a.textContent, 90), actorKey:identity(a)})).filter(a => a.actor && a.actorKey);
      const line = source.cloneNode(true);
      line.querySelectorAll('.UserLink, img, svg').forEach(node => node.remove());
      [action, when] = clean(line.textContent).replace(/^[、，,\s]+/, '').split(/\s*[·•]\s*/);
    }
    if (!action || !actors.length) continue;
    const heading = item.querySelector('.ContentItem-title');
    const anchor = item.matches('.PinItem') ? item.querySelector('.ContentItem-time a[href*="/pin/"]') :
      heading?.querySelector('a[href*="/answer/"], a[href*="zhuanlan.zhihu.com/p/"]') ?? heading?.querySelector('a[href]');
    const paths = pathsFor(item, anchor);
    const path = paths.find(p => /^\/question\/\d+\/answer\/\d+$/.test(p)) ??
      paths.find(p => /^\/(pin|p|question|zvideo)\/\d+$/.test(p));
    if (!path) continue;
    const kind = path.includes('/answer/') ? '回答' : path.startsWith('/p/') ? '文章' : path.startsWith('/question/') ? '问题' :
      path.startsWith('/zvideo/') || action.includes('视频') ? '视频' : '想法';
    const url = (kind === '文章' ? 'https://zhuanlan.zhihu.com' : 'https://www.zhihu.com') + path;
    const excerpt = clean(item.querySelector('.RichContent-inner .RichText, .RichContent-inner')?.textContent, 380);
    const title = clean(heading?.textContent) || excerpt.slice(0, 65) || kind;
    const by = writer(item, card);
    if (!by.author && !by.authorKey && actors.length === 1 && /^(发布|回答|添加|发表|提出|写了)/.test(action)) {
      by.author = actors[0].actor;
      by.authorKey = actors[0].actorKey;
    }
    const published = publication(item);
    // Zhihu renders profile operation times in this browser's local time.
    const stamp = profile && /^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(when) ? Date.parse(when.replace(' ','T')) : null;
    for (const {actor, actorKey} of actors) {
      rows.push({actor, actorKey, ...(Number.isFinite(stamp) ? {operationTime:stamp} : {}),
        action:clean(action, 80), when:clean(when, 60), title, excerpt, url, kind,
        ...by, published});
    }
  }
  if (rows.length) return {state:'ready', rows};
  if (profile && root.querySelector('.EmptyState')) return {state:'empty'};
  return {state:'waiting'};
}

// Resolve the current account via the menu actually presented by Zhihu. Do
// not derive identity from a suggested person's link, an avatar, or cookies.
export function accountMenu(expected, boundProfile) {
  if (/\/(signin|account\/unhuman|captcha)(\/|$)/.test(location.pathname) ||
      document.querySelector('.AppHeader-login, .AppHeader-unlogin, .SignFlow, .Captcha-container, .VerificationCode, iframe[src*="captcha"]') ||
      /安全验证|访问异常/.test(document.title)) return {state:'login'};
  if (location.origin + location.pathname.replace(/\/$/, '') !== expected || document.readyState === 'loading') return {state:'waiting'};
  const link = [...document.querySelectorAll('a.AppHeaderProfileMenu-item')].find(a => a.textContent.trim() === '我的主页');
  if (link) {
    const url = new URL(link.href);
    if (url.origin === 'https://www.zhihu.com' && /^\/people\/[\w.~-]+$/.test(url.pathname)) {
      if (boundProfile && url.pathname !== boundProfile) return {state:'accountChanged'};
      return {state:'ready', profile:url.pathname};
    }
  }
  const button = document.querySelector('button.AppHeader-profileEntry');
  if (button?.getAttribute('aria-expanded') === 'false') button.click();
  return {state:'waiting'};
}

async function connect(action, signal) {
  const {endpoint} = await sessionBrowser(action, 'main');
  signal.throwIfAborted();
  const socket = new WebSocket(endpoint);
  const pending = new Map();
  let serial = 0;
  let onEvent;
  const close = () => socket.close();
  signal.addEventListener('abort', close, {once:true});
  socket.onclose = () => {
    signal.removeEventListener('abort', close);
    for (const waiter of pending.values()) waiter.reject(Error('Browser disconnected'));
    pending.clear();
  };
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.method) { onEvent?.(msg); return; }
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
  return {close, observe(listener) { onEvent = listener; }, command(method, params = {}, sessionId) {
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

export const eventKey = row => JSON.stringify(Number.isFinite(row.operationTime)
  ? [row.actorKey, row.action, row.url, row.operationTime] : [row.actorKey, row.action, row.url]);

export async function createHiddenReadingTarget(connection) {
  const hiddenPage = () => connection.command('Target.createTarget', {url:'about:blank', hidden:true});
  try {
    return await hiddenPage();
  } catch (error) {
    if (error.message !== 'Hidden target can be created only when remote debugging is enabled') throw error;
  }
  // A --no-startup-window browser can have a live debugging socket but no frame.
  // Supply a blank frame only for creation. The reading page uses the signed-in
  // default profile, and disconnecting also disposes of the temporary window.
  const context = await connection.command('Target.createBrowserContext', {disposeOnDetach:true});
  try {
    await connection.command('Target.createTarget', {url:'about:blank', browserContextId:context.browserContextId,
      newWindow:true, background:true, focus:false, windowState:'minimized'});
    return await hiddenPage();
  } finally {
    await connection.command('Target.disposeBrowserContext', context);
  }
}

// During hydration a column may show another /people/ link for several
// seconds. Require a stable match before reading. A different profile can
// lock the feed only if it persists through the whole lookup window.
export async function stableMenu(probe, boundProfile, signal, pause = delay) {
  let last, consecutive = 0;
  for (let poll = 0; poll < 30; poll++) {
    const identity = await probe();
    if (identity?.state === 'login') return identity;
    const profile = identity?.state === 'ready' ? identity.profile : null;
    consecutive = profile && profile === last ? consecutive + 1 : profile ? 1 : 0;
    last = profile;
    if (consecutive >= 2 && (!boundProfile || profile === boundProfile)) return identity;
    if (poll < 29) await pause(400, undefined, {signal});
  }
  if (boundProfile && last && last !== boundProfile && consecutive >= 3) return {state:'accountChanged'};
  throw Error('Own profile menu unavailable');
}

export async function withReadingPage(stopSignal, read, timeoutMs=65_000) {
  const signal = AbortSignal.any([stopSignal, AbortSignal.timeout(timeoutMs)]);
  const connection = await connect('background', signal);
  // Closing this socket also releases its hidden target, even on timeout.
  try {
    const {targetId} = await createHiddenReadingTarget(connection);
    const {sessionId} = await connection.command('Target.attachToTarget', {targetId, flatten:true});
    const page = (method, params) => connection.command(method, params, sessionId);
    const evaluate = async expression => {
      const reply = await page('Runtime.evaluate', {expression, returnByValue:true});
      if (reply.exceptionDetails) throw Error('Page read failed');
      return reply.result.value;
    };
    await page('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
    function verify(url, boundProfile) {
      const expression = '(' + accountMenu.toString() + ')(' + JSON.stringify(url) + ', null)';
      return stableMenu(() => evaluate(expression), boundProfile, signal);
    }
    async function identify(url, boundProfile) {
      await page('Page.navigate', {url});
      return verify(url,boundProfile);
    }
    const observe = listener => connection.observe(event => {
      if (event.sessionId === sessionId) listener(event.method, event.params);
    });
    return await read({signal, page, evaluate, identify, verify, observe});
  } finally { connection.close(); }
}

export async function collectFollowPage(previous, stopSignal, source = 'follow', boundProfile = null) {
  return withReadingPage(stopSignal, async ({signal, page, evaluate, identify, verify}) => {
    // Windowless pages do not receive intersection notifications. Let both
    // feeds use their scroll fallback to reach the previous collection.
    async function prepareScroll(url) {
      await page('Page.enable');
      await page('Page.addScriptToEvaluateOnNewDocument', {source:
        'if (self === top && location.href === ' + JSON.stringify(url) + ') {' +
        'delete window.IntersectionObserver; delete window.IntersectionObserverEntry; }'});
      await page('Emulation.setFocusEmulationEnabled', {enabled:true});
    }
    if (source === 'follow') await prepareScroll(followUrl);
    const account = await identify(followUrl, boundProfile);
    if (account.state !== 'ready') return account;
    const profile = source === 'self' ? account.profile : null;
    const feedUrl = profile ? new URL(profile, followUrl).href : followUrl;
    if (profile) {
      await prepareScroll(feedUrl);
      await page('Page.navigate', {url:feedUrl});
    }
    const seen = new Map();
    const expression = '(' + readFollowPage.toString() + ')(' + JSON.stringify(profile) + ')';
    for (let round = 0; round < 6; round++) {
      const size = seen.size;
      for (let poll = 0; poll < (round ? 6 : 30); poll++) {
        const result = await evaluate(expression);
        if (result?.state === 'login') return {state:'login'};
        if (result?.state === 'empty' && !seen.size) {
          const final = await verify(feedUrl,account.profile);
          return final.state === 'ready' ? {...final, rows:[], gap:previous.size > 0} : final;
        }
        for (const row of result?.rows ?? []) seen.set(eventKey(row), row);
        if (seen.size > size) break;
        if (profile && !seen.size && poll % 6 === 2) await evaluate(
          "if (document.querySelector('#Profile-activities')) window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:'instant'})");
        await delay(450, undefined, {signal});
      }
      const overlap = [...seen.keys()].some(key => previous.has(key));
      if (!seen.size) throw Error('Follow feed unavailable');
      if (overlap || (!previous.size && seen.size >= 20) || (round && seen.size === size)) break;
      await evaluate('window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:"instant"})');
    }
    const final = await verify(feedUrl, account.profile);
    if (final.state !== 'ready') return final;
    return {state:'ready', rows:[...seen.values()], profile:account.profile, gap:previous.size > 0 && ![...seen.keys()].some(key => previous.has(key))};
  });
}

// Never accept a redirect, a recommendation for another answer, or metadata
// from a different signed-in account as an update to the original.
async function enrichOriginals(urls, stopSignal, boundProfile) {
  return withReadingPage(stopSignal, async ({signal, evaluate, identify, verify}) => {
    const rows = [];
    for (const url of urls) {
      if (url !== urls[0]) await delay(1200, undefined, {signal});
      try {
        const account = await identify(url, boundProfile);
        if (account.state !== 'ready') return {state:account.state, rows:[]};
        const expression = '(' + readFollowPage.toString() + ')(null,' + JSON.stringify(url) + ')';
        for (let poll = 0; poll < 8; poll++) {
          const result = await evaluate(expression);
          if (result?.state === 'login') return {state:'login', rows:[]};
          // The writer is rendered before the personal follow control.
          // Give it time to load; never turn a missing button into "false".
          if (result?.row && (result.row.authorFollowed !== null || poll >= 4)) {
            const final = await verify(url,boundProfile);
            if (final.state !== 'ready') return {state:final.state,rows:[]};
            rows.push(result.row);
            break;
          }
          await delay(400, undefined, {signal});
        }
      } catch {
        // An unavailable/deleted original need not discard other valid reads.
        signal.throwIfAborted();
      }
    }
    return {state:'ready', rows};
  });
}

// Vite can spend its first minute compiling the dashboard. Keep the browser's
// navigation, deadline and socket on an event loop independent of that work.
export function collectInWorker(previous, signal, source = 'follow', boundProfile = null) {
  return readInWorker({task:'zhihu-follow', previous:[...previous], source, boundProfile}, signal);
}

export function enrichInWorker(urls, signal, boundProfile) {
  const safe = [...new Set(urls)].filter(url => typeof url === 'string' &&
    /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|pin\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(url)).slice(0, 3);
  if (!safe.length || !boundProfile) return Promise.resolve({state:'ready', rows:[]});
  return readInWorker({task:'zhihu-originals', urls:safe, boundProfile}, signal);
}

export function readInWorker(data, signal, moduleUrl = import.meta.url) {
  signal.throwIfAborted();
  const worker = new Worker(new URL(moduleUrl), {workerData:data, execArgv:[]});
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
  const outcome = await collectFollowPage(new Set(workerData.previous), new AbortController().signal, workerData.source, workerData.boundProfile);
  parentPort.postMessage(outcome);
} else if (parentPort && workerData?.task === 'zhihu-originals') {
  parentPort.postMessage(await enrichOriginals(workerData.urls, new AbortController().signal, workerData.boundProfile));
}
