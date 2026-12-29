/* Mission 018 standalone hydrodynamics laboratory browser controller.
   CPU-first pure numerical core, Canvas2D diagnostic diagnostics, synthetic only. */
(function () {
  'use strict';
  var H = window.HiveTerraHydro;
  if (!H) {
    var fail = document.getElementById('status');
    if (fail) fail.textContent = 'Hydrodynamics core failed to load.';
    return;
  }
  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('tankCanvas');
  var ctx = canvas.getContext('2d');
  var canvasWrap = $('canvasWrap');
  var tankSelect = $('tank');
  var resolutionSelect = $('resolution');
  var viewSelect = $('view');
  var frictionSelect = $('friction');
  var playbackSelect = $('playback');
  var vectorsInput = $('vectors');
  var toggleButton = $('toggle');
  var stepButton = $('step');
  var resetButton = $('reset');
  var statusEl = $('status');
  var dataCanvas = document.createElement('canvas');
  var dataCtx = dataCanvas.getContext('2d');
  var sim = null;
  var tankName = 'sill-overflow';
  var tankWidth = 2;
  var tankHeight = 1;
  var depthScale = 0.35;
  var bedMin = 0;
  var bedMax = 1;
  var running = true;
  var lastError = '';
  var frameId = 0;
  var lastFrame = 0;
  var lastPaint = 0;
  var drawCount = 0;

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function mix(a, b, t) { return a + (b - a) * t; }
  function fmt(value, digits) {
    if (!Number.isFinite(value)) return 'n/a';
    var abs = Math.abs(value);
    if (abs !== 0 && (abs < 1e-3 || abs >= 1e6)) return value.toExponential(2);
    return Number(value).toFixed(digits);
  }
  function rgb(r, g, b) { return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')'; }

  var LUT_SIZE = 192;
  function buildLut(stops, channel) {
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
  var LUT_DEPTH = buildLut([[0, [110, 221, 228]], [0.35, [37, 167, 196]], [0.7, [20, 104, 158]], [1, [5, 27, 65]]]);
  var LUT_SURFACE = buildLut([[0, [28, 87, 130]], [0.35, [31, 148, 164]], [0.65, [142, 196, 140]], [1, [245, 206, 124]]]);
  var LUT_MOMENTUM = buildLut([[0, [12, 45, 77]], [0.3, [21, 125, 165]], [0.65, [222, 191, 82]], [1, [244, 84, 48]]]);
  var LUT_TERRAIN = buildLut([[0, [48, 43, 36]], [0.45, [91, 79, 61]], [1, [158, 139, 108]]]);

  function tankAspect(tank) {
    return tank === 'sill-overflow' ? 2 : 1;
  }

  function rebuildSimulation() {
    tankName = tankSelect.value;
    var longSide = parseInt(resolutionSelect.value, 10) || 64;
    if (longSide < 48) longSide = 48;
    if (longSide > 128) longSide = 128;
    var aspect = tankAspect(tankName);
    var nx = longSide;
    var ny = Math.max(2, Math.round(longSide / aspect));
    var manning = Math.max(0, parseFloat(frictionSelect.value) || 0);
    var probe = H.createTank(tankName, { nx: nx, ny: ny });
    tankWidth = probe.width;
    tankHeight = probe.height;
    sim = H.createSimulation({
      nx: probe.nx, ny: probe.ny, dx: probe.dx, dy: probe.dy, g: probe.g,
      b: probe.b, h: probe.h, hu: probe.hu, hv: probe.hv,
      manning: manning, cfl: 0.45, maxSubsteps: 64, wetTolerance: 1e-6
    });
    depthScale = 0;
    bedMin = Infinity;
    bedMax = -Infinity;
    var probeCells = probe.nx * probe.ny;
    for (var i = 0; i < probeCells; i++) {
      if (probe.h[i] > depthScale) depthScale = probe.h[i];
      if (probe.b[i] < bedMin) bedMin = probe.b[i];
      if (probe.b[i] > bedMax) bedMax = probe.b[i];
    }
    if (!(depthScale > 0.01)) depthScale = 0.35;
    if (!(bedMax > bedMin)) bedMax = bedMin + 1e-6;
    dataCanvas.width = probe.nx;
    dataCanvas.height = probe.ny;
    lastError = '';
    resizeCanvas();
    draw();
    updateReadouts();
  }

  function resizeCanvas() {
    if (!sim) return;
    var hostW = canvasWrap && canvasWrap.clientWidth ? canvasWrap.clientWidth : 720;
    var dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    var width = Math.max(320, Math.min(1100, Math.round(hostW * dpr)));
    var height = Math.max(180, Math.round(width * tankHeight / tankWidth));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  }

  function cellColor(idx, ny, nx, view, maxSpeed) {
    var h = sim.h[idx];
    var b = sim.b[idx];
    if (h <= sim.wetTolerance) {
      var tb = clamp01((b - bedMin) / (bedMax - bedMin));
      var li = Math.min(LUT_SIZE - 1, Math.round(tb * (LUT_SIZE - 1)));
      return [LUT_TERRAIN[li * 3], LUT_TERRAIN[li * 3 + 1], LUT_TERRAIN[li * 3 + 2]];
    }
    var lut = LUT_DEPTH;
    var t = clamp01(h / depthScale);
    if (view === 'surface') {
      var eta = b + h;
      var eMin = bedMin;
      var eMax = bedMax + depthScale;
      t = clamp01((eta - eMin) / Math.max(1e-6, eMax - eMin));
      lut = LUT_SURFACE;
    } else if (view === 'momentum') {
      var speed = Math.sqrt(sim.hu[idx] * sim.hu[idx] + sim.hv[idx] * sim.hv[idx]) / h;
      t = maxSpeed > 1e-9 ? clamp01(speed / maxSpeed) : 0;
      lut = LUT_MOMENTUM;
    }
    var idxL = Math.min(LUT_SIZE - 1, Math.round(t * (LUT_SIZE - 1))) * 3;
    return [lut[idxL], lut[idxL + 1], lut[idxL + 2]];
  }

  function draw() {
    if (!sim) return;
    var nx = sim.nx, ny = sim.ny, n = sim.n;
    var view = viewSelect.value;
    var diag = sim.diagnostics();
    var maxSpeed = diag.peakSpeed;
    var image = dataCtx.createImageData(nx, ny);
    var data = image.data;
    for (var idx = 0; idx < n; idx++) {
      var color = cellColor(idx, ny, nx, view, maxSpeed);
      var row = ny - 1 - Math.floor(idx / nx);
      var col = idx % nx;
      var off = (row * nx + col) * 4;
      data[off] = color[0];
      data[off + 1] = color[1];
      data[off + 2] = color[2];
      data[off + 3] = 255;
    }
    dataCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(dataCanvas, 0, 0, canvas.width, canvas.height);

    // Closed wall boundary.
    ctx.strokeStyle = 'rgba(255, 210, 127, 0.85)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);

    if (vectorsInput.checked) {
      var stride = Math.max(1, Math.floor(Math.max(nx, ny) / 26));
      var cellW = canvas.width / nx;
      var cellH = canvas.height / ny;
      ctx.strokeStyle = 'rgba(196, 242, 255, 0.82)';
      ctx.fillStyle = 'rgba(196, 242, 255, 0.82)';
      ctx.lineWidth = Math.max(1, Math.min(2, cellW * stride * 0.08));
      for (var j = 0; j < ny; j += stride) {
        for (var i = 0; i < nx; i += stride) {
          var k = j * nx + i;
          var h = sim.h[k];
          if (h <= sim.wetTolerance) continue;
          var u = sim.hu[k] / h;
          var v = sim.hv[k] / h;
          var speed = Math.sqrt(u * u + v * v);
          if (speed < 1e-8) continue;
          var px = (i + 0.5) * cellW;
          var py = (ny - 1 - j + 0.5) * cellH;
          var len = Math.min(cellW * stride, cellH * stride) * 0.7 * (0.25 + 0.75 * clamp01(speed / Math.max(1e-9, maxSpeed)));
          var dx = (u / speed) * len;
          var dy = -(v / speed) * len;
          var tipX = px + dx;
          var tipY = py + dy;
          ctx.beginPath();
          ctx.moveTo(px - dx * 0.5, py - dy * 0.5);
          ctx.lineTo(tipX, tipY);
          var head = Math.max(2, len * 0.28);
          var ux = u / speed, uy = -v / speed;
          var px2 = -uy, py2 = ux;
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * head + px2 * head * 0.55, tipY - uy * head + py2 * head * 0.55);
          ctx.moveTo(tipX, tipY);
          ctx.lineTo(tipX - ux * head - px2 * head * 0.55, tipY - uy * head - py2 * head * 0.55);
          ctx.stroke();
        }
      }
    }
    drawCount++;
  }

  function updateReadouts() {
    if (!sim) return;
    var d = sim.diagnostics();
    var meta = H.TANK_META[tankName];
    var view = viewSelect.value;
    $('tankDescription').textContent = meta.name + ' — ' + meta.description + ' Synthetic educational tank only; not a real-world impact prediction.';
    if (d.unstable) {
      statusEl.textContent = 'Stability stop: ' + (d.stopReason || d.instability) + ' — state was not silently clamped; reset or choose another tank.';
      statusEl.dataset.state = 'error';
    } else if (lastError) {
      statusEl.textContent = 'Stopped: ' + lastError + ' — reset or choose another tank.';
      statusEl.dataset.state = 'error';
    } else {
      statusEl.textContent = (running ? 'Running' : 'Paused') + ' · synthetic shallow-water tank · stable · synthetic educational scenario, not a flood or tsunami forecast.';
      statusEl.dataset.state = 'ok';
    }
    $('elapsedReadout').textContent = fmt(d.elapsed, 3) + ' s simulated';
    $('dtReadout').textContent = fmt(d.lastDt, 5) + ' s (last) · CFL ' + fmt(d.lastCfl, 3) + ' / limit ' + fmt(d.cflLimit, 2) + ' · max ' + fmt(d.maxCflObserved, 3);
    $('playbackReadout').textContent = (parseFloat(playbackSelect.value) || 0) + '× real→simulated; numerical CFL timestep is independent';
    $('volumeReadout').textContent = fmt(d.volume, 4) + ' m³ (initial ' + fmt(d.initialVolume, 4) + ' m³)';
    $('ledgerReadout').textContent = 'boundaryOut ' + fmt(d.boundaryOut, 3) + ' m³ · source added ' + fmt(d.sourceAdded, 3) + ' / removed ' + fmt(d.sourceRemoved, 3) + ' · closed-wall residual ' + d.residual.toExponential(2) + ' m³';
    $('minDepthReadout').textContent = d.minDepth.toExponential(3) + ' m';
    $('peakSpeedReadout').textContent = fmt(d.peakSpeed, 4) + ' m/s';
    $('wetReadout').textContent = d.wetCells + ' cells · ' + fmt(100 * d.wetFraction, 1) + '% · ' + fmt(d.wetArea, 4) + ' m²';
    $('energyReadout').textContent = 'KE ' + fmt(d.kineticEnergy, 6) + ' · PE ' + fmt(d.potentialEnergy, 6) + ' · total ' + fmt(d.totalEnergy, 6) + ' (unit-density model energy; numerical/friction dissipation expected; not a forecast metric)';
    $('vectorReadout').textContent = 'Vectors show actual computed velocity (u, v) = (hu/h, hv/h) on wet cells only, scaled to current peak speed ' + fmt(d.peakSpeed, 4) + ' m/s. View: ' + view + '.';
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
      lastError = '';
      return result;
    } catch (err) {
      lastError = err.message || String(err);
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
    var playback = Math.max(0.05, Math.min(8, parseFloat(playbackSelect.value) || 1));
    var result = stepSim(realDt * playback);
    if (!result) {
      setRunning(false);
      return;
    }
    draw();
    updateReadouts();
  }

  function bindEvents() {
    tankSelect.addEventListener('change', function () { rebuildSimulation(); });
    resolutionSelect.addEventListener('change', function () { rebuildSimulation(); });
    frictionSelect.addEventListener('change', function () { rebuildSimulation(); });
    viewSelect.addEventListener('change', function () { draw(); updateReadouts(); });
    vectorsInput.addEventListener('change', function () { draw(); });
    playbackSelect.addEventListener('change', function () { updateReadouts(); });
    toggleButton.addEventListener('click', function () { setRunning(!running); });
    stepButton.addEventListener('click', function () {
      setRunning(false);
      stepSim(0.05);
      draw();
      updateReadouts();
    });
    resetButton.addEventListener('click', function () {
      if (!sim) return;
      sim.reset();
      lastError = '';
      draw();
      updateReadouts();
    });
    window.addEventListener('resize', function () { resizeCanvas(); draw(); updateReadouts(); });
    window.addEventListener('pagehide', function () { if (frameId) cancelAnimationFrame(frameId); });
  }

  function applyQuery() {
    try {
      var qs = new URLSearchParams(window.location.search || '');
      var tank = qs.get('tank');
      if (tank && H.TANK_META[tank]) tankSelect.value = tank;
      var res = qs.get('res');
      if (res && ['48', '64', '96', '128'].indexOf(res) !== -1) resolutionSelect.value = res;
      var view = qs.get('view');
      if (view && ['depth', 'surface', 'momentum'].indexOf(view) !== -1) viewSelect.value = view;
      if (qs.get('paused') === '1') running = false;
    } catch (err) { /* ignore query parsing */ }
  }

  function getState() {
    var d = sim ? sim.diagnostics() : null;
    return {
      ready: document.body.dataset.ready === 'true',
      running: running,
      tank: tankName,
      view: viewSelect.value,
      resolution: sim ? { longSide: parseInt(resolutionSelect.value, 10) || 64, nx: sim.nx, ny: sim.ny, dx: sim.dx, dy: sim.dy } : null,
      playback: parseFloat(playbackSelect.value) || 1,
      manning: sim ? sim.manning : 0,
      cells: sim ? sim.n : 0,
      diagnostics: d,
      lastError: lastError,
      drawCount: drawCount,
      backend: 'CPU Canvas2D diagnostic',
      syntheticOnly: true
    };
  }

  function init() {
    applyQuery();
    toggleButton.textContent = running ? 'Pause' : 'Start';
    bindEvents();
    rebuildSimulation();
    window.__HIVETERRA_HYDRO__ = {
      getState: getState,
      setTank: function (name) {
        if (!H.TANK_META[name]) return false;
        tankSelect.value = name;
        rebuildSimulation();
        return true;
      },
      setResolution: function (value) {
        var s = String(value);
        if (['48', '64', '96', '128'].indexOf(s) === -1) return false;
        resolutionSelect.value = s;
        rebuildSimulation();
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
        draw();
        updateReadouts();
        return getState();
      },
      step: function (dt) {
        setRunning(false);
        var r = stepSim(Number.isFinite(dt) ? dt : 0.05);
        draw();
        updateReadouts();
        return { result: r, state: getState() };
      },
      advanceTo: function (target) {
        setRunning(false);
        if (!sim) return { advanced: false, error: 'No simulation' };
        try {
          if (target < sim.stats.elapsed) return { advanced: false, error: 'Target before elapsed' };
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
    };
    document.body.dataset.ready = 'true';
    lastFrame = performance.now();
    frameId = window.requestAnimationFrame(loop);
  }

  init();
}());
