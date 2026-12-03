const stateNames = new Map(Object.entries({
  running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
  paused: "已暂停", interrupted: "已中断", failed: "失败", unknown: "状态未知",
}));

function sessionsByName(sessions, topology) {
  const byName = new Map();
  for (const source of [topology?.sessions, Array.isArray(sessions) ? sessions : sessions?.sessions]) {
    for (const entry of source ?? []) {
      const id = typeof entry === "string" ? entry : entry?.id;
      if (typeof id !== "string" || !id) continue;
      byName.set(id, entry?.state || byName.get(id) || null);
    }
  }
  return [...byName].sort(([a], [b]) => {
    if (a === b) return 0;
    if (a === "main") return -1;
    if (b === "main") return 1;
    return a < b ? -1 : 1;
  });
}

function recordedRequests(topology) {
  const records = [];
  for (const row of topology?.active ?? []) {
    if (!row?.id || !row.from || !row.to) continue;
    const phase = globalThis.LoomSessionRequestsGraph.phase(row);
    if (phase.key !== "closed") records.push({from: row.from, to: row.to, phase});
  }
  return records;
}

function requestDetail(requests) {
  const lines = requests.slice(0, 8).map(row => row.from + " → " + row.to + " · " + row.phase.label);
  if (requests.length > lines.length) lines.push("另有 " + (requests.length - lines.length) + " 笔委托");
  return lines.join("\n");
}

