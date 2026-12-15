/* Network helpers shared by the login, the catalog loader and the background sync:
   - typed errors (isAuthError / isHtmlResponse / isRateLimited)
   - defensive JSON parser (HTML disguised as JSON, XUI debug pages)
   - stall-aware abort controller (first reply 20 s, stall 30 s reset on every chunk, hard ceiling 300 s / 240 s in background)
   - streaming text fetch (fetch + ReadableStream where available, XHR onprogress on old engines)
   - streaming M3U parser (never keeps the whole playlist text in memory on new engines)
   ES5 style on purpose. */
var Net = (function () {
  function ApiError(message, kind, extra) {
    this.message = message;
    this.kind = kind || 'error';
    this.name = 'NetApiError';
    this.isAuthError = !!(extra && extra.isAuthError);
    this.isHtmlResponse = !!(extra && extra.isHtmlResponse);
    this.isRateLimited = !!(extra && extra.isRateLimited);
    this.status = extra && extra.status;
    if (extra) for (var k in extra) if (!(k in this)) this[k] = extra[k];
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  var AUTH_STATUS = /^(expired|disabled|banned|suspended)$/i;

  /* Classify an Xtream player_api reply. Returns the same object, or throws a typed ApiError. */
  function classifyAuthReply(d) {
    if (!d || typeof d !== 'object') return d;
    var ui = d.user_info;
    if (ui && typeof ui === 'object') {
      var auth = ui.auth;
      if (auth === 0 || auth === '0' || auth === false) {
        var st = String(ui.status || '').toLowerCase();
        throw new ApiError(st === 'expired' ? 'A conta expirou no servidor.' : 'Servidor recusou o usuário ou a senha.',
          'auth', { isAuthError: true, statusText: ui.status || '' });
      }
      if (ui.status != null && AUTH_STATUS.test(String(ui.status))) {
        throw new ApiError('Conta ' + ui.status + ' no servidor.', 'auth', { isAuthError: true, statusText: String(ui.status) });
      }
    }
    return d;
  }

  function htmlLike(txt) {
    var head = String(txt || '').slice(0, 4000);
    return /^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head) || /<html[\s>]/i.test(head);
  }

  /* Defensive JSON parser: trims BOM/warnings, rejects HTML pages and XUI debug output with a typed error. */
  function parseSafeJsonResponse(txt) {
    if (txt == null) throw new ApiError('Resposta vazia do servidor.', 'empty');
    var s = String(txt).replace(/^\uFEFF/, '').replace(/^\s+|\s+$/g, '');
    if (!s) throw new ApiError('Resposta vazia do servidor.', 'empty');
    if (htmlLike(s)) {
      var xui = /xui|debug|whoops|fatal error|stack trace/i.test(s);
      throw new ApiError(xui ? 'O painel devolveu uma página de depuração (HTML), não dados IPTV.'
        : 'Este endereço respondeu com uma página web, não dados IPTV.', 'html', { isHtmlResponse: true, xuiDebug: xui });
    }
    try { return JSON.parse(s); } catch (e) {}
    // warnings before the data: try the outermost {...} first, then the outermost [...]
    var edges = [[s.indexOf('{'), s.lastIndexOf('}')], [s.indexOf('['), s.lastIndexOf(']')]];
    for (var ei = 0; ei < edges.length; ei++) {
      if (edges[ei][0] >= 0 && edges[ei][1] > edges[ei][0]) {
        try { return JSON.parse(s.slice(edges[ei][0], edges[ei][1] + 1)); } catch (e2) {}
      }
    }
    if (/<html|<!doctype/i.test(s.slice(0, 2000))) {
      throw new ApiError('O endereço respondeu com uma página web, não dados IPTV.', 'html', { isHtmlResponse: true });
    }
    throw new ApiError('O servidor enviou uma resposta ilegível.', 'parse');
  }

  function httpError(status) {
    status = Number(status) || 0;
    if (status === 401 || status === 403) {
      return new ApiError('O servidor recusou a ligação (erro ' + status + ').', 'http', { status: status, isAuthError: true });
    }
    if (status === 429) {
      return new ApiError('Limite de pedidos atingido (429). Aguarde alguns instantes.', 'http', { status: status, isRateLimited: true });
    }
    if (status === 404) return new ApiError('Nada encontrado neste endereço (404).', 'http', { status: status });
    if (status >= 500) return new ApiError('Problema no servidor do provedor (erro ' + status + ').', 'http', { status: status });
    return new ApiError('O servidor respondeu com erro ' + status + '.', 'http', { status: status });
  }

  /* ---------------------------------------------------------------- stall-aware controller */
  function createStallAwareAbortController(opts) {
    opts = opts || {};
    var initialMs = opts.initialResponseMs || 20000;
    var stallMs = opts.stallWatchdogMs || 30000;
    var hardMs = opts.background ? (opts.backgroundSyncMs || 240000) : (opts.hardCeilingMs || 300000);
    var inner = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var state = { aborted: false, reason: '', gotFirst: false, chunks: 0, startedAt: Date.now(), lastActivityAt: Date.now() };
    var tInitial = null, tStall = null, tHard = null, finished = false;

    function clear() { clearTimeout(tInitial); clearTimeout(tStall); clearTimeout(tHard); tInitial = tStall = tHard = null; }
    function fire(reason) {
      if (state.aborted || finished) return;
      state.aborted = true; state.reason = reason;
      clear();
      try { if (inner && inner.abort) inner.abort(); } catch (e) {}
      if (typeof opts.onAbort === 'function') { try { opts.onAbort(reason); } catch (e) {} }
    }
    // public abort() (user / server switch) does not count as a watchdog reason unless given
    var ctl = {
      signal: inner ? inner.signal : { aborted: false, addEventListener: function () {} },
      state: state,
      touch: function () {
        if (finished || state.aborted) return;
        state.gotFirst = true; state.chunks++; state.lastActivityAt = Date.now();
        clearTimeout(tInitial); tInitial = null;
        clearTimeout(tStall);
        tStall = setTimeout(function () { fire('stall'); }, stallMs);
      },
      headersReceived: function () { ctl.touch(); },
      finish: function () { finished = true; clear(); },
      abort: function (reason) { fire(reason || 'user'); },
      isAborted: function () { return state.aborted; }
    };
    tInitial = setTimeout(function () { fire('initial-timeout'); }, initialMs);
    tHard = setTimeout(function () { fire('hard-ceiling'); }, hardMs);
    return ctl;
  }

  /* ---------------------------------------------------------------- text download */
  function errorFromAbort(ctl) {
    var r = ctl && ctl.state ? ctl.state.reason : '';
    if (r === 'initial-timeout') return new ApiError('O servidor não respondeu a tempo.', 'timeout');
    if (r === 'stall') return new ApiError('A ligação parou de receber dados.', 'timeout');
    if (r === 'hard-ceiling') return new ApiError('O download passou do limite de tempo.', 'timeout');
    return new ApiError('Pedido cancelado.', 'abort');
  }

  /* requestText(url, ctl, opts): Promise<string>. opts.onChunk(text, totalChars) is called for each piece
     where ReadableStream exists; on the XHR path the growing text is sliced (old engines). */
  function requestText(url, ctl, opts) {
    opts = opts || {};
    ctl = ctl || createStallAwareAbortController({ initialResponseMs: opts.timeout || 20000 });
    return new Promise(function (resolve, reject) {
      var done = false;
      function ok(v) { if (done) return; done = true; ctl.finish(); resolve(v); }
      function fail(e) { if (done) return; done = true; ctl.finish(); reject(e); }
      ctl.signal.addEventListener && ctl.signal.addEventListener('abort', function () {
        fail(errorFromAbort(ctl));
      });
      if (typeof fetch === 'function') {
        var headers = {};
        try { if (opts.headers) headers = opts.headers; } catch (e) {}
        fetch(url, { signal: ctl.signal, cache: 'no-store', headers: headers }).then(function (r) {
          ctl.headersReceived();
          if (!r.ok) throw httpError(r.status);
          var total = 0;
          if (r.body && typeof r.body.getReader === 'function') {
            var reader = r.body.getReader(), dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
            var out = '';
            function pump() {
              return reader.read().then(function (res) {
                if (res.done) return out;
                ctl.touch();
                var piece = res.value ? (dec ? dec.decode(res.value, { stream: true }) : '') : '';
                if (piece) {
                  total += piece.length; out += piece;
                  if (opts.onChunk) { try { opts.onChunk(piece, total); } catch (e) {} }
                  if (opts.maxChars && total > opts.maxChars) { try { reader.cancel(); } catch (e) {} return out; }
                }
                return pump();
              });
            }
            return pump().then(function (txt) { ok(txt); }, function (e) { throw e; });
          }
          return r.text().then(function (txt) { ctl.touch(); if (opts.onChunk) { try { opts.onChunk(txt, txt.length); } catch (e) {} } ok(txt); });
        }).catch(function (e) {
          if (done) return;
          if (e instanceof ApiError) { fail(e); return; }
          if (ctl.isAborted && ctl.isAborted()) { fail(errorFromAbort(ctl)); return; }
          fail(new ApiError('Não foi possível ligar ao servidor.', 'network'));
        });
        return;
      }
      // XHR path (old webOS / Tizen engines without fetch or AbortController)
      var x = new XMLHttpRequest(), seen = 0;
      try { x.open('GET', url, true); x.timeout = opts.timeout || 30000; x.setRequestHeader('Cache-Control', 'no-store'); } catch (e) { fail(new ApiError('Não foi possível ligar ao servidor.', 'network')); return; }
      x.onprogress = function () {
        if (done) return;
        ctl.touch();
        if (opts.onChunk) {
          var txt = x.responseText || '';
          if (txt.length > seen) { try { opts.onChunk(txt.slice(seen), txt.length); } catch (e) {} seen = txt.length; }
        }
      };
      x.onload = function () {
        if (done) return;
        if (x.status < 200 || x.status >= 300) { fail(httpError(x.status)); return; }
        ok(x.responseText || '');
      };
      x.onerror = function () { fail(new ApiError('Não foi possível ligar ao servidor.', 'network')); };
      x.ontimeout = function () { fail(new ApiError('O servidor não respondeu a tempo.', 'timeout')); };
      ctl.signal.addEventListener && ctl.signal.addEventListener('abort', function () { try { x.abort(); } catch (e) {} });
      try { x.send(); } catch (e) { fail(new ApiError('Não foi possível ligar ao servidor.', 'network')); }
    });
  }

  /* GET JSON with a fresh stall-aware controller. opts: {background, onChunk, extra}. */
  function getJson(url, opts) {
    opts = opts || {};
    var ctl = opts.controller || createStallAwareAbortController(opts);
    var p = requestText(url, ctl, opts).then(function (txt) { return parseSafeJsonResponse(txt); });
    if (opts.classifyAuth) p = p.then(classifyAuthReply);
    return p;
  }

  /* ---------------------------------------------------------------- M3U streaming parser */
  function parseExtinf(line) {
    var out = { tvgId: '', tvgName: '', logo: '', group: '', name: '' };
    var attrs = line.slice(line.indexOf(':') + 1), comma = -1, inQ = false;
    for (var i = 0; i < attrs.length; i++) {
      var c = attrs.charAt(i);
      if (c === '"') inQ = !inQ;
      else if (c === ',' && !inQ) { comma = i; break; }
    }
    var head = comma >= 0 ? attrs.slice(0, comma) : attrs;
    out.name = (comma >= 0 ? attrs.slice(comma + 1) : '').replace(/^\s+|\s+$/g, '');
    var re = /([\w-]+)\s*=\s*"([^"]*)"/g, m;
    while ((m = re.exec(head))) {
      var k = m[1].toLowerCase();
      if (k === 'tvg-id') out.tvgId = m[2];
      else if (k === 'tvg-name') out.tvgName = m[2];
      else if (k === 'tvg-logo') out.logo = m[2];
      else if (k === 'group-title') out.group = m[2];
    }
    if (!out.name) out.name = out.tvgName;
    return out;
  }

  /* Kind + id + ext from a get.php URL: .../live/user/pass/123.ts, .../movie/user/pass/45.mp4, .../series/... */
  function infoFromM3uUrl(url) {
    var u = String(url || '').split('?')[0];
    var m = /\/(live|movie|series)\/[^\/]+\/[^\/]+\/(\d+)\.([A-Za-z0-9]+)$/.exec(u);
    if (m) return { kind: m[1], id: m[2], ext: m[3].toLowerCase() };
    m = /\/(\d+)\.([A-Za-z0-9]+)$/.exec(u);
    return { kind: 'live', id: m ? m[1] : String(u.length), ext: m ? m[2].toLowerCase() : 'ts' };
  }

  function createM3uParser(onEntry) {
    var buf = '', pending = null, count = 0;
    function handleLine(raw) {
      var line = raw.replace(/\r$/, '').replace(/^\s+|\s+$/g, '');
      if (!line) return;
      if (line.charAt(0) === '#') {
        if (/^#EXTINF/i.test(line)) pending = parseExtinf(line);
        return;
      }
      if (!/^https?:\/\//i.test(line)) { pending = null; return; }
      var meta = pending || { tvgId: '', tvgName: '', logo: '', group: '', name: '' };
      pending = null;
      count++;
      var info = infoFromM3uUrl(line);
      onEntry({
        contentType: info.kind, id: info.id, ext: info.ext,
        name: meta.name || (info.kind + ' ' + info.id), tvgId: meta.tvgId,
        group: meta.group || '', icon: meta.logo || '', url: line
      });
    }
    return {
      feed: function (chunk) {
        if (!chunk) return;
        buf += chunk;
        var idx;
        while ((idx = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, idx)); buf = buf.slice(idx + 1); }
      },
      end: function () { if (buf) { handleLine(buf); buf = ''; } return count; },
      count: function () { return count; }
    };
  }

  return {
    ApiError: ApiError,
    parseSafeJsonResponse: parseSafeJsonResponse,
    classifyAuthReply: classifyAuthReply,
    httpError: httpError,
    isHtmlText: htmlLike,
    createStallAwareAbortController: createStallAwareAbortController,
    requestText: requestText,
    getJson: getJson,
    createM3uParser: createM3uParser,
    parseExtinf: parseExtinf,
    infoFromM3uUrl: infoFromM3uUrl
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Net;
