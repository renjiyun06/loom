import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {isIP} from 'node:net';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openBrowserCapture, viewport} from './browser-capture.mjs';
import {publicAddress} from './browser-network.mjs';

export class BrowserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function webUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw new BrowserError('请输入有效的网址。');
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value.trim()) ? value.trim() : 'https://' + value.trim());
  } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new BrowserError('请输入 HTTP 或 HTTPS 网页地址。');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if ((url.port && !['80', '443'].includes(url.port)) || host === 'localhost' || host.endsWith('.localhost') ||
      (isIP(host) && !publicAddress(host))) throw new BrowserError('请使用公网网页的 80 或 443 端口。');
  return url.href;
}
function pageTitle(title, url) {
  return String(title || (url && new URL(url).hostname) || '新标签页').slice(0, 240);
}

export function createBrowserWorkspace(directory, openCapture = openBrowserCapture) {
  let db,
    engine,
    tail = Promise.resolve(),
    stopped = false;
  let idleTimer, refreshing;
  const viewers = new Set();
  const agents = new Set();
  const pages = new Map(),
    clients = new Map(), history = new Map();
  function store() {
    if (stopped) throw new BrowserError('浏览器已关闭。', 503);
    if (!db) {
      mkdirSync(directory, {recursive: true});
      db = new DatabaseSync(path.join(directory, 'workspace.sqlite'));
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS tabs(id TEXT PRIMARY KEY,url TEXT NOT NULL,title TEXT NOT NULL,favicon TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS selection(singleton INTEGER PRIMARY KEY CHECK(singleton=1),id TEXT);
        INSERT OR IGNORE INTO selection VALUES(1,NULL);`);
      if (!db.prepare('PRAGMA table_info(tabs)').all().some(column => column.name === 'favicon'))
        db.exec("ALTER TABLE tabs ADD COLUMN favicon TEXT NOT NULL DEFAULT ''");
    }
    return db;
  }
  function state() {
    const db = store();
    const active = db.prepare('SELECT id FROM selection').get().id;
    return {
      tabs: db.prepare('SELECT id,url,title,favicon FROM tabs ORDER BY rowid').all(),
      active, canGoBack:history.get(active)?.back ?? false, canGoForward:history.get(active)?.forward ?? false
    };
  }
  function serial(operation) {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  function reapIdle() {
    clearTimeout(idleTimer);
    if (!viewers.size && !agents.size && !stopped && engine) {
      idleTimer = setTimeout(
        () =>
          serial(async () => {
            if (!viewers.size && !agents.size && engine) await engine.close();
          }).catch(() => {}),
        120000
      );
      idleTimer.unref();
    }
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function select(id) {
    db.prepare('UPDATE selection SET id=? WHERE singleton=1').run(id);
  }
  function row(id) {
    const tab = typeof id === 'string' && store().prepare('SELECT * FROM tabs WHERE id=?').get(id);
    if (!tab) throw new BrowserError('这个标签页已经关闭。', 404);
    return tab;
  }
  function add(url) {
    store();
    if (db.prepare('SELECT COUNT(*) AS n FROM tabs').get().n >= 24)
      throw new BrowserError('请先关闭一个标签页，最多可打开 24 个。');
    const id = randomUUID();
    transaction(() => {
      db.prepare('INSERT INTO tabs(id,url,title) VALUES(?,?,?)').run(id, url, pageTitle('', url));
      select(id);
    });
    return id;
  }
  async function capture() {
    if (!engine)
      engine = await openCapture(path.join(directory, 'chrome-profile'), () => {
        engine = undefined;
        agents.clear();
        pages.clear();
        clients.clear();
        history.clear();
      });
    reapIdle();
    return engine;
  }
  function clientFor(id, page) {
    if (!clients.has(id)) clients.set(id, page.createCDPSession());
    return clients.get(id);
  }
  async function remember(id, page, refreshIcon = false) {
    const address = page.url();
    const url = address === 'about:blank' ? '' : address;
    if (url && !/^https?:\/\//i.test(url)) return;
    const [title, nav, icon] = await Promise.all([
      page.title().catch(() => ''),
      refreshIcon ? null : clientFor(id, page).then(client => client.send('Page.getNavigationHistory')).catch(() => null),
      refreshIcon && url ? engine.favicon(url).catch(() => null) : null
    ]);
    if (db && pages.get(id) === page && page.url() === address) {
      db.prepare(`UPDATE tabs SET url=$url, title=$title,
        favicon=COALESCE($icon, CASE WHEN url=$url THEN favicon ELSE '' END)
        WHERE id=$id AND (url<>$url OR title<>$title OR ($icon IS NOT NULL AND favicon<>$icon))`)
        .run({id, url, title:pageTitle(title, url), icon});
      if (nav) history.set(id, {back:nav.currentIndex > 0, forward:nav.currentIndex < nav.entries.length - 1});
    }
  }
  function navigation(page, url) {
    return page.goto(url, {waitUntil: 'domcontentloaded', timeout: 18000}).catch((error) => {
      if (error.name !== 'TimeoutError' && !error.message.includes('net::ERR_ABORTED'))
        throw new BrowserError('网页未能打开，请检查网址或网络后重试。', 502);
    });
  }
  async function live(id) {
    const tab = row(id);
    if (pages.has(id)) return pages.get(id);
    const runtime = await capture();
    const page = await runtime.tab(id);
    pages.set(id, page);
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) remember(id, page).catch(() => {});
    });
    page.on('domcontentloaded', () => remember(id, page).catch(() => {}));
    page.on('close', () => {
      if (pages.get(id) === page) {
        pages.delete(id);
        clients.delete(id);
        history.delete(id);
      }
    });
    page.on('popup', async (popup) => {
      const url = popup.url();
      await popup.close().catch(() => {});
      if (/^https?:\/\//i.test(url))
        serial(() => {
          if (pages.get(id) === page) add(webUrl(url));
        }).catch(() => {});
    });
    if (tab.url) await navigation(page, tab.url);
    return page;
  }
  async function change(data) {
    store();
    if (!data || typeof data !== 'object') throw new BrowserError('浏览器操作无效。');
    if (data.action === 'new') {
      add(data.url ? webUrl(data.url) : '');
      return state();
    }
    const tab = row(data.id);
    if (data.action === 'select') select(tab.id);
    else if (data.action === 'close') {
      const list = state(),
        index = list.tabs.findIndex((item) => item.id === tab.id);
      transaction(() => {
        db.prepare('DELETE FROM tabs WHERE id=?').run(tab.id);
        if (list.active === tab.id) select((list.tabs[index + 1] ?? list.tabs[index - 1])?.id ?? null);
      });
      const page = pages.get(tab.id);
      if (page) await page.close().catch(() => {});
      if (!state().tabs.length && engine) await engine.close();
    } else if (['navigate', 'back', 'forward', 'reload'].includes(data.action)) {
      const url = data.action === 'navigate' && webUrl(data.url);
      const page = await live(tab.id);
      if (url) await navigation(page, url);
      else {
        const method = {back: 'goBack', forward: 'goForward', reload: 'reload'}[data.action];
        await page[method]({waitUntil: 'domcontentloaded', timeout: 15000}).catch((error) => {
          if (error.name !== 'TimeoutError') throw new BrowserError('导航失败，请重试。', 502);
        });
      }
      await remember(tab.id, page);
    } else throw new BrowserError('未知的浏览器操作。');
    return state();
  }
  async function input(data) {
    const page = pages.get(data?.id);
    if (!page || !Array.isArray(data.events) || !data.events.length || data.events.length > 64)
      throw new BrowserError('标签页尚未就绪或输入无效。');
    const cdp = await clientFor(data.id, page);
    for (const e of data.events) {
      if (!e || typeof e !== 'object') throw new BrowserError('输入无效。');
      if (['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel'].includes(e.type)) {
        if (![e.x, e.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) throw new BrowserError('坐标无效。');
        const mouse = {
          type: e.type,
          x: e.x * (viewport.width - 1),
          y: e.y * (viewport.height - 1),
          button: ['left', 'right', 'middle'].includes(e.button) ? e.button : 'none',
          buttons: Number(e.buttons) & 7,
          modifiers: Number(e.modifiers) & 15,
          clickCount: e.count === 2 ? 2 : 1
        };
        if (e.type === 'mouseWheel')
          Object.assign(mouse, {
            deltaX: Math.max(-2400, Math.min(2400, Number(e.dx) || 0)),
            deltaY: Math.max(-2400, Math.min(2400, Number(e.dy) || 0))
          });
        await cdp.send('Input.dispatchMouseEvent', mouse);
      } else if (e.type === 'text' && typeof e.text === 'string' && e.text.length <= 16000) {
        await cdp.send('Input.insertText', {text: e.text});
      } else if (
        ['keyDown', 'keyUp'].includes(e.type) &&
        typeof e.key === 'string' &&
        e.key.length <= 32 &&
        typeof e.code === 'string' &&
        e.code.length <= 32
      ) {
        await cdp.send('Input.dispatchKeyEvent', {
          type: e.type,
          key: e.key,
          code: e.code,
          modifiers: Number(e.modifiers) & 15,
          windowsVirtualKeyCode: Number(e.keyCode) & 255,
          text: e.type === 'keyDown' && e.key === 'Enter' ? '\r' : undefined
        });
      } else throw new BrowserError('输入无效。');
    }
  }
  return {
    state,
    async refreshState() {
      // Share the live metadata read when multiple Business viewers poll together.
      refreshing ??= Promise.all([...pages].map(([id, page]) => remember(id, page, true)))
        .finally(() => { refreshing = undefined; });
      await refreshing;
      return state();
    },
    agent: (action, session, id) => serial(async () => {
      if (typeof session !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(session))
        throw new BrowserError('请选择有效的浏览器会话。');
      if (action === 'release') {
        agents.delete(session);
        reapIdle();
        return {released: true};
      }
      if (action !== 'attach') throw new BrowserError('未知的后台浏览器操作。');
      const tabId = id ?? state().active ?? add('');
      const page = await live(tabId);
      const target = await engine.agentTarget(page);
      agents.add(session);
      clearTimeout(idleTimer);
      return {tabId, ...target};
    }),
    change: (data) => serial(() => change(data)),
    input,
    async stream(id, response, offer) {
      if (response.destroyed) return;
      viewers.add(response);
      clearTimeout(idleTimer);
      const release = () => {
        viewers.delete(response);
        reapIdle();
      };
      response.once('close', release);
      try {
        await serial(async () => {
          if (response.destroyed) return;
          await live(id);
          if (!response.destroyed) await engine.stream(id, response, offer, offer ? input : undefined);
        });
      } catch (error) {
        release();
        throw error;
      }
    },
    async close() {
      await tail;
      stopped = true;
      clearTimeout(idleTimer);
      if (engine) await engine.close();
      db?.close();
      db = undefined;
    }
  };
}
