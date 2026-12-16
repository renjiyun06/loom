import test from 'node:test';
import assert from 'node:assert/strict';
import {createMachineLoad} from '../src/web/machine-load.mjs';

test('machine gauges share a sample across boards and use CPU deltas only while observed',()=>{
  let time=0, calls=0;
  const read=createMachineLoad({
    clock:()=>time,
    cpu:()=>({total:1000+time*20,idle:300+time*13}),
    counters:()=>{
      calls++;
      return {disk:-0.3,gpu:102,received:20.1,sent:0,private:'excluded'};
    },
  });
  const first=read();
  assert.equal(first.cpu,null);
  assert.equal(first.memory,Math.round(100*first.used/first.capacity));
  assert.equal(first.gpu,100);
  assert.equal(first.disk,0);
  assert.equal(first.received,20);
  assert.equal(first.sent,0);
  assert.equal('private' in first,false);
  time=500;
  assert.equal(read(),first);
  assert.equal(calls,1);
  time=2000;
  assert.equal(read().cpu,35);
  time=12000;
  assert.equal(read().cpu,null);
});

test('unavailable counters and zero activity stay distinguishable',()=>{
  let time=0;
  const read=createMachineLoad({clock:()=>time,cpu:()=>({total:time,idle:time}),
    counters:()=>time===0 ? undefined : {gpu:0,disk:NaN,sent:-5,received:0}});
  assert.equal(read().gpu,null);
  time=2100;
  const next=read();
  assert.equal(next.cpu,0);
  assert.equal(next.gpu,0);
  assert.equal(next.disk,null);
  assert.equal(next.sent,null);
  assert.equal(next.received,0);
});
