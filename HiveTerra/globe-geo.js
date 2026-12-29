/* Geodesy, registered regional bounds, progressive visible-LOD streaming,
 * local-origin precision helpers and deterministic globe<->survey handoff.
 * Pure ES5 UMD module; zero external dependencies. */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraGlobeGeo = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  var DEG = Math.PI / 180;
  var RAD = 180 / Math.PI;
  // GRS80 / WGS84 ellipsoid constants (EPSG:6345 NAD83(2011) uses GRS80; difference vs WGS84 < 0.1 mm).
  var A = 6378137.0;
  var F = 1.0 / 298.257222101;
  var E2 = 2 * F - F * F;
  var N = F / (2.0 - F);
  var K0 = 0.9996;
  var A_MERID = (A / (1.0 + N)) * (1.0 + N * N / 4.0 + Math.pow(N, 4) / 64.0);
  var EARTH_MEAN_RADIUS_KM = 6371.0088;

  // 4th-order Kruger series coefficients (sub-millimetre accuracy across UTM zones).
  var ALPHA = [
    0,
    N / 2 - 2 * N * N / 3 + 5 * Math.pow(N, 3) / 16 + 41 * Math.pow(N, 4) / 180,
    13 * N * N / 48 - 3 * Math.pow(N, 3) / 5 + 557 * Math.pow(N, 4) / 1440,
    61 * Math.pow(N, 3) / 240 - 103 * Math.pow(N, 4) / 140,
    49561 * Math.pow(N, 4) / 161280
  ];
  var BETA = [
    0,
    N / 2 - 2 * N * N / 3 + 37 * Math.pow(N, 3) / 96 - Math.pow(N, 4) / 360,
    N * N / 48 + Math.pow(N, 3) / 15 - 437 * Math.pow(N, 4) / 1440,
    17 * Math.pow(N, 3) / 480 - 37 * Math.pow(N, 4) / 840,
    4397 * Math.pow(N, 4) / 161280
  ];
  var DELTA = [
    0,
    2 * N - 2 * N * N / 3 - 2 * Math.pow(N, 3) + 116 * Math.pow(N, 4) / 45,
    7 * N * N / 3 - 8 * Math.pow(N, 3) / 5 - 227 * Math.pow(N, 4) / 45,
    56 * Math.pow(N, 3) / 15 - 136 * Math.pow(N, 4) / 35,
    4279 * Math.pow(N, 4) / 630
  ];

  function clamp(x, lo, hi) {
    return Math.max(lo, Math.min(hi, x));
  }

  function wrapLon(lon) {
    return ((lon + 180) % 360 + 360) % 360 - 180;
  }

  function sinh(x) {
    return (Math.exp(x) - Math.exp(-x)) * 0.5;
  }

  function cosh(x) {
    return (Math.exp(x) + Math.exp(-x)) * 0.5;
  }

  function atanh(x) {
    return 0.5 * Math.log((1 + x) / (1 - x));
  }

  function asinh(x) {
    return Math.log(x + Math.sqrt(x * x + 1));
  }

  function utmZoneForLon(lon) {
    var w = wrapLon(lon);
    return clamp(Math.floor((w + 180) / 6) + 1, 1, 60);
  }

  /**
   * Forward Transverse Mercator (WGS84/GRS80 lat, lon -> UTM easting, northing).
   */
  function latLonToUTM(lat, lon, zoneOverride) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      throw new Error('Invalid geographic coordinates.');
    }
    var phi = clamp(lat, -80, 84) * DEG;
    var wlon = wrapLon(lon);
    var zone = Number.isInteger(zoneOverride) ? zoneOverride : utmZoneForLon(wlon);
    var lon0 = ((zone - 1) * 6 - 180 + 3) * DEG;
    var dLon = wrapLon(wlon - lon0 * RAD) * DEG;

    var e = Math.sqrt(E2);
    var t = sinh(atanh(Math.sin(phi)) - (2 * Math.sqrt(N) / (1 + N)) * atanh((2 * Math.sqrt(N) / (1 + N)) * Math.sin(phi)));
    var xiP = Math.atan2(t, Math.cos(dLon));
    var etaP = atanh(Math.sin(dLon) / Math.sqrt(1 + t * t));

    var xi = xiP;
    var eta = etaP;
    for (var j = 1; j <= 4; j++) {
      xi += ALPHA[j] * Math.sin(2 * j * xiP) * cosh(2 * j * etaP);
      eta += ALPHA[j] * Math.cos(2 * j * xiP) * sinh(2 * j * etaP);
    }

    var easting = 500000.0 + K0 * A_MERID * eta;
    var northing = (lat < 0 ? 10000000.0 : 0.0) + K0 * A_MERID * xi;
    return {
      easting: easting,
      northing: northing,
      zone: zone,
      hemisphere: lat < 0 ? 'S' : 'N',
      epsgHint: zone === 16 && lat >= 0 ? 'EPSG:6345' : ('UTM ' + zone + (lat < 0 ? 'S' : 'N'))
    };
  }

  /**
   * Inverse Transverse Mercator (UTM easting, northing -> WGS84/GRS80 lat, lon).
   */
  function utmToLatLon(easting, northing, zone, northern) {
    if (!Number.isFinite(easting) || !Number.isFinite(northing) || !Number.isInteger(zone) || zone < 1 || zone > 60) {
      throw new Error('Invalid UTM coordinates or zone.');
    }
    var isNorth = northern !== false;
    var nAdj = isNorth ? northing : (northing - 10000000.0);
    var xi = nAdj / (K0 * A_MERID);
    var eta = (easting - 500000.0) / (K0 * A_MERID);

    var xiP = xi;
    var etaP = eta;
    for (var j = 1; j <= 4; j++) {
      xiP -= BETA[j] * Math.sin(2 * j * xi) * cosh(2 * j * eta);
      etaP -= BETA[j] * Math.cos(2 * j * xi) * sinh(2 * j * eta);
    }

    var chi = Math.asin(clamp(Math.sin(xiP) / cosh(etaP), -1, 1));
    var phi = chi;
    for (var k = 1; k <= 4; k++) {
      phi += DELTA[k] * Math.sin(2 * k * chi);
    }
    var lon0 = ((zone - 1) * 6 - 180 + 3) * DEG;
    var lon = lon0 + Math.atan2(sinh(etaP), Math.cos(xiP));
    return {
      lat: phi * RAD,
      lon: wrapLon(lon * RAD)
    };
  }

  /**
   * Double-precision WGS84/GRS80 geodetic (lat, lon, heightM) -> ECEF metres.
   * Height is ellipsoidal metres (used strictly for horizontal/orbit geometry,
   * never mixing IGLD85 with GEBCO MSL vertical datums).
   */
  function latLonToECEF(lat, lon, heightM) {
    var h = Number.isFinite(heightM) ? heightM : 0;
    var phi = lat * DEG;
    var lam = lon * DEG;
    var sinP = Math.sin(phi);
    var cosP = Math.cos(phi);
    var v = A / Math.sqrt(1.0 - E2 * sinP * sinP);
    return [
      (v + h) * cosP * Math.cos(lam),
      (v + h) * cosP * Math.sin(lam),
      (v * (1.0 - E2) + h) * sinP
    ];
  }

  /**
   * Local floating-origin ENU metres relative to an anchor (anchorLat, anchorLon).
   * Eliminates float32 precision loss (~0.5 m at 6.37e6 m ECEF -> <0.1 mm locally).
   */
  function localOriginOffset(lat, lon, anchorLat, anchorLon) {
    var p = latLonToECEF(lat, lon, 0);
    var o = latLonToECEF(anchorLat, anchorLon, 0);
    var dx = p[0] - o[0];
    var dy = p[1] - o[1];
    var dz = p[2] - o[2];
    var phi = anchorLat * DEG;
    var lam = anchorLon * DEG;
    var sinP = Math.sin(phi), cosP = Math.cos(phi);
    var sinL = Math.sin(lam), cosL = Math.cos(lam);
    return {
      east: -sinL * dx + cosL * dy,
      north: -sinP * cosL * dx - sinP * sinL * dy + cosP * dz,
      up: cosP * cosL * dx + cosP * sinL * dy + sinP * dz
    };
  }

  function distanceKm(lat1, lon1, lat2, lon2) {
    var dLat = (lat2 - lat1) * DEG;
    var dLon = wrapLon(lon2 - lon1) * DEG;
    var a1 = Math.sin(dLat * 0.5);
    var a2 = Math.sin(dLon * 0.5);
    var h = a1 * a1 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * a2 * a2;
    return 2 * EARTH_MEAN_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Build verified regional coverage registry (extensible after Mission 007).
  function buildIllinoisBeachRegion() {
    var bounds = { west: 433400.0, south: 4697400.0, east: 434600.0, north: 4698400.0 };
    var sw = utmToLatLon(bounds.west, bounds.south, 16, true);
    var se = utmToLatLon(bounds.east, bounds.south, 16, true);
    var ne = utmToLatLon(bounds.east, bounds.north, 16, true);
    var nw = utmToLatLon(bounds.west, bounds.north, 16, true);
    var ctr = utmToLatLon((bounds.west + bounds.east) * 0.5, (bounds.south + bounds.north) * 0.5, 16, true);
    var minLat = Math.min(sw.lat, se.lat, ne.lat, nw.lat);
    var maxLat = Math.max(sw.lat, se.lat, ne.lat, nw.lat);
    var minLon = Math.min(sw.lon, se.lon, ne.lon, nw.lon);
    var maxLon = Math.max(sw.lon, se.lon, ne.lon, nw.lon);
    return {
      id: 'lake',
      name: 'Illinois Beach — Lake Michigan',
      shortName: 'Illinois Beach',
      status: 'available',
      resolutionMeters: 20,
      extentKm: '1.2 × 1.0 km',
      validCells: 2995,
      noDataCells: 5,
      horizontalCRS: 'EPSG:6345 (NAD83(2011) / UTM 16N)',
      verticalDatum: 'EPSG:5609 (IGLD85, 176 m chart datum)',
      globalDatumNote: 'Kept strictly separate from GEBCO WGS84 / assumed MSL.',
      utmZone: 16,
      utmBounds: bounds,
      utmCenter: [434000.0, 4697900.0],
      lat: ctr.lat,
      lon: ctr.lon,
      bboxLatLon: { minLat: minLat, maxLat: maxLat, minLon: minLon, maxLon: maxLon },
      footprintLatLon: [sw, se, ne, nw],
      links: {
        survey3d: 'landscape/',
        regional2d: 'index.html?terrain=lake'
      }
    };
  }

  var REGIONS = [buildIllinoisBeachRegion()];

  function getRegion(id) {
    for (var i = 0; i < REGIONS.length; i++) {
      if (REGIONS[i].id === id) return REGIONS[i];
    }
    return null;
  }

  function isInsideRegionBounds(region, lat, lon, padDeg) {
    if (!region || !region.bboxLatLon) return false;
    var pad = Number.isFinite(padDeg) ? Math.max(0, padDeg) : 0;
    var b = region.bboxLatLon;
    return lat >= b.minLat - pad && lat <= b.maxLat + pad &&
      lon >= b.minLon - pad && lon <= b.maxLon + pad;
  }

  function findRegionAt(lat, lon, toleranceDeg) {
    var tol = Number.isFinite(toleranceDeg) ? toleranceDeg : 0.01;
    for (var i = 0; i < REGIONS.length; i++) {
      if (isInsideRegionBounds(REGIONS[i], lat, lon, tol)) return REGIONS[i];
    }
    return null;
  }

  function nearestRegion(lat, lon) {
    var best = null;
    var bestDist = Infinity;
    for (var i = 0; i < REGIONS.length; i++) {
      var d = distanceKm(lat, lon, REGIONS[i].lat, REGIONS[i].lon);
      if (d < bestDist) {
        bestDist = d;
        best = REGIONS[i];
      }
    }
    return best ? { region: best, distanceKm: bestDist } : null;
  }

  /**
   * Compute visible latitude span for an orthographic globe viewport.
   * Used by the progressive chunk streamer so only visible bands are fetched.
   */
  function visibleLatBounds(view, width, height) {
    var w = Math.max(1, width || 640);
    var h = Math.max(1, height || 480);
    var zoom = clamp(view && Number.isFinite(view.zoom) ? view.zoom : 1, 1, 20);
    var r = Math.min(w, h) * 0.46 * zoom;
    // Maximum normalized vertical disk offset visible inside viewport.
    var maxNy = Math.min(1, (h * 0.5) / Math.max(1, r));
    // Half-angle span on unit sphere along meridian, plus small safety margin (6 deg).
    var halfSpanDeg = Math.asin(maxNy) * RAD + 6.0;
    var centerLat = clamp(view && Number.isFinite(view.lat) ? view.lat : 0, -89.9, 89.9);
    return {
      minLat: clamp(centerLat - halfSpanDeg, -90, 90),
      maxLat: clamp(centerLat + halfSpanDeg, -90, 90)
    };
  }

  /**
   * Return sorted chunk indices intersecting the visible latitude span,
   * prioritized closest to the camera center latitude first.
   */
  function visibleChunkIndices(manifest, view, width, height) {
    var bounds = visibleLatBounds(view, width, height);
    var centerLat = clamp(view && Number.isFinite(view.lat) ? view.lat : 0, -89.9, 89.9);
    var hits = [];
    for (var i = 0; i < manifest.chunks.length; i++) {
      var c = manifest.chunks[i];
      var latStart = manifest.lat0 + c.startRow * manifest.stepDegrees;
      var latEnd = latStart + (c.rows - 1) * manifest.stepDegrees;
      if (latEnd >= bounds.minLat - 0.5 && latStart <= bounds.maxLat + 0.5) {
        var mid = (latStart + latEnd) * 0.5;
        hits.push({ index: i, dist: Math.abs(mid - centerLat) });
      }
    }
    hits.sort(function(a, b) { return a.dist - b.dist; });
    return hits.map(function(h) { return h.index; });
  }

  /**
   * Describe current LOD and coverage truthfulness (never fabricates global detail).
   */
  function lodInfoForZoom(zoom, nearRegionKm) {
    var z = Number.isFinite(zoom) ? zoom : 1;
    var inCoverage = Number.isFinite(nearRegionKm) && nearRegionKm <= 25;
    if (z >= 4.5 && inCoverage) {
      return {
        tier: 'regional-handoff',
        label: 'Survey boundary · ready for 20 m 3D handoff',
        globalResolution: '0.5° GEBCO (~55 km)',
        localAvailable: true
      };
    }
    if (z >= 3.0) {
      return {
        tier: 'regional-preview',
        label: inCoverage ? 'Regional focus · 0.5° GEBCO + verified 20 m boundary' : 'Regional zoom · 0.5° GEBCO only (no local survey)',
        globalResolution: '0.5° GEBCO (~55 km)',
        localAvailable: inCoverage
      };
    }
    return {
      tier: 'global-overview',
      label: 'Global orbit · 0.5° GEBCO samples',
      globalResolution: '0.5° GEBCO (~55 km)',
      localAvailable: inCoverage
    };
  }

  /**
   * Bounded progressive chunk streamer: streams only visible GEBCO chunks,
   * enforces maxConcurrent and maxCacheBytes (LRU eviction if constrained),
   * verifies byte length and SHA-256, and tracks unloaded bands explicitly.
   */
  function createChunkStreamer(manifest, options) {
    var opts = options || {};
    var fetchChunk = opts.fetchChunk;
    var verifyHash = opts.verifyHash || function() { return Promise.resolve(); };
    var maxConcurrent = Math.max(1, opts.maxConcurrent || 2);
    var maxCacheBytes = Math.max(129600, opts.maxCacheBytes || 518400);
    var onBandLoaded = opts.onBandLoaded || function() {};
    var onError = opts.onError || function() {};

    var chunkCount = manifest.chunks.length;
    var values = new Int16Array(manifest.rows * manifest.cols);
    var loaded = new Uint8Array(chunkCount);
    var inFlight = {};
    var lruOrder = [];
    var queue = [];
    var activeCount = 0;
    var cachedBytes = 0;
    var totalDownloadedBytes = 0;

    function touchLru(idx) {
      var pos = lruOrder.indexOf(idx);
      if (pos >= 0) lruOrder.splice(pos, 1);
      lruOrder.push(idx);
    }

    function evictIfNeeded(incomingBytes, protectedIndices) {
      var protect = protectedIndices || {};
      while (cachedBytes + incomingBytes > maxCacheBytes && lruOrder.length > 0) {
        var evictPos = -1;
        for (var i = 0; i < lruOrder.length; i++) {
          if (!protect[lruOrder[i]]) {
            evictPos = i;
            break;
          }
        }
        if (evictPos < 0) break;
        var idx = lruOrder.splice(evictPos, 1)[0];
        if (loaded[idx]) {
          loaded[idx] = 0;
          cachedBytes = Math.max(0, cachedBytes - manifest.chunks[idx].bytes);
          var c = manifest.chunks[idx];
          values.fill(0, c.startRow * manifest.cols, (c.startRow + c.rows) * manifest.cols);
        }
      }
    }

    function decodeChunkIntoValues(idx, buffer) {
      var c = manifest.chunks[idx];
      if (buffer.byteLength !== c.bytes) throw new Error('Truncated globe chunk.');
      var dv = ArrayBuffer.isView(buffer)
        ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
        : new DataView(buffer);
      var offset = c.startRow * manifest.cols;
      for (var j = 0; j < dv.byteLength; j += 2) {
        var z = dv.getInt16(j, true);
        if (z < -12000 || z > 10000) throw new Error('Invalid globe elevation.');
        values[offset++] = z;
      }
    }

    var latestProtected = {};

    function pump() {
      while (activeCount < maxConcurrent && queue.length > 0) {
        var idx = queue.shift();
        if (loaded[idx] || inFlight[idx]) continue;
        (function(chunkIdx) {
          var meta = manifest.chunks[chunkIdx];
          inFlight[chunkIdx] = true;
          activeCount++;
          Promise.resolve()
            .then(function() { return fetchChunk(meta, chunkIdx); })
            .then(function(buf) {
              if (buf.byteLength !== meta.bytes) throw new Error('Truncated globe chunk.');
              return verifyHash(buf, meta.sha256).then(function() { return buf; });
            })
            .then(function(buf) {
              evictIfNeeded(meta.bytes, latestProtected);
              decodeChunkIntoValues(chunkIdx, buf);
              loaded[chunkIdx] = 1;
              cachedBytes += meta.bytes;
              totalDownloadedBytes += meta.bytes;
              touchLru(chunkIdx);
              delete inFlight[chunkIdx];
              activeCount--;
              onBandLoaded(chunkIdx, getStats());
              pump();
            })
            .catch(function(err) {
              delete inFlight[chunkIdx];
              activeCount--;
              onError(err, chunkIdx);
              pump();
            });
        }(idx));
      }
    }

    function requestVisible(view, width, height) {
      var visible = visibleChunkIndices(manifest, view, width, height);
      latestProtected = {};
      for (var i = 0; i < visible.length; i++) {
        var idx = visible[i];
        latestProtected[idx] = true;
        if (loaded[idx]) {
          touchLru(idx);
        } else if (!inFlight[idx] && queue.indexOf(idx) < 0) {
          queue.push(idx);
        }
      }
      pump();
      return visible;
    }

    function isLoaded(idx) {
      return loaded[idx] === 1;
    }

    function isRowLoaded(row) {
      var idx = Math.floor(row / 90);
      return idx >= 0 && idx < chunkCount && loaded[idx] === 1;
    }

    function loadedCount() {
      var cnt = 0;
      for (var i = 0; i < chunkCount; i++) if (loaded[i]) cnt++;
      return cnt;
    }

    function getStats() {
      return {
        loadedChunks: loadedCount(),
        totalChunks: chunkCount,
        inFlightChunks: activeCount,
        cachedBytes: cachedBytes,
        maxCacheBytes: maxCacheBytes,
        totalDownloadedBytes: totalDownloadedBytes,
        loadedMask: Array.from(loaded)
      };
    }

    return {
      values: values,
      requestVisible: requestVisible,
      isLoaded: isLoaded,
      isRowLoaded: isRowLoaded,
      getStats: getStats
    };
  }

  /**
   * Build RGBA texture with explicit unloaded-band pattern for chunks not yet streamed.
   */
  function buildProgressiveTexture(core, values, isRowLoaded) {
    var cols = core.COLS;
    var rows = core.ROWS;
    var pixels = new Uint8Array(rows * cols * 4);
    var full = core.texture(values);
    for (var y = 0; y < rows; y++) {
      var ready = !isRowLoaded || isRowLoaded(y);
      var rowOff = y * cols * 4;
      if (ready) {
        pixels.set(full.subarray(rowOff, rowOff + cols * 4), rowOff);
      } else {
        // Explicit calm slate grid pattern indicating unloaded / out-of-view band.
        for (var x = 0; x < cols; x++) {
          var stripe = ((x + y) % 12 < 2) ? 1 : 0;
          var k = rowOff + x * 4;
          pixels[k] = stripe ? 24 : 15;
          pixels[k + 1] = stripe ? 40 : 28;
          pixels[k + 2] = stripe ? 54 : 40;
          pixels[k + 3] = 255;
        }
      }
    }
    return pixels;
  }

  function easeInOutCubic(t) {
    var u = clamp(t, 0, 1);
    return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  }

  /**
   * Deterministic shortest-arc geographic interpolation between two globe views.
   */
  function interpolateGlobeView(fromView, toView, t) {
    var e = easeInOutCubic(t);
    var dLon = wrapLon(toView.lon - fromView.lon);
    return {
      lat: clamp(fromView.lat + (toView.lat - fromView.lat) * e, -89.9, 89.9),
      lon: wrapLon(fromView.lon + dLon * e),
      zoom: fromView.zoom + (toView.zoom - fromView.zoom) * e
    };
  }

  /**
   * Deterministic URL handoff builders & parser for globe <-> 3D shoreline round-trip.
   */
  function buildSurveyHandoffUrl(region, fromView, opts) {
    var reg = typeof region === 'string' ? getRegion(region) : region;
    if (!reg) throw new Error('Unknown registered region.');
    var o = opts || {};
    var q = [
      'from=globe',
      'region=' + encodeURIComponent(reg.id),
      'lat=' + reg.lat.toFixed(6),
      'lon=' + reg.lon.toFixed(6),
      'returnLat=' + (fromView && Number.isFinite(fromView.lat) ? fromView.lat : reg.lat).toFixed(4),
      'returnLon=' + (fromView && Number.isFinite(fromView.lon) ? fromView.lon : reg.lon).toFixed(4),
      'returnZoom=' + clamp(fromView && Number.isFinite(fromView.zoom) ? fromView.zoom : 3.5, 1, 6).toFixed(2),
      'entry=' + encodeURIComponent(o.entry || 'orbit-flyin')
    ];
    return reg.links.survey3d + '?' + q.join('&');
  }

  function buildGlobeReturnUrl(regionId, returnState) {
    var reg = getRegion(regionId || 'lake') || REGIONS[0];
    var st = returnState || {};
    var lat = Number.isFinite(st.lat) ? st.lat : reg.lat;
    var lon = Number.isFinite(st.lon) ? st.lon : reg.lon;
    var zoom = clamp(Number.isFinite(st.zoom) ? st.zoom : 3.5, 1, 6);
    var q = [
      'return=' + encodeURIComponent(reg.id),
      'from=landscape',
      'lat=' + lat.toFixed(6),
      'lon=' + lon.toFixed(6),
      'zoom=' + zoom.toFixed(2)
    ];
    return '../globe.html?' + q.join('&');
  }

  function parseHandoffParams(search) {
    var s = String(search || '').replace(/^\?/, '');
    var out = {};
    if (!s) return out;
    var pairs = s.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var kv = pairs[i].split('=');
      if (!kv[0]) continue;
      out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
    }
    var lat = Number(out.lat);
    var lon = Number(out.lon);
    var zoom = Number(out.zoom);
    return {
      from: out.from || null,
      region: out.region || out.return || null,
      isReturn: Boolean(out.return),
      entry: out.entry || null,
      lat: Number.isFinite(lat) ? clamp(lat, -89.9, 89.9) : null,
      lon: Number.isFinite(lon) ? wrapLon(lon) : null,
      zoom: Number.isFinite(zoom) ? clamp(zoom, 1, 6) : null,
      returnLat: Number.isFinite(Number(out.returnLat)) ? clamp(Number(out.returnLat), -89.9, 89.9) : null,
      returnLon: Number.isFinite(Number(out.returnLon)) ? wrapLon(Number(out.returnLon)) : null,
      returnZoom: Number.isFinite(Number(out.returnZoom)) ? clamp(Number(out.returnZoom), 1, 6) : null,
      forceMode: out.mode || null
    };
  }

  /**
   * Independent browser GPU / low-power capability probe.
   */
  function probeCapabilities(doc, win) {
    var caps = { webgl2: false, webgl1: false, canvas2d: false, reducedMotion: false, coarsePointer: false, recommended: 'canvas2d' };
    try {
      if (win && typeof win.matchMedia === 'function') {
        caps.reducedMotion = Boolean(win.matchMedia('(prefers-reduced-motion: reduce)').matches);
        caps.coarsePointer = Boolean(win.matchMedia('(pointer: coarse)').matches);
      }
      if (doc && typeof doc.createElement === 'function') {
        var c = doc.createElement('canvas');
        if (c && typeof c.getContext === 'function') {
          caps.canvas2d = Boolean(c.getContext('2d'));
          var gl2 = null;
          try { gl2 = c.getContext('webgl2', { powerPreference: 'low-power' }); } catch (_) {}
          if (gl2) {
            caps.webgl2 = true;
            caps.webgl1 = true;
          } else {
            var gl1 = null;
            try { gl1 = c.getContext('webgl', { powerPreference: 'low-power' }); } catch (_) {}
            caps.webgl1 = Boolean(gl1);
          }
        }
      }
    } catch (_) {}
    caps.recommended = (caps.webgl2 || caps.webgl1) ? 'webgl' : 'canvas2d';
    return caps;
  }

  return {
    A: A,
    F: F,
    REGIONS: REGIONS,
    clamp: clamp,
    wrapLon: wrapLon,
    utmZoneForLon: utmZoneForLon,
    latLonToUTM: latLonToUTM,
    utmToLatLon: utmToLatLon,
    latLonToECEF: latLonToECEF,
    localOriginOffset: localOriginOffset,
    distanceKm: distanceKm,
    getRegion: getRegion,
    isInsideRegionBounds: isInsideRegionBounds,
    findRegionAt: findRegionAt,
    nearestRegion: nearestRegion,
    visibleLatBounds: visibleLatBounds,
    visibleChunkIndices: visibleChunkIndices,
    lodInfoForZoom: lodInfoForZoom,
    createChunkStreamer: createChunkStreamer,
    buildProgressiveTexture: buildProgressiveTexture,
    easeInOutCubic: easeInOutCubic,
    interpolateGlobeView: interpolateGlobeView,
    buildSurveyHandoffUrl: buildSurveyHandoffUrl,
    buildGlobeReturnUrl: buildGlobeReturnUrl,
    parseHandoffParams: parseHandoffParams,
    probeCapabilities: probeCapabilities
  };
}));
