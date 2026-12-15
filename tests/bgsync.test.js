'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const BgSync = require('../app/js/bgsync.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('queue runs one server at a time, in order, with a rest pause between them', async () => {
  let active = 0, maxActive = 0;
  const log = [];
  const q = BgSync.create({ restMs: 30, dedupeMs: 60000 });
  const mk = id => async h => { active++; maxActive = Math.max(maxActive, active); log.push('start:' + id); await sleep(15); active--; log.push('end:' + id); return id; };
  const all = await Promise.all([q.enqueue('s1', mk('s1')), q.enqueue('s2', mk('s2')), q.enqueue('s3', mk('s3'))]);
  assert.equal(maxActive, 1);
  assert.deepEqual(log, ['start:s1', 'end:s1', 'start:s2', 'end:s2', 'start:s3', 'end:s3']);
  assert.deepEqual(all.map(x => x.result), ['s1', 's2', 's3']);
});

test('dedupe window skips automatic retries inside 60 s, force bypasses it', async () => {
  let now = 1000;
  const q = BgSync.create({ restMs: 1, dedupeMs: 60000, now: () => now });
  let calls = 0;
  const task = async () => ++calls;
  await q.enqueue('s1', task);
  const again = await q.enqueue('s1', task);
  assert.equal(again.skipped, true);
  assert.equal(calls, 1);
  await q.enqueue('s1', task, { force: true });
  assert.equal(calls, 2);
  now += 61000;
  await q.enqueue('s1', task);
  assert.equal(calls, 3);
});

test('abort cancels the running job of that server', async () => {
  const q = BgSync.create({ restMs: 1, dedupeMs: 10 });
  let aborted = false;
  const p = q.enqueue('s1', h => new Promise(res => {
    const t = setInterval(() => { if (h.aborted) { aborted = true; clearInterval(t); res('stopped'); } }, 5);
  }));
  await sleep(15);
  assert.equal(q.isRunning('s1'), true);
  assert.equal(q.abort('s1'), true);
  const r = await p;
  assert.equal(aborted, true);
  assert.equal(r.aborted, true);
  assert.equal(q.abort('s1'), false);
});

test('rest pause is applied between jobs', async () => {
  const q = BgSync.create({ restMs: 40, dedupeMs: 1 });
  const times = {};
  await q.enqueue('a', async () => { times.aStart = Date.now(); });
  const aEnd = Date.now();
  await q.enqueue('b', async () => { times.bStart = Date.now(); });
  assert.ok(times.bStart - aEnd >= 35, 'second job must wait the rest pause');
});
