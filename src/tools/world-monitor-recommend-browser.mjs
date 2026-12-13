import {setTimeout as delay} from 'node:timers/promises';
import {parentPort, workerData} from 'node:worker_threads';
import {accountMenu, readInWorker, withReadingPage} from './world-monitor-follow-browser.mjs';

// accountMenu compares origins and paths without a trailing slash.
const home = 'https://www.zhihu.com';

// Serialized into Chrome. Count all homepage slots against the budget, including
// ads and duplicate impressions. The store deduplicates by permalink, not title.
export function readRecommendationPage(limit = 50) {
  if (location.origin !== 'https://www.zhihu.com' || location.pathname !== '/') return {state:'waiting'};
  const cards = [...document.querySelectorAll('.Topstory-recommend > .TopstoryItem')].slice(0, limit);
  const clean = text => (text ?? '').replace(/[\u200b-\u200d]/g, '').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const card of cards) {
    const item = card.querySelector('.ContentItem');
    if (!item || card.querySelector('.AdCard, .Advert, .TopstoryItem-ad') ||
        (card.innerText ?? '').split('\n').some(line => /^(广告|推广)$/.test(clean(line)))) continue;
    const heading = item.querySelector('.ContentItem-title, h2');
    const urls = [...(heading?.querySelectorAll('a[href]') ?? []),
      ...item.querySelectorAll('meta[itemprop="url"], .ContentItem-time a[href]')];
    const paths = [];
    for (const link of urls) {
      if (link.closest('.RichText, .AuthorInfo') || link.closest('.ContentItem') !== item) continue;
      try {
        const u = new URL(link.href || link.content, location.href);
        if (!['https://www.zhihu.com', 'https://zhihu.com', 'https://zhuanlan.zhihu.com'].includes(u.origin) ||
            u.username || u.password) continue;
        paths.push(u.pathname.replace(/\/$/, ''));
      } catch { /* Ignore malformed links, including nested promos. */ }
    }
    const answer = paths.find(path => /^\/question\/\d+\/answer\/\d+$/.test(path));
    // Some answer cards link the heading to the question. A missing answer
    // permalink must not collapse all its answers into a single question.
    if (!answer && item.classList.contains('AnswerItem')) continue;
    const path = answer ?? paths.find(path => /^\/(?:p|question|pin|zvideo)\/\d+$/.test(path));
    if (!path) continue;
    const kind = answer ? '回答' : path.startsWith('/p/') ? '文章' : path.startsWith('/question/') ? '问题' :
      path.startsWith('/pin/') ? '想法' : '视频';
    const url = (kind === '文章' ? 'https://zhuanlan.zhihu.com' : 'https://www.zhihu.com') + path;
    const body = item.querySelector('.RichContent-inner, .PinItem-content, .RichContent-cover + .RichText');
    let excerpt = clean(body?.innerText || body?.textContent).replace(/[…\s]*阅读全文$/, '');
    const byline = clean(item.querySelector('.AuthorInfo-name .UserLink-link, .AuthorInfo-name')?.textContent) ||
      clean(item.querySelector('.AuthorInfo meta[itemprop="name"]')?.content);
    const author = byline || /^([^：]{1,50})：/.exec(excerpt)?.[1] || '';
    if (author && excerpt.startsWith(author + '：')) excerpt = excerpt.slice(author.length + 1).trim();
    const title = clean(heading?.textContent) || excerpt.slice(0, 65);
    if (title) rows.push({url, kind, title:title.slice(0, 250), author:author.slice(0, 90), excerpt:excerpt.slice(0, 1500)});
  }
  return {state:'ready', scanned:cards.length, rows};
}

export async function readRecommendationFeed({signal, page, identify, evaluate}, boundProfile, limit) {
  // As on personal activity pages, Chrome's hidden targets get no intersection
  // notifications. Use Zhihu's scroll fallback only on this temporary homepage.
  await page('Page.enable');
  await page('Page.addScriptToEvaluateOnNewDocument', {source:
    'if (self === top && location.origin + location.pathname === ' + JSON.stringify(home + '/') + ') {' +
    'delete window.IntersectionObserver; delete window.IntersectionObserverEntry; }'});
  await page('Emulation.setFocusEmulationEnabled', {enabled:true});
  const account = await identify(home, boundProfile);
  if (account.state !== 'ready') return account;
  const check = '(' + accountMenu.toString() + ')(' + JSON.stringify(home) + ',' + JSON.stringify(account.profile) + ')';
  const read = '(' + readRecommendationPage.toString() + ')(' + limit + ')';
  let scanned = 0, idle = 0;
  for (let poll = 0; poll < 70; poll++) {
    const identity = await evaluate(check);
    if (identity.state !== 'waiting') {
      if (identity.state !== 'ready') return identity;
      const result = await evaluate(read);
      if (result.state === 'ready' && result.rows.length) {
        idle = result.scanned > scanned ? 0 : idle + 1;
        scanned = result.scanned;
        if (scanned >= limit || idle >= 10) return {...result, profile:account.profile};
      }
      // Scroll again as thumbnails change the height of the page. The first
      // scroll can itself be required for the initial cards to appear.
      if (result.state === 'ready') await evaluate('window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:"instant"})');
    }
    await delay(500, undefined, {signal});
  }
  return {state:'unavailable'};
}

export async function collectRecommendations(signal, boundProfile = null, limit = 50) {
  signal.throwIfAborted();
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw RangeError('Invalid recommendation batch size');
  try {
    return await readInWorker({task:'zhihu-recommend', boundProfile, limit},
      AbortSignal.any([signal, AbortSignal.timeout(75_000)]), import.meta.url);
  } catch {
    signal.throwIfAborted();
    return {state:'unavailable'};
  }
}

if (parentPort && workerData?.task === 'zhihu-recommend') {
  const result = await withReadingPage(new AbortController().signal, ctx =>
    readRecommendationFeed(ctx, workerData.boundProfile, workerData.limit));
  parentPort.postMessage(result);
}
