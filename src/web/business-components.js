export const stateNames = new Map(Object.entries({
  running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
  paused: "已暂停", interrupted: "已中断", failed: "失败", unknown: "状态未知",
}));

export const SESSION_ACTIVITY_TOP = 73;

function sessionsByName(sessions, topology) {
  const byName = new Map();
  for (const source of [topology?.sessions, Array.isArray(sessions) ? sessions : sessions?.sessions]) {
    for (const entry of source ?? []) {
      const id = typeof entry === "string" ? entry : entry?.id;
      if (typeof id !== "string" || !id) continue;
      const previous = byName.get(id);
      byName.set(id, typeof entry === "string" ? previous ?? {} : {...entry, state: entry.state || previous?.state});
    }
  }
  return [...byName].sort(([a], [b]) => {
    if (a === b) return 0;
    if (a === "main") return -1;
    if (b === "main") return 1;
    return a < b ? -1 : 1;
  });
}

const phases = {
  waiting: "等待办理", working: "办理中", awaitingResult: "等待应答",
  replyReady: "待回送", returning: "回送中", awaitingAck: "等待签收", closed: "已结束",
};

function requestPhase(row) {
  let key;
  if (row.acknowledged || row.state === "delivered" || row.state === "notification_unknown") key = "closed";
  else if (row.state === "notifying" && row.notificationQueueState === "running") key = "returning";
  else if (row.state === "notifying" && row.notificationCallId && row.notificationQueueState === null) key = "awaitingAck";
  else if (row.state === "notifying") key = "replyReady";
  else if (row.state === "ready" || row.hasResult || row.outcome) key = "replyReady";
  else if (row.state === "running" && row.workCallId && row.workQueueState === null) key = "awaitingResult";
  else key = row.state === "running" && row.workQueueState === "running" ? "working" : "waiting";
  return {key, label: phases[key]};
}

function recordedRequests(topology) {
  const records = [];
  for (const row of topology?.active ?? []) {
    if (!row?.id || !row.from || !row.to) continue;
    const phase = requestPhase(row);
    if (phase.key !== "closed") records.push({from: row.from, to: row.to, phase});
  }
  return records;
}

function requestDetail(requests) {
  const lines = requests.slice(0, 8).map(row => row.from + " → " + row.to + "，" + row.phase.label);
  if (requests.length > lines.length) lines.push("另有 " + (requests.length - lines.length) + " 笔委托");
  return lines.join("\n");
}

