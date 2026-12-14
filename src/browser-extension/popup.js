"use strict";

// This is the only web-accessible file. An arbitrary embedding website cannot
// start the chat by loading its URL or by sending its own postMessage.
window.addEventListener("message", async event => {
  if (event.source !== parent || event.data?.type !== "loom-open" || !event.ports[0]) return;
  const {port1, port2} = new MessageChannel();
  const admitted = new Promise(resolve => { port1.onmessage = response => resolve(response.data); });
  navigator.serviceWorker.controller.postMessage({type:"loom-open", proof:event.data.proof}, [port2]);
  if (!await admitted) return;
  port1.close();
  event.ports[0].postMessage("opened");
  const close = () => event.ports[0].postMessage("close");
  window.addEventListener("loom-close-chat", close);
  document.getElementById("close").onclick = close;
  connect();
});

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
