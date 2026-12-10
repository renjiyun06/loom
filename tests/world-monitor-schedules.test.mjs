import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {nextTick, runSchedules, schedules} from '../src/tools/world-monitor-schedules.mjs';
import {checkPublicRead, publicSections} from '../third_party/worldmonitor/scripts/_loom-public-data.mjs';

test('schedules resolve to installed scripts and preserve UTC slot boundaries', () => {
  const base = new URL('../third_party/worldmonitor/', import.meta.url);
  const manifest = name => JSON.parse(fs.readFileSync(new URL('scripts/' + name, base)));
  const jobs = schedules(manifest('railway-services.json'),manifest('railway-native-autodeploy-fleet.json'));
  assert.equal(new Set(jobs.map(j => j.name)).size, jobs.length);
  for (const {entry,cron} of jobs) {
    assert.ok(fs.existsSync(new URL(entry,base)), entry);
    assert.ok(nextTick(cron,0) > 0);
  }
  for (const [cron,after,expected] of [
    ['*/15 * * * *','2026-12-31T23:59Z','2027-01-01T00:00Z'],
    ['0 */6 * * *','2026-12-10T06:00Z','2026-12-10T12:00Z'],
    ['0 6 5 * *','2026-12-05T06:00Z','2027-01-05T06:00Z'],
    ['0 18 * * 4','2026-12-10T18:00Z','2026-12-17T18:00Z'],
  ]) assert.equal(nextTick(cron,Date.parse(after)), Date.parse(expected));
});

test('recovery runs an interrupted job once and leaves healthy future jobs alone', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'loom-wm-schedule-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'schedules.json');
  const cron = '*/15 * * * *';
  const nextAt = nextTick(cron,Date.now());
  fs.writeFileSync(file,JSON.stringify({a:{cron,state:'running',nextAt},b:{cron,state:'finished',nextAt}}));
  const controller = new AbortController();
  const seen = [];
  async function run(job) {
    seen.push(job.name);
    assert.equal(JSON.parse(fs.readFileSync(file)).a.state,'running');
    setImmediate(() => controller.abort());
    return 0;
  }
  await assert.rejects(runSchedules(['a','b'].map(name => ({name,cron})),file,run,controller.signal,() => {}),{name:'AbortError'});
  assert.deepEqual(seen,['a']);
  const result = JSON.parse(fs.readFileSync(file));
  assert.equal(result.a.state,'finished');
  assert.ok(result.a.nextAt > result.a.finishedAt);
  assert.equal(result.b.nextAt,nextAt);
});

test('local mixed bundles admit explicitly selected sections', () => {
  const sections = [{label:'Reservoir-Levels'},{label:'Unknown'}];
  assert.deepEqual(publicSections('climate',sections),[sections[0]]);
  assert.deepEqual(publicSections('unknown',sections),[]);
  assert.deepEqual(publicSections('Canada',[{label:'TTC-Alerts'}]),[{label:'TTC-Alerts'}]);
});

test('missing observations and failed Redis reads are distinguishable', () => {
  assert.doesNotThrow(() => checkPublicRead(['a','b'],[{result:null},{result:'{}'}]));
  for (const rows of [[],[{error:'unavailable'}],[{}]]) {
    assert.throws(() => checkPublicRead(['a'], rows), /Incomplete/);
  }
});
