"use strict";

// The canvas follows the server. A selection stays local until the settings form is saved.
window.LoomCodeToken = {
  create({api, onUnauthorized, open}) {
    const dialog = document.getElementById("globalSettingsDialog");
    const target = document.getElementById("codeTokenTarget");
    const picker = target.closest("loom-select");
    const listeners = new Set();
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("loom-code-token") : null;
    let state = null, baseline = null, request = 0, saving = false, loading = false;

    function publish(next) {
      state = next;
      for (const listener of listeners) listener(next);
    }
    function subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    }
    function render(data, placeholder = "暂不可用") {
      baseline = data;
      picker.show(false);
      const options = data ? data.eligibleSessionIds.map(id => new Option(id, id)) : [new Option(placeholder, "")];
      if (data && !data.eligibleSessionIds.includes(data.holder)) {
        const current = new Option(data.holder, data.holder);
        current.disabled = true;
        options.unshift(current);
      }
      target.replaceChildren(...options);
      target.disabled = !data;
      picker.value = data?.holder ?? "";
    }
    function changed() {
      return baseline && target.value && target.value !== baseline.holder;
    }
    async function refresh() {
      if (saving) return;
      const id = ++request;
      loading = true;
      try {
        const data = await api("code-token");
        if (id !== request) return;
        publish(data);
        // Retain the revision the user actually edited, even after another window saves.
        if (dialog.open && !changed() && (!baseline || baseline.revision !== data.revision ||
            JSON.stringify(baseline.eligibleSessionIds) !== JSON.stringify(data.eligibleSessionIds))) render(data);
      } catch (error) {
        if (id !== request) return;
        if (error.status === 401) onUnauthorized();
        else {
          publish(null);
          if (dialog.open && !changed()) render(null);
        }
      } finally {
        if (id === request) loading = false;
      }
    }
    function edit(expand) {
      render(state, "读取中…");
      if (expand && state) picker.show(true);
      refresh();
    }
    async function save() {
      if (!changed()) return;
      const body = JSON.stringify({target: target.value, revision: baseline.revision});
      const id = ++request;
      loading = false;
      saving = true;
      try {
        const data = await api("code-token", {method: "POST", headers: {"Content-Type": "application/json"}, body});
        if (id !== request) return;
        publish(data);
        render(data);
        channel?.postMessage("refresh");
      } catch (error) {
        if (id !== request || error.status === 401) throw error;
        saving = false;
        render(null, "读取中…");
        await refresh();
        throw new Error(error.status === 409 ? "持有会话已变更，请重新选择。" : "保存代码修改权失败，请核对当前会话后重试。");
      } finally {
        if (id === request) saving = false;
      }
    }
    function refreshVisible() {
      if (!document.hidden && !loading && !saving && (listeners.size || dialog.open)) refresh();
    }
    channel?.addEventListener("message", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    window.addEventListener("focus", refreshVisible);
    window.setInterval(refreshVisible, 30_000);
    return {subscribe, open, refresh, edit, save, reset() {
      request++;
      loading = saving = false;
      publish(null);
      render(null);
    }};
  }
};
