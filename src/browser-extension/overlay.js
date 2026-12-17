"use strict";

const panelURL = chrome.runtime.getURL("popup.html?view=extension-chat");
const sidePath = id => "sidepanel.html?view=extension-chat&tabId=" + id;
const openings = new Map();

// Runs in the extension's isolated world, only after a toolbar click on this tab.
function mountChat(url, proof, restoring) {
  if (globalThis.loomChatHost?.isConnected) {
    if (restoring) return false;
    if (!globalThis.loomChatHost.matches(":popover-open")) globalThis.loomChatHost.showPopover();
    globalThis.loomChatHost.focus({preventScroll:true});
    return false;
  }
  const host = document.createElement("div");
  host.popover = "manual";
  const shadow = host.attachShadow({mode:"closed", delegatesFocus:true});
  const style = document.createElement("style");
  style.textContent = `
    :host {
      all:initial !important; position:fixed !important; inset:12px 12px auto auto !important;
      display:block !important;
      margin:0 !important; padding:0 !important; box-sizing:border-box !important;
      width:min(600px, 100vw - 24px) !important; height:min(680px, 100dvh - 24px) !important;
      border:1px solid #0002 !important; border-radius:14px !important; overflow:hidden !important;
      background:#fff !important; box-shadow:0 8px 32px #0003, 0 2px 6px #0001 !important;
    }
    iframe { display:block; width:100%; height:100%; border:0; }
  `;
  const frame = document.createElement("iframe");
  frame.title = "织境会话";
  frame.allow = "microphone; autoplay";
  frame.referrerPolicy = "no-referrer";
  frame.src = url;
  const {port1, port2} = new MessageChannel();
  const failed = setTimeout(() => dismiss(), 20000);
  function dismiss() {
    clearTimeout(failed);
    window.removeEventListener("pagehide", dismiss);
    host.remove();
    port1.close();
    if (globalThis.loomChatHost === host) delete globalThis.loomChatHost;
  }
  port1.onmessage = event => {
    if (event.data === "opened") clearTimeout(failed);
    if (event.data === "detach") dismiss();
    if (event.data === "close") {
      chrome.runtime.sendMessage({type:"loom-dismiss"}).catch(() => {});
      dismiss();
    }
  };
  window.addEventListener("pagehide", dismiss);
  frame.addEventListener("load", () => {
    frame.contentWindow.postMessage({type:"loom-open", proof}, new URL(url).origin, [port2]);
  }, {once:true});
  shadow.append(style, frame);
  document.documentElement.append(host);
  host.showPopover();
  globalThis.loomChatHost = host;
  return true;
}

const tabKey = id => "loom-overlay-" + id;
const panelFor = async id => (await chrome.storage.session.get(tabKey(id)))[tabKey(id)];

async function forgetPanel(tabId) {
  await chrome.storage.session.remove(tabKey(tabId));
  await chrome.sidePanel?.setOptions({tabId, enabled:false}).catch(() => {});
}

async function openPanel(tab, restoring = false) {
  const restoreTitle = () => chrome.action.setTitle({tabId:tab.id, title:""}).catch(() => {});
  try {
    if (!/^https?:/.test(tab.url)) throw new Error("Unsupported page");
    const proof = crypto.randomUUID();
    openings.set(proof, {id:tab.id, origin:new URL(tab.url).origin});
    setTimeout(() => openings.delete(proof), 20000);
    const [result] = await chrome.scripting.executeScript({
      target:{tabId:tab.id}, func:mountChat, args:[panelURL, proof, restoring],
    });
    if (!result.result) openings.delete(proof);
    return result.result;
  } catch {
    if (restoring) return forgetPanel(tab.id);
    // Edge protects its internal pages and the extensions store from injection.
    await chrome.action.setTitle({tabId:tab.id, title:"此页面不允许悬浮会话，请在普通网页上打开"}).catch(() => {});
    setTimeout(restoreTitle, 6000);
  }
}

