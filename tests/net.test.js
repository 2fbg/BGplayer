'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Net = require('../app/js/net.js');

test('parseSafeJsonResponse: BOM, warnings before JSON, unreadable text', () => {
  assert.deepEqual(Net.parseSafeJsonResponse('\uFEFF{"a":1}'), { a: 1 });
  assert.deepEqual(Net.parseSafeJsonResponse('<br /><b>Warning</b>: x in y [{"ok":true}]'), { ok: true });
  assert.deepEqual(Net.parseSafeJsonResponse('Warning: deprecated in /x.php [2] {"ok":true}'), { ok: true });
  assert.throws(() => Net.parseSafeJsonResponse(''), e => e.kind === 'empty');
  assert.throws(() => Net.parseSafeJsonResponse('not json'), e => e.kind === 'parse');
});

test('parseSafeJsonResponse flags HTML and XUI debug pages', () => {
  assert.throws(() => Net.parseSafeJsonResponse('<!DOCTYPE html><html><body>hi</body></html>'),
    e => e.isHtmlResponse === true && e.kind === 'html');
  assert.throws(() => Net.parseSafeJsonResponse('<html><body>XUI Debug: stack trace</body></html>'),
    e => e.isHtmlResponse === true && e.xuiDebug === true);
  assert.throws(() => Net.parseSafeJsonResponse('  <html><body>HTML</body></html>'),
    e => e.isHtmlResponse === true);
});

test('classifyAuthReply marks auth=0, expired, disabled, banned', () => {
  assert.throws(() => Net.classifyAuthReply({ user_info: { auth: 0, status: 'Active' } }), e => e.isAuthError === true);
  for (const st of ['Expired', 'Disabled', 'Banned', 'expired']) {
    assert.throws(() => Net.classifyAuthReply({ user_info: { auth: 1, status: st } }), e => e.isAuthError === true);
  }
  const ok = { user_info: { auth: 1, status: 'Active' } };
  assert.equal(Net.classifyAuthReply(ok), ok);
});

test('httpError: 401/403 auth, 429 rate limit, 500 server error', () => {
  assert.equal(Net.httpError(401).isAuthError, true);
  assert.equal(Net.httpError(403).isAuthError, true);
  const rl = Net.httpError(429);
  assert.equal(rl.isRateLimited, true);
  assert.equal(rl.isAuthError, false);
  const srv = Net.httpError(503);
  assert.equal(srv.isAuthError, false);
  assert.equal(srv.status, 503);
});

test('stall watchdog: initial timeout, reset on touch, hard ceiling', async () => {
  const a = Net.createStallAwareAbortController({ initialResponseMs: 30, stallWatchdogMs: 60, hardCeilingMs: 500 });
  let reason = '';
  a.state.reason; // initial
  await new Promise(r => setTimeout(r, 60));
  assert.equal(a.state.aborted, true);
  assert.equal(a.state.reason, 'initial-timeout');

  const b = Net.createStallAwareAbortController({ initialResponseMs: 40, stallWatchdogMs: 40, hardCeilingMs: 500 });
  for (let i = 0; i < 5; i++) {
    await new Promise(r => setTimeout(r, 20));
    b.touch();
  }
  assert.equal(b.state.aborted, false, 'active download must not be aborted');
  await new Promise(r => setTimeout(r, 70));
  assert.equal(b.state.aborted, true);
  assert.equal(b.state.reason, 'stall');

  const c = Net.createStallAwareAbortController({ initialResponseMs: 1000, stallWatchdogMs: 1000, hardCeilingMs: 30 });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(c.state.reason, 'hard-ceiling');
  assert.equal(reason, '');
});

test('M3U streaming parser handles split chunks and attribute parsing', () => {
  const got = [];
  const p = Net.createM3uParser(e => got.push(e));
  p.feed('#EXTM3U\n#EXTINF:-1 tvg-id="x.com" tvg-logo="http://img/1.png" group-title="News",Canal X\n');
  p.feed('http://h/live/u/p/777.ts\n#EXTINF:-1 group-title="Filmes",Filme "Y", 4K\nhttp://h/movie/u/p/88.mp4\n');
  p.feed('http://h/series/u/p/99.mkv');
  assert.equal(got.length, 2);
  p.end();
  assert.equal(got.length, 3);
  assert.equal(got[0].contentType, 'live');
  assert.equal(got[0].id, '777');
  assert.equal(got[0].tvgId, 'x.com');
  assert.equal(got[0].group, 'News');
  assert.equal(got[0].name, 'Canal X');
  assert.equal(got[1].contentType, 'movie');
  assert.equal(got[1].name, 'Filme "Y", 4K');
  assert.equal(got[2].contentType, 'series');
  assert.equal(p.count(), 3);
  assert.equal(got[2].id, '99');
  assert.equal(got[2].ext, 'mkv');
});

test('infoFromM3uUrl handles query strings', () => {
  assert.deepEqual(Net.infoFromM3uUrl('http://h:8080/live/u/p/12.ts?token=1'), { kind: 'live', id: '12', ext: 'ts' });
  assert.equal(Net.infoFromM3uUrl('http://h/movie/u/p/12.mp4').kind, 'movie');
});
