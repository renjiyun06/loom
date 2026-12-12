"use strict";

// This frame shares the popup's Loom origin and storage partition. Only the
// aggregate crosses the frame boundary. Never send the login token to an extension.
const parentOrigin = location.ancestorOrigins[0];
const bearer = document.documentElement.dataset.publicSession === "true";
const key = "loom-web-session";
let retry, count = null;

function publish(value) {
  count = value;
  parent.postMessage({type: "loom-chat-count", count}, parentOrigin);
}

function signedOut() {
  publish(null);
  // Keep the frame alive while waiting for a login. Only cookie sign-ins
  // need a server check, as they don't generate a storage event.
  retry = setTimeout(bearer ? signedOut : connect, 15000);
}

const feed = LoomSessionActivity.createEventFeed({
  types: ["badge"],
  openStream(signal) {
    const headers = {Accept: "text/event-stream"};
    if (bearer) headers.Authorization = "Bearer " + localStorage.getItem(key);
    return fetch("/api/overview/events?view=chat-badge", {
      signal, headers, cache: "no-store", credentials: bearer ? "omit" : "same-origin",
    });
  },
  onFrame: (_, data) => publish(data.count),
  onStatus: message => { if (message) publish(null); },
  onHeartbeat: () => publish(count),
  onUnauthorized: signedOut,
});

function connect() {
  clearTimeout(retry);
  feed.stop();
  if (bearer && !localStorage.getItem(key)) return signedOut();
  feed.start();
}

if (parentOrigin?.startsWith("chrome-extension://")) {
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) connect();
  });
  connect();
}
