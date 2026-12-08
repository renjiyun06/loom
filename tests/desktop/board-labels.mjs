import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';
import {LabelSpace} from '../../src/web/board-label-layout.mjs';
import {checkBoardLabels} from '../../src/tools/board-label-check.mjs';
import {checkedBoardOperation} from '../../src/tools/chat-boards.mjs';

export function angleDemo() {
  const g = new Geometry();
  function rays(x, degrees, names, color) {
    const vertex = g.add('point', [], {x, y: 0, label: names[1]});
    const ends = degrees.map((d, i) => g.add('point', [], {
      x: x + 2.5 * Math.cos(d * Math.PI / 180), y: 2.5 * Math.sin(d * Math.PI / 180), label: names[i * 2],
    }));
    const sides = ends.map(end => g.add('segment', [vertex, end], {color: '#48615d'}));
    const angle = g.add('angle', [ends[0], vertex, ends[1]], {color});
    return {given: [vertex, ...ends, ...sides], vertex, angle};
  }
  const acute = rays(-4, [350, 10], 'AOB', '#ae5228');
  const obtuse = rays(2.5, [120, 0], 'CVD', '#28649c');
  const given = [...acute.given, ...obtuse.given], targets = [acute.angle, obtuse.angle];
  const steps = [
    {caption: '看两组角边。左图以 O 为顶点，右图以 V 为顶点。', objects: given, given, durationMs: 2600},
    {caption: '沿着两条短弧看。左边是一个很窄的锐角，右边张开成钝角。', objects: targets,
      effects: [{targets, emphasis: 'geometry'}], durationMs: 3100},
    {caption: '左边夹角是 20 度，右边夹角是 120 度。读数与各自的弧相对应。', effects: [{targets, emphasis: 'value'}], durationMs: 3100},
    {caption: '把读数放回图中，两条角弧仍然标在原来的两条边之间。', durationMs: 1800},
  ];
  return {document: {title: '辨认内角 · 20° 与 120°', geometry: g.snapshot(), marks: []}, steps, acute, obtuse};
}

