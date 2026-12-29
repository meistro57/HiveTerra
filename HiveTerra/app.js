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
  var selected = null;
  var offscreen = document.createElement('canvas');

  function fmt(value, digits) {
    if (!Number.isFinite(value)) return 'n/a';
    return Number(value).toLocaleString(undefined, { maximumFractionDigits: digits === undefined ? 2 : digits });
  }

  function minMax(elevation, inside) {
    var lo = Infinity;
    var hi = -Infinity;
    for (var i = 0; i < elevation.length; i++) {
      if (!inside[i]) continue;
      if (elevation[i] < lo) lo = elevation[i];
      if (elevation[i] > hi) hi = elevation[i];
    }
    return { min: lo, max: hi };
  }

  function parseTerrain(raw, label) {
    if (!raw || typeof raw !== 'object') throw new Error('Terrain JSON must be an object.');
    if (raw.format !== 'hiveterra-grid-v1') throw new Error('format must be hiveterra-grid-v1.');
    if (raw.units !== 'm') throw new Error('units must be m (metres).');
    if (typeof raw.verticalDatum !== 'string' || raw.verticalDatum.trim() === '') {
      throw new Error('verticalDatum metadata is required.');
    }
    var data = { cols: raw.cols, rows: raw.rows, cellSize: raw.cellSize, elevation: raw.elevation, mask: raw.mask };
    var checked = window.HiveTerraSolver.validate(data);
    var range = minMax(checked.elevation, checked.inside);
    return {
      name: raw.name || label || 'unnamed grid',
      units: raw.units,
      verticalDatum: raw.verticalDatum,
      note: raw.note || '',
      cols: checked.cols,
      rows: checked.rows,
      cellSize: checked.cellSize,
      elevation: checked.elevation,
      inside: checked.inside,
      min: range.min,
      max: range.max
    };
  }

  function defaultTarget(terrain) {
    return Math.round(((terrain.min + terrain.max) / 2) * 10) / 10;
  }

  function setRange(id, value) {
    var input = $(id);
    var min = Number(input.min);
    var max = Number(input.max);
    input.value = String(Math.max(min, Math.min(max, value)));
  }

  function startTerrain(terrain, mode) {
    grid = terrain;
    var target = defaultTarget(terrain);
    var modeValue = mode === 'lake' ? 'lake' : 'ocean';
    sim = window.HiveTerraSolver.createSimulation(terrain, {
      cellSize: terrain.cellSize,
      mode: modeValue,
      targetLevel: target,
      minDepth: 1e-4,
      maxDepth: 400,
      maxDt: 10,
      maxIterations: 1200,
      maxSubsteps: 20,
      exchange: 0.05,
      buildup: 0.05
    });
    sim.reset(target, modeValue);
    selected = null;
    $('projectReadout').textContent = terrain.name + ' | ' + terrain.verticalDatum;
    $('mode').value = modeValue;
    setRange('targetLevel', target);
    $('targetValue').textContent = target.toFixed(1);
    resizeCanvas();
    draw();
    refreshReadout();
    refreshLegend();
  }

  function resizeCanvas() {
    var host = canvas.parentElement;
    var width = Math.max(320, Math.floor(host.clientWidth - 1));
    var ratio = canvas.height / canvas.width;
    canvas.width = width;
    canvas.height = Math.max(300, Math.round(width * ratio));
  }

  function updateLevel(dt) {
    if (!sim) return;
    var target = Number($('targetLevel').value);
    var risePerHour = Number($('riseRate').value);
    sim.setTarget(target, $('mode').value);
    var delta = risePerHour * dt / 3600;
    var level = sim.sea.level;
    if (level < target) level = Math.min(target, level + delta);
    else if (level > target) level = Math.max(target, level - delta);
    sim.setLevel(level);
  }

  function simulate(realDt) {
    if (!sim) return false;
    var playback = Number($('playback').value);
    var requested = Math.min(realDt * playback, 30);
    return sim.step(requested) > 0;
  }

  function loop(now) {
    if (!running || !sim) return;
    var realDt = Math.min(0.05, (now - lastFrame) / 1000 || 0);
    lastFrame = now;
    updateLevel(realDt);
    simulate(realDt);
    draw();
    refreshReadout();
    requestAnimationFrame(loop);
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

  function draw() {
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
          image.data[idx] = 8; image.data[idx + 1] = 39; image.data[idx + 2] = 61; image.data[idx + 3] = 255;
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
    drawContour();
    if (selected !== null) {
      var cw = w / grid.cols;
      var ch = h / grid.rows;
      var sx = (selected % grid.cols) * cw;
      var sy = Math.floor(selected / grid.cols) * ch;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 1, sy + 1, cw - 2, ch - 2);
    }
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

  function refreshReadout() {
    if (!sim) return;
    var s = sim.stats;
    $('elapsed').textContent = fmt(s.elapsed, 0) + ' s';
    $('targetReadout').textContent = fmt(sim.sea.targetLevel, 2) + ' m';
    $('levelReadout').textContent = fmt(sim.sea.level, 2) + ' m';
    $('volumeReadout').textContent = fmt(sim.totalVolume(), 0) + ' m3';
    $('addedReadout').textContent = fmt(s.sourceAdded, 0) + ' m3';
    $('removedReadout').textContent = fmt(s.sourceRemoved, 0) + ' m3';
    $('outReadout').textContent = fmt(s.boundaryOut, 0) + ' m3';
    $('dtReadout').textContent = fmt(s.lastDt, 2) + ' s';
    if (selected !== null && grid) {
      var x = selected % grid.cols;
      var y = Math.floor(selected / grid.cols);
      var i = y * grid.cols + x;
      $('cellReadout').textContent = 'x ' + x + ', y ' + y + ' | elevation ' + fmt(grid.elevation[i], 2) + ' m | depth ' + fmt(sim.depth[i], 3) + ' m | speed ' + fmt(sim.speed[i], 3) + ' m/s';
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
      '<p class="legend-note">' + (mode === 'speed' ? 'Exchange-derived speed (m/s)' : 'Elevation or water depth (m)') + '</p>';
  }

  function setRunning(value) {
    running = value;
    $('toggle').textContent = running ? 'Pause' : 'Run';
    if (running) {
      lastFrame = performance.now();
      requestAnimationFrame(loop);
    }
  }

  function bind() {
    $('targetLevel').addEventListener('input', function () {
      $('targetValue').textContent = Number(this.value).toFixed(1);
    });
    $('riseRate').addEventListener('input', function () {
      $('riseValue').textContent = Number(this.value).toFixed(1);
    });
    $('playback').addEventListener('input', function () {
      $('playbackValue').textContent = String(Number(this.value).toFixed(0));
    });
    $('view').addEventListener('change', function () { draw(); refreshLegend(); });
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
      updateLevel(1);
      sim.step(1);
      draw(); refreshReadout();
    });
    $('reset').addEventListener('click', function () {
      if (!sim) return;
      setRunning(false);
      sim.reset(Number($('targetLevel').value), $('mode').value);
      draw(); refreshReadout(); refreshLegend();
    });
    $('terrainFile').addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = parseTerrain(JSON.parse(String(reader.result)), file.name);
          setRunning(false);
          startTerrain(parsed, 'ocean');
        } catch (err) {
          alert('Could not import terrain: ' + err.message);
        }
      };
      reader.readAsText(file);
    });
    canvas.addEventListener('click', function (event) {
      if (!grid) return;
      var rect = canvas.getBoundingClientRect();
      var x = Math.floor((event.clientX - rect.left) / rect.width * grid.cols);
      var y = Math.floor((event.clientY - rect.top) / rect.height * grid.rows);
      if (x < 0 || y < 0 || x >= grid.cols || y >= grid.rows) return;
      selected = y * grid.cols + x;
      draw(); refreshReadout();
    });
    window.addEventListener('resize', function () { resizeCanvas(); draw(); });
  }

  function boot() {
    bind();
    fetch('data/synthetic-saddle.json').then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (raw) {
      startTerrain(parseTerrain(raw, 'data/synthetic-saddle.json'), 'ocean');
    }).catch(function () {
      var inline = window.HIVETERRA_FALLBACK_TERRAIN;
      if (inline) startTerrain(parseTerrain(inline, 'inline-synthetic-saddle'), 'ocean');
      else alert('Unable to load local demo terrain. Open through a local static server.');
    });
  }

  boot();
}());
