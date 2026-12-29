/* Mission 017: Progressive Earth imagery manifest validation, visible-region
 * LOD tile selection (antimeridian & polar safe), bounded LRU cache,
 * concurrency cap, and AbortController cancellation on rapid orbit/zoom.
 * Pure ES5 UMD; zero external dependencies. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraGlobeImagery = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEG = Math.PI / 180;
  var FORMAT = 'hiveterra-earth-imagery-v1';
  var SAFE_REL_RE = /^[a-zA-Z0-9][a-zA-Z0-9_./-]*\.(jpg|jpeg|png)$/;
  var SHA256_RE = /^[a-f0-9]{64}$/;

  function clamp(x, min, max) { return Math.max(min, Math.min(max, x)); }

  function wrapLon(lon) {
    return ((lon + 180) % 360 + 360) % 360 - 180;
  }

  function safeRelPath(p) {
    if (typeof p !== 'string' || !SAFE_REL_RE.test(p)) return false;
    if (p.indexOf('..') !== -1 || p.charAt(0) === '/' || p.indexOf('://') !== -1) return false;
    return true;
  }

  function validBounds(b) {
    return Array.isArray(b) && b.length === 4 &&
      b.every(Number.isFinite) &&
      b[0] >= -180 && b[2] <= 180 && b[0] < b[2] &&
      b[1] >= -90 && b[3] <= 90 && b[1] < b[3];
  }

  function validateManifest(m) {
    if (!m || typeof m !== 'object') throw new Error('Missing Earth imagery manifest.');
    if (m.format !== FORMAT) throw new Error('Unsupported Earth imagery manifest format.');
    if (m.projection !== 'EPSG:4326' || m.horizontalCRS !== 'WGS84') {
      throw new Error('Earth imagery manifest must declare EPSG:4326 / WGS84.');
    }
    if (m.visualOnly !== true) throw new Error('Earth imagery manifest must declare visualOnly: true.');
    if (!m.attribution || !m.license) throw new Error('Earth imagery manifest missing attribution or license.');
    if (!m.base || !safeRelPath(m.base.file) || !validBounds(m.base.bounds) ||
        !(m.base.width > 0) || !(m.base.height > 0) || !(m.base.bytes > 0) ||
        !SHA256_RE.test(m.base.sha256 || '')) {
      throw new Error('Invalid Earth imagery offline baseline entry.');
    }
    if (!Array.isArray(m.levels) || m.levels.length < 1) {
      throw new Error('Earth imagery manifest must include at least one LOD level.');
    }
    m.levels.forEach(function (lvl) {
      if (!lvl || !Number.isInteger(lvl.lod) || lvl.lod < 1 ||
          !Number.isInteger(lvl.rows) || lvl.rows < 1 ||
          !Number.isInteger(lvl.cols) || lvl.cols < 1 ||
          !(lvl.tileWidth > 0) || !(lvl.tileHeight > 0) ||
          !Number.isFinite(lvl.minZoom) || !validBounds(lvl.bounds) ||
          !Array.isArray(lvl.tiles) || lvl.tiles.length < 1) {
        throw new Error('Invalid Earth imagery LOD level metadata.');
      }
      lvl.tiles.forEach(function (t) {
        if (!t || !t.id || !safeRelPath(t.file) || !validBounds(t.bounds) ||
            !Number.isInteger(t.row) || !Number.isInteger(t.col) ||
            t.row < 0 || t.row >= lvl.rows || t.col < 0 || t.col >= lvl.cols ||
            !(t.bytes > 0) || !SHA256_RE.test(t.sha256 || '')) {
          throw new Error('Invalid Earth imagery tile metadata: ' + (t && t.id));
        }
      });
    });
    return m;
  }

  function unitVec(lat, lon) {
    var p = lat * DEG, l = lon * DEG, c = Math.cos(p);
    return [c * Math.cos(l), Math.sin(p), c * Math.sin(l)];
  }

  /**
   * Shortest angular distance (radians) between camera center (lat, lon) and
   * the closest point inside geographic tile bounds [west, south, east, north].
   * Handles antimeridian wrap (-180/+180) and polar caps accurately.
   */
  function tileAngularDistance(bounds, viewLat, viewLon) {
    var west = bounds[0], south = bounds[1], east = bounds[2], north = bounds[3];
    var cLat = clamp(viewLat, south, north);

    // Compute closest longitude inside [west, east] on the circle.
    var vl = wrapLon(viewLon);
    var cLon;
    if (vl >= west && vl <= east) {
      cLon = vl;
    } else {
      var dW = Math.abs(wrapLon(vl - west));
      var dE = Math.abs(wrapLon(vl - east));
      cLon = dW <= dE ? west : east;
    }

    var a = unitVec(viewLat, vl);
    var b = unitVec(cLat, cLon);
    var cosD = clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1);
    return Math.acos(cosD);
  }

  /**
   * Computes visible tiles from manifest for the current globe view, sorted by
   * proximity to the view center. Supports antimeridian wrap and polar views.
   */
  function visibleTiles(manifest, view, options) {
    validateManifest(manifest);
    var opts = options || {};
    var vLat = Number.isFinite(view && view.lat) ? clamp(view.lat, -89.9, 89.9) : 0;
    var vLon = Number.isFinite(view && view.lon) ? wrapLon(view.lon) : 0;
    var zoom = Number.isFinite(view && view.zoom) ? clamp(view.zoom, 1, 6) : 1;

    // Visible angular cap radius on the sphere shrinks as zoom rises.
    // At zoom=1 full hemisphere is visible (pi/2 rad); at zoom=4 ~0.35 rad.
    var halfAngle = zoom <= 1.05
      ? Math.PI * 0.52
      : clamp(Math.asin(clamp(1 / (zoom * 0.92), 0.12, 1)) + 0.14, 0.22, Math.PI * 0.52);

    var maxLod = opts.maxLod || 2;
    var lod1 = [];
    var lod2 = [];

    for (var li = 0; li < manifest.levels.length; li++) {
      var lvl = manifest.levels[li];
      if (lvl.lod > maxLod) continue;
      if (zoom < lvl.minZoom) continue;
      var target = lvl.lod === 1 ? lod1 : lod2;
      for (var ti = 0; ti < lvl.tiles.length; ti++) {
        var tile = lvl.tiles[ti];
        var dist = tileAngularDistance(tile.bounds, vLat, vLon);
        if (dist <= halfAngle) {
          target.push({ tile: tile, level: lvl, distance: dist });
        }
      }
      target.sort(function (a, b) { return a.distance - b.distance; });
    }

    var activeLod = lod2.length > 0 ? 2 : 1;
    var combined = lod2.concat(lod1);
    return {
      activeLod: activeLod,
      lod1: lod1.map(function (x) { return x.tile; }),
      lod2: lod2.map(function (x) { return x.tile; }),
      ordered: combined.map(function (x) { return x.tile; }),
      halfAngleRad: halfAngle
    };
  }

  /**
   * Creates a bounded progressive Earth imagery streamer with:
   *  - Immediate offline LOD 0 baseline
   *  - Bounded LRU tile cache (maxCachedTiles / maxCacheBytes)
   *  - Bounded concurrent fetches (maxConcurrent)
   *  - AbortController cancellation of non-visible tiles during rapid orbit/zoom
   *  - Optional canvas atlas compositing (global LOD 1 + regional LOD 2 patch)
   */
  function createImageryStreamer(manifest, options) {
    validateManifest(manifest);
    var opts = options || {};
    var baseUrl = opts.baseUrl || 'data/earth-imagery/';
    var fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    var decodeTile = opts.decodeTile || defaultDecodeBlob;
    var createCanvas = opts.createCanvas || defaultCreateCanvas;
    var maxCachedTiles = Math.max(4, Math.min(64, opts.maxCachedTiles || 24));
    var maxCacheBytes = Math.max(128 * 1024, opts.maxCacheBytes || (4 * 1024 * 1024));
    var maxConcurrent = Math.max(1, Math.min(6, opts.maxConcurrent || 4));
    var atlasWidth = opts.atlasWidth || 2048;
    var atlasHeight = opts.atlasHeight || 1024;
    var onUpdate = typeof opts.onUpdate === 'function' ? opts.onUpdate : function () {};

    var lod1Level = manifest.levels.find(function (l) { return l.lod === 1; });
    var lod2Level = manifest.levels.find(function (l) { return l.lod === 2; }) || null;

    // Atlas canvases (created lazily when canvas factory is available in browser).
    var atlasCanvas = null, atlasCtx = null;
    var detailCanvas = null, detailCtx = null;
    var detailWidth = 0, detailHeight = 0;
    var detailColsMin = 0, detailRowsMin = 0;

    if (createCanvas) {
      atlasCanvas = createCanvas(atlasWidth, atlasHeight);
      atlasCtx = atlasCanvas && atlasCanvas.getContext ? atlasCanvas.getContext('2d') : null;
      if (lod2Level && lod2Level.tiles.length > 0) {
        var minC = Infinity, maxC = -Infinity, minR = Infinity, maxR = -Infinity;
        lod2Level.tiles.forEach(function (t) {
          if (t.col < minC) minC = t.col;
          if (t.col > maxC) maxC = t.col;
          if (t.row < minR) minR = t.row;
          if (t.row > maxR) maxR = t.row;
        });
        detailColsMin = minC;
        detailRowsMin = minR;
        detailWidth = (maxC - minC + 1) * lod2Level.tileWidth;
        detailHeight = (maxR - minR + 1) * lod2Level.tileHeight;
        detailCanvas = createCanvas(detailWidth, detailHeight);
        detailCtx = detailCanvas && detailCanvas.getContext ? detailCanvas.getContext('2d') : null;
      }
    }

    var cache = new Map(); // id -> { tile, image, bytes }
    var inFlight = new Map(); // id -> { controller, tile, promise }
    var queue = [];
    var desiredIds = new Set();
    var baseImage = null;
    var baseLoaded = false;
    var baseBytes = 0;
    var cachedBytes = 0;
    var loadedLod1Ids = new Set();
    var loadedLod2Ids = new Set();
    var activeLod = 0;
    var disposed = false;

    var stats = {
      abortedCount: 0,
      cacheHits: 0,
      evictions: 0,
      failedCount: 0,
      totalDownloadedBytes: 0,
      completedLoads: 0
    };

    function defaultCreateCanvas(w, h) {
      if (typeof document === 'undefined' || !document.createElement) return null;
      var c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    }

    function defaultDecodeBlob(blob) {
      if (typeof createImageBitmap === 'function') {
        return createImageBitmap(blob);
      }
      if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
        return Promise.resolve(blob);
      }
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Image decode failed')); };
        img.src = url;
      });
    }

    function releaseImage(img) {
      if (img && typeof img.close === 'function') {
        try { img.close(); } catch (_) {}
      }
    }

    function touchLru(id) {
      if (!cache.has(id)) return;
      var entry = cache.get(id);
      cache.delete(id);
      cache.set(id, entry);
    }

    function enforceCacheBudget() {
      while (cache.size > maxCachedTiles || cachedBytes > maxCacheBytes) {
        var oldestKey = cache.keys().next().value;
        if (!oldestKey) break;
        var victim = cache.get(oldestKey);
        cache.delete(oldestKey);
        cachedBytes = Math.max(0, cachedBytes - victim.bytes);
        releaseImage(victim.image);
        stats.evictions++;
      }
    }

    function compositeTile(tile, img) {
      if (!img) return;
      if (tile.lod === 1 && atlasCtx && lod1Level) {
        var tw = atlasWidth / lod1Level.cols;
        var th = atlasHeight / lod1Level.rows;
        atlasCtx.drawImage(img, Math.round(tile.col * tw), Math.round(tile.row * th), Math.ceil(tw), Math.ceil(th));
        loadedLod1Ids.add(tile.id);
      } else if (tile.lod === 2 && detailCtx && lod2Level) {
        var dx = (tile.col - detailColsMin) * lod2Level.tileWidth;
        var dy = (tile.row - detailRowsMin) * lod2Level.tileHeight;
        detailCtx.drawImage(img, dx, dy, lod2Level.tileWidth, lod2Level.tileHeight);
        loadedLod2Ids.add(tile.id);
      }
    }

    function emitUpdate() {
      if (disposed) return;
      onUpdate({
        atlasCanvas: atlasCanvas,
        detailCanvas: detailCanvas,
        detailBounds: lod2Level ? lod2Level.bounds : null,
        detailReady: lod2Level ? loadedLod2Ids.size > 0 : false,
        detailCoverageRatio: lod2Level ? loadedLod2Ids.size / lod2Level.tiles.length : 0,
        stats: getStats()
      });
    }

    function loadBase() {
      if (disposed || !fetchFn) return Promise.resolve(null);
      if (baseLoaded) return Promise.resolve(baseImage);
      var url = baseUrl + manifest.base.file;
      return fetchFn(url).then(function (res) {
        if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
        return res.blob ? res.blob() : res.arrayBuffer();
      }).then(function (payload) {
        if (disposed) return null;
        var size = payload && (payload.size || payload.byteLength) || manifest.base.bytes;
        baseBytes = size;
        stats.totalDownloadedBytes += size;
        return decodeTile(payload);
      }).then(function (img) {
        if (disposed) { releaseImage(img); return null; }
        baseImage = img;
        baseLoaded = true;
        if (atlasCtx && img) {
          atlasCtx.drawImage(img, 0, 0, atlasWidth, atlasHeight);
          // Re-composite any LOD 1 tiles that finished before base
          cache.forEach(function (entry) {
            if (entry.tile.lod === 1) compositeTile(entry.tile, entry.image);
          });
        }
        emitUpdate();
        return img;
      }).catch(function () {
        stats.failedCount++;
        return null;
      });
    }

    function pumpQueue() {
      if (disposed || !fetchFn) return;
      while (inFlight.size < maxConcurrent && queue.length > 0) {
        var tile = queue.shift();
        if (!desiredIds.has(tile.id)) continue;
        if (cache.has(tile.id)) {
          touchLru(tile.id);
          stats.cacheHits++;
          continue;
        }
        if (inFlight.has(tile.id)) continue;
        startTileFetch(tile);
      }
    }

    function startTileFetch(tile) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var url = baseUrl + tile.file;
      var reqOpts = controller ? { signal: controller.signal } : {};
      var promise = fetchFn(url, reqOpts).then(function (res) {
        if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
        return res.blob ? res.blob() : res.arrayBuffer();
      }).then(function (payload) {
        if (disposed || (controller && controller.signal.aborted)) return null;
        var size = payload && (payload.size || payload.byteLength) || tile.bytes;
        stats.totalDownloadedBytes += size;
        return decodeTile(payload).then(function (img) {
          return { img: img, size: size };
        });
      }).then(function (decoded) {
        inFlight.delete(tile.id);
        if (!decoded || disposed || (controller && controller.signal.aborted)) {
          if (decoded) releaseImage(decoded.img);
          pumpQueue();
          return;
        }
        cache.set(tile.id, { tile: tile, image: decoded.img, bytes: decoded.size });
        cachedBytes += decoded.size;
        stats.completedLoads++;
        if (tile.lod === 1) loadedLod1Ids.add(tile.id);
        else if (tile.lod === 2) loadedLod2Ids.add(tile.id);
        compositeTile(tile, decoded.img);
        enforceCacheBudget();
        emitUpdate();
        pumpQueue();
      }).catch(function (err) {
        inFlight.delete(tile.id);
        if (err && (err.name === 'AbortError' || (controller && controller.signal.aborted))) {
          // Already accounted for when abort() was called
        } else {
          stats.failedCount++;
        }
        pumpQueue();
      });

      inFlight.set(tile.id, { controller: controller, tile: tile, promise: promise });
    }

    function updateView(view, viewOpts) {
      if (disposed) return { activeLod: 0, queued: 0, aborted: 0 };
      var vis = visibleTiles(manifest, view, viewOpts);
      activeLod = vis.activeLod;

      var nextDesired = new Set();
      for (var i = 0; i < vis.ordered.length; i++) nextDesired.add(vis.ordered[i].id);
      desiredIds = nextDesired;

      // Cancel in-flight fetches that are no longer visible during rapid orbit/zoom.
      var abortedNow = 0;
      inFlight.forEach(function (entry, id) {
        if (!desiredIds.has(id)) {
          if (entry.controller) {
            try { entry.controller.abort(); } catch (_) {}
          }
          inFlight.delete(id);
          stats.abortedCount++;
          abortedNow++;
        }
      });

      // Rebuild pending queue prioritized nearest-to-center (LOD 2 first when zoomed).
      queue = [];
      for (var j = 0; j < vis.ordered.length; j++) {
        var tile = vis.ordered[j];
        if (cache.has(tile.id)) {
          touchLru(tile.id);
          stats.cacheHits++;
        } else if (!inFlight.has(tile.id)) {
          queue.push(tile);
        }
      }

      pumpQueue();
      return {
        activeLod: activeLod,
        visibleCount: vis.ordered.length,
        queued: queue.length,
        aborted: abortedNow
      };
    }

    function cancelAll() {
      queue = [];
      desiredIds.clear();
      inFlight.forEach(function (entry) {
        if (entry.controller) {
          try { entry.controller.abort(); } catch (_) {}
        }
        stats.abortedCount++;
      });
      inFlight.clear();
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      cancelAll();
      cache.forEach(function (entry) { releaseImage(entry.image); });
      cache.clear();
      releaseImage(baseImage);
      baseImage = null;
      cachedBytes = 0;
      if (atlasCanvas) { atlasCanvas.width = 0; atlasCanvas.height = 0; }
      if (detailCanvas) { detailCanvas.width = 0; detailCanvas.height = 0; }
    }

    function getStats() {
      var atlasTexBytes = atlasCanvas ? atlasWidth * atlasHeight * 4 : 0;
      var detailTexBytes = (detailCanvas && loadedLod2Ids.size > 0) ? detailWidth * detailHeight * 4 : 0;
      return {
        baseLoaded: baseLoaded,
        baseBytes: baseBytes,
        activeLod: activeLod,
        loadedLod1: loadedLod1Ids.size,
        totalLod1: lod1Level ? lod1Level.tiles.length : 0,
        loadedLod2: loadedLod2Ids.size,
        totalLod2: lod2Level ? lod2Level.tiles.length : 0,
        cachedTiles: cache.size,
        maxCachedTiles: maxCachedTiles,
        cachedBytes: cachedBytes,
        maxCacheBytes: maxCacheBytes,
        inFlight: inFlight.size,
        maxConcurrent: maxConcurrent,
        abortedCount: stats.abortedCount,
        cacheHits: stats.cacheHits,
        evictions: stats.evictions,
        failedCount: stats.failedCount,
        completedLoads: stats.completedLoads,
        totalDownloadedBytes: stats.totalDownloadedBytes,
        estimatedTextureBytes: atlasTexBytes + detailTexBytes,
        lod2Bounds: lod2Level ? lod2Level.bounds.slice() : null,
        lod2CoverageRatio: lod2Level ? loadedLod2Ids.size / lod2Level.tiles.length : 0
      };
    }

    return {
      manifest: manifest,
      loadBase: loadBase,
      updateView: updateView,
      cancelAll: cancelAll,
      dispose: dispose,
      getStats: getStats,
      getAtlasCanvas: function () { return atlasCanvas; },
      getDetailCanvas: function () { return detailCanvas; }
    };
  }

  return {
    FORMAT: FORMAT,
    validateManifest: validateManifest,
    visibleTiles: visibleTiles,
    tileAngularDistance: tileAngularDistance,
    createImageryStreamer: createImageryStreamer
  };
}));
