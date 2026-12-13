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
    const path = answer ?? paths.find(path => /^\/(?:p|question|pin)\/\d+$/.test(path));
    if (!path) continue;
    const kind = answer ? '回答' : path.startsWith('/p/') ? '文章' : path.startsWith('/question/') ? '问题' : '想法';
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

// Serialized into a temporary original page. Never accept a feed snippet,
// another answer on the same page, or an article behind an access prompt.
export function readOriginalPage(url, expand) {
  const path = location.pathname.replace(/\/$/, '');
  const waiting = {state:'waiting'}, missing = {state:'unavailable'};
  if (location.origin + path !== url || document.readyState === 'loading') return waiting;
  const clean = value => (value || '').replace(/[\u200b-\u200d]/g, '').trim();
  const owners = '.ContentItem, article.Post-Main, .QuestionHeader';
  function paths(item) {
    const links = item.querySelectorAll('meta[itemprop="url"], .ContentItem-time a[href]');
    return [...links].flatMap(link => {
      if (link.closest(owners) !== item || link.closest('.RichText, .AuthorInfo, .CommentItem')) return [];
      try {
        const u = new URL(link.href || link.content, location.href);
        if (['https://www.zhihu.com','https://zhihu.com','https://zhuanlan.zhihu.com'].includes(u.origin))
          return [u.pathname.replace(/\/$/, '')];
      } catch { /* Not a permalink. */ }
      return [];
    });
  }
  const question = /^\/question\/\d+$/.test(path);
  let item, selector;
  if (path.startsWith('/p/')) {
    item = document.querySelector('article.Post-Main');
    if (item && paths(item).some(value => /^\/p\/\d+$/.test(value) && value !== path)) return missing;
    selector = '.Post-RichText';
  } else if (question) {
    item = document.querySelector('.QuestionHeader');
    selector = '.QuestionHeader-detail .RichText';
  } else {
    const pin = path.startsWith('/pin/');
    const candidates = document.querySelectorAll(pin ? '.ContentItem.PinItem' : '.ContentItem.AnswerItem');
    item = [...candidates].find(candidate => paths(candidate).includes(path));
    selector = pin ? '.PinItem-content .RichText' : '.RichContent-inner .RichText, .CopyrightRichText-richText';
  }
  if (!item) return waiting;
  if (item.querySelector('.PurchaseButton, .RichContent-mask, [class*="paywall" i], [class*="PaidContent"], [class*="PaidAnswer"]') ||
      /(?:开通|购买|加入|解锁|登录).{0,18}(?:继续阅读|阅读剩余|查看全文|查看完整)|剩余.{0,20}(?:开通|付费|购买|会员)|继续阅读[（(]剩余/.test(item.innerText || item.textContent))
    return missing;
  const more = [...item.querySelectorAll('button, .QuestionRichText-more')].find(node =>
    node.closest(owners) === item && !node.closest('.RichText, .CommentItem, [hidden]') &&
    node.checkVisibility?.({visibilityProperty:true}) !== false &&
    /^(?:阅读全文|展开(?:全文|全部|问题描述)?|显示全部|查看全部描述)$/.test(clean(node.textContent)));
  if (more) {
    if (expand) more.click();
    return {state:'expanding'};
  }
  // An expanded answer can retain a separate, hidden short version.
  const text = [...item.querySelectorAll(selector)].find(node => node.closest(owners) === item &&
    !node.closest('.is-collapsed, .RichContent--collapsed, .RichContent-collapsedText, .QuestionRichText--collapsed, [hidden]'));
  const heading = question && item.querySelector('.QuestionHeader-title');
  if (!text && !(heading && !item.querySelector('.QuestionHeader-detail'))) return waiting;
  // Zhihu renders equations as images. Preserve their textual form in place,
  // with paragraph boundaries, and ignore hidden markup and reader controls.
  function rendered(node) {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1 || node.matches('script, style, noscript, button, [hidden], [aria-hidden="true"]')) return '';
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return '';
    if (node.matches('img')) return node.dataset.tex || node.alt || '';
    if (node.matches('br')) return '\n';
    const value = [...node.childNodes].map(rendered).join('');
    return node.matches('p, div, blockquote, li, pre, tr, h1,h2,h3,h4,h5,h6,figcaption') ? value + '\n' : value;
  }
  const body = clean(text && rendered(text)).replace(/\n{3,}/g, '\n\n');
  if (text && (!body || /(?:阅读全文|展开全文|查看完整内容)$/.test(body))) return waiting;
  const full = [heading && clean(heading.innerText || heading.textContent), body].filter(Boolean).join('\n');
  return full ? {state:'ready', body:full} : waiting;
}

export async function readOriginalBatch({signal, page, evaluate, identify}, urls, profile) {
  const rows = [];
  let reachable = false;
  await page('Emulation.setFocusEmulationEnabled', {enabled:true});
  for (const [index,url] of urls.entries()) {
    if (index) await delay(1200, undefined, {signal});
    try {
      const initial = await identify(url, profile);
      if (initial.state === 'login') return {state:'login', rows:[]};
      const check = '(' + accountMenu.toString() + ')(' + JSON.stringify(url) + ',' + JSON.stringify(profile) + ')';
      const read = '(' + readOriginalPage.toString() + ')(' + JSON.stringify(url) + ',';
      // The first column-page menu can still be a placeholder during hydration.
      // Require a stable, bound menu before reading and verify it again after.
      let previous, lastBody, expand = true;
      for (let poll = 0; poll < 16; poll++) {
        await delay(320, undefined, {signal});
        const identity = await evaluate(check);
        if (identity.state === 'login') return {state:'login', rows:[]};
        const same = previous === identity.state;
        previous = identity.state;
        if (same && identity.state === 'accountChanged') return {state:'accountChanged', rows:[]};
        if (!same || identity.state !== 'ready') { lastBody = null; continue; }
        reachable = true;
        const result = await evaluate(read + expand + ')');
        if (result.state === 'unavailable') break;
        if (result.state === 'expanding') expand = false;
        if (result.state === 'ready' && result.body === lastBody) {
          const final = await evaluate(check);
          if (final.state === 'ready') rows.push({url,body:result.body});
          if (['login','accountChanged'].includes(final.state)) return {state:final.state, rows:[]};
          if (final.state !== 'waiting') break;
        }
        lastBody = result.body;
      }
    } catch {
      signal.throwIfAborted();
      // One deleted or unreachable original need not discard its neighbours.
    }
  }
  return {state:reachable ? 'ready' : 'unavailable', rows};
}

export async function readRecommendationOriginals(urls, signal, profile) {
  signal.throwIfAborted();
  const safe = [...new Set(urls)].filter(url => typeof url === 'string' &&
    /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|pin\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(url)).slice(0,3);
  if (!safe.length || !profile) return {state:'ready', rows:[]};
  try {
    return await readInWorker({task:'zhihu-recommend-originals', urls:safe, profile},
      AbortSignal.any([signal, AbortSignal.timeout(75_000)]), import.meta.url);
  } catch {
    signal.throwIfAborted();
    return {state:'unavailable', rows:[]};
  }
}

if (parentPort && workerData?.task === 'zhihu-recommend') {
  const result = await withReadingPage(new AbortController().signal, ctx =>
    readRecommendationFeed(ctx, workerData.boundProfile, workerData.limit));
  parentPort.postMessage(result);
} else if (parentPort && workerData?.task === 'zhihu-recommend-originals') {
  const result = await withReadingPage(new AbortController().signal, ctx =>
    readOriginalBatch(ctx, workerData.urls, workerData.profile));
  parentPort.postMessage(result);
}
