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
export function businessComponents({sessions, topology, sources, recentCount, expandPrograms = false} = {}) {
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
    ["web", "channel", "网页主对话", "未答", left, "统计用户发来的消息；未答表示尚无已保存的回复。"],
    ["mail", "channel:mail", "邮件", "待办", 270, "统计已接入的来件和等待后续处理的邮件。"],
    ["weixin", "channel:weixin", "微信", "待回复", 510, "统计收到的微信消息和仍在办理或发送回复的消息。"],
  ].map(([key, id, title, unit, x, explanation]) => {
    const data = sources?.channels?.[key];
    const measure = key === "mail" ? " 封" : " 条";
    const summary = data?.ready ? data.total + measure + " · " + data.pending + measure + unit : data ? "数据暂不可用" : "正在读取";
    const detail = [explanation, data?.ready ? "累计 " + data.total + measure + "，" + unit + " " + data.pending + measure + "。" : "",
      data?.latestAt ? "最近收到：" + date(data.latestAt) : ""].filter(Boolean).join("\n");
    return node(id, "channel", title, summary, x, 18, 184, 76, detail);
  });
  const record = node("record", "records", "交办记录", recentCount == null ? "可回看已保存的委托" :
    "最近 " + recentCount + " 笔委托", 760, 18, 194, 76,
    "同一笔委托按编号保存发起方、办理方、原请求、办理结果和签收状态。");
  const relay = node("delegation", "component", "会话交办",
    Array.isArray(topology?.active) ? (requests.length ? requests.length + " 笔委托未结束" : "当前无在办委托") : "协调会话之间的委托",
    center, firstSessionY, 192, sessionHeight, requestDetail(requests) || "受理委托、派发请求，并把办理结果送回发起会话。");

  const web = sources?.channels?.web;
  const conversation = node("conversation", "records", "对话", web?.ready ? web.total + " 条用户消息" : "网页消息与答复", left, projectY, sessionWidth, 76,
    "主对话保存网页消息和答复。相关消息可以关联到一个或多个项目。");
  const inventory = sources?.inventory;
  const archives = sources?.archives;
  const registeredProjects = new Map((inventory?.projects ?? []).map(p => [p.id, p]));
  const archiveProjects = new Map((archives?.projects ?? []).map(p => [p.id, p]));
  const projectIds = [...new Set([...registeredProjects.keys(), ...archiveProjects.keys()])].sort();
  const projectName = id => registeredProjects.get(id)?.name || archiveProjects.get(id)?.snapshot?.projectName || id;
  const registeredKnown = Array.isArray(inventory?.projects);
  const archiveKnown = archives?.historyReady && archives.attachmentsReady && archives.materialsReady && archives.snapshotsReady;
  const projectSummary = [registeredKnown ? registeredProjects.size + " 已登记" : "登记待读取",
    archiveKnown ? archiveProjects.size + " 有存档" : "存档待读取"].join(" · ");
  const project = node("project", "project", "项目", projectSummary, center, projectY, 192, 76,
    "登记信息来自当前运行的项目名册。存档来自按项目归属保存的对话、资料和快照。");
  const archived = [...archiveProjects.values()];
  const materialRows = archived.filter(p => p.materialCount > 0);
  const snapshots = archived.filter(p => p.snapshot);
  const material = node("material", "document", "项目资料", archives?.materialsReady && archives?.attachmentsReady ?
    materialRows.reduce((sum, p) => sum + p.materialCount, 0) + " 份项目资料" : "文件与附件", right, projectY, sessionWidth, 76,
    materialRows.map(p => projectName(p.id) + " · " + p.materialCount + " 份\n" + p.materialNames.join("、")).join("\n\n") ||
    "收录直接登记的资料和已归入项目的对话附件。");
  const snapshot = node("snapshot", "document", "项目快照", archives?.snapshotsReady ?
    snapshots.length + " 份最新快照" : "进展、决定与待办", center, projectY + 146, 192, 76,
    snapshots.map(p => [projectName(p.id), date(p.snapshot.generatedAt), coverage(p.snapshot)].filter(Boolean).join(" · ")).join("\n\n") ||
    "保存每个项目最新的快照。");

  // Keep a session in the same place as its work changes. Direction and activity
  // come from its own requests, so the left and right columns do not assign roles.
  for (const [index, [name, state]] of registered.entries()) {
    const isLeft = index === 0;
    const peerIndex = index - 1;
    const y = isLeft ? firstSessionY : firstSessionY + peerIndex * rowGap;
    const own = requests.filter(row => row.from === name || row.to === name);
    const role = name === "main" ? "主会话" : "命名会话";
    const working = own.some(row => row.to === name && row.phase.key === "working");
    const status = working ? "办理中" : stateNames.get(state);
    const session = node("session:" + name, "session", name, status ? role + " · " + status : role,
      isLeft ? left : right, y, sessionWidth, sessionHeight,
      requestDetail(own) || "可以发起委托、办理其他会话的请求，并接收应答。");
    session.working = working;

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
        inputs.forEach((input, i) => {
          const targetPort = .30 + i * .29;
          const y = 147 - i * 13;
          const route = [[input.x + input.width / 2, y], [session.x + session.width * targetPort, y]];
          edge(input.id + "-main", input, session, ["对话", "收件", "接收消息"][i], "bottom", "top", .5, targetPort, route);
        });
        edge("main-conversation", session, conversation, "留下网页问答", "bottom", "top", .44, .44);
      }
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
  edge("delegation-record", relay, record, "登记办理经过", "top", "bottom", .85, .5,
    [[relay.x + relay.width * .85, 150], [record.x + record.width / 2, 150]]);
  edge("conversation-project", conversation, project, "消息可归入", "right", "left");
  edge("project-material", project, material, "收录", "right", "left");
  edge("project-snapshot", project, snapshot, "保留最新一份", "bottom", "top");
  edge("conversation-snapshot", conversation, snapshot, "按项目对话整理成", "bottom", "left", .44, .5,
    [[conversation.x + conversation.width * .44, snapshot.y + snapshot.height / 2]]);

  const instancesX = right + 270;
  const sessionNodes = new Map(nodes.filter(n => n.kind === "session").map(n => [n.title, n]));
  projectIds.forEach((id, index) => {
    const entry = registeredProjects.get(id), archive = archiveProjects.get(id);
    const status = entry ? "已登记" : registeredKnown ? "仅存档" : "有存档 · 登记待确认";
    const info = [status + " · " + id];
    if (archive?.messageCount != null) info.push(archive.messageCount + " 条归属消息");
    if (archive?.materialCount != null) info.push(archive.materialCount + " 份资料" +
      (archive.materialNames.length ? "，包括 " + archive.materialNames.join("、") : ""));
    if (archive?.snapshot) info.push(["最新快照", date(archive.snapshot.generatedAt), coverage(archive.snapshot)].filter(Boolean).join(" · "));
    const instance = node("project:" + id, "project", projectName(id), status + (archive?.materialCount ?
      " · " + archive.materialCount + " 份资料" : ""), instancesX, projectY + index * 100, 215, 76, info.join("\n"));
    const trunk = instancesX - 66, branchY = project.y - 32;
    edge("project-item:" + id, project, instance, entry ? "登记项目" : "保存归档", "top", "left", .82, .5,
      [[project.x + project.width * .82, branchY], [trunk, branchY], [trunk, instance.y + instance.height / 2]]);
    for (const name of entry?.sessionIds ?? []) {
      if (sessionNodes.has(name)) edge("project-link:" + JSON.stringify([id,name]), instance, sessionNodes.get(name), "关联会话", "top", "bottom");
    }
  });

  if (inventory) {
    const services = inventory.programs ?? [], tasks = inventory.schedules;
    const state = phase => ({ready:"已就绪", failed:"启动失败", disabled:"已停用", starting:"启动中"})[phase] || "状态待确认";
    const catalog = node("programs", "component", "业务程序", services.length + " 项已接入", instancesX, 18, 215, 76,
      services.map(p => p.name + " · " + state(p.phase) + "\n" + p.description).join("\n\n"));
    if (services.length) catalog.expandable = true;
    const schedules = node("schedules", "component", "定时任务", Array.isArray(tasks) ? tasks.filter(t => t.enabled).length +
      " 项已启用" : "名册暂不可用", instancesX, 178, 215, 76, tasks?.length ?
        tasks.map(t => t.id + " · " + (t.enabled ? "已启用" : "已停用")).join("\n") :
        Array.isArray(tasks) ? "当前没有已配置的定时任务。" : "暂时无法读取定时任务名册。");
    edge("schedule-programs", schedules, catalog, "可定时运行", "top", "bottom");
    function connectItem(id, parent, child, label) {
      const fork = parent.x + parent.width + 30;
      edge(id, parent, child, label, "right", "left", .5, .5,
        [[fork, parent.y + parent.height / 2], [fork, child.y + child.height / 2]]);
    }
    if (expandPrograms) services.forEach((p, i) => {
      const n = node("program:" + p.id, "component", p.name, state(p.phase), instancesX + 315, 18 + i*104, 210, 76, p.description);
      connectItem("program-item:" + p.id, catalog, n, "业务程序");
    });
    (tasks || []).forEach((task, i) => {
      const n = node("schedule:" + task.id, "component", task.id, task.enabled ? "已启用" : "已停用",
        instancesX + 315, 158 + (expandPrograms ? services.length : 0)*104 + i*104, 210, 76, "业务处理程序：" + task.handler);
      connectItem("schedule-item:" + task.id, schedules, n, "排期");
    });
  }
  return {nodes, edges};
}
