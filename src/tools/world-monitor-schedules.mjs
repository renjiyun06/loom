import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

// Use the deployment manifest's UTC expression where supplied. Some Railway
// services configure their cadence in the dashboard, outside the repository.
const localCadences = {
  'cross-source-signals':'*/15 * * * *', 'bundle-regional':'0 */6 * * *',
  'commodity-quotes':'*/30 * * * *', 'market-quotes':'*/15 * * * *', 'crypto-sectors':'0 * * * *',
  'service-statuses':'*/30 * * * *', 'fx-yoy':'30 6 * * *', 'aaii-sentiment':'0 18 * * 4',
  'bundle-climate':'0 */6 * * *', 'bundle-health':'30 */6 * * *', 'bundle-energy-sources':'0 */6 * * *',
  'bundle-ecb-eu':'0 17 * * *', 'bundle-relay-backup':'15 */6 * * *', 'bundle-resilience':'0 * * * *',
  'bundle-resilience-energy-v2':'0 6 * * *',
  'cii-economic-stress':'0 * * * *',
  'regulatory-actions':'15 * * * *', 'cot':'0 22 * * 5','earnings-calendar':'0 */12 * * *',
  'economic-calendar':'15 */12 * * *','electricity-prices':'30 */6 * * *','ember-electricity':'15 5 * * *',
  'fear-greed':'0 */6 * * *','fuel-prices':'30 7 * * 1','fx-rates':'0 6 * * *',
  research:'10 * * * *','bundle-imf-extended':'0 5 2 * *',
};
const manifestJobs = [
  'economy','media-framing','fred-rates','market-breadth','trade-flows','supply-chain-trade',
  'comtrade-bilateral-hs4','comtrade-bilateral-hs4-ext','imd-cyclone-marine','bundle-canada',
  'bundle-macro','bundle-market-backup','bundle-yield-curves','bundle-static-ref-heavy','bundle-resilience-recovery',
  'bundle-regional-energy',
];
// Prime the main public inputs once on first installation. Subsequent
// service starts resume the persisted clocks. Calendar-specific jobs keep
// their upstream slots even on an empty installation.
const initialInputs = ['market-quotes','commodity-quotes','cross-source-signals','service-statuses',
  'bundle-market-backup','bundle-energy-sources','bundle-climate','bundle-health','bundle-regional-energy',
  'bundle-resilience','imd-cyclone-marine','media-framing','regulatory-actions','economic-calendar',
  'fx-rates','fear-greed','research'];

function values(field, lo, hi) {
  if (!/^(?:\*|\*\/[1-9]\d*|\d+(?:,\d+)*)$/.test(field)) throw new Error('Unsupported cron field ' + field);
  const result = field.startsWith('*') ? Array.from({length:hi-lo+1}, (_,i) => lo+i)
    .filter(n => (n-lo) % Number(field.split('/')[1] ?? 1) === 0) : field.split(',').map(Number);
  if (result.some(n => n < lo || n > hi)) throw new Error('Invalid cron value ' + field);
  return result.sort((a,b) => a-b);
}

export function nextTick(expression, after) {
  const fields = expression.split(/\s+/);
  if (fields.length !== 5 || (fields[2] !== '*' && fields[4] !== '*')) throw new Error('Unsupported cron ' + expression);
  const [minutes,hours,dates,months,weekdays] = [[0,59],[0,23],[1,31],[1,12],[0,6]]
    .map(([lo,hi], i) => values(fields[i], lo, hi));
  const day = new Date(after);
  day.setUTCHours(0,0,0,0);
  for (let offset = 0; offset <= 366; offset++, day.setUTCDate(day.getUTCDate()+1)) {
    if (!dates.includes(day.getUTCDate()) || !months.includes(day.getUTCMonth()+1) || !weekdays.includes(day.getUTCDay())) continue;
    for (const hour of hours) for (const minute of minutes) {
      const at = day.getTime() + (hour*60+minute)*60000;
      if (at > after) return at;
    }
  }
  throw new Error('No matching UTC date for ' + expression);
}

export function schedules(manifest, fleet) {
  const deployed = new Set(fleet.services.map(service => service.name));
  return [...Object.keys(localCadences), ...manifestJobs].map(name => {
    const service = manifest.find(row => row.service === 'seed-' + name);
    if (!service && !deployed.has('seed-' + name) && !['cross-source-signals','cii-economic-stress'].includes(name))
      throw new Error('Missing deployment entry for ' + name);
    const cron = service?.cronSchedule || localCadences[name];
    if (!cron) throw new Error('Missing schedule for ' + name);
    const entry = service?.entry || 'scripts/seed-' + name + '.mjs';
    const timeout = name === 'bundle-regional' ? 90*60000 : name.startsWith('bundle-') ? 30*60000 :
      name === 'media-framing' ? 28*60000 : 12*60000;
    return {name, entry, cron, timeout};
  });
}

export async function runSchedules(jobs, file, execute, signal, log) {
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
  const records = {};
  const active = new Map();
  const save = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(records, null, 2));
    fs.renameSync(file + '.tmp', file);
  };
  for (const {name,cron} of jobs) {
    const prior = saved[name];
    const now = Date.now();
    const next = nextTick(cron, now);
    const slot = initialInputs.indexOf(name);
    records[name] = prior?.cron === cron && Number.isFinite(prior.nextAt) ? {...prior} :
      {cron, nextAt:slot < 0 ? next : Math.min(next, now + slot*15_000), state:'waiting'};
    if (records[name].state === 'running') Object.assign(records[name], {state:'interrupted', nextAt:now});
  }
  save();
  try {
    while (!signal.aborted) {
      const due = jobs.filter(({name}) => !active.has(name) && records[name].nextAt <= Date.now())
        .sort((a,b) => records[a.name].nextAt - records[b.name].nextAt);
      for (const job of due.slice(0, 4-active.size)) {
        const row = records[job.name];
        Object.assign(row, {state:'running', startedAt:Date.now(), nextAt:nextTick(job.cron,Date.now()), exitCode:null});
        save();
        active.set(job.name, (async () => {
          try {
            row.exitCode = await execute(job);
            row.state = row.exitCode === 0 ? 'finished' : 'failed';
          } catch (error) {
            row.state = 'failed';
            log(job.name + ': ' + error.message);
          } finally {
            row.finishedAt = Date.now();
            if (signal.aborted) Object.assign(row,{state:'interrupted', nextAt:row.finishedAt});
            else row.nextAt = nextTick(job.cron,row.finishedAt);
            active.delete(job.name);
            save();
          }
        })());
      }
      await delay(2000, null, {signal});
    }
  } finally {
    await Promise.allSettled([...active.values()]);
  }
}
