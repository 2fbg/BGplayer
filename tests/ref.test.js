'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CI = require('../app/js/catalog_index.js');

test('compactRef builds short refs per content type', () => {
  assert.equal(CI.compactRef('live', { id: 12345 }), 'L:12345.ts');
  assert.equal(CI.compactRef('live', { id: '12345', ext: 'm3u8' }), 'L:12345.m3u8');
  assert.equal(CI.compactRef('movie', { id: 6789, ext: 'MKV' }), 'M:6789.mkv');
  assert.equal(CI.compactRef('series', { id: 456 }), 'S:456');
  assert.equal(CI.compactRef('live', {}), '');
});

test('parseRef and expandRef rebuild the full URL with credentials', () => {
  const srv = { baseUrl: 'http://example.host:8080/', username: 'user x', password: 'p@ss' };
  assert.deepEqual(CI.parseRef('L:12345.ts'), { kind: 'live', id: '12345', ext: 'ts' });
  assert.deepEqual(CI.parseRef('M:6789.mkv'), { kind: 'movie', id: '6789', ext: 'mkv' });
  assert.deepEqual(CI.parseRef('S:456'), { kind: 'series', id: '456', ext: 'mp4' });
  assert.equal(CI.parseRef('bad'), null);
  assert.equal(CI.expandRef(srv, { username: 'user x', password: 'p@ss' }, 'L:12345.ts'), 'http://example.host:8080/live/user%20x/p%40ss/12345.ts');
  assert.equal(CI.expandRef({ baseUrl: 'http://h' }, { username: 'u', password: 'p' }, 'M:6789.mp4'), 'http://h/movie/u/p/6789.mp4');
  assert.equal(CI.expandRef(srv, { username: 'u', password: 'p' }, 'S:456'), 'http://example.host:8080/series/u/p/456.mp4');
  assert.equal(CI.expandRef(srv, { username: 'u', password: 'p' }, 'nope'), '');
});

test('refFromUrl and compactItem omit empty optional fields', () => {
  assert.equal(CI.refFromUrl('live', 'http://h/live/u/p/777.ts'), 'L:777.ts');
  assert.equal(CI.refFromUrl('movie', 'http://h/movie/u/p/88.mp4'), 'M:88.mp4');
  const rec = CI.compactItem('server_2', 'live', { stream_id: 10, name: 'Canal FHD', epg_channel_id: 'x.com', category_name: 'News', stream_icon: '' });
  assert.equal(rec.key, 'server_2|live|10');
  assert.equal(rec.ref, 'L:10.ts');
  assert.equal(rec.normalizedName, 'CANAL');
  assert.equal('icon' in rec, false);
  assert.equal('poster' in rec, false);
  assert.equal('num' in rec, false);
  assert.equal(CI.compactItem('server_2', 'live', {}), null);
});
