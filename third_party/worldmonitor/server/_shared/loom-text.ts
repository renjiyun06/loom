// Local World Monitor server integration. Only the server receives the bridge
// credential, and only these explicit news operations can submit a job.
export type LoomNewsOperation = 'classify' | 'translate' | 'summarize' | 'synthesize';
const tierNames = new Map([['luna', 'Luna'], ['terra', 'Terra'], ['sol', 'Sol'], ['jev', 'Jev']]);

export function loomTextConfigured(): boolean {
  return Boolean(process.env.LOOM_WM_TEXT_URL || process.env.LOOM_WM_TEXT_TOKEN);
}

export class LoomTextPending extends Error {
  constructor() { super('Loom is processing this news item'); }
}

interface NewsPrompt {
  stage?: string;
  routingPolicy?: { allowedProviders: readonly string[] } | null;
  messages: Array<{ role: string; content: string }>;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  responseFormat?: string | Record<string, unknown>;
  authorizeMiss?: (serializedPrompt: string) => Promise<void>;
  timeoutMs?: number;
  validate?: (text: string) => boolean;
  onProviderAccepted?: () => void;
}

export async function callLoomText(operation: LoomNewsOperation, prompt: NewsPrompt, maxWaitMs = 12_000) {
  const base = new URL(process.env.LOOM_WM_TEXT_URL ?? '');
  const token = process.env.LOOM_WM_TEXT_TOKEN;
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password || !token) {
    throw new Error('Invalid local Loom bridge configuration');
  }
  const jobs = new URL(base.pathname.replace(/\/$/, '') + '/jobs', base.origin);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const deadline = Date.now() + Math.min(prompt.timeoutMs ?? maxWaitMs, maxWaitMs);
  // The bridge deduplicates this exact role-preserving envelope across HTTP
  // requests and restarts. Stop waiting locally without cancelling its work.
  const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  async function request(url: URL | string, init?: {method: string; body: string; headers?: Record<string, string>}, allowMissing = false) {
    try {
      const response = await fetch(url, { ...init, headers: { ...headers, ...init?.headers }, redirect: 'error', signal });
      if (allowMissing && response.status === 404) return null;
      if (!response.ok) throw new Error(`Local Loom bridge returned HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (signal.aborted) throw new LoomTextPending();
      throw error;
    }
  }
  const body = JSON.stringify({ operation, messages: prompt.messages,
    ...(operation === 'classify' && prompt.stage === 'classify-event' && {stage: prompt.stage}),
    ...(operation === 'classify' && prompt.routingPolicy &&
      !prompt.routingPolicy.allowedProviders.includes('openrouter') && {lunaOnly: true}),
    maxTokens: prompt.maxTokens, temperature: prompt.temperature, topP: prompt.topP, responseFormat: prompt.responseFormat });
  let job;
  if (prompt.authorizeMiss) {
    // Admission is caller-scoped even if a different reader already produced this job.
    await prompt.authorizeMiss(body);
    job = await request(jobs.href + '/lookup', { method: 'POST', body }, true);
  }
  if (!job) job = await request(jobs, { method: 'POST', body });
  let jobId: string | undefined;
  while (true) {
    if (typeof job.id !== 'string' || !/^[a-f0-9]{64}$/.test(job.id) || (jobId && job.id !== jobId)) {
      throw new Error('Invalid local Loom job ID');
    }
    jobId = job.id;
    if (job.state === 'done') {
      prompt.onProviderAccepted?.();
      const content = typeof job.content === 'string' ? job.content.trim() : '';
      if (!content || (prompt.validate && !prompt.validate(content))) {
        if (typeof job.content !== 'string' || !Number.isSafeInteger(job.resultVersion)) return null;
        job = await request(`${jobs.href}/${jobId}/reject`, { method: 'POST',
          headers: { 'If-Match': JSON.stringify(String(job.resultVersion)) },
          body: JSON.stringify({ content: job.content }) });
        continue;
      }
      const tier = tierNames.get(job.tier);
      return { content, provider: 'loom', model: tier ? 'Loom · ' + tier : 'Loom', tokens: 0 };
    }
    if (job.state !== 'queued' && job.state !== 'running') throw new Error('Local Loom job did not complete');
    if (Date.now() + 500 >= deadline) throw new LoomTextPending();
    await new Promise(resolve => setTimeout(resolve, 500));
    job = await request(`${jobs.href}/${jobId}`);
  }
}
