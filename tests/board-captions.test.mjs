import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {boardOperation, checkedBoardOperation} from '../src/tools/chat-boards.mjs';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-captions-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}

function setup(t) {
  const dir = workspace(t);
  return req => boardOperation(dir, 'main', req);
}

function diagram(run) {
  const shape = {type:'shape', shape:'rectangle', width:3, height:1, y:0};
  const document = {title:'从两个入口发现同一篇原文', marks:[
    {...shape, id:'m1', x:-4, label:'推荐'},
    {...shape, id:'m2', x:0, label:'关注'},
    {...shape, id:'m3', x:4, label:'同一链接，一份证据'},
    {type:'connector', id:'m4', from:'m1', to:'m3'},
    {type:'connector', id:'m5', from:'m2', to:'m3'},
  ]};
  return run({operation:'create', message:'one', key:'diagram', document});
}

const intro = {objects:['m1','m2'], caption:'同一个回答可以通过不同渠道被发现。'};
const conclusion = caption => ({objects:['m3','m4','m5'], caption});

function decisions(spec, empty = {}) {
  return {model:'fixture', answers:Object.fromEntries(Object.keys(spec.questions).map(name => {
    const p = empty[name] ?? 0.01;
    return [name, {choice:p > 0.5 ? 'empty' : 'content', probabilities:{empty:p,content:1-p,unclear:0}}];
  }))};
}

test('one semantic review can reject a missed action or allow a useful arrow caption before the immutable insert', async t => {
  const dir = workspace(t), run = req => boardOperation(dir, 'private-chat', req);
  const board = diagram(run), calls = [];
  const judge = async spec => {
    calls.push(spec);
    return decisions(spec, calls.length === 1 ? {step2:0.99} : {});
  };
  const submit = caption => checkedBoardOperation(dir, 'private-chat', {operation:'replay', id:board.id, revision:1,
    steps:[intro,conclusion(caption)], captionReview:{status:'checked'}}, 'assistant', judge);
  await assert.rejects(submit('我们需要画一个方框。'), e => e.status === 400 && /第 2 步/.test(e.message));
  assert.equal(run({operation:'read',id:board.id}).replayId,board.replayId);
  assert.deepEqual(Object.keys(calls[0].questions), ['step1','step2']);
  assert.ok(calls[0].state.steps.step2.labels.includes('推荐 → 同一链接，一份证据'));
  assert.doesNotMatch(JSON.stringify(calls[0]), /private-chat|geometry|revision/);
  assert.doesNotMatch(JSON.stringify(calls[0].questions), /我们需要画一个方框/);
  const caption = '箭头指向两个入口最终打开的同一篇原文。';
  const saved = await submit(caption);
  assert.equal(saved.captionReview.status,'checked');
  assert.equal(saved.captionReview.reviewed,2);
  assert.equal((await submit(caption)).replayId,saved.replayId);
  assert.equal(calls.length,2);
});

test('tutorials and invalid plans stay local, uncertain or unavailable judgments do not veto submission', async t => {
  const dir = workspace(t), run = req => boardOperation(dir, 'main', req);
  for (const mode of ['tutorial','unavailable','uncertain']) {
    const board = diagram(req => run({...req,key:mode}));
    let calls = 0;
    const check = req => checkedBoardOperation(dir,'main',{operation:'replay', id:board.id, revision:1,...req},
      'assistant', async spec => {
        calls++;
        if (mode === 'unavailable') throw Error('timeout');
        return decisions(spec,{step2:0.6});
      });
    const steps = [intro, conclusion('画一个方框。')];
    await assert.rejects(check({steps:steps.toReversed()}), /依赖/);
    const result = await check({steps, purpose:mode === 'tutorial' ? 'drawing-tutorial' : undefined});
    assert.equal(calls,mode === 'tutorial' ? 0 : 1);
    if (mode === 'tutorial') assert.equal(result.captionReview,undefined);
    else {
      assert.equal(result.captionReview.status, mode === 'unavailable' ? 'unavailable' : 'checked');
      assert.deepEqual(result.captionReview.uncertain,[2]);
    }
  }
});

test('long scripts keep absolute step numbers and share one deadline across batches', async t => {
  const dir = workspace(t), run = req => boardOperation(dir,'main',req);
  const board = diagram(run), calls = [];
  const steps = [intro, conclusion('不同入口共享一份证据。'),
    ...Array.from({length:11}, () => ({caption:'因此需要去重。'}))];
  const result = await checkedBoardOperation(dir,'main',{operation:'replay',id:board.id,revision:1,steps},
    'assistant', async (spec,signal) => {
      calls.push({spec,signal});
      return decisions(spec,{step13:0.7});
    });
  assert.equal(calls.length,2);
  assert.equal(calls[0].signal,calls[1].signal);
  assert.deepEqual(Object.keys(calls[1].spec.questions), ['step13']);
  assert.ok(calls[1].spec.state.steps.step12);
  assert.deepEqual(result.captionReview.uncertain,[13]);
});