chrome.action.onClicked.addListener(async tab => {
  const panel = await panelFor(tab.id);
  // A fresh toolbar click starts floating. Don't duplicate an open sidebar.
  if (panel?.side && await clients.get(panel.clientId)) return;
  return openPanel(tab);
});

// Only restore the tab the user opened. activeTab expires on cross-origin
// navigation. Keep the origin (never the full URL) in memory until dismissal.
chrome.tabs.onUpdated.addListener(async (id, change, tab) => {
  if (change.status !== "complete") return;
  const panel = await panelFor(id);
  if (!panel) return;
  if (!tab.url || new URL(tab.url).origin !== panel.origin) return forgetPanel(id);
  if (!panel.side) await openPanel(tab, true);
});
chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(tabKey(id)));

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "loom-dismiss" && sender.tab && sender.frameId === 0) {
    forgetPanel(sender.tab.id);
  }
});

// Edge's own close button can destroy the sidebar without firing pagehide
// or sidePanel.onClosed. A return to floating has already replaced the client.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "loom-side" || !port.sender?.url) return;
  const tabId = Number(new URL(port.sender.url).searchParams.get("tabId"));
  if (port.sender.url !== chrome.runtime.getURL(sidePath(tabId))) return;
  port.onDisconnect.addListener(async () => {
    const panel = await panelFor(tabId);
    if (panel?.side && !await clients.get(panel.clientId)) await forgetPanel(tabId);
  });
});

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

async function admit(client, message) {
  let tabId, origin, side = false;
  if (client.url === panelURL) {
    // Only the isolated host script gets this one-use proof for the public URL.
    const opening = openings.get(message.proof);
    if (!opening) return false;
    openings.delete(message.proof);
    tabId = opening.id;
    origin = opening.origin;
  } else {
    // Native panels use a private extension page, enabled only for this tab.
    tabId = message.tabId;
    if (!Number.isInteger(tabId) || client.frameType !== "top-level" ||
        client.url !== chrome.runtime.getURL(sidePath(tabId))) return false;
    const options = await chrome.sidePanel.getOptions({tabId});
    if (!options.enabled || options.path !== sidePath(tabId)) return false;
    side = true;
  }
  const previous = await panelFor(tabId);
  if (side) {
    const tab = await chrome.tabs.get(tabId);
    if (!previous || !tab.url || new URL(tab.url).origin !== previous.origin) return false;
    origin = previous.origin;
  }
  // Prepare before the click. Opening the native UI requires a live user gesture.
  let canDock = Boolean(chrome.sidePanel?.open);
  if (!side && canDock) {
    try { await chrome.sidePanel.setOptions({tabId, path:sidePath(tabId), enabled:true}); }
    catch { canDock = false; }
  }
  const source = previous && previous.origin === origin && Boolean(previous.side) !== side
    ? await clients.get(previous.clientId) : null;
  const draft = source ? await takeDraft(source) : null;
  if (source && (!draft || !await clients.get(client.id) ||
      (await panelFor(tabId))?.clientId !== previous.clientId)) return false;
  // Bind the relay to the new client before retiring the old one. Suspension
  // of the worker must not lose the admission or the choice for this tab.
  await chrome.storage.session.set({[tabKey(tabId)]:{origin, clientId:client.id, side}});
  source?.postMessage("loom-retire");
  return {tabId, side, canDock, draft};
}

async function floatPanel(client, tabId) {
  const panel = await panelFor(tabId);
  if (!panel?.side || panel.clientId !== client.id) return false;
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || new URL(tab.url).origin !== panel.origin) return false;
  return openPanel(tab);
}

self.addEventListener("message", event => {
  const port = event.ports[0];
  if (!port || !event.source?.id) return;
  const {type, tabId} = event.data ?? {};
  if (type !== "loom-open" && type !== "loom-float") return;
  const result = type === "loom-open" ? admit(event.source, event.data) : floatPanel(event.source, tabId);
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
