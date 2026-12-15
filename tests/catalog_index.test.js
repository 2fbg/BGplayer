'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CI = require('../app/js/catalog_index.js');
const Match = require('../app/js/match.js');

const servers = [
  { id: 'server_1', name: 'VLOG', baseUrl: 'http://a.test', username: 'u', password: 'p' },
  { id: 'server_2', name: 'TANNIX', baseUrl: 'http://b.test', username: 'u2', password: 'p2' },
  { id: 'server_3', name: 'LUB TV', baseUrl: 'http://c.test', username: 'u3', password: 'p3' }
];

test('index stores compact records, meta, and clears one server only', async () => {
  CI.setBackend(CI.memoryRaw());
  await CI.putItems('server_1', 'live', [
    { stream_id: 1, name: 'Canal A HD', epg_channel_id: 'a.com', category_name: 'News' },
    { stream_id: 2, name: 'Canal B', epg_channel_id: 'b.com', category_name: 'Sports' }
  ]);
  await CI.putItems('server_2', 'live', [{ stream_id: 1, name: 'Canal B 4K', epg_channel_id: 'b-url' }]);
  await CI.setMeta({ serverId: 'server_1', totalChannels: 2, status: 'ok' });
  assert.deepEqual(await CI.getMeta('server_1'), { serverId: 'server_1', totalChannels: 2, status: 'ok' });
  assert.equal(await CI.countType('server_1', 'live'), 2);
  const page = await CI.listGroup('server_1', 'live', 'News', 0, 10);
  assert.equal(page.length, 1);
  assert.equal(page[0].ref, 'L:1.ts');
  await CI.clearServer('server_1');
  assert.equal(await CI.getMeta('server_1'), null);
  assert.equal(await CI.countType('server_1', 'live'), 0);
  assert.equal(await CI.countType('server_2', 'live'), 1);
  CI.resetBackend();
});

test('findAlternatives matches tvg-id first, title second, other servers only', async () => {
  CI.setBackend(CI.memoryRaw());
  await CI.putItems('server_1', 'live', [{ stream_id: 10, name: 'Canal A', epg_channel_id: 'a.com' }]);
  await CI.putItems('server_2', 'live', [{ stream_id: 20, name: 'Outro Nome', epg_channel_id: 'a.com' }]);
  await CI.putItems('server_3', 'live', [{ stream_id: 30, name: 'Canal A FHD 1080p' }]);
  const alts = await CI.findAlternatives({ excludeServerId: 'server_1', contentType: 'live', tvgId: 'a.com', name: 'Canal A' }, servers);
  assert.equal(alts.length, 2);
  assert.equal(alts[0].serverId, 'server_2');
  assert.equal(alts[0].url, 'http://b.test/live/u2/p2/20.ts');
  assert.equal(alts[1].serverId, 'server_3');
  assert.equal(alts[1].url, 'http://c.test/live/u3/p3/30.ts');
  // tried urls are skipped
  const alts2 = await CI.findAlternatives({ excludeServerId: 'server_1', contentType: 'live', tvgId: 'a.com', name: 'Canal A', triedSourceUrls: ['http://b.test/live/u2/p2/20.ts'] }, servers);
  assert.deepEqual(alts2.map(a => a.serverId), ['server_3']);
  // degraded host sinks to the end
  const h = Match.createHostHealth({ windowMs: 60000, now: () => 5000 });
  h.markFailure('http://c.test/live/u3/p3/30.ts');
  const alts3 = await CI.findAlternatives({ excludeServerId: 'server_1', contentType: 'live', tvgId: 'a.com', name: 'Canal A' }, servers, { health: h });
  assert.equal(alts3[0].serverId, 'server_2');
  CI.resetBackend();
});

test('findAlternatives returns nothing for a different title and ignores movies vs live', async () => {
  CI.setBackend(CI.memoryRaw());
  await CI.putItems('server_2', 'movie', [{ stream_id: 5, name: 'Matrix', container_extension: 'mp4' }]);
  const none = await CI.findAlternatives({ excludeServerId: 'server_1', contentType: 'live', name: 'Matrix' }, servers);
  assert.equal(none.length, 0);
  const movie = await CI.findAlternatives({ excludeServerId: 'server_1', contentType: 'movie', name: 'Matrix 1080p' }, servers);
  assert.equal(movie.length, 1);
  assert.equal(movie[0].url, 'http://b.test/movie/u2/p2/5.mp4');
  CI.resetBackend();
});

test('searchAcross returns results from several servers with their source', async () => {
  CI.setBackend(CI.memoryRaw());
  await CI.putItems('server_1', 'live', [{ stream_id: 1, name: 'Globo SP FHD' }]);
  await CI.putItems('server_2', 'movie', [{ stream_id: 2, name: 'Globo e as Feras', container_extension: 'mkv' }]);
  await CI.putItems('server_3', 'series', [{ series_id: 3, name: 'Globoplay Docs' }]);
  await CI.setMeta({ serverId: 'server_1', status: 'ok' });
  await CI.setMeta({ serverId: 'server_2', status: 'ok' });
  const r = await CI.searchAcross({ text: 'globo' }, servers);
  assert.equal(r.results.length, 3);
  const byType = {};
  r.results.forEach(x => { byType[x.contentType] = x; });
  assert.equal(byType.live.serverName, 'VLOG');
  assert.equal(byType.movie.url, 'http://b.test/movie/u2/p2/2.mkv');
  assert.equal(byType.series.url, 'http://c.test/series/u3/p3/3.mp4');
  const onlyMovies = await CI.searchAcross({ text: 'GLOBO', contentType: 'movie' }, servers);
  assert.equal(onlyMovies.results.length, 1);
  CI.resetBackend();
});

test('putItems pauses between batches when asked and stops when signal aborts', async () => {
  CI.setBackend(CI.memoryRaw());
  const items = [];
  for (let i = 0; i < 25; i++) items.push({ stream_id: i, name: 'C ' + i });
  let batches = 0;
  const n = await CI.putItems('server_2', 'live', items, { batch: 10, pause: 5, onProgress: () => batches++ });
  assert.equal(n, 25);
  assert.equal(batches, 3);
  const ac = { aborted: true };
  await assert.rejects(CI.putItems('server_2', 'live', items, { signal: ac }), /aborted/);
  CI.resetBackend();
});
