"use strict";

const chat = document.querySelector("iframe");
const origin = new URL(chat.dataset.src).origin;
const opening = document.getElementById("opening");
const retry = opening.querySelector("button");
let slowConnection;

function connect() {
  retry.hidden = true;
  chat.src = chat.dataset.src;
  slowConnection = setTimeout(() => { retry.hidden = false; }, 8000);
}

// Chromium waits for the popup's load event. Keep remote navigation out of it.
window.addEventListener("load", () => setTimeout(connect, 0), {once: true});
retry.addEventListener("click", connect);
window.addEventListener("message", event => {
  if (event.source !== chat.contentWindow || event.origin !== origin) return;
  if (event.data === "loom-chat-ready") {
    clearTimeout(slowConnection);
    opening.remove();
  } else if (event.data === "loom-close-chat") {
    window.close();
  }
});
