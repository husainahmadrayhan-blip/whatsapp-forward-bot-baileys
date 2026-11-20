'use strict';
const assert = require('assert');
const { PlaywrightSessionQueue } = require('./playwright-session-queue');

(async () => {
  let capacity = 8;
  const started = [];
  const failed = [];
  const queue = new PlaywrightSessionQueue({
    getCapacity: () => capacity,
    maxQueued: 16,
    onTaskError: async (key, error) => failed.push({ key, message: error.message })
  });

  const firstEight = [];
  for (let i = 1; i <= 8; i++) {
    const item = queue.enqueue(`s${i}`, async () => { started.push(`s${i}`); });
    assert.strictEqual(item.queued, false, `session ${i} should start immediately`);
    firstEight.push(item.promise);
  }
  await Promise.all(firstEight);
  assert.strictEqual(queue.stats().active, 8, 'eight active slots must be held');

  const ninth = queue.enqueue('s9', async () => { started.push('s9'); });
  const tenth = queue.enqueue('s10', async () => { started.push('s10'); });
  assert.strictEqual(ninth.queued, true, 'ninth request should wait, not fail');
  assert.strictEqual(ninth.position, 1);
  assert.strictEqual(tenth.position, 2);
  assert.strictEqual(queue.stats().queued, 2);

  queue.release('s1');
  await new Promise(resolve => setImmediate(resolve));
  assert(started.includes('s9'), 'first queued request should start when a slot is released');
  assert.strictEqual(queue.stats().active, 8);
  assert.strictEqual(queue.stats().queued, 1);

  capacity = 10;
  queue.pump();
  await new Promise(resolve => setImmediate(resolve));
  assert(started.includes('s10'), 'adaptive capacity increase should drain the next queued request');
  assert.strictEqual(queue.stats().active, 9);

  queue.release('s2');
  queue.release('s3');
  queue.release('s4');
  queue.release('s5');
  queue.release('s6');
  queue.release('s7');
  queue.release('s8');
  queue.release('s9');
  queue.release('s10');
  assert.strictEqual(queue.stats().active, 0);

  const bad = queue.enqueue('bad', async () => { throw new Error('simulated startup error'); });
  await assert.rejects(bad.promise, /simulated startup error/);
  queue.release('bad');
  assert.strictEqual(queue.stats().active, 0, 'failed immediate startup must be releasable');
  assert.deepStrictEqual(failed, [], 'immediate errors are returned to caller, not background error hook');

  console.log('V155 Playwright session queue tests passed: 8 active, overflow FIFO, adaptive scale-up, and release.');
})().catch(error => { console.error(error); process.exitCode = 1; });
