"use strict";

const frame = document.querySelector("iframe");
const origin = new URL(frame.dataset.src).origin;
let timeout, previous;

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
  update(null);
  frame.src = frame.dataset.src;
  // Edge can start before the local web server.
  timeout = setTimeout(load, 10000);
}

window.addEventListener("message", event => {
  if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.type !== "loom-chat-count") return;
  const {count} = event.data;
  if (count !== null && !(Number.isSafeInteger(count) && count >= 0)) return;
  clearTimeout(timeout);
  update(count);
  // The server sends a heartbeat every 20 seconds, even when idle.
  timeout = setTimeout(load, 50000);
});
load();