test('3D preflight releases the write lock, rechecks revisions and skips unchanged narration and browser edits', async t => {
  const dir = workspace(t), run = req => boardOperation(dir, 'main', req);
  const {id,document} = run({operation:'create',message:'scene',key:'garden',preset:'spatial'});
  const {state,lines} = document.spatial;
  let calls = 0;
  const judge = async spec => {
    calls++;
    if (calls === 1) run({operation:'save',id,baseRevision:1,
      document:{...run({operation:'read',id}).document,title:'并发修改'}});
    return decisions(spec);
  };
  const save = (baseRevision, author='assistant') => checkedBoardOperation(dir,'main',
    {operation:'save',id,baseRevision,document},author,judge);
  const clip = document.spatial.recording = {title:'庭院',start:state,lines,duration:2,
    frames:[{t:2,ease:0,label:'绘制空间笔迹',patch:{}}],
    steps:[{endMs:1000,caption:'庭院入口朝南。'},{endMs:2000,caption:'东侧更凉爽。'}]};
  await assert.rejects(save(1), e => e.status === 409);
  assert.equal(run({operation:'read',id}).document.title,'并发修改');
  assert.equal((await save(2)).captionReview.reviewed,2);
  clip.steps[0].endMs = 1200;
  assert.equal((await save(3)).revision,4);
  clip.steps[1].caption = '庭院西侧更凉爽。';
  assert.equal((await save(4,'user')).revision,5);
  assert.equal(calls,2);
});

test('automatic diagrams keep drawing order but never manufacture spoken instructions', t => {
  const run = setup(t), board = diagram(run);
  const {steps} = run({operation:'readReplay', id:board.replayId});
  assert.deepEqual(steps.flatMap(s => s.objects), ['m1','m2','m3','m4','m5']);
  assert.deepEqual(steps.map(s => s.caption), ['', '']);
});

test('reject action-only narration before reserving the first replay, allow explanation with cues', t => {
  const run = setup(t), board = diagram(run);
  const submit = caption => run({operation:'replay', id:board.id, revision:1, steps:[intro, conclusion(caption)]});
  for (const caption of [
    '画出矩形“推荐”，画出矩形“关注”。',
    '画个框，上面写着“推荐”。',
    '在左边画一个绿色的方框。',
    '从推荐画箭头指向同一链接，一份证据，从关注画箭头指向同一链接，一份证据。',
    '画一个框，然后从 A 到 B 画一条箭头。',
    '推荐、关注、同一链接，一份证据。',
    '依次画出第1至第3笔。',
  ]) assert.throws(() => submit(caption), e => e.status === 400 && /第 2 步/.test(e.message), caption);
  assert.equal(run({operation:'read', id:board.id}).replayId, board.replayId);
  const caption = '从推荐画箭头指向原文，表示两个入口对应同一份证据。';
  const {replayId} = submit(caption);
  assert.equal(run({operation:'readReplay', id:replayId}).steps[1].caption, caption);
  assert.equal(submit(caption).replayId, replayId);
});

test('a guiding phrase, short formula or poem can be meaningful speech', t => {
  const run = setup(t), verse = '夜发清溪向三峡。';
  const {id} = run({operation:'create', message:'one', key:'writing', document:{title:'讲稿',
    marks:[{id:'mt', type:'text', text:verse, x:0, y:0}]}});
  const steps = [{objects:['mt'], caption:verse}, {caption:'∠AOB=20°。'},
    {caption:'箭头指向东，表示水流从西向东。'}];
  const {replayId} = run({operation:'replay', id, revision:1, steps});
  const replay = run({operation:'readReplay', id:replayId});
  assert.deepEqual(replay.steps.map(s => s.caption), steps.map(s => s.caption));
});

test('drawing tutorials may teach individual operations and still obey dependency checks', t => {
  const run = setup(t), {id} = diagram(run);
  const steps = [intro, conclusion('画出矩形，从推荐画箭头指向原文。')];
  const tutorial = {operation:'replay', id, revision:1, purpose:'drawing-tutorial', steps};
  assert.throws(() => run({...tutorial, steps:steps.toReversed()}), /依赖/);
  const {replayId} = run(tutorial);
  assert.equal(run({operation:'readReplay', id:replayId}).steps[1].caption, steps[1].caption);
});

test('spatial recordings keep their timeline, including chapters attached by direct save', t => {
  const run = setup(t);
  const board = run({operation:'create', preset:'spatial', key:'scene', message:'one'});
  const {id, document} = board;
  const {state, lines} = document.spatial;
  const recording = document.spatial.recording = {title:'庭院', start:state, lines, duration:2, frames:[
    {t:1, ease:0, label:'放置第一件物品', patch:{}},
    {t:2, ease:0, label:'绘制空间笔迹', patch:{}},
  ]};
  const save = (baseRevision, purpose) => run({operation:'save', id, baseRevision, document, purpose});
  const silent = save(1);
  assert.deepEqual(run({operation:'readReplay', id:silent.replayId}).steps, [
    {startMs:0,durationMs:1000,caption:''}, {startMs:1000,durationMs:1000,caption:''},
  ]);
  recording.steps = [{endMs:2000, caption:'绘制空间笔迹'}];
  assert.throws(() => save(2), /第 1 步/);
  assert.equal(run({operation:'read', id}).revision, 2);
  save(2, 'drawing-tutorial');
  document.title = '新的标题';
  assert.equal(save(3).revision, 4, 'an unrelated edit must preserve an existing script');
});
