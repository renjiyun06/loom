"use strict";

connect();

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
    doc.title = chrome.runtime.getManifest().name;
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
