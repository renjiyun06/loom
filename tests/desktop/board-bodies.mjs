import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';
import {checkedBoardOperation} from '../../src/tools/chat-boards.mjs';

function wheel(side) {
  const g = new Geometry(), addPoint = (x,y) => g.add('point',[],{x,y,label:''});
  const o = addPoint(0,0), unit = addPoint(1,0), straight = side === 'line';
  const track = straight ? g.add('line',[addPoint(0,-1),addPoint(1,-1)]) : g.add('circle',[o,addPoint(4,0)]);
  const orbit = side === 'inside' ? 3 : 5;
  const center = straight ? addPoint(0,0) : g.add('rotation',[addPoint(orbit,0),o],{angle:0});
  const spoke = g.add('rotation',[unit,o],{angle:0}), axis = g.add('translation',[center,o,spoke]);
  const rim = g.add('circle',[center,axis]);
  const marks = [{type:'stroke',id:'mstripe',points:[[.2,.3],[.8,.4]]},
    {type:'text',id:'mletter',text:'A',x:.3,y:.4}];
  const body = {origin:center,axis,rim,marks:marks.map(m=>m.id),noSlip:{track,side}};
  const document = {title:'滚动',geometry:g.snapshot(),marks,bodies:[body]};
  const motion = [straight ? {id:center,x:2*Math.PI,y:0} : {id:center,angle:360},
    {id:spoke,angle:straight ? -360 : (side === 'inside' ? -1 : 1)*orbit*360}];
  const steps = [{caption:'画出轨道和轮子',objects:[...g.nodes.map(n=>n.id),...body.marks],given:g.nodes.map(n=>n.id)},
    {caption:'转一整圈',motion,transitionMs:1000,durationMs:1300}];
  return {document,steps,rim};
}

export async function testBoardBodies(root) {
  const run = req => checkedBoardOperation(root,'test',req);
  const create = (key,document) => run({operation:'create',message:'test',key,document});
  const replay = (id,steps) => run({operation:'replay',revision:1,id,steps});
  for (const side of ['inside','outside','line']) {
    const {document,steps,rim} = wheel(side);
    const {id} = await create(side,document);
    const slipping = structuredClone(steps);
    slipping[1].motion[1].angle = 0;
    await assert.rejects(replay(id,slipping),e => e.status===400 && e.message.includes(rim) && /第 2 步 .*毫秒.*打滑/.test(e.message));
    const frozen = structuredClone(steps);
    frozen[1].effects = [{targets:['mstripe'],rotate:360}];
    await assert.rejects(replay(id,frozen),e=> e.status===400 && /第 2 步 .*毫秒.*mstripe/.test(e.message));
    if (side === 'inside') {
      const shifted = structuredClone(steps);
      shifted[1].effects = [{targets:[rim],rotate:360}];
      const rigid = structuredClone(document);
      delete rigid.bodies[0].noSlip;
      const bodyOnly = await create('rigid',rigid);
      await assert.rejects(replay(bodyOnly.id,shifted),e=> e.status===400 && e.message.includes(rim) && /夹角改变/.test(e.message));
      const bare = {...document};
      delete bare.bodies;
      const unbound = await create('unbound',bare);
      await assert.rejects(replay(unbound.id,steps),e=> e.status===400 && /未声明刻线归属/.test(e.message));
      const guide = await create('guide',{...bare,guideRims:[rim]});
      assert.ok((await replay(guide.id,steps)).replayId);
    }
    const saved = await replay(id,steps);
    assert.ok(saved.replayId);
    assert.deepEqual(saved.labelLayout.widths,[350,690]);
    const read = await run({operation:'readReplay',id:saved.replayId});
    assert.deepEqual(read.document.bodies,document.bodies);
  }
}
