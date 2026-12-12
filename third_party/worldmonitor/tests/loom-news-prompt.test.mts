import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { callLLM } from '../scripts/seed-insights.mjs';
import { callLoomText } from '../server/_shared/loom-text.ts';
import { classifyEvent } from '../server/worldmonitor/intelligence/v1/classify-event.ts';
import { __setTranslateBudgetLimiterForTests, summarizeArticle } from '../server/worldmonitor/news/v1/summarize-article.ts';

const settings = ['LOOM_WM_TEXT_URL', 'LOOM_WM_TEXT_TOKEN', 'OPENROUTER_API_KEY',
  'OLLAMA_API_URL', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'WORLDMONITOR_VALID_KEYS'] as const;
const original = new Map(settings.map(key => [key, process.env[key]]));
const realFetch = globalThis.fetch;
const ctx = (operator = true) => ({
  request: new Request('http://127.0.0.1:3000', { headers: operator ? { 'X-WorldMonitor-Key': 'unit-operator' } : {} }),
  headers: {}, pathParams: {},
});

describe('Loom news routing', () => {
  const jobId = 'a'.repeat(64);
  let sends: Array<{ operation?: string; stage?: string; lunaOnly?: boolean; messages: unknown; temperature: number; maxTokens?: number; max_tokens?: number; topP?: number; top_p?: number }>;
  let result: string;
  let lookups: number;

  beforeEach(() => {
    for (const key of settings) delete process.env[key];
    process.env.WORLDMONITOR_VALID_KEYS = 'unit-operator';
    process.env.OPENROUTER_API_KEY = 'unit-provider';
    sends = []; result = 'The local library will open on Sundays starting next month.'; lookups = 0;
    const redis = new Map<string, string>();
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === 'cache.test') {
        if (url.pathname.startsWith('/get/')) return Response.json({result: redis.get(decodeURIComponent(url.pathname.slice(5))) ?? null});
        const [cmd, key, value] = JSON.parse(String(init?.body));
        assert.equal(cmd, 'SET');
        redis.set(key, value);
        return Response.json({ result: 'OK' });
      }
      if (url.host === '127.0.0.1:8087') {
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer unit-bridge');
        if (url.pathname === '/jobs/lookup') return sends.length
          ? Response.json({ id: jobId, state: 'done', content: result }) : new Response(null, {status: 404});
        if (url.pathname === '/jobs') {
          sends.push(JSON.parse(String(init?.body)));
          return Response.json({ id: jobId, state: 'queued' }, { status: 202 });
        }
        assert.equal(url.pathname, '/jobs/' + jobId);
        lookups++;
        return Response.json({ id: jobId, state: 'done', content: result });
      }
      if (url.hostname === 'openrouter.ai') {
        if (init?.method !== 'POST') return new Response('', { status: 200 });
        sends.push(JSON.parse(String(init?.body)));
        return Response.json({ choices: [{ message: { content: result }, finish_reason: 'stop' }] });
      }
      throw new Error('Unexpected request to ' + url.host);
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    __setTranslateBudgetLimiterForTests(null);
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  function connect() {
    process.env.LOOM_WM_TEXT_URL = 'http://127.0.0.1:8087';
    process.env.LOOM_WM_TEXT_TOKEN = 'unit-bridge';
  }
  for (const [mode, operation, lang] of [
    ['article', 'summarize', 'en'], ['brief', 'synthesize', 'en'], ['translate', 'translate', 'zh'],
  ] as const) {
    it('preserves the production ' + mode + ' prompt and validates its response', async () => {
      const headlines = ['Library expands its Sunday hours'];
      if (mode === 'brief') headlines.push('City launches a public reading program');
      const input = { provider: 'openrouter', mode, headlines, bodies: ['The new hours begin in January.'],
        geoContext: '', variant: mode === 'translate' ? lang : 'full', lang, systemAppend: 'Retain proper names.' };
      const baseline = await summarizeArticle(ctx(), input);
      assert.equal(baseline.summary, result);
      connect();
      const actual = await summarizeArticle(ctx(), input);
      assert.equal(actual.provider, 'loom');
      assert.equal(actual.summary, result);
      assert.equal(lookups, 1);
      const [before, after] = sends;
      assert.equal(after!.operation, operation);
      assert.deepEqual(after!.messages, before!.messages);
      assert.equal(after!.temperature, before!.temperature);
      assert.equal(after!.maxTokens, before!.max_tokens);
      assert.equal(after!.topP, before!.top_p);
    });
  }
  it('keeps the original classification rubric and rejects an invalid category', async () => {
    result = '{"category":"general","level":"info"}';
    const input = { title: 'City library extends its hours', description: '', country: '', source: '' };
    assert.equal((await classifyEvent(ctx(), input)).classification?.category, 'general');
    connect();
    result = '{"category":"bad","level":"info"}';
    assert.equal((await classifyEvent(ctx(), input)).classification, undefined);
    assert.equal(sends[1]!.operation, 'classify');
    assert.equal(sends[1]!.stage, 'classify-event');
    assert.equal(sends[1]!.lunaOnly, undefined);
    assert.deepEqual(sends[1]!.messages, sends[0]!.messages);
  });
  it('keeps restricted classifications off OpenRouter', async () => {
    connect();
    await callLoomText('classify', {stage:'classify-event', messages:[{role:'user',content:'Library hours'}],
      routingPolicy:{allowedProviders:['loom']}});
    assert.equal(sends[0]!.lunaOnly,true);
  });
  it('resamples an automatic brief through Loom with the original editorial correction', async () => {
    connect();
    const systemPrompt = 'Use the supplied sources. Return the specified JSON.';
    const userPrompt = 'Group the supplied newspaper headlines.';
    const feedback = 'Correct the cited source number.';
    let attempts = 0;
    const completion = await callLLM(null, {
      systemPrompt, userPrompt, maxTokens: 900,
      accept: () => ++attempts === 2,
      rejectionFeedback: () => feedback,
    });
    assert.equal(completion?.provider, 'loom');
    assert.equal(completion?.text, result);
    assert.equal(sends.length, 2);
    for (const [index, send] of sends.entries()) {
      assert.equal(send.operation, 'synthesize');
      assert.equal(send.maxTokens, 900);
      assert.equal(send.temperature, index === 0 ? 0.1 : 0.7);
      assert.deepEqual(send.messages, [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: index === 0 ? userPrompt : userPrompt + '\n\n' + feedback },
      ]);
    }
  });
  it('denies an anonymous premium summary before contacting Loom', async () => {
    connect();
    const result = await summarizeArticle(ctx(false), { provider: 'openrouter', mode: 'article',
      headlines: ['A small library reopens'], bodies: [], geoContext: '', variant: 'full', lang: 'en', systemAppend: '' });
    assert.equal(result.errorType, 'AuthError');
    assert.equal(sends.length, 0);
  });
  it('rejects only the invalid result version and revalidates a newer response', async () => {
    connect();
    const invalid = '  {"category":"unknown","level":"low"}  ';
    let rejects = 0;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/reject')) {
        rejects++;
        assert.equal(new Headers(init?.headers).get('if-match'), '"0"');
        assert.deepEqual(JSON.parse(String(init?.body)), {content: invalid});
        // A concurrent caller already triggered the repair and it completed.
        return Response.json({id: jobId, state: 'done', resultVersion: 1, content:'{"level":"info","category":"general"}'});
      }
      assert.ok(url.endsWith('/jobs'));
      return Response.json({id: jobId, state: 'done', resultVersion: 0, content: invalid});
    };
    const answer = await classifyEvent(ctx(), {title:'Library launches a community music programme',country:'',source:'',description:''});
    assert.equal(rejects, 1);
    assert.equal(answer.classification?.category, 'general');
  });
  it('charges a translation miss once per caller and exact prompt while the result is outstanding', async () => {
    connect();
    process.env.UPSTASH_REDIS_REST_URL = 'https://cache.test';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test';
    const charges: string[] = [];
    __setTranslateBudgetLimiterForTests(async (_scope, limit, _window, identity) => {
      charges.push(identity);
      return { allowed: identity !== '203.0.113.2', limit, reset: 0, degraded: false };
    });
    const request = (ip: string) => ({ ...ctx(false),
      request: new Request('http://127.0.0.1/', {headers: {'x-real-ip': ip}}) });
    const input = { provider: 'openrouter', mode: 'translate', variant:'en', lang:'', systemAppend:'',
      geoContext:'', bodies:[], headlines:['הכנסת אישרה את התקציב'] };
    result = ''; // Validation rejects the attempt; a later poll still needs its admission.
    await Promise.all([1, 2].map(() => summarizeArticle(request('203.0.113.1'), input)));
    assert.deepEqual(charges, ['203.0.113.1', 'global']);
    const denied = await summarizeArticle(request('203.0.113.2'), input);
    assert.equal(denied.errorType, 'RateLimitError');
    result = 'Parliament approved the budget.';
    const retried = await summarizeArticle(request('203.0.113.1'), input);
    assert.equal(retried.summary, result);
    assert.equal(sends.length, 1);
    assert.deepEqual(charges, ['203.0.113.1', 'global', '203.0.113.2']);
  });
});
