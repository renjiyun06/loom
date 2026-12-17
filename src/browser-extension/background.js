"use strict";

const statusURL = chrome.runtime.getURL("badge.html");
const watchdog = "loom-badge";
let creating;
let logo, latest;

const sideURL = chrome.runtime.getURL(chrome.runtime.getManifest().side_panel.default_path);
// Keep the click's user activation and let Edge own the shared panel.
chrome.action.onClicked.addListener(({windowId}) => chrome.sidePanel.open({windowId}));

// Draw at 6x, then give Edge bitmaps at the usual toolbar scale factors.
// Native badge text has browser-controlled padding and baseline.
function drawBadge(bitmap, text) {
  const canvas = new OffscreenCanvas(96, 96);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, 74, 74);
  ctx.font = "bold 54px Arial, sans-serif";
  const ink = ctx.measureText(text);
  const inkWidth = ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight;
  const width = Math.min(96, Math.max(56, Math.ceil(inkWidth) + 16));
  const height = 56;
  ctx.translate(96 - width / 2, 96 - height / 2);
  ctx.beginPath();
  ctx.roundRect(2 - width / 2, 2 - height / 2, width - 4, height - 4, 15);
  ctx.fillStyle = "#f6f6f6";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ddd";
  ctx.stroke();
  // Center the visible ink, including asymmetric glyphs like 1 and ?.
  ctx.fillStyle = "#292929";
  ctx.scale(Math.min(1, (width - 14) / inkWidth), 1);
  ctx.fillText(text, (ink.actualBoundingBoxLeft - ink.actualBoundingBoxRight) / 2,
    (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2);
  return canvas;
}

function toolbarImages(source) {
  const images = {};
  for (const size of [16, 20, 24, 28, 32, 40, 48, 64]) {
    const ctx = new OffscreenCanvas(size, size).getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, size, size);
    images[size] = ctx.getImageData(0, 0, size, size);
  }
  return images;
}

// Edge rejects the full 192px PNG for a dynamic toolbar icon. Use the same
// sizes for every state and check the callback before acknowledging a change.
function setToolbarIcon(source) {
  const imageData = toolbarImages(source);
  return new Promise((resolve, reject) => {
    chrome.action.setIcon({imageData}, () => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve();
    });
  });
}

async function display(count) {
  latest = count;
  const unknown = count === null;
  const text = unknown ? "?" : count === 0 ? "" : String(count);
  const detail = unknown ? "无法获取会话状态" : count === 0 ? "没有会话正在工作" : count + " 个会话正在工作";
  const title = chrome.runtime.getManifest().name + " · " + detail;
  logo ??= fetch(chrome.runtime.getURL("loom.png")).then(r => r.blob())
    .then(blob => createImageBitmap(blob)).catch(error => { logo = undefined; throw error; });
  const bitmap = await logo;
  if (count !== latest) return;
  let badgeText = "";
  try {
    await setToolbarIcon(text ? drawBadge(bitmap, text) : bitmap);
  } catch (error) {
    if (count !== latest) return;
    if (!text) throw error;
    // Native fallback must also replace any number painted into the old icon.
    await setToolbarIcon(bitmap);
    await Promise.all([chrome.action.setBadgeBackgroundColor({color:"#f6f6f6"}),
      chrome.action.setBadgeTextColor({color:"#292929"})]);
    badgeText = text;
  }
  if (count !== latest) return;
  await Promise.all([chrome.action.setBadgeText({text:badgeText}), chrome.action.setTitle({title})]);
}

async function ensureMonitor() {
  const contexts = await chrome.runtime.getContexts({contextTypes: ["OFFSCREEN_DOCUMENT"]});
  if (contexts.length || creating) return;
  creating = chrome.offscreen.createDocument({
    url: "badge.html",
    reasons: ["LOCAL_STORAGE"],
    justification: "在织境站点内使用现有登录状态，接收可对话会话的忙碌数量。",
  });
  try { await creating; }
  catch { await display(null); }
  finally { creating = undefined; }
}

async function start() {
  ensureMonitor();
  if (!await chrome.alarms.get(watchdog)) {
    await chrome.alarms.create(watchdog, {periodInMinutes: 1});
  }
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === watchdog) ensureMonitor();
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== statusURL || message?.type !== "loom-chat-count") return;
  const {count} = message;
  if (count !== null && !(Number.isSafeInteger(count) && count >= 0)) return;
  display(count).then(() => respond(true), () => respond(false));
  return true;
});

// Reloading an unpacked extension in Edge can start the worker without
// delivering an installation event. Also recover on any subsequent cold start.
start();

// Keep the existing Loom storage partition, including login and drafts. The
// offscreen web frame makes same-origin requests. Only packaged UI code can
// initiate them, and no credential is copied into the page or the extension.
async function relay(request, clientId) {
  const client = clientId && await clients.get(clientId);
  if (!client || client.frameType !== "top-level" || client.url.split(/[?#]/, 1)[0] !== sideURL ||
      !["GET", "POST", "HEAD"].includes(request.method)) {
    return new Response(null, {status:403});
  }
  const windows = await clients.matchAll({includeUncontrolled:true, type:"window"});
  const monitor = windows.find(item => item.url === statusURL);
  if (!monitor) {
    await ensureMonitor();
    throw new Error("Loom 会话正在重新连接");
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
