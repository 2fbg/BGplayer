'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Match = require('../app/js/match.js');

test('normalizeUnifiedTitle strips quality and region tags', () => {
  assert.equal(Match.normalizeUnifiedTitle('Filme Exemplo FHD 1080p'), 'FILME EXEMPLO');
  assert.equal(Match.normalizeUnifiedTitle('Ação em Nova York 4K HEVC'), 'ACAO EM NOVA YORK');
  assert.equal(Match.normalizeUnifiedTitle('Série Brasil HD H265'), 'SERIE');
  assert.equal(Match.normalizeUnifiedTitle('  [BR] Missão: Impossível – BR '), 'MISSAO IMPOSSIVEL');
  assert.equal(Match.normalizeUnifiedTitle('Canal UHD 720p'), 'CANAL');
  assert.equal(Match.normalizeUnifiedTitle(''), '');
  assert.equal(Match.normalizeUnifiedTitle(null), '');
});

test('scoreCandidate: tvg-id exact beats same title on another channel', () => {
  const q = { tvgId: 'abc.com', name: 'Canal X' };
  const byTvg = Match.scoreCandidate({ tvgId: 'abc.com', name: 'Canal X Qualquer 4K' }, q);
  const byName = Match.scoreCandidate({ tvgId: 'other', name: 'Canal X FHD' }, q);
  assert.ok(byTvg > byName);
  assert.ok(byName > 0);
  assert.equal(Match.scoreCandidate({ tvgId: 'abc', name: 'Outro Canal' }, q), 0);
  assert.equal(Match.scoreCandidate({ tvgId: 'abc.com', name: 'Diferente' }, q) > 0, true);
  assert.equal(Match.scoreCandidate({ tvgId: 'abc', name: 'Canal X' }, { tvgId: 'abc', name: 'Canal X', contentType: 'movie' }) &&
    Match.scoreCandidate({ contentType: 'live', name: 'Canal X' }, { name: 'Canal X', contentType: 'movie' }), 0);
});

test('rankCandidates removes duplicates and tried urls, prefers 4K quality', () => {
  const cands = [
    { serverId: 's2', id: '1', name: 'Canal X HD', url: 'http://b/live/u/p/1.ts' },
    { serverId: 's3', id: '2', name: 'Canal X 4K', url: 'http://c/live/u/p/2.ts' },
    { serverId: 's4', id: '3', name: 'Canal X 4K', url: 'http://c/live/u/p/2.ts' },
    { serverId: 's5', id: '4', name: 'Outro', url: 'http://d/live/u/p/4.ts' }
  ];
  const r = Match.rankCandidates(cands, { name: 'Canal X', contentType: 'live' });
  assert.equal(r.length, 2);
  assert.equal(r[0].serverId, 's3');
  const r2 = Match.rankCandidates(cands, { name: 'Canal X', contentType: 'live' }, { triedSourceUrls: ['http://c/live/u/p/2.ts'] });
  assert.equal(r2.length, 1);
  assert.equal(r2[0].serverId, 's2');
});

test('host health: markFailure degrades only that host for the window', () => {
  let now = 1000000;
  const h = Match.createHostHealth({ windowMs: 5 * 60000, now: () => now });
  const good = 'http://good.host/live/u/p/1.ts';
  const bad = 'http://bad.host/live/u/p/2.ts';
  assert.equal(h.preferredStartIndex([bad, good]), 0);
  h.markFailure(bad);
  assert.equal(h.isDegraded(bad), true);
  assert.equal(h.isDegraded(good), false);
  assert.equal(h.preferredStartIndex([bad, good]), 1);
  assert.equal(h.preferredStartIndex([bad]), 0);
  now += 6 * 60000;
  assert.equal(h.isDegraded(bad), false);
  h.markFailure(bad); h.markSuccess(bad);
  assert.equal(h.isDegraded(bad), false);
});
