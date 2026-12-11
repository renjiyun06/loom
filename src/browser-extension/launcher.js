"use strict";

// Keep one first-party Loom window. Chromium owns focus, microphone permissions
// and login cookies, and the extension never needs access to the underlying site.
async function toggleChat(ownerId) {
  const {chatWindow} = await chrome.storage.session.get("chatWindow");
  const existing = chatWindow === undefined ? null : await chrome.windows.get(chatWindow).catch(() => null);
  if (existing?.type === "popup") {
    if (existing.id === ownerId && existing.focused) {
      await chrome.windows.update(existing.id, {state: "minimized"});
    } else {
      if (existing.state === "minimized") await chrome.windows.update(existing.id, {state: "normal"});
      await chrome.windows.update(existing.id, {focused: true});
    }
    return;
  }

  const owner = await chrome.windows.get(ownerId);
  const width = Math.min(owner.width, 760), height = Math.min(owner.height, 680);
  const {origin} = await (await fetch(chrome.runtime.getURL("instance.json"))).json();
  const popup = await chrome.windows.create({
    url: new URL("/?view=extension-chat", origin).href, type: "popup", focused: true,
    width, height, left: owner.left + owner.width - width, top: owner.top,
  });
  await chrome.storage.session.set({chatWindow: popup.id});
}

let pending = Promise.resolve();
chrome.action.onClicked.addListener(tab => {
  pending = pending.then(() => toggleChat(tab.windowId)).catch(error => console.error("无法打开织境会话", error));
});
