/* YouTube without ads — for the Windows and Android apps only (not loaded by index.html).
   Those apps run this at the start of every frame; inside YouTube's player (youtube.com) it removes the list of ads
   from the video's data before the player reads it, so no ad is loaded or shown — the way browser ad blockers do
   it. Samsung and LG don't let an app into YouTube's frame: there the player page hides and mutes ads instead. */
(function () {
  var host = location.hostname;
  if (!/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return;
  var KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams', 'adBreakParams'];
  function prune(o, depth) {
    if (!o || typeof o !== 'object' || depth > 6) return o;
    for (var i = 0; i < KEYS.length; i++) if (KEYS[i] in o) { try { delete o[KEYS[i]]; } catch (e) {} }
    for (var k in o) {
      var v = o[k];
      if (v && typeof v === 'object') prune(v, depth + 1);
    }
    return o;
  }
  function looksLikePlayer(o) {
    return o && typeof o === 'object' && (o.streamingData || o.playabilityStatus || o.playerResponse || o.adPlacements || o.playerAds);
  }
  function clean(o) { try { if (looksLikePlayer(o)) prune(o, 0); } catch (e) {} return o; }

  // the player's data arrives as JSON text (inside the page, or from /youtubei/v1/player)
  var parse = JSON.parse;
  JSON.parse = function () { return clean(parse.apply(this, arguments)); };
  if (window.Response && Response.prototype.json) {
    var rj = Response.prototype.json;
    Response.prototype.json = function () { return rj.apply(this, arguments).then(clean); };
  }
  // ...or as a ready object set on the page
  ['ytInitialPlayerResponse', 'playerResponse'].forEach(function (name) {
    var val;
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        get: function () { return val; },
        set: function (v) { val = clean(v); }
      });
    } catch (e) {}
  });
})();
