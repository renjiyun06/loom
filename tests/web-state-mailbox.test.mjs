import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createStateMailbox} from '../src/web/server.mjs';

async function until(check) {
  const deadline = performance.now() + 2000;
  do {
    const value = await check();
    if (value) return value;
    await delay(5);
  } while (performance.now() < deadline);
  assert.fail('the mailbox command did not arrive');
}

async function fixture(t) {
  const temporaryRoot = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temporaryRoot, 'loom-web-state-'));
  assert.equal(path.dirname(directory), temporaryRoot);
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const inbox = path.join(directory, 'mailbox');
  const outbox = path.join(directory, 'results');
  await Promise.all([fs.mkdir(inbox), fs.mkdir(outbox)]);
  const setRuntime = (status, sessionControl) => fs.writeFile(path.join(directory, 'runtime-status.json'),
    JSON.stringify({status, sessionControl}));
  const command = epoch => `state-web-${epoch}.st`;
  const receipt = epoch => path.join(outbox, `state-web-${epoch}.json`);
  const commands = async () => (await fs.readdir(inbox)).filter(name => name.endsWith('.st')).sort();
  const waitForCommand = epoch => until(async () => (await commands()).includes(command(epoch)));
  const finish = async (epoch, value) => {
    await fs.writeFile(receipt(epoch), JSON.stringify({ok: true, value}));
    await fs.unlink(path.join(inbox, command(epoch)));
  };
  return {directory, setRuntime, command, receipt, commands, waitForCommand, finish};
}

const timings = {timeout: 300, pollInterval: 10, retryInterval: 25};

test('state retries share one mailbox slot and discard a late result before reading fresh state', async t => {
  const gt = await fixture(t);
  await gt.setRuntime('ready', 'first');
  const read = createStateMailbox(gt.directory, timings);
  const initial = read();
  assert.equal(read(), initial);
  await gt.waitForCommand('first');
  await assert.rejects(initial, {status: 504, code: 'gt_state_timeout'});
  await assert.rejects(read(), {status: 504, code: 'gt_state_timeout'});
  assert.deepEqual(await gt.commands(), [gt.command('first')]);

  // Reopening the web process in the same GT epoch also adopts its existing slot.
  const reopened = createStateMailbox(gt.directory, timings);
  const recovered = reopened();
  await fs.writeFile(gt.receipt('first'), '{"ok":true,"value":{"old":true}}');
  await delay(35);
  assert.deepEqual(await gt.commands(), [gt.command('first')]);
  await fs.unlink(path.join(gt.directory, 'mailbox', gt.command('first')));
  await gt.waitForCommand('first');
  await gt.finish('first', {fresh: true});
  assert.deepEqual(await recovered, {fresh: true});
  assert.deepEqual(await gt.commands(), []);
});

test('state backpressure resets only when a new runtime becomes ready', async t => {
  const gt = await fixture(t);
  await gt.setRuntime('ready', 'first');
  const read = createStateMailbox(gt.directory, timings);
  await assert.rejects(read(), {status: 504, code: 'gt_state_timeout'});
  await gt.setRuntime('starting');
  await assert.rejects(read(), {status: 503, code: 'gt_not_ready'});
  assert.deepEqual(await gt.commands(), [gt.command('first')]);

  await gt.setRuntime('ready', 'second');
  const updated = read();
  await gt.waitForCommand('second');
  await gt.finish('first', {old: true});
  await gt.finish('second', {fresh: true});
  assert.deepEqual(await updated, {fresh: true});
  assert.deepEqual(await gt.commands(), []);
});

test('overview can reuse a receipt that arrived after its mailbox deadline', async t => {
  const gt = await fixture(t);
  await gt.setRuntime('ready', 'first');
  const read = createStateMailbox(gt.directory, {...timings, acceptLate: true});
  await assert.rejects(read(), {status: 504, code: 'gt_state_timeout'});
  assert.deepEqual(await gt.commands(), [gt.command('first')]);

  const resumed = read();
  await gt.finish('first', {late: true});
  assert.deepEqual(await resumed, {late: true});
  assert.deepEqual(await gt.commands(), []);
});