// All coordinates are in diagram space; node x and y are the top-left corner.
// Ports run left to right on horizontal sides and top to bottom on vertical sides.
export function businessComponents({sessions, topology, sources, recentCount} = {}) {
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
  function connectItem(id, parent, child, label) {
    const fork = parent.x + parent.width + 30;
    edge(id, parent, child, label, "right", "left", .5, .5,
      [[fork, parent.y + parent.height / 2], [fork, child.y + child.height / 2]]);
  }

  // A session can send and receive at once. Leave room on both sides of the
  // relay for the combined label, including beyond the last vertical lane.
  const left = 28, center = 420, right = 840;
  const firstSessionY = 178, sessionWidth = 236, sessionHeight = SESSION_ACTIVITY_TOP + 48, rowGap = sessionHeight + 20;
  const relayHeight = 96;
  const recordsWidth = 188, recordsHeight = 88;
  const queueY = firstSessionY + relayHeight + 44, queueHeight = 68;
  const peers = Math.max(0, registered.length - 1);
  const projectY = Math.max(firstSessionY + Math.max(0, peers - 1) * rowGap + sessionHeight + 78, queueY + queueHeight + 24);
  const date = value => value ? new Date(value).toLocaleString("zh-CN", {hour12:false}) : "";
  function coverage(snapshot) {
    const parts = [];
    if (snapshot.turnCount != null) parts.push(snapshot.turnCount + " 条归属对话");
    if (snapshot.firstSequence != null && snapshot.lastSequence != null) {
      parts.push("序号 " + snapshot.firstSequence + "–" + snapshot.lastSequence);
    }
    return parts.join("，");
  }
  const inputs = [
    ["mail", "channel:mail", "邮件", "待办", left, "统计已接入的来件和等待后续处理的邮件。"],
    ["weixin", "channel:weixin", "微信", "待回复", 270, "统计收到的微信消息和仍在办理或发送回复的消息。"],
  ].map(([key, id, title, unit, x, explanation]) => {
    const data = sources?.channels?.[key];
    const measure = key === "mail" ? " 封" : " 条";
    const summary = data?.ready ? "共 " + data.total + measure : data ? "数据暂不可用" : "正在读取";
    const detail = [explanation, data?.ready ? "累计 " + data.total + measure + "，" + unit + " " + data.pending + measure + "。" : "",
      data?.latestAt ? "最近收到：" + date(data.latestAt) : ""].filter(Boolean).join("\n");
    const channel = node(id, "channel", title, summary, x, 18, 184, 76, detail);
    if (data?.ready) {
      channel.sideMetric = data.pending + measure + unit;
      channel.needsAttention = data.pending > 0;
    }
    return channel;
  });
  const record = node("record", "records", "交办记录", recentCount == null ? "" :
    "最近 " + recentCount + " 笔委托", 760, 18, 194, recordsHeight,
    "同一笔委托按编号保存发起方、办理方、原请求、办理结果和签收状态。");
  const relay = node("delegation", "component", "会话交办",
    Array.isArray(topology?.active) ? (requests.length ? requests.length + " 笔委托未结束" : "当前无在办委托") : "协调会话之间的委托",
    center, firstSessionY, 192, relayHeight, requestDetail(requests) || "受理委托、派发请求，并把办理结果送回发起会话。");

  const queue = node("call-queue", "component", "调用队列", "按会话查看", center - (sessionWidth - relay.width) / 2,
    queueY, sessionWidth, queueHeight, "按会话列出当前调用和等待顺序。");
  edge("delegation-call-queue", relay, queue, "排入调用", "bottom", "top");

  const web = sources?.channels?.web;
  const conversation = node("conversation", "records", "对话", web?.ready ? web.total + " 条用户消息" : "网页消息与答复", left, projectY, recordsWidth, recordsHeight,
    "主对话保存网页消息和答复。相关消息可以关联到一个或多个项目。");
  const inventory = sources?.inventory;
  node("browser", "component", "浏览器", "标签页与收藏", left, projectY + recordsHeight + 158, 264, 134,
    "打开网页、切换标签页和播放媒体。");
  const reader = inventory?.zhihu && node("zhihu", "component", "知乎推荐", "推荐阅读流", left, projectY + recordsHeight + 48, recordsWidth, 76,
    "按主题阅读入选内容，查看命中理由和知乎原文。");
  const projects = inventory?.projects;
  const project = node("project", "project", "项目", Array.isArray(projects) ? "已登记 " + projects.length + " 项" : "登记待读取",
    center, projectY, 192, 76, "当前登记在 LoomProjects 名册里的项目。");

  // Keep a session in the same place as its work changes. Direction and activity
  // come from its own requests, so the left and right columns do not assign roles.
  for (const [index, [name, row]] of registered.entries()) {
    const {state, effort, fast, contextPercent} = row;
    const isLeft = index === 0;
    const peerIndex = index - 1;
    const y = isLeft ? firstSessionY : firstSessionY + peerIndex * rowGap;
    const own = requests.filter(row => row.from === name || row.to === name);
    const working = own.some(row => row.to === name && row.phase.key === "working");
    const status = working ? "办理中" : stateNames.get(state) ?? "";
    const session = node("session:" + name, "session", name === "main" ? "主会话" : name, status,
      isLeft ? left : right, y, sessionWidth, sessionHeight,
      requestDetail(own) || "可以发起委托、办理其他会话的请求，并接收应答。");
    session.state = working ? "running" : state;
    session.sessionId = name;
    if (reader && name === "zhihu") edge("zhihu-reader-session", reader, session, "筛选推荐", "right", "bottom");
    session.sessionInfo = {
      model: row.modelLabel || row.model || "—",
      effort: effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "—",
      fast: fast === true,
      context: Number.isFinite(contextPercent) && contextPercent >= 0 && contextPercent <= 100 ? Math.round(contextPercent) + "%" : "—",
    };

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
    const incomingLabel = live.join("、") || waiting || incoming.join("、");
    const tag = "session:" + name;

    if (isLeft) {
      edge(tag + ":out", session, relay, outgoing.join("、"), "right", "left", .27, .27);
      edge(tag + ":in", relay, session, incomingLabel, "left", "right", .77, .77, [], live.length > 0);
      // Both are structural links. Mail and Weixin are routed to main.
      if (name === "main") {
        inputs.forEach((input, i) => {
          const targetPort = .30 + i * .29;
          const y = 147 - i * 13;
          const route = [[input.x + input.width / 2, y], [session.x + session.width * targetPort, y]];
          edge(input.id + "-main", input, session, ["收件", "接收消息"][i], "bottom", "top", .5, targetPort, route);
        });
        edge("main-conversation", session, conversation, "留下网页问答", "bottom", "top", .44 * conversation.width / session.width, .44);
      }
    } else {
      // Separate the two directions into different routing lanes in the gap.
      const ratio = peerIndex / Math.max(1, peers);
      const relayIn = .27 + ratio * .22, relayOut = .77 - ratio * .22;
      const outwardX = queue.x + queue.width + 14 + ratio * 18;
      const inwardX = outwardX + 26;
      const dispatchPath = [[outwardX, relay.y + relay.height * relayIn], [outwardX, y + sessionHeight * .27]];
      const responsePath = [[inwardX, y + sessionHeight * .77], [inwardX, relay.y + relay.height * relayOut]];
      edge(tag + ":in", relay, session, incomingLabel, "right", "left", relayIn, .27, dispatchPath, live.length > 0);
      edge(tag + ":out", session, relay, outgoing.join("、"), "left", "right", .77, relayOut, responsePath);
    }
  }
  edge("delegation-record", relay, record, "登记办理经过", "top", "bottom", .85, .5,
    [[relay.x + relay.width * .85, 150], [record.x + record.width / 2, 150]]);
  edge("conversation-project", conversation, project, "消息可归入", "right", "left");
  const instancesX = right + 270;
  const documentsX = right + 320;
  const sessionNodes = new Map(nodes.filter(n => n.kind === "session").map(n => [n.sessionId, n]));
  let projectRowY = projectY;
  for (const entry of projects ?? []) {
    const {id, name, materialCount, materialNames = [], snapshot} = entry;
    const summary = materialCount == null ? "资料待读取" : materialCount + " 份资料";
    const info = [name, summary];
    if (entry.messageCount != null) info.push(entry.messageCount + " 条归属消息");
    const instance = node("project:" + id, "project", name, summary, right, projectRowY, 215, 76, info.join("\n"));
    const branchX = project.x + project.width + 54;
    edge("project-item:" + id, project, instance, "", "right", "left", .5, .5,
      [[branchX, project.y + project.height / 2], [branchX, projectRowY + instance.height / 2]]);
    for (const sessionId of entry.sessionIds ?? []) {
      if (sessionNodes.has(sessionId)) edge("project-link:" + JSON.stringify([id, sessionId]),
        instance, sessionNodes.get(sessionId), "关联会话", "top", "right");
    }

    let childY = projectRowY;
    if (entry.artifactCount != null) {
      const artifacts = node("artifacts:"+id,"document",name+"的制品",entry.artifactCount+" 件制品",
        documentsX,childY,215,76,"打开这个项目已交付的制品。");
      artifacts.artifactProjectId = id;
      connectItem("project-artifacts:"+id,instance,artifacts,"交付");
      childY += 100;
    }
    if (materialCount > 0) {
      const material = node("material:" + id, "document", name + "的资料", summary,
        documentsX, childY, 215, 76, [name + "收录 " + summary, ...materialNames].join("\n"));
      connectItem("project-material:" + id, instance, material, "收录");
      childY += 100;
    }
    if (snapshot) {
      const generatedAt = date(snapshot.generatedAt);
      const detail = [name, generatedAt, coverage(snapshot)].filter(Boolean).join("，");
      const saved = node("snapshot:" + id, "document", name + "的快照", generatedAt,
        documentsX, childY, 215, 76, detail);
      saved.snapshotProjectId = id;
      saved.snapshotAt = snapshot.generatedAt;
      connectItem("project-snapshot:" + id, instance, saved, "最新快照");
      childY += 100;
    }
    projectRowY = Math.max(projectRowY + 100, childY);
  }

  if (inventory) {
    const services = inventory.programs ?? [], tasks = inventory.schedules;
    const state = phase => ({ready:"已就绪", failed:"启动失败", disabled:"已停用", starting:"启动中", unavailable:"入口不可用"})[phase] || "状态待确认";
    const catalog = node("programs", "component", "业务程序", services.length + " 项已接入", instancesX, 18, 215, 76,
      services.map(p => p.name + "，" + state(p.phase) + "\n" + p.description).join("\n\n"));
    const schedules = node("schedules", "component", "定时任务", Array.isArray(tasks) ? tasks.filter(t => t.enabled).length +
      " 项已启用" : "名册暂不可用", instancesX, 178, 215, 76, tasks?.length ?
        tasks.map(t => t.id + "，" + (t.enabled ? "已启用" : "已停用")).join("\n") :
        Array.isArray(tasks) ? "当前没有已配置的定时任务。" : "暂时无法读取定时任务名册。");
    edge("schedule-programs", schedules, catalog, "可定时运行", "top", "bottom");
    services.forEach((p, i) => {
      const n = node("program:" + p.id, "component", p.name, state(p.phase), instancesX + 315, 18 + i*104, 228, 76, p.description);
      if (p.id === "joke" && p.action === "joke") n.jokeReady = p.phase === "ready";
      connectItem("program-item:" + p.id, catalog, n, "");
    });
    (tasks || []).forEach((task, i) => {
      const n = node("schedule:" + task.id, "component", task.id, task.enabled ? "已启用" : "已停用",
        instancesX + 315, 158 + services.length*104 + i*104, 210, 76, "业务处理程序：" + task.handler);
      connectItem("schedule-item:" + task.id, schedules, n, "排期");
    });
  }
  return {nodes, edges, exampleLayer: {
    source: "browser", title: "示例层", nodeTitle: "示例节点", relation: "跨层示例",
  }};
}
