import { makeFunctionReference } from 'convex/server';
import { v } from 'convex/values';
import { httpAction, internalMutation, internalQuery, type QueryCtx } from '../../convex/_generated/server';
import { timingSafeEqualStrings } from '../../convex/lib/svixVerify';
import { layoutKeys, mergeLayout, type Layout, type LayoutRequest } from '../../shared/loom-layout';

const identity = { userId: 'loom-local', variant: 'instance' };
const maxLayoutBytes = 800_000;
const encoder = new TextEncoder();

function savedLayout(ctx: QueryCtx) {
  return ctx.db.query('userPreferences').withIndex('by_user_variant',
    index => index.eq('userId', identity.userId).eq('variant', identity.variant)).unique();
}

export const read = internalQuery({
  args: {},
  handler: async ctx => (await savedLayout(ctx))?.data as Layout ?? {},
});

export const save = internalMutation({
  args: { request: v.union(v.object({ seed: v.record(v.string(), v.string()) }),
    v.object({ changes: v.array(v.object({ key: v.string(), before: v.union(v.null(), v.string()),
      after: v.union(v.null(), v.string()) })) })) },
  handler: async (ctx, { request }) => {
    const row = await savedLayout(ctx);
    const original: Layout = row?.data ?? {};
    const keys = 'seed' in request ? Object.keys(request.seed) : request.changes.map(c => c.key);
    if (keys.length > layoutKeys.length || keys.some(key => !layoutKeys.includes(key))) {
      throw new Error('Invalid layout keys');
    }
    if (row && 'seed' in request) return original;
    const data = 'seed' in request ? request.seed : mergeLayout(original, request.changes);
    const json = JSON.stringify(data);
    if (encoder.encode(json).length > maxLayoutBytes) throw new Error('Layout exceeds storage limit');
    if (json !== JSON.stringify(original)) {
      const update = { data, schemaVersion: 1, updatedAt: Date.now(), syncVersion: (row?.syncVersion ?? 0) + 1 };
      if (row) await ctx.db.patch(row._id, update);
      else await ctx.db.insert('userPreferences', { ...identity, ...update });
    }
    return data;
  },
});

const readRef = makeFunctionReference<'query', Record<string, never>, Layout>('layout:read');
const saveRef = makeFunctionReference<'mutation', {request: LayoutRequest}, Layout>('layout:save');

export const exchange = httpAction(async (ctx, request) => {
  const secret = process.env.LOOM_LAYOUT_SECRET;
  if (!secret || !await timingSafeEqualStrings(request.headers.get('authorization') ?? '', 'Bearer ' + secret)) {
    return new Response(null, {status: 403});
  }
  if (request.method === 'GET') return Response.json(await ctx.runQuery(readRef, {}));
  const raw = await request.text();
  if (encoder.encode(raw).length > 2_000_000) return new Response(null, {status: 413});
  let payload: LayoutRequest;
  try { payload = JSON.parse(raw); } catch { return new Response(null, {status: 400}); }
  return Response.json(await ctx.runMutation(saveRef, {request: payload}));
});
