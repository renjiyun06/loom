import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {parentPort, workerData} from 'node:worker_threads';
import {readInWorker, withReadingPage} from './world-monitor-follow-browser.mjs';

// Runs only on the temporary home page. Read the byline's own permalink,
// never a quoted post's timestamp, the account menu, direct messages or tokens.
export function readXHome(select) {
  if (location.origin !== 'https://x.com') return {state:'waiting'};
  if (/^\/(?:login|i\/flow\/login|account\/access)/.test(location.pathname) ||
      document.querySelector('[data-testid="loginButton"],[data-testid="login"]')) return {state:'login'};
  if (location.pathname !== '/home') return {state:'waiting'};
  const profile = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href');
  if (!/^\/\w{1,15}$/.test(profile || '')) return {state:'waiting'};
  const clean = (s,n=1600) => (s || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/g,' ').trim().slice(0,n);
  const tabs = new Map();
  for (const node of document.querySelectorAll('main [role="tab"]')) {
    const label = clean(node.innerText || node.textContent);
    const key = /^(For you|为你推荐|推薦內容|推薦|推荐)$/i.test(label) ? 'discovery'
      : /^(Following|正在关注|正在跟隨|已关注|跟隨中|关注)$/i.test(label) ? 'following'
      : /^RAG and AI Agent Developers$/i.test(label) ? 'community' : null;
    if (key) tabs.set(key,node);
  }
  const active = [...tabs].find(([,n]) => n.getAttribute('aria-selected') === 'true')?.[0];
  if (!active) return {state:'waiting'};
  if (select) {
    const tab = tabs.get(select);
    if (tab && select !== active) tab.click();
    return {state:tab ? 'selected' : 'missing'};
  }
  const rows = [];
  for (const post of document.querySelectorAll('main section[role="region"] article[data-testid="tweet"]')) {
    if (post.closest('[data-testid="placementTracking"]') ||
        post.querySelector('[data-testid="promotedIndicator"],[data-testid="icon-lock"],[aria-label*="Protected" i],[aria-label*="受保护"],[aria-label*="已受保護"]')) continue;
    const byline = post.querySelector('[data-testid="User-Name"]');
    const time = byline?.querySelector('time');
    const match = /^\/(\w{1,15})\/status\/(\d{5,22})$/.exec(time?.closest('a')?.getAttribute('href') || '');
    const published = Date.parse(time?.getAttribute('datetime'));
    const body = post.querySelector('[data-testid="tweetText"]');
    if (!match || !Number.isFinite(published) || !body || body.closest('[role="link"]')) continue;
    const text = clean(body.innerText || body.textContent);
    if (text.length < 12) continue;
    const context = clean(post.querySelector('[data-testid="socialContext"]')?.textContent,80);
    const via = /reposted|转发|轉發/i.test(context) ? context.replace(/(?:\s+reposted|转发了?|轉發了?)$/i,'').trim() : '';
    const repos = new Set();
    for (const a of body.querySelectorAll('a')) {
      const repo = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)(?:\/|[?#]|$)/i.exec(
        (a.getAttribute('title') || a.textContent || '').replace(/\s/g,''));
      if (repo && !repo[1].includes('..')) repos.add(repo[1]);
    }
    rows.push({id:match[2], author:match[1], published, text, via, repos:[...repos].slice(0,3),
      partial:!!post.querySelector('[data-testid="tweet-text-show-more-link"]') || text.length === 1600});
  }
  return {state:'ready',profile:profile.toLowerCase(),active,tabs:[...tabs.keys()],rows};
}

const fingerprint = value => createHash('sha256').update(value).digest('hex');

export async function sampleX({page, evaluate, signal}, bound, pause = delay) {
  const read = key => evaluate('(' + readXHome.toString() + ')(' + JSON.stringify(key ?? null) + ')');
  // The page renders its header and feed selector only in a visible document.
  // Keep focus local to this temporary target, without activating a user tab.
  await page('Emulation.setFocusEmulationEnabled',{enabled:true});
  await page('Page.navigate',{url:'https://x.com/home'});
  const rows = new Map(), sources = [];
  let profile, initial, snapshot;
  async function probe() {
    const result = await read();
    if (result.state !== 'ready') return result;
    const id = fingerprint(result.profile);
    if ((bound && bound !== id) || (profile && profile !== id)) return {state:'accountChanged'};
    profile = id;
    return result;
  }
  const blocked = r => r.state === 'login' || r.state === 'accountChanged';
  for (let i=0; i<30; i++) {
    snapshot = await probe();
    if (blocked(snapshot)) return snapshot;
    if (snapshot.state === 'ready' && snapshot.rows.length) break;
    await pause(500, undefined, {signal});
  }
  if (!snapshot?.rows?.length) return {state:'unavailable'};
  initial = snapshot.active;
  const feeds = [initial,...['following','community','discovery'].filter(k=>k!==initial && snapshot.tabs.includes(k))];
  try {
    for (const key of feeds) {
      const ids = new Set();
      let same = 0;
      if (key !== initial) {
        if ((await read(key)).state !== 'selected') continue;
        await pause(1200, undefined, {signal});
      }
      for (let i=0;i<12;i++) {
        const part = await probe();
        if (blocked(part)) return part;
        if (part.active === key && part.rows?.length) {
          const before = ids.size;
          for (const row of part.rows) {
            const entry = rows.get(row.id) ?? {...row,sources:[]};
            if (!entry.sources.includes(key)) entry.sources.push(key);
            if (row.via && !entry.via) entry.via=row.via;
            rows.set(row.id,entry);
            ids.add(row.id);
            if (ids.size>=10) break;
          }
          same = before===ids.size ? same+1 : 0;
          if (ids.size>=10 || same>=3) break;
          await evaluate('window.scrollBy(0,Math.floor(innerHeight*0.85))');
        }
        await pause(650,undefined,{signal});
      }
      if (ids.size) sources.push(key);
    }
    const check = await probe();
    if (blocked(check)) return check;
    if (check.state !== 'ready' || !rows.size) return {state:'unavailable'};
    return {state:'ready',profile,rows:[...rows.values()],sources};
  } finally {
    if (!signal.aborted) await read(initial).catch(()=>{});
  }
}

export async function collectX(signal, bound) {
  try {
    return await readInWorker({task:'x-watch',bound},AbortSignal.any([signal,AbortSignal.timeout(75_000)]),import.meta.url);
  } catch {
    signal.throwIfAborted();
    return {state:'unavailable'};
  }
}

if (parentPort && workerData?.task==='x-watch') {
  const result=await withReadingPage(AbortSignal.timeout(62_000),ctx=>sampleX(ctx,workerData.bound));
  parentPort.postMessage(result);
}
