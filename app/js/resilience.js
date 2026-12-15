/* Playback resilience state: generation counters (stale callbacks from an old channel must never touch the new one),
   zapping debounce, auto-reconnect backoff and recovery checks, non-recoverable HTTP statuses and auto-server advance.
   Pure helpers + a small factory used by PlayerUI / App. ES5. */
var Resilience = (function () {
  var MAX_AUTO_RECONNECT_ATTEMPTS = 4;
  var BACKOFF_BASE_MS = 1000, BACKOFF_FACTOR = 1.5, BACKOFF_MAX_MS = 6000;
  var ZAP_DEBOUNCE_MS = 400;

  /* attempt is 1-based: 1s, 1.5s, 2.25s, 3.375s ... capped at 6s */
  function nextBackoff(attempt) {
    var n = Math.max(1, Number(attempt) || 1);
    return Math.min(BACKOFF_MAX_MS, Math.round(BACKOFF_BASE_MS * Math.pow(BACKOFF_FACTOR, n - 1)));
  }

  /* The <video> is already moving again: readyState >= 3 and currentTime advanced. Cancels a pending reconnect. */
  function isRecovered(info) {
    info = info || {};
    return Number(info.readyState) >= 3 && Number(info.currentTime) > Number(info.lastTime || 0);
  }

  /* HTTP errors that a reconnect cannot fix: 4xx except 408 (timeout), 425 (too early), 429 (rate limit). */
  function isNonRecoverableStatus(status) {
    status = Number(status) || 0;
    if (status < 400 || status >= 500) return false;
    return status !== 408 && status !== 425 && status !== 429;
  }

  /* Error text/kind helpers used with Net.ApiError or plain errors. */
  function isAuthError(e) { return !!(e && (e.isAuthError || e.kind === 'auth')); }
  function isRateLimited(e) { return !!(e && (e.isRateLimited || (e.kind === 'http' && Number(e.status) === 429))); }
  function isHtmlResponse(e) { return !!(e && (e.isHtmlResponse || e.kind === 'html')); }
  function isNetworkOrServerError(e) {
    if (!e) return false;
    if (isAuthError(e) || isRateLimited(e)) return false;
    if (isHtmlResponse(e)) return false;
    return e.kind === 'network' || e.kind === 'timeout' || e.kind === 'empty' ||
      (e.kind === 'http' && (Number(e.status) >= 500 || Number(e.status) === 0)) || e.kind === 'server';
  }

  /* Next server index to try on a network/server failure, or -1 when all were tried.
     `tried` is the count of servers already tried (starting at 0 for the active one). */
  function autoAdvanceServer(currentIndex, serverCount, tried) {
    if (!serverCount || serverCount < 2) return -1;
    if ((tried || 0) >= serverCount - 1) return -1;
    return ((Number(currentIndex) || 0) + 1) % serverCount;
  }

  /* Generation-guarded playback bookkeeping. */
  function createPlaybackGuard(opts) {
    opts = opts || {};
    var gen = 0, fallbackHandledGen = -1, reconnectTimers = {}, current = null;
    var debounceMs = opts.debounceMs != null ? opts.debounceMs : ZAP_DEBOUNCE_MS;
    var zapTimer = null;

    function bump() { gen++; current = { gen: gen, tries: 0, triedSourceUrls: [] }; return gen; }
    function isCurrent(g) { return g === gen; }
    /* mark the format fallback of this generation as handled: returns false if already used/old generation */
    function claimFormatFallback(g) {
      if (g !== gen || fallbackHandledGen === g) return false;
      fallbackHandledGen = g;
      return true;
    }
    function nextReconnectDelay(g) {
      if (g !== gen || !current) return -1;
      current.tries++;
      if (current.tries > (opts.maxAttempts || MAX_AUTO_RECONNECT_ATTEMPTS)) return -1;
      return nextBackoff(current.tries);
    }
    /* schedule fn only if the generation is still current when the timer fires; track the timer to cancel */
    function schedule(g, delay, fn) {
      clearTimeout(reconnectTimers[g]);
      reconnectTimers[g] = setTimeout(function () {
        delete reconnectTimers[g];
        if (g === gen) fn();
      }, delay);
      return reconnectTimers[g];
    }
    function cancelReconnect(g) {
      if (g == null) { Object.keys(reconnectTimers).forEach(function (k) { clearTimeout(reconnectTimers[k]); }); reconnectTimers = {}; return; }
      clearTimeout(reconnectTimers[g]); delete reconnectTimers[g];
    }
    function resetTries(g) { if (g === gen && current) current.tries = 0; }
    function addTriedUrl(g, url) { if (g === gen && current && url && current.triedSourceUrls.indexOf(url) < 0) current.triedSourceUrls.push(url); }
    function triedUrls(g) { return (g === gen && current) ? current.triedSourceUrls.slice() : []; }
    function debounceZap(fn) {
      clearTimeout(zapTimer);
      zapTimer = setTimeout(function () { zapTimer = null; fn(); }, debounceMs);
    }
    function cancelZap() { clearTimeout(zapTimer); zapTimer = null; }
    return {
      bump: bump, gen: function () { return gen; }, isCurrent: isCurrent,
      claimFormatFallback: claimFormatFallback, nextReconnectDelay: nextReconnectDelay,
      schedule: schedule, cancelReconnect: cancelReconnect, resetTries: resetTries,
      addTriedUrl: addTriedUrl, triedUrls: triedUrls,
      debounceZap: debounceZap, cancelZap: cancelZap,
      reset: function () { gen++; reconnectTimers = {}; current = null; cancelZap(); }
    };
  }

  return {
    MAX_AUTO_RECONNECT_ATTEMPTS: MAX_AUTO_RECONNECT_ATTEMPTS,
    ZAP_DEBOUNCE_MS: ZAP_DEBOUNCE_MS,
    nextBackoff: nextBackoff, isRecovered: isRecovered, isNonRecoverableStatus: isNonRecoverableStatus,
    isAuthError: isAuthError, isRateLimited: isRateLimited, isHtmlResponse: isHtmlResponse,
    isNetworkOrServerError: isNetworkOrServerError, autoAdvanceServer: autoAdvanceServer,
    createPlaybackGuard: createPlaybackGuard
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Resilience;
