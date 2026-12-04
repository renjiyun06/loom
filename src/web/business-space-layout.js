// A separate spatial layout leaves the saved flat positions available when docking.
export function businessSpaceLayout(nodes) {
  const cards=new Map(), plates=[];
  const all=[...nodes.values()];
  const width=1320, gap=22;
  function card(node,x,y,w,h,form="tile",zone="") {
    if (node) cards.set(node.id,{node,x,y,w,h,form,zone});
  }
  function plate(id,label,x,y,w,h,level=0) {
    plates.push({id,label,x,y,w,h,level});
  }
  function row(items,x,y,w,columns,h,form,zone) {
    const cell=(w-(columns-1)*14)/columns;
    items.forEach((node,i)=>card(node,x+(i%columns)*(cell+14),y+Math.floor(i/columns)*(h+18),cell,h,form,zone));
    return items.length ? y+Math.ceil(items.length/columns)*(h+18) : y;
  }
  const left=250, center=500, right=width-left-center-2*gap;
  const cx=left+gap, px=cx+center+gap;
  const channels=all.filter(n=>n.kind==="channel");
  let y=row(channels,15,59,left-30,2,57,"port","inbox");
  for (const [id,form,h] of [["conversation","tile",56],["browser","screen",81],["zhihu","page",59]]) {
    if (nodes.has(id)) {
      if (form==="screen") y+=30;
      card(nodes.get(id),15,y,left-30,h,form,"inbox"); y+=h+19;
    }
  }
  const inboxBottom=y+4;
  plate("inbox","消息与阅读",0,0,left,inboxBottom);

  const sessions=all.filter(n=>n.sessionId);
  y=row(sessions,cx+16,86,center-32,2,83,"session","sessions");
  y=row(["delegation","record"].map(id=>nodes.get(id)).filter(Boolean),cx+16,y+8,center-32,2,59,"tile","sessions");
  card(nodes.get("call-queue"),cx+16,y+4,center-32,70,"queue","sessions");
  const sessionBottom=y+95;
  plate("sessions","会话与交办",cx,0,center,sessionBottom);

  let projectBottom=0;
  if (nodes.has("project")) {
    card(nodes.get("project"),px+15,8,right-30,36,"heading","projects");
    y=58;
    for (const project of all.filter(n=>n.id.startsWith("project:"))) {
      const id=project.id.slice(8);
      const children=["material:"+id,"snapshot:"+id].map(key=>nodes.get(key)).filter(Boolean);
      const zone="family:"+id, familyH=children.length?143:70;
      plate(zone,"",px+13,y,right-26,familyH,1);
      card(project,px+27,y+11,right-54,43,"project",zone);
      row(children,px+27,y+64,right-54,2,60,"page",zone);
      y+=familyH+14;
    }
    projectBottom=y+2;
    plate("projects","",px,0,right,projectBottom);
  }
  const stripY=Math.max(inboxBottom,sessionBottom,projectBottom)+gap;
  const catalogs=all.filter(n=>n.id.startsWith("program:"));
  const tasks=all.filter(n=>n.id.startsWith("schedule:"));
  let bottom=stripY;
  if (nodes.has("programs") || nodes.has("schedules")) {
    const programsWidth=width-266;
    card(nodes.get("programs"),16,stripY+8,programsWidth-32,36,"heading","programs");
    y=row(catalogs,16,stripY+59,programsWidth-32,4,61,"index","programs");
    plate("programs","",0,stripY,programsWidth,Math.max(100,y-stripY));
    card(nodes.get("schedules"),programsWidth+gap+14,stripY+8,230-14,36,"heading","schedules");
    const taskBottom=row(tasks,programsWidth+gap+14,stripY+59,216,1,61,"index","schedules");
    plate("schedules","",programsWidth+gap,stripY,width-programsWidth-gap,Math.max(90,taskBottom-stripY));
    bottom=Math.max(y,taskBottom,stripY+100);
  }
  const other=all.filter(n=>!cards.has(n.id));
  if (other.length) {
    const top=bottom+gap;
    bottom=row(other,16,top+52,width-32,5,61,"tile","other");
    plate("other","其他组件",0,top,width,bottom-top);
  }
  return {cards,plates,width,height:bottom};
}
