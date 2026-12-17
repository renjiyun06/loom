"use strict";

// A document PiP window lives exactly as long as its opener. Always use an
// extension-owned tab so switching, navigating or closing a website is safe.
const openButton = document.getElementById("open");
const dockButton = document.getElementById("dock");
const notice = document.getElementById("notice");
const promptText = "打开后可切回任意标签页。请保留此页，关闭它也会关闭悬浮窗。";
let tab, floating;

function ready(text) {
  notice.textContent = text;
  openButton.hidden = !window.documentPictureInPicture;
  openButton.disabled = dockButton.disabled = false;
  openButton.textContent = floating ? "回到悬浮窗" : "打开悬浮窗";
  dockButton.hidden = Boolean(floating);
}

async function restoreTab() {
  const from = tab.openerTabId;
  if (from == null) return;
  const [active] = await chrome.tabs.query({windowId:tab.windowId, active:true});
  if (active?.id === tab.id && (await chrome.tabs.get(from)).windowId === tab.windowId) {
    await chrome.tabs.update(from, {active:true});
  }
}

async function finish() {
  // Leave a usable launcher if the user closed every other tab.
  ready(promptText);
  const tabs = await chrome.tabs.query({windowId:tab.windowId});
  if (!floating && tabs.length > 1 && tabs.some(t => t.id === tab.id)) window.close();
}

async function launch() {
  if (floating) return floating.focus();
  if (!window.documentPictureInPicture) return ready("此浏览器不支持悬浮窗，可使用右侧栏。");
  openButton.disabled = dockButton.disabled = true;
  let win;
  try {
    win = await documentPictureInPicture.requestWindow({width:600, height:680});
  } catch (error) {
    // A toolbar click does not always transfer activation to a new tab.
    ready(error.name === "NotAllowedError" ? promptText : "无法打开悬浮窗，请重试或使用右侧栏。");
    openButton.focus();
    return;
  }
  floating = win;
  let admitted = false;
  const timer = setTimeout(failed, 15000);
  function failed() {
    if (admitted || floating !== win) return;
    clearTimeout(timer);
    floating = null;
    win.close();
    ready("暂时无法切换，请在原面板完成当前操作后重试。");
  }
  win.addEventListener("pagehide", () => {
    clearTimeout(timer);
    if (floating !== win) return;
    floating = null;
    if (admitted) finish();
    else ready(promptText);
  }, {once:true});
  win.loomFloating = {
    windowId:tab.windowId, failed,
    focus:() => win.focus(),
    close:() => win.close(),
    opened() {
      admitted = true;
      clearTimeout(timer);
      ready("悬浮窗已打开。可以切换到其他标签页，关闭此页也会关闭悬浮窗。");
      restoreTab().catch(() => {}); // The original tab may already be gone.
    },
  };
  win.document.title = "织境会话";
  win.document.body.style.cssText = "margin:0;overflow:hidden";
  const frame = win.document.createElement("iframe");
  frame.title = "织境会话";
  frame.allow = "microphone; autoplay";
  frame.style.cssText = "display:block;width:100%;height:100dvh;border:0";
  frame.src = chrome.runtime.getURL("popup.html?view=extension-chat");
  win.document.body.append(frame);
}

openButton.onclick = launch;
dockButton.onclick = async () => {
  try {
    await chrome.sidePanel.open({windowId:tab.windowId});
    await restoreTab().catch(() => {});
    await finish();
  } catch { ready("无法打开右侧栏，请检查浏览器的侧边栏设置。"); }
};

chrome.tabs.getCurrent().then(current => {
  tab = current;
  if (tab.active && !current.discarded) launch();
  else ready(promptText);
});