export async function testBoardLabels(browser, origin, run, directory, token) {
  const point = {id:'g1',ax:80,ay:80,x:89,y:60,w:12,h:16,measure:false};
  const clear = new LabelSpace(160,160);
  clear.points.push({id:'g1',x:80,y:80});
  clear.add({x:85,y:45,r:120,b:79});
  const near = clear.place(point);
  assert.ok(Math.hypot(near.dx,near.dy)>6 && !near.leader);
  const coincident = new LabelSpace(160,160);
  coincident.points.push({id:'g1',x:80,y:80},{id:'g2',x:80,y:80});
  assert.ok(coincident.place(point).leader);
  await testProofTools(browser, origin, run, token);
  for (const [a, b, expected] of [[350,10,20],[170,-170,20],[0,120,120],[0,180,180],[90,-90,180],[0,0,0]]) {
    const g = new Geometry(), vertex = g.add('point', [], {x:0, y:0});
    const tip = d => g.add('point', [], {x:Math.cos(d*Math.PI/180), y:Math.sin(d*Math.PI/180)});
    const l = tip(a), r = tip(b);
    const direct = g.add('angle', [l,vertex,r]), reverse = g.add('angle', [r,vertex,l]);
    const degenerate = g.add('angle', [vertex,vertex,r]);
    const arc = g.add('arc', [vertex,r], {sweep:340});
    const values = g.evaluate();
    for (const id of [direct, reverse]) assert.ok(Math.abs(values.get(id).value - expected) < 1e-8);
    assert.ok(Math.abs(values.get(direct).sweep + values.get(reverse).sweep) < 1e-8);
    assert.equal(values.get(degenerate), null);
    assert.ok(Math.abs(values.get(arc).sweep) > Math.PI);
  }

  const demo = angleDemo();
  const create = document => run({operation:'create', key:'angle-example', message:'label-test', document});
  const invalid = structuredClone(demo.document);
  invalid.geometry.nodes.find(n => n.type === 'angle').sweep = 340;
  assert.throws(() => create(invalid), e => e.status === 400 && /三点角/.test(e.message));
  const checked = request => checkedBoardOperation(directory, 'main', request);
  const created = await checked({operation:'create', key:'angle-example', message:'label-test', document:demo.document});
  assert.deepEqual(created.labelLayout.widths,[350,690]);
  const id = created.id;
  const updates = await Promise.allSettled(['甲','乙'].map(title => checked({operation:'save', id, baseRevision:1,
    document:{...demo.document,title}})));
  assert.equal(updates.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(updates.find(r=>r.status==='rejected').reason.status,409);
  assert.equal(run({operation:'read',id}).revision,2);
  const save = steps => run({operation:'replay', id, revision:1, steps});
  for (const effect of [{targets:[demo.acute.angle],rotate:45}, {targets:[demo.acute.vertex],emphasis:'value'}]) {
    const steps = structuredClone(demo.steps);
    steps[1].effects = [effect];
    assert.throws(() => save(steps), e => e.status === 400);
  }
  const published = await checked({operation:'replay', id, revision:1, steps:demo.steps});
  assert.deepEqual(published.labelLayout.widths,[350,690]);
  const replay = run({operation:'readReplay', id:published.replayId});
  const crowded = new Geometry();
  for (let i=0; i<48; i++) crowded.add('point', [], {x:0,y:0,label:'共同位置的点'+i});
  const dense = await checkBoardLabels({document:{geometry:crowded.snapshot(),marks:[]}});
  assert.ok(dense.key.some(row => row.width === 350 && row.objects.length));

  const page = await browser.newPage();
  try {
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url:origin + '/styles.css'});
    await page.addScriptTag({url:origin + '/session-activity.js'});
    const result = await page.evaluate(async ({replay,demo}) => {
      await import('/board-replay.mjs');
      const host = document.createElement('section');
      host.setAttribute('data-replaying','');
      const surface = document.createElementNS('http://www.w3.org/2000/svg','svg');
      surface.style.cssText = 'width:350px;height:280px';
      surface.classList.add('board-surface');
      const player = document.createElement('loom-board-replay');
      host.append(surface,player); document.body.replaceChildren(host);
      player.start(surface,replay,()=>{},false,false,()=>null);
      const draw = i => { player.seek(i); player.elapsed=player.duration; player.paint(); };
      const shape = id => surface.querySelector('[data-object="'+id+'"]');
      const read = ({vertex,angle}) => {
        const path = shape(angle).querySelector('.measure-mark'), value = shape(angle).querySelector('text');
        const circle = shape(vertex).querySelector('circle'), x = circle.cx.baseVal.value, y = circle.cy.baseVal.value;
        const start = path.getPointAtLength(0), radius = Math.hypot(start.x-x,start.y-y);
        const length = path.getTotalLength(), middle = path.getPointAtLength(length/2);
        return {degrees:length/radius*180/Math.PI, dx:(middle.x-x)/radius, dy:(y-middle.y)/radius,
          value:value.textContent, size:parseFloat(getComputedStyle(value).fontSize),
          weight:parseFloat(getComputedStyle(path).strokeWidth)};
      };
      draw(1);
      const geometric = [read(demo.acute),read(demo.obtuse)];
      const pointSize = parseFloat(getComputedStyle(shape(demo.acute.vertex).querySelector('text')).fontSize);
      draw(2); const number=read(demo.acute);
      draw(0); draw(3); const restored=read(demo.acute);
      document.documentElement.style.fontSize='20px'; player.redraw(); draw(3);
      const zoom = read(demo.acute).size;
      // The immutable snapshot may predate the geometry/value selector.
      const legacy = player.effectSteps[1].get(demo.acute.angle);
      delete legacy.emphasis; legacy.highlight = true; draw(1);
      const legacyKind = shape(demo.acute.angle).parentElement.dataset.measureEmphasis;
      return {geometric,pointSize,number,restored,zoom,legacyKind};
    },{replay,demo});
    const [acute,obtuse]=result.geometric;
    for (const [angle,degrees] of [[acute,20],[obtuse,120]]) {
      assert.equal(angle.value,degrees+'°');
      assert.ok(Math.abs(angle.degrees-degrees)<.25);
    }
    assert.ok(acute.dx>.999 && Math.abs(acute.dy)<.002);
    assert.ok(Math.abs(obtuse.dx-.5)<.005 && Math.abs(obtuse.dy-Math.sqrt(3)/2)<.005);
    assert.equal(result.pointSize,15);
    assert.equal(acute.size,13); assert.ok(acute.weight>result.number.weight);
    assert.equal(result.number.size,15); assert.equal(result.restored.size,13);
    assert.equal(result.zoom,16.25); assert.equal(result.legacyKind,'geometry');
  } finally { await page.close(); }
}

