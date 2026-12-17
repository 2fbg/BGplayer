/* Server registry: built-in servers (DEFAULT_SERVERS) + custom servers added or edited by the user.
   - syncBuiltinServersFromStorage keeps user entries and updates built-in URLs only when !isCustomOverride
   - credentials: shared login (DEFAULT_LOGIN pre-fills the first connect, like the MK21 app); the viewer can change it
     in Settings. A per-server login overrides the shared one.
   - maskSourceLabel hides the raw domain and credentials in the UI and in exported logs.
   Model: { id, name, baseUrl, username?, password?, isCustomOverride?, sourceKind ('xtream'|'m3u_file'), epgUrl?, lotusCode?, webCode?, enabled? } */
var Servers = (function () {
  /* Official list (same order and addresses as the MK21 / FBGs-Streaming servers.json). */
  var DEFAULT_SERVERS = [
    { id: 'server_1', name: 'VLOG', baseUrl: 'http://newsmarters.beer', lotusCode: '21001', webCode: '303496' },
    { id: 'server_2', name: 'TANNIX', baseUrl: 'http://lvbxsmart.xyz', lotusCode: '21003', webCode: '318246' },
    { id: 'server_3', name: 'LUB TV', baseUrl: 'http://fimdasuador.store', lotusCode: '21005', webCode: '827164' },
    { id: 'server_4', name: 'MK21 PRÓ', baseUrl: 'http://app.tigerouro.shop', lotusCode: '21002', webCode: '739285' },
    { id: 'server_5', name: 'CB6000', baseUrl: 'http://dali-as.skin', lotusCode: '21004', webCode: '938124' },
    { id: 'server_6', name: 'CINELON', baseUrl: 'http://parcerialife.lat', lotusCode: '21006', webCode: '49375' },
    { id: 'server_7', name: 'MULTT TV', baseUrl: 'http://robustt.lol', lotusCode: '21007', webCode: '428143' }
  ];
  /* Shared login of the server list (the viewer can change it in the app; stored on the device). */
  var DEFAULT_LOGIN = { username: '601334065', password: '820866576' };

  function normBase(s) {
    s = String(s || '').replace(/^\s+|\s+$/g, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/(player_api\.php|get\.php|panel_api\.php|xmltv\.php).*$/i, '');
    return s.replace(/\/+$/, '');
  }

  function normalizeServer(s) {
    s = s || {};
    var out = {
      id: String(s.id || ''),
      name: String(s.name || s.id || 'Servidor'),
      baseUrl: normBase(s.baseUrl || s.server || s.url || ''),
      sourceKind: s.sourceKind === 'm3u_file' ? 'm3u_file' : 'xtream',
      isCustomOverride: !!s.isCustomOverride
    };
    if (s.username) out.username = String(s.username);
    if (s.password) out.password = String(s.password);
    if (s.epgUrl) out.epgUrl = String(s.epgUrl);
    if (s.lotusCode) out.lotusCode = String(s.lotusCode);
    if (s.webCode) out.webCode = String(s.webCode);
    if (s.enabled === false) out.enabled = false;
    if (s.demo) out.demo = true;
    if (s.type) out.type = String(s.type);
    if (s.m3uUrl) out.m3uUrl = String(s.m3uUrl);
    return out;
  }

  function builtinServers() {
    return DEFAULT_SERVERS.map(function (s) {
      return normalizeServer({ id: s.id, name: s.name, baseUrl: s.baseUrl, lotusCode: s.lotusCode, webCode: s.webCode, sourceKind: 'xtream' });
    });
  }

  /* Merge the updated built-in list with what is saved on the device.
     - built-in ids keep their position; official fields (name/baseUrl/codes) follow the new build when the user did not
       override the entry (isCustomOverride false); user credentials, epgUrl and enabled stay
     - saved entries that are custom or unknown are kept after the built-ins
     - returns a new array; does not mutate the inputs */
  function syncBuiltinServersFromStorage(stored, defaults) {
    defaults = (defaults || DEFAULT_SERVERS).map(normalizeServer);
    stored = (stored || []).map(normalizeServer);
    var byId = {}, out = [], used = {};
    stored.forEach(function (s) { if (s.id && !byId[s.id]) byId[s.id] = s; });
    defaults.forEach(function (d) {
      var old = byId[d.id];
      if (!old) { out.push(d); return; }
      used[old.id] = 1;
      if (old.isCustomOverride) { out.push(old); return; }
      // official fields follow the new build; user login, EPG and enabled state stay
      out.push(normalizeServer({
        id: d.id, name: d.name, baseUrl: d.baseUrl, sourceKind: d.sourceKind,
        username: old.username, password: old.password, epgUrl: old.epgUrl,
        lotusCode: d.lotusCode || old.lotusCode, webCode: d.webCode || old.webCode,
        enabled: old.enabled, type: old.type
      }));
    });
    // custom servers (unknown ids, m3u files, or entries without an id) stay after the built-ins
    stored.forEach(function (s) {
      if (s.id && used[s.id]) return;
      if (s.id && defaults.some(function (d) { return d.id === s.id; })) return;
      if (out.some(function (o) { return s.id ? o.id === s.id : (o.baseUrl === s.baseUrl && o.name === s.name); })) return;
      out.push(s);
    });
    return out;
  }

  /* Credentials: per-server override wins, otherwise the shared login. */
  function resolveCreds(server, globalCreds) {
    globalCreds = globalCreds || {};
    server = server || {};
    return {
      username: server.username != null && server.username !== '' ? server.username : (globalCreds.username || ''),
      password: server.password != null && server.password !== '' ? server.password : (globalCreds.password || '')
    };
  }

  function hasLogin(server, globalCreds) {
    var c = resolveCreds(server, globalCreds);
    return !!(c.username && c.password) || !!(server && (server.demo || server.sourceKind === 'm3u_file'));
  }

  /* Same idea as the MK21 app: type a partner code (21001, 303496…), a number (1-7), a server name or part of a name
     and get the matching built-in server. Returns null when nothing matches. */
  function resolveByCode(code, list) {
    var cleaned = String(code == null ? '' : code).trim().toLowerCase();
    if (!cleaned) return null;
    var servers = (list || DEFAULT_SERVERS).map(normalizeServer);
    var codes = {
      '21001': 'server_1', '303496': 'server_1',
      '21003': 'server_2', '318246': 'server_2',
      '21005': 'server_3', '827164': 'server_3',
      '21002': 'server_4', '739285': 'server_4',
      '21004': 'server_5', '938124': 'server_5',
      '21006': 'server_6', '49375': 'server_6',
      '21007': 'server_7', '428143': 'server_7'
    };
    var byCode = function (id) { return servers.filter(function (s) { return s.id === id; })[0] || null; };
    if (codes[cleaned]) return byCode(codes[cleaned]);
    var num = parseInt(cleaned, 10);
    if (!isNaN(num) && String(num) === cleaned && num >= 1 && num <= servers.length) return servers[num - 1];
    var aliases = { vlog: 'server_1', tannix: 'server_2', lub: 'server_3', mk21: 'server_4', cb6000: 'server_5', cb6: 'server_5', cinelon: 'server_6', multt: 'server_7' };
    for (var key in aliases) {
      if (cleaned.indexOf(key) >= 0) { var hit = byCode(aliases[key]); if (hit) return hit; }
    }
    for (var i = 0; i < servers.length; i++) {
      var s = servers[i], name = s.name.toLowerCase();
      if (s.id.toLowerCase() === cleaned || name === cleaned || name.indexOf(cleaned) >= 0) return s;
    }
    return null;
  }

  /* Friendly, masked label for the UI and logs: "Fonte #1 • Servidor VLOG" */
  function maskSourceLabel(index, name) {
    return 'Fonte #' + ((Number(index) || 0) + 1) + ' • Servidor ' + String(name || 'sem nome').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  }

  /* Mask a server for exported logs / diagnostics: no raw domain, no user, no password. */
  function maskServer(server, index) {
    if (!server) return { label: '', kind: '', host: '' };
    var host = '';
    try { host = String(server.baseUrl || '').replace(/^[a-z]+:\/\//i, '').split(/[\/:?#]/)[0]; } catch (e) {}
    return {
      label: maskSourceLabel(index || 0, server.name),
      kind: server.sourceKind || 'xtream',
      host: host ? (host.indexOf('.') > 0 ? host.split('.')[0].charAt(0) + '***.' + host.split('.').pop() : '***') : '',
      custom: !!server.isCustomOverride,
      hasOwnLogin: !!(server.username || server.password)
    };
  }

  /* EPG address: explicit epgUrl, else the Xtream xmltv.php endpoint. */
  function deriveEpgUrl(server, creds) {
    if (!server) return '';
    if (server.epgUrl) return server.epgUrl;
    var base = normBase(server.baseUrl);
    if (!base) return '';
    var c = resolveCreds(server, creds);
    return base + '/xmltv.php?username=' + encodeURIComponent(c.username || '') + '&password=' + encodeURIComponent(c.password || '');
  }

  /* Playlist adapter: the rest of the app works with playlists { id, name, server, username, password, type }. */
  function toPlaylist(server, globalCreds, index) {
    var c = resolveCreds(server, globalCreds);
    var pl = { id: server.id, name: maskSourceLabel(index || 0, server.name), server: server.baseUrl, username: c.username, password: c.password, type: 'xtream', serverName: server.name, sourceKind: server.sourceKind || 'xtream' };
    if (server.demo) { pl.demo = true; pl.type = 'demo'; }
    if (server.sourceKind === 'm3u_file') { pl.type = 'm3u_file'; pl.m3uUrl = server.m3uUrl || ''; }
    return pl;
  }
  function fromPlaylist(pl) {
    pl = pl || {};
    return normalizeServer({
      id: pl.id || ('custom_' + Date.now().toString(36)), name: pl.serverName || pl.name || 'Servidor',
      baseUrl: pl.server || '', username: pl.username, password: pl.password,
      sourceKind: pl.type === 'm3u_file' ? 'm3u_file' : 'xtream', isCustomOverride: true, demo: pl.demo, type: pl.type,
      m3uUrl: pl.m3uUrl, epgUrl: pl.epgUrl
    });
  }

  /* Combine the saved server registry with legacy playlists (mdx_playlists) so old users keep their entries.
     A legacy playlist whose baseUrl matches a server is attached as credentials; others become custom servers. */
  function migratePlaylists(servers, playlists, globalCreds) {
    var out = (servers || []).map(normalizeServer), changed = false;
    (playlists || []).forEach(function (pl) {
      var base = normBase(pl.server);
      if (pl.demo) { return; }
      var hit = out.filter(function (s) { return base && normBase(s.baseUrl) === base; })[0];
      if (hit) {
        if (!hit.username && !hit.password && !(globalCreds && globalCreds.username) && pl.username) { hit.username = pl.username; hit.password = pl.password; changed = true; }
        return;
      }
      if (out.some(function (s) { return s.id === pl.id; })) return;
      out.push(fromPlaylist(pl));
      changed = true;
    });
    return { servers: out, changed: changed };
  }

  return {
    DEFAULT_SERVERS: DEFAULT_SERVERS, DEFAULT_LOGIN: DEFAULT_LOGIN,
    normalizeServer: normalizeServer, normBase: normBase,
    builtinServers: builtinServers, syncBuiltinServersFromStorage: syncBuiltinServersFromStorage,
    resolveCreds: resolveCreds, hasLogin: hasLogin, resolveByCode: resolveByCode,
    maskSourceLabel: maskSourceLabel, maskServer: maskServer,
    deriveEpgUrl: deriveEpgUrl,
    toPlaylist: toPlaylist, fromPlaylist: fromPlaylist, migratePlaylists: migratePlaylists
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Servers;
