import {spawn} from 'node:child_process';
import {cpus, freemem, totalmem} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const percent = n => Number.isFinite(n) ? Math.min(100,Math.max(0,Math.round(n))) : null;
const rate = n => Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
const expiry = 8000;

function cpuTime() {
  let idle = 0, total = 0;
  for (const {times} of cpus()) {
    idle += times.idle;
    total += times.user + times.sys + times.nice + times.idle + times.irq;
  }
  return {idle,total};
}

// One worker per web process, not one PowerShell invocation per tick or tab.
// CPU and RAM are available independently of optional Windows counters.
function windowsCounters() {
  let worker, latest, timer, started = -Infinity;
  function stop() {
    const child = worker;
    worker = latest = undefined;
    child?.kill();
  }
  function start() {
    started = performance.now();
    const child = worker = spawn(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-File',join(import.meta.dirname,'machine-load.ps1')],
      {windowsHide:true, stdio:['pipe','pipe','ignore']});
    const clear = () => { if (worker === child) stop(); };
    child.on('error',clear);
    child.once('close',clear);
    child.stdin.on('error',clear);
    const lines = createInterface({input:child.stdout});
    lines.on('line',line=>{
      if (worker !== child) return;
      try {
        const {gpu,disk,received,sent} = JSON.parse(line);
        latest = {time:performance.now(),gpu,disk,received,sent};
      } catch { /* Discard diagnostics, never forward child output. */ }
      child.stdin.write('next\n');
    });
  }
  return now=>{
    if (process.platform !== 'win32' || !process.env.SystemRoot) return;
    if (worker && now - (latest?.time ?? started) > expiry * 2) stop();
    if (!worker && now - started > expiry) start();
    clearTimeout(timer);
    timer = setTimeout(stop, expiry);
    timer.unref();
    if (latest && now - latest.time < expiry) return latest;
  };
}

export function createMachineLoad({clock=()=>performance.now(), cpu=cpuTime, counters=windowsCounters()}={}) {
  let previous, result;
  return () => {
    const now = clock();
    if (previous && now - previous.time < 750) return result;
    const {total,idle} = cpu();
    const ready = previous && now - previous.time < expiry && total > previous.total && idle >= previous.idle;
    const busy = ready ? percent(100 * (1 - (idle-previous.idle)/(total-previous.total))) : null;
    previous = {time:now,total,idle};
    const capacity = totalmem(), used = capacity - freemem();
    const {gpu,disk,received,sent} = counters(now) ?? {};
    result = {cpu:busy, memory:percent(100 * used/capacity), used, capacity,
      gpu:percent(gpu), disk:percent(disk), received:rate(received), sent:rate(sent)};
    return result;
  };
}

export const machineLoad = createMachineLoad();
