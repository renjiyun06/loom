"use strict";

const statusURL = chrome.runtime.getURL("badge.html");
const watchdog = "loom-badge";
let creating;

async function display(count) {
  const unknown = count === null;
  const text = unknown ? "?" : count === 0 ? "" : String(count);
  const detail = unknown ? "无法获取会话状态" : count === 0 ? "没有会话正在工作" : count + " 个会话正在工作";
  await Promise.all([
    chrome.action.setBadgeText({text}),
    chrome.action.setBadgeBackgroundColor({color: unknown ? "#586575" : "#126747"}),
    chrome.action.setTitle({title: "织境会话 · " + detail}),
  ]);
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
