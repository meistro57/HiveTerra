/* HiveTerra regional browser prototype. Local JSON only. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('map');
  var ctx = canvas.getContext('2d');
  var grid = null;
  var sim = null;
  var running = false;
  var lastFrame = 0;
  var frameId = 0;
  var selected = null;
  var offscreen = document.createElement('canvas');
  var WaterRender = window.HiveTerraWaterRender || null;
  var Tiles = window.HiveTerraTiles || null;
  var tileLoader = null;
  var tileManifestPromise = null;
  var activeRenderer = null;
  var activeGpuCanvas = null;
  var lastRenderStatus = '';
  var rendererToken = 0;
  var renderProfile = { name: 'balanced', cpuMaxSide: 288, gpuMaxSide: 1024, maxFps: 45, cpuFps: 16, reduceMotion: false };
  var renderTime = 0;
  var lastPaint = 0;
  var WIND_X = 0.8, WIND_Y = 0.6;
  var handlingRendererFailure = false;
  var scenarioPresets = {
    manual: {
      note: 'Manual scenario: adjust the target level and rise rate above. All levels are hypothetical, not a current observation or forecast.'
    },
    surge: {
      offset: 0.5,
      riseRate: 0.5,
      note: 'Hypothetical +0.5 m storm-surge/seiche offset above the local reference, an illustrative mid-range value within observed Great Lakes short-period fluctuations (e.g., NWS Chicago recorded about 0.46 m at Calumet Harbor in 2007; Bechle et al. 2015 report a 0.62 m Lake Michigan meteotsunami annual return level at Calumet Harbor). Not a site forecast, return-period estimate, current observation or validated simulation. See docs/water-rendering.md.'
    },
    'ice-melt': {
      offset: 0.8,
      riseRate: 0.1,
      note: 'Hypothetical +0.8 m ice-melt sea-level offset above the local reference, rounded from the IPCC AR6 WGI SSP5-8.5 2100 global mean sea-level median (0.77 m; likely range 0.63-1.01 m relative to 1995-2014). Global mean sea level is not automatically a Great Lakes lake-level projection; illustrative only, not a forecast. The 0.1 m/h rise rate is a pacing choice, not physical timing.'
    }
  };

  function fmt(value, digits) {
    if (!Number.isFinite(value)) return 'n/a';
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits === undefined ? 2 : digits });
  }

  function parseTerrain(raw, label) {
    return window.HiveTerraTerrain.parse(raw, label, window.HiveTerraSolver);
  }

  function defaultTarget(terrain) {
    return terrain.baseline !== null ? terrain.baseline : Math.round(((terrain.min + terrain.max) / 2) * 10) / 10;
  }

  function setRange(id, value) {
    var input = $(id);
    var min = Number(input.min);
    var max = Number(input.max);
    input.value = String(Math.max(min, Math.min(max, value)));
  }

  function clearScenarioForManualChange() {
    var el = $('scenarioPreset');
    if (el && el.value !== 'manual') el.value = 'manual';
    var note = $('scenarioNote');
    if (note) note.textContent = scenarioPresets.manual.note;
  }

  function applyScenario(key) {
    var preset = scenarioPresets[key] || scenarioPresets.manual;
    var note = $('scenarioNote');
    if (note) note.textContent = preset.note;
    if (key === 'manual' || !preset || typeof preset.offset !== 'number' || !grid) return;
    var base = grid.baseline !== null ? grid.baseline : defaultTarget(grid);
    setRange('targetLevel', base + preset.offset);
    $('targetValue').textContent = Number($('targetLevel').value).toFixed(1);
    if (typeof preset.riseRate === 'number') {
      setRange('riseRate', preset.riseRate);
      $('riseValue').textContent = Number($('riseRate').value).toFixed(1);
    }
    if (sim) {
      sim.setTarget(Number($('targetLevel').value), $('mode').value);
      refreshReadout();
    }
    draw();
  }

  function startTerrain(terrain, mode) {
    grid = terrain;
    var target = defaultTarget(terrain);
    var modeValue = terrain.baseline !== null || mode === 'lake' ? 'lake' : 'ocean';
    sim = window.HiveTerraSolver.createSimulation(terrain.solverInput, {
      cellSize: terrain.cellSize,
      mode: modeValue,
      targetLevel: target,
      minDepth: 1e-4,
      maxDepth: 400,
      maxDt: 10,
      maxSubsteps: 20,
      exchange: 0.05,
      buildup: 0.05
    });
    sim.reset(target, modeValue);
    selected = null;
    $('projectReadout').textContent = terrain.name + ' | ' + terrain.verticalDatum;
    $('mode').value = modeValue;
    $('mode').disabled = terrain.baseline !== null;
    $('targetLevel').min = terrain.baseline !== null ? String(terrain.baseline - 10) : String(Math.min(-20, Math.floor(terrain.min)));
    $('targetLevel').max = terrain.baseline !== null ? String(Math.max(terrain.baseline + 20, Math.ceil(terrain.max))) : String(Math.max(20, Math.ceil(terrain.max)));
    setRange('targetLevel', target);
    $('scenarioPreset').value = 'manual';
    $('scenarioNote').textContent = scenarioPresets.manual.note;
    $('dataNotice').textContent = terrain.kind === 'measured'
      ? 'Declared historical survey-derived terrain. Hypothetical water levels and illustrative cinematic shading; not a validated flood forecast or current conditions.'
      : 'Synthetic or unverified imported grid. Illustrative cinematic shading; not Earth evidence or a validated flood forecast.';
    $('provenanceReadout').textContent = terrain.provenance
      ? terrain.provenance.product + ' | ' + terrain.provenance.surveyDate + ' | ' + terrain.provenance.sourceResolution + ' source → ' + terrain.cellSize + ' m grid | ' +
        terrain.horizontalCRS + ' / ' + terrain.verticalDatum + ' | ' + terrain.missingCount + ' no-data cells | baseline ' + terrain.baseline + ' m IGLD85 (chart datum, not observation). ' + terrain.provenance.attribution
      : terrain.note || 'Legacy grid; provenance not independently verified.';
    $('sourceLink').hidden = !terrain.provenance;
    if (terrain.provenance) $('sourceLink').href = terrain.provenance.metadataURL;
    $('targetValue').textContent = target.toFixed(1);
    resizeCanvas();
    draw();
    refreshReadout();
    refreshLegend();
  }

  function resizeCanvas() {
    var host = canvas.parentElement;
    var dpr = Math.min(2, Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
    var hostW = host && host.clientWidth ? host.clientWidth : 720;
    var width = Math.max(320, Math.floor((hostW - 1) * dpr));
    var ratio = grid ? grid.rows / grid.cols : canvas.height / canvas.width;
    canvas.width = width;
    canvas.height = Math.max(1, Math.round(width * ratio));
    var reliefCanvas = $('mapRelief');
    if (reliefCanvas) {
      reliefCanvas.width = canvas.width;
      reliefCanvas.height = canvas.height;
    }
  }

  function simulate(requestedSeconds) {
    if (!sim) return false;
    sim.setTarget(Number($('targetLevel').value), $('mode').value);
    return sim.step(requestedSeconds, Number($('riseRate').value)) > 0;
  }

  function loop(now) {
    frameId = 0;
    if (!running || !sim) return;
    var realDt = Math.max(0, Math.min(0.05, (now - lastFrame) / 1000 || 0));
    lastFrame = now;
    if (!renderProfile.reduceMotion) renderTime += realDt;
    simulate(Math.min(realDt * Number($('playback').value), 30));
    var isCpu = !activeRenderer || activeRenderer.backend === 'cpu';
    var targetFps = isCpu ? renderProfile.cpuFps : renderProfile.maxFps;
    var interval = 1000 / Math.max(1, targetFps);
    if (!lastPaint || now - lastPaint >= interval - 0.5) {
      lastPaint = now;
      draw();
      refreshReadout();
    }
    frameId = requestAnimationFrame(loop);
  }

  function maxSpeed() {
    var max = 0.0001;
    for (var i = 0; i < sim.speed.length; i++) if (sim.speed[i] > max) max = sim.speed[i];
    return max;
  }

  function terrainColor(value) {
    var t = (value - grid.min) / Math.max(1e-6, grid.max - grid.min);
    t = Math.max(0, Math.min(1, t));
    return [Math.round(52 + 150 * t), Math.round(48 + 110 * t), Math.round(44 + 70 * t)];
  }

  function depthColor(value) {
    var t = Math.max(0, Math.min(1, Math.log10(1 + value * 10) / 3));
    return [Math.round(20 + 40 * t), Math.round(150 + 80 * t), Math.round(230)];
  }

  function speedColor(value, scale) {
    var t = Math.max(0, Math.min(1, value / scale));
    return [Math.round(255 * (0.3 + 0.7 * t)), Math.round(120 * (1 - t)), Math.round(60)];
  }

  function setRenderStatus(text) {
    lastRenderStatus = String(text || '');
    var el = $('renderStatus');
    if (el) el.textContent = lastRenderStatus;
  }

  function envInfo() {
    return {
      navigator: typeof navigator !== 'undefined' ? navigator : null,
      matchMedia: (typeof window !== 'undefined' && window.matchMedia)
        ? function (query) { return window.matchMedia(query); } : null
    };
  }

  function readSelect(id, fallback) {
    var el = $(id);
    return el && el.value ? el.value : fallback;
  }

  function updateQualityProfile() {
    if (WaterRender) renderProfile = WaterRender.resolveQuality(readSelect('quality', 'auto'), envInfo());
  }

  function disposeRenderer(renderer) {
    if (renderer && typeof renderer.dispose === 'function') {
      try { renderer.dispose(); } catch (err) { /* ignore teardown errors */ }
    }
  }

  function activateRenderer(renderer, note) {
    if (activeRenderer && activeRenderer !== renderer) disposeRenderer(activeRenderer);
    activeRenderer = renderer;
    if (renderer) {
      renderer.onLost = function () {
        if (activeRenderer === renderer) handleRendererLoss(renderer);
      };
      setRenderStatus('Renderer: ' + renderer.name + (note ? ' (' + note + ')' : '') + ' · illustrative cinematic water');
    } else {
      setRenderStatus('Renderer: Canvas2D legacy fallback');
    }
    if (grid && sim) draw();
  }

  function handleRendererLoss(renderer) {
    if (activeRenderer !== renderer) return;
    rendererToken++;
    activeRenderer = null;
    disposeRenderer(renderer);
    if (!WaterRender) {
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      if (grid && sim) drawClassic();
      return;
    }
    try {
      activateRenderer(WaterRender.createCpuRenderer(), 'fallback after ' + renderer.name + ' context loss');
    } catch (err) {
      activeRenderer = null;
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      if (grid && sim) drawClassic();
    }
  }

  function handleRendererRuntimeFailure() {
    var failed = activeRenderer;
    activeRenderer = null;
    if (failed) disposeRenderer(failed);
    if (!WaterRender || handlingRendererFailure) {
      handlingRendererFailure = false;
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      if (grid && sim) drawClassic();
      return;
    }
    handlingRendererFailure = true;
    try {
      activateRenderer(WaterRender.createCpuRenderer(), 'CPU fallback after render error');
    } catch (err) {
      activeRenderer = null;
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      if (grid && sim) drawClassic();
    } finally {
      handlingRendererFailure = false;
    }
  }

  function finishFallback(token, preference, note) {
    if (token !== rendererToken) return;
    var useWebGL2 = preference === 'auto' || preference === 'webgpu' || preference === 'webgl2';
    if (useWebGL2 && WaterRender) {
      var glCanvas = document.createElement('canvas');
      var glRenderer = WaterRender.createWebGL2Renderer(glCanvas);
      if (glRenderer) {
        activeGpuCanvas = glCanvas;
        activateRenderer(glRenderer, note ? note + ' → WebGL2' : null);
        return;
      }
    }
    activeGpuCanvas = null;
    if (!WaterRender) {
      activeRenderer = null;
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      return;
    }
    var label = note ? note + ' → CPU fallback'
      : (preference === 'webgl2' ? 'WebGL2 unavailable → CPU fallback' : 'CPU fallback');
    try {
      activateRenderer(WaterRender.createCpuRenderer(), label);
    } catch (err) {
      activeRenderer = null;
      setRenderStatus('Renderer: Canvas2D legacy fallback (' + err.message + ')');
    }
  }

  function setupRenderer() {
    var token = ++rendererToken;
    var preference = readSelect('renderer', 'auto');
    if (!WaterRender) {
      activeRenderer = null;
      setRenderStatus('Renderer: Canvas2D legacy fallback');
      return;
    }
    if (preference === 'cpu') {
      try {
        activateRenderer(WaterRender.createCpuRenderer(), 'CPU canvas');
      } catch (err) {
        activeRenderer = null;
        setRenderStatus('Renderer: Canvas2D legacy fallback');
      }
      return;
    }
    var useWebGPU = (preference === 'auto' || preference === 'webgpu') && WaterRender.canUseWebGPU(envInfo());
    if (useWebGPU) {
      if (!activeRenderer || activeRenderer.backend !== 'cpu') {
        try {
          activateRenderer(WaterRender.createCpuRenderer(), 'CPU while WebGPU initializes');
        } catch (err) { /* wait for WebGPU */ }
      } else {
        setRenderStatus('Renderer: ' + activeRenderer.name + ' (WebGPU initializing) · illustrative cinematic water');
      }
      var gpuCanvas = document.createElement('canvas');
      WaterRender.createWebGPURenderer(gpuCanvas, envInfo()).then(function (gpuRenderer) {
        if (token !== rendererToken) {
          if (gpuRenderer) disposeRenderer(gpuRenderer);
          return;
        }
        if (gpuRenderer) activateRenderer(gpuRenderer, null);
        else finishFallback(token, preference, 'WebGPU unavailable');
      }, function () {
        if (token === rendererToken) finishFallback(token, preference, 'WebGPU failed');
      });
      return;
    }
    finishFallback(token, preference, preference === 'webgpu' ? 'WebGPU unavailable' : null);
  }

  function renderSizeFor(kind, width, height) {
    var maxSide = kind === 'cpu' ? renderProfile.cpuMaxSide : renderProfile.gpuMaxSide;
    var longest = Math.max(width, height);
    var scale = longest > maxSide ? maxSide / longest : 1;
    return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
  }

  function drawOverlays() {
    drawContour();
    if (selected !== null) {
      var w = canvas.width;
      var h = canvas.height;
      var cw = w / grid.cols;
      var ch = h / grid.rows;
      var sx = (selected % grid.cols) * cw;
      var sy = Math.floor(selected / grid.cols) * ch;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 1, sy + 1, cw - 2, ch - 2);
    }
  }

  function draw() {
    if (!grid || !sim) return;
    if (!WaterRender || !activeRenderer) {
      drawClassic();
      return;
    }
    var w = canvas.width;
    var h = canvas.height;
    var isCpu = activeRenderer.backend === 'cpu';
    var dims = renderSizeFor(isCpu ? 'cpu' : 'gpu', w, h);
    var frame = {
      grid: grid,
      sim: sim,
      time: renderProfile.reduceMotion ? 0 : renderTime,
      view: $('view').value,
      windX: WIND_X,
      windY: WIND_Y,
      seaLevel: sim.sea.level,
      speedScale: maxSpeed()
    };
    try {
      activeRenderer.resize(dims.w, dims.h);
      activeRenderer.draw(frame);
      ctx.imageSmoothingEnabled = true;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(activeRenderer.canvas, 0, 0, w, h);
      drawOverlays();
      drawReliefOverlay();
    } catch (err) {
      handleRendererRuntimeFailure();
    }
  }

  function drawClassic() {
    if (!grid || !sim) return;
    var w = canvas.width;
    var h = canvas.height;
    offscreen.width = grid.cols;
    offscreen.height = grid.rows;
    var octx = offscreen.getContext('2d');
    var image = octx.createImageData(grid.cols, grid.rows);
    var mode = $('view').value;
    var scaleSpeed = maxSpeed();
    for (var y = 0; y < grid.rows; y++) {
      for (var x = 0; x < grid.cols; x++) {
        var i = y * grid.cols + x;
        var idx = i * 4;
        if (!grid.inside[i]) {
          // No-data is never an ocean/source cell. Explicit reservoir shows a
          // prescribed surface, outside the simulated volume.
          var excluded = grid.cells[i] === 0 ? [85,85,85] :
            (grid.format === 'hiveterra-grid-v1' || grid.elevation[i] < sim.sea.level
              ? [8,39,61] : terrainColor(grid.elevation[i]));
          image.data[idx] = excluded[0]; image.data[idx + 1] = excluded[1]; image.data[idx + 2] = excluded[2]; image.data[idx + 3] = 255;
          continue;
        }
        var e = grid.elevation[i];
        var wet = sim.depth[i] > 0.0001;
        var color;
        if (mode === 'speed') {
          color = wet ? speedColor(sim.speed[i], scaleSpeed) : terrainColor(e);
        } else {
          color = wet ? depthColor(sim.depth[i]) : terrainColor(e);
        }
        image.data[idx] = color[0]; image.data[idx + 1] = color[1]; image.data[idx + 2] = color[2]; image.data[idx + 3] = 255;
      }
    }
    octx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(offscreen, 0, 0, w, h);
    drawOverlays();
    drawReliefOverlay();
  }

  function drawContour() {
    var cw = canvas.width / grid.cols;
    var ch = canvas.height / grid.rows;
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 0.7;
    for (var y = 0; y < grid.rows; y++) {
      for (var x = 0; x < grid.cols; x++) {
        var i = y * grid.cols + x;
        if (!grid.inside[i] || sim.depth[i] <= 0.0001) continue;
        var wet = true;
        if (x === 0 || !grid.inside[i - 1] || sim.depth[i - 1] <= 0.0001) segment(x * cw, y * ch, x * cw, (y + 1) * ch);
        if (x === grid.cols - 1 || !grid.inside[i + 1] || sim.depth[i + 1] <= 0.0001) segment((x + 1) * cw, y * ch, (x + 1) * cw, (y + 1) * ch);
        if (y === 0 || !grid.inside[i - grid.cols] || sim.depth[i - grid.cols] <= 0.0001) segment(x * cw, y * ch, (x + 1) * cw, y * ch);
        if (y === grid.rows - 1 || !grid.inside[i + grid.cols] || sim.depth[i + grid.cols] <= 0.0001) segment(x * cw, (y + 1) * ch, (x + 1) * cw, (y + 1) * ch);
      }
    }
    function segment(x1, y1, x2, y2) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  }

  function drawReliefOverlay() {
    var reliefCanvas = $('mapRelief');
    if (!reliefCanvas || !reliefCanvas.getContext || !grid || !sim) return;
    var rctx = reliefCanvas.getContext('2d');
    if (!rctx || !rctx.createImageData) return;
    var cols = grid.cols, rows = grid.rows, cellM = grid.cellSize || 20;
    var tmp = document.createElement('canvas');
    tmp.width = cols;
    tmp.height = rows;
    var tctx = tmp.getContext('2d');
    if (!tctx || !tctx.createImageData) return;
    var img = tctx.createImageData(cols, rows);
    var data = img.data;
    // NW directional hillshade computed strictly from valid dry neighbours (never smooths across no-data).
    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var i = y * cols + x;
        var k = i * 4;
        if (grid.cells[i] !== 1 || sim.depth[i] > 0.0001) {
          data[k + 3] = 0;
          continue;
        }
        var z = grid.elevation[i];
        var zW = (x > 0 && grid.cells[i - 1] !== 0) ? grid.elevation[i - 1] : z;
        var zE = (x < cols - 1 && grid.cells[i + 1] !== 0) ? grid.elevation[i + 1] : z;
        var zN = (y > 0 && grid.cells[i - cols] !== 0) ? grid.elevation[i - cols] : z;
        var zS = (y < rows - 1 && grid.cells[i + cols] !== 0) ? grid.elevation[i + cols] : z;
        var gx = (zE - zW) / (2 * cellM) * 7.5;
        var gy = (zS - zN) / (2 * cellM) * 7.5;
        var len = Math.sqrt(gx * gx + gy * gy + 1);
        var ndl = (-gx * -0.55 - gy * -0.55 + 0.62) / len;
        var shade = Math.max(0, Math.min(255, Math.round(128 + (ndl - 0.56) * 235)));
        data[k] = shade;
        data[k + 1] = shade;
        data[k + 2] = shade;
        data[k + 3] = 170;
      }
    }
    tctx.putImageData(img, 0, 0);
    rctx.clearRect(0, 0, reliefCanvas.width, reliefCanvas.height);
    rctx.imageSmoothingEnabled = false;
    rctx.drawImage(tmp, 0, 0, reliefCanvas.width, reliefCanvas.height);
  }

  function formatCellInfo(x, y) {
    var i = y * grid.cols + x;
    var where = grid.origin
      ? ' | E ' + fmt(grid.origin[0] + (x + 0.5) * grid.cellSize, 0) + ', N ' + fmt(grid.origin[1] - (y + 0.5) * grid.cellSize, 0)
      : '';
    return 'x ' + x + ', y ' + y + where +
      (grid.cells[i] === 0 ? ' | No-data (blocked)' : ' | elevation ' + fmt(grid.elevation[i], 2) + ' m' +
        (grid.cells[i] === 2 ? ' | prescribed reservoir (outside volume)' : ' | depth ' + fmt(sim.depth[i], 3) + ' m | speed proxy ' + fmt(sim.speed[i], 3) + ' m/s'));
  }

  function refreshReadout() {
    if (!sim) return;
    var s = sim.stats;
    $('elapsed').textContent = fmt(s.elapsed, 0) + ' s';
    $('targetReadout').textContent = fmt(sim.sea.targetLevel, 2) + ' m';
    $('levelReadout').textContent = fmt(sim.sea.level, 2) + ' m';
    var dockLevel = $('dockLevel');
    if (dockLevel) dockLevel.textContent = fmt(sim.sea.level, 2) + ' m';
    $('baselineReadout').textContent = grid.baseline !== null
      ? fmt(sim.sea.level-grid.baseline,2) + ' m relative to chart datum'
      : 'n/a (legacy grid)';
    $('volumeReadout').textContent = fmt(sim.totalVolume(), 0) + ' m3';
    $('initialReadout').textContent = fmt(s.initialVolume, 0) + ' m3';
    $('residualReadout').textContent = sim.massBalance().toExponential(2) + ' m3';
    $('addedReadout').textContent = fmt(s.sourceAdded, 0) + ' m3';
    $('removedReadout').textContent = fmt(s.sourceRemoved, 0) + ' m3';
    $('outReadout').textContent = fmt(s.boundaryOut, 0) + ' m3';
    $('dtReadout').textContent = fmt(s.lastDt, 2) + ' s';
    if (selected !== null && grid) {
      var x = selected % grid.cols;
      var y = Math.floor(selected / grid.cols);
      var info = formatCellInfo(x, y);
      $('cellReadout').textContent = info;
      var hoverEl = $('mapHoverCoord');
      if (hoverEl) hoverEl.textContent = info;
    }
  }

  function refreshLegend() {
    if (!grid) return;
    var box = $('legend');
    var mode = $('view').value;
    var low = mode === 'speed' ? '0' : fmt(grid.min, 1);
    var high = mode === 'speed' ? fmt(maxSpeed(), 2) : fmt(grid.max, 1);
    var gradient = mode === 'speed'
      ? 'linear-gradient(90deg, #4d782f, #ffb13c)'
      : 'linear-gradient(90deg, #34302c, #7fa07d, #c6c3a2)';
    box.innerHTML = '<div class="ramp" style="background:' + gradient + '"></div>' +
      '<div class="legend-row"><span>' + low + '</span><span>' + high + '</span></div>' +
      '<p class="legend-note">' + (mode === 'speed' ? 'Illustrative exchange-speed proxy (m/s); solver flux, not measured velocity' : 'Illustrative water shading and elevation (m); not calibrated optics') + '</p><p class="legend-note">Grey = no data (blocked); dark blue = prescribed reservoir. Cinematic shading is illustrative, not a forecast.</p>';
  }

  function setRunning(value) {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
    running = value;
    $('toggle').textContent = running ? 'Pause' : 'Run';
    if (running) {
      lastFrame = performance.now();
      lastPaint = 0;
      frameId = requestAnimationFrame(loop);
    }
  }

  function bind() {
    $('targetLevel').addEventListener('input', function () {
      $('targetValue').textContent = Number(this.value).toFixed(1);
      clearScenarioForManualChange();
    });
    $('riseRate').addEventListener('input', function () {
      $('riseValue').textContent = Number(this.value).toFixed(1);
      clearScenarioForManualChange();
    });
    $('scenarioPreset').addEventListener('change', function () { applyScenario(this.value); });
    $('playback').addEventListener('input', function () {
      $('playbackValue').textContent = String(Number(this.value).toFixed(0));
    });
    $('view').addEventListener('change', function () { draw(); refreshLegend(); });
    $('renderer').addEventListener('change', function () {
      setupRenderer();
      if (grid && sim) draw();
    });
    $('quality').addEventListener('change', function () {
      updateQualityProfile();
      if (grid && sim) draw();
    });
    $('mode').addEventListener('change', function () {
      if (!sim) return;
      setRunning(false);
      sim.reset(Number($('targetLevel').value), this.value);
      draw(); refreshReadout(); refreshLegend();
    });
    $('toggle').addEventListener('click', function () { setRunning(!running); });
    $('step').addEventListener('click', function () {
      if (!sim) return;
      setRunning(false);
      simulate(1);
      draw(); refreshReadout();
    });
    $('reset').addEventListener('click', function () {
      if (!sim) return;
      setRunning(false);
      var target = Number($('targetLevel').value);
      sim.reset(grid.baseline !== null ? grid.baseline : target, $('mode').value);
      sim.setTarget(target, $('mode').value);
      draw(); refreshReadout(); refreshLegend();
    });
    $('terrainPreset').addEventListener('change', function () {
      if (this.value !== 'custom') loadPreset(this.value);
    });
    $('terrainFile').addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = parseTerrain(JSON.parse(String(reader.result)), file.name);
          setRunning(false);
          loadSequence++;
          startTerrain(parsed, 'ocean');
          $('terrainPreset').value = 'custom';
        } catch (err) {
          alert('Could not import terrain: ' + err.message);
        }
      };
      reader.readAsText(file);
    });
    var mapZoom = 1, mapPanX = 0, mapPanY = 0, mapDrag = null, mapDragged = false;
    function applyMapTransform() {
      var box = $('mapTransform');
      if (box && box.style) {
        box.style.transform = 'translate(' + mapPanX.toFixed(1) + 'px,' + mapPanY.toFixed(1) + 'px) scale(' + mapZoom.toFixed(3) + ')';
      }
      var zr = $('mapZoomReadout');
      if (zr) zr.textContent = mapZoom.toFixed(1) + '×';
    }
    function setMapZoom(nextZoom) {
      mapZoom = Math.max(1, Math.min(6, Number(nextZoom) || 1));
      if (mapZoom <= 1.01) { mapZoom = 1; mapPanX = 0; mapPanY = 0; }
      applyMapTransform();
    }
    var mapViewport = $('mapViewport');
    if (mapViewport && mapViewport.addEventListener) {
      mapViewport.addEventListener('wheel', function (e) {
        e.preventDefault();
        setMapZoom(mapZoom * Math.exp(-Math.max(-200, Math.min(200, e.deltaY)) * 0.002));
      }, { passive: false });
      mapViewport.addEventListener('pointerdown', function (e) {
        if (e.button > 0 || mapZoom <= 1.01) return;
        mapDrag = { x: e.clientX, y: e.clientY, px: mapPanX, py: mapPanY };
        mapDragged = false;
      });
      mapViewport.addEventListener('pointermove', function (e) {
        if (mapDrag) {
          var dx = e.clientX - mapDrag.x, dy = e.clientY - mapDrag.y;
          if (Math.hypot(dx, dy) > 4) mapDragged = true;
          mapPanX = mapDrag.px + dx;
          mapPanY = mapDrag.py + dy;
          applyMapTransform();
          return;
        }
        if (!grid || !sim || !canvas.getBoundingClientRect) return;
        var rect = canvas.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) return;
        var hx = Math.floor((e.clientX - rect.left) / rect.width * grid.cols);
        var hy = Math.floor((e.clientY - rect.top) / rect.height * grid.rows);
        var hoverEl = $('mapHoverCoord');
        if (hoverEl && hx >= 0 && hy >= 0 && hx < grid.cols && hy < grid.rows) {
          hoverEl.textContent = formatCellInfo(hx, hy);
        }
      });
      var endPan = function () { mapDrag = null; };
      mapViewport.addEventListener('pointerup', endPan);
      mapViewport.addEventListener('pointercancel', endPan);
      mapViewport.addEventListener('keydown', function (e) {
        if (e.key === '+' || e.key === '=') { e.preventDefault(); setMapZoom(mapZoom * 1.3); }
        else if (e.key === '-') { e.preventDefault(); setMapZoom(mapZoom / 1.3); }
        else if (e.key === '0') { e.preventDefault(); setMapZoom(1); }
      });
    }
    var zoomInBtn = $('mapZoomIn'), zoomOutBtn = $('mapZoomOut'), zoomResetBtn = $('mapZoomReset');
    if (zoomInBtn && zoomInBtn.addEventListener) zoomInBtn.addEventListener('click', function () { setMapZoom(mapZoom * 1.35); });
    if (zoomOutBtn && zoomOutBtn.addEventListener) zoomOutBtn.addEventListener('click', function () { setMapZoom(mapZoom / 1.35); });
    if (zoomResetBtn && zoomResetBtn.addEventListener) zoomResetBtn.addEventListener('click', function () { setMapZoom(1); });

    canvas.addEventListener('click', function (event) {
      if (!grid || mapDragged) { mapDragged = false; return; }
      var rect = canvas.getBoundingClientRect();
      var x = Math.floor((event.clientX - rect.left) / rect.width * grid.cols);
      var y = Math.floor((event.clientY - rect.top) / rect.height * grid.rows);
      if (x < 0 || y < 0 || x >= grid.cols || y >= grid.rows) return;
      selected = y * grid.cols + x;
      draw(); refreshReadout();
    });
    window.__HIVETERRA_APP__ = {
      onInspectShown: function () { resizeCanvas(); draw(); },
      setMapZoom: setMapZoom,
      simulateContextLoss: function () {
        if (activeGpuCanvas && typeof activeGpuCanvas.dispatchEvent === 'function' && typeof Event === 'function') {
          var ev = new Event('webglcontextlost', { cancelable: true });
          activeGpuCanvas.dispatchEvent(ev);
          return true;
        }
        if (activeRenderer && typeof activeRenderer.onLost === 'function') {
          activeRenderer.onLost();
          return true;
        }
        return false;
      },
      getState: function () {
        return {
          running: running,
          mapZoom: mapZoom,
          project: grid ? grid.name : null,
          backend: activeRenderer ? activeRenderer.backend : 'classic',
          rendererName: activeRenderer ? activeRenderer.name : 'Canvas2D legacy fallback',
          renderStatus: lastRenderStatus,
          quality: renderProfile ? renderProfile.name : 'unknown',
          canvasWidth: canvas ? canvas.width : 0,
          canvasHeight: canvas ? canvas.height : 0,
          gpuCanvasWidth: activeGpuCanvas ? activeGpuCanvas.width : 0,
          gpuCanvasHeight: activeGpuCanvas ? activeGpuCanvas.height : 0,
          ledger: sim ? {
            elapsed: sim.stats.elapsed,
            level: sim.sea.level,
            targetLevel: sim.sea.targetLevel,
            totalVolume: sim.totalVolume(),
            initialVolume: sim.stats.initialVolume,
            sourceAdded: sim.stats.sourceAdded,
            sourceRemoved: sim.stats.sourceRemoved,
            boundaryOut: sim.stats.boundaryOut,
            residual: sim.massBalance()
          } : null
        };
      }
    };
    window.addEventListener('resize', function () { resizeCanvas(); draw(); });
    window.addEventListener('pagehide', function () {
      rendererToken++;
      if (tileLoader) tileLoader.cancelAll();
      if (activeRenderer) disposeRenderer(activeRenderer);
      activeRenderer = null;
    });
    window.addEventListener('pageshow', function () {
      if (!activeRenderer) setupRenderer();
    });
  }

  var loadSequence = 0;
  var presets = {
    lake: 'data/lake-michigan-illinois-beach.json',
    'lake-north': 'data/coastal-tiles/lake-michigan-illinois-beach-north.json',
    synthetic: 'data/synthetic-saddle.json'
  };
  var presetTileIds = {
    lake: 'il-beach-0-0',
    'lake-north': 'il-beach-0-1'
  };

  function updateTileCoverageNote(tileResult) {
    var el = $('tileCoverageReadout');
    if (!el) return;
    if (!tileResult || !tileLoader) {
      el.textContent = '';
      return;
    }
    var m = tileLoader.manifest;
    var meta = tileResult.meta;
    var seam = m.seamChecks && m.seamChecks[0];
    var seamText = seam ? (' Shared N=' + seam.seamNorthing + ' m seam verified (RMS ' + seam.rmsDiffMeters + ' m, max ' + seam.maxDiffMeters + ' m).') : '';
    var stats = tileLoader.getStats();
    el.textContent = 'Tile ' + meta.id + ' [' + meta.bounds.join(', ') + '] m · LOD 0 (' + meta.cellSize + ' m sim) separate from LOD 1 (40 m preview) · cache ' +
      Math.round(stats.cachedBytes / 1024) + '/' + Math.round(stats.maxCacheBytes / 1024) + ' KiB.' + seamText +
      ' Coverage note: 2012 NCMP WI tiles start north of 44.12° N; southern WI is not silently filled from NAVD88 land DEMs.';
  }

  function ensureTileLoader() {
    if (!Tiles) return Promise.resolve(null);
    if (tileLoader) return Promise.resolve(tileLoader);
    if (!tileManifestPromise) {
      tileManifestPromise = fetch('data/coastal-tiles/manifest.json').then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (rawManifest) {
        tileLoader = Tiles.createTileLoader(rawManifest, {
          baseUrl: 'data/',
          terrainParser: window.HiveTerraTerrain,
          solver: window.HiveTerraSolver,
          maxCacheBytes: 262144,
          maxCachedTiles: 4
        });
        return tileLoader;
      }).catch(function () {
        tileManifestPromise = null;
        return null;
      });
    }
    return tileManifestPromise;
  }

  function loadPreset(key) {
    if (!presets[key]) return;
    var sequence = ++loadSequence;
    setRunning(false);
    if (tileLoader) tileLoader.cancelAll();

    var tileId = presetTileIds[key];
    if (Tiles && tileId) {
      ensureTileLoader().then(function (loader) {
        if (sequence !== loadSequence) return null;
        if (loader) {
          return loader.loadSimulationTile(tileId).then(function (tileRes) {
            if (sequence !== loadSequence) return;
            startTerrain(tileRes.grid, 'lake');
            $('terrainPreset').value = key;
            updateTileCoverageNote(tileRes);
          });
        }
        return fetch(presets[key]).then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.json();
        }).then(function (raw) {
          if (sequence !== loadSequence) return;
          startTerrain(parseTerrain(raw, presets[key]), 'ocean');
          $('terrainPreset').value = key;
          updateTileCoverageNote(null);
        });
      }).catch(function (err) {
        if (sequence !== loadSequence || (err && err.name === 'AbortError')) return;
        alert('Unable to load terrain preset: ' + err.message + '. Open through a local static server.');
        if (!grid && key === 'lake') loadPreset('synthetic');
      });
      return;
    }

    fetch(presets[key]).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (raw) {
      if (sequence !== loadSequence) return;
      startTerrain(parseTerrain(raw, presets[key]), 'ocean');
      $('terrainPreset').value = key;
      updateTileCoverageNote(null);
    }).catch(function (err) {
      if (sequence !== loadSequence) return;
      alert('Unable to load terrain preset: ' + err.message + '. Open through a local static server.');
      if (!grid && key === 'lake') loadPreset('synthetic');
    });
  }
  function boot() {
    updateQualityProfile();
    setupRenderer();
    bind();
    var initialPreset = 'lake';
    try {
      if (typeof window !== 'undefined' && window.location && window.location.search) {
        var qs = new URLSearchParams(window.location.search);
        if (qs.get('terrain') && presets[qs.get('terrain')]) initialPreset = qs.get('terrain');
      }
    } catch (_) {}
    loadPreset(initialPreset);
  }

  boot();
}());
