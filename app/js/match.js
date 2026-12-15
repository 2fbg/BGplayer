/* Title normalisation, cross-server candidate scoring and host health.
   Shared by the catalog index (alternative sources, cross-server search) and the player failover.
   ES5 on purpose: runs on old LG webOS / Tizen engines. */
var Match = (function () {
  var STRIP_WORDS = ['FHD', 'UHD', '4K', '1080P', '1080I', '720P', '720I', '576P', '480P', 'HD', 'SD', 'BR',
    'BLURAY', 'BRASIL', 'BRAZIL', 'HEVC', 'H265', 'H264', 'X265', 'X264', '10BIT', 'HDR', 'HQ', 'VIP'];
  var STRIP_RE = new RegExp('(^| )(?:' + STRIP_WORDS.join('|') + ')(?= |$)', 'g');

  function normalizeUnifiedTitle(title) {
    var s = String(title == null ? '' : title);
    try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    s = s.toUpperCase();
    // "+ " marks like "4K+" and punctuation become spaces
    s = s.replace(/[^0-9A-Z]+/g, ' ');
    s = s.replace(/^\s+|\s+$/g, '');
    if (!s) return '';
    // drop suffix words wherever they appear as a whole word
    s = s.replace(STRIP_RE, ' ');
    s = s.replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
    return s;
  }

  function qualityOf(name) {
    var s = String(name || '').toUpperCase();
    if (/\b(4K|UHD|2160P)\b/.test(s)) return 3;
    if (/\b(FHD|1080P|1080I)\b/.test(s)) return 2;
    if (/\b(HD|720P|720I)\b/.test(s)) return 1;
    return 0;
  }

  function titleScore(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 100;
    var short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
    if (short.length >= 3 && long.indexOf(short) === 0) return 60;
    if (short.length >= 4 && long.indexOf(short) >= 0) return 40;
    return 0;
  }

  /* Query: { tvgId, name }. Candidate: { tvgId, name, contentType }.
     Returns 0 when the candidate is not the same title. tvg-id match alone is enough (highest priority). */
  function scoreCandidate(cand, query) {
    query = query || {}; cand = cand || {};
    var s = 0, tvgHit = false;
    if (query.tvgId && cand.tvgId && String(query.tvgId).trim() !== '' &&
        String(cand.tvgId).trim().toLowerCase() === String(query.tvgId).trim().toLowerCase()) {
      s += 200; tvgHit = true;
    }
    var qn = normalizeUnifiedTitle(query.name), cn = normalizeUnifiedTitle(cand.name);
    var ts = titleScore(qn, cn);
    if (!tvgHit && !ts) return 0;
    // with a tvg-id hit, the title is only a small bonus; without it, the title decides
    s += ts;
    s += qualityOf(cand.name) * 5;
    if (query.contentType && cand.contentType && cand.contentType !== query.contentType) return 0;
    return s;
  }

  /* Rank candidates, drop duplicates by URL (or id+server) and already tried URLs. */
  function rankCandidates(cands, query, opts) {
    opts = opts || {};
    var tried = {}, out = [];
    (opts.triedSourceUrls || []).forEach(function (u) { tried[String(u)] = 1; });
    (cands || []).forEach(function (c) {
      var sc = scoreCandidate(c, query);
      if (sc <= 0) return;
      if (c.url && tried[String(c.url)]) return;
      if (opts.healthy && !opts.healthy(c)) sc -= 50;
      out.push({ cand: c, score: sc });
    });
    out.sort(function (a, b) { return b.score - a.score; });
    var seen = {}, list = [];
    out.forEach(function (x) {
      var k = x.cand.url ? 'u:' + x.cand.url : (x.cand.serverId || '') + ':' + (x.cand.id || '');
      if (seen[k]) return; seen[k] = 1;
      list.push(x.cand);
    });
    return list;
  }

  function hostOf(url) {
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#]+)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : String(url || '');
  }

  /* Host health kept in memory for a short window (default 7 minutes). */
  function createHostHealth(opts) {
    opts = opts || {};
    var windowMs = opts.windowMs || 7 * 60 * 1000;
    function now() { return opts.now ? opts.now() : Date.now(); }
    var fail = {};
    function host(u) { return hostOf(u); }
    return {
      windowMs: windowMs,
      markFailure: function (url) { fail[host(url)] = now(); },
      markSuccess: function (url) { delete fail[host(url)]; },
      isDegraded: function (url) {
        var t = fail[host(url)];
        return t != null && (now() - t) < windowMs;
      },
      /* first index in the list whose host is not degraded, falling back to 0 */
      preferredStartIndex: function (urls) {
        urls = urls || [];
        for (var i = 0; i < urls.length; i++) if (!this.isDegraded(urls[i])) return i;
        return 0;
      },
      /* candidate filter: prefer healthy hosts, drop degraded ones when asked */
      filterHealthy: function (cands, force) {
        var self = this;
        if (force) return (cands || []).slice();
        var ok = (cands || []).filter(function (c) { return !c.url || !self.isDegraded(c.url); });
        return ok.length ? ok : (cands || []).slice();
      },
      _fail: fail
    };
  }

  var api = {
    STRIP_WORDS: STRIP_WORDS,
    normalizeUnifiedTitle: normalizeUnifiedTitle,
    qualityOf: qualityOf,
    titleScore: titleScore,
    scoreCandidate: scoreCandidate,
    rankCandidates: rankCandidates,
    hostOf: hostOf,
    createHostHealth: createHostHealth
  };
  return api;
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Match;