// All coordinates are in diagram space; node x and y are the top-left corner.
// Ports run left to right on horizontal sides and top to bottom on vertical sides.
export function businessComponents({sessions, topology} = {}) {
  const registered = sessionsByName(sessions, topology);
  const requests = recordedRequests(topology);
  const nodes = [];
  const edges = [];
  const node = (id, kind, title, subtitle, x, y, width, height, detail) => {
    const item = {id, kind, title, subtitle, x, y, width, height, detail};
    nodes.push(item);
    return item;
  };
  function edge(id, source, target, label, fromSide, toSide, fromPort = .5, toPort = .5, via = [], active = false) {
    edges.push({id, source: source.id, target: target.id, label, fromSide, toSide, fromPort, toPort, via, active});
  }

  const left = 28, center = 364, right = 708;
  const firstSessionY = 178, sessionWidth = 188, sessionHeight = 76, rowGap = 116;
  const peers = Math.max(0, registered.length - 1);
  const projectY = firstSessionY + Math.max(0, peers - 1) * rowGap + 174;
  const channel = node("channel", "channel", "消息入口", "网页主对话 · 邮件 · 微信", left, 18, 232, 76,
    "网页、邮件和微信的消息通过各自的业务程序交给主会话办理。");
  const record = node("record", "records", "交办记录", "委托事项、应答与签收", right - 46, 18, 234, 76,
    "同一笔委托按编号保存发起方、办理方、原请求、办理结果和签收状态。");
  const relay = node("delegation", "component", "会话交办",
    Array.isArray(topology?.active) ? (requests.length ? requests.length + " 笔委托未结束" : "当前无在办委托") : "协调会话之间的委托",
    center, firstSessionY, 192, sessionHeight, requestDetail(requests) || "受理委托、派发请求，并把办理结果送回发起会话。");

  const conversation = node("conversation", "records", "对话", "网页消息与答复", left, projectY, sessionWidth, 76,
    "主对话保存网页消息和答复。相关消息可以关联到一个或多个项目。");
  const project = node("project", "project", "项目", "归集相关工作", center, projectY, 192, 76,
    "项目可关联命名会话，收录对话、附件和直接登记的资料。");
  const material = node("material", "document", "项目资料", "文件与附件", right, projectY, sessionWidth, 76,
    "项目可收录直接登记的文件，以及已归入这个项目的对话附件。");
  const snapshot = node("snapshot", "document", "项目快照", "进展、决定与待办", center, projectY + 146, 192, 76,
    "生成快照时按项目读取主对话记录，整理进展、决定和待办，并保存最新版本。");

  // Keep a session in the same place as its work changes. Direction and activity
  // come from its own requests, so the left and right columns do not assign roles.
  for (const [index, [name, state]] of registered.entries()) {
    const isLeft = index === 0;
    const peerIndex = index - 1;
    const y = isLeft ? firstSessionY : firstSessionY + peerIndex * rowGap;
    const own = requests.filter(row => row.from === name || row.to === name);
    const role = name === "main" ? "主会话" : "命名会话";
    const status = stateNames.get(state);
    const session = node("session:" + name, "session", name, status ? role + " · " + status : role,
      isLeft ? left : right, y, sessionWidth, sessionHeight,
      requestDetail(own) || "可以发起委托、办理其他会话的请求，并接收应答。");

    const sent = own.filter(row => row.from === name);
    const received = own.filter(row => row.to === name);
    const canSend = sent.length > 0 || (!received.length && isLeft);
    const canReceive = received.length > 0 || (!sent.length && !isLeft);
    const incoming = [], outgoing = [];
    if (canSend) {
      outgoing.push("提交委托");
      incoming.push("送回应答");
    }
    if (canReceive) {
      outgoing.push("交回成果");
      incoming.push("派发委托");
    }
    const sentPhases = new Map(sent.map(row => [row.phase.key, row.phase.label]));
    const receivedPhases = new Map(received.map(row => [row.phase.key, row.phase.label]));
    const live = [receivedPhases.get("working"), sentPhases.get("returning")].filter(Boolean);
    const waiting = receivedPhases.get("waiting") || receivedPhases.get("awaitingResult") ||
      sentPhases.get("replyReady") || sentPhases.get("awaitingAck");
    const incomingLabel = live.join(" · ") || waiting || incoming.join(" · ");
    const tag = "session:" + name;

    if (isLeft) {
      edge(tag + ":out", session, relay, outgoing.join(" · "), "right", "left", .27, .27);
      edge(tag + ":in", relay, session, incomingLabel, "left", "right", .77, .77, [], live.length > 0);
      // Both are structural links. Only main handles these three user channels.
      if (name === "main") {
        edge("channel-main", channel, session, "受理消息", "bottom", "top", sessionWidth / (2 * channel.width));
        edge("main-conversation", session, conversation, "留下网页问答", "bottom", "top", .44, .44);
      }
      const projectPort = .24, sessionPort = .82, trackY = projectY - 52;
      edge("project-session", project, session, "可关联会话", "top", "bottom", projectPort, sessionPort,
        [[project.x + project.width * projectPort, trackY], [session.x + session.width * sessionPort, trackY]]);
    } else {
      // Separate the two directions into different routing lanes in the gap.
      const ratio = peerIndex / Math.max(1, peers);
      const relayIn = .27 + ratio * .22, relayOut = .77 - ratio * .22;
      const outwardX = relay.x + relay.width + 30 + ratio * 44;
      const inwardX = relay.x + relay.width + 86 + ratio * 32;
      const dispatchPath = peerIndex ? [[outwardX, relay.y + relay.height * relayIn], [outwardX, y + sessionHeight * .27]] : [];
      const responsePath = peerIndex ? [[inwardX, y + sessionHeight * .77], [inwardX, relay.y + relay.height * relayOut]] : [];
      edge(tag + ":in", relay, session, incomingLabel, "right", "left", relayIn, .27, dispatchPath, live.length > 0);
      edge(tag + ":out", session, relay, outgoing.join(" · "), "left", "right", .77, relayOut, responsePath);
    }
  }
  const relayCenter = relay.x + relay.width / 2;
  edge("delegation-record", relay, record, "登记办理经过", "top", "left", .5, .5, [[relayCenter, record.y + record.height / 2]]);
  edge("conversation-project", conversation, project, "消息可归入", "right", "left");
  edge("project-material", project, material, "收录", "right", "left");
  edge("project-snapshot", project, snapshot, "保留最新一份", "bottom", "top");
  edge("conversation-snapshot", conversation, snapshot, "按项目对话整理成", "bottom", "left", .44, .5,
    [[conversation.x + conversation.width * .44, snapshot.y + snapshot.height / 2]]);
  return {nodes, edges};
}
