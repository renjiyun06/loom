"use strict";

// Business and Global Settings share one view of the server's handoff record.
// The preference form never submits a transfer.
window.LoomCodeToken = {
  create({api, onUnauthorized, showError}) {
    const byId = id => document.getElementById(id);
    const dialog = byId("codeTokenDialog");
    const target = byId("codeTokenTarget");
    const picker = target.closest("loom-select");
    const submit = byId("submitCodeToken");
    const close = byId("closeCodeToken");
    const retry = byId("retryCodeToken");
    const globalHolder = byId("globalCodeTokenHolder");
    const listeners = new Set();
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("loom-code-token") : null;
    let state = null, request = 0, saving = false, loading = false, displayedRevision;

    function publish(next) {
      state = next;
      globalHolder.textContent = next?.holder ?? "暂不可用";
      for (const listener of listeners) listener(next);
    }
    function subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    }
    function setSaving(value) {
      saving = value;
      close.disabled = byId("codeTokenFields").disabled = value;
      submit.disabled = value || !target.value;
      window.LoomLoading.setText(submit, value ? "正在转交…" : "确认转交", value);
    }
    function render(data, error = "") {
      displayedRevision = data?.revision;
      picker.show(false);
      const ids = data?.eligibleSessionIds.filter(id => id !== data.holder) ?? [];
      byId("codeTokenHolder").textContent = data?.holder ?? (error ? "暂不可用" : "读取中…");
      const prompt = data && !ids.length ? "暂无其他交互会话" : "选择会话";
      target.replaceChildren(new Option(prompt, ""), ...ids.map(id => new Option(id, id)));
      target.options[0].hidden = true;
      target.disabled = !ids.length;
      picker.value = "";
      submit.disabled = true;
      retry.hidden = !!data || !error;
      showError("codeTokenError", error);
    }
    async function refresh(notice = "") {
      if (saving) return state;
      const id = ++request;
      loading = true;
      try {
        const data = await api("code-token");
        if (id !== request) return state;
        const changed = displayedRevision !== undefined && displayedRevision !== data.revision;
        publish(data);
        if (dialog.open && (notice || changed || displayedRevision === undefined)) {
          render(data, notice || (changed ? "持有会话已变更，请重新选择。" : ""));
        }
      } catch (error) {
        if (id !== request) return state;
        if (error.status === 401) onUnauthorized();
        else {
          publish(null);
          if (dialog.open) render(null, "无法读取修改权归属，请重试。");
        }
      } finally {
        if (id === request) loading = false;
      }
      return state;
    }
    function open() {
      if (dialog.open) return;
      render(null);
      dialog.showModal();
      refresh();
    }
    dialog.addEventListener("cancel", e => { if (saving) e.preventDefault(); });
    close.addEventListener("click", () => dialog.close());
    byId("openCodeToken").addEventListener("click", open);
    retry.addEventListener("click", () => refresh());
    target.addEventListener("change", () => {
      submit.disabled = saving || !target.value;
      showError("codeTokenError");
    });
    byId("codeTokenForm").addEventListener("submit", async e => {
      e.preventDefault();
      if (saving || !state || !target.value || submit.disabled) return;
      const body = JSON.stringify({target: target.value, revision: state.revision});
      const id = ++request;
      loading = false;
      setSaving(true);
      showError("codeTokenError");
      try {
        const data = await api("code-token", {method: "POST", headers: {"Content-Type": "application/json"}, body});
        if (id !== request) return;
        publish(data);
        dialog.close();
        channel?.postMessage("refresh");
      } catch (error) {
        if (id !== request) return;
        if (error.status === 401) onUnauthorized();
        else {
          setSaving(false);
          render(null);
          await refresh(error.status === 409 ? "持有会话已变更，请重新选择。" : "请核对最新的持有会话，再决定是否重试。");
        }
      } finally {
        if (id === request) setSaving(false);
      }
    });
    function refreshVisible() {
      if (!document.hidden && !loading && !saving &&
          (dialog.open || byId("globalSettingsDialog").open || byId("businessCodeToken")?.getClientRects().length)) refresh();
    }
    channel?.addEventListener("message", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    // Other devices do not share a BroadcastChannel. Read only while a holder is on screen.
    window.setInterval(refreshVisible, 30_000);
    return {subscribe, open, refresh, reset() {
      request++;
      loading = false;
      if (dialog.open) dialog.close();
      publish(null);
      render(null);
      setSaving(false);
    }};
  }
};
