import {stateNames} from "./business-components.js";

const pending = "数据待更新";
const date = value => value ? new Date(value).toLocaleString("zh-CN",{hour12:false}) : "";
const join = (...lines) => lines.filter(Boolean).join("\n");
const phaseNames = {ready:"已就绪",disabled:"已停用",failed:"启动失败",starting:"启动中",unavailable:"入口不可用"};
const requestStates = {pending:"待办理",running:"办理中",ready:"待回送",notifying:"回送中",delivered:"已签收",notification_unknown:"签收未确认"};

// Lower nodes describe sources and runtime instances. IDs in parents refer to
// the same upper graph that is actually on screen, including dynamic sessions.
export function executionObjects({sessions,queues,sources,topology,recent,sourceError,handoffError}) {
  const sessionOrder=(a,b)=>Number(b==="main")-Number(a==="main") || a.localeCompare(b);
  const clients=[...sessions.values()].sort((a,b)=>sessionOrder(a.id,b.id));
  const sessionIds=clients.map(row=>"session:"+row.id);
  const queueEntries=Object.entries(queues ?? {}).sort(([a],[b])=>sessionOrder(a,b));
  const calls=queueEntries.flatMap(([id,q])=>[
    ...(q.current ? [{id,status:q.paused?"已暂停":"执行中",call:q.current}] : []),
    ...q.waiting.map((call,i)=>({id,status:"等待 "+(i+1),call})),
  ]);
  const running=queueEntries.filter(([,q])=>q.current).length;
  const channels=sources?.channels, web=channels?.web, registry=sources?.inventory;
  const programs=registry?.programs, tasks=registry?.schedules, projects=registry?.projects;
  const channelRow=(title,data,unit)=>[title,data?.ready ?
    join("已收 "+data.total+unit+" · 待办 "+data.pending+unit,data.latestAt && "最近收到 "+date(data.latestAt)) : pending];
  const card=(id,title,type,summary,explanation,parents,rows,extra={})=>({
    id,title,type,summary,explanation,parents:[...new Set(parents)],rows,...extra,
  });
  return [
    card("conversation","主对话程序","LMConversation · LMConversationStore",web?.ready?web.total+" 条用户消息":pending,
      "主对话程序从存储中取出消息，在 answer: 中请求 main 处理，再把回复写回这条消息。",
      ["conversation","session:main"],[["调用入口","LMConversation >> answer:"],channelRow("网页消息",web," 条"),["语音入口","correctAndReplyTo:usingContext:publishCorrection:"]],{warning:sourceError}),
    card("clients","会话客户端","LMCodexClient",clients.length+" 个会话",
      "每个命名会话通过自己的客户端接续 Codex 线程。这里列出当前线程绑定、模型和会话状态。",
      sessionIds,clients.map(s=>[s.id,join(stateNames.get(s.state)||"状态未知",
        s.threadId===undefined?"线程绑定待读取":s.threadId?"线程 "+s.threadId:"尚未绑定线程",
        [s.modelLabel||s.model,s.effort].filter(Boolean).join(" · "))])),
    card("queues","会话调用队列","LMInvocationQueue",queues?running+" 项当前 · "+(calls.length-running)+" 项等待":pending,
      "每个会话有独立队列。当前调用和等待位置来自队列快照，各会话可以同时工作。",
      ["call-queue",...queueEntries.map(([id])=>"session:"+id)],queueEntries.map(([id,q])=>[id,
        join(q.paused?"队列已暂停":q.current?"正在执行":"空闲",q.current && (q.current.title||q.current.selector),
          "等待 "+q.waiting.length+" 项",...q.waiting.map((a,i)=>(i+1)+". "+(a.title||a.selector||a.id)))]),
      {empty:queues?"当前没有已建立的队列。":pending}),
    card("invocations","业务调用实例","LMInvocation",queues?calls.length+" 项当前或等待":pending,
      "一项调用对应一次交办给模型的工作。按编号可以区分同一会话连续办理的不同请求。",
      ["call-queue",...calls.map(x=>"session:"+x.id)],calls.map(({id,status,call})=>[id+" · "+status,
        join(call.title||call.summary,call.source && "来源 "+call.source,call.selector && "方法 "+call.selector,
          "调用编号 "+call.id,call.messageId && "消息编号 "+call.messageId,call.businessId && "业务编号 "+call.businessId)]),
      {empty:queues?"当前没有执行中或等待的调用。":pending}),
    card("handoffs","交办与回执","LoomSessionRequests",topology?.active?topology.active.length+" 笔在办":pending,
      "同一委托编号串起发起、办理和回送。点开可核对最近的委托以及签收状态。",
      ["delegation","record",...(topology?.active??[]).flatMap(v=>["session:"+v.from,"session:"+v.to])],
      [...new Map([...(topology?.active??[]),...(recent??[])].map(v=>[v.id,v])).values()].map(v=>
        [v.from+" → "+v.to,join((requestStates[v.state]||v.state)+" · "+v.id,v.requestPreview,
          v.outcome && "办理结果 "+({succeeded:"已完成",failed:"失败"}[v.outcome]||v.outcome),v.acknowledged && "发起方已签收",date(v.updatedAt))]),
      {empty:recent?"暂无委托记录。":pending,warning:handoffError}),
    card("inbox","渠道收件记录","邮件与微信存储",[channels?.mail,channels?.weixin].every(c=>c?.ready)?
      (channels.mail.pending+channels.weixin.pending)+" 项待处理":pending,
      "收件存储分别记录邮件和微信消息。待办数按各渠道自己的办理状态统计。",
      ["channel:mail","channel:weixin"],[channelRow("邮件",channels?.mail," 封"),channelRow("微信",channels?.weixin," 条")],{warning:sourceError}),
    card("registry","程序入口与调度","LoomBusinessPrograms · LoomScheduler",programs?programs.length+" 个程序入口":pending,
      "业务程序名册登记接收对象和入口方法。定时任务另列处理程序与启用状态。",
      ["programs","schedules",...(programs??[]).map(p=>"program:"+p.id),...(tasks??[]).map(t=>"schedule:"+t.id)],
      [...(programs??[]).map(p=>[p.name,join(p.receiver && p.selector && p.receiver+" >> "+p.selector,
        phaseNames[p.phase]||p.phase,p.description)]),
       ["定时任务",tasks?(tasks.map(t=>t.id+" · "+(t.enabled?"已启用":"已停用")+" · "+t.handler).join("\n")||"暂无定时任务"):pending]],{warning:sourceError}),
    card("projects","项目资料与快照","LoomProjects",projects?projects.length+" 个登记项目":pending,
      "项目登记关联会话、资料和最近的快照。快照时间和对话覆盖范围来自已保存记录。",
      ["project",...(projects??[]).flatMap(p=>["project:"+p.id,"material:"+p.id,"snapshot:"+p.id])],
      (projects??[]).map(p=>[p.name,join(p.sessionIds?.length && "关联会话 "+p.sessionIds.join("、"),
        p.materialCount!=null && p.materialCount+" 份资料",...(p.materialNames??[]),
        p.snapshot?"最近快照 "+date(p.snapshot.generatedAt):"暂无快照",
        p.snapshot?.turnCount!=null && "覆盖 "+p.snapshot.turnCount+" 条归属对话")]),{warning:sourceError,empty:projects?"暂无登记项目。":pending}),
    card("reader","主题筛选规则","LoomZhihuReader","规则与筛选状态","推荐阅读流按主题规则筛选。可查看规则名称、启用状态和当前选中主题。",
      ["zhihu"],[],{endpoint:"zhihu",read:data=>data.rules.map(rule=>[rule.name,
        join(rule.enabled?"可用":"已停用",rule.id===data.topic && (data.running?"当前主题 · 筛选中":"当前主题"),
          rule.prompt)])}),
    card("browser","浏览器工作区","标签页与收藏","标签与收藏记录","标签页和收藏来自业务浏览器工作区。当前标签标在记录旁。",
      ["browser"],[],{endpoint:"business/browser/state",read:data=>[
        ["标签页 · "+data.tabs.length,data.tabs.map(t=>(t.id===data.active?"当前 · ":"")+(t.title||t.url)).join("\n")||"暂无标签页"],
        ["收藏 · "+data.bookmarks.length,data.bookmarks.map(t=>t.title||t.url).join("\n")||"暂无收藏"]]}),
  ];
}
