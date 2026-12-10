import { getConfiguredWebApiBaseUrl } from '@/services/runtime';
import { createRequestTimeoutSignal } from './timeout-signal';

export function getRpcBaseUrl(): string {
  // Desktop keeps a relative base so installRuntimeFetchPatch() can resolve the
  // latest sidecar port per request instead of freezing a stale module-load port.
  return getConfiguredWebApiBaseUrl() || '';
}

export function rpcFetch(...args: Parameters<typeof fetch>): ReturnType<typeof fetch> {
  const [input, init] = args;
  return globalThis.fetch(input, {
    ...init,
    signal: createRequestTimeoutSignal(input, init, 120_000),
  });
}

// Only the local news server sets this header. Reuse the caller's normal RPC
// and credentials: the saved job is retrieved by the same prompt identity.
export async function waitForLocalNews(send: () => Promise<Response>, signal?: AbortSignal | null): Promise<Response> {
  const deadline = Date.now() + 100_000;
  let response = await send();
  while (response.ok && response.headers.get('X-Loom-Text-Pending') === '1' && Date.now() < deadline) {
    await response.body?.cancel();
    await new Promise(resolve => setTimeout(resolve, 1500));
    signal?.throwIfAborted();
    response = await send();
  }
  return response;
}

export function createLazyClient<T>(factory: () => T): () => T {
  let client: T | undefined;
  return () => {
    client ??= factory();
    return client;
  };
}

export function getRpcErrorStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}
