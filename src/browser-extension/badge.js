"use strict";

const frame = document.querySelector("iframe");
const origin = new URL(frame.dataset.src).origin;
let timeout, previous;
let ready = false;
const pending = new Set();

// Only the extension worker may supply a request port. Deliver it directly
// to the configured Loom frame, never to a tab's content script.
navigator.serviceWorker.addEventListener("message", event => {
  if (event.source?.scriptURL !== new URL("background.js", location.href).href ||
      event.data?.type !== "loom-request" || !event.ports[0]) return;
  const deliver = () => frame.contentWindow.postMessage(event.data, origin, [event.ports[0]]);
  if (ready) return deliver();
  pending.add(deliver);
  setTimeout(() => {
    if (pending.delete(deliver)) event.ports[0].postMessage({error:"织境正在连接"});
  }, 6000);
});

async function update(count) {
  if (previous === count) return;
  previous = count;
  try {
    if (await chrome.runtime.sendMessage({type: "loom-chat-count", count}) === true) return;
  } catch { /* The worker may be restarting. */ }
  // Let the next heartbeat resend a value that Edge did not apply.
  if (previous === count) previous = undefined;
}

function load() {
  ready = false;
  update(null);
  frame.src = frame.dataset.src;
  // Edge can start before the local web server.
  timeout = setTimeout(load, 10000);
}

window.addEventListener("message", event => {
  if (event.source === frame.contentWindow && event.origin === origin && event.data === "loom-bridge-ready") {
    ready = true;
    for (const deliver of pending) deliver();
    pending.clear();
    return;
  }
  if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.type !== "loom-chat-count") return;
  const {count} = event.data;
  if (count !== null && !(Number.isSafeInteger(count) && count >= 0)) return;
  clearTimeout(timeout);
  update(count);
  // The server sends a heartbeat every 20 seconds, even when idle.
  timeout = setTimeout(load, 50000);
});
load();
