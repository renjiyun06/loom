"use strict";

globalThis.LoomPickers = (() => {
  let closeActive;
  let serial = 0;

  function option(id, label) {
    const row = document.createElement("button");
    row.type = "button";
    row.tabIndex = -1;
    row.dataset.id = id;
    row.setAttribute("role", "option");
    row.append(label, LoomIcons.create("check"));
    return row;
  }

  function bind(trigger, list, choose, {prepare, floating = false} = {}) {
    let events, prefix = "", lastKey = 0;
    function focus(row) {
      row?.focus({preventScroll: true});
      row?.scrollIntoView({block: "nearest", inline: "nearest"});
    }
    function position() {
      const r = trigger.getBoundingClientRect(), gap = 4, edge = 8;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? document.documentElement.clientWidth, height = viewport?.height ?? window.innerHeight;
      if (!r.width || !r.height || r.bottom <= top || r.top >= top + height || trigger.matches(":disabled")) return show(false);
      const below = top + height - r.bottom - gap - edge, above = r.top - top - gap - edge;
      list.style.minWidth = Math.min(width - 2 * edge, Math.max(128, r.width)) + "px";
      list.style.maxWidth = (width - 2 * edge) + "px";
      list.style.maxHeight = "";
      const up = list.offsetHeight > below && above > below;
      list.style.maxHeight = "min(15rem, " + Math.max(0, up ? above : below) + "px)";
      list.style.left = Math.max(left + edge, Math.min(r.left, left + width - edge - list.offsetWidth)) + "px";
      list.style.top = (up ? Math.max(top + edge, r.top - gap - list.offsetHeight) : r.bottom + gap) + "px";
    }
    function show(open, restore = false) {
      if (!open) {
        if (!events) return;
        events.abort();
        events = undefined;
        closeActive = undefined;
        prefix = "";
        list.hidden = true;
        if (floating) trigger.parentElement.append(list);
        trigger.setAttribute("aria-expanded", "false");
        if (restore) trigger.focus({preventScroll: true});
        return;
      }
      if (events) return;
      closeActive?.();
      prepare?.();
      if (trigger.matches(":disabled") || !list.children.length) return;
      if (floating) (trigger.closest("dialog[open]") ?? document.body).append(list);
      events = new AbortController();
      const {signal} = events;
      closeActive = () => show(false);
      trigger.setAttribute("aria-expanded", "true");
      list.hidden = false;
      if (floating) {
        position();
        window.addEventListener("resize", position, {signal});
        window.visualViewport?.addEventListener("resize", position, {signal});
        window.visualViewport?.addEventListener("scroll", position, {signal});
        document.addEventListener("scroll", e => { if (!list.contains(e.target)) position(); }, {capture: true, signal});
        trigger.closest("dialog")?.addEventListener("close", closeActive, {signal});
      }
      function outside(e) {
        if (!trigger.contains(e.target) && !list.contains(e.target)) show(false);
      }
      for (const type of ["pointerdown", "focusin"]) document.addEventListener(type, outside, {capture: true, signal});
      focus(list.querySelector('[aria-selected="true"]:enabled') ?? list.querySelector("button:enabled"));
    }
    trigger.addEventListener("click", e => { e.preventDefault(); show(list.hidden); });
    trigger.addEventListener("keydown", e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); show(true); }
    });
    list.addEventListener("click", e => {
      const row = e.target.closest('[role="option"]');
      if (!row || row.disabled) return;
      if (list.getAttribute("aria-multiselectable") !== "true") show(false, true);
      choose(row.dataset.id);
      if (events && floating) position();
    });
    list.addEventListener("keydown", e => {
      // A session popup has separate actions after the listbox. Tab reaches them,
      // while arrows and typeahead continue to navigate just the sessions.
      if (list.getAttribute("role") === "dialog" && e.key !== "Escape") {
        const options = list.querySelector('[role="listbox"]');
        if (e.key === "Tab") {
          if (e.shiftKey && options.contains(e.target)) show(false);
          else if (e.shiftKey && e.target === list.querySelector('button:not([role="option"]):enabled')) {
            e.preventDefault();
            focus(options.querySelector('[aria-selected="true"]') ?? options.querySelector("button"));
          }
          return;
        }
        if (!options.contains(e.target)) return;
      }
      if (e.key === "Escape" || e.key === "Tab") {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); }
        show(false, true);
        return;
      }
      const rows = [...list.querySelectorAll('button[role="option"]:enabled')], n = rows.length;
      if (!n) return;
      const i = rows.indexOf(document.activeElement);
      let next = {Home:0, End:n-1, ArrowDown:(i+1)%n, ArrowUp:(i+n-1)%n}[e.key];
      if (next === undefined && e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const key = e.key.toLocaleLowerCase();
        prefix = performance.now() - lastKey < 600 && prefix !== key ? prefix + key : key;
        lastKey = performance.now();
        const match = rows.slice(i+1).concat(rows.slice(0, i+1)).find(row => row.textContent.toLocaleLowerCase().startsWith(prefix));
        if (match) next = rows.indexOf(match);
      }
      if (next !== undefined) { e.preventDefault(); focus(rows[next]); }
    });
    return show;
  }

  class LoomSelect extends HTMLElement {
    connectedCallback() {
      if (!this.trigger) this.initialize();
      this.sync();
    }
    disconnectedCallback() { this.show?.(false); }
    initialize() {
      this.select = this.querySelector("select");
      const select = this.select, trigger = this.trigger = document.createElement("button");
      const list = document.createElement("div");
      list.className = "chat-options field-options";
      list.id = "field-options-" + ++serial;
      list.hidden = true;
      list.setAttribute("role", "listbox");
      const label = select.labels[0];
      this.name = select.getAttribute("aria-label") ?? label?.textContent.trim() ?? "";
      list.setAttribute("aria-label", this.name);
      trigger.type = "button";
      trigger.className = "picker-field";
      trigger.id = "field-trigger-" + serial;
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-controls", list.id);
      if (select.hasAttribute("aria-describedby")) trigger.setAttribute("aria-describedby", select.getAttribute("aria-describedby"));
      if (label) label.htmlFor = trigger.id;
      select.hidden = true;
      this.append(trigger, LoomIcons.create("chevron-down"), list);
      select.addEventListener("change", () => this.sync());
      this.show = bind(trigger, list, index => {
        if (select.matches(":disabled") || select.selectedIndex === Number(index)) return;
        select.selectedIndex = Number(index);
        this.sync();
        for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, {bubbles: true}));
      }, {floating: true, prepare() {
        list.replaceChildren(...Array.from(select.options).filter(o => !o.hidden).map(o => {
          const row = option(o.index, o.label);
          row.disabled = o.matches(":disabled");
          row.setAttribute("aria-selected", String(o.selected));
          return row;
        }));
      }});
    }
    sync() {
      if (!this.trigger) return;
      const value = this.select.selectedOptions[0]?.label ?? "";
      this.trigger.textContent = value;
      this.trigger.disabled = this.select.disabled;
      this.trigger.setAttribute("aria-label", [this.name, value].filter(Boolean).join("，"));
    }
    get value() { return this.querySelector("select").value; }
    set value(value) { this.querySelector("select").value = value; this.sync(); }
  }
  customElements.define("loom-select", LoomSelect);
  return {option, bind};
})();
