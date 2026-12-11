import { PREFERENCE_VARIANTS } from './cloud-preferences-contract';

// The dashboard keeps the active layout in global keys and other tabs in
// edition-specific snapshots. Import both before it decides which edition to boot.
export const layoutKeys = [
  'worldmonitor-variant', 'worldmonitor-panel-layout-variant', 'worldmonitor-panels',
  'panel-order', 'panel-order-bottom', 'panel-order-bottom-set',
  'worldmonitor-panel-spans', 'worldmonitor-panel-col-spans', 'worldmonitor-panel-collapsed',
  'map-height', 'map-height-mode', 'map-split-height', 'map-col-width', 'map-side',
  'map-pinned', 'mobile-map-collapsed', 'worldmonitor-map-mode', 'worldmonitor-layers',
  'worldmonitor-disabled-feeds', 'worldmonitor-disabled-feeds-schema',
  'worldmonitor-free-tier-layer-ownership', 'worldmonitor-free-tier-source-ownership',
  'worldmonitor-theme', 'wm-font-scale', 'wm-font-family',
  'worldmonitor-mission-preset-v1', 'worldmonitor-mission-preset-dismissed-v1',
  // Without these markers, a fresh browser reruns legacy layout resets.
  'worldmonitor-panel-order-v1.9', 'worldmonitor-layout-reset-v2.5',
  'worldmonitor-panel-key-renames-v2.6.8', 'worldmonitor-unified-panels-v1',
  'worldmonitor-happy-panel-fix-v1', 'worldmonitor-tech-insights-top-v1', 'worldmonitor-panel-prune-v1',
  'worldmonitor-free-map-panel-access-v1',
  ...PREFERENCE_VARIANTS.flatMap(variant => [
    'worldmonitor-tabs-v1:' + variant, 'worldmonitor-new-tab-panels-v1:' + variant,
    'worldmonitor-panels-' + variant, 'worldmonitor-layers-' + variant, 'worldmonitor-disabled-feeds-' + variant,
  ]),
];

export type Layout = Record<string, string>;
export type LayoutChange = { key: string; before: string | null; after: string | null };
export type LayoutRequest = { seed: Layout } | { changes: LayoutChange[] };

export function changesBetween(before: Layout, after: Layout): LayoutChange[] {
  return layoutKeys.filter(key => before[key] !== after[key]).map(key => ({
    key, before: before[key] ?? null, after: after[key] ?? null,
  }));
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tabList(value: unknown): value is Array<Record<string, unknown> & {id: string}> {
  return Array.isArray(value) && value.every(tab => object(tab) && typeof tab.id === 'string');
}

// Preserve edits to different panels even though the UI serializes them into
// one JSON object. A stale retry cannot undo an already-committed newer edit.
function mergeValue(before: unknown, after: unknown, current: unknown): unknown {
  if (JSON.stringify(before) === JSON.stringify(current)) return after;
  if (tabList(before) && tabList(after) && tabList(current)) {
    const byId = (tabs: typeof before) => Object.fromEntries(tabs.map(tab => [tab.id, tab]));
    const merged = mergeValue(byId(before), byId(after), byId(current)) as Record<string, unknown>;
    // Preserve the committed order and append newly created tabs in local order.
    return [...new Set([...current, ...after].map(tab => tab.id))]
      .filter(id => Object.prototype.hasOwnProperty.call(merged, id)).map(id => merged[id]);
  }
  if (!object(before) || !object(after) || !object(current)) return current;
  const result = new Map(Object.entries(current));
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const oldValue = Object.prototype.hasOwnProperty.call(before, key) ? before[key] : undefined;
    const newValue = Object.prototype.hasOwnProperty.call(after, key) ? after[key] : undefined;
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
    const merged = mergeValue(oldValue, newValue, result.get(key));
    if (merged === undefined) result.delete(key);
    else result.set(key, merged);
  }
  return Object.fromEntries(result);
}

export function mergeLayout(current: Layout, changes: LayoutChange[]): Layout {
  const result = { ...current };
  for (const {key, before, after} of changes) {
    const stored = result[key] ?? null;
    if (stored === after) continue;
    if (stored === before) {
      if (after === null) delete result[key];
      else result[key] = after;
    } else if (before && after && stored) {
      try {
        const merged = mergeValue(JSON.parse(before), JSON.parse(after), JSON.parse(stored));
        if (object(merged)) result[key] = JSON.stringify(merged);
      } catch { /* Scalar settings use the committed value on conflict. */ }
    }
  }
  return result;
}
