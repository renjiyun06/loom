import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';

export function bisectorDemo(slow = true) {
  const g = new Geometry();
  const a = g.add('point', [], {x: -1, y: 0, label: 'A'}), b = g.add('point', [], {x: 1, y: 0, label: 'B'});
  const base = g.add('segment', [a, b], {color: '#4d625e'});
  const left = g.add('arc', [a, b], {sweep: 320, color: '#266696'});
  const right = g.add('arc', [b, a], {sweep: -320, color: '#a15c30'});
  const p = g.add('intersection', [left, right], {branch: 0, label: 'P', color: '#276547'});
  const q = g.add('intersection', [left, right], {branch: 1, label: 'Q', color: '#276547'});
  const line = g.add('segment', [p, q], {color: '#417954'});
  const m = g.add('intersection', [base, line], {label: 'M', color: '#75455e'});
  const steps = [{caption: '已知线段 AB。以 A、B 为圆心，取相同的半径。', objects: [a, b, base], given: [a,b,base], durationMs: 1800},
    {caption: '两弧相交，先标出上方的 P。下方的 Q 出现后连接 P、Q，与 AB 相交于中点 M。', durationMs: 5600, tracks: [
      {objects: [left], endMs: 3200},
      {objects: [right], endMs: slow ? 4800 : 3200, ...(slow ? {pace: [[0,0],[.125,.1875],[.875,.9375],[1,1]]} : {})},
      {objects: [p], endMs: 200}, {objects: [q], endMs: 200},
      {objects: [line], endMs: 800}, {objects: [m], endMs: 200}]}];
  return {document: {title: '作中垂线 · 两弧分别交于 P、Q', geometry: g.snapshot(), marks: []},
    steps, ids: {a,b,base,left,right,p,q,line,m}};
}

export function foldingDemo() {
  const g = new Geometry(), point = (x,y,label) => g.add('point', [], {x,y,label});
  const p=point(-2,.7,'P'), lower=point(0,-1.5,'A'), upper=point(0,1.6,'B'), destination=point(2,.7,'T');
  const axis=g.add('line',[lower,upper],{color:'#5d7467'});
  const image=g.add('reflection',[p,axis],{label:'P′',color:'#2b6e9f'});
  const stamp={id:'mmeet',type:'text',x:.4,y:-.85,text:'P′ 与 T 重合',color:'#246746',references:[image,destination]};
  const steps=[{caption:'以 AB 为对称轴，把 P 翻到另一侧的目标点 T。',objects:[p,lower,upper,destination,axis],given:[p,lower,upper,destination,axis],durationMs:1700},
    {caption:'沿轴翻折，像点到达 T 时标出重合。',durationMs:4200,tracks:[
      {objects:[image],endMs:300},{objects:[stamp.id],endMs:350}],
      folds:[{targets:[image],startMs:0,endMs:2800,pace:'ease-in-out'}],coincidences:{[stamp.id]:[image,destination]}}];
  return {document:{title:'沿轴翻折 · 到达 T 才标重合',geometry:g.snapshot(),marks:[stamp]},steps,ids:{image,destination,stamp:stamp.id}};
}