async function testProofTools(browser, origin, run, token) {
  const graph = new Geometry();
  const [a,f,p,d] = [[-4,3],[3,4],[-3,-4],[4,-3]].map(([x,y],i) =>
    graph.add('point', [], {x,y,label:'AFPD'[i]}));
  for (const [u,v] of [[a,p],[a,d],[f,p],[f,d]]) graph.add('segment',[u,v]);
  const parents = [p,f,d,p,a,d], given = graph.nodes.map(n=>n.id);
  const spec = {title:'同弦 PD 的两个角', geometry:graph.snapshot(), marks:[]};
  const {id} = run({operation:'create',key:'proof-tools',message:'proof-tools',document:spec});
  const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
  try {
    await page.setViewport({width:1000,height:800});
    await page.setCookie({name:'__Host-loom-web',value:token,url:origin,secure:true,path:'/'});
    await page.goto(origin+'/styles.css');
    await page.addStyleTag({url:origin+'/styles.css'});
    await page.addScriptTag({url:origin+'/session-activity.js'});
    await page.addScriptTag({url:origin+'/pickers.js'});
    await page.evaluate(async id=>{
      const {mountBoard} = await import('/chat-board.mjs');
      const board = document.createElement('loom-chat-board');
      board.setAttribute('data-manual-replay','');
      document.body.replaceChildren(board);
      const api = async (url,options) => {
        const response = await fetch(url,options);
        if (!response.ok) throw Error(await response.text());
        return response.json();
      };
      mountBoard(board,'main',id,api,()=>'/api/boards');
    },id);
    await page.waitForSelector('.board-point');
    if (await page.$eval('.board-tools-toggle',b=>b.getAttribute('aria-expanded')==='false'))
      await page.click('.board-tools-toggle');
    await page.click('button[aria-label="作图"]');
    const markTool='button[aria-label="标等角"]', measureTool='button[aria-label="量角"]';
    async function clickPoint(id) {
      const at=await page.$eval('[data-object="'+id+'"] circle.hit',circle=>{
        const r=circle.getBoundingClientRect();
        return [r.x+r.width/2, r.y+r.height/2];
      });
      await page.mouse.click(...at);
    }
    await page.click(markTool);
    for (const id of parents) await clickPoint(id);
    const marks='[data-measure-kind="equalAngles"]';
    await page.waitForSelector(marks+' path.measure-mark');
    assert.deepEqual(await page.$eval(marks,g=>[g.querySelectorAll('.measure-mark').length,g.querySelector('text')]),[2,null]);
    await page.waitForFunction(()=>document.querySelector('loom-chat-board').record.revision===2);
    const saved=run({operation:'read',id}).document.geometry.nodes.at(-1);
    assert.deepEqual(saved.parents,parents);
    assert.equal(saved.type,'equalAngles');
    assert.equal(saved.count,1);
    await page.click(measureTool);
    for (const id of parents.slice(0,3)) await clickPoint(id);
    await page.waitForSelector('[data-measure-kind="angle"] text');
    assert.equal(await page.$eval('[data-measure-kind="angle"] text',t=>t.textContent),'45°');
    await page.waitForFunction(()=>document.querySelector('loom-chat-board').record.revision===3);
    assert.equal(run({operation:'read',id}).document.geometry.nodes.at(-1).type,'angle');
  } finally {await ctx.close();}

  const mark=graph.add('equalAngles',parents), group2=graph.add('equalAngles',[a,p,f,a,d,f]);
  assert.deepEqual(graph.nodes.slice(-2).map(n=>n.count),[1,2]);
  assert.notEqual(graph.nodes.at(-1).color,graph.nodes.at(-2).color);
  assert.throws(()=>graph.add('equalAngles',[p,f,d,d,f,p]));
  const restored=new Geometry().load(graph.snapshot());
  const original=restored.evaluate().get(mark).angles[0].sweep;
  restored.movePoint(p,-2,-4);
  assert.notEqual(restored.evaluate().get(mark).angles[0].sweep,original);
  restored.remove(f);
  assert.ok(!restored.nodes.some(n=>n.id===group2 || n.id===mark));
  const draft={...spec,geometry:graph.snapshot()};
  const proof=run({operation:'create',key:'proof-steps',message:'proof-steps',document:draft});
  const steps=[{caption:'先看角边',objects:given,given},{caption:'标出第一对等角',objects:[mark]},
    {caption:'标出第二对等角',objects:[group2]}];
  const replay=run({operation:'replay',id:proof.id,revision:1,steps});
  await checkBoardLabels(run({operation:'readReplay',id:replay.replayId}));
  assert.throws(()=>run({operation:'replay',id:proof.id,revision:1,
    steps:[...steps,{caption:'数字',effects:[{targets:[mark],emphasis:'value'}]}]}), /读数|测量|数值/);
}
