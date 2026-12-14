"use strict";

// This frame owns the existing Loom login. Keep its token at the Loom origin.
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

// Only the private offscreen extension page can supply a port. The tab never
// receives the stored session token, even when the user signs in from chat.
async function serveChat(request, port) {
  const send = (status, body, headers) => {
    port.postMessage({status, body, headers}, body ? [body] : []);
  };
  try {
    const url = new URL(request.path, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/") ||
        !["GET", "HEAD", "POST"].includes(request.method)) throw new Error();
    if (url.pathname === "/api/extension-prefs" && request.method === "GET") {
      const settings = {};
      for (const name of Object.keys(localStorage)) {
        if (name === "loom-extension-chat-id" || name.startsWith("loom-chat-draft:")) {
          settings[name] = localStorage.getItem(name);
        }
      }
      return send(200, new Response(JSON.stringify(settings)).body);
    }
    const headers = new Headers(request.headers);
    const token = bearer && localStorage.getItem(key);
    if (token) headers.set("Authorization", "Bearer " + token);
    const response = await fetch(url, {
      method:request.method, headers, body:request.body, cache:"no-store",
      credentials:bearer ? "omit" : "same-origin", redirect:"error",
    });
    if (url.pathname === "/api/login" && response.ok) {
      const result = await response.json();
      if (bearer) {
        if (!result.token) throw new Error();
        localStorage.setItem(key, result.token);
      }
      connect();
      return send(200, new Response('{"ok":true}').body);
    }
    if (url.pathname === "/api/logout" && response.ok) {
      if (bearer) localStorage.removeItem(key);
      connect();
    }
    const metadata = {};
    for (const name of ["content-type", "content-disposition", "accept-ranges", "content-range"]) {
      if (response.headers.has(name)) metadata[name] = response.headers.get(name);
    }
    send(response.status, response.body, metadata);
  } catch {
    port.postMessage({error:"无法连接织境"});
  } finally {
    port.close();
  }
}

if (parentOrigin?.startsWith("chrome-extension://")) {
  window.addEventListener("message", event => {
    if (event.origin !== parentOrigin || event.source !== parent ||
        event.data?.type !== "loom-request" || !event.ports[0]) return;
    serveChat(event.data, event.ports[0]);
  });
  parent.postMessage("loom-bridge-ready", parentOrigin);
}
