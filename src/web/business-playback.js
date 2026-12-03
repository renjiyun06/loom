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

// The first page and recovery sweeps may include older stages. Animate only
// deltas observed since this visit, in their recorded order.
export function createBusinessPlayback({canvas}) {
  const seen = new Set();
  const queue = [];
  let initialized = false, playing = false, generation = 0;

  function remember(event) {
    if (!validEvent(event) || seen.has(event.key)) return false;
    seen.add(event.key);
    if (seen.size > 4096) seen.delete(seen.values().next().value);
    return true;
  }

  async function advance() {
    if (playing) return;
    const token = generation;
    playing = true;
    try {
      while (generation === token && queue.length) await canvas.playHandoff(queue.shift());
    } finally {
      if (generation === token) playing = false;
    }
  }

  function update(page) {
    if (!Array.isArray(page?.events) || !Array.isArray(page.recent)) return;
    if (!initialized) {
      for (const entry of page.recent) for (const event of entry.events ?? []) remember(event);
    }
    for (const event of page.events) {
      if (remember(event) && initialized && !page.reconciled) queue.push(event);
    }
    initialized = true;
    if (queue.length) advance();
  }

  function reset() {
    generation++;
    initialized = playing = false;
    queue.length = 0;
    seen.clear();
    canvas.clearPlayback();
  }
  return {update, reset};
}
