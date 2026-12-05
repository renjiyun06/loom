// Both an open tab and the push service can observe the same committed reply.
// Claim its tag in a single transaction across tabs and worker restarts.
async function claim(tag, release = false) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("loom-reply-notifications", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("seen").createIndex("time", "time");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("seen", "readwrite"), store = tx.objectStore("seen");
      if (release) {
        store.delete(tag);
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => reject(tx.error);
        return;
      }
      const cutoff = Date.now() - 7 * 86400000;
      const old = store.index("time").openCursor(IDBKeyRange.upperBound(cutoff));
      old.onsuccess = () => { const cursor = old.result; if (cursor) { cursor.delete(); cursor.continue(); } };
      const read = store.get(tag);
      let fresh = false;
      read.onsuccess = () => { if (!read.result) { fresh = true; store.put({time:Date.now()}, tag); } };
      tx.oncomplete = () => resolve(fresh);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function notify({chat, id, ok}) {
  if (typeof chat !== "string" || typeof id !== "string") return;
  const tag = "loom-reply-" + chat + "-" + id;
  if (!await claim(tag).catch(() => true)) return;
  const name = chat === "main" ? "主会话" : chat;
  try {
    await self.registration.showNotification("Loom " + name + (ok ? "有新回复" : "任务未完成"),
      {tag, body:"点击返回对话。", icon:"/icons/icon-192.png", data:{chat, id}});
  } catch (error) {
    await claim(tag, true).catch(() => {});
    throw error;
  }
}

self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("push", event => { if (event.data) event.waitUntil(notify(event.data.json())); });
self.addEventListener("message", event => {
  if (event.data?.type === "reply") event.waitUntil(notify(event.data.reply));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const {chat, id} = event.notification.data;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type:"window"});
    const target = windows.find(client => new URL(client.url).pathname === "/");
    if (target) {
      await target.focus();
      target.postMessage({type:"open-reply", chat, id});
    } else {
      const url = new URL("/", self.location.origin);
      url.search = new URLSearchParams({replyChat:chat, replyId:id});
      url.hash = "chat";
      await self.clients.openWindow(url.href);
    }
  })());
});
