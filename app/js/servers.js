/* Server registry: built-in servers (DEFAULT_SERVERS) + custom servers added or edited by the user.
   - syncBuiltinServersFromStorage keeps user entries and updates built-in URLs only when !isCustomOverride
   - credentials: shared (global) username/password, optional per-server override. Never hardcoded.
   - maskSourceLabel hides the raw domain and credentials in the UI and in exported logs.
   Model: { id, name, baseUrl, username?, password?, isCustomOverride?, sourceKind ('xtream'|'m3u_file'), epgUrl?, lotusCode?, webCode?, enabled? } */
var Servers = (function () {
  /* Official list. No credentials here: username/password come from the user's login. */
  var DEFAULT_SERVERS = [
    { id: 'server_1', name: 'VLOG', baseUrl: 'http://tocombox21.cyou', lotusCode: '21001', webCode: '303496' },
    { id: 'server_2', name: 'TANNIX', baseUrl: 'http://ovo54.sbs', lotusCode: '21002', webCode: '318246' },
    { id: 'server_3', name: 'LUB TV', baseUrl: 'http://coxinhasemflango.shop', lotusCode: '21005', webCode: '827164' },
    { id: 'server_4', name: 'MK21 PRÓ', baseUrl: 'http://app.tigerouro.shop', lotusCode: '21003', webCode: '739285' },
    { id: 'server_5', name: 'CB6000', baseUrl: 'http://cdn.caterlune.top', lotusCode: '21004', webCode: '938124' },
    { id: 'server_6', name: 'CINELON', baseUrl: 'http://parcerialife.lat', lotusCode: '', webCode: '49375' },
    { id: 'server_7', name: 'MULTT TV', baseUrl: 'http://dali-as.skin', lotusCode: '', webCode: '428143' }
  ];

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
    DEFAULT_SERVERS: DEFAULT_SERVERS,
    normalizeServer: normalizeServer, normBase: normBase,
    builtinServers: builtinServers, syncBuiltinServersFromStorage: syncBuiltinServersFromStorage,
    resolveCreds: resolveCreds, hasLogin: hasLogin,
    maskSourceLabel: maskSourceLabel, maskServer: maskServer,
    deriveEpgUrl: deriveEpgUrl,
    toPlaylist: toPlaylist, fromPlaylist: fromPlaylist, migratePlaylists: migratePlaylists
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Servers;
