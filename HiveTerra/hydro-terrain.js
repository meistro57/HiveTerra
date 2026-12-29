/* Mission 019: measured-terrain adapter for the isolated shallow-water reference core.
   Validates verified Illinois Beach survey manifests/checksums/datum/mask semantics,
   builds local vertical reference and conservative reservoir boundary inputs, and
   exposes a renderer-independent snapshot contract. No production solver changes. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraHydroTerrain = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GRID_FORMAT = 'hiveterra-grid-v2';
  var VERTICAL_DATUM = 'EPSG:5609';
  var HORIZONTAL_CRS = 'EPSG:6345';
  var BASELINE_LEVEL = 176.0;
  var CELL_SIZE = 20.0;
  var WATERBODY = 'Lake Michigan';
  var SNAPSHOT_FORMAT = 'hiveterra-hydro-snapshot-v1';
  var LOCAL_MAPPING = 'z_local = z_IGLD85 - 176.0 m; z_IGLD85 = z_local + 176.0 m';
  var LEVEL_MIN_IGLD85 = 166.0;
  var LEVEL_MAX_IGLD85 = 186.0;
  var MAX_RISE_RATE_MHOUR = 5.0;
  var MAX_CELLS = 16384;
  var LIMITATIONS = Object.freeze([
    'Historical 2012 NOAA/USACE survey-derived grid; not current terrain or a live lake observation.',
    'One-cell wet/dry fronts at 20 m resolution; sub-cell shoreline, bluff and structures are not resolved.',
    'Hydrostatic depth-averaged shallow-water prototype without dispersion, wave breaking, impact, infiltration, sediment or infrastructure physics.',
    'Landward domain edges and no-data cells are closed walls; the offshore reservoir strip is a simplified prescribed-level boundary; closed-wall artifacts are expected.',
    'No calibration or local flood-hazard validation; educational research demonstration only, not a forecast, engineering or safety tool.',
    'Lake Michigan IGLD85 chart datum is not global mean sea level; no sea-level conversion is performed.'
  ]);

  function nonempty(v) { return typeof v === 'string' && v.trim().length > 0; }
  function finite(v, name) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(name + ' must be a finite number');
    return v;
  }
  function isHttps(v) { return nonempty(v) && /^https:\/\/[^\s]+$/i.test(v); }

  function utf8Bytes(input) {
    if (typeof input === 'string') {
      var out = [];
      for (var i = 0; i < input.length; i++) {
        var code = input.charCodeAt(i);
        if (code < 0x80) out.push(code);
        else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
          var next = input.charCodeAt(++i);
          var cp = 0x10000 + ((code & 0x3ff) << 10) + (next & 0x3ff);
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        } else out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
      return new Uint8Array(out);
    }
    if (input instanceof Uint8Array) return new Uint8Array(input);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    throw new Error('SHA-256 input must be a string, Uint8Array or ArrayBuffer');
  }

  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256Hex(input) {
    var bytes = utf8Bytes(input);
    var bitLen = bytes.length * 8;
    var paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
    var data = new Uint8Array(paddedLen);
    data.set(bytes);
    data[bytes.length] = 0x80;
    var view = new DataView(data.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    var h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    var h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    var w = new Uint32Array(64);
    for (var off = 0; off < paddedLen; off += 64) {
      var i;
      for (i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (i = 16; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2];
        var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, gg = h6, h = h7;
      for (i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ ((~e) & gg);
        var temp1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = gg; gg = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + gg) >>> 0; h7 = (h7 + h) >>> 0;
    }
    function hex(v) { return ('00000000' + v.toString(16)).slice(-8); }
    return hex(h0) + hex(h1) + hex(h2) + hex(h3) + hex(h4) + hex(h5) + hex(h6) + hex(h7);
  }

  function computeSubsetSha256(grid) {
    var n = grid.cols * grid.rows;
    if (!Array.isArray(grid.elevation) || !Array.isArray(grid.cellType) || grid.elevation.length !== n || grid.cellType.length !== n) {
      throw new Error('Grid elevation/cellType arrays do not match cols * rows');
    }
    var bytes = new Uint8Array(n * 5);
    var view = new DataView(bytes.buffer);
    for (var i = 0; i < n; i++) {
      var ct = grid.cellType[i];
      var z = grid.elevation[i];
      var ok = ct !== 0 && typeof z === 'number' && Number.isFinite(z);
      view.setFloat32(i * 4, ok ? z : 0, true);
      bytes[n * 4 + i] = ok ? 1 : 0;
    }
    return sha256Hex(bytes);
  }

  function rejectUnsupportedManifest(manifest) {
    if (!manifest || typeof manifest !== 'object') throw new Error('Verified terrain manifest required');
    if (manifest.format !== 'hiveterra-tileset-v1' && manifest.format !== 'hiveterra-region-v1') {
      throw new Error('Unsupported terrain manifest format: ' + manifest.format);
    }
    if (manifest.units !== 'm') throw new Error('Terrain manifest units must be m');
    if (manifest.verticalDatum !== VERTICAL_DATUM) {
      throw new Error('Incompatible vertical datum: expected ' + VERTICAL_DATUM + ' (IGLD85), got ' + manifest.verticalDatum);
    }
    if (manifest.horizontalCRS !== HORIZONTAL_CRS) {
      throw new Error('Incompatible horizontal CRS: expected ' + HORIZONTAL_CRS + ', got ' + manifest.horizontalCRS);
    }
    if (manifest.waterbody !== WATERBODY) throw new Error('Unsupported waterbody: ' + manifest.waterbody);
    if (manifest.baselineLevel !== BASELINE_LEVEL) throw new Error('Unsupported baseline level: ' + manifest.baselineLevel);
    if (!Array.isArray(manifest.tiles) || manifest.tiles.length === 0) throw new Error('Manifest has no available tiles');
  }

  function findTile(manifest, tileId) {
    rejectUnsupportedManifest(manifest);
    var tile = null;
    for (var i = 0; i < manifest.tiles.length; i++) if (manifest.tiles[i].id === tileId) tile = manifest.tiles[i];
    if (!tile) throw new Error('Tile not available in verified manifest: ' + tileId);
    var simInfo = tile.simulation || tile;
    if (manifest.format === 'hiveterra-tileset-v1') {
      if (!tile.simulation || tile.simulation.lod !== 0 || tile.simulation.cellSize !== CELL_SIZE) {
        throw new Error('Tile simulation descriptor must be LOD 0 at 20 m: ' + tileId);
      }
    } else if (tile.cellSize !== CELL_SIZE) {
      throw new Error('Tile cellSize must be 20 m: ' + tileId);
    }
    if (!nonempty(simInfo.file) || !Number.isInteger(simInfo.bytes) || !/^[a-f0-9]{64}$/.test(simInfo.sha256 || '')) {
      throw new Error('Tile is missing verified simulation file bytes/SHA-256: ' + tileId);
    }
    return { tile: tile, sim: simInfo };
  }

  function adaptTerrainTile(rawText, manifest, tileId, options) {
    if (typeof rawText !== 'string' || rawText.length === 0) throw new Error('Raw terrain JSON text required for checksum verification');
    var found = findTile(manifest, tileId);
    var tile = found.tile, simInfo = found.sim;
    var opts = options || {};
    var actualBytes = utf8Bytes(rawText).length;
    var actualFileSha = sha256Hex(rawText);
    if (actualBytes !== simInfo.bytes) throw new Error('Terrain file byte length mismatch: expected ' + simInfo.bytes + ', got ' + actualBytes);
    if (actualFileSha !== simInfo.sha256) throw new Error('Terrain file SHA-256 mismatch: expected ' + simInfo.sha256 + ', got ' + actualFileSha);
    var raw;
    try { raw = JSON.parse(rawText); } catch (err) { throw new Error('Invalid terrain JSON: ' + (err.message || err)); }
    if (!raw || typeof raw !== 'object') throw new Error('Terrain JSON must be an object');
    if (raw.format !== GRID_FORMAT) throw new Error('Unsupported survey grid format: expected ' + GRID_FORMAT);
    if (raw.kind !== 'measured') throw new Error('Measured survey grid required (kind=measured)');
    if (raw.units !== 'm') throw new Error('Survey units must be m');
    if (raw.verticalDatum !== VERTICAL_DATUM) throw new Error('Incompatible vertical datum in grid: expected ' + VERTICAL_DATUM + ', got ' + raw.verticalDatum);
    if (raw.horizontalCRS !== HORIZONTAL_CRS) throw new Error('Incompatible horizontal CRS in grid: expected ' + HORIZONTAL_CRS + ', got ' + raw.horizontalCRS);
    if (raw.waterbody !== WATERBODY) throw new Error('Unsupported waterbody in grid: ' + raw.waterbody);
    if (raw.baselineLevel !== BASELINE_LEVEL) throw new Error('Unsupported baseline level in grid: ' + raw.baselineLevel);
    if (raw.baselineKind !== 'chart low-water datum (not observed water level)') throw new Error('Grid baseline kind must state chart low-water datum (not observed water level)');
    if (!isHttps(raw.baselineSource)) throw new Error('Grid baseline source must be HTTPS');
    if (!Number.isInteger(raw.cols) || !Number.isInteger(raw.rows) || raw.cols < 2 || raw.rows < 2 || raw.cols * raw.rows > MAX_CELLS) {
      throw new Error('Survey grid dimensions are invalid or exceed bounded cell limit');
    }
    if (raw.cellSize !== CELL_SIZE) throw new Error('Survey cellSize must be actual 20 m resolution');
    if (!Array.isArray(raw.origin) || raw.origin.length !== 2 || !raw.origin.every(Number.isFinite)) throw new Error('Survey origin [easting, northing] required');
    var n = raw.cols * raw.rows;
    if (!Array.isArray(raw.elevation) || !Array.isArray(raw.cellType) || raw.elevation.length !== n || raw.cellType.length !== n) {
      throw new Error('Survey elevation/cellType arrays must have cols * rows entries');
    }
    if (raw.cols !== tile.cols || raw.rows !== tile.rows || raw.cellSize !== tile.cellSize ||
        (tile.origin !== undefined && JSON.stringify(raw.origin) !== JSON.stringify(tile.origin))) {
      throw new Error('Grid alignment mismatch between survey grid and manifest tile');
    }
    var derivedBounds = [raw.origin[0], raw.origin[1] - raw.rows * raw.cellSize, raw.origin[0] + raw.cols * raw.cellSize, raw.origin[1]];
    var tileBounds = tile.bounds || (manifest.format === 'hiveterra-region-v1' ? tile.bounds : null);
    if (!Array.isArray(tileBounds) || tileBounds.length !== 4 || JSON.stringify(derivedBounds) !== JSON.stringify(tileBounds)) {
      throw new Error('Grid bounds/origin alignment mismatch with manifest tile bounds');
    }
    var prov = raw.provenance;
    if (!prov || !nonempty(prov.product) || !nonempty(prov.attribution) || !isHttps(prov.metadataURL) || !isHttps(prov.sourceURL) ||
        !nonempty(prov.surveyDate) || !nonempty(prov.accessDate) || !nonempty(prov.sourceResolution) || !nonempty(prov.sourceCRS) ||
        prov.sourceVerticalDatum !== VERTICAL_DATUM || !nonempty(prov.transform) || !nonempty(prov.reservoirSelection) ||
        !/^[a-f0-9]{64}$/.test(prov.subsetSha256 || '')) {
      throw new Error('Complete survey provenance is required');
    }
    var activeCount = 0, reservoirCount = 0, noDataCount = 0;
    var activeMask = new Uint8Array(n);
    var reservoirMask = new Uint8Array(n);
    var noDataMask = new Uint8Array(n);
    var bedLocal = new Float64Array(n);
    var bedIgld = new Array(n);
    var cols = raw.cols, rows = raw.rows;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var srcIdx = r * cols + c;
        var coreIdx = (rows - 1 - r) * cols + c;
        var ct = raw.cellType[srcIdx];
        var z = raw.elevation[srcIdx];
        if (ct === 0) {
          if (z !== null) throw new Error('No-data cell must have null elevation, never zero/fabricated bed (cell ' + srcIdx + ')');
          noDataMask[coreIdx] = 1;
          noDataCount++;
          bedLocal[coreIdx] = 0;
          bedIgld[coreIdx] = null;
        } else if (ct === 1) {
          if (typeof z !== 'number' || !Number.isFinite(z)) throw new Error('Simulated terrain cell requires finite bed elevation (cell ' + srcIdx + ')');
          activeMask[coreIdx] = 1;
          activeCount++;
          bedLocal[coreIdx] = z - BASELINE_LEVEL;
          bedIgld[coreIdx] = z;
        } else if (ct === 2) {
          if (typeof z !== 'number' || !Number.isFinite(z) || z >= BASELINE_LEVEL) throw new Error('Prescribed reservoir bed must be finite and below 176 m baseline (cell ' + srcIdx + ')');
          reservoirMask[coreIdx] = 1;
          reservoirCount++;
          bedLocal[coreIdx] = z - BASELINE_LEVEL;
          bedIgld[coreIdx] = z;
        } else {
          throw new Error('Invalid cellType at cell ' + srcIdx + ': ' + ct);
        }
      }
    }
    if (activeCount === 0) throw new Error('Survey grid has no active simulated terrain cells');
    if (reservoirCount === 0) throw new Error('Survey grid requires at least one prescribed reservoir cell');
    var subsetSha = computeSubsetSha256(raw);
    if (subsetSha !== tile.subsetSha256) throw new Error('Survey subsetSha256 mismatch: expected ' + tile.subsetSha256 + ', got ' + subsetSha);
    if (prov.subsetSha256 !== subsetSha) throw new Error('Grid provenance subsetSha256 mismatch: expected ' + prov.subsetSha256 + ', got ' + subsetSha);
    if (tile.validCount !== undefined && tile.validCount !== activeCount + reservoirCount) throw new Error('Manifest validCount mismatch');
    if (tile.reservoirCount !== undefined && tile.reservoirCount !== reservoirCount) throw new Error('Manifest reservoirCount mismatch');
    if (tile.noDataCount !== undefined && tile.noDataCount !== noDataCount) throw new Error('Manifest noDataCount mismatch');
    var sumValid = activeCount + reservoirCount;
    return {
      format: raw.format,
      kind: raw.kind,
      name: raw.name || tile.name,
      manifestFormat: manifest.format,
      manifestId: manifest.id,
      tileId: tileId,
      tileName: tile.name || raw.name,
      waterbody: raw.waterbody,
      units: raw.units,
      horizontalCRS: raw.horizontalCRS,
      verticalDatum: raw.verticalDatum,
      baselineLevel: raw.baselineLevel,
      baselineKind: raw.baselineKind,
      baselineSource: raw.baselineSource,
      cols: cols, rows: rows, nx: cols, ny: rows, dx: raw.cellSize, dy: raw.cellSize,
      origin: raw.origin.slice(),
      bounds: derivedBounds,
      cellSize: raw.cellSize,
      counts: { totalCells: n, activeCells: activeCount, reservoirCells: reservoirCount, noDataCells: noDataCount, validCells: sumValid },
      coverage: { cellSizeMeters: raw.cellSize, widthMeters: cols * raw.cellSize, heightMeters: rows * raw.cellSize, bounds: derivedBounds },
      provenance: JSON.parse(JSON.stringify(prov)),
      tileMetadata: JSON.parse(JSON.stringify(tile)),
      checksums: {
        fileSha256: actualFileSha,
        fileBytes: actualBytes,
        subsetSha256: subsetSha,
        manifestFileSha256: simInfo.sha256,
        manifestSubsetSha256: tile.subsetSha256,
        verified: true
      },
      vertical: {
        surveyVerticalDatum: raw.verticalDatum,
        localReferenceIgld85: BASELINE_LEVEL,
        mapping: LOCAL_MAPPING,
        localToIgld85: function (z) { return finite(z, 'local elevation') + BASELINE_LEVEL; },
        igld85ToLocal: function (z) { return finite(z, 'IGLD85 elevation') - BASELINE_LEVEL; }
      },
      layout: {
        coreRowOrder: 'south-to-north',
        surveyRowOrder: 'north-to-south',
        mapping: 'core (i,j) -> survey (col=i, row=rows-1-j); +x east, +y north',
        mappingToIgld85: LOCAL_MAPPING
      },
      bedLocal: bedLocal,
      bedLocalIgld85: bedIgld,
      activeMask: activeMask,
      reservoirMask: reservoirMask,
      noDataMask: noDataMask,
      limitations: LIMITATIONS.slice()
    };
  }

  function validateLevelsAndRate(options) {
    var opts = options || {};
    var reference = opts.referenceLevelIgld85 === undefined ? BASELINE_LEVEL : finite(opts.referenceLevelIgld85, 'referenceLevelIgld85');
    var target = opts.targetLevelIgld85 === undefined ? reference : finite(opts.targetLevelIgld85, 'targetLevelIgld85');
    var rate = opts.riseRateMHour === undefined ? 0 : finite(opts.riseRateMHour, 'riseRateMHour');
    if (reference < LEVEL_MIN_IGLD85 || reference > LEVEL_MAX_IGLD85) throw new Error('referenceLevelIgld85 must be within [' + LEVEL_MIN_IGLD85 + ', ' + LEVEL_MAX_IGLD85 + '] m IGLD85');
    if (target < LEVEL_MIN_IGLD85 || target > LEVEL_MAX_IGLD85) throw new Error('targetLevelIgld85 must be within [' + LEVEL_MIN_IGLD85 + ', ' + LEVEL_MAX_IGLD85 + '] m IGLD85');
    if (rate < 0 || rate > MAX_RISE_RATE_MHOUR) throw new Error('riseRateMHour must be within [0, ' + MAX_RISE_RATE_MHOUR + ']');
    if (Math.abs(target - reference) > 1e-12 && !(rate > 0)) throw new Error('Positive rise/fall rate is required when target differs from reference');
    var mode = opts.boundaryMode || 'reservoir';
    if (mode !== 'reservoir' && mode !== 'closed') throw new Error('boundaryMode must be reservoir or closed');
    return { reference: reference, target: target, rate: rate, mode: mode };
  }

  function buildInitialWater(adapted, referenceLevelIgld85, options) {
    var opts = options || {};
    var n = adapted.cols * adapted.rows;
    var etaLocal = referenceLevelIgld85 - BASELINE_LEVEL;
    var h = new Float64Array(n);
    var visited = new Uint8Array(n);
    var queue = new Int32Array(n);
    var head = 0, tail = 0;
    var eps = 1e-9;
    function canWet(idx) {
      return adapted.activeMask[idx] === 1 && adapted.bedLocal[idx] < etaLocal - eps;
    }
    // Seed active cells connected to a wet prescribed reservoir cell.
    for (var r = 0; r < adapted.rows; r++) {
      for (var c = 0; c < adapted.cols; c++) {
        var idx = r * adapted.cols + c;
        if (adapted.reservoirMask[idx] !== 1) continue;
        if (adapted.bedLocal[idx] >= etaLocal - eps) continue;
        var neighbors = [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]];
        for (var k = 0; k < neighbors.length; k++) {
          var ni = neighbors[k][0], nj = neighbors[k][1];
          if (ni < 0 || nj < 0 || ni >= adapted.cols || nj >= adapted.rows) continue;
          var nIdx = nj * adapted.cols + ni;
          if (!visited[nIdx] && canWet(nIdx)) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }
    while (head < tail) {
      var cur = queue[head++];
      var cc = cur % adapted.cols, cr = Math.floor(cur / adapted.cols);
      h[cur] = etaLocal - adapted.bedLocal[cur];
      var adj = [[cc - 1, cr], [cc + 1, cr], [cc, cr - 1], [cc, cr + 1]];
      for (var a = 0; a < 4; a++) {
        var ac = adj[a][0], ar = adj[a][1];
        if (ac < 0 || ar < 0 || ac >= adapted.cols || ar >= adapted.rows) continue;
        var aidx = ar * adapted.cols + ac;
        if (!visited[aidx] && canWet(aidx)) {
          visited[aidx] = 1;
          queue[tail++] = aidx;
        }
      }
    }
    var wetCells = 0, volume = 0;
    var area = adapted.dx * adapted.dy;
    for (var i = 0; i < n; i++) if (h[i] > 0) { wetCells++; volume += h[i] * area; }
    if (!opts.allowDry && wetCells === 0) throw new Error('Reference water level produced no connected wet valid cells (check datum/level/reservoir)');
    return { h: h, wetCells: wetCells, volume: volume, visited: visited };
  }

  function makeReservoirLevelFunction(adapted, cfg) {
    var refLocal = cfg.reference - BASELINE_LEVEL;
    var targetLocal = cfg.target - BASELINE_LEVEL;
    var delta = targetLocal - refLocal;
    var ratePerSec = cfg.rate / 3600;
    if (Math.abs(delta) < 1e-14) return function () { return refLocal; };
    if (delta > 0) {
      return function (time) {
        var t = Number.isFinite(time) && time > 0 ? time : 0;
        return Math.min(targetLocal, refLocal + ratePerSec * t);
      };
    }
    return function (time) {
      var t = Number.isFinite(time) && time > 0 ? time : 0;
      return Math.max(targetLocal, refLocal - ratePerSec * t);
    };
  }

  function buildHydroInput(adapted, options) {
    if (!adapted || !adapted.activeMask || !adapted.reservoirMask) throw new Error('Adapted survey required');
    var opts = options || {};
    var cfg = validateLevelsAndRate(opts);
    var initial = buildInitialWater(adapted, cfg.reference, { allowDry: Boolean(opts.allowDry) });
    var n = adapted.cols * adapted.rows;
    var reservoirMask = new Uint8Array(n);
    if (cfg.mode === 'reservoir') reservoirMask.set(adapted.reservoirMask);
    var input = {
      nx: adapted.cols, ny: adapted.rows, dx: adapted.dx, dy: adapted.dy, g: opts.g === undefined ? 9.81 : opts.g,
      b: adapted.bedLocal, h: initial.h, hu: new Float64Array(n), hv: new Float64Array(n),
      activeMask: adapted.activeMask, reservoirMask: reservoirMask,
      reservoirLevel: cfg.mode === 'reservoir' ? makeReservoirLevelFunction(adapted, cfg) : undefined,
      cfl: opts.cfl, dryTolerance: opts.dryTolerance, wetTolerance: opts.wetTolerance,
      maxSubsteps: opts.maxSubsteps, dtMin: opts.dtMin, dtMax: opts.dtMax, manning: opts.manning
    };
    return {
      input: input,
      metadata: {
        referenceLevelIgld85: cfg.reference,
        localReferenceIgld85: cfg.reference - BASELINE_LEVEL,
        targetLevelIgld85: cfg.target,
        riseRateMHour: cfg.rate,
        boundaryMode: cfg.mode,
        initialVolume: initial.volume,
        initialWetCells: initial.wetCells,
        reservoirLevelFunction: input.reservoirLevel || null,
        reachTargetSimSeconds: Math.abs(cfg.target - cfg.reference) > 1e-12 ? Math.abs(cfg.target - cfg.reference) / (cfg.rate / 3600) : 0
      }
    };
  }

  function createMeasuredSimulation(adapted, HydroCore, options) {
    if (!HydroCore || typeof HydroCore.createSimulation !== 'function') throw new Error('HydroCore module with createSimulation() required');
    var built = buildHydroInput(adapted, options);
    var sim = HydroCore.createSimulation(built.input);
    var cfg = validateLevelsAndRate(options);
    var meta = built.metadata;
    return {
      sim: sim,
      input: built.input,
      metadata: meta,
      boundaryMode: cfg.mode,
      referenceLevelIgld85: cfg.reference,
      targetLevelIgld85: cfg.target,
      riseRateMHour: cfg.rate
    };
  }

  function currentReservoirLevelIgld85(sim) {
    var d = sim.diagnostics();
    if (d.reservoirLevel === null || d.reservoirLevel === undefined) return null;
    return d.reservoirLevel + BASELINE_LEVEL;
  }

  function diagnose(adapted, sim, options) {
    if (!adapted || !sim) throw new Error('Adapted survey and simulation required');
    var d = sim.diagnostics();
    var opts = options || {};
    var flags = [];
    if (d.unstable) flags.push({ code: 'UNSTABLE', severity: 'error', message: d.instability || d.stopReason || 'Numerical instability stop' });
    if (d.stopReason && !d.unstable) flags.push({ code: 'STOPPED', severity: 'warning', message: d.stopReason });
    if (d.roundoffClipped > 0) flags.push({ code: 'ROUNDOFF_CLIPPED', severity: 'warning', message: d.roundoffClipped + ' tiny negative depths zeroed at roundoff scale; inspect before trusting results.' });
    if (d.maxCflObserved > d.cflLimit + 1e-9) flags.push({ code: 'CFL_EXCEEDED', severity: 'error', message: 'Observed CFL exceeds configured limit.' });
    if (d.maxSubstepsHit > 0 || d.clampedCalls > 0) flags.push({ code: 'BOUNDED_SUBSTEP_CLAMP', severity: 'warning', message: 'Requested step hit the bounded maxSubsteps limit; integrated time was clamped honestly.' });
    var residualTol = Math.max(1e-7, Math.max(1, Math.abs(d.initialVolume)) * 1e-8);
    if (Math.abs(d.residual) > residualTol) flags.push({ code: 'MASS_LEDGER', severity: 'error', message: 'Volume ledger residual exceeds tolerance: ' + d.residual + ' m³' });
    var frontCells = 0;
    var cols = adapted.cols, rows = adapted.rows;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var idx = r * cols + c;
        if (adapted.activeMask[idx] !== 1 || sim.h[idx] <= sim.wetTolerance) continue;
        var adj = [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]];
        for (var k = 0; k < 4; k++) {
          var ac = adj[k][0], ar = adj[k][1];
          if (ac < 0 || ar < 0 || ac >= cols || ar >= rows) continue;
          var aidx = ar * cols + ac;
          if (adapted.activeMask[aidx] === 1 && sim.h[aidx] <= sim.wetTolerance) {
            frontCells++;
            break;
          }
        }
      }
    }
    if (frontCells > 0) {
      flags.push({ code: 'UNDER_RESOLVED_WET_DRY_FRONT', severity: 'info', message: frontCells + ' wet cells touch active dry cells at one-cell (20 m) resolution; sub-cell shoreline and wetting/drying are not resolved.' });
    }
    if (opts.boundaryMode === 'closed') {
      flags.push({ code: 'CLOSED_DOMAIN_REFERENCE', severity: 'info', message: 'Closed-domain reference mode: reservoir exchange disabled, boundary ledger must remain zero.' });
    } else {
      flags.push({ code: 'CLOSED_LAND_WALLS', severity: 'info', message: 'Landward edges and no-data borders are closed walls; offshore reservoir cells are a simplified prescribed-level boundary.' });
    }
    return { diagnostics: d, flags: flags, wetDryFrontCells: frontCells, noDataBlocked: adapted.counts.noDataCells };
  }

  function buildSnapshot(adapted, sim, options) {
    if (!adapted || !sim) throw new Error('Adapted survey and simulation required');
    var opts = options || {};
    var cols = adapted.cols, rows = adapted.rows, n = cols * rows;
    var bedIgld = new Array(n), bedLocal = new Array(n), depth = new Array(n), surface = new Array(n);
    var u = new Array(n), v = new Array(n);
    var validMask = new Uint8Array(n), wetMask = new Uint8Array(n), noDataMask = new Uint8Array(n);
    var reservoirMask = new Uint8Array(n), activeMask = new Uint8Array(n);
    var reservoirLevelLocal = sim.diagnostics().reservoirLevel;
    var wetTol = sim.wetTolerance;
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var idx = r * cols + c;
        var isNoData = adapted.noDataMask[idx] === 1;
        var isRes = adapted.reservoirMask[idx] === 1;
        var isActive = adapted.activeMask[idx] === 1;
        noDataMask[idx] = isNoData ? 1 : 0;
        reservoirMask[idx] = isRes ? 1 : 0;
        activeMask[idx] = isActive ? 1 : 0;
        validMask[idx] = isNoData ? 0 : 1;
        bedLocal[idx] = isNoData ? null : adapted.bedLocal[idx];
        bedIgld[idx] = isNoData ? null : adapted.bedLocalIgld85 ? adapted.bedLocalIgld85[idx] : adapted.bedLocal[idx] + BASELINE_LEVEL;
        if (isNoData) {
          depth[idx] = null; surface[idx] = null; u[idx] = null; v[idx] = null; wetMask[idx] = 0;
        } else if (isRes) {
          var resLevel = reservoirLevelLocal === null || reservoirLevelLocal === undefined ? BASELINE_LEVEL - BASELINE_LEVEL : reservoirLevelLocal;
          depth[idx] = Math.max(0, resLevel - adapted.bedLocal[idx]);
          surface[idx] = bedIgld[idx] + depth[idx];
          u[idx] = 0; v[idx] = 0; wetMask[idx] = 0;
        } else if (isActive) {
          var h = sim.h[idx];
          depth[idx] = h;
          surface[idx] = bedIgld[idx] + h;
          if (h > wetTol) {
            u[idx] = sim.hu[idx] / h;
            v[idx] = sim.hv[idx] / h;
            wetMask[idx] = 1;
          } else {
            u[idx] = 0; v[idx] = 0; wetMask[idx] = 0;
          }
        } else {
          depth[idx] = 0; surface[idx] = null; u[idx] = 0; v[idx] = 0; wetMask[idx] = 0;
        }
      }
    }
    var diag = sim.diagnostics();
    return {
      format: SNAPSHOT_FORMAT,
      elapsedSimSeconds: diag.elapsed,
      grid: {
        cols: cols, rows: rows, dx: adapted.dx, dy: adapted.dy,
        originSurveyNW: adapted.origin.slice(),
        bounds: adapted.bounds.slice(),
        coreRowOrder: 'south-to-north',
        surveyRowOrder: 'north-to-south',
        mapping: adapted.layout.mapping
      },
      vertical: {
        surveyVerticalDatum: adapted.verticalDatum,
        localReferenceIgld85: adapted.vertical.localReferenceIgld85,
        mapping: adapted.vertical.mapping
      },
      provenance: JSON.parse(JSON.stringify(adapted.provenance)),
      source: {
        manifestFormat: adapted.manifestFormat,
        manifestId: adapted.manifestId,
        tileId: adapted.tileId,
        tileName: adapted.tileName,
        fileSha256: adapted.checksums.fileSha256,
        fileBytes: adapted.checksums.fileBytes,
        subsetSha256: adapted.checksums.subsetSha256,
        checksumsVerified: true
      },
      coverage: {
        totalCells: adapted.counts.totalCells,
        activeCells: adapted.counts.activeCells,
        reservoirCells: adapted.counts.reservoirCells,
        noDataCells: adapted.counts.noDataCells,
        cellSizeMeters: adapted.cellSize,
        widthMeters: adapted.coverage.widthMeters,
        heightMeters: adapted.coverage.heightMeters,
        bounds: adapted.bounds.slice()
      },
      boundary: {
        mode: opts.boundaryMode || (adaptSimBoundaryMode(sim) || 'reservoir'),
        referenceLevelIgld85: opts.referenceLevelIgld85 === undefined ? null : opts.referenceLevelIgld85,
        targetLevelIgld85: opts.targetLevelIgld85 === undefined ? null : opts.targetLevelIgld85,
        reservoirLevelIgld85: reservoirLevelLocal === null || reservoirLevelLocal === undefined ? null : reservoirLevelLocal + BASELINE_LEVEL,
        boundaryIn: diag.boundaryIn,
        boundaryOut: diag.boundaryOut
      },
      ledger: sim.ledger(),
      diagnostics: diag,
      flags: diagnose(adapted, sim, opts).flags,
      limitations: adapted.limitations.slice(),
      states: {
        bedIgld85: bedIgld,
        bedLocal: bedLocal,
        depthMeters: depth,
        surfaceElevationIgld85: surface,
        velocityEastU: u,
        velocityNorthV: v,
        validMask: validMask,
        activeMask: activeMask,
        wetMask: wetMask,
        noDataMask: noDataMask,
        reservoirMask: reservoirMask
      }
    };
  }

  function adaptSimBoundaryMode(sim) {
    if (!sim || !sim.reservoirMask) return null;
    var any = false;
    for (var i = 0; i < sim.reservoirMask.length; i++) if (sim.reservoirMask[i]) { any = true; break; }
    return any ? 'reservoir' : 'closed';
  }

  return {
    GRID_FORMAT: GRID_FORMAT,
    VERTICAL_DATUM: VERTICAL_DATUM,
    HORIZONTAL_CRS: HORIZONTAL_CRS,
    BASELINE_LEVEL: BASELINE_LEVEL,
    CELL_SIZE: CELL_SIZE,
    WATERBODY: WATERBODY,
    SNAPSHOT_FORMAT: SNAPSHOT_FORMAT,
    LOCAL_MAPPING: LOCAL_MAPPING,
    LEVEL_MIN_IGLD85: LEVEL_MIN_IGLD85,
    LEVEL_MAX_IGLD85: LEVEL_MAX_IGLD85,
    MAX_RISE_RATE_MHOUR: MAX_RISE_RATE_MHOUR,
    LIMITATIONS: LIMITATIONS,
    sha256Hex: sha256Hex,
    computeSubsetSha256: computeSubsetSha256,
    adaptTerrainTile: adaptTerrainTile,
    buildHydroInput: buildHydroInput,
    createMeasuredSimulation: createMeasuredSimulation,
    makeReservoirLevelFunction: makeReservoirLevelFunction,
    currentReservoirLevelIgld85: currentReservoirLevelIgld85,
    diagnose: diagnose,
    buildSnapshot: buildSnapshot
  };
}));
