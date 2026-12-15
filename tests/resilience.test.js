'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../app/js/resilience.js');

test('backoff grows 1s -> 6s cap', () => {
  assert.equal(R.nextBackoff(1), 1000);
  assert.equal(R.nextBackoff(2), 1500);
  assert.equal(R.nextBackoff(3), 2250);
  assert.equal(R.nextBackoff(4), 3375);
  assert.equal(R.nextBackoff(9), 6000);
  assert.equal(R.nextBackoff(0), 1000);
});

test('isRecovered needs readyState >= 3 and time advancing', () => {
  assert.equal(R.isRecovered({ readyState: 2, currentTime: 10, lastTime: 5 }), false);
  assert.equal(R.isRecovered({ readyState: 3, currentTime: 5, lastTime: 5 }), false);
  assert.equal(R.isRecovered({ readyState: 4, currentTime: 6, lastTime: 5 }), true);
});

test('non-recoverable HTTP statuses', () => {
  assert.equal(R.isNonRecoverableStatus(404), true);
  assert.equal(R.isNonRecoverableStatus(403), true);
  assert.equal(R.isNonRecoverableStatus(408), false);
  assert.equal(R.isNonRecoverableStatus(425), false);
  assert.equal(R.isNonRecoverableStatus(429), false);
  assert.equal(R.isNonRecoverableStatus(500), false);
  assert.equal(R.isNonRecoverableStatus(0), false);
});

test('auth and rate-limit errors never advance the server', () => {
  const auth = { kind: 'auth', isAuthError: true };
  const limit = { kind: 'http', status: 429, isRateLimited: true };
  const netw = { kind: 'network' };
  assert.equal(R.isNetworkOrServerError(auth), false);
  assert.equal(R.isNetworkOrServerError(limit), false);
  assert.equal(R.isNetworkOrServerError(netw), true);
  assert.equal(R.isNetworkOrServerError({ kind: 'http', status: 502 }), true);
  assert.equal(R.autoAdvanceServer(0, 4, 0), 1);
  assert.equal(R.autoAdvanceServer(3, 4, 0), 0);
  assert.equal(R.autoAdvanceServer(0, 4, 3), -1);
  assert.equal(R.autoAdvanceServer(0, 1, 0), -1);
});

test('generation guard: stale callbacks and format fallback are ignored', async () => {
  const g = R.createPlaybackGuard({ debounceMs: 10, maxAttempts: 3 });
  const g1 = g.bump();
  assert.equal(g.claimFormatFallback(g1), true);
  assert.equal(g.claimFormatFallback(g1), false);
  const g2 = g.bump();
  assert.equal(g.isCurrent(g1), false);
  assert.equal(g.claimFormatFallback(g1), false);
  assert.equal(g.nextReconnectDelay(g1), -1);
  assert.equal(g.nextReconnectDelay(g2), 1000);
  assert.equal(g.nextReconnectDelay(g2), 1500);
  assert.equal(g.nextReconnectDelay(g2), 2250);
  assert.equal(g.nextReconnectDelay(g2), -1);

  let ran = 0;
  g.schedule(g1, 5, () => ran++);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ran, 0, 'old generation timeout must not run');
  g.schedule(g2, 5, () => ran++);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(ran, 1);
  g.addTriedUrl(g2, 'http://a');
  g.addTriedUrl(g2, 'http://a');
  assert.deepEqual(g.triedUrls(g2), ['http://a']);
  assert.deepEqual(g.triedUrls(g1), []);
  g.resetTries(g2);
  assert.equal(g.nextReconnectDelay(g2), 1000);
});

test('zap debounce collapses rapid presses', async () => {
  const g = R.createPlaybackGuard({ debounceMs: 15 });
  const calls = [];
  g.debounceZap(() => calls.push(1));
  g.debounceZap(() => calls.push(2));
  g.debounceZap(() => calls.push(3));
  await new Promise(r => setTimeout(r, 40));
  assert.deepEqual(calls, [3]);
});
