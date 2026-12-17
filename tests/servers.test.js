'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Servers = require('../app/js/servers.js');

test('DEFAULT_SERVERS has the seven official servers with the current addresses and no per-server login', () => {
  assert.deepEqual(Servers.DEFAULT_SERVERS.map(s => s.name), ['VLOG', 'TANNIX', 'LUB TV', 'MK21 PRÓ', 'CB6000', 'CINELON', 'MULTT TV']);
  assert.deepEqual(Servers.DEFAULT_SERVERS.map(s => s.baseUrl), [
    'http://newsmarters.beer', 'http://lvbxsmart.xyz', 'http://fimdasuador.store', 'http://app.tigerouro.shop',
    'http://dali-as.skin', 'http://parcerialife.lat', 'http://robustt.lol'
  ]);
  Servers.DEFAULT_SERVERS.forEach(s => {
    assert.equal('username' in s, false);
    assert.equal('password' in s, false);
  });
  assert.deepEqual(Servers.DEFAULT_LOGIN, { username: '601334065', password: '820866576' });
});

test('resolveByCode finds a server by partner code, number, name or part of a name', () => {
  assert.equal(Servers.resolveByCode('21001').id, 'server_1');
  assert.equal(Servers.resolveByCode('21003').id, 'server_2'); // TANNIX partner code
  assert.equal(Servers.resolveByCode('318246').id, 'server_2'); // TANNIX web code
  assert.equal(Servers.resolveByCode('3').id, 'server_3');
  assert.equal(Servers.resolveByCode('cb6000').id, 'server_5');
  assert.equal(Servers.resolveByCode('mutt'), null);
  assert.equal(Servers.resolveByCode('multt tv').id, 'server_7');
  assert.equal(Servers.resolveByCode(''), null);
});

test('syncBuiltinServersFromStorage keeps custom entries and updates builtin urls unless overridden', () => {
  const stored = [
    { id: 'server_1', name: 'VLOG', baseUrl: 'http://old-vlog.example', username: 'meu', password: 'segredo' },
    { id: 'server_2', name: 'TANNIX', baseUrl: 'http://meu-proxy.example', isCustomOverride: true, username: 'x', password: 'y', epgUrl: 'http://epg' },
    { id: 'custom_1', name: 'Casa', baseUrl: 'http://minha.tv', isCustomOverride: true, sourceKind: 'xtream' }
  ];
  const out = Servers.syncBuiltinServersFromStorage(stored);
  assert.equal(out.length, 8);
  assert.equal(out[0].baseUrl, 'http://newsmarters.beer'); // official updated
  assert.equal(out[0].username, 'meu');                    // user login kept
  assert.equal(out[1].baseUrl, 'http://meu-proxy.example'); // override kept
  assert.equal(out[1].epgUrl, 'http://epg');
  assert.equal(out[7].id, 'custom_1');
  assert.equal(out[7].name, 'Casa');
  // fresh install gets the seven builtins
  assert.equal(Servers.syncBuiltinServersFromStorage([]).length, 7);
  // running it twice does not duplicate custom entries
  assert.equal(Servers.syncBuiltinServersFromStorage(out).length, 8);
});

test('maskSourceLabel and maskServer never expose the raw domain or credentials', () => {
  assert.equal(Servers.maskSourceLabel(0, 'VLOG'), 'Fonte #1 • Servidor VLOG');
  assert.equal(Servers.maskSourceLabel(2, 'LUB TV'), 'Fonte #3 • Servidor LUB TV');
  const m = Servers.maskServer({ name: 'MK21 PRÓ', baseUrl: 'http://app.tigerouro.shop', username: 'u', password: 'p' }, 3);
  assert.equal(m.label, 'Fonte #4 • Servidor MK21 PRÓ');
  assert.equal(m.host.indexOf('tigerouro'), -1);
  assert.equal(JSON.stringify(m).indexOf('"u"') === -1 && JSON.stringify(m).indexOf('"p"') === -1, true);
});

test('resolveCreds prefers per-server login, otherwise shared login', () => {
  assert.deepEqual(Servers.resolveCreds({}, { username: 'g', password: 'gp' }), { username: 'g', password: 'gp' });
  assert.deepEqual(Servers.resolveCreds({ username: 'o', password: 'op' }, { username: 'g', password: 'gp' }), { username: 'o', password: 'op' });
  assert.equal(Servers.hasLogin({}, { username: '', password: '' }), false);
  assert.equal(Servers.hasLogin({}, { username: 'g', password: 'gp' }), true);
});

test('deriveEpgUrl and playlist adapter', () => {
  assert.equal(Servers.deriveEpgUrl({ baseUrl: 'http://h/', epgUrl: '' }, { username: 'u', password: 'p' }), 'http://h/xmltv.php?username=u&password=p');
  assert.equal(Servers.deriveEpgUrl({ baseUrl: 'http://h', epgUrl: 'http://epg/x.xml' }, {}), 'http://epg/x.xml');
  const pl = Servers.toPlaylist({ id: 'server_1', name: 'VLOG', baseUrl: 'http://newsmarters.beer' }, { username: 'u', password: 'p' }, 0);
  assert.equal(pl.id, 'server_1');
  assert.equal(pl.name, 'Fonte #1 • Servidor VLOG');
  assert.equal(pl.server, 'http://newsmarters.beer');
  assert.equal(pl.username, 'u');
  assert.equal(pl.type, 'xtream');
  const custom = Servers.fromPlaylist({ id: 'c9', name: 'Minha', server: 'http://x.tv:8080', username: 'a', password: 'b', type: 'xtream' });
  assert.equal(custom.isCustomOverride, true);
  assert.equal(custom.baseUrl, 'http://x.tv:8080');
});

test('migratePlaylists attaches old playlists and adds unknown ones as custom', () => {
  const servers = Servers.builtinServers();
  const res = Servers.migratePlaylists(servers, [
    { id: 'p1', name: 'Lista', server: 'http://newsmarters.beer', username: 'old', password: 'oldpw' },
    { id: 'c2', name: 'Outra', server: 'http://other.example', username: 'a', password: 'b' }
  ]);
  assert.equal(res.changed, true);
  assert.equal(res.servers.length, 8);
  assert.equal(res.servers[0].username, 'old');
  assert.equal(res.servers[7].id, 'c2');
  assert.equal(res.servers[7].isCustomOverride, true);
});
