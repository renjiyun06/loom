"use strict";

const panelURL = chrome.runtime.getURL("popup.html?view=extension-chat");
const sideURL = chrome.runtime.getURL(chrome.runtime.getManifest().side_panel.default_path);
const hostURL = chrome.runtime.getURL("floating.html");
const panelKey = windowId => "loom-panel-" + windowId;

// Only the window owns a panel. Its active tab can change or disappear at
// any time. Keep the relay authorization across service worker restarts.
async function livePanel(windowId) {
  const key = panelKey(windowId);
  const entry = (await chrome.storage.session.get(key))[key];
  return entry && clients.get(entry.clientId);
}

async function openHost(windowId) {
  const [host] = await chrome.runtime.getContexts({
    contextTypes:["TAB"], windowIds:[windowId], documentUrls:[hostURL],
  });
  if (host) {
    await chrome.tabs.update(host.tabId, {active:true});
    return;
  }
  const [from] = await chrome.tabs.query({windowId, active:true});
  await chrome.tabs.create({windowId, url:hostURL, active:true, openerTabId:from?.id});
}

function showFloating(windowId, sourceId) {
  return navigator.locks.request(panelKey(windowId), async () => {
    const current = await livePanel(windowId);
    if (sourceId && current?.id !== sourceId) return false;
    if (current) {
      if (current.url === panelURL) {
        current.postMessage("loom-focus");
        return true;
      }
      if (!sourceId) return true;
    }
    await openHost(windowId);
    return true;
  });
}

chrome.action.onClicked.addListener(tab => showFloating(tab.windowId));
chrome.windows.onRemoved.addListener(id => chrome.storage.session.remove(panelKey(id)));

// File objects stay in extension memory. Never put a draft in the page,
// the panel URL, or storage.session. Keep the source alive if it can't switch.
function takeDraft(client) {
  return new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    const timer = setTimeout(() => finish(null), 4000);
    function finish(draft) {
      clearTimeout(timer);
      port1.close();
      resolve(draft);
    }
    port1.onmessage = event => finish(event.data);
    client.postMessage("loom-take-draft", [port2]);
  });
}

async function admit(client, windowId) {
  // No panel document is web accessible. Only accept the private sidebar
  // as a top-level page or the private chat frame inside our PiP window.
  const side = client.url === sideURL && client.frameType === "top-level";
  if (!side && !(client.url === panelURL && client.frameType === "nested")) return false;
  const previous = await livePanel(windowId);
  if (previous && previous.url === client.url && previous.id !== client.id) {
    previous.postMessage("loom-focus");
    return false;
  }
  const source = previous?.id !== client.id ? previous : null;
  const draft = source ? await takeDraft(source) : null;
  if (source && (!draft || !await clients.get(client.id) ||
      (await livePanel(windowId))?.id !== source.id)) return false;
  await chrome.storage.session.set({[panelKey(windowId)]:{clientId:client.id}});
  source?.postMessage("loom-retire");
  return {side, canDock:Boolean(chrome.sidePanel?.open), draft};
}

self.addEventListener("message", event => {
  const port = event.ports[0];
  const {type, windowId} = event.data ?? {};
  if (!port || !event.source?.id || !Number.isInteger(windowId) || windowId < 0) return;
  const client = event.source;
  let result;
  if (type === "loom-open") {
    result = navigator.locks.request(panelKey(windowId), () => admit(client, windowId));
  } else if (type === "loom-float" && client.url === sideURL) {
    result = showFloating(windowId, client.id);
  } else return;
  event.waitUntil(result.then(value => port.postMessage(value), () => port.postMessage(false)));
});

// Keep the existing Loom storage partition, including login and drafts. The
// offscreen web frame makes same-origin requests. Only packaged UI code can
// initiate them, and no credential is copied into the page or the extension.
async function relay(request, clientId) {
  const panels = Object.values(await chrome.storage.session.get());
  if (!clientId || !panels.some(panel => panel.clientId === clientId) ||
      !["GET", "POST", "HEAD"].includes(request.method)) {
    return new Response(null, {status:403});
  }
  const windows = await clients.matchAll({includeUncontrolled:true, type:"window"});
  const monitor = windows.find(item => item.url === statusURL);
  if (!monitor) {
    await ensureMonitor();
    throw new Error("织境会话正在重新连接");
  }
  const {pathname, search} = new URL(request.url);
  const body = request.body ? await request.arrayBuffer() : null;
  const headers = {};
  for (const key of ["accept", "content-type", "range", "last-event-id"]) {
    if (request.headers.has(key)) headers[key] = request.headers.get(key);
  }
  return new Promise((resolve, reject) => {
    const {port1, port2} = new MessageChannel();
    const timeout = setTimeout(() => {
      port1.close();
      reject(new Error("连接织境超时"));
    }, 30000);
    port1.onmessage = ({data}) => {
      clearTimeout(timeout);
      port1.close();
      if (data.error) reject(new Error(data.error));
      else resolve(new Response(data.body, {headers:data.headers, status:data.status}));
    };
    monitor.postMessage({type:"loom-request", path:pathname + search,
      method:request.method, body, headers}, body ? [port2, body] : [port2]);
  });
}

self.addEventListener("fetch", event => {
  if (event.request.url.startsWith(chrome.runtime.getURL("api/"))) {
    event.respondWith(relay(event.request, event.clientId));
  }
});
