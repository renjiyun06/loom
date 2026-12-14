import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const filename = directory => path.join(directory, 'state', 'decisions', 'usage.sqlite');
const shanghaiDay = time => new Date(time + 8*3600000).toISOString().slice(0,10);
export const decisionSources = ['board','world-event','world-framing','zhihu-recommend','x-watch','general'];

// A single upsert shared by the short-lived GT commands and long-lived news service.
// No prompts, model outputs, account identifiers or credentials are stored here.
export function recordDecision(directory, {source, judgments, elapsedMs, cost, timedOut}, now = Date.now()) {
  const file = filename(directory);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS usage (
        day TEXT, source TEXT, since INTEGER, calls INTEGER, judgments INTEGER,
        failures INTEGER, timeouts INTEGER, elapsed INTEGER, nanos INTEGER, unpriced INTEGER,
        PRIMARY KEY(day,source)
      ) WITHOUT ROWID`);
    const known = Number.isFinite(cost) && cost >= 0;
    db.prepare(`INSERT INTO usage VALUES (?,?,?,1,?,?,?,?,?,?)
      ON CONFLICT(day,source) DO UPDATE SET calls=calls+1, judgments=judgments+excluded.judgments,
        failures=failures+excluded.failures, timeouts=timeouts+excluded.timeouts,
        elapsed=elapsed+excluded.elapsed, nanos=nanos+excluded.nanos, unpriced=unpriced+excluded.unpriced`)
      .run(shanghaiDay(now), decisionSources.includes(source) ? source : 'general', now, judgments,
        Number(!judgments), Number(timedOut), elapsedMs, known ? Math.round(cost*1e9) : 0, Number(!known));
  } finally { db.close(); }
}

function totals() {
  return {calls:0, judgments:0, failures:0, timeouts:0, elapsedMs:0, cost:0, unpriced:0};
}

export function decisionUsage(directory, now = Date.now()) {
  const day = shanghaiDay(now), file = filename(directory);
  const stats = {since:null, day, today:totals(), month:totals(), total:totals(),
    sources:decisionSources.map(id => ({id, today:totals(), month:totals(), total:totals()}))};
  if (!fs.existsSync(file)) return stats;
  const db = new DatabaseSync(file, {readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=250');
    for (const row of db.prepare('SELECT * FROM usage').iterate()) {
      stats.since = Math.min(stats.since ?? Infinity, row.since);
      const group = stats.sources.find(s => s.id === row.source);
      for (const item of [stats,group]) {
        if (!item) continue;
        const add = t => {
          for (const key of ['calls','judgments','failures','timeouts','unpriced']) t[key] += row[key];
          t.elapsedMs += row.elapsed;
          t.cost += row.nanos;
        };
        add(item.total);
        if (row.day.slice(0,7) === day.slice(0,7)) add(item.month);
        if (row.day === day) add(item.today);
      }
    }
    for (const group of [stats,...stats.sources])
      for (const period of [group.today,group.month,group.total]) period.cost /= 1e9;
    return stats;
  } finally { db.close(); }
}
