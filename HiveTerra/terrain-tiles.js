/* Regional tiled terrain manifest validation, seam checks and bounded loader/cache. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraTerrainTiles = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HEX64 = /^[a-f0-9]{64}$/;
  var HTTPS = /^https:\/\/[^\s]+$/i;
  var SAFE_PATH = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/;

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function nonempty(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  function tileError(code, message) {
    var error = new Error(message);
    error.code = code;
    return error;
  }

  function assert(condition, code, message) {
    if (!condition) throw tileError(code, message);
  }

  function pointInBounds(bounds, x, y) {
    return x >= bounds[0] - 1e-6 && x <= bounds[2] + 1e-6 && y >= bounds[1] - 1e-6 && y <= bounds[3] + 1e-6;
  }

  function expectedTileBounds(manifest, row, col) {
    var west = manifest.origin[0] + col * manifest.tileSize.cols * manifest.cellSize;
    var north = manifest.origin[1] - row * manifest.tileSize.rows * manifest.cellSize;
    return [
      west,
      north - manifest.tileSize.rows * manifest.cellSize,
      west + manifest.tileSize.cols * manifest.cellSize,
      north
    ];
  }

  function boundsEqual(a, b) {
    for (var i = 0; i < 4; i++) if (Math.abs(a[i] - b[i]) > 1e-4) return false;
    return true;
  }

  function validateLods(manifest) {
    assert(Array.isArray(manifest.levelsOfDetail) && manifest.levelsOfDetail.length > 0, 'INVALID_MANIFEST', 'levelsOfDetail is required');
    var seen = {};
    var simulation = 0;
    for (var i = 0; i < manifest.levelsOfDetail.length; i++) {
      var lod = manifest.levelsOfDetail[i];
      assert(lod && nonempty(lod.id) && !seen[lod.id], 'INVALID_MANIFEST', 'LOD ids must be unique and non-empty');
      seen[lod.id] = true;
      assert(isFiniteNumber(lod.cellSize) && lod.cellSize >= manifest.cellSize, 'INVALID_MANIFEST', 'Invalid LOD cell size');
      assert(Number.isInteger(lod.downsampleFactor) && lod.downsampleFactor >= 1, 'INVALID_MANIFEST', 'Invalid LOD downsample factor');
      assert(Math.abs(lod.cellSize - manifest.cellSize * lod.downsampleFactor) < 1e-6, 'INVALID_MANIFEST', 'LOD cell size must match downsample factor');
      if (lod.simulationUsable) {
        simulation++;
        assert(lod.role === 'simulation' && lod.downsampleFactor === 1 && Math.abs(lod.cellSize - manifest.cellSize) < 1e-6, 'INVALID_MANIFEST', 'Simulation LOD must be the 20 m base grid');
      } else {
        assert(lod.role !== 'simulation' && lod.downsampleFactor > 1, 'INVALID_MANIFEST', 'Render-only LODs cannot claim simulation role');
      }
    }
    assert(simulation === 1, 'INVALID_MANIFEST', 'Exactly one simulation LOD is required');
  }

  function validateManifest(manifest) {
    assert(manifest && typeof manifest === 'object', 'INVALID_MANIFEST', 'Manifest must be an object');
    assert(manifest.format === 'hiveterra-region-v1', 'INVALID_MANIFEST', 'Unsupported regional manifest format');
    assert(manifest.kind === 'measured' || manifest.kind === 'synthetic', 'INVALID_MANIFEST', 'Manifest kind required');
    assert(manifest.units === 'm' && manifest.horizontalCRS === 'EPSG:6345' && manifest.verticalDatum === 'EPSG:5609', 'INVALID_MANIFEST', 'Manifest CRS/datum/units unsupported');
    assert(manifest.waterbody === 'Lake Michigan' && manifest.baselineLevel === 176 && nonempty(manifest.baselineKind) && HTTPS.test(manifest.baselineSource || ''), 'INVALID_MANIFEST', 'Manifest baseline metadata unsupported');
    assert(Array.isArray(manifest.origin) && manifest.origin.length === 2 && manifest.origin.every(isFiniteNumber), 'INVALID_MANIFEST', 'Manifest origin invalid');
    assert(Array.isArray(manifest.bounds) && manifest.bounds.length === 4 && manifest.bounds.every(isFiniteNumber), 'INVALID_MANIFEST', 'Manifest bounds invalid');
    assert(isFiniteNumber(manifest.cellSize) && manifest.cellSize > 0 && Number.isInteger(manifest.cols) && Number.isInteger(manifest.rows), 'INVALID_MANIFEST', 'Manifest grid dimensions invalid');
    assert(manifest.origin[0] === manifest.bounds[0] && manifest.origin[1] === manifest.bounds[3], 'INVALID_MANIFEST', 'Manifest origin must match northwest bounds');
    assert(Math.abs((manifest.bounds[2] - manifest.bounds[0]) - manifest.cols * manifest.cellSize) < 1e-4, 'INVALID_MANIFEST', 'Manifest width mismatch');
    assert(Math.abs((manifest.bounds[3] - manifest.bounds[1]) - manifest.rows * manifest.cellSize) < 1e-4, 'INVALID_MANIFEST', 'Manifest height mismatch');
    assert(manifest.tileSize && Number.isInteger(manifest.tileSize.cols) && Number.isInteger(manifest.tileSize.rows) && manifest.tileSize.cols > 0 && manifest.tileSize.rows > 0, 'INVALID_MANIFEST', 'tileSize required');
    assert(manifest.tileGrid && Number.isInteger(manifest.tileGrid.cols) && Number.isInteger(manifest.tileGrid.rows) && manifest.tileGrid.cols > 0 && manifest.tileGrid.rows > 0, 'INVALID_MANIFEST', 'tileGrid required');
    assert(manifest.tileGrid.cols * manifest.tileSize.cols === manifest.cols && manifest.tileGrid.rows * manifest.tileSize.rows === manifest.rows, 'INVALID_MANIFEST', 'Tile grid does not match region dimensions');
    var sem = manifest.semantics;
    assert(sem && sem.noDataCode === 0 && sem.simulatedCode === 1 && sem.reservoirCode === 2 && sem.noFabricatedValues === true && nonempty(sem.reservoirPolicy), 'INVALID_MANIFEST', 'Explicit cell semantics required');
    validateLods(manifest);
    var prov = manifest.provenance;
    assert(prov && nonempty(prov.product) && nonempty(prov.attribution) && HTTPS.test(prov.metadataURL || '') && prov.sourceCRS === 'EPSG:6318' && prov.sourceVerticalDatum === manifest.verticalDatum && prov.targetHorizontalCRS === manifest.horizontalCRS && nonempty(prov.accessDate) && nonempty(prov.transform), 'INVALID_MANIFEST', 'Manifest provenance incomplete');
    assert(Array.isArray(prov.sourceTiles) && prov.sourceTiles.length > 0, 'INVALID_MANIFEST', 'Source tile provenance required');
    var sourceNames = {};
    for (var s = 0; s < prov.sourceTiles.length; s++) {
      var src = prov.sourceTiles[s];
      assert(src && nonempty(src.id) && nonempty(src.file) && HTTPS.test(src.url || ''), 'INVALID_MANIFEST', 'Invalid source tile provenance');
      sourceNames[src.file] = true;
      sourceNames[src.id] = true;
    }
    assert(manifest.coverage && nonempty(manifest.coverage.status), 'INVALID_MANIFEST', 'Coverage metadata required');
    assert(Array.isArray(manifest.tiles) && manifest.tiles.length === manifest.tileGrid.cols * manifest.tileGrid.rows, 'INVALID_MANIFEST', 'Manifest tile count does not match tile grid');
    var cells = {};
    var ids = {};
    for (var t = 0; t < manifest.tiles.length; t++) {
      var tile = manifest.tiles[t];
      assert(tile && nonempty(tile.id) && !ids[tile.id], 'INVALID_MANIFEST', 'Tile ids must be unique');
      ids[tile.id] = true;
      assert(Number.isInteger(tile.row) && Number.isInteger(tile.col) && tile.row >= 0 && tile.col >= 0 && tile.row < manifest.tileGrid.rows && tile.col < manifest.tileGrid.cols, 'INVALID_MANIFEST', 'Tile row/col out of range');
      var key = tile.row + ':' + tile.col;
      assert(!cells[key], 'INVALID_MANIFEST', 'Duplicate tile grid position');
      cells[key] = true;
      assert(Array.isArray(tile.bounds) && tile.bounds.length === 4 && boundsEqual(tile.bounds, expectedTileBounds(manifest, tile.row, tile.col)), 'INVALID_MANIFEST', 'Tile bounds do not match regional grid');
      assert(tile.cols === manifest.tileSize.cols && tile.rows === manifest.tileSize.rows && tile.cellSize === manifest.cellSize, 'INVALID_MANIFEST', 'Tile dimensions mismatch');
      assert(nonempty(tile.file) && SAFE_PATH.test(tile.file) && tile.file.indexOf('..') === -1 && tile.file.charAt(0) !== '/', 'INVALID_MANIFEST', 'Unsafe tile path');
      assert(Number.isInteger(tile.bytes) && tile.bytes > 0 && HEX64.test(tile.sha256 || '') && HEX64.test(tile.subsetSha256 || ''), 'INVALID_MANIFEST', 'Tile checksums invalid');
      assert(Array.isArray(tile.sourceTiles) && tile.sourceTiles.length > 0 && tile.sourceTiles.every(function (name) { return sourceNames[name] === true; }), 'INVALID_MANIFEST', 'Tile source provenance mismatch');
    }
    return manifest;
  }

  function getSimulationLod(manifest) {
    validateManifest(manifest);
    for (var i = 0; i < manifest.levelsOfDetail.length; i++) {
      if (manifest.levelsOfDetail[i].simulationUsable) return manifest.levelsOfDetail[i];
    }
    throw tileError('INVALID_MANIFEST', 'Simulation LOD missing');
  }

  function getLod(manifest, id) {
    validateManifest(manifest);
    for (var i = 0; i < manifest.levelsOfDetail.length; i++) {
      if (manifest.levelsOfDetail[i].id === id) return manifest.levelsOfDetail[i];
    }
    throw tileError('UNKNOWN_LOD', 'Unknown level of detail: ' + id);
  }

  function requireSimulationLod(manifest, lodId) {
    var sim = getSimulationLod(manifest);
    var lod = lodId ? getLod(manifest, lodId) : sim;
    assert(lod.simulationUsable && lod.role === 'simulation' && Math.abs(lod.cellSize - manifest.cellSize) < 1e-6, 'LOD_NOT_SIMULATION', 'Render LODs cannot be used as simulation tiles');
    return lod;
  }

  function validateTileData(raw, manifest, entry) {
    assert(raw && raw.format === 'hiveterra-grid-v2', 'INVALID_TILE', 'Unsupported tile format');
    assert(raw.units === 'm' && raw.horizontalCRS === 'EPSG:6345' && raw.verticalDatum === 'EPSG:5609', 'INVALID_TILE', 'Tile CRS/datum/units mismatch');
    assert(raw.waterbody === 'Lake Michigan' && raw.baselineLevel === manifest.baselineLevel, 'INVALID_TILE', 'Tile baseline metadata mismatch');
    assert(Array.isArray(raw.origin) && raw.origin.length === 2 && Math.abs(raw.origin[0] - entry.bounds[0]) < 1e-4 && Math.abs(raw.origin[1] - entry.bounds[3]) < 1e-4, 'INVALID_TILE', 'Tile origin does not match manifest bounds');
    assert(raw.cellSize === manifest.cellSize && raw.cols === entry.cols && raw.rows === entry.rows, 'INVALID_TILE', 'Tile geometry mismatch');
    assert(Array.isArray(raw.elevation) && raw.elevation.length === raw.cols * raw.rows && Array.isArray(raw.cellType) && raw.cellType.length === raw.elevation.length, 'INVALID_TILE', 'Tile array length mismatch');
    assert(raw.provenance && raw.provenance.sourceCRS === 'EPSG:6318' && raw.provenance.sourceVerticalDatum === 'EPSG:5609' && HTTPS.test(raw.provenance.metadataURL || '') && raw.provenance.subsetSha256 === entry.subsetSha256, 'INVALID_TILE', 'Tile provenance mismatch');
    for (var i = 0; i < raw.cellType.length; i++) {
      var kind = raw.cellType[i];
      var elevation = raw.elevation[i];
      assert(kind === 0 || kind === 1 || kind === 2, 'INVALID_TILE', 'Invalid cellType at ' + i);
      if (kind === 0) {
        assert(elevation === null, 'NODATA_FABRICATION', 'No-data cell must have null elevation at ' + i);
      } else {
        assert(isFiniteNumber(elevation), 'INVALID_TILE', 'Valid cell must have finite elevation at ' + i);
        if (kind === 2) assert(elevation < manifest.baselineLevel, 'INVALID_TILE', 'Reservoir bed must be below baseline at ' + i);
      }
    }
    return raw;
  }

  function cellRect(tile) {
    return [tile.origin[0], tile.origin[1] - tile.rows * tile.cellSize, tile.origin[0] + tile.cols * tile.cellSize, tile.origin[1]];
  }

  function compareOverlap(tileA, tileB, options) {
    options = options || {};
    var tolerance = isFiniteNumber(options.elevationToleranceM) ? options.elevationToleranceM : 1e-6;
    assert(tileA && tileB && isFiniteNumber(tileA.cellSize) && tileA.cellSize === tileB.cellSize, 'INVALID_TILE', 'Overlap check requires equal cell sizes');
    var dx = (tileB.origin[0] - tileA.origin[0]) / tileA.cellSize;
    var dy = (tileA.origin[1] - tileB.origin[1]) / tileA.cellSize;
    assert(Math.abs(dx - Math.round(dx)) < 1e-6 && Math.abs(dy - Math.round(dy)) < 1e-6, 'INVALID_TILE', 'Overlapping tiles must align to the cell grid');
    var colOff = Math.round(dx);
    var rowOff = Math.round(dy);
    var c0 = Math.max(0, colOff);
    var c1 = Math.min(tileA.cols, tileB.cols + colOff);
    var r0 = Math.max(0, rowOff);
    var r1 = Math.min(tileA.rows, tileB.rows + rowOff);
    var compared = 0;
    var maxDelta = 0;
    for (var r = r0; r < r1; r++) {
      for (var c = c0; c < c1; c++) {
        var ia = r * tileA.cols + c;
        var ib = (r - rowOff) * tileB.cols + (c - colOff);
        assert(tileA.cellType[ia] === tileB.cellType[ib], 'OVERLAP_MISMATCH', 'Overlapping tiles disagree on cellType');
        if (tileA.elevation[ia] !== null && tileB.elevation[ib] !== null) {
          var delta = Math.abs(tileA.elevation[ia] - tileB.elevation[ib]);
          if (delta > maxDelta) maxDelta = delta;
          assert(delta <= tolerance, 'OVERLAP_MISMATCH', 'Overlapping tiles differ by ' + delta + ' m');
        }
        compared++;
      }
    }
    return { overlapCells: compared, maxElevationDeltaM: maxDelta };
  }

  function seamStep(aTile, aRow, aCol, bTile, bRow, bCol) {
    var ia = aRow * aTile.cols + aCol;
    var ib = bRow * bTile.cols + bCol;
    if (aTile.elevation[ia] === null || bTile.elevation[ib] === null) return null;
    return Math.abs(aTile.elevation[ia] - bTile.elevation[ib]);
  }

  function checkSeams(manifest, records, options) {
    validateManifest(manifest);
    options = options || {};
    var limit = isFiniteNumber(options.maxSeamStepM) ? options.maxSeamStepM : 5.0;
    var map = {};
    assert(Array.isArray(records) && records.length === manifest.tiles.length, 'COVERAGE_INCOMPLETE', 'All manifest tiles must be loaded for seam checks');
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      var entry = rec.entry || null;
      var data = rec.tile || rec;
      if (!entry) {
        var id = rec.id || (rec.entry && rec.entry.id);
        for (var t = 0; t < manifest.tiles.length; t++) if (manifest.tiles[t].id === id) entry = manifest.tiles[t];
      }
      assert(entry && entry.id, 'COVERAGE_INCOMPLETE', 'Loaded tile missing manifest entry');
      var key = entry.row + ':' + entry.col;
      assert(!map[key], 'COVERAGE_INCOMPLETE', 'Duplicate loaded tile position');
      validateTileData(data, manifest, entry);
      map[key] = { entry: entry, tile: data };
    }
    for (var m = 0; m < manifest.tiles.length; m++) {
      var e = manifest.tiles[m];
      assert(map[e.row + ':' + e.col], 'COVERAGE_INCOMPLETE', 'Missing tile at ' + e.id);
    }
    var seams = [];
    var maxStep = 0;
    for (var row = 0; row < manifest.tileGrid.rows; row++) {
      for (var col = 0; col < manifest.tileGrid.cols; col++) {
        var current = map[row + ':' + col];
        if (col + 1 < manifest.tileGrid.cols) {
          var right = map[row + ':' + (col + 1)];
          var hCount = 0;
          var hMax = 0;
          for (var r = 0; r < current.tile.rows; r++) {
            var hd = seamStep(current.tile, r, current.tile.cols - 1, right.tile, r, 0);
            if (hd !== null) { hCount++; if (hd > hMax) hMax = hd; }
          }
          if (hMax > maxStep) maxStep = hMax;
          if (hMax > limit) throw tileError('SEAM_MISMATCH', 'Horizontal seam step ' + hMax + ' m exceeds ' + limit + ' m');
          seams.push({ kind: 'horizontal', between: [current.entry.id, right.entry.id], cellsCompared: hCount, maxAbsStepM: hMax });
        }
        if (row + 1 < manifest.tileGrid.rows) {
          var below = map[(row + 1) + ':' + col];
          var vCount = 0;
          var vMax = 0;
          for (var c = 0; c < current.tile.cols; c++) {
            var vd = seamStep(current.tile, current.tile.rows - 1, c, below.tile, 0, c);
            if (vd !== null) { vCount++; if (vd > vMax) vMax = vd; }
          }
          if (vMax > maxStep) maxStep = vMax;
          if (vMax > limit) throw tileError('SEAM_MISMATCH', 'Vertical seam step ' + vMax + ' m exceeds ' + limit + ' m');
          seams.push({ kind: 'vertical', between: [current.entry.id, below.entry.id], cellsCompared: vCount, maxAbsStepM: vMax });
        }
      }
    }
    return { seams: seams, maxAbsStepM: maxStep };
  }

  function hex(buffer) {
    var bytes = new Uint8Array(buffer);
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    var text = '';
    for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(text));
  }

  function abortError() {
    var error = new Error('Tile load cancelled');
    error.code = 'ABORTED';
    error.name = 'AbortError';
    return error;
  }

  function withAbort(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise(function (resolve, reject) {
      function onAbort() { reject(abortError()); }
      if (signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
      promise.then(function (value) {
        if (signal.removeEventListener) signal.removeEventListener('abort', onAbort);
        resolve(value);
      }, function (error) {
        if (signal.removeEventListener) signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  }

  function createLoader(manifest, options) {
    validateManifest(manifest);
    options = options || {};
    var fetchImpl = options.fetch || (typeof fetch === 'function' ? fetch : null);
    var basePath = options.basePath || '';
    var maxCacheBytes = isFiniteNumber(options.maxCacheBytes) && options.maxCacheBytes > 0 ? options.maxCacheBytes : 512 * 1024;
    var maxCacheEntries = isFiniteNumber(options.maxCacheEntries) && options.maxCacheEntries > 0 ? options.maxCacheEntries : 8;
    var subtle = options.subtle || (root && root.crypto && root.crypto.subtle) || null;
    var cache = new Map();
    var inflight = new Map();
    var cacheBytes = 0;
    var disposed = false;
    var byId = {};
    var byFile = {};
    for (var i = 0; i < manifest.tiles.length; i++) {
      byId[manifest.tiles[i].id] = manifest.tiles[i];
      byFile[manifest.tiles[i].file] = manifest.tiles[i];
    }

    function resolvePath(file) {
      return basePath ? basePath.replace(/\/+$/, '') + '/' + file : file;
    }

    function cacheGet(key) {
      if (!cache.has(key)) return null;
      var item = cache.get(key);
      cache.delete(key);
      cache.set(key, item);
      return item;
    }

    function cachePut(key, item) {
      if (cache.has(key)) {
        cacheBytes -= cache.get(key).bytes;
        cache.delete(key);
      }
      cache.set(key, item);
      cacheBytes += item.bytes;
      while (cache.size > maxCacheEntries || (cacheBytes > maxCacheBytes && cache.size > 1)) {
        var oldestKey = cache.keys().next().value;
        var oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        cacheBytes -= oldest.bytes;
      }
    }

    function loadTile(id, loadOptions) {
      loadOptions = loadOptions || {};
      if (disposed) return Promise.reject(tileError('DISPOSED', 'Loader has been disposed'));
      var signal = loadOptions.signal || null;
      var entry = byId[id];
      if (!entry) return Promise.reject(tileError('UNKNOWN_TILE', 'Unknown tile ' + id));
      try {
        requireSimulationLod(manifest, loadOptions.lod || null);
      } catch (error) {
        return Promise.reject(error);
      }
      if (signal && signal.aborted) return Promise.reject(abortError());
      var cached = cacheGet(entry.file);
      if (cached) return withAbort(Promise.resolve(cached.tile), signal);
      if (!fetchImpl) return Promise.reject(tileError('FETCH_UNAVAILABLE', 'No fetch implementation available'));
      if (inflight.has(entry.file)) return withAbort(inflight.get(entry.file).promise, signal);
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var promise = Promise.resolve().then(function () {
        if (signal && signal.aborted) throw abortError();
        return fetchImpl(resolvePath(entry.file), controller ? { signal: controller.signal } : {});
      }).then(function (response) {
        if (!response || !response.ok) throw tileError('FETCH_FAILED', 'Tile request failed: ' + entry.file);
        return response.arrayBuffer();
      }).then(function (buffer) {
        var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (bytes.byteLength !== entry.bytes) throw tileError('BYTE_LENGTH_MISMATCH', 'Tile byte length mismatch for ' + entry.file);
        if (!subtle) return { bytes: bytes, actual: null };
        return subtle.digest('SHA-256', bytes).then(function (digest) {
          return { bytes: bytes, actual: hex(digest) };
        });
      }).then(function (result) {
        if (subtle && result.actual !== entry.sha256) throw tileError('CHECKSUM_MISMATCH', 'Tile SHA-256 mismatch for ' + entry.file);
        if (signal && signal.aborted) throw abortError();
        var raw;
        try {
          raw = JSON.parse(decodeUtf8(result.bytes));
        } catch (error) {
          throw tileError('INVALID_SOURCE', 'Tile JSON parse failed for ' + entry.file);
        }
        var tile = validateTileData(raw, manifest, entry);
        cachePut(entry.file, { tile: tile, bytes: result.bytes.byteLength });
        return tile;
      }).then(null, function (error) {
        if ((signal && signal.aborted) || (error && error.name === 'AbortError')) throw abortError();
        throw error;
      });
      var record = { promise: promise, controller: controller };
      inflight.set(entry.file, record);
      function clear() {
        if (inflight.get(entry.file) === record) inflight.delete(entry.file);
      }
      promise.then(clear, clear);
      if (signal && signal.addEventListener) {
        signal.addEventListener('abort', function () {
          if (controller) controller.abort();
        }, { once: true });
      }
      return withAbort(promise, signal);
    }

    function loadRegion(loadOptions) {
      loadOptions = loadOptions || {};
      try {
        requireSimulationLod(manifest, loadOptions.lod || null);
      } catch (error) {
        return Promise.reject(error);
      }
      var list = [];
      var chain = Promise.resolve(list);
      manifest.tiles.forEach(function (entry) {
        chain = chain.then(function (result) {
          return loadTile(entry.id, { signal: loadOptions.signal }).then(function (tile) {
            result.push({ entry: entry, tile: tile });
            return result;
          });
        });
      });
      return chain.then(function (result) {
        checkSeams(manifest, result, loadOptions);
        return result;
      });
    }

    function dispose() {
      disposed = true;
      inflight.forEach(function (record) {
        if (record.controller) record.controller.abort();
      });
      inflight.clear();
      cache.clear();
      cacheBytes = 0;
    }

    return {
      manifest: manifest,
      loadTile: loadTile,
      loadRegion: loadRegion,
      dispose: dispose,
      getStats: function () {
        return { cacheEntries: cache.size, cacheBytes: cacheBytes, maxCacheBytes: maxCacheBytes, inflight: inflight.size, disposed: disposed };
      },
      clearCache: function () {
        cache.clear();
        cacheBytes = 0;
      },
      resolveUrl: resolvePath
    };
  }

  return {
    validateManifest: validateManifest,
    validateTileData: validateTileData,
    getSimulationLod: getSimulationLod,
    getLod: getLod,
    requireSimulationLod: requireSimulationLod,
    expectedTileBounds: expectedTileBounds,
    compareOverlap: compareOverlap,
    checkSeams: checkSeams,
    createLoader: createLoader
  };
}));
