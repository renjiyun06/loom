import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {boardOperation} from '../src/tools/chat-boards.mjs';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-captions-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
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
