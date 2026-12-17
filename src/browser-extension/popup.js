"use strict";

function askWorker(message) {
  const {port1, port2} = new MessageChannel();
  return new Promise(resolve => {
    const timer = setTimeout(() => finish(false), 10000);
    function finish(value) {
      clearTimeout(timer);
      port1.close();
      resolve(value);
    }
    port1.onmessage = event => finish(event.data);
    navigator.serviceWorker.controller.postMessage(message, [port2]);
  });
}

// Only popup.html can be embedded. A site cannot start chat by loading its
// URL or posting its own message. The native panel has a private entry point.
if (location.pathname === "/sidepanel.html" && window === top) {
  const tabId = Number(new URLSearchParams(location.search).get("tabId"));
  startPanel({type:"loom-open", tabId});
} else {
  window.addEventListener("message", event => {
    if (event.source !== parent || event.data?.type !== "loom-open" || !event.ports[0]) return;
    startPanel({type:"loom-open", proof:event.data.proof}, event.ports[0]);
  });
}

async function startPanel(message, host) {
  const admitted = await askWorker(message);
  if (!admitted) {
    if (host) host.postMessage("detach");
    else window.close();
    return;
  }
  const {tabId, side, canDock, draft} = admitted;
  host?.postMessage("opened");
  const close = () => {
    if (side) askWorker({type:"loom-dismiss-side", tabId}).finally(() => window.close());
    else host.postMessage("close");
  };
  window.LoomExtension = {
    side, canDock, draft,
    async switchMode() {
      if (!side) return chrome.sidePanel.open({tabId});
      if (!await askWorker({type:"loom-float", tabId})) throw new Error("无法悬浮");
    },
  };
  navigator.serviceWorker.addEventListener("message", event => {
    if (event.source !== navigator.serviceWorker.controller) return;
    if (event.data === "loom-take-draft") event.ports[0].postMessage(window.LoomExtension.takeDraft?.());
    if (event.data === "loom-retire") {
      if (side) window.close();
      else host.postMessage("detach");
    }
  });
  window.addEventListener("loom-close-chat", close);
  document.getElementById("close").onclick = close;
  connect();
}

async function connect() {
  const retry = document.getElementById("retry");
  retry.hidden = true;
  try {
    // Migrate the old dropdown/sidebar's last chat and text drafts once.
    if (!localStorage.getItem("loom-overlay-initialized")) {
      const response = await fetch("/api/extension-prefs");
      if (!response.ok) throw new Error();
      const prefs = await response.json();
      for (const [key, value] of Object.entries(prefs)) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }
      localStorage.setItem("loom-overlay-initialized", "1");
    }
    const file = await fetch(chrome.runtime.getURL("chat.html"));
    if (!file.ok) throw new Error();
    const doc = new DOMParser().parseFromString(await file.text(), "text/html");
    const scripts = [...doc.querySelectorAll("script[src]")];
    for (const node of scripts) node.remove();
    // Keep the close control accessible while signing in or reconnecting.
    const exit = document.getElementById("close");
    exit.className = "quiet";
    exit.style.cssText = "position:absolute;top:6px;right:8px;font-size:22px";
    doc.getElementById("entry").append(exit);
    document.documentElement.replaceWith(document.adoptNode(doc.documentElement));
    // Load the same packaged scripts in the order they occur in the web UI.
    for (const node of scripts) {
      const script = document.createElement("script");
      script.async = false;
      script.src = node.getAttribute("src");
      document.head.append(script);
    }
  } catch {
    retry.hidden = false;
    retry.onclick = connect;
  }
}
