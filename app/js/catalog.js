/* Hybrid catalog loader: Xtream JSON first (one stage at a time, arrays freed between stages) and a streaming
   M3U fallback (get.php) that only runs when the JSON API fails for a non-authentication, non-429 reason.
   Records go to CatalogIndex (compact refs, batch writes). While the player is buffering/playing, batches pause
   ~1200 ms so the TV CPU is not starved and the channel does not start with a black screen. ES5. */
var CatalogLoader = (function () {
  var N = (typeof Net !== 'undefined') ? Net : null;
  var S = (typeof Servers !== 'undefined') ? Servers : null;
  var pickPlayPauseMs = 1200;
  var playing = false;
  var listeners = [];

  function resolveDeps(opts) {
    opts = opts || {};
    return {
      net: opts.net || N,
      servers: opts.servers || S,
      index: opts.index || (typeof CatalogIndex !== 'undefined' ? CatalogIndex : null)
    };
  }

  function setPlaying(on) {
    on = !!on;
    if (playing === on) return;
    playing = on;
    listeners.forEach(function (fn) { try { fn(on); } catch (e) {} });
  }
  function isPlaying() { return playing; }
  function onPlayingChange(fn) { listeners.push(fn); }
  function waitIdle(signal) {
    return new Promise(function (res) {
      function chk() {
        if (!playing || (signal && signal.aborted)) { res(); return; }
        setTimeout(chk, 250);
      }
      chk();
    });
  }

  function arr(v) {
    return Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.keys(v).map(function (k) { return v[k]; }) : []);
  }

  function makeUrls(base, user, pass) {
    var q = 'username=' + encodeURIComponent(user || '') + '&password=' + encodeURIComponent(pass || '');
    return {
      api: function (action) { return base + '/player_api.php?' + q + (action ? '&action=' + encodeURIComponent(action) : ''); },
      m3u: base + '/get.php?type=m3u_plus&output=ts&' + q
    };
  }

  /* Load one server. server: { id, name, baseUrl, ... }, creds: { username, password }.
     opts: { background, onProgress(percent, text), index, net, requestText, classify (bool) }
     Returns Promise<meta> and stores meta in CatalogIndex. */
  function load(server, creds, opts) {
    opts = opts || {};
    var d = resolveDeps(opts), net = d.net, index = d.index, servers = d.servers;
    creds = creds || {};
    var serverId = String(server.id || server.name || 'server');
    var base = servers ? servers.normBase(server.baseUrl) : String(server.baseUrl || '').replace(/\/+$/, '');
    var urls = makeUrls(base, creds.username, creds.password);
    var background = !!opts.background;
    var onProgress = opts.onProgress || function () {};
    var start = Date.now();
    var metrics = { totalChannels: 0, totalVOD: 0, totalSeries: 0, totalGroups: 0 };
    var meta = {
      serverId: serverId, status: 'loading', percent: 0, updatedAt: 0,
      epgUrl: servers ? servers.deriveEpgUrl(server, creds) : (server.epgUrl || ''),
      sourceKind: 'xtream', failedStages: [], errorKind: ''
    };
    if (opts.signal) opts.signal.onAbort = opts.signal.onAbort || null;

    function progress(p, text) {
      meta.percent = Math.max(0, Math.min(100, Math.round(p)));
      try { onProgress(meta.percent, text || ''); } catch (e) {}
    }
    function saveMeta() {
      meta.totalChannels = metrics.totalChannels; meta.totalVOD = metrics.totalVOD;
      meta.totalSeries = metrics.totalSeries; meta.totalGroups = metrics.totalGroups;
      if (!index) return Promise.resolve();
      return index.setMeta(meta).catch(function () {});
    }

    // per-server background controller: aborted by BgSync on a manual foreground connect
    var ctl = net.createStallAwareAbortController({ background: background });
    var aborted = false;
    var bgHandle = opts.bgHandle;
    function checkAbort() {
      if (aborted) { var e = new net.ApiError('Sincronização cancelada.', 'abort'); throw e; }
      if (bgHandle && bgHandle.aborted) { aborted = true; ctl.abort('user'); var e2 = new net.ApiError('Sincronização cancelada.', 'abort'); throw e2; }
    }
    function getJson(url, timeoutMs) {
      checkAbort();
      var c = timeoutMs ? net.createStallAwareAbortController({ initialResponseMs: timeoutMs, hardCeilingMs: Math.max(timeoutMs * 3, 20000) }) : ctl;
      var p = net.requestText(url, c, { timeout: timeoutMs || 30000 });
      if (bgHandle) {
        var watch = setInterval(function () { if (bgHandle.aborted) { aborted = true; c.abort('user'); } }, 200);
        p = p.then(function (v) { clearInterval(watch); return v; }, function (e) { clearInterval(watch); throw e; });
      }
      return p.then(function (txt) { return net.parseSafeJsonResponse(txt); }).then(function (v) {
        checkAbort();
        return v;
      });
    }

    function writeStage(contentType, rawList, groupField) {
      var groups = {};
      var items = rawList.map(function (r) {
        if (groupField && r && r.group == null && r.category_id != null) {
          r.group = groupField[String(r.category_id)] || '';
        }
        if (r && r.group) groups[r.group] = (groups[r.group] || 0) + 1;
        return r;
      }).filter(Boolean);
      var count = items.length;
      return (function batchWrite() {
        if (!count) return Promise.resolve(0);
        return waitIdle(ctl).then(function () {
          checkAbort();
          return index.putItems(serverId, contentType, items, {
            batch: 400, pause: playing ? pickPlayPauseMs : 0, yieldEvery: !playing, signal: { get aborted() { return aborted || (bgHandle && bgHandle.aborted); } },
            onProgress: function (done) { progress(meta.percent, 'index ' + contentType + ' ' + done + '/' + count); }
          });
        }).then(function () {
          // let the TV free the arrays before the next stage
          items = null; rawList = null;
          return count;
        });
      })();
    }

    function catMap(list) {
      var m = {};
      (list || []).forEach(function (c) { if (c && c.category_id != null) m[String(c.category_id)] = String(c.category_name || ''); });
      return m;
    }

    function jsonStages() {
      var liveCats, vodCats, serCats, streams;
      progress(5, 'auth');
      return getJson(urls.api(''), 7000).then(function (auth) {
        net.classifyAuthReply(auth);
        progress(12, 'live');
        return getJson(urls.api('get_live_categories'));
      }).then(function (v) {
        liveCats = arr(v);
        return getJson(urls.api('get_live_streams'));
      }).then(function (v) {
        streams = arr(v);
        var cm = catMap(liveCats), g = {};
        streams.forEach(function (s) { var grp = cm[String(s.category_id)] || ''; s.group = grp; if (grp) g[grp] = (g[grp] || 0) + 1; });
        metrics.totalChannels = streams.length; metrics.liveGroups = g;
        return writeStage('live', streams, cm);
      }).then(function () {
        liveCats = null; streams = null; progress(40, 'vod');
        return getJson(urls.api('get_vod_categories'));
      }).then(function (v) {
        vodCats = arr(v);
        return getJson(urls.api('get_vod_streams'));
      }).then(function (v) {
        streams = arr(v);
        var cm = catMap(vodCats), g = {};
        streams.forEach(function (s) { s.group = cm[String(s.category_id)] || ''; if (s.group) g[s.group] = (g[s.group] || 0) + 1; });
        metrics.totalVOD = streams.length; metrics.vodGroups = g;
        return writeStage('movie', streams, cm);
      }).then(function () {
        vodCats = null; streams = null; progress(70, 'series');
        return getJson(urls.api('get_series_categories'));
      }).then(function (v) {
        serCats = arr(v);
        return getJson(urls.api('get_series'));
      }).then(function (v) {
        streams = arr(v);
        var cm = catMap(serCats), g = {};
        streams.forEach(function (s) { s.group = cm[String(s.category_id)] || ''; if (s.group) g[s.group] = (g[s.group] || 0) + 1; });
        metrics.totalSeries = streams.length; metrics.seriesGroups = g;
        return writeStage('series', streams, cm);
      }).then(function () {
        serCats = null; streams = null;
        metrics.totalGroups = Object.keys(metrics.liveGroups || {}).length + Object.keys(metrics.vodGroups || {}).length + Object.keys(metrics.seriesGroups || {}).length;
        meta.groupCounts = { live: metrics.liveGroups || {}, movie: metrics.vodGroups || {}, series: metrics.seriesGroups || {} };
        meta.elapsedMs = Date.now() - start;
      });
    }

    function m3uFallback(reason) {
      progress(5, 'm3u');
      meta.sourceKind = 'm3u_fallback';
      meta.fallbackReason = (reason && (reason.kind || reason.message)) || 'json-failed';
      var counts = { live: 0, movie: 0, series: 0 };
      var groups = { live: {}, movie: {}, series: {} };
      var buf = { live: [], movie: [], series: [] };
      var chain = Promise.resolve();
      function flush(kind) {
        var list = buf[kind]; buf[kind] = [];
        if (!list.length) return;
        chain = chain.then(function () {
          return waitIdle(ctl).then(function () {
            checkAbort();
            return index.putItems(serverId, kind, list, { batch: 400, pause: playing ? pickPlayPauseMs : 0, yieldEvery: !playing });
          });
        });
      }
      var parser = net.createM3uParser(function (e) {
        var kind = e.contentType;
        if (!counts[kind] && !(kind in counts)) return;
        var item = { id: e.id, ext: e.ext, name: e.name, group: e.group, tvgId: e.tvgId, icon: e.icon, url: e.url };
        buf[kind].push(item);
        counts[kind]++;
        if (e.group) groups[kind][e.group] = (groups[kind][e.group] || 0) + 1;
        if (buf[kind].length >= 1500) flush(kind);
      });
      return net.requestText(urls.m3u, ctl, {
        timeout: 30000,
        onChunk: function (piece) { parser.feed(piece); }
      }).then(function () {
        parser.end();
        ['live', 'movie', 'series'].forEach(flush);
        return chain;
      }).then(function () {
        metrics.totalChannels = counts.live; metrics.totalVOD = counts.movie; metrics.totalSeries = counts.series;
        metrics.liveGroups = groups.live; metrics.vodGroups = groups.movie; metrics.seriesGroups = groups.series;
        metrics.totalGroups = Object.keys(groups.live).length + Object.keys(groups.movie).length + Object.keys(groups.series).length;
        meta.groupCounts = { live: groups.live, movie: groups.movie, series: groups.series };
        meta.elapsedMs = Date.now() - start;
        meta.sourceKind = 'm3u_fallback';
      });
    }

    if (index) meta = Object.assign({}, meta);
    return Promise.resolve().then(function () {
      if (index && index.clearServer) return index.clearServer(serverId);
    }).then(function () {
      if (!index) throw new net.ApiError('Índice de catálogo indisponível.', 'index');
      return jsonStages();
    }).then(function () {
      return { done: true };
    }, function (e) {
      var authErr = e && (e.isAuthError || e.kind === 'auth');
      var limited = e && (e.isRateLimited || (e.kind === 'http' && Number(e.status) === 429));
      var quotaErr = e && /Quota/i.test(String(e.name || e.message || e));
      if (quotaErr) {
        // the TV's storage is full: drop this server's partial index so there is room again
        try { if (index) index.clearServer(serverId); } catch (x) {}
        meta.status = 'error'; meta.errorKind = 'storage';
        throw e;
      }
      var cancelled = bgHandle && bgHandle.aborted;
      if (authErr || limited || cancelled || (e && e.kind === 'abort')) {
        meta.status = cancelled || (e && e.kind === 'abort') ? 'cancelled' : 'error';
        meta.errorKind = authErr ? 'auth' : limited ? 'rate_limit' : 'abort';
        throw e;
      }
      // JSON failed for a network/server/parse reason: stream the M3U instead
      try { if (index) index.clearServer(serverId); } catch (x) {}
      return m3uFallback(e).then(function () { return { done: true, fallback: true }; });
    }).then(function () {
      meta.status = 'ok'; meta.percent = 100; meta.updatedAt = Date.now();
      progress(100, 'done');
      return saveMeta().then(function () { return meta; });
    }, function (e) {
      meta.percent = 100; meta.updatedAt = Date.now();
      return saveMeta().then(function () { throw e; });
    });
  }

  return {
    setPlaying: setPlaying, isPlaying: isPlaying, onPlayingChange: onPlayingChange,
    load: load, makeUrls: makeUrls
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CatalogLoader;
