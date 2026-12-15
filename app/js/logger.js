/* Structured logger with a ring buffer. Never stores URLs, usernames or passwords unmasked.
   Levels: NORMAL < DIAGNOSTICO < TRACE. Repeated screen/buffer events are collapsed inside a short window. */
var MkLogger = (function () {
  var LEVELS = { NORMAL: 0, DIAGNOSTICO: 1, TRACE: 2 };
  var RING = 300, DEDUPE_MS = 5000;
  var buf = [], level = LEVELS.NORMAL, lastKey = {}, lastAt = {};

  function maskText(s) {
    s = String(s == null ? '' : s);
    // hide query credentials and user:pass in URLs, then hide the whole host path
    s = s.replace(/([?&](?:username|password|user|pass)=)[^&\s]+/gi, '$1***');
    s = s.replace(/\/\/([^\/\s:@]+)(?::([^\/\s@]+))?@/g, '//***@');
    s = s.replace(/\bhttps?:\/\/[^\s"'<>]+/gi, function (u) {
      var m = /^(https?:\/\/)([^\/]+)(\/.*)?$/i.exec(u);
      if (!m) return '***';
      return m[1] + '***' + (m[3] ? '/***' : '');
    });
    return s;
  }

  function setLevel(l) {
    if (typeof l === 'string') l = LEVELS[l.toUpperCase()];
    level = (l === 1 || l === 2) ? l : 0;
  }
  function getLevel() { return level; }

  function log(lvl, tag, msg, data) {
    var n = typeof lvl === 'string' ? LEVELS[lvl.toUpperCase()] : lvl;
    if (n == null) n = 0;
    if (n > level) return null;
    var text = maskText(msg);
    var key = tag + '|' + n + '|' + text;
    var now = Date.now();
    if (lastKey[key] && now - lastAt[key] < DEDUPE_MS) {
      for (var i = buf.length - 1; i >= 0; i--) {
        if (buf[i].key === key) { buf[i].n++; buf[i].t = now; return buf[i]; }
      }
    }
    lastKey[key] = 1; lastAt[key] = now;
    var e = { t: now, ts: new Date(now).toISOString().slice(11, 19), lvl: n, tag: tag, msg: text, n: 1, key: key };
    if (data != null) {
      try { e.data = JSON.parse(maskText(JSON.stringify(data))); } catch (x) { e.data = maskText(String(data)); }
    }
    buf.push(e);
    if (buf.length > RING) buf.shift();
    return e;
  }

  function lines() {
    return buf.map(function (e) {
      return e.ts + ' [' + (e.lvl === 2 ? 'TRACE' : e.lvl === 1 ? 'DIAG' : 'INFO') + '] ' + e.tag + ': ' + e.msg + (e.n > 1 ? ' (x' + e.n + ')' : '');
    });
  }
  function exportText() { return lines().join('\n'); }
  function clear() { buf = []; lastKey = {}; lastAt = {}; }

  return {
    LEVELS: LEVELS, RING: RING, DEDUPE_MS: DEDUPE_MS,
    setLevel: setLevel, getLevel: getLevel,
    maskText: maskText,
    trace: function (tag, msg, data) { return log(2, tag, msg, data); },
    diag: function (tag, msg, data) { return log(1, tag, msg, data); },
    info: function (tag, msg, data) { return log(0, tag, msg, data); },
    list: function () { return buf.slice(); },
    lines: lines, exportText: exportText, clear: clear
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MkLogger;
