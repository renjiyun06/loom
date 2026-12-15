import {createHash} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {mkdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {BlockList} from 'node:net';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {chromiumPath} from '../tools/chromium.mjs';
import {root} from '../tools/paths.mjs';
import {boardWebURL} from './board-web.mjs';

const reserved = new BlockList();
for (const [ip, prefix] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
  ['192.88.99.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24],
  ['203.0.113.0',24], ['224.0.0.0',3],
]) reserved.addSubnet(ip, prefix);

export async function previewAddress(url, resolve = lookup) {
  // A private address can still be a useful link. Never preview it from the server.
  if (!url || !boardWebURL(url.href) || url.port || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|home|lan)$/.test(url.hostname)) return;
  const {address, family} = await resolve(url.hostname, {family: 4});
  if (family === 4 && !reserved.check(address)) return address;
}

// Use an anonymous browser, separate from the user's sessions. Pin the one
// checked DNS answer for its lifetime. Never pass the pasted path to the CLI.
async function openBrowser(url) {
  const ip = await previewAddress(url);
  if (!ip) throw Error('No public preview');
  const puppeteer = createRequire(join(root, 'runtime/mermaid/package.json'))('puppeteer-core');
  return puppeteer.launch({headless: true, executablePath: chromiumPath(), pipe: true, timeout: 4500,
    args: ['--no-proxy-server', '--host-resolver-rules=MAP ' + url.hostname + ' ' + ip + ', MAP * ~NOTFOUND']});
}

async function readPage(browser, url, icon, timeout) {
  let next;
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    const session = await page.createCDPSession();
    await session.send('Network.enable');
    let remaining = icon ? 512 * 1024 : 2 * 1024 * 1024;
    session.on('Network.dataReceived', ({dataLength}) => {
      if ((remaining -= dataLength) < 0) void page.close().catch(() => {});
    });
    page.on('request', request => {
      if (icon && request.isNavigationRequest() && request.url() === url.origin + '/')
        return void request.respond({contentType: 'text/html', body: '<!doctype html>'}).catch(() => {});
      const dest = boardWebURL(request.url());
      const redirects = request.redirectChain().length;
      const allowed = request.frame() === page.mainFrame() && request.method() === 'GET' &&
        request.resourceType() === (icon ? 'image' : 'document') && dest && !dest.port &&
        (dest.href === url.href || redirects > 0 && redirects <= 3 &&
          (url.protocol === 'http:' || dest.protocol === 'https:'));
      if (allowed && dest.hostname !== url.hostname) next = dest;
      void (allowed && dest.hostname === url.hostname ? request.continue() : request.abort()).catch(() => {});
    });
    if (!icon) {
      const response = await page.goto(url.href, {waitUntil: 'domcontentloaded', timeout});
      if (!response?.ok()) return {};
      return await page.evaluate(() => {
        const title = document.title.trim() || document.querySelector('meta[property="og:title"]')?.content || '';
        const links = [...document.querySelectorAll('link[rel][href]')];
        const icon = links.find(el => /(?:^|\s)icon(?:\s|$)/i.test(el.rel)) ||
          links.find(el => el.relList.contains('apple-touch-icon'));
        return {title: title.replace(/\s+/g, ' ').trim().slice(0, 256),
          icon: icon && icon.href.length <= 65536 ? icon.href : null, origin: location.origin};
      });
    }
    // Decode the site's image in an empty document of its own origin. Only a
    // small re-encoded PNG leaves the browser, including for SVG/ICO sources.
    if (url.protocol !== 'data:') await page.goto(url.origin + '/', {timeout});
    const image = await page.evaluate(async href => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.src = href;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const k = Math.min(64/img.naturalWidth, 64/img.naturalHeight);
      const w = k * img.naturalWidth, h = k * img.naturalHeight;
      canvas.getContext('2d').drawImage(img, (64-w)/2, (64-h)/2, w, h);
      return canvas.toDataURL();
    }, url.href);
    return {image};
  } catch {
    return {next};
  } finally {
    await context.close().catch(() => {});
  }
}

export async function readLinkMetadata(url) {
  let browser, host;
  const deadline = Date.now() + 12000;
  const timer = setTimeout(() => void browser?.close().catch(() => {}), 12000);
  async function read(target, icon = false) {
    for (let hop = 0; target && hop < 3 && Date.now() < deadline; hop++) {
      if (target.hostname !== host && target.protocol !== 'data:') {
        await browser?.close();
        host = undefined;
        browser = await openBrowser(target);
        host = target.hostname;
        if (Date.now() >= deadline) return {};
      }
      const result = await readPage(browser, target, icon, Math.max(1, Math.min(5000, deadline - Date.now())));
      if (!result.next) return result;
      target = result.next;
    }
    return {};
  }
  try {
    const {title, icon, origin} = await read(url);
    const fallback = (origin || url.origin) + '/favicon.ico';
    for (const href of new Set([icon, fallback])) {
      // Inline icons go through the same image decoder, never into the Loom DOM as markup.
      const target = /^data:image\//i.test(href) ? new URL(href) : boardWebURL(href);
      const {image} = await read(target, true).catch(() => ({}));
      if (image) return {title, image};
    }
    return {title};
  } finally {
    clearTimeout(timer);
    await browser?.close().catch(() => {});
  }
}

// Previews are local display data, outside the draft, undo stack and model input.
export function createLinkMetadata(directory, read = readLinkMetadata) {
  const folder = join(directory, 'state', 'board-space');
  function cached(key, value) {
    mkdirSync(folder, {recursive: true});
    const db = new DatabaseSync(join(folder, 'link-cards.sqlite'));
    try {
      db.exec('CREATE TABLE IF NOT EXISTS cards (key TEXT PRIMARY KEY, data TEXT, time INTEGER)');
      if (!value) {
        const row = db.prepare('SELECT data,time FROM cards WHERE key=?').get(key);
        if (row) return {time: row.time, data: JSON.parse(row.data)};
      } else {
        db.prepare('INSERT OR REPLACE INTO cards VALUES (?,?,?)').run(key, JSON.stringify(value), Date.now());
        db.exec('DELETE FROM cards WHERE key IN (SELECT key FROM cards ORDER BY time DESC LIMIT -1 OFFSET 1024)');
      }
    } finally { db.close(); }
  }
  const pending = new Map();
  let tail = Promise.resolve();
  return async (url, resolve) => {
    url = new URL(url);
    url.hash = '';
    const key = createHash('sha256').update(url.href).digest('hex');
    if (pending.has(key)) return pending.get(key);
    const prior = cached(key);
    // Restoring a board, including an untrusted board, only reads the local cache.
    if (!resolve || pending.size >= 8 || prior && Date.now() - prior.time < 86400000) return prior?.data || {};
    const work = tail.then(async () => {
      const {title, image} = await read(url);
      if (!title && !image) return prior?.data || {};
      const result = {title: title || prior?.data.title, image: image || prior?.data.image};
      cached(key, result);
      return result;
    }).catch(() => prior?.data || {}).finally(() => pending.delete(key));
    pending.set(key, work);
    tail = work;
    return work;
  };
}
