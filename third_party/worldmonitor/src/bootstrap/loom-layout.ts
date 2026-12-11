import { changesBetween, layoutKeys, type Layout, type LayoutRequest } from '../../shared/loom-layout';

// Loaded only by the Loom loopback dashboard. Keep the last acknowledged layout
// on disk so closing the page during a write does not lose the pending change.
const marker = 'loom-layout-ack-v1';
const endpoint = '/api/loom-layout';
// main installs a fetch adapter for upstream APIs. This local route always belongs to this origin.
export const fetchLocal = window.fetch.bind(window);

function snapshot(): Layout {
  const result: Layout = {};
  for (const key of layoutKeys) {
    const value = localStorage.getItem(key);
    if (value !== null) result[key] = value;
  }
  return result;
}

async function exchange(payload?: LayoutRequest, exiting = false): Promise<Layout> {
  const body = payload && JSON.stringify(payload);
  const response = await fetchLocal(endpoint, {
    method: body ? 'POST' : 'GET', headers: { 'X-Loom-Layout': '1', 'Content-Type': 'application/json' },
    body, keepalive: exiting && !!body && new Blob([body]).size < 60_000,
    cache: 'no-store', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Layout service HTTP ' + response.status);
  return await response.json();
}

export async function startLayoutSync(): Promise<void> {
  let busy = false;
  let booting = true;
  let retryAfter = 0;
  let verified = false;
  let firstSnapshot: Layout;
  try { firstSnapshot = snapshot(); } catch { return; }
  // One flush at a time. Edits made during a request remain different from
  // the acknowledgement and are included in the next flush.
  async function reconcile(pull: boolean, exiting = false) {
    if (busy || (!pull && !exiting && Date.now() < retryAfter)) return;
    busy = true;
    try {
      const sent = snapshot();
      const raw = localStorage.getItem(marker);
      const base: Layout | null = raw ? JSON.parse(raw) : null;
      const changes = base && changesBetween(base, sent);
      if (verified && !changes?.length && !pull) return;
      let remote: Layout;
      if (!base) {
        // Only the first existing browser seeds the database. Empty and later
        // browsers adopt the saved layout; their built-in defaults cannot replace it.
        remote = Object.keys(firstSnapshot).length ? await exchange({seed: firstSnapshot}) : await exchange();
        const offlineEdits = changesBetween(firstSnapshot, sent);
        if (offlineEdits.length) remote = await exchange({changes: offlineEdits}, exiting);
      } else {
        remote = await exchange(changes?.length ? {changes} : undefined, exiting);
      }
      const current = snapshot();
      let needsReload = false;
      for (const {key, after} of changesBetween(sent, remote)) {
        if (current[key] !== sent[key]) continue;
        if (after === null) localStorage.removeItem(key);
        else localStorage.setItem(key, after);
        needsReload = true;
      }
      localStorage.setItem(marker, JSON.stringify(remote));
      verified = true;
      retryAfter = 0;
      if (!booting && needsReload && !exiting) location.reload();
    } catch (error) {
      retryAfter = Date.now() + 5000;
      console.warn('Loom layout sync will retry', error);
    } finally {
      busy = false;
    }
  }
  await reconcile(true);
  booting = false;
  window.setInterval(() => void reconcile(false), 1000);
  window.addEventListener('pagehide', () => void reconcile(false, true));
  window.addEventListener('online', () => void reconcile(true));
  document.addEventListener('visibilitychange', () => void reconcile(!document.hidden, document.hidden));
}
