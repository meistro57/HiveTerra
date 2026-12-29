/* Datum-safe regional coastal tile manifest validation, seam checking,
 * render-LOD vs simulation-grid separation, and bounded LRU tile loader
 * with cancellation and integrity verification. Pure ES5 UMD; zero deps. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraTiles = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HEX64 = /^[a-f0-9]{64}$/;
  var SAFE_REL = /^[a-z0-9][a-z0-9._/-]*\.json$/i;
  var DEFAULT_MAX_BYTES = 512 * 1024;
  var DEFAULT_MAX_TILES = 8;

  function nonempty(s) {
    return typeof s === 'string' && s.trim().length > 0;
  }

  function isHttps(s) {
    return nonempty(s) && /^https:\/\/[^\s]+$/i.test(s);
  }

  function isSafeRelativePath(p) {
    return nonempty(p) && SAFE_REL.test(p) && p.indexOf('..') === -1 && p.indexOf('//') === -1;
  }

  function makeAbortError(msg) {
    var err = new Error(msg || 'Tile request cancelled.');
    err.name = 'AbortError';
    return err;
  }

  function validateManifest(m) {
    if (!m || typeof m !== 'object') throw new Error('Tileset manifest must be an object.');
    if (m.format !== 'hiveterra-tileset-v1') throw new Error('Unsupported tileset manifest format.');
    if (m.kind !== 'measured' && m.kind !== 'synthetic') throw new Error('Tileset data kind required.');
    if (m.units !== 'm' || m.horizontalCRS !== 'EPSG:6345' || m.verticalDatum !== 'EPSG:5609' ||
        m.waterbody !== 'Lake Michigan' || m.baselineLevel !== 176 ||
        m.baselineKind !== 'chart low-water datum (not observed water level)' ||
        !isHttps(m.baselineSource)) {
      throw new Error('Incompatible tileset CRS, vertical datum, waterbody or baseline.');
    }
    if (!Array.isArray(m.bounds) || m.bounds.length !== 4 || !m.bounds.every(Number.isFinite) ||
        m.bounds[0] >= m.bounds[2] || m.bounds[1] >= m.bounds[3]) {
      throw new Error('Valid projected tileset bounds required.');
    }
    if (!Number.isInteger(m.tileCols) || !Number.isInteger(m.tileRows) || m.tileCols < 3 || m.tileRows < 3 ||
        !Number.isFinite(m.simulationCellSize) || m.simulationCellSize <= 0 || m.simulationLod !== 0) {
      throw new Error('Valid tile dimensions and LOD 0 simulation grid declaration required.');
    }
    var p = m.provenance;
    if (!p || !nonempty(p.product) || !nonempty(p.attribution) || !isHttps(p.metadataURL) ||
        !nonempty(p.sourceCRS) || p.sourceVerticalDatum !== m.verticalDatum ||
        !nonempty(p.sourceResolution) || !nonempty(p.surveyDate) || !nonempty(p.accessDate)) {
      throw new Error('Complete provenance and consistent vertical datum required on tileset manifest.');
    }
    if (!Array.isArray(m.tiles) || m.tiles.length === 0) {
      throw new Error('Tileset manifest must declare at least one tile.');
    }

    var seen = {};
    for (var i = 0; i < m.tiles.length; i++) {
      var t = m.tiles[i];
      if (!t || !nonempty(t.id) || seen[t.id]) throw new Error('Duplicate or missing tile id.');
      seen[t.id] = true;
      if (!nonempty(t.name) || !Number.isInteger(t.col) || !Number.isInteger(t.row) ||
          !Array.isArray(t.bounds) || t.bounds.length !== 4 || !t.bounds.every(Number.isFinite) ||
          !Array.isArray(t.origin) || t.origin.length !== 2 || !t.origin.every(Number.isFinite) ||
          t.cols !== m.tileCols || t.rows !== m.tileRows || t.cellSize !== m.simulationCellSize ||
          !HEX64.test(t.subsetSha256 || '') || !isHttps(t.sourceURL)) {
        throw new Error('Invalid tile metadata for ' + t.id);
      }
      if (t.bounds[0] < m.bounds[0] - 1e-6 || t.bounds[2] > m.bounds[2] + 1e-6 ||
          t.bounds[1] < m.bounds[1] - 1e-6 || t.bounds[3] > m.bounds[3] + 1e-6) {
        throw new Error('Tile bounds outside tileset bounds for ' + t.id);
      }
      var sim = t.simulation;
      if (!sim || sim.lod !== 0 || sim.cellSize !== m.simulationCellSize ||
          !isSafeRelativePath(sim.file) || !Number.isInteger(sim.bytes) || sim.bytes <= 0 ||
          !HEX64.test(sim.sha256 || '')) {
        throw new Error('Invalid simulation tile reference for ' + t.id);
      }
      if (!Array.isArray(t.renderLods) || t.renderLods.length === 0) {
        throw new Error('Tile must declare at least one render LOD for ' + t.id);
      }
      for (var j = 0; j < t.renderLods.length; j++) {
        var rl = t.renderLods[j];
        if (!rl || !Number.isInteger(rl.lod) || rl.lod < 0 || !Number.isFinite(rl.cellSize) || rl.cellSize <= 0 ||
            !isSafeRelativePath(rl.file) || !Number.isInteger(rl.bytes) || rl.bytes <= 0 ||
            !HEX64.test(rl.sha256 || '')) {
          throw new Error('Invalid render LOD entry for ' + t.id);
        }
      }
    }
    return m;
  }

  function validateRenderLodTile(raw, lodMeta, manifest) {
    if (!raw || typeof raw !== 'object') throw new Error('Render LOD payload must be an object.');
    if (raw.format !== 'hiveterra-render-lod-v1') throw new Error('Unsupported render LOD format.');
    if (raw.horizontalCRS !== manifest.horizontalCRS || raw.verticalDatum !== manifest.verticalDatum) {
      throw new Error('Render LOD CRS/datum mismatch.');
    }
    if (raw.lod !== lodMeta.lod || raw.cellSize !== lodMeta.cellSize) {
      throw new Error('Render LOD level or cellSize mismatch.');
    }
    if (!Number.isInteger(raw.cols) || !Number.isInteger(raw.rows) || raw.cols < 2 || raw.rows < 2) {
      throw new Error('Invalid render LOD dimensions.');
    }
    var n = raw.cols * raw.rows;
    if (!Array.isArray(raw.elevation) || !Array.isArray(raw.cellType) ||
        raw.elevation.length !== n || raw.cellType.length !== n) {
      throw new Error('Render LOD elevation/cellType length mismatch.');
    }
    var missing = 0;
    for (var i = 0; i < n; i++) {
      var ct = raw.cellType[i];
      var z = raw.elevation[i];
      if (ct === 0) {
        if (z !== null) throw new Error('Fabricated value at no-data cell in render LOD.');
        missing++;
      } else if (ct === 1 || ct === 2) {
        if (typeof z !== 'number' || !Number.isFinite(z)) throw new Error('Invalid elevation in render LOD.');
      } else {
        throw new Error('Invalid cellType in render LOD.');
      }
    }
    return {
      tileId: raw.tileId,
      lod: raw.lod,
      role: 'render-only',
      simulationAllowed: false,
      horizontalCRS: raw.horizontalCRS,
      verticalDatum: raw.verticalDatum,
      origin: raw.origin,
      cellSize: raw.cellSize,
      cols: raw.cols,
      rows: raw.rows,
      missingCount: missing,
      elevation: raw.elevation,
      cellType: raw.cellType,
      subsetSha256: raw.subsetSha256
    };
  }

  /**
   * Check coordinate alignment, datum identity, elevation continuity and
   * reservoir continuity across adjacent N-S or E-W tiles. Never fabricates
   * values at no-data cells.
   */
  function checkTileSeam(tileA, tileB, options) {
    var opts = options || {};
    var maxJump = Number.isFinite(opts.maxAllowedJumpMeters) ? opts.maxAllowedJumpMeters : 1.5;
    if (!tileA || !tileB) throw new Error('Two tiles required for seam check.');
    if (tileA.horizontalCRS !== tileB.horizontalCRS) throw new Error('Horizontal CRS mismatch across seam.');
    if (tileA.verticalDatum !== tileB.verticalDatum) throw new Error('Vertical datum mismatch across seam.');
    if (tileA.cellSize !== tileB.cellSize) throw new Error('Cell size mismatch across seam.');

    var aW = tileA.origin[0], aN = tileA.origin[1];
    var aE = aW + tileA.cols * tileA.cellSize;
    var aS = aN - tileA.rows * tileA.cellSize;
    var bW = tileB.origin[0], bN = tileB.origin[1];
    var bE = bW + tileB.cols * tileB.cellSize;
    var bS = bN - tileB.rows * tileB.cellSize;
    var eps = 1e-6;

    var axis = null, seamCoord = null, pairs = [];
    var cA = tileA.cellType || tileA.cells;
    var cB = tileB.cellType || tileB.cells;

    if (Math.abs(aW - bW) < eps && tileA.cols === tileB.cols && Math.abs(aN - bS) < eps) {
      // A is south of B (shared northing = aN = bS).
      axis = 'north-south';
      seamCoord = aN;
      for (var c = 0; c < tileA.cols; c++) {
        pairs.push([c, (tileB.rows - 1) * tileB.cols + c]);
      }
    } else if (Math.abs(aW - bW) < eps && tileA.cols === tileB.cols && Math.abs(bN - aS) < eps) {
      // B is south of A.
      axis = 'north-south';
      seamCoord = bN;
      for (var c2 = 0; c2 < tileA.cols; c2++) {
        pairs.push([(tileA.rows - 1) * tileA.cols + c2, c2]);
      }
    } else if (Math.abs(aN - bN) < eps && tileA.rows === tileB.rows && Math.abs(aE - bW) < eps) {
      // A is west of B (shared easting = aE = bW).
      axis = 'east-west';
      seamCoord = aE;
      for (var r = 0; r < tileA.rows; r++) {
        pairs.push([r * tileA.cols + (tileA.cols - 1), r * tileB.cols]);
      }
    } else if (Math.abs(aN - bN) < eps && tileA.rows === tileB.rows && Math.abs(bE - aW) < eps) {
      // B is west of A.
      axis = 'east-west';
      seamCoord = bE;
      for (var r2 = 0; r2 < tileA.rows; r2++) {
        pairs.push([r2 * tileA.cols, r2 * tileB.cols + (tileB.cols - 1)]);
      }
    } else {
      throw new Error('Tiles do not share an aligned edge seam.');
    }

    var validPairs = 0, noDataPairs = 0, reservoirPairs = 0, reservoirMismatches = 0;
    var maxDiff = 0, sqSum = 0;
    for (var i = 0; i < pairs.length; i++) {
      var ia = pairs[i][0], ib = pairs[i][1];
      var cta = cA[ia], ctb = cB[ib];
      var za = tileA.elevation[ia], zb = tileB.elevation[ib];
      if (cta === 0 || ctb === 0 || za === null || zb === null || !Number.isFinite(za) || !Number.isFinite(zb)) {
        noDataPairs++;
        continue;
      }
      validPairs++;
      var diff = Math.abs(za - zb);
      if (diff > maxDiff) maxDiff = diff;
      sqSum += diff * diff;
      if (cta === 2 && ctb === 2) reservoirPairs++;
      else if ((cta === 2) !== (ctb === 2)) reservoirMismatches++;
    }
    if (validPairs === 0) throw new Error('Seam contains no valid elevation pairs.');
    var rms = Math.sqrt(sqSum / validPairs);
    return {
      axis: axis,
      seamCoord: seamCoord,
      validPairs: validPairs,
      noDataPairs: noDataPairs,
      reservoirPairs: reservoirPairs,
      reservoirMismatches: reservoirMismatches,
      maxDiffMeters: Math.round(maxDiff * 10000) / 10000,
      rmsDiffMeters: Math.round(rms * 10000) / 10000,
      ok: maxDiff <= maxJump && reservoirMismatches === 0
    };
  }

  function defaultVerifySha256(text, expectedHex) {
    if (typeof window === 'undefined' || !window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') {
      return Promise.resolve();
    }
    var bytes = new TextEncoder().encode(text);
    return window.crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
      var hex = Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      if (hex !== expectedHex) throw new Error('Tile SHA-256 checksum mismatch.');
    });
  }

  function utf8ByteLength(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    if (typeof Buffer !== 'undefined') return Buffer.byteLength(text, 'utf8');
    return text.length;
  }

  function createTileLoader(manifest, options) {
    validateManifest(manifest);
    var opts = options || {};
    var baseUrl = typeof opts.baseUrl === 'string' ? opts.baseUrl : 'data/';
    var fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch : null);
    var verifySha256 = opts.verifySha256 || defaultVerifySha256;
    var terrainParser = opts.terrainParser || (typeof window !== 'undefined' ? window.HiveTerraTerrain : null);
    var solver = opts.solver || (typeof window !== 'undefined' ? window.HiveTerraSolver : null);
    var maxCacheBytes = Math.max(16384, opts.maxCacheBytes || DEFAULT_MAX_BYTES);
    var maxCachedTiles = Math.max(1, opts.maxCachedTiles || DEFAULT_MAX_TILES);

    var tileById = {};
    for (var i = 0; i < manifest.tiles.length; i++) {
      tileById[manifest.tiles[i].id] = manifest.tiles[i];
    }

    var cache = {};
    var lru = [];
    var cachedBytes = 0;
    var inFlight = {};
    var hits = 0, misses = 0, evictions = 0, cancelled = 0;
    var nextToken = 1;

    function touch(key) {
      var idx = lru.indexOf(key);
      if (idx >= 0) lru.splice(idx, 1);
      lru.push(key);
    }

    function evictFor(bytes) {
      while (lru.length > 0 && (cachedBytes + bytes > maxCacheBytes || lru.length >= maxCachedTiles)) {
        var oldest = lru.shift();
        if (cache[oldest]) {
          cachedBytes = Math.max(0, cachedBytes - cache[oldest].bytes);
          delete cache[oldest];
          evictions++;
        }
      }
    }

    function cancel(key) {
      var entry = inFlight[key];
      if (!entry) return false;
      entry.cancelled = true;
      cancelled++;
      if (entry.controller && typeof entry.controller.abort === 'function') {
        try { entry.controller.abort(); } catch (_) {}
      }
      delete inFlight[key];
      return true;
    }

    function cancelAll() {
      var keys = Object.keys(inFlight);
      for (var i = 0; i < keys.length; i++) cancel(keys[i]);
    }

    function fetchVerifiedText(key, fileMeta, externalSignal) {
      if (!fetchFn) return Promise.reject(new Error('Fetch unavailable for tile loader.'));
      if (externalSignal && externalSignal.aborted) {
        cancelled++;
        return Promise.reject(makeAbortError('Tile request already aborted.'));
      }
      if (inFlight[key]) cancel(key);
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var token = nextToken++;
      var record = { token: token, controller: controller, cancelled: false };
      inFlight[key] = record;

      var onExtAbort = function () { cancel(key); };
      if (externalSignal && typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExtAbort, { once: true });
      }

      var url = baseUrl + fileMeta.file;
      var fetchOpts = controller ? { signal: controller.signal } : {};

      return Promise.resolve()
        .then(function () { return fetchFn(url, fetchOpts); })
        .then(function (resp) {
          if (record.cancelled || (externalSignal && externalSignal.aborted)) throw makeAbortError();
          if (!resp || !resp.ok) throw new Error('Failed to load tile ' + fileMeta.file + ': HTTP ' + (resp ? resp.status : 'error'));
          return resp.text();
        })
        .then(function (text) {
          if (record.cancelled || (externalSignal && externalSignal.aborted)) throw makeAbortError();
          var actualBytes = utf8ByteLength(text);
          if (actualBytes !== fileMeta.bytes) {
            throw new Error('Tile byte length mismatch for ' + fileMeta.file + ' (' + actualBytes + ' != ' + fileMeta.bytes + ').');
          }
          return Promise.resolve(verifySha256(text, fileMeta.sha256)).then(function () {
            if (record.cancelled || (externalSignal && externalSignal.aborted)) throw makeAbortError();
            return { text: text, bytes: actualBytes };
          });
        })
        .then(function (res) {
          if (inFlight[key] && inFlight[key].token === token) delete inFlight[key];
          if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
            externalSignal.removeEventListener('abort', onExtAbort);
          }
          return res;
        }, function (err) {
          if (inFlight[key] && inFlight[key].token === token) delete inFlight[key];
          if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
            externalSignal.removeEventListener('abort', onExtAbort);
          }
          if (record.cancelled && (!err || err.name !== 'AbortError')) throw makeAbortError();
          throw err;
        });
    }

    function loadSimulationTile(tileId, reqOpts) {
      var meta = tileById[tileId];
      if (!meta) return Promise.reject(new Error('Unknown regional tile: ' + tileId));
      var key = 'sim:' + tileId;
      if (cache[key]) {
        hits++;
        touch(key);
        return Promise.resolve(cache[key].value);
      }
      misses++;
      return fetchVerifiedText(key, meta.simulation, reqOpts && reqOpts.signal).then(function (res) {
        var raw = JSON.parse(res.text);
        if (!terrainParser || !solver) throw new Error('Terrain parser and solver required for simulation tile.');
        var grid = terrainParser.parse(raw, meta.name, solver);
        if (!grid.provenance || grid.provenance.subsetSha256 !== meta.subsetSha256) {
          throw new Error('Simulation tile subsetSha256 mismatch for ' + tileId);
        }
        var value = {
          tileId: tileId,
          lod: 0,
          role: 'simulation',
          simulationAllowed: true,
          grid: grid,
          raw: raw,
          meta: meta
        };
        if (res.bytes <= maxCacheBytes) {
          evictFor(res.bytes);
          cache[key] = { value: value, bytes: res.bytes };
          cachedBytes += res.bytes;
          touch(key);
        }
        return value;
      });
    }

    function loadRenderTile(tileId, lod, reqOpts) {
      var meta = tileById[tileId];
      if (!meta) return Promise.reject(new Error('Unknown regional tile: ' + tileId));
      var targetLod = Number.isInteger(lod) ? lod : 1;
      var lodMeta = null;
      for (var i = 0; i < meta.renderLods.length; i++) {
        if (meta.renderLods[i].lod === targetLod) {
          lodMeta = meta.renderLods[i];
          break;
        }
      }
      if (!lodMeta) return Promise.reject(new Error('Unsupported render LOD ' + targetLod + ' for ' + tileId));
      if (targetLod === 0) {
        return loadSimulationTile(tileId, reqOpts).then(function (simTile) {
          return {
            tileId: tileId,
            lod: 0,
            role: 'render-from-simulation',
            simulationAllowed: true,
            cols: simTile.grid.cols,
            rows: simTile.grid.rows,
            cellSize: simTile.grid.cellSize,
            elevation: simTile.grid.elevation,
            cellType: simTile.grid.cells,
            meta: meta
          };
        });
      }
      var key = 'render:' + tileId + ':lod' + targetLod;
      if (cache[key]) {
        hits++;
        touch(key);
        return Promise.resolve(cache[key].value);
      }
      misses++;
      return fetchVerifiedText(key, lodMeta, reqOpts && reqOpts.signal).then(function (res) {
        var raw = JSON.parse(res.text);
        var value = validateRenderLodTile(raw, lodMeta, manifest);
        if (res.bytes <= maxCacheBytes) {
          evictFor(res.bytes);
          cache[key] = { value: value, bytes: res.bytes };
          cachedBytes += res.bytes;
          touch(key);
        }
        return value;
      });
    }

    function getStats() {
      return {
        cachedTiles: lru.length,
        cachedBytes: cachedBytes,
        maxCacheBytes: maxCacheBytes,
        maxCachedTiles: maxCachedTiles,
        inFlight: Object.keys(inFlight).length,
        hits: hits,
        misses: misses,
        evictions: evictions,
        cancelled: cancelled
      };
    }

    function clear() {
      cancelAll();
      cache = {};
      lru = [];
      cachedBytes = 0;
    }

    return {
      manifest: manifest,
      loadSimulationTile: loadSimulationTile,
      loadRenderTile: loadRenderTile,
      cancel: cancel,
      cancelAll: cancelAll,
      getStats: getStats,
      clear: clear
    };
  }

  return {
    validateManifest: validateManifest,
    validateRenderLodTile: validateRenderLodTile,
    checkTileSeam: checkTileSeam,
    createTileLoader: createTileLoader
  };
}));
