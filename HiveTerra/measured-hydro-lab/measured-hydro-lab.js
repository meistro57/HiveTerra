/* Mission 019 isolated measured-terrain hydrodynamics laboratory controller.
   Verified survey adapter + CPU shallow-water reference core + Canvas2D diagnostics. */
(function () {
  'use strict';
  var H = window.HiveTerraHydro;
  var HT = window.HiveTerraHydroTerrain;
  if (!H || !HT) {
    var failEl = document.getElementById('status');
    if (failEl) failEl.textContent = 'Hydrodynamics core or measured-terrain adapter failed to load.';
    return;
  }
  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('tankCanvas');
  var ctx = canvas.getContext('2d');
  var canvasWrap = $('canvasWrap');
  var dataCanvas = document.createElement('canvas');
  var dataCtx = dataCanvas.getContext('2d');
  var tileSelect = $('tile');
  var scenarioSelect = $('scenario');
  var boundarySelect = $('boundaryMode');
  var targetInput = $('targetLevel');
  var rateInput = $('riseRate');
  var playbackSelect = $('playback');
  var viewSelect = $('view');
  var vectorsInput = $('vectors');
  var toggleButton = $('toggle');
  var stepButton = $('step');
  var resetButton = $('reset');
  var statusEl = $('status');

  var manifest = null;
  var manifestPromise = null;
  var adapted = null;
  var sim = null;
  var runMeta = null;
  var currentTile = 'il-beach-0-0';
  var loadSequence = 0;
  var running = true;
  var lastError = '';
  var lastStepResult = null;
  var frameId = 0;
  var lastFrame = 0;
  var lastPaint = 0;
  var drawCount = 0;
  var bedMinIgld = 0;
  var bedMaxIgld = 1;
  var depthScale = 6;
  var LUT_SIZE = 192;

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function fmt(value, digits) {
    if (!Number.isFinite(value)) return 'n/a';
    var abs = Math.abs(value);
    if (abs !== 0 && (abs < 1e-3 || abs >= 1e7)) return value.toExponential(2);
    return Number(value).toFixed(digits);
  }
  function buildLut(stops) {
    var arr = new Uint8Array(LUT_SIZE * 3);
    for (var i = 0; i < LUT_SIZE; i++) {
      var t = i / (LUT_SIZE - 1);
      var si = 0;
      while (si < stops.length - 2 && t > stops[si + 1][0]) si++;
      var a = stops[si], b = stops[si + 1];
      var f = clamp01((t - a[0]) / Math.max(1e-9, b[0] - a[0]));
      arr[i * 3] = Math.round(mix(a[1][0], b[1][0], f));
      arr[i * 3 + 1] = Math.round(mix(a[1][1], b[1][1], f));
      arr[i * 3 + 2] = Math.round(mix(a[1][2], b[1][2], f));
    }
    return arr;
  }
  var LUT_DEPTH = buildLut([[0, [116, 224, 230]], [0.3, [35, 162, 194]], [0.65, [18, 100, 154]], [1, [5, 25, 62]]]);
  var LUT_SURFACE = buildLut([[0, [27, 86, 130]], [0.4, [30, 147, 164]], [0.72, [144, 198, 140]], [1, [246, 207, 125]]]);
  var LUT_MOMENTUM = buildLut([[0, [12, 45, 77]], [0.3, [24, 128, 169]], [0.65, [222, 191, 82]], [1, [244, 84, 48]]]);
  var LUT_TERRAIN = buildLut([[0, [55, 49, 40]], [0.45, [104, 91, 70]], [1, [176, 156, 121]]]);
  var NO_DATA_RGB = [78, 34, 50];
  var RESERVOIR_RGB = [19, 61, 88];

  var SCENARIOS = {
    hold: { target: 176.0, rate: 0 },
    rise: { target: 176.3, rate: 0.6 },
    fall: { target: 175.7, rate: 0.6 },
    custom: null
  };

  function setStatus(text, state) {
    statusEl.textContent = text;
    statusEl.dataset.state = state || 'ok';
  }

  function fetchText(url) {
    return fetch(url).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
      return response.text();
    });
  }

  function ensureManifest() {
    if (manifest) return Promise.resolve(manifest);
    if (!manifestPromise) {
      manifestPromise = fetchText('../data/coastal-tiles/manifest.json').then(function (text) {
        manifest = JSON.parse(text);
        return manifest;
      }).catch(function (err) {
        manifestPromise = null;
        throw new Error('Could not load verified terrain manifest: ' + err.message);
      });
    }
    return manifestPromise;
  }

  function loadTile(tileId) {
    var sequence = ++loadSequence;
    currentTile = tileId;
    setStatus('Loading verified 20 m survey ' + tileId + '…', 'warn');
    document.body.dataset.ready = 'false';
    return ensureManifest().then(function (m) {
      var tile = null;
      for (var i = 0; i < m.tiles.length; i++) if (m.tiles[i].id === tileId) tile = m.tiles[i];
      if (!tile) throw new Error('Tile not available in verified manifest: ' + tileId);
      var info = tile.simulation || tile;
      if (!info.file) throw new Error('Unavailable tile file descriptor: ' + tileId);
      var url = '../data/' + info.file;
      return fetchText(url).then(function (rawText) {
        if (sequence !== loadSequence) return { ok: false, stale: true };
        var nextAdapted = HT.adaptTerrainTile(rawText, m, tileId);
        adapted = nextAdapted;
        var minBed = Infinity, maxBed = -Infinity, initMax = 0;
        for (var k = 0; k < adapted.cols * adapted.rows; k++) {
          if (adapted.noDataMask[k]) continue;
          var bi = adapted.bedLocalIgld85[k];
          if (bi < minBed) minBed = bi;
          if (bi > maxBed) maxBed = bi;
        }
        bedMinIgld = minBed;
        bedMaxIgld = maxBed;
        var built = HT.buildHydroInput(adapted, {
          referenceLevelIgld85: HT.BASELINE_LEVEL,
          targetLevelIgld85: HT.BASELINE_LEVEL,
          riseRateMHour: 0,
          boundaryMode: 'reservoir'
        });
        for (var q = 0; q < built.input.h.length; q++) if (built.input.h[q] > initMax) initMax = built.input.h[q];
        depthScale = Math.max(0.5, initMax);
        dataCanvas.width = adapted.cols;
        dataCanvas.height = adapted.rows;
        renderProvenance();
        var rebuilt = rebuildSimulation();
        document.body.dataset.ready = 'true';
        updateReadouts();
        return rebuilt;
      });
    }).catch(function (err) {
      if (sequence !== loadSequence) return { ok: false, stale: true };
      adapted = null;
      sim = null;
      runMeta = null;
      lastError = err.message || String(err);
      setStatus('Survey load rejected: ' + lastError, 'error');
      document.body.dataset.ready = 'error';
      drawUnavailable(lastError);
      updateReadouts();
      return { ok: false, error: lastError };
    });
  }

  function resizeCanvas() {
    var hostW = canvasWrap && canvasWrap.clientWidth ? canvasWrap.clientWidth : 760;
    var dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    var width = Math.max(320, Math.min(1100, Math.round(hostW * dpr)));
    var aspect = adapted ? (adapted.cols * adapted.dx) / (adapted.rows * adapted.dy) : 1.2;
    var height = Math.max(180, Math.round(width / aspect));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  function renderProvenance() {
    if (!adapted) {
      $('tileInfo').textContent = '';
      $('coverageReadout').textContent = '—';
      $('checksumReadout').textContent = '—';
      $('verticalReadout').textContent = '—';
      $('provenanceReadout').textContent = '—';
      $('limitationsReadout').textContent = '—';
      return;
    }
    $('tileInfo').textContent = adapted.name + ' · tile ' + adapted.tileId + ' · actual 20 m grid ' + adapted.cols + '×' + adapted.rows +
      ' (' + adapted.coverage.widthMeters + ' × ' + adapted.coverage.heightMeters + ' m) · bounds [' + adapted.bounds.join(', ') + '] m EPSG:6345 · origin NW [' + adapted.origin.join(', ') + ']';
    $('coverageReadout').textContent = adapted.counts.totalCells + ' cells: ' + adapted.counts.activeCells + ' active evolving terrain, ' +
      adapted.counts.reservoirCells + ' prescribed offshore reservoir, ' + adapted.counts.noDataCells + ' blocked no-data (null bed, never interpolated or zero-filled); ' +
      adapted.counts.validCells + ' valid survey cells. 20 m search resolution; 1.2 × 1.0 km bounded coastal subset.';
    $('checksumReadout').textContent = 'file SHA-256 ' + adapted.checksums.fileSha256 + ' (' + adapted.checksums.fileBytes + ' bytes); survey subset SHA-256 ' +
      adapted.checksums.subsetSha256 + '; manifest/tile checksums verified = ' + adapted.checksums.verified + '. Source arrays were not modified.';
    $('verticalReadout').textContent = adapted.vertical.mapping + ' · local reference ' + adapted.vertical.localReferenceIgld85 +
      ' m IGLD85 chart datum (explicit hypothetical reference, not observed lake level); survey horizontal ' + adapted.horizontalCRS + ' / vertical ' + adapted.verticalDatum +
      '; core ' + adapted.layout.mapping;
    var p = adapted.provenance;
    $('provenanceReadout').textContent = p.product + ' · survey dates: ' + p.surveyDate + ' · access: ' + p.accessDate + ' · native resolution: ' +
      p.sourceResolution + ' · source CRS ' + p.sourceCRS + ' → ' + adapted.horizontalCRS + ' · vertical ' + p.sourceVerticalDatum +
      ' · attribution: ' + p.attribution + ' · historical 2012 survey-derived terrain, not current terrain or a live observation.';
    $('limitationsReadout').textContent = adapted.limitations.join(' · ');
    $('snapshotReadout').textContent = 'Renderer-independent snapshot contract: ' + HT.SNAPSHOT_FORMAT + ' (bed, depth, surface elevation, velocity, valid/wet masks, elapsed time, provenance) is available via the lab API; no 3D preview is integrated and no production renderer was modified.';
  }

  function rebuildSimulation() {
    if (!adapted) return { ok: false, error: 'No verified survey loaded' };
    var target = parseFloat(targetInput.value);
    var rate = parseFloat(rateInput.value);
    var boundaryMode = boundarySelect.value;
    try {
      var created = HT.createMeasuredSimulation(adapted, H, {
        referenceLevelIgld85: HT.BASELINE_LEVEL,
        targetLevelIgld85: target,
        riseRateMHour: rate,
        boundaryMode: boundaryMode,
        cfl: 0.45,
        dryTolerance: 1e-6,
        wetTolerance: 1e-6,
        maxSubsteps: 64,
        dtMax: 10,
        dtMin: 1e-10,
        manning: 0
      });
      sim = created.sim;
      runMeta = {
        referenceLevelIgld85: created.referenceLevelIgld85,
        targetLevelIgld85: created.targetLevelIgld85,
        riseRateMHour: created.riseRateMHour,
        boundaryMode: created.boundaryMode,
        initialWetCells: created.metadata.initialWetCells,
        initialVolume: created.metadata.initialVolume,
        reachTargetSimSeconds: created.metadata.reachTargetSimSeconds
      };
      lastError = '';
      lastStepResult = null;
      resizeCanvas();
      draw();
      updateReadouts();
      return { ok: true };
    } catch (err) {
      sim = null;
      runMeta = null;
      lastError = err.message || String(err);
      drawUnavailable(lastError);
      updateReadouts();
      return { ok: false, error: lastError };
    }
  }

  function drawUnavailable(message) {
    var w = canvas.width || 720;
    var h = canvas.height || 600;
    ctx.fillStyle = '#050b13';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffb3a8';
    ctx.font = Math.max(12, Math.round(w / 45)) + 'px ui-monospace, monospace';
    ctx.fillText('No compatible verified survey / valid scenario loaded', 18, 34);
    if (message) ctx.fillText(String(message).slice(0, 100), 18, 58);
  }

  function renderCellColor(idx, view, maxSpeed) {
    if (adapted.noDataMask[idx]) return NO_DATA_RGB;
    if (adapted.reservoirMask[idx]) return RESERVOIR_RGB;
    var h = sim.h[idx];
    var bed = adapted.bedLocalIgld85[idx];
    if (h <= sim.wetTolerance) {
      var tb = clamp01((bed - bedMinIgld) / Math.max(1e-9, bedMaxIgld - bedMinIgld));
      var ti = Math.min(LUT_SIZE - 1, Math.round(tb * (LUT_SIZE - 1))) * 3;
      return [LUT_TERRAIN[ti], LUT_TERRAIN[ti + 1], LUT_TERRAIN[ti + 2]];
    }
    var lut = LUT_DEPTH;
    var t = clamp01(h / depthScale);
    if (view === 'surface') {
      var eta = bed + h;
      var eMin = bedMinIgld;
      var eMax = bedMaxIgld + depthScale;
      t = clamp01((eta - eMin) / Math.max(1e-6, eMax - eMin));
      lut = LUT_SURFACE;
    } else if (view === 'momentum') {
      var u = sim.hu[idx] / h;
      var v = sim.hv[idx] / h;
      var speed = Math.sqrt(u * u + v * v);
      t = maxSpeed > 1e-9 ? clamp01(speed / maxSpeed) : 0;
      lut = LUT_MOMENTUM;
    }
    var li = Math.min(LUT_SIZE - 1, Math.round(t * (LUT_SIZE - 1))) * 3;
    return [lut[li], lut[li + 1], lut[li + 2]];
  }

  function draw() {
    if (!adapted || !sim) {
      if (adapted && lastError) drawUnavailable(lastError);
      return;
    }
    var nx = adapted.cols, ny = adapted.rows, n = nx * ny;
    var view = viewSelect.value;
    var diag = sim.diagnostics();
    var maxSpeed = diag.peakSpeed;
    var image = dataCtx.createImageData(nx, ny);
    var data = image.data;
    for (var j = 0; j < ny; j++) {
      var topRow = ny - 1 - j;
      for (var i = 0; i < nx; i++) {
        var idx = j * nx + i;
        var color = renderCellColor(idx, view, maxSpeed);
        var off = (topRow * nx + i) * 4;
        data[off] = color[0];
        data[off + 1] = color[1];
        data[off + 2] = color[2];
        data[off + 3] = 255;
      }
    }
    dataCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(dataCanvas, 0, 0, canvas.width, canvas.height);

    var cellW = canvas.width / nx;
    var cellH = canvas.height / ny;

    // No-data cells: explicit blocked cross-hatch, never treated as wet/zero bed.
    ctx.strokeStyle = 'rgba(255, 170, 205, 0.88)';
    ctx.lineWidth = 1;
    for (var k = 0; k < n; k++) {
      if (!adapted.noDataMask[k]) continue;
      var nc = k % nx, nr = ny - 1 - Math.floor(k / nx);
      var x0 = nc * cellW, y0 = nr * cellH;
      ctx.beginPath();
      ctx.moveTo(x0 + 2, y0 + 2); ctx.lineTo(x0 + cellW - 2, y0 + cellH - 2);
      ctx.moveTo(x0 + cellW - 2, y0 + 2); ctx.lineTo(x0 + 2, y0 + cellH - 2);
      ctx.stroke();
    }

    // Prescribed reservoir cells: subtle diagonal hatch to distinguish from evolving water.
    ctx.strokeStyle = 'rgba(111, 211, 232, 0.28)';
    for (var rk = 0; rk < n; rk++) {
      if (!adapted.reservoirMask[rk]) continue;
      var rc = rk % nx, rr = ny - 1 - Math.floor(rk / nx);
      var rx = rc * cellW, ry = rr * cellH;
      ctx.beginPath();
      ctx.moveTo(rx + cellW * 0.2, ry + cellH * 0.8); ctx.lineTo(rx + cellW * 0.8, ry + cellH * 0.2);
      ctx.stroke();
    }

    // Closed walls around domain and no-data borders.
    ctx.strokeStyle = 'rgba(255, 210, 127, 0.9)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);

    if (vectorsInput.checked) {
      var stride = Math.max(1, Math.floor(Math.max(nx, ny) / 26));
      ctx.strokeStyle = 'rgba(205, 246, 255, 0.86)';
      ctx.lineWidth = Math.max(1, Math.min(2, cellW * 0.12));
      for (var aj = 0; aj < ny; aj += stride) {
        for (var ai = 0; ai < nx; ai += stride) {
          var vi = aj * nx + ai;
          if (adapted.activeMask[vi] !== 1) continue;
          var depth = sim.h[vi];
          if (depth <= sim.wetTolerance) continue;
          var u = sim.hu[vi] / depth;
          var v = sim.hv[vi] / depth;
          var sp = Math.sqrt(u * u + v * v);
          if (sp < 1e-8) continue;
          var px = (ai + 0.5) * cellW;
          var py = (ny - 1 - aj + 0.5) * cellH;
          var len = Math.min(cellW * stride, cellH * stride) * 0.62 * (0.25 + 0.75 * clamp01(sp / Math.max(1e-9, maxSpeed)));
          var dx = (u / sp) * len;
          var dy = -(v / sp) * len;
          var tipX = px + dx, tipY = py + dy;
          var ux = u / sp, uy = -v / sp;
          var head = Math.max(2, len * 0.28);
          ctx.beginPath();
          ctx.moveTo(px - dx * 0.5, py - dy * 0.5);
          ctx.lineTo(tipX, tipY);
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * head + (-uy) * head * 0.55, tipY - uy * head + ux * head * 0.55);
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * head - (-uy) * head * 0.55, tipY - uy * head - ux * head * 0.55);
          ctx.stroke();
        }
      }
    }
    ctx.fillStyle = 'rgba(210, 230, 240, 0.78)';
    ctx.font = Math.max(10, Math.round(canvas.width / 60)) + 'px ui-monospace, monospace';
    ctx.fillText('N ↑ · E → · actual computed vectors on wet active cells', 8, canvas.height - 8);
    drawCount++;
  }

  function currentActualSurfaceRange() {
    if (!adapted || !sim) return null;
    var min = Infinity, max = -Infinity, wet = 0;
    for (var i = 0; i < sim.n; i++) {
      if (adapted.activeMask[i] !== 1 || sim.h[i] <= sim.wetTolerance) continue;
      var eta = adapted.bedLocalIgld85[i] + sim.h[i];
      if (eta < min) min = eta;
      if (eta > max) max = eta;
      wet++;
    }
    if (!wet) return null;
    return { min: min, max: max, wet: wet };
  }

  function updateReadouts() {
    if (!adapted || !sim || !runMeta) {
      $('elapsedReadout').textContent = '—';
      $('initialReadout').textContent = '176.00 m IGLD85 (explicit hypothetical reference)';
      $('targetReadout').textContent = '—';
      $('reservoirLevelReadout').textContent = '—';
      $('actualSurfaceReadout').textContent = '—';
      $('playbackReadout').textContent = (parseFloat(playbackSelect.value) || 1) + '× real→simulated (independent of CFL dt)';
      $('dtReadout').textContent = '—';
      $('volumeReadout').textContent = '—';
      $('ledgerReadout').textContent = '—';
      $('minDepthReadout').textContent = '—';
      $('peakSpeedReadout').textContent = '—';
      $('wetReadout').textContent = '—';
      $('flagsReadout').textContent = lastError || '—';
      $('vectorReadout').textContent = 'Actual computed velocity (u, v) = (hu/h, hv/h) on wet active cells only.';
      return;
    }
    var d = sim.diagnostics();
    var info = HT.diagnose(adapted, sim, { boundaryMode: runMeta.boundaryMode });
    var flags = info.flags;
    var hasError = false, hasWarn = false;
    for (var i = 0; i < flags.length; i++) {
      if (flags[i].severity === 'error') hasError = true;
      if (flags[i].severity === 'warning') hasWarn = true;
    }
    if (d.unstable || lastError) {
      setStatus('Numerical/stop condition: ' + (d.stopReason || d.instability || lastError) + ' — no silent clamp or invented result; reset or adjust scenario.', 'error');
    } else if (hasWarn) {
      setStatus('Paused/Running with warning flags · historical 2012 synthetic/hypothetical water-level experiment — not a forecast or flood-hazard prediction.', 'warn');
    } else if (hasError) {
      setStatus('Diagnostic error flag raised — inspect numerical flags; result is not trustworthy as-is.', 'error');
    } else {
      setStatus((running ? 'Running' : 'Paused') + ' · verified 20 m survey loaded · historical survey-derived educational experiment, not a forecast, current condition or flood-hazard prediction.', 'ok');
    }
    $('elapsedReadout').textContent = fmt(d.elapsed, 3) + ' s simulated';
    $('initialReadout').textContent = '176.00 m IGLD85 (explicit hypothetical chart-datum reference; not observed lake level)';
    $('targetReadout').textContent = fmt(runMeta.targetLevelIgld85, 2) + ' m IGLD85 at ' + fmt(runMeta.riseRateMHour, 2) + ' m/sim h (' +
      (runMeta.boundaryMode === 'closed' ? 'closed reference: target not exchanged' : 'simulated time schedule; playback independent') + ')';
    if (runMeta.boundaryMode === 'closed') {
      $('reservoirLevelReadout').textContent = 'closed-domain reference (no prescribed reservoir exchange)';
    } else {
      var rl = HT.currentReservoirLevelIgld85(sim);
      $('reservoirLevelReadout').textContent = fmt(rl, 3) + ' m IGLD85 prescribed offshore boundary (actual wet-cell surface may lag)';
    }
    var surface = currentActualSurfaceRange();
    $('actualSurfaceReadout').textContent = surface
      ? fmt(surface.min, 3) + ' – ' + fmt(surface.max, 3) + ' m IGLD85 across ' + surface.wet + ' wet active cells'
      : 'no wet active cells';
    $('playbackReadout').textContent = (parseFloat(playbackSelect.value) || 1) + '× real→simulated; CFL numerical dt is independent';
    $('dtReadout').textContent = fmt(d.lastDt, 5) + ' s last · CFL ' + fmt(d.lastCfl, 3) + ' / limit ' + fmt(d.cflLimit, 2) + ' · observed max ' + fmt(d.maxCflObserved, 3);
    $('volumeReadout').textContent = 'current ' + fmt(d.volume, 2) + ' m³ · initial ' + fmt(d.initialVolume, 2) + ' m³ · Δ ' + fmt(d.volume - d.initialVolume, 2) + ' m³';
    $('ledgerReadout').textContent = 'boundaryIn ' + fmt(d.boundaryIn, 2) + ' · boundaryOut ' + fmt(d.boundaryOut, 2) + ' · source added ' + fmt(d.sourceAdded, 2) +
      ' / removed ' + fmt(d.sourceRemoved, 2) + ' · residual ' + d.residual.toExponential(2) + ' m³';
    $('minDepthReadout').textContent = d.minDepth.toExponential(3) + ' m (nonnegative across active cells)';
    $('peakSpeedReadout').textContent = fmt(d.peakSpeed, 4) + ' m/s';
    $('wetReadout').textContent = d.wetCells + ' active cells · ' + fmt(100 * d.wetFraction, 1) + '% of active · ' + fmt(d.wetArea, 0) + ' m²';
    $('flagsReadout').textContent = flags.length
      ? flags.map(function (f) { return f.code + ': ' + f.message; }).join(' | ')
      : 'No active flags.';
    $('vectorReadout').textContent = 'Vectors show actual computed velocity (u, v) = (hu/h, hv/h) on wet active survey cells only, scaled to current peak speed ' +
      fmt(d.peakSpeed, 4) + ' m/s. View: ' + viewSelect.value + '.';
  }

  function setRunning(value) {
    running = Boolean(value);
    toggleButton.textContent = running ? 'Pause' : 'Start';
    if (running) {
      lastFrame = performance.now();
      lastPaint = 0;
    }
    if (sim) {
      draw();
      updateReadouts();
    }
  }

  function stepSim(dt) {
    if (!sim) return null;
    try {
      var result = sim.step(dt);
      lastStepResult = result;
      lastError = '';
      return result;
    } catch (err) {
      lastError = err.message || String(err);
      setRunning(false);
      return null;
    }
  }

  function loop(now) {
    frameId = window.requestAnimationFrame(loop);
    if (!running || !sim) return;
    if (lastPaint && now - lastPaint < 1000 / 30 - 60) return;
    var realDt = lastFrame ? Math.max(0, Math.min(0.05, (now - lastFrame) / 1000)) : 0;
    lastFrame = now;
    lastPaint = now;
    if (realDt <= 0) return;
    var playback = Math.max(0.05, Math.min(5000, parseFloat(playbackSelect.value) || 1));
    var result = stepSim(realDt * playback);
    if (!result) return;
    draw();
    updateReadouts();
  }

  function syncScenarioOutputs() {
    $('targetValue').textContent = Number(targetInput.value).toFixed(2);
    $('rateValue').textContent = Number(rateInput.value).toFixed(2);
  }

  function applyScenarioPreset(key) {
    scenarioSelect.value = key;
    var preset = SCENARIOS[key];
    if (preset) {
      targetInput.value = String(preset.target);
      rateInput.value = String(preset.rate);
    }
    syncScenarioOutputs();
    rebuildSimulation();
  }

  function onManualLevelControl() {
    syncScenarioOutputs();
    scenarioSelect.value = 'custom';
    rebuildSimulation();
  }

  function bindEvents() {
    tileSelect.addEventListener('change', function () { loadTile(this.value); });
    scenarioSelect.addEventListener('change', function () { applyScenarioPreset(this.value); });
    boundarySelect.addEventListener('change', function () { rebuildSimulation(); });
    targetInput.addEventListener('input', function () {
      syncScenarioOutputs();
      scenarioSelect.value = 'custom';
    });
    targetInput.addEventListener('change', onManualLevelControl);
    rateInput.addEventListener('input', function () {
      syncScenarioOutputs();
      scenarioSelect.value = 'custom';
    });
    rateInput.addEventListener('change', onManualLevelControl);
    playbackSelect.addEventListener('change', function () { updateReadouts(); });
    viewSelect.addEventListener('change', function () { draw(); updateReadouts(); });
    vectorsInput.addEventListener('change', function () { draw(); });
    toggleButton.addEventListener('click', function () { setRunning(!running); });
    stepButton.addEventListener('click', function () {
      setRunning(false);
      stepSim(60);
      draw();
      updateReadouts();
    });
    resetButton.addEventListener('click', function () {
      if (!sim) {
        rebuildSimulation();
        return;
      }
      sim.reset();
      lastError = '';
      lastStepResult = null;
      draw();
      updateReadouts();
    });
    window.addEventListener('resize', function () { resizeCanvas(); draw(); updateReadouts(); });
    window.addEventListener('pagehide', function () { if (frameId) cancelAnimationFrame(frameId); });
  }

  function applyQuery() {
    try {
      var qs = new URLSearchParams(window.location.search || '');
      var tile = qs.get('tile');
      if (tile === 'il-beach-0-0' || tile === 'il-beach-0-1') tileSelect.value = tile;
      var scenario = qs.get('scenario');
      if (scenario && SCENARIOS[scenario] !== undefined) {
        scenarioSelect.value = scenario;
        if (SCENARIOS[scenario]) {
          targetInput.value = String(SCENARIOS[scenario].target);
          rateInput.value = String(SCENARIOS[scenario].rate);
        }
      }
      var boundary = qs.get('boundary');
      if (boundary === 'reservoir' || boundary === 'closed') boundarySelect.value = boundary;
      var target = qs.get('target');
      if (target !== null && Number.isFinite(Number(target))) {
        var tv = Number(target);
        if (tv >= 175.5 && tv <= 176.5) { targetInput.value = String(tv); scenarioSelect.value = 'custom'; }
      }
      var rate = qs.get('rate');
      if (rate !== null && Number.isFinite(Number(rate))) {
        var rv = Number(rate);
        if (rv >= 0 && rv <= 2) { rateInput.value = String(rv); scenarioSelect.value = 'custom'; }
      }
      var playback = qs.get('playback');
      if (playback && ['1', '10', '60', '300', '1200'].indexOf(playback) !== -1) playbackSelect.value = playback;
      var view = qs.get('view');
      if (view && ['depth', 'surface', 'momentum'].indexOf(view) !== -1) viewSelect.value = view;
      if (qs.get('paused') === '1') running = false;
    } catch (err) { /* ignore query */ }
    syncScenarioOutputs();
  }

  function getState() {
    var info = adapted && sim && runMeta ? HT.diagnose(adapted, sim, { boundaryMode: runMeta.boundaryMode }) : null;
    return {
      ready: document.body.dataset.ready === 'true',
      loadingState: document.body.dataset.ready,
      running: running,
      tileId: adapted ? adapted.tileId : currentTile,
      scenario: scenarioSelect.value,
      boundaryMode: boundarySelect.value,
      referenceLevelIgld85: HT.BASELINE_LEVEL,
      targetLevelIgld85: parseFloat(targetInput.value),
      riseRateMHour: parseFloat(rateInput.value),
      playback: parseFloat(playbackSelect.value) || 1,
      view: viewSelect.value,
      backend: 'CPU shallow-water reference + Canvas2D diagnostic',
      researchOnly: true,
      syntheticHypotheticalWaterLevel: true,
      grid: adapted ? { cols: adapted.cols, rows: adapted.rows, dx: adapted.dx, dy: adapted.dy, cells: adapted.cols * adapted.rows } : null,
      coverage: adapted ? adapted.counts : null,
      checksums: adapted ? adapted.checksums : null,
      vertical: adapted ? adapted.vertical.mapping : null,
      diagnostics: sim ? sim.diagnostics() : null,
      flags: info ? info.flags : [],
      lastError: lastError,
      lastStep: lastStepResult,
      drawCount: drawCount
    };
  }

  function initApi() {
    window.__HIVETERRA_MEASURED_HYDRO__ = {
      getState: getState,
      loadTile: function (tileId) {
        if (tileId !== 'il-beach-0-0' && tileId !== 'il-beach-0-1') return Promise.resolve({ ok: false, error: 'Unknown/unavailable tile: ' + tileId, state: getState() });
        tileSelect.value = tileId;
        return loadTile(tileId).then(function (result) {
          return { ok: Boolean(result && result.ok), error: result && result.error ? result.error : null, state: getState() };
        });
      },
      setScenario: function (key) {
        if (SCENARIOS[key] === undefined) return { ok: false, error: 'Unknown scenario' };
        applyScenarioPreset(key);
        return { ok: Boolean(sim), state: getState() };
      },
      setBoundaryMode: function (mode) {
        if (mode !== 'reservoir' && mode !== 'closed') return { ok: false, error: 'Unknown boundary mode' };
        boundarySelect.value = mode;
        var r = rebuildSimulation();
        return { ok: r.ok, error: r.error, state: getState() };
      },
      setTarget: function (level) {
        var v = Number(level);
        if (!Number.isFinite(v) || v < 175.5 || v > 176.5) return { ok: false, error: 'Target must be within [175.5, 176.5] m IGLD85' };
        targetInput.value = String(v);
        scenarioSelect.value = 'custom';
        syncScenarioOutputs();
        var r = rebuildSimulation();
        return { ok: r.ok, error: r.error, state: getState() };
      },
      setRate: function (rate) {
        var v = Number(rate);
        if (!Number.isFinite(v) || v < 0 || v > 2) return { ok: false, error: 'Rate must be within [0, 2] m/sim h' };
        rateInput.value = String(v);
        scenarioSelect.value = 'custom';
        syncScenarioOutputs();
        var r = rebuildSimulation();
        return { ok: r.ok, error: r.error, state: getState() };
      },
      setPlayback: function (value) {
        var s = String(value);
        if (['1', '10', '60', '300', '1200'].indexOf(s) === -1) return false;
        playbackSelect.value = s;
        updateReadouts();
        return true;
      },
      setView: function (value) {
        if (['depth', 'surface', 'momentum'].indexOf(value) === -1) return false;
        viewSelect.value = value;
        draw();
        updateReadouts();
        return true;
      },
      setPaused: function (paused) {
        setRunning(!paused);
        return !running;
      },
      reset: function () {
        if (sim) sim.reset();
        lastError = '';
        lastStepResult = null;
        draw();
        updateReadouts();
        return getState();
      },
      step: function (dt) {
        setRunning(false);
        var r = stepSim(Number.isFinite(dt) ? dt : 60);
        draw();
        updateReadouts();
        return { result: r, state: getState() };
      },
      advanceTo: function (target) {
        setRunning(false);
        if (!sim) return { advanced: false, error: 'No simulation loaded', state: getState() };
        try {
          if (target < sim.stats.elapsed) return { advanced: false, error: 'Target before elapsed', state: getState() };
          var r = H.advanceTo(sim, target, 200000);
          lastError = '';
          draw();
          updateReadouts();
          return { advanced: true, elapsed: sim.stats.elapsed, calls: r.calls, state: getState() };
        } catch (err) {
          lastError = err.message || String(err);
          draw();
          updateReadouts();
          return { advanced: false, error: lastError, state: getState() };
        }
      },
      renderFrame: function () {
        draw();
        updateReadouts();
        return getState();
      },
      getSnapshot: function () {
        if (!adapted || !sim || !runMeta) return null;
        return HT.buildSnapshot(adapted, sim, {
          boundaryMode: runMeta.boundaryMode,
          referenceLevelIgld85: runMeta.referenceLevelIgld85,
          targetLevelIgld85: runMeta.targetLevelIgld85
        });
      }
    };
  }

  function init() {
    applyQuery();
    toggleButton.textContent = running ? 'Pause' : 'Start';
    bindEvents();
    resizeCanvas();
    initApi();
    document.body.dataset.ready = 'false';
    loadTile(tileSelect.value).then(function () {
      lastFrame = performance.now();
      frameId = window.requestAnimationFrame(loop);
    });
  }

  init();
}());
