/* Compact catalog index in IndexedDB (database catalog_index_v1).
   - store 'items': one small record per channel / movie / series, key = serverId|contentType|id,
     indexes: by_type [serverId, contentType], by_group [serverId, contentType, group],
              by_name [serverId, contentType, normalizedName], by_tvg [serverId, contentType, tvgId]
   - store 'meta': one record per serverId with metrics and groupCounts
   - stream URLs are NOT repeated: only a short ref ('L:12345.ts', 'M:6789.mp4', 'S:456') is stored
     and the full URL is built on demand with the server baseUrl + credentials.
   Other servers' catalogs are read through cursors only (O(1) RAM): they are never loaded into arrays.
   ES5 style. */
var CatalogIndex = (function () {
  var M = (typeof Match !== 'undefined') ? Match : (typeof require === 'function' ? require('./match.js') : null);
  var DB = 'catalog_index_v1', VER = 1;

  /* ---------------------------------------------------------------- ref (compact stream URL) */
  function compactRef(contentType, item) {
    item = item || {};
    var id = item.id != null ? String(item.id) : (item.stream_id != null ? String(item.stream_id) : (item.series_id != null ? String(item.series_id) : ''));
    if (!id) return '';
    if (contentType === 'live') return 'L:' + id + '.' + String(item.ext || 'ts').toLowerCase();
    if (contentType === 'movie') return 'M:' + id + '.' + String(item.ext || 'mp4').toLowerCase();
    if (contentType === 'series') return 'S:' + id;
    return '';
  }

  function parseRef(ref) {
    var m = /^([LMS]):(\d+)(?:\.([A-Za-z0-9]+))?$/.exec(String(ref || ''));
    if (!m) return null;
    return { kind: m[1] === 'L' ? 'live' : m[1] === 'M' ? 'movie' : 'series', id: m[2], ext: m[3] ? m[3].toLowerCase() : (m[1] === 'L' ? 'ts' : 'mp4') };
  }

  function normBase(base) {
    var s = String(base || '').replace(/^\s+|\s+$/g, '');
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/(player_api\.php|get\.php|panel_api\.php|xmltv\.php).*$/i, '');
    return s.replace(/\/+$/, '');
  }

  /* Build the full stream URL from the server + credentials + ref. */
  function expandRef(server, creds, ref) {
    var p = parseRef(ref);
    if (!p) return '';
    var base = normBase(server && (server.baseUrl || server.server) || '');
    var u = creds && creds.username != null ? creds.username : (server && server.username);
    var pw = creds && creds.password != null ? creds.password : (server && server.password);
    if (!base) return '';
    return base + '/' + p.kind + '/' + encodeURIComponent(u == null ? '' : u) + '/' + encodeURIComponent(pw == null ? '' : pw) + '/' + p.id + '.' + p.ext;
  }

  /* Ref from a get.php (M3U) URL, for the fallback loader. */
  function refFromUrl(contentType, url) {
    var u = String(url || '').split('?')[0];
    var m = /\/(\d+)\.([A-Za-z0-9]+)$/.exec(u);
    if (!m) return '';
    if (contentType === 'series') return 'S:' + m[1];
    return compactRef(contentType, { id: m[1], ext: m[2] });
  }

  /* Shrink a raw Xtream / M3U entry into the compact record stored in the index. Optional empty fields are omitted. */
  function compactItem(serverId, contentType, raw) {
    raw = raw || {};
    var id = raw.id != null ? raw.id : (contentType === 'series' ? raw.series_id : raw.stream_id);
    if (id == null || id === '') return null;
    var name = String(raw.name || '').replace(/^\s+|\s+$/g, '') || (contentType + ' ' + id);
    var rec = {
      key: serverId + '|' + contentType + '|' + id,
      serverId: serverId, contentType: contentType, id: String(id),
      name: name, normalizedName: M.normalizeUnifiedTitle(name),
      group: raw.group != null ? String(raw.group) : (raw.category_name != null ? String(raw.category_name) : ''),
      tvgId: raw.tvgId != null ? String(raw.tvgId) : (raw.epg_channel_id != null ? String(raw.epg_channel_id) : ''),
      ref: raw.ref || compactRef(contentType, { id: id, ext: raw.ext || raw.container_extension || (raw.url ? undefined : null) })
    };
    if (raw.url && !rec.ref) rec.ref = refFromUrl(contentType, raw.url);
    if (raw.icon) rec.icon = String(raw.icon);
    if (raw.num != null && raw.num !== '') rec.num = raw.num;
    if (raw.rating != null && raw.rating !== '') rec.rating = String(raw.rating);
    if (raw.added != null && raw.added !== '' && raw.added !== 0) rec.added = Number(raw.added) || 0;
    if (raw.year != null && raw.year !== '') rec.year = String(raw.year);
    if (raw.cover) rec.poster = String(raw.cover);
    else if (raw.stream_icon) rec.poster = String(raw.stream_icon);
    return rec;
  }

  /* ---------------------------------------------------------------- IndexedDB backend */
  var dbJob = null;
  function idb() {
    if (dbJob) return dbJob;
    dbJob = new Promise(function (res, rej) {
      if (typeof indexedDB === 'undefined') { rej(new Error('no IndexedDB')); return; }
      var rq;
      try { rq = indexedDB.open(DB, VER); } catch (e) { rej(e); return; }
      rq.onupgradeneeded = function () {
        var d = rq.result;
        if (!d.objectStoreNames.contains('items')) {
          var s = d.createObjectStore('items', { keyPath: 'key' });
          s.createIndex('by_type', ['serverId', 'contentType'], { unique: false });
          s.createIndex('by_group', ['serverId', 'contentType', 'group'], { unique: false });
          s.createIndex('by_name', ['serverId', 'contentType', 'normalizedName'], { unique: false });
          s.createIndex('by_tvg', ['serverId', 'contentType', 'tvgId'], { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'serverId' });
      };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { rej(rq.error); };
      rq.onblocked = function () { rej(new Error('blocked')); };
    });
    dbJob.catch(function () { dbJob = null; });
    return dbJob;
  }
  function tx(stores, mode, fn) {
    return idb().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(stores, mode), out;
        try { out = fn(t); } catch (e) { rej(e); return; }
        t.oncomplete = function () { res(out && 'result' in out ? out.result : undefined); };
        t.onerror = t.onabort = function () { rej(t.error || new Error('tx')); };
      });
    });
  }
  function bound(a, b) {
    if (typeof IDBKeyRange === 'undefined') return null;
    return b === undefined ? IDBKeyRange.only(a) : IDBKeyRange.bound(a, b);
  }
  function idbRaw() {
    var U = '\uffff';
    return {
      kind: 'indexeddb',
      putItems: function (serverId, contentType, recs) {
        return tx(['items'], 'readwrite', function (t) {
          var s = t.objectStore('items');
          recs.forEach(function (r) { s.put(r); });
        });
      },
      clearServer: function (serverId) {
        return tx(['items', 'meta'], 'readwrite', function (t) {
          try { t.objectStore('items').delete(bound([serverId], [serverId, U])); } catch (e) {}
          try { t.objectStore('meta').delete(serverId); } catch (e) {}
        });
      },
      setMeta: function (meta) { return tx(['meta'], 'readwrite', function (t) { t.objectStore('meta').put(meta); }); },
      getMeta: function (serverId) {
        return tx(['meta'], 'readonly', function (t) { return t.objectStore('meta').get(serverId); }).then(function (r) { return r || null; }, function () { return null; });
      },
      allMetas: function () {
        return tx(['meta'], 'readonly', function (t) {
          var out = [], rq = t.objectStore('meta').openCursor();
          rq.onsuccess = function () { var c = rq.result; if (!c) return; out.push(c.value); c['continue'](); };
          return { get result() { return out; } };
        }).then(function (v) { return v || []; }, function () { return []; });
      },
      scanTvg: function (sid, type, tvgId) {
        if (!tvgId) return Promise.resolve([]);
        return tx(['items'], 'readonly', function (t) {
          return t.objectStore('items').index('by_tvg').getAll(bound([sid, type, String(tvgId).toLowerCase()], [sid, type, String(tvgId).toLowerCase()]));
        }).then(function (v) { return v || []; }, function () { return []; });
      },
      scanName: function (sid, type, norm, exact) {
        if (!norm) return Promise.resolve([]);
        return tx(['items'], 'readonly', function (t) {
          return t.objectStore('items').index('by_name').getAll(bound([sid, type, norm], [sid, type, norm + U]));
        }).then(function (v) {
          v = v || [];
          return exact ? v.filter(function (r) { return r.normalizedName === norm; }) : v;
        }, function () { return []; });
      },
      listGroup: function (sid, type, group, offset, limit) {
        var lo = group == null ? [sid, type] : [sid, type, group], hi = [sid, type + U, U];
        return tx(['items'], 'readonly', function (t) {
          var out = [], seen = 0, rq = t.objectStore('items').index('by_group').openCursor(IDBKeyRange.bound(lo, hi));
          rq.onsuccess = function () {
            var c = rq.result; if (!c) return;
            if (seen++ >= offset) out.push(c.value);
            if (!limit || out.length < limit) c['continue']();
          };
          return { get result() { return out; } };
        }).then(function (v) { return v || []; }, function () { return []; });
      },
      countType: function (sid, type) {
        return tx(['items'], 'readonly', function (t) {
          return t.objectStore('items').index('by_type').count(bound([sid, type], [sid, type]));
        }).then(function (v) { return v || 0; }, function () { return 0; });
      }
    };
  }

  /* ---------------------------------------------------------------- in-memory backend (tests / no IndexedDB) */
  function memoryRaw() {
    var data = {}, metas = {}, seq = 0;
    function recs(sid, type) {
      var k = sid + '|' + type;
      if (!data[k]) data[k] = {};
      return data[k];
    }
    return {
      kind: 'memory',
      _data: data, _metas: metas,
      putItems: function (sid, type, list) {
        var r = recs(sid, type);
        list.forEach(function (x) { r[x.key] = x; });
        return Promise.resolve();
      },
      clearServer: function (sid) {
        Object.keys(data).forEach(function (k) { if (k.indexOf(sid + '|') === 0) delete data[k]; });
        delete metas[sid];
        return Promise.resolve();
      },
      setMeta: function (m) { metas[m.serverId] = m; return Promise.resolve(); },
      getMeta: function (sid) { return Promise.resolve(metas[sid] || null); },
      allMetas: function () { return Promise.resolve(Object.keys(metas).map(function (k) { return metas[k]; })); },
      scanTvg: function (sid, type, tvgId) {
        if (!tvgId) return Promise.resolve([]);
        var t = String(tvgId).toLowerCase();
        return Promise.resolve(Object.keys(recs(sid, type)).map(function (k) { return recs(sid, type)[k]; })
          .filter(function (r) { return String(r.tvgId).toLowerCase() === t; }));
      },
      scanName: function (sid, type, norm, exact) {
        if (!norm) return Promise.resolve([]);
        return Promise.resolve(Object.keys(recs(sid, type)).map(function (k) { return recs(sid, type)[k]; })
          .filter(function (r) { return exact ? r.normalizedName === norm : (r.normalizedName || '').indexOf(norm) === 0; })
          .sort(function (a, b) { return a.normalizedName < b.normalizedName ? -1 : a.normalizedName > b.normalizedName ? 1 : (a.name < b.name ? -1 : 1); }));
      },
      listGroup: function (sid, type, group, offset, limit) {
        var all = Object.keys(recs(sid, type)).map(function (k) { return recs(sid, type)[k]; })
          .filter(function (r) { return group == null || r.group === group; })
          .sort(function (a, b) { return a.key < b.key ? -1 : 1; });
        return Promise.resolve(all.slice(offset || 0, limit ? (offset || 0) + limit : undefined));
      },
      countType: function (sid, type) { return Promise.resolve(Object.keys(recs(sid, type)).length); }
    };
  }

  var backend = null;
  function getBackend() {
    if (backend) return backend;
    if (typeof indexedDB !== 'undefined') { backend = idbRaw(); return backend; }
    backend = memoryRaw();
    return backend;
  }
  function setBackend(b) { backend = b; }
  function resetBackend() { backend = null; }

  /* ---------------------------------------------------------------- high level */
  function metaKey(serverId) { return String(serverId); }

  function putItems(serverId, contentType, items, opts) {
    opts = opts || {};
    var raw = getBackend(), batch = opts.batch || 400, recs = [];
    for (var i = 0; i < items.length; i++) {
      var r = items[i] && items[i].key ? items[i] : compactItem(serverId, contentType, items[i]);
      if (r) recs.push(r);
    }
    var pos = 0;
    function step() {
      if (opts.signal && opts.signal.aborted) return Promise.reject(new Error('aborted'));
      if (pos >= recs.length) return Promise.resolve(recs.length);
      var part = recs.slice(pos, pos + batch); pos += batch;
      return raw.putItems(serverId, contentType, part).then(function () {
        if (opts.onProgress) { try { opts.onProgress(Math.min(pos, recs.length), recs.length); } catch (e) {} }
        if (opts.pause) return new Promise(function (r) { setTimeout(r, opts.pause); }).then(step);
        if (opts.yieldEvery) return new Promise(function (r) { setTimeout(r, 0); }).then(step);
        return step();
      });
    }
    return step();
  }

  function clearServer(serverId) { return getBackend().clearServer(String(serverId)).catch(function () {}); }
  function setMeta(meta) { meta.serverId = metaKey(meta.serverId); return getBackend().setMeta(meta); }
  function getMeta(serverId) { return getBackend().getMeta(String(serverId)); }
  function allMetas() { return getBackend().allMetas(); }
  function countType(serverId, type) { return getBackend().countType(String(serverId), type); }
  function listGroup(serverId, type, group, offset, limit) { return getBackend().listGroup(String(serverId), type, group, offset || 0, limit || 50); }

  /* Find alternative sources for the same title across all OTHER synced servers.
     query: { excludeServerId, contentType, tvgId, name, triedSourceUrls, forceDegraded }
     servers: map or array with { id, name, baseUrl, username, password } (to expand the ref into a URL)
     opts.health: Match.createHostHealth() instance (optional).
     Returns [{ serverId, serverName, contentType, id, name, tvgId, url, ref, icon, poster }] ranked best first. */
  function findAlternatives(query, servers, opts) {
    opts = opts || {};
    query = query || {};
    var health = opts.health || null;
    var raw = getBackend();
    return raw.allMetas().then(function (metas) {
      var byId = {};
      (servers || []).forEach(function (s) { if (s) byId[String(s.id)] = s; });
      var ids = [];
      metas.forEach(function (m) { if (String(m.serverId) !== String(query.excludeServerId)) ids.push(String(m.serverId)); });
      Object.keys(byId).forEach(function (id) { if (id !== String(query.excludeServerId) && ids.indexOf(id) < 0) ids.push(id); });
      if (!ids.length) return [];
      var found = [], seen = {};
      function add(list) {
        (list || []).forEach(function (r) {
          if (seen[r.key]) return; seen[r.key] = 1;
          var srv = byId[String(r.serverId)];
          if (!srv) return;
          found.push({
            serverId: String(r.serverId), serverName: srv.name || '', contentType: r.contentType, id: r.id,
            name: r.name, tvgId: r.tvgId || '', ref: r.ref, icon: r.icon || r.poster || '',
            url: expandRef(srv, { username: srv.username, password: srv.password }, r.ref)
          });
        });
      }
      var norm = M.normalizeUnifiedTitle(query.name);
      var chain = Promise.resolve();
      ids.forEach(function (sid) {
        chain = chain.then(function () {
          return raw.scanTvg(sid, query.contentType, query.tvgId).then(add);
        }).then(function () {
          return raw.scanName(sid, query.contentType, norm, true).then(add);
        }).then(function () {
          // prefix search for long titles ("FILME COMPLETO 2" vs "FILME COMPLETO")
          return (norm.length >= 8 && !found.length) ? raw.scanName(sid, query.contentType, norm.slice(0, Math.max(6, norm.length - 3)), false).then(add) : null;
        });
      });
      return chain.then(function () {
        var pool = health ? health.filterHealthy(found) : found;
        var ranked = M.rankCandidates(pool, { tvgId: query.tvgId, name: query.name, contentType: query.contentType }, {
          triedSourceUrls: query.triedSourceUrls || []
        });
        if (health) {
          ranked = ranked.map(function (c) { c.hostDegraded = health.isDegraded(c.url); return c; });
          ranked.sort(function (a, b) { return (a.hostDegraded ? 1 : 0) - (b.hostDegraded ? 1 : 0); });
        }
        return ranked;
      });
    }).catch(function () { return []; });
  }

  /* Search every synced server (active included). text is matched on the start of the normalised name.
     servers: map/array with id, name, baseUrl, username, password (to expand URLs).
     Returns { results: [{ serverId, serverName, contentType, id, name, url, icon, poster }], total }. */
  function searchAcross(query, servers, opts) {
    opts = opts || {};
    query = query || {};
    var raw = getBackend(), limit = opts.limit || 120;
    var byId = {};
    (servers || []).forEach(function (s) { if (s) byId[String(s.id)] = s; });
    return raw.allMetas().then(function (metas) {
      var ids = metas.map(function (m) { return String(m.serverId); });
      Object.keys(byId).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
      var out = [], chain = Promise.resolve(), norm = M.normalizeUnifiedTitle(query.text || query.name || '');
      if (!norm) return { results: [], total: 0 };
      ids.forEach(function (sid) {
        chain = chain.then(function () {
          var types = query.contentType ? [query.contentType] : ['live', 'movie', 'series'];
          var c2 = Promise.resolve();
          types.forEach(function (t) {
            c2 = c2.then(function () {
              if (out.length >= limit) return;
              return raw.scanName(sid, t, norm, false).then(function (list) {
                var srv = byId[sid];
                (list || []).forEach(function (r) {
                  if (out.length >= limit || !srv) return;
                  out.push({
                    serverId: sid, serverName: srv.name || '', contentType: r.contentType, id: r.id, name: r.name,
                    tvgId: r.tvgId || '', group: r.group || '', ref: r.ref, icon: r.icon || r.poster || '',
                    url: expandRef(srv, { username: srv.username, password: srv.password }, r.ref)
                  });
                });
              });
            });
          });
          return c2;
        });
      });
      return chain.then(function () {
        out.sort(function (a, b) { return M.scoreCandidate(b, { name: query.text, contentType: b.contentType }) - M.scoreCandidate(a, { name: query.text, contentType: a.contentType }); });
        return { results: out, total: out.length };
      });
    }).catch(function () { return { results: [], total: 0 }; });
  }

  return {
    DB_NAME: DB, VERSION: VER,
    compactRef: compactRef, parseRef: parseRef, expandRef: expandRef, refFromUrl: refFromUrl, compactItem: compactItem,
    getBackend: getBackend, setBackend: setBackend, resetBackend: resetBackend, memoryRaw: memoryRaw,
    putItems: putItems, clearServer: clearServer, setMeta: setMeta, getMeta: getMeta, allMetas: allMetas,
    countType: countType, listGroup: listGroup,
    findAlternatives: findAlternatives, searchAcross: searchAcross
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CatalogIndex;
