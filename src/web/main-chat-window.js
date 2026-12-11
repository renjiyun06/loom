"use strict";

window.createMainChatWindow = function ({panel, grip, close, trigger, currentPage, canToggle,
  prepareOpen, mount, unmount, focusInput, sync, read, save}) {
  const pages = new Map();
  let openPage = null, drag = null;
  function preference(page) {
    if (!pages.has(page)) {
      let value;
      try { value = JSON.parse(read("loom-main-chat-window:" + page)); } catch {}
      pages.set(page, {
        open: value ? value.open === true : page === "business" && read("loom-business-main-chat-open") === "true",
        x: Number.isFinite(value?.x) ? value.x : null, y: Number.isFinite(value?.y) ? value.y : null,
      });
    }
    return pages.get(page);
  }
  function persist(page) {
    save("loom-main-chat-window:" + page, JSON.stringify(preference(page)));
  }
  function place(x, y) {
    const shell = panel.parentElement.getBoundingClientRect();
    const margin = 8;
    const nav = trigger.closest(".workspace-nav");
    const left = (nav ? nav.getBoundingClientRect().right : shell.left) + margin;
    const top = (nav ? shell.top : Math.max(shell.top, trigger.getBoundingClientRect().bottom)) + margin;
    const right = Math.max(left, shell.right - panel.offsetWidth - margin);
    const bottom = Math.max(top, shell.bottom - panel.offsetHeight - margin);
    panel.style.left = Math.max(left, Math.min(right, x ?? right)) + "px";
    panel.style.top = Math.max(top, Math.min(bottom, y ?? top)) + "px";
  }
  function restorePosition() {
    if (!openPage || drag) return;
    const {x, y} = preference(openPage);
    place(x, y);
  }
  function rememberPosition() {
    const {x,y} = panel.getBoundingClientRect();
    Object.assign(preference(openPage), {x, y});
    persist(openPage);
  }
  function finishDrag(commit) {
    if (!drag) return;
    const {id} = drag;
    drag = null;
    delete document.documentElement.dataset.movingMainChat;
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
    if (commit) rememberPosition(); else restorePosition();
  }
  function reconcile(page, available) {
    const next = available && preference(page).open ? page : null;
    if (openPage === next) return;
    finishDrag(true);
    const previous = openPage;
    openPage = next;
    trigger.setAttribute("aria-expanded", String(Boolean(next)));
    if (next) {
      if (!previous) { panel.hidden = false; mount(); }
      if (trigger.offsetWidth) restorePosition(); else requestAnimationFrame(restorePosition);
    } else {
      unmount();
      panel.hidden = true;
    }
  }
  function toggle() {
    if (!canToggle()) return;
    const page = currentPage(), opening = openPage !== page;
    if (opening) prepareOpen();
    preference(page).open = opening;
    persist(page);
    sync();
    if (opening && openPage) {
      focusInput();
    } else {
      trigger.focus({preventScroll:true});
    }
  }
  trigger.addEventListener("click", toggle);
  close.addEventListener("click", toggle);
  grip.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary || event.target.closest("button")) return;
    const rect = panel.getBoundingClientRect();
    drag = {id:event.pointerId, dx:event.clientX - rect.x, dy:event.clientY - rect.y};
    grip.setPointerCapture(event.pointerId);
    document.documentElement.dataset.movingMainChat = "";
    grip.focus({preventScroll:true});
    event.preventDefault();
  });
  grip.addEventListener("pointermove", event => {
    if (drag?.id === event.pointerId) place(event.clientX - drag.dx, event.clientY - drag.dy);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    grip.addEventListener(type, event => { if (drag?.id === event.pointerId) finishDrag(type === "pointerup"); });
  }
  grip.addEventListener("keydown", event => {
    const step = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
    if (event.target !== grip || !step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    place(rect.x + step[0] * 16, rect.y + step[1] * 16);
    rememberPosition();
  });
  const layoutObserver = new ResizeObserver(restorePosition);
  layoutObserver.observe(panel.parentElement);
  layoutObserver.observe(trigger);
  return {reconcile, get open() { return openPage !== null; },
    dismiss(destination) {
      if (preference(destination).open) {
        preference(destination).open = false;
        persist(destination);
      }
      if (openPage) reconcile(openPage, false);
    }};
};
