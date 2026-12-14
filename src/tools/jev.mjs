// The Node process owns the credential. Callers supply only data and typed questions.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './paths.mjs';
import {recordDecision} from './decision-usage.mjs';

export const model = 'typesafe/jev-1.14';
const endpoint = 'https://openrouter.ai/api/alpha/decisions';
const probability = p => Number.isFinite(p) && p >= 0 && p <= 1;

export function validAnswer(question, answer) {
  if (!answer || answer.type !== question.type) return false;
  if (answer.type === 'noul') return probability(answer.noul);
  if (answer.type === 'score') return Number.isFinite(answer.score);
  if (answer.type !== 'choice' || !Object.hasOwn(question.criteria, answer.choice)) return false;
  const values = Object.keys(question.criteria).map(key => answer.probabilities?.[key]);
  // The provider rounds probabilities, so allow half a percentage point per option.
  return values.every(probability) && Math.max(...values) === answer.probabilities[answer.choice] &&
    Math.abs(values.reduce((a,b) => a+b, 0)-1) <= 0.005*values.length + 1e-6;
}

export async function decide({state, questions}, {directory = root, fetchImpl = fetch, source = 'general',
  signal = AbortSignal.timeout(5000)} = {}) {
  const entries = Object.entries(questions ?? {});
  if (state == null || !entries.length || entries.some(([name, q]) => !name || !q?.instructions?.trim?.() ||
      !['choice', 'noul', 'score'].includes(q.type) || (q.type !== 'noul' && !q.criteria)))
    throw new Error('Jev 需要判断材料和具名的 choice、noul 或 score 问题。');
  const file = path.join(directory, 'state/worldmonitor/private/openrouter-embeddings.key');
  let key;
  try { key = fs.readFileSync(file, 'utf8').trim(); } catch { /* do not expose local paths */ }
  if (!key) throw new Error('Jev 无法读取 OpenRouter 密钥。');
  const body = JSON.stringify({model, state: typeof state === 'string' ? state : JSON.stringify(state), questions});
  const start = Date.now();
  let response, result, valid = false;
  if (signal.aborted) throw new Error('Jev 判断超时。');
  try {
    response = await fetchImpl(endpoint, {
      method:'POST', redirect:'error', signal, body,
      headers:{Authorization:'Bearer ' + key, 'Content-Type':'application/json', 'X-Title':'Loom'},
    });
    if (response.ok) {
      result = await response.json();
      valid = entries.every(([name, q]) => validAnswer(q, result?.answers?.[name]));
    }
    else await response.body?.cancel();
  } catch {
    throw new Error(signal.aborted ? 'Jev 判断超时。' : 'Jev 请求失败或响应无效。');
  } finally {
    try {
      recordDecision(directory, {source, judgments:valid ? entries.length : 0, cost:result?.usage?.cost,
        elapsedMs:Date.now()-start, timedOut:signal.aborted && signal.reason?.name === 'TimeoutError'});
    } catch { console.error('无法记录 Jev 用量。'); }
  }
  if (!response.ok) throw new Error('Jev 请求失败（HTTP ' + response.status + '）。');
  if (!valid)
    throw new Error('Jev 未返回完整有效的判断结果。');
  return {model:result.model ?? model, answers:result.answers, elapsedMs:Date.now()-start, cost:result.usage?.cost};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const spec = JSON.parse(fs.readFileSync(0, 'utf8'));
    console.log(JSON.stringify(await decide(spec)));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Jev 请求格式无效。' : error.message);
    process.exitCode = 1;
  }
}
