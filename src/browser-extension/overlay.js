"use strict";

const panelURL = chrome.runtime.getURL("popup.html?view=extension-chat");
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
  } catch {
    if (restoring) return chrome.storage.session.remove(tabKey(tab.id));
    // Edge protects its internal pages and the extensions store from injection.
    await chrome.action.setTitle({tabId:tab.id, title:"此页面不允许悬浮会话，请在普通网页上打开"}).catch(() => {});
    setTimeout(restoreTitle, 6000);
  }
}

chrome.action.onClicked.addListener(tab => openPanel(tab));

// Only restore the tab the user opened. activeTab expires on cross-origin
// navigation. Keep the origin (never the full URL) in memory until dismissal.
chrome.tabs.onUpdated.addListener(async (id, change, tab) => {
  if (change.status !== "complete") return;
  const key = tabKey(id);
  const panel = (await chrome.storage.session.get(key))[key];
  if (!panel) return;
  if (!tab.url || new URL(tab.url).origin !== panel.origin) return chrome.storage.session.remove(key);
  await openPanel(tab, true);
});
chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(tabKey(id)));

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "loom-dismiss" && sender.tab && sender.frameId === 0) {
    chrome.storage.session.remove(tabKey(sender.tab.id));
  }
});

// The host can name popup.html but only its isolated script gets this one-use
// proof. Bind subsequent requests to this exact service-worker client, not
// just to the public URL. Session storage also survives worker suspension.
self.addEventListener("message", event => {
  const port = event.ports[0];
  if (event.data?.type !== "loom-open" || event.source?.url !== panelURL || !port) return;
  const opening = openings.get(event.data.proof);
  if (!opening) return port.postMessage(false);
  openings.delete(event.data.proof);
  event.waitUntil(chrome.storage.session.set({
    [tabKey(opening.id)]:{origin:opening.origin, clientId:event.source.id},
  }).then(() => port.postMessage(true), () => port.postMessage(false)));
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