export async function testConstructionRules(browser, origin, run, token) {
  const make=(sample,key)=>run({operation:'create',key,message:'construction-ink',document:sample.document}).id;
  const save=(id,steps)=>run({operation:'replay',id,revision:1,steps}).replayId;
  const read=id=>run({operation:'readReplay',id});
  const sample=bisectorDemo(), {p,q,line,m,left,right}=sample.ids, id=make(sample,'slow');
  const bad=structuredClone(sample.steps);
  bad[1].tracks[4].startMs=900; bad[1].tracks[4].endMs=1600;
  assert.throws(()=>save(id,bad),e=>e.status===400 && /Q/.test(e.message));
  const rid=save(id,sample.steps), saved=read(rid), rules=saved.steps[1].ink.rules;
  assert.equal(rules[p].atMs,600);
  assert.equal(rules[q].atMs,4200);
  assert.equal(rules[line].delayMs,4200);
  assert.equal(rules[m].atMs,4600);
  assert.equal(save(id,sample.steps),rid);
  assert.equal(save(id,saved.steps),rid);
  const fast=bisectorDemo(false), fastId=make(fast,'fast');
  const other=read(save(fastId,fast.steps)).steps[1].ink.rules;
  assert.equal(other[p].atMs,600);
  assert.equal(other[q].atMs,3000);
  assert.equal(other[line].delayMs,3000);
  assert.equal(other[m].atMs,3400);
  const fold=foldingDemo(), fid=make(fold,'fold');
  const early=structuredClone(fold.steps); early[1].tracks[1]={objects:[fold.ids.stamp],startMs:500,endMs:1000};
  assert.throws(()=>save(fid,early),e=>e.status===400 && /P′/.test(e.message));
  const wrong=structuredClone(fold.steps);wrong[1].coincidences.mmeet=[fold.ids.image,'g2'];
  assert.throws(()=>save(fid,wrong),e=>e.status===400 && /未重合/.test(e.message));
  const follow = [...fold.steps, {caption:'目标点移开',durationMs:1800,motion:[{id:fold.ids.destination,x:3,y:.7,startMs:100,endMs:1400}]}];
  const frid=save(fid,follow);
  assert.equal(read(frid).steps[1].ink.rules.mmeet.delayMs,2800);
  // A radius picked from another segment, a ray past its endpoint, two kinds of
  // marks, and a point made by laying off a length all use the same scheduler.
  const g = new Geometry(), point = (x,y,label) => g.add('point',[],{x,y,label});
  const a=point(0,0,'A'), b=point(2,0,'B'), o=point(5,0,'O'), up=point(2,2,'U');
  const radius=g.add('segment',[a,b]), side=g.add('segment',[up,b]);
  const extension=g.add('extension',[radius,b],{label:'BX'});
  const circle=g.add('compass',[o,radius],{label:'圆 O'});
  const hit=g.add('intersection',[extension,circle],{branch:0,label:'X'});
  const missed=g.add('intersection',[radius,circle],{branch:0,label:'Y'});
  const square=g.add('rightAngle',[a,b,up]), tick=g.add('ticks',[radius]);
  const arrow=g.add('arrows',[radius]), length=g.add('length',[radius]);
  const orthogonal=g.add('perpendicular',[up,radius]), parallel=g.add('parallel',[up,radius]);
  const reflected=g.add('reflection',[up,radius],{label:'U′'});
  const transfer=g.add('circle',[b,up],{label:'截取圆'});
  const rotated=g.add('rotation',[up,b],{angle:180}), shift=g.add('translation',[up,a,b]);
  const snap={document:{title:'构造检查',geometry:g.snapshot(),marks:[]}};
  const gid=make(snap,'cases');
  const geomSteps=[{caption:'已知点',objects:[a,b,o,up],given:[a,b,o,up]},
    {caption:'画出边、参考线和标记',durationMs:7600,tracks:[
      {objects:[radius],endMs:2000},{objects:[side],endMs:2400},
      ...[tick,arrow,length,square,orthogonal,parallel,extension,circle].map(id=>({objects:[id],endMs:800})),
      {objects:[hit],endMs:200}]},
    {caption:'展示变换和截取长度',objects:[transfer,reflected,rotated,shift,missed],
      requires:{[reflected]:[{contact:transfer}]}}];
  assert.equal(g.evaluate().get(missed),null);
  assert.equal(g.evaluate().get(hit).x,3);
  assert.equal(g.evaluate().get(circle).r,2);
  for (const [which,ms] of [[square,1500],[circle,500],[orthogonal,900],[parallel,900],[tick,400],[arrow,400],[length,400],[hit,1000]]) {
    const invalid=structuredClone(geomSteps), track=invalid[1].tracks.find(t=>t.objects.includes(which));
    track.startMs=ms; track.endMs=ms+600;
    assert.throws(()=>save(gid,invalid),e=>e.status===400 && /尚未/.test(e.message));
  }
  const wrongContact=structuredClone(geomSteps);
  wrongContact[2].requires[reflected]=[{contact:circle}];
  assert.throws(()=>save(gid,wrongContact),e=>e.status===400 && /不经过/.test(e.message));
  const schedule=read(save(gid,geomSteps)).steps[1].ink.rules;
  assert.equal(schedule[tick].atMs,1000);assert.equal(schedule[arrow].atMs,1000);
  assert.equal(schedule[square].atMs,2400);assert.equal(schedule[length].atMs,2000);
  assert.equal(schedule[circle].delayMs,2000);assert.ok(schedule[hit].atMs>2000);
  // An arc can exclude either of a circle's mathematical intersections. Tangency is one point.
  const short=structuredClone(sample.document.geometry);
  short.nodes.find(n=>n.id===left).sweep=85;
  const clipped=new Geometry().load(short).evaluate();
  assert.ok(clipped.get(p));assert.equal(clipped.get(q),null);
  const premise = new Geometry(), ends = [[-1,0],[1,0]].map(([x,y]) => premise.add('point',[],{x,y}));
  const mid = premise.add('midpoint',ends,{label:'M'});
  const premiseId = make({document:{title:'已知中点',geometry:premise.snapshot(),marks:[]}},'given');
  const premiseSteps = [{caption:'已知 M',objects:[mid],given:[mid]},{caption:'两端点',objects:ends}];
  assert.equal(read(save(premiseId,premiseSteps)).steps[0].ink.rules[mid].atMs,0);
  const ctx=await browser.createBrowserContext(), page=await ctx.newPage();
  try {
    await page.setCookie({name:'__Host-loom-web',value:token,url:origin,secure:true,path:'/'});
    await page.goto(origin+'/styles.css');
    await page.addStyleTag({url:origin+'/styles.css'});
    await page.addScriptTag({url:origin+'/session-activity.js'});
    await page.evaluate(async id=>{
      const {mountBoard}=await import('/chat-board.mjs'), board=document.createElement('loom-chat-board');
      board.setAttribute('data-manual-replay','');document.body.replaceChildren(board);
      mountBoard(board,'main',id,async (url,opts)=>(await fetch(url,opts)).json(),()=>'/api/boards');
    },id);
    await page.waitForSelector('.board-curve');
    await page.$eval('loom-chat-board',async b=>{await b.startReplay(); b.replay.seek(1);});
    for (const width of [1100,390]) {
      await page.setViewport({width,height:780});
      const frames=await page.$eval('loom-chat-board',(b,{p,q,line,m,left,right})=>{
        const r=b.replay; r.redraw();
        const visible=id=>getComputedStyle(r.nodes.get(id)).visibility==='visible';
        return [599,600,3000,4199,4200,4201,4599,4600].map(t=>{
          r.elapsed=t;r.paint();
          const arc=r.nodes.get(right).children[1];
          const other=r.nodes.get(left).children[1];
          const position=el=>{
            const remaining=Number(el.parentElement.style.getPropertyValue('--remaining'));
            const fraction=el.parentElement.hasAttribute('data-tracing')?1-remaining:1;
            const at=el.getPointAtLength(el.getTotalLength()*fraction);
            return [at.x,at.y];
          };
          const target=r.nodes.get(t===600?p:q).children[1];
          const distance=el=>Math.hypot(position(el)[0]-target.cx.baseVal.value,position(el)[1]-target.cy.baseVal.value);
          return [visible(p),visible(q),visible(line),visible(m),distance(arc),distance(other)];
        });
      },{p,q,line,m,left,right});
      assert.deepEqual(frames.map(f=>f.slice(0,4)),[[false,false,false,false],[true,false,false,false],
        [true,false,false,false],[true,false,false,false],[true,true,false,false],[true,true,true,false],
        [true,true,true,false],[true,true,true,true]]);
      assert.ok(frames[1][4]<.5 && frames[1][5]<.5 && frames[4][4]<.5,'可见弧端应落在交点上');
    }
    // Reuse the real player with the second saved snapshot and sample actual SVG positions.
    const foldFrames=await page.$eval('loom-chat-board',(board,{snapshot,ids})=>{
      board.stopReplay();
      const player=document.createElement('loom-board-replay');
      board.append(player); board.setAttribute('data-replaying','');
      player.start(board.surface,snapshot,()=>{},false,false,()=>null);
      const frame=(step,time)=>{
        player.seek(step);player.elapsed=time;player.paint();
        const label=player.nodes.get(ids.stamp), a=player.nodes.get(ids.image).children[1],
          b=player.nodes.get(ids.destination).children[1];
        return {gap:Math.abs(a.cx.baseVal.value-b.cx.baseVal.value),
          visible:getComputedStyle(label).display!=='none' && getComputedStyle(label).visibility==='visible' &&
            Number(getComputedStyle(label).opacity)>0};
      };
      return [frame(1,1400),frame(1,2799),frame(1,3000),frame(2,1350)];
    },{snapshot:read(frid),ids:fold.ids});
    assert.ok(foldFrames[0].gap>2 && !foldFrames[0].visible);
    assert.equal(foldFrames[1].visible,false);
    assert.ok(foldFrames[2].gap<1e-8 && foldFrames[2].visible);
    assert.ok(foldFrames[3].gap>1 && !foldFrames[3].visible);

    const editor = new Geometry();
    const anchors = [[-2,0],[2,0],[0,1.5]].map(([x,y]) => editor.add('point',[],{x,y}));
    const ab = editor.add('segment',anchors.slice(0,2));
    const editorId = make({document:{title:'几何工具',geometry:editor.snapshot(),marks:[]}},'editor');
    await page.setViewport({width:1100,height:780});
    await page.evaluate(async id => {
      const {mountBoard} = await import('/chat-board.mjs');
      const board = document.createElement('loom-chat-board');
      board.setAttribute('data-manual-replay','');
      document.body.replaceChildren(board);
      mountBoard(board,'main',id,async (url,opts) => (await fetch(url,opts)).json(),() => '/api/boards');
    },editorId);
    await page.waitForSelector('.board-point');
    await page.click('.board-tools-toggle');
    await page.click('button[aria-label="作图"]');
    async function construct(tool, ids, revision) {
      await page.click('[data-tool="'+tool+'"]');
      for (const id of ids) {
        const xy = await page.$eval('[data-object="'+id+'"] .hit', el => {
          const r=el.getBoundingClientRect();
          return [r.x+r.width/2,r.y+r.height/2];
        });
        await page.mouse.click(...xy);
      }
      await page.waitForFunction(r => document.querySelector('loom-chat-board').record.revision===r,{},revision);
      return run({operation:'read',id:editorId}).document.geometry.nodes.at(-1);
    }
    assert.equal((await construct('arc',anchors.slice(0,2),2)).type,'arc');
    assert.equal((await construct('extension',[ab,anchors[1]],3)).type,'extension');
    assert.equal((await construct('circle',[anchors[2],ab],4)).type,'compass');
  } finally {await ctx.close();}
}
