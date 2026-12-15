/* One serialised background sync queue for all servers (mk21BgSyncChain).
   - never two servers syncing at the same time
   - one abort handle per server: a manual foreground login aborts that server's background job
   - rest pause between servers so the TV garbage collector can free memory
   - automatic attempts for the same server are de-duplicated inside dedupeMs (60 s) */
var BgSync = (function () {
  function create(opts) {
    opts = opts || {};
    var restMs = opts.restMs != null ? opts.restMs : 4000;
    var dedupeMs = opts.dedupeMs != null ? opts.dedupeMs : 60000;
    var now = opts.now || function () { return Date.now(); };
    var chain = Promise.resolve();
    var running = null, jobs = {}, lastAttempt = {}, seq = 0, listeners = [];

    function emit(ev, data) { listeners.forEach(function (fn) { try { fn(ev, data); } catch (e) {} }); }

    function makeHandle(serverId) {
      var h = { aborted: false, serverId: String(serverId), abort: function () { h.aborted = true; } };
      if (typeof AbortController !== 'undefined') {
        var ac = new AbortController();
        h.signal = ac.signal;
        h.abort = function () { if (h.aborted) return; h.aborted = true; try { ac.abort(); } catch (e) {} };
      }
      return h;
    }

    function enqueue(serverId, task, o) {
      o = o || {};
      serverId = String(serverId);
      if (!o.force && lastAttempt[serverId] != null && now() - lastAttempt[serverId] < dedupeMs) {
        return Promise.resolve({ skipped: true, serverId: serverId });
      }
      lastAttempt[serverId] = now();
      var handle = makeHandle(serverId);
      jobs[serverId] = handle;
      var id = ++seq;
      emit('queued', { serverId: serverId, id: id });
      var p = chain.then(function () {
        if (handle.aborted) return { aborted: true, serverId: serverId };
        // rest pause after the previous server (never before the first job)
        var wait = running || lastDone ? restMs : 0;
        return new Promise(function (r) { setTimeout(r, wait); }).then(function () {
          if (handle.aborted) return { aborted: true, serverId: serverId };
          if (now() - lastAttempt[serverId] < dedupeMs && !o.force && o.checkDedupe) return { skipped: true, serverId: serverId };
          running = { serverId: serverId, id: id, handle: handle };
          emit('start', { serverId: serverId, id: id });
          return Promise.resolve().then(function () { return task(handle); }).then(function (res) {
            emit('done', { serverId: serverId, id: id });
            return { ok: true, serverId: serverId, result: res, aborted: handle.aborted };
          }, function (e) {
            emit('fail', { serverId: serverId, id: id, error: e });
            return { ok: false, serverId: serverId, error: e, aborted: handle.aborted };
          });
        });
      }).then(function (res) {
        if (running && running.id === id) { running = null; lastDone = true; }
        if (jobs[serverId] === handle) delete jobs[serverId];
        return res;
      });
      chain = p.catch(function () {});
      return p;
    }
    var lastDone = false;

    /* abort the running or queued job of this server (manual foreground connect) */
    function abort(serverId) {
      serverId = String(serverId);
      var h = jobs[serverId];
      if (!h) return false;
      h.abort();
      emit('abort', { serverId: serverId });
      return true;
    }
    function abortAll() { Object.keys(jobs).forEach(abort); }
    function isRunning(serverId) { return !!(running && running.serverId === String(serverId)); }
    function pendingCount() { return Object.keys(jobs).length; }
    function resetDedupe(serverId) { if (serverId == null) lastAttempt = {}; else delete lastAttempt[String(serverId)]; }
    function onEvent(fn) { listeners.push(fn); }

    return {
      restMs: restMs, dedupeMs: dedupeMs,
      enqueue: enqueue, abort: abort, abortAll: abortAll,
      isRunning: isRunning, pendingCount: pendingCount, resetDedupe: resetDedupe, onEvent: onEvent
    };
  }
  return { create: create };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BgSync;
