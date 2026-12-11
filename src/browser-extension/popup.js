"use strict";

const chat = document.querySelector("iframe");
const origin = new URL(chat.src).origin;
window.addEventListener("message", event => {
  if (event.source === chat.contentWindow && event.origin === origin && event.data === "loom-close-chat") {
    window.close();
  }
});
