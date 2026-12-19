/* YouTube channels added by the viewer: latest uploads, Videos / Shorts / Playlists tabs and featured video. */
var Channel = (function () {

  /* Player page on this project's GitHub Pages: YouTube only plays inside a page with a real web address (an app
     page on the TV is refused: error 153). The page posts the video's state and time back to the app. */
  var PLAYER_URL = 'https://2fbg.github.io/BGplayer/ytplayer/';
  function playerUrl(id, o) {
    o = o || {};
    return PLAYER_URL + '?v=' + encodeURIComponent(id) + '&mode=' + (o.mode || 'full') +
      (o.start ? '&start=' + o.start : '') +
      (o.fit ? '&fit=1' : '') + (o.q ? '&q=' + o.q : '') +
      (o.d ? '&d=' + Math.round(o.d) : '') + (o.live ? '&live=1' : '') +
      (typeof I18N !== 'undefined' && I18N.lang ? '&lang=' + I18N.lang : '');
  }

  function thumb(id, big) { return 'https://i.ytimg.com/vi/' + id + '/' + (big ? 'maxresdefault' : 'hqdefault') + '.jpg'; }

  function parseFeed(xmlText) {
    var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    var entries = doc.getElementsByTagName('entry');
    var name = (doc.getElementsByTagName('title')[0] || {}).textContent || '';
    var videos = Array.prototype.map.call(entries, function (e) {
      function tag(t) { var n = e.getElementsByTagName(t)[0]; return n ? n.textContent : ''; }
      return { id: tag('yt:videoId') || tag('videoId'), title: tag('title'), published: tag('published'), desc: tag('media:description').slice(0, 400), ch: tag('name'),
        chId: tag('yt:channelId') || tag('channelId') };
    });
    return { name: name, videos: videos };
  }

  function fetchText(url, ms) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctl) ctl.abort(); }, ms || 10000);
    return fetch(url, { signal: ctl ? ctl.signal : undefined })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (x) { clearTimeout(t); return x; }, function (e) { clearTimeout(t); throw e; });
  }
  /* A channel's or playlist's video list, kept on the device (Cache): the saved list shows at once on the next start,
     and a fresh copy is fetched quietly when it is older than 20 minutes (seen the next time it opens). */
  var feedFresh = {};
  function feedOf(query) {
    var key = 'yt:feed:' + query;
    function net() {
      return fetchText('https://www.youtube.com/feeds/videos.xml?' + query).then(parseFeed).then(function (d) {
        feedFresh[key] = 1;
        if (d && d.videos && d.videos.length && typeof Cache !== 'undefined') Cache.setData(key, d);
        return d;
      });
    }
    if (typeof Cache === 'undefined') return net();
    return Cache.getData(key).then(function (s) {
      if (!s || !s.v || !s.v.videos) return net();
      if (!feedFresh[key] && Date.now() - s.t > 20 * 60e3) { feedFresh[key] = 1; setTimeout(function () { net().catch(function () {}); }, 3000); }
      return s.v;
    }, net);
  }
  function unjson(s) { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } }
  function fixUrl(u) { return u && u.indexOf('//') === 0 ? 'https:' + u : u; }

  // Shorts are vertical: they must be shown uncropped
  var shortIds = {};
  function isShort(id) { return !!shortIds[id]; }
  // Shorts: the HD frame has the vertical picture in the middle; the card crops to it
  function shortThumb(id) { return 'https://i.ytimg.com/vi/' + id + '/hq720.jpg'; }

  /* One channel the viewer added. */
  var channels = {};
  function of(id, knownName) {
    if (!id) return null;
    if (channels[id]) return channels[id];
    var cache = null, tabsCache = null, featuredCache = null;

    function load() {
      if (cache) return Promise.resolve(cache);
      return feedOf('channel_id=' + id)
        .then(function (d) {
          if (!d.name) d.name = knownName || 'YouTube';
          d.videos.forEach(function (v) { if (!v.ch) v.ch = d.name; if (!v.chId) v.chId = id; });
          cache = d; return d;
        });
    }

    /* Channel tabs: Videos, Shorts, Playlists (like YouTube) */
    function tabs() {
      if (tabsCache) return tabsCache;
      var up = id.slice(2);
      var videos = feedOf('playlist_id=UULF' + up).then(function (d) { return d.videos; }).catch(function () { return []; });
      var shorts = feedOf('playlist_id=UUSH' + up).then(function (d) { return d.videos; }).catch(function () { return []; });
      var playlists = fetchText('https://www.youtube.com/channel/' + id + '/playlists', 12000)
        .then(function (html) {
          var ids = [], re = /"playlistId":"(PL[\w-]+)"/g, m;
          while ((m = re.exec(html))) if (ids.indexOf(m[1]) < 0) ids.push(m[1]);
          if (!ids.length) throw new Error('no playlists');
          return Promise.all(ids.slice(0, 20).map(function (pid) {
            return feedOf('playlist_id=' + pid).then(function (d) { return { id: pid, title: d.name, videos: d.videos }; }, function () { return null; });
          }));
        })
        .then(function (list) { list = list.filter(function (p) { return p && p.videos.length; }); if (!list.length) throw new Error('empty'); return list; })
        .catch(function () { return []; });
      tabsCache = Promise.all([videos, shorts, playlists, load()]).then(function (r) {
        r[1].forEach(function (v) { shortIds[v.id] = 1; });
        // channels without the "long videos" list: use the latest uploads that are not Shorts
        var vids = r[0] || r[3].videos.filter(function (v) { return !shortIds[v.id]; });
        [vids, r[1]].forEach(function (l) { l.forEach(function (v) { if (!v.ch) v.ch = r[3].name; if (!v.chId) v.chId = id; }); });
        return { videos: vids, shorts: r[1], playlists: r[2] };
      });
      return tabsCache;
    }

    /* Featured video set on the channel page (changes on YouTube are picked up automatically).
       Order: live channel page -> last value seen on this TV -> latest upload. */
    function featured() {
      if (featuredCache) return Promise.resolve(featuredCache);
      var key = 'mdx_yt_featured_' + id;
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) {}
      return fetchText('https://www.youtube.com/channel/' + id, 10000)
        .then(function (html) {
          var m = /"channelVideoPlayerRenderer":\{"videoId":"([\w-]{11})","title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(html);
          if (!m) throw new Error('no featured video');
          var f = { id: m[1], title: unjson(m[2]) };
          var d = /"channelVideoPlayerRenderer":\{[\s\S]{0,4000}?"description":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(html);
          if (d) f.desc = unjson(d[1]).slice(0, 400);
          try { localStorage.setItem(key, JSON.stringify(f)); } catch (e) {}
          return f;
        })
        .catch(function () { return saved || null; })
        .then(function (f) {
          return load().then(function (ch) {
            if (!f) f = ch.videos[0] || null;
            // use the feed's description if this video is among the latest uploads
            var inFeed = f && ch.videos.find(function (v) { return v.id === f.id; });
            if (inFeed) f = Object.assign({}, inFeed, f, { desc: f.desc || inFeed.desc });
            if (f && !f.ch) f.ch = ch.name;
            featuredCache = f;
            return f;
          });
        });
    }
    channels[id] = { id: id, load: load, tabs: tabs, featured: featured };
    return channels[id];
  }

  /* ---------- channels saved in the list (defaults + the viewer's own) ---------- */
  /* Channels saved on the first start: main Brazilian TV channels, MrBeast and Daniel Tigre. */
  var DEFAULT_CHANNELS = [
    { id: 'UCK7gScMm0je36KQxJHCn-eQ', name: 'Globo' },
    { id: 'UCR3TOnFWDeAlT-Ho6LueDmg', name: 'SBT' },
    { id: 'UCgHFaBJ_OL6q7gwk88UUxVg', name: 'Record' },
    { id: 'UCc3QdwPYKXT0n_Z5OSUkmyQ', name: 'Band Brasil' },
    { id: 'UCd7VVhgnd2eCv9JEghvR_1w', name: 'RedeTV' },
    { id: 'UCjOJvvYe6tyEHY21OD33h8A', name: 'TV Cultura' },
    { id: 'UCvdwhh_fDyWccR42-rReZLw', name: 'CNN Brasil' },
    { id: 'UCX6OQ3DkcsbYNE6H8uQQuVA', name: 'MrBeast' },
    { id: 'UChr_TfpjW3FD8jFnHRRqj6g', name: 'Daniel Tigre' }
  ];
  function userChannels() {
    var s = Store.settings();
    var list = (s.ytChannels || []).filter(function (c) { return c && c.id; });
    if (!s.ytSeeded) {
      var have = {};
      list.forEach(function (c) { have[c.id] = 1; });
      var seed = DEFAULT_CHANNELS.filter(function (c) { return !have[c.id]; }).map(function (c) { return { id: c.id, name: c.name, avatar: null }; });
      list = seed.concat(list);
      Store.setSetting('ytChannels', list);
      Store.setSetting('ytSeeded', true);
    }
    return list;
  }
  function addChannel(c) {
    var list = userChannels().filter(function (x) { return x.id !== c.id; });
    list.push({ id: c.id, name: c.name, avatar: c.avatar || null });
    Store.setSetting('ytChannels', list);
  }
  function removeChannel(id) {
    Store.setSetting('ytChannels', userChannels().filter(function (x) { return x.id !== id; }));
    delete channels[id];
  }
  /* The channel's real profile picture, read from its YouTube page (og:image) and remembered on this TV. */
  var avatarJobs = {};
  function savedAvatar(id) {
    try { var a = JSON.parse(localStorage.getItem('mdx_yt_avatars') || '{}')[id]; if (a) return a; } catch (e) {}
    return null;
  }
  function avatar(id) {
    if (avatarJobs[id]) return avatarJobs[id];
    avatarJobs[id] = fetchText('https://www.youtube.com/channel/' + id, 12000).then(function (html) {
      var m = /<meta property="og:image" content="([^"]+)"/.exec(html) || /"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/.exec(html);
      if (!m) throw new Error('no picture');
      var url = fixUrl(m[1].replace(/&amp;/g, '&')).replace(/=s\d+-/, '=s240-');
      try { var all = JSON.parse(localStorage.getItem('mdx_yt_avatars') || '{}'); all[id] = url; localStorage.setItem('mdx_yt_avatars', JSON.stringify(all)); } catch (e) {}
      return url;
    }).catch(function () { return savedAvatar(id); });
    return avatarJobs[id];
  }
  /* every channel shown in the app: the viewer's own */
  function allChannels() {
    return userChannels().map(function (c) { return Object.assign({}, c, { avatar: savedAvatar(c.id) || c.avatar }); });
  }

  /* Find channels by name (YouTube's channel search). */
  function search(q) {
    return fetchText('https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&sp=EgIQAg%253D%253D', 12000).then(function (html) {
      var out = [], seen = {}, re = /"channelRenderer":\{"channelId":"(UC[\w-]{22})"/g, m;
      while ((m = re.exec(html)) && out.length < 12) {
        if (seen[m[1]]) continue;
        seen[m[1]] = 1;
        var part = html.slice(m.index, m.index + 5000);
        var title = /"title":\{"simpleText":"((?:[^"\\]|\\.)*)"/.exec(part);
        var img = /"thumbnails":\[\{"url":"((?:[^"\\]|\\.)*)"/.exec(part);
        var info = /"(?:videoCountText|subscriberCountText)":\{(?:"accessibility":\{[^}]*\}\},)?"simpleText":"((?:[^"\\]|\\.)*)"/.exec(part);
        out.push({ id: m[1], name: title ? unjson(title[1]) : m[1], avatar: img ? fixUrl(unjson(img[1])).replace(/=s\d+-/, '=s240-') : null, info: info ? unjson(info[1]) : '' });
      }
      return out;
    });
  }
  /* A channel from what the viewer typed: a channel link, an @handle, a channel ID, or a name to search for. */
  function resolve(text) {
    text = String(text || '').trim();
    var id = /(UC[\w-]{22})/.exec(text);
    var handle = /(?:youtube\.com\/)?(@[\w.\-]+)/.exec(text) || /youtube\.com\/((?:c|user)\/[\w.\-]+)/.exec(text);
    if (!id && !handle) return search(text);
    var url = id ? 'https://www.youtube.com/channel/' + id[1] : 'https://www.youtube.com/' + handle[1];
    return fetchText(url, 12000).then(function (html) {
      var cid = (/"externalId":"(UC[\w-]{22})"/.exec(html) || /<meta itemprop="identifier" content="(UC[\w-]{22})"/.exec(html) ||
        /"channelId":"(UC[\w-]{22})"/.exec(html) || [])[1];
      if (!cid) return [];
      var name = /<meta property="og:title" content="([^"]*)"/.exec(html);
      var img = /<meta property="og:image" content="([^"]*)"/.exec(html);
      var div = document.createElement('div');
      div.innerHTML = name ? name[1] : '';
      return [{ id: cid, name: div.textContent || cid, avatar: img ? img[1] : null, info: handle ? handle[1] : '' }];
    });
  }

  /* ---------- a video's own stream, without YouTube's player (and so without its ads) ----------
     For Samsung and LG, where an app can't get inside YouTube's player. YouTube's player service is asked as its
     Android app asks: it answers with the video's address. Without YouTube's own security token only the 360p
     stream (picture and sound together) can be downloaded in full; HD is refused after the first piece. Live
     videos come as HLS. TV apps may read other sites (no CORS); in a desktop browser this fails, and the app
     falls back to YouTube's player. */
  // two clients: when YouTube asks one for a sign-in ("confirm you're not a bot"), the other often still answers
  var YT_CLIENTS = [
    { num: '3', version: '20.10.38', client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 30, osName: 'Android', osVersion: '11' } },
    { num: '28', version: '1.60.19', client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', androidSdkVersion: 32, deviceMake: 'Oculus', deviceModel: 'Quest 3', osName: 'Android', osVersion: '12' } }
  ];
  // YouTube now and then answers without the stream (or with a sign-in demand): ask again, up to 3 times in all;
  // then an anonymous public mirror (Piped) resolves the video, so no account is needed on the TV
  var YT_MIRRORS = ['https://api.piped.private.coffee', 'https://pipedapi.ducks.party'];
  function stream(id) {
    var n = 0;
    function next() {
      var cli = YT_CLIENTS[n % YT_CLIENTS.length]; n++;
      return streamOnce(id, cli).catch(function (e) {
        if (n >= YT_CLIENTS.length * 3) throw e;
        return next();
      });
    }
    return next().catch(function () { return mirrorStream(id); });
  }
  function mirrorOnce(id, host) {
    return fetchText(host + '/streams/' + encodeURIComponent(id), 9000).then(function (txt) {
      var d; try { d = JSON.parse(txt); } catch (e) { throw new Error('bad answer'); }
      if (!d || d.error || d.message) throw new Error('not playable');
      var live = !!d.livestream;
      if (live && d.hls) return { url: d.hls, live: true };
      var muxed = (d.videoStreams || []).filter(function (f) {
        return f && f.url && !f.videoOnly && /^video\/mp4/.test(f.mimeType || '');
      }).sort(function (a, b) { return (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0); });
      if (muxed.length) return { url: muxed[0].url, live: false, height: parseInt(muxed[0].quality, 10) || 360,
        duration: (+d.duration || 0) * 1000 };
      if (d.hls) return { url: d.hls, live: false, height: 0, duration: (+d.duration || 0) * 1000 };
      throw new Error('no stream');
    });
  }
  function mirrorStream(id) {
    var i = 0;
    function next() {
      if (i >= YT_MIRRORS.length) return Promise.reject(new Error('no stream'));
      return mirrorOnce(id, YT_MIRRORS[i++]).then(function (st) { st.mirror = true; return st; }, next);
    }
    return next();
  }
  /* SponsorBlock: the paid-promotion and promo parts inside a video, from the public SponsorBlock list.
     They are skipped while the video plays, so sponsor reads and promo breaks do not interrupt it. */
  var sbJobs = {};
  function sponsorSegments(id) {
    if (!sbJobs[id]) {
      var cats = encodeURIComponent(JSON.stringify(['sponsor', 'selfpromo', 'interaction']));
      sbJobs[id] = fetchText('https://sponsor.ajay.app/api/skipSegments?videoID=' + encodeURIComponent(id) + '&categories=' + cats, 8000)
        .then(function (txt) {
          var list = JSON.parse(txt);
          return (list || []).filter(function (s) {
            return s && s.segment && s.actionType !== 'mute' && s.actionType !== 'full';
          }).map(function (s) {
            return { start: +s.segment[0] || 0, end: +s.segment[1] || 0 };
          }).filter(function (s) { return s.end > s.start; })
            .sort(function (a, b) { return a.start - b.start; });
        })
        .catch(function () { return []; });
    }
    return sbJobs[id];
  }
  function streamOnce(id, ytApp) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false', true);
      x.setRequestHeader('Content-Type', 'application/json');
      x.setRequestHeader('X-Youtube-Client-Name', ytApp.num);
      x.setRequestHeader('X-Youtube-Client-Version', ytApp.version);
      x.timeout = 12000;
      x.onload = function () {
        var d; try { d = JSON.parse(x.responseText); } catch (e) { reject(new Error('bad answer')); return; }
        var ps = d.playabilityStatus || {}, sd = d.streamingData || {};
        if (ps.status !== 'OK') { reject(new Error(ps.reason || ps.status || 'not playable')); return; }
        var live = !!(d.videoDetails && d.videoDetails.isLive);
        if (live && sd.hlsManifestUrl) { resolve({ url: sd.hlsManifestUrl, live: true }); return; }
        var muxed = (sd.formats || []).filter(function (f) { return f.url && /^video\/mp4/.test(f.mimeType || ''); })
          .sort(function (a, b) { return (b.height || 0) - (a.height || 0); });
        if (!muxed.length) { reject(new Error('no stream')); return; }
        resolve({ url: muxed[0].url, live: false, height: muxed[0].height || 360,
          duration: (+(d.videoDetails && d.videoDetails.lengthSeconds) || 0) * 1000 });
      };
      x.onerror = x.ontimeout = function () { reject(new Error('network')); };
      var hl = typeof I18N !== 'undefined' && I18N.lang === 'ar' ? 'ar' : 'en';
      var client = {}; for (var k in ytApp.client) client[k] = ytApp.client[k];
      client.hl = hl;
      x.send(JSON.stringify({ context: { client: client }, videoId: id, contentCheckOk: true, racyCheckOk: true }));
    });
  }

  /* ---------- YouTube IFrame API ---------- */
  var apiPromise = null;
  function loadApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(function (res, rej) {
      var timer = setTimeout(function () { apiPromise = null; rej(new Error('Could not load the YouTube player')); }, 15000);
      window.onYouTubeIframeAPIReady = function () { clearTimeout(timer); res(); };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = function () { clearTimeout(timer); apiPromise = null; rej(new Error('Could not load the YouTube player')); };
      document.head.appendChild(s);
    });
    return apiPromise;
  }

  /* Launch the TV's own YouTube app on this video (fallback). */
  function openInYouTubeApp(id) {
    return Platform.openYouTube(id);   // Samsung, LG and Android each launch their own YouTube app
  }

  /* ---------- Banner preview: smooth slideshow of real frames from the video ----------
     YouTube refuses embedded playback inside TV apps (error 153: no web address), and a video
     iframe is too heavy for TV chips anyway. YouTube publishes HD frames from each video
     (maxres1-3), so we crossfade those with a slow zoom: GPU-only, smooth at 60 fps. */
  var pv = { host: null, timer: null, token: 0 };
  function frameSets(id) {
    return [1, 2, 3].map(function (n) {
      return ['maxres' + n, 'sd' + n, 'hq' + n].map(function (f) { return 'https://i.ytimg.com/vi/' + id + '/' + f + '.jpg'; });
    }).concat([[thumb(id, true), thumb(id)]]);
  }
  function firstGood(urls, cb) {
    var i = 0;
    (function next() {
      if (i >= urls.length) return cb(null);
      var im = new Image();
      im.onload = function () {
        if (im.naturalWidth < 200) { i++; next(); return; }   // YouTube's 120x90 "missing" placeholder
        if (im.decode) im.decode().then(function () { cb(urls[i]); }, function () { cb(urls[i]); }); else cb(urls[i]);
      };
      im.onerror = function () { i++; next(); };
      im.src = urls[i];
    })();
  }
  function pvStop() {
    pv.token++;
    if (pv.box) { pv.box.parentNode && pv.box.parentNode.removeChild(pv.box); pv.box = pv.frame = null; }
    clearInterval(pv.timer); pv.timer = null;
    if (pv.host) pv.host.classList.remove('on');
  }
  function pvDestroy() { pvStop(); if (pv.host) pv.host.innerHTML = ''; pv.host = null; pv.frame = pv.box = null; }
  // while the full-screen player is open, no preview may start (the TV can only decode one video)
  var suspended = false;
  function pvSuspend(on) { suspended = !!on; if (on) pvDestroy(); }
  function previewPlay(el, id, random) {
    if (suspended) return;
    // very old TV engines (Chrome < 50, e.g. LG webOS 3) can't run YouTube, and the slideshow costs too much there
    var cv = /Chrome\/(\d+)/.exec(navigator.userAgent); if (cv && +cv[1] < 50) return;
    pvDestroy();
    var token = pv.token;
    pv.host = el;
    el.innerHTML = '<div class="pv-frame"></div><div class="pv-frame"></div>';
    var layers = el.children, frames = [], idx = 0, front = 0;
    var sets = frameSets(id);
    if (random) sets.sort(function () { return Math.random() - 0.5; });
    function show() {
      if (pv.token !== token || !frames.length || !el.isConnected) return;
      if (el.classList.contains('video-on')) return;   // real video is showing: don't animate underneath
      var L = layers[front], other = layers[1 - front];
      L.style.backgroundImage = 'url("' + frames[idx % frames.length] + '")';
      L.classList.remove('zoom'); void L.offsetWidth; L.classList.add('zoom');   // restart the slow zoom
      L.classList.add('vis'); other.classList.remove('vis');
      front = 1 - front; idx++;
      el.classList.add('on');
    }
    sets.forEach(function (s) {
      firstGood(s, function (u) {
        if (pv.token !== token || !u || frames.indexOf(u) >= 0) return;
        frames.push(u);
        if (frames.length === 1) { show(); pv.timer = setInterval(show, 4000); }
      });
    });
    // the real (muted) video preview is not loaded here: YouTube's player page is not part of the app
  }
  // preview player messages are ignored (no embedded player)
  window.addEventListener('message', function (e) {
    if (!pv.frame || e.source !== pv.frame.contentWindow) return;
    var m; try { m = JSON.parse(e.data); } catch (x) { return; }
    if (!m || m.src !== 'mdx-yt') return;
    // only show the video while it is really playing: YouTube's loading/seek icons stay hidden
    if (m.ev === 'state' && pv.box) {
      pv.box.classList.toggle('on', m.state === 1);
      // while the video plays, the slideshow underneath stands still (less work for the TV)
      if (pv.host) pv.host.classList.toggle('video-on', m.state === 1);
    }
    if (m.ev === 'error' && pv.box) { pv.box.remove(); pv.box = pv.frame = null; }
  });

  return { DEFAULT_CHANNELS: DEFAULT_CHANNELS, of: of, userChannels: userChannels, allChannels: allChannels,
    addChannel: addChannel, removeChannel: removeChannel, avatar: avatar, search: search, resolve: resolve, isShort: isShort, shortThumb: shortThumb, thumb: thumb, playerUrl: playerUrl, stream: stream, mirrorStream: mirrorStream, sponsorSegments: sponsorSegments, preview: { play: previewPlay, stop: pvStop, destroy: pvDestroy, suspend: pvSuspend }, loadApi: loadApi, openInYouTubeApp: openInYouTubeApp };
})();
var Preview = Channel.preview;
