// Directions always describe the recorded handoff, even when these sessions have
// the opposite roles in today's topology. Receipt status does not imply another trip.
export function describeHandoff(event) {
  if (!event?.from || !event.to) return null;
  const sender = "session:" + event.from, worker = "session:" + event.to;
  switch (event.kind) {
    case "submitted": return { label: "提交委托", source: sender, target: "delegation" };
    case "workStarted": return { label: "派发办理", source: "delegation", target: worker };
    case "result":
      if (event.outcome === "failed") return { label: "登记办理失败", node: "delegation" };
      if (event.outcome === "interrupted") return { label: "登记办理中断", node: "delegation" };
      return { label: "交回办理结果", source: worker, target: "delegation" };
    case "returnStarted": return { label: "回送给发起方", source: "delegation", target: sender };
    case "acknowledged": return { label: "发起方已签收", node: sender };
    case "deliveryUnknown": return { label: "送达未确认", node: "record" };
    default: return null;
  }
}

function validEvent(event) {
  return typeof event?.key === "string" && event.key.length > 0 &&
    typeof event.requestId === "string" && event.requestId.length > 0 && !!describeHandoff(event);
}

// update receives a successful feed page. The server orders its delta and each
// request's recorded stages; some stages have no preserved timestamp.
export function createBusinessPlayback({ canvas, onChange }) {
  let history = [], live = [], replayQueue = [], current = null, mode = "idle";
  let initialized = false, disposed = false, generation = 0, mapped = false;
  const seen = new Set();
  function remember(key) {
    seen.add(key);
    if (seen.size > 4096) seen.delete(seen.values().next().value);
  }

  function publish() {
    onChange?.({ history, current, mode, mapped, requestId: current?.requestId ?? null,
      pending: live.length + replayQueue.length });
  }
  function cancel() {
    generation++;
    replayQueue = [];
    current = null;
    mode = "idle";
    mapped = false;
    canvas.clearPlayback();
  }
  function advance() {
    if (disposed || current) return;
    if (mode === "replay" && !replayQueue.length) {
      canvas.clearPlayback();
      mode = "idle";
    }
    if (replayQueue.length) { mode = "replay"; current = replayQueue.shift(); }
    else if (live.length) { mode = "live"; current = live.shift(); }
    else { mode = "idle"; mapped = false; publish(); return; }
    const token = generation;
    mapped = canvas.canPlayHandoff(current);
    const flight = canvas.playHandoff(current, { mode });
    publish();
    Promise.resolve(flight).then(() => {
      if (disposed || generation !== token) return;
      current = null;
      advance();
    });
  }
  function update(page) {
    if (disposed || !Array.isArray(page?.recent) || !Array.isArray(page.events)) return;
    history = page.recent;
    // First response is always a baseline, including servers returning a delta
    // with it. On later pages intake delta FIRST because recent may include it.
    const additions = [];
    for (const event of page.events) {
      if (!validEvent(event) || seen.has(event.key)) continue;
      remember(event.key);
      // A reconciliation sweep can revisit records older than this visit.
      // Keep their stages available for replay without announcing a new event.
      if (initialized && !page.reconciled) additions.push(event);
    }
    // A recent snapshot can already contain events from a later cursor page.
    // Only the initial baseline may suppress delta keys.
    if (!initialized) for (const row of history) {
      if (Array.isArray(row?.events)) for (const event of row.events) {
        if (validEvent(event)) remember(event.key);
      }
    }
    initialized = true;
    live.push(...additions);
    if (current) publish(); else advance();
  }
  function replay(requestId) {
    if (disposed) return false;
    const row = history.find(item => item.id === requestId);
    const keys = new Set();
    const steps = (row?.events || []).filter(event => {
      if (!validEvent(event) || event.requestId !== requestId || keys.has(event.key)) return false;
      keys.add(event.key);
      return true;
    });
    if (!steps.length) return false;
    cancel();
    canvas.focusHandoff(row);
    replayQueue = steps;
    advance();
    return true;
  }
  function stop() { if (!disposed) { cancel(); live = []; publish(); } }
  function reset() {
    if (disposed) return;
    initialized = false;
    history = [];
    seen.clear();
    stop();
  }
  function destroy() {
    if (!disposed) { disposed = true; cancel(); live = []; history = []; seen.clear(); }
  }
  return { update, replay, stop, reset, destroy };
}
