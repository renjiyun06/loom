import { openRenderer } from "../mermaid/render.mjs";

const maxPending = 8;
const maxEntries = 64;
const maxCacheBytes = 24 * 1024 * 1024;
const failureDelay = 5_000;
const idleDelay = 60_000;

export function createMermaidRenderer({ open = openRenderer } = {}) {
  const cache = new Map();
  const pending = new Map();
  let cacheBytes = 0;
  let renderer;
  let startFailure;
  let idleTimer;
  let tail = Promise.resolve();
  let closePromise;
  let closed = false;

  function forget(source) {
    const entry = cache.get(source);
    cache.delete(source);
    cacheBytes -= entry.png?.length ?? 0;
  }

  function remember(source, entry) {
    const size = entry.png?.length ?? 0;
    if (closed || size > maxCacheBytes) return;
    cache.set(source, entry);
    cacheBytes += size;
    while (cache.size > maxEntries || cacheBytes > maxCacheBytes) forget(cache.keys().next().value);
  }

  async function release() {
    const active = renderer;
    renderer = undefined;
    if (active) {
      try { await active.close(); } catch {}
    }
  }

  async function getRenderer() {
    if (renderer) return renderer;
    if (startFailure?.retryAt > Date.now()) throw startFailure.error;
    try {
      renderer = await open();
      startFailure = undefined;
      return renderer;
    } catch (error) {
      startFailure = {error, retryAt: Date.now() + failureDelay};
      throw error;
    }
  }

  async function renderDiagram(source) {
    if (closed) throw new Error("Mermaid 渲染服务已关闭。");
    const active = await getRenderer();
    try {
      const result = await active.render(source);
      const png = Buffer.from(result.png, "base64");
      if (!png.length) throw new Error("Mermaid 未生成图片。");
      remember(source, {png});
      return png;
    } catch (error) {
      if (["ProtocolError", "TargetCloseError", "TimeoutError"].includes(error?.name)) await release();
      remember(source, {error, retryAt: Date.now() + failureDelay});
      throw error;
    }
  }

  function scheduleRelease() {
    if (closed || pending.size || !renderer) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      tail = release();
    }, idleDelay);
    idleTimer.unref();
  }

  return {
    async render(source) {
      if (closed) throw new Error("Mermaid 渲染服务已关闭。");
      const previous = cache.get(source);
      if (previous?.png) {
        cache.delete(source);
        cache.set(source, previous);
        return previous.png;
      }
      if (previous?.retryAt > Date.now()) throw previous.error;
      if (previous) forget(source);
      if (pending.has(source)) return pending.get(source);
      if (pending.size >= maxPending) {
        const error = new Error("Mermaid 渲染繁忙，请稍后再试。");
        error.status = 503;
        throw error;
      }

      clearTimeout(idleTimer);
      idleTimer = undefined;
      // The Chromium renderer draws each diagram into the same page.
      const result = tail.then(() => renderDiagram(source)).finally(() => {
        pending.delete(source);
        scheduleRelease();
      });
      pending.set(source, result);
      tail = result.catch(() => {});
      return result;
    },

    close() {
      if (closePromise) return closePromise;
      closed = true;
      clearTimeout(idleTimer);
      cache.clear();
      cacheBytes = 0;
      closePromise = tail.then(release);
      return closePromise;
    },
  };
}
