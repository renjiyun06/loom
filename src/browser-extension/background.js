"use strict";

const statusURL = chrome.runtime.getURL("badge.html");
const watchdog = "loom-badge";
let creating;
let logo, latest;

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

function toolbarImages(canvas) {
  const images = {};
  for (const size of [16, 20, 24, 28, 32, 40, 48, 64]) {
    const ctx = new OffscreenCanvas(size, size).getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, size, size);
    images[size] = ctx.getImageData(0, 0, size, size);
  }
  return images;
}

async function display(count) {
  latest = count;
  const unknown = count === null;
  const text = unknown ? "?" : count === 0 ? "" : String(count);
  const detail = unknown ? "无法获取会话状态" : count === 0 ? "没有会话正在工作" : count + " 个会话正在工作";
  const title = "织境会话 · " + detail;
  try {
    let icon = {path: "loom.png"};
    if (text) {
      logo ??= fetch(chrome.runtime.getURL("loom.png")).then(r => r.blob()).then(blob => createImageBitmap(blob));
      const bitmap = await logo;
      if (count !== latest) return;
      icon = {imageData: toolbarImages(drawBadge(bitmap, text))};
    }
    await Promise.all([chrome.action.setIcon(icon), chrome.action.setBadgeText({text:""}), chrome.action.setTitle({title})]);
  } catch {
    if (count !== latest) return;
    logo = undefined;
    await Promise.all([chrome.action.setIcon({path:"loom.png"}), chrome.action.setTitle({title}),
      chrome.action.setBadgeBackgroundColor({color:"#f6f6f6"}), chrome.action.setBadgeTextColor({color:"#292929"}),
      chrome.action.setBadgeText({text})]);
  }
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
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.url !== statusURL || message?.type !== "loom-chat-count") return;
  const {count} = message;
  if (count === null || (Number.isSafeInteger(count) && count >= 0)) display(count);
});

// Reloading an unpacked extension in Edge can start the worker without
// delivering an installation event. Also recover on any subsequent cold start.
start();
