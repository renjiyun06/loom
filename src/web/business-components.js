export const stateNames = new Map(Object.entries({
  running: "运行中", queued: "排队中", idle: "空闲", unbound: "未绑定",
  paused: "已暂停", interrupted: "已中断", failed: "失败", unknown: "状态未知",
}));

export const SESSION_ACTIVITY_TOP = 73;
export const WORKER_METRICS_HEIGHT = 22;
export const WORLD_VECTOR_NAME = "text-embedding-3-small";
export const CARD_TAB_ROW_HEIGHT = 38;

const standalonePrograms = new Set(["session-browser", "joke", "material-index", "mobius-reader"]);
export function decisionCost(value) {
  if (!value) return "—";
  const amount = value.cost > 0 && value.cost < .000001 ? "<$0.000001" :
    "$" + value.cost.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:6});
  return amount + (value.unpriced ? "*" : "");
}
export function decisionTime(value) {
  if (!value?.calls) return "—";
  const ms = value.elapsedMs / value.calls;
  return ms < 1000 ? Math.round(ms) + " ms" : (ms/1000).toFixed(2) + " s";
}
const programStates = {ready:"已就绪", failed:"启动失败", disabled:"已停用", starting:"启动中", unavailable:"入口不可用"};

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
  const allSessions = new Map(sessionsByName(sessions, topology));
  const groups = sources?.worldText?.groups ?? [];
  const poolIds = new Set(groups.flatMap(g => g.workers.map(w => w.id)));
  // Scaled-down workers keep their conversation history in the registry. Only
  // the pool can say which ones are available or still finishing a job.
  const registered = [...allSessions].filter(([name]) => !poolIds.has(name) && !/^wm-(luna|terra|sol)-\d{2}$/.test(name));
  const requests = recordedRequests(topology);
  const nodes = [];
  const edges = [];
  const node = (id, kind, title, subtitle, x, y, width, height, detail) => {
    const item = {id, kind, title, subtitle, x, y, width, height, detail};
    nodes.push(item);
    return item;
  };
  function edge(id, source, target, label, fromSide, toSide, fromPort = .5, toPort = .5, via = [], active = false) {
    const link = {id, source: source.id, target: target.id, label, fromSide, toSide, fromPort, toPort, via, active};
    edges.push(link);
    return link;
  }
  function connectItem(id, parent, child, label, branchOffset = 30) {
    edge(id, parent, child, label, "right", "left").branchOffset = branchOffset;
  }

  // A session can send and receive at once. Leave room on both sides of the
  // relay for the combined label, including beyond the last vertical lane.
  const left = 28, center = 420, right = 840;
  const firstSessionY = 178, sessionWidth = 236, sessionHeight = SESSION_ACTIVITY_TOP + CARD_TAB_ROW_HEIGHT + 10, rowGap = sessionHeight + 20;
  const relayHeight = 96;
  const recordsWidth = 188, recordsHeight = 88;
  const queueY = firstSessionY + relayHeight + 44, queueHeight = 68;
  const peers = Math.max(0, registered.length - 1);
  const projectY = Math.max(firstSessionY + Math.max(0, peers - 1) * rowGap + sessionHeight + 78, queueY + queueHeight + 24);
  const date = value => value ? new Date(value).toLocaleString("zh-CN", {hour12:false}) : "";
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
  node("global-reminders", "component", "全局提醒", "各会话共用", 518, 18, 192, 76,
    "维护各业务调用都会收到的简短提醒。");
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
  const projects = inventory?.projects;
  const project = node("project", "project", "项目", Array.isArray(projects) ? "已登记 " + projects.length + " 项" : "登记待读取",
    center, projectY, 192, 76, "当前登记在 LoomProjects 名册里的项目。");

  const instancesX = right + 270;
  const poolSlots = new Map();
  // A cached inventory may still include Jev from before it became a separate component.
  const services = (inventory?.programs ?? []).filter(p => p.id !== "jev")
    .map(p => ({...p, status: programStates[p.phase] || "状态待确认"}));
  const standalone = services.filter(p => standalonePrograms.has(p.id));
  const tasks = inventory?.schedules;
  const poolY = Math.max(366, 178 + (standalone.length + (tasks?.length ?? 0)) * 104);
  const monitor = sources?.worldText && node("world-monitor", "component", "World Monitor",
    "新闻判断、生成与检索", instancesX, poolY, 205, 76,
    "调用语义决策判断新闻类别、风险和报道倾向，通过模型调用生成文本和检索向量。");
  const usage = sources?.decisions;
  if (usage) {
    const card = node("decisions", "component", "语义决策", "用量暂不可用", instancesX,
      monitor ? monitor.y + monitor.height + 70 : poolY, 454, 76, "用 Jev 对材料进行分类、判断或评分，按来源统计用量、费用和耗时。");
    card.decisions = usage;
    card.statusTag = usage.model?.replace(/^typesafe\/jev-/, "Jev ");
    if (usage.today) {
      card.callMetrics = [["今日调用",usage.today.calls],["今日判断",usage.today.judgments],
        ["今日费用",decisionCost(usage.today)],["本月费用",decisionCost(usage.month)],["平均耗时",decisionTime(usage.today)]];
      card.subtitle = card.callMetrics.map(pair => pair.join(" ")).join(" · ");
    }
    if (monitor) edge("world-monitor-decisions", monitor, card, "新闻判断", "bottom", "top", .5, monitor.width / (2 * card.width));
  }
  if (monitor) {
    const embedding = sources.worldText.embeddings;
    const measured = groups.length > 0 && groups.every(g => Number.isFinite(g.calls));
    const calls = measured ? groups.reduce((sum,g) => sum+g.calls, embedding?.calls ?? 0) : null;
    const running = groups.reduce((sum,g) => sum+g.running, embedding?.running ?? 0);
    const dispatcher = node("world-text", "component", "模型调用", calls === null ? "调用统计待读取" : calls + " 次调用 · " + running + " 在办",
      instancesX + 316, poolY, 230, 76, "查看调用量、平均耗时和输出量，调整文字会话并发数。");
    if (calls !== null) dispatcher.callMetrics = [["调用", calls], ["在办", running]];
    dispatcher.poolGroups = groups;
    dispatcher.embeddings = embedding;
    if (running > 0) dispatcher.state = "running";
    edge("world-text-submit", monitor, dispatcher, "提交任务", "right", "left", .25, .25);
    edge("world-text-result", dispatcher, monitor, "取回结果", "left", "right", .78, .78);
    let rowY = poolY;
    const workerGap = rowGap + WORKER_METRICS_HEIGHT;
    groups.forEach((group, index) => {
      const name = group.id.charAt(0).toUpperCase() + group.id.slice(1);
      const tier = node("world-text:" + group.id, "component", name + " Medium",
        group.desired + " 个会话 · " + group.running + " 在办 · " + group.queued + " 排队",
        instancesX + 670, rowY, 235, 76, group.model);
      tier.callMetrics = [["会话", group.desired], ["在办", group.running], ["排队", group.queued]];
      if (group.running > 0) tier.state = "running";
      edge("world-text-route:" + group.id, dispatcher, tier, name, "right", "left",
        (index + 1) / (groups.length + 1), .5, [], group.running > 0);
      for (const [i, worker] of group.workers.entries()) {
        const active = worker.state === "running" || worker.state === "draining";
        poolSlots.set(worker.id, {x:instancesX + 1030, y:rowY + i * workerGap, tier, worker, active, draining:worker.state === "draining"});
        registered.push([worker.id, {model:group.model, effort:"medium", ...allSessions.get(worker.id), state:worker.state}]);
      }
      rowY += workerGap * Math.max(1, group.workers.length);
    });
    const vector = node("world-embeddings", "component", WORLD_VECTOR_NAME,
      embedding ? embedding.calls + " 次调用 · " + embedding.running + "/" + embedding.capacity + " 在办" : "统计待读取",
      instancesX + 670, rowY, 265, 76, "历史入库和语义搜索共用的向量服务。");
    if (embedding) vector.callMetrics = [["调用", embedding.calls], ["在办", embedding.running + "/" + embedding.capacity]];
    if (embedding?.running) vector.state = "running";
    edge("world-embeddings-route", dispatcher, vector, "向量", "right", "left", .94, .5, [], !!embedding?.running);
  }
  // Keep a session in the same place as its work changes. Direction and activity
  // come from its own requests, so the left and right columns do not assign roles.
  for (const [index, [name, row]] of registered.entries()) {
    const pool = poolSlots.get(name);
    const {state, effort, fast, contextPercent} = row;
    const isLeft = index === 0;
    const peerIndex = index - 1;
    const y = isLeft ? firstSessionY : firstSessionY + peerIndex * rowGap;
    const own = requests.filter(row => row.from === name || row.to === name);
    const working = pool?.active || own.some(row => row.to === name && row.phase.key === "working");
    const status = pool?.draining ? "完成后退场" : working ? "办理中" : stateNames.get(state) ?? "";
    const session = node("session:" + name, "session", name, status,
      pool?.x ?? (isLeft ? left : right), pool?.y ?? y, pool ? 270 : sessionWidth, pool ? sessionHeight + WORKER_METRICS_HEIGHT : sessionHeight,
      requestDetail(own) || "可以发起委托、办理其他会话的请求，并接收应答。");
    session.state = working ? "running" : state;
    session.sessionId = name;
    session.sessionInfo = {
      model: row.modelLabel || row.model || "—",
      effort: effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "—",
      fast: fast === true,
      context: Number.isFinite(contextPercent) && contextPercent >= 0 && contextPercent <= 100 ? Math.round(contextPercent) + "%" : "—",
    };

    if (pool) {
      const active = pool.active;
      session.poolState = state;
      const {calls, succeeded, failed, interrupted} = pool.worker;
      if ([calls, succeeded, failed].every(Number.isFinite)) {
        session.callMetrics = [["调用", calls], ["成功", succeeded], ["失败", failed], ["中断", interrupted ?? "—"]];
        session.callSummary = session.callMetrics.map(pair => pair.join(" ")).join(" · ");
      } else session.callSummary = "调用统计待读取";
      session.detail = requestDetail(own) || "接收本组任务，完成后向调度组件交回结果。";
      edge("world-text-worker:" + name, pool.tier, session, pool.draining ? "完成后退场" : active ? "办理中" : "", "right", "left", .5, .5, [], active);
      if (!own.length) continue;
    }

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
  const sessionNodes = new Map(nodes.filter(n => n.kind === "session").map(n => [n.sessionId, n]));
  let projectRowY = projectY;
  for (const entry of projects ?? []) {
    const {id, name, materialCount} = entry;
    const summary = materialCount == null ? "资料待读取" : materialCount + " 份资料";
    const info = [name, summary];
    if (entry.messageCount != null) info.push(entry.messageCount + " 条归属消息");
    const instance = node("project:" + id, "project", name, summary, right, projectRowY, 215, 76, info.join("\n"));
    instance.project = entry;
    connectItem("project-item:" + id, project, instance, "", 54);
    for (const sessionId of entry.sessionIds ?? []) {
      if (sessionNodes.has(sessionId)) edge("project-link:" + JSON.stringify([id, sessionId]),
        instance, sessionNodes.get(sessionId), "关联会话", "top", "right");
    }

    projectRowY += 100;
  }

  if (inventory) {
    const catalog = node("programs", "component", "业务程序", services.length + " 项已接入", instancesX, 18, 215, 76,
      "展开查看已接入的业务程序。");
    catalog.programs = services;
    const schedules = node("schedules", "component", "定时任务", Array.isArray(tasks) ? tasks.filter(t => t.enabled).length +
      " 项已启用" : "名册暂不可用", instancesX, 178, 215, 76, tasks?.length ?
        tasks.map(t => t.id + "，" + (t.enabled ? "已启用" : "已停用")).join("\n") :
        Array.isArray(tasks) ? "当前没有已配置的定时任务。" : "暂时无法读取定时任务名册。");
    edge("schedule-programs", schedules, catalog, "可定时运行", "top", "bottom");
    standalone.forEach((p, i) => {
      const n = node("program:" + p.id, "component", p.name, p.status, instancesX + 315, 18 + i*104, 228, 76, p.description);
      if (p.id === "mobius-reader") {
        n.subtitle = "只读 · " + p.status;
      }
      if (p.id === "joke" && p.action === "joke") n.jokeReady = p.phase === "ready";
      if (p.id === "session-browser") n.sessionBrowserRegistry = true;
      if (p.id === "material-index") {
        n.materialProjects = (projects ?? []).map(project => [project.id, project.name]);
        if (sources.indexActivity?.running > 0) {
          n.state = "running";
          n.subtitle = sources.indexActivity.running + " 个任务正在收录";
        }
      }
      connectItem("program-item:" + p.id, catalog, n, "");
    });
    (tasks || []).forEach((task, i) => {
      const n = node("schedule:" + task.id, "component", task.id, task.enabled ? "已启用" : "已停用",
        instancesX + 315, 158 + standalone.length*104 + i*104, 210, 76, "业务处理程序：" + task.handler);
      connectItem("schedule-item:" + task.id, schedules, n, "排期");
    });
  }
  return {nodes, edges, exampleLayer: {
    source: "conversation", title: "示例层", nodeTitle: "示例节点", relation: "跨层示例",
  }};
}
