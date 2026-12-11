import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesBetween, mergeLayout } from '../shared/loom-layout';

test('concurrent browsers retain independent panel edits, including after retry', () => {
  const key = 'worldmonitor-panels';
  const base = { [key]: JSON.stringify({ github: {enabled: false}, map: {enabled: true} }) };
  const showGitHub = changesBetween(base, { [key]: JSON.stringify({github: {enabled: true}, map: {enabled: true}}) });
  const hideMap = changesBetween(base, { [key]: JSON.stringify({github: {enabled: false}, map: {enabled: false}}) });
  const result = mergeLayout(mergeLayout(base, showGitHub), hideMap);
  assert.deepEqual(JSON.parse(result[key]!), {github: {enabled: true}, map: {enabled: false}});
  assert.deepEqual(mergeLayout(result, hideMap), result);
});

test('removing a layout setting survives a stale retry, and unrelated storage is excluded', () => {
  const base = { 'map-side': 'left', 'panel-order': '["github"]' };
  const changes = changesBetween(base, {'map-side': 'right', 'unrelated-secret': 'private'});
  assert.deepEqual(mergeLayout(base, changes), {'map-side': 'right'});
  assert.deepEqual(mergeLayout({'map-side': 'right', 'panel-order': '["tech"]'}, changes),
    {'map-side': 'right', 'panel-order': '["tech"]'});
});

test('renaming different dashboard tabs in two browsers retains both edits', () => {
  const key = 'worldmonitor-tabs-v1:tech';
  const layout = (a: string, b: string) => ({[key]: JSON.stringify({
    tabs: [{id: 'a', name: a}, {id: 'b', name: b}], activeTabId: 'a',
  })});
  const base = layout('A', 'B');
  const result = mergeLayout(layout('GitHub', 'B'), changesBetween(base, layout('A', 'Status')));
  assert.deepEqual(JSON.parse(result[key]!), JSON.parse(layout('GitHub', 'Status')[key]!));
});
