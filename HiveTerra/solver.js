(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraSolver = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function numericArray(value) {
    return Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
  }

  function validate(data) {
    if (!data || typeof data !== 'object') throw new Error('Terrain data must be an object.');
    var cols = Number(data.cols);
    var rows = Number(data.rows);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 3 || rows < 3) {
      throw new Error('cols and rows must be integers of at least 3.');
    }
    if (!numericArray(data.elevation) || data.elevation.length !== cols * rows) {
      throw new Error('elevation must contain cols * rows entries.');
    }
    if (typeof data.cellSize !== 'number' || !Number.isFinite(data.cellSize) || data.cellSize <= 0) {
      throw new Error('cellSize must be a positive finite number of metres.');
    }
    var n = cols * rows;
    var elevation = new Float64Array(n);
    var inside = new Uint8Array(n);
    var mask = data.mask;
    var cellType = data.cellType;
    var explicitCells = cellType !== undefined;
    var cells = new Uint8Array(n);
    if (explicitCells && (mask !== undefined || !numericArray(cellType) || cellType.length !== n)) {
      throw new Error('cellType must have cols * rows entries and cannot accompany legacy mask.');
    }
    if (mask !== undefined && (!numericArray(mask) || mask.length !== n)) {
      throw new Error('mask must contain cols * rows entries when provided.');
    }
    var interior = 0;
    for (var i = 0; i < n; i++) {
      var e = data.elevation[i];
      if (explicitCells) {
        var type = cellType[i];
        if (type !== 0 && type !== 1 && type !== 2) throw new Error('cellType must be 0, 1 or 2.');
        if (type === 0) {
          if (e !== null) throw new Error('No-data elevation must be null.');
          cells[i] = 0;
          continue;
        }
        cells[i] = type;
      } else {
        if (mask !== undefined && mask[i] !== 0 && mask[i] !== 1) {
          throw new Error('mask[' + i + '] must be 0 or 1.');
        }
        cells[i] = mask === undefined || mask[i] === 1 ? 1 : 2;
      }
      if (typeof e !== 'number' || !Number.isFinite(e)) throw new Error('elevation[' + i + '] must be finite.');
      elevation[i] = e;
      inside[i] = cells[i] === 1 ? 1 : 0;
      if (inside[i]) interior++;
    }
    if (interior === 0) throw new Error('Terrain has no cells inside the domain.');
    return { cols: cols, rows: rows, cellSize: data.cellSize, elevation: elevation, inside: inside, cells: cells, explicitCells: explicitCells };
  }

  function createSimulation(data, options) {
    var domain = validate(data);
    var opts = options || {};
    var cols = domain.cols;
    var rows = domain.rows;
    var dx = domain.cellSize;
    var area = dx * dx;
    var elev = domain.elevation;
    var inside = domain.inside;
    var cells = domain.cells;
    var n = cols * rows;
    var minDepth = opts.minDepth > 0 ? opts.minDepth : 1e-4;
    var maxDepth = opts.maxDepth > 0 ? opts.maxDepth : 400;
    var maxDt = opts.maxDt > 0 ? opts.maxDt : 10;
    var maxSubsteps = opts.maxSubsteps > 0 ? opts.maxSubsteps : 20;
    var exchange = opts.exchange > 0 ? opts.exchange : 0.05;
    var buildup = opts.buildup >= 0 ? opts.buildup : 0.05;
    var buildMode = domain.explicitCells || opts.mode === 'lake' ? 'lake' : 'ocean';
    if (domain.explicitCells && opts.mode === 'ocean') throw new Error('Explicit regional grid requires lake mode.');
    var buildTarget = Number.isFinite(opts.targetLevel) ? opts.targetLevel : 0;
    var water = new Float64Array(n);
    var depth = new Float32Array(n);
    var speed = new Float32Array(n);
    var sea = { mode: buildMode, targetLevel: buildTarget, level: 0 };
    var stats = {
      steps: 0, elapsed: 0, sourceAdded: 0, sourceRemoved: 0, boundaryOut: 0,
      initialVolume: 0, lastDt: 0, lastIterations: 0, lastConverged: true,
      lastInflow: 0, lastOutflow: 0
    };

    function isLand(i) { return inside[i] === 1; }
    function totalVolume() {
      var sum = 0;
      for (var i = 0; i < n; i++) if (inside[i] === 1) sum += water[i];
      return sum * area;
    }
    function isBoundary(i) {
      var x = i % cols;
      var y = (i - x) / cols;
      if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) return true;
      return cells[i - 1] === 2 || cells[i + 1] === 2 || cells[i - cols] === 2 || cells[i + cols] === 2;
    }
    // In lake mode zero-mask cells are a prescribed reservoir, not simulated
    // volume. Their bed height is a sill: a fallen reservoir cannot pull water
    // uphill/out through a dry sill. Ocean mode keeps the open-domain edge.
    function lakeSill(i) {
      var x = i % cols, y = Math.floor(i / cols), sill = Infinity;
      if (x > 0 && cells[i - 1] === 2) sill = Math.min(sill, elev[i - 1]);
      if (x < cols - 1 && cells[i + 1] === 2) sill = Math.min(sill, elev[i + 1]);
      if (y > 0 && cells[i - cols] === 2) sill = Math.min(sill, elev[i - cols]);
      if (y < rows - 1 && cells[i + cols] === 2) sill = Math.min(sill, elev[i + cols]);
      return sill;
    }
    function applySource(h) {
      var lake = sea.mode === 'lake';
      var cap = buildup > 0 && Number.isFinite(h) ? buildup * h / area : Infinity;
      for (var i = 0; i < n; i++) {
        if (!isLand(i)) continue;
        var level = sea.level;
        if (lake) {
          var sill = lakeSill(i);
          if (!Number.isFinite(sill)) continue;
          // Below a source sill only draining down to the sill is possible.
          if (level <= sill) {
            var drainFloor = Math.max(0, Math.min(maxDepth, sill - elev[i]));
            var beforeDrain = water[i];
            water[i] -= Math.min(Math.max(0, water[i] - drainFloor), cap);
            stats.sourceRemoved += (beforeDrain - water[i]) * area;
            continue;
          }
        } else if (!isBoundary(i)) continue;
        var want = Math.max(0, Math.min(maxDepth, level - elev[i]));
        var before = water[i];
        var change = Math.max(-cap, Math.min(cap, want - before));
        water[i] = before + change;
        var actual = (water[i] - before) * area;
        if (actual >= 0) stats.sourceAdded += actual;
        else stats.sourceRemoved -= actual;
      }
    }
    function setTarget(level, mode) {
      if (Number.isFinite(level)) sea.targetLevel = level;
      if (mode === 'ocean' && domain.explicitCells) throw new Error('Explicit regional grid requires lake mode.');
      if (mode === 'ocean' || mode === 'lake') sea.mode = mode;
    }
    function setLevel(level) {
      if (Number.isFinite(level)) sea.level = level;
    }
    function refreshDepth() {
      for (var i = 0; i < n; i++) depth[i] = isLand(i) ? water[i] : 0;
    }
    function massBalance() {
      return totalVolume() - (stats.initialVolume + stats.sourceAdded -
        stats.sourceRemoved - stats.boundaryOut);
    }
    // Initialize a connected lake surface at the declared scenario baseline.
    // Flood-fill only below-level, valid cells reachable from a wet prescribed
    // reservoir through four faces. Isolated depressions and no-data stay dry.
    function fillConnectedLake() {
      var visited = new Uint8Array(n), queue = new Int32Array(n), tail = 0;
      function offer(i) {
        if (visited[i] || cells[i] === 0 || elev[i] >= sea.level) return;
        visited[i] = 1;
        queue[tail++] = i;
        if (isLand(i)) water[i] = Math.min(maxDepth, sea.level - elev[i]);
      }
      for (var i = 0; i < n; i++) if (cells[i] === 2) offer(i);
      for (var head = 0; head < tail; head++) {
        i = queue[head];
        var x = i % cols, y = Math.floor(i / cols);
        if (x > 0) offer(i - 1);
        if (x < cols - 1) offer(i + 1);
        if (y > 0) offer(i - cols);
        if (y < rows - 1) offer(i + cols);
      }
    }
    function reset(targetLevel, mode) {
      if (domain.explicitCells && mode === 'ocean') throw new Error('Explicit regional grid requires lake mode.');
      water.fill(0);
      speed.fill(0);
      var level = Number.isFinite(targetLevel) ? targetLevel : sea.targetLevel;
      sea.targetLevel = level;
      sea.level = level;
      sea.mode = mode === 'ocean' || mode === 'lake' ? mode : buildMode;
      stats.steps = 0;
      stats.elapsed = 0;
      stats.sourceAdded = 0;
      stats.sourceRemoved = 0;
      stats.boundaryOut = 0;
      stats.lastDt = 0;
      stats.lastIterations = 0;
      stats.lastConverged = true;
      stats.lastInflow = 0;
      stats.lastOutflow = 0;
      if (domain.explicitCells) fillConnectedLake();
      applySource(Infinity);
      // Initial reservoir fill is the baseline, not subsequent source inflow.
      stats.initialVolume = totalVolume();
      stats.sourceAdded = 0;
      stats.sourceRemoved = 0;
      refreshDepth();
    }
    function cflLimit() {
      var hMax = minDepth;
      for (var i = 0; i < n; i++) {
        if (!isLand(i)) continue;
        hMax = Math.max(hMax, water[i]);
        if (sea.mode === 'ocean' ? isBoundary(i) : lakeSill(i) < sea.level) {
          hMax = Math.max(hMax, Math.min(maxDepth, sea.level - elev[i]));
        }
      }
      return Math.min(maxDt, 0.35 * dx / Math.sqrt(9.81 * hMax));
    }

    reset(buildTarget, buildMode);

    // Explicit illustrative four-neighbour exchange. Each unordered face is
    // visited once, high free-surface to low; dry cells above the donor surface
    // are barriers. Stage candidate volumes, then limit aggregate donor demand
    // and receiver capacity before committing equal/opposite transfers.
    // This conserves volume but is not a momentum-solving shallow-water model.
    var east = new Float64Array(n), south = new Float64Array(n);
    var demand = new Float64Array(n), arriving = new Float64Array(n);
    var donorScale = new Float64Array(n), receiverScale = new Float64Array(n);
    var delta = new Float64Array(n), throughput = new Float64Array(n);
    function substep(dt) {
      east.fill(0); south.fill(0); demand.fill(0); arriving.fill(0);
      delta.fill(0); throughput.fill(0);
      function proposal(a, b) {
        if (!isLand(a) || !isLand(b)) return 0;
        var sa = elev[a] + water[a], sb = elev[b] + water[b];
        if (sa === sb) return 0;
        var from = sa > sb ? a : b, to = from === a ? b : a;
        if (water[from] <= minDepth || water[to] >= maxDepth) return 0;
        var head = (elev[from] + water[from]) - (elev[to] + water[to]);
        if (head <= 0) return 0;
        // Illustrative weir-style transfer, capped at pairwise equalization.
        var amount = Math.min(dx * (1 / 3) * Math.pow(head, 1.5) *
          Math.sqrt(2 * 9.81) * exchange * dt, head * area / 2);
        demand[from] += amount;
        return from === a ? amount : -amount;
      }
      function eachFace(callback) {
        for (var i = 0; i < n; i++) {
          if (i % cols < cols - 1) callback(i, i + 1, east);
          if (i + cols < n) callback(i, i + cols, south);
        }
      }
      eachFace(function (a, b, face) { face[a] = proposal(a, b); });
      for (var i = 0; i < n; i++) {
        donorScale[i] = demand[i] > 0 ? Math.min(1, water[i] * area / demand[i]) : 1;
      }
      eachFace(function (a, b, face) {
        var v = face[a];
        if (v === 0) return;
        var from = v > 0 ? a : b, to = v > 0 ? b : a;
        v *= donorScale[from];
        face[a] = v;
        arriving[to] += Math.abs(v);
      });
      for (i = 0; i < n; i++) {
        receiverScale[i] = arriving[i] > 0 ? Math.min(1,
          Math.max(0, maxDepth - water[i]) * area / arriving[i]) : 1;
      }
      var exchanged = 0;
      eachFace(function (a, b, face) {
        var v = face[a];
        if (v === 0) return;
        var from = v > 0 ? a : b, to = v > 0 ? b : a;
        var amount = Math.abs(v) * receiverScale[to];
        delta[from] -= amount; delta[to] += amount;
        throughput[from] += amount; throughput[to] += amount;
        exchanged += amount;
      });
      for (i = 0; i < n; i++) {
        if (!isLand(i)) continue;
        // Bounds already hold mathematically; clamp only floating-point noise.
        water[i] = Math.max(0, Math.min(maxDepth, water[i] + delta[i] / area));
        speed[i] = throughput[i] / (dt * dx * Math.max(minDepth, water[i]));
      }
      stats.lastInflow = exchanged;
      stats.lastOutflow = exchanged;
      stats.lastIterations = 1;
      stats.lastConverged = true;
    }

    // Optional rise rate is metres per simulated hour, applied only to the
    // time actually integrated. Playback controls requested time, not physics.
    function step(dtRequested, riseRate) {
      var requested = dtRequested === undefined ? cflLimit() : dtRequested;
      if (!Number.isFinite(requested) || requested <= 0) return 0;
      var done = 0, sub = 0;
      while (done < requested - 1e-12 && sub < maxSubsteps) {
        var h = Math.min(cflLimit(), requested - done);
        if (!(h > 0) || !Number.isFinite(h)) break;
        if (Number.isFinite(riseRate) && riseRate >= 0) {
          var change = riseRate * h / 3600;
          if (sea.level < sea.targetLevel) sea.level = Math.min(sea.targetLevel, sea.level + change);
          else if (sea.level > sea.targetLevel) sea.level = Math.max(sea.targetLevel, sea.level - change);
        }
        applySource(h);
        substep(h);
        done += h;
        sub++;
      }
      stats.steps++;
      stats.elapsed += done;
      stats.lastDt = done;
      refreshDepth();
      return done;
    }

    return {
      cols: cols, rows: rows, cellSize: dx, minDepth: minDepth,
      water: water, depth: depth, speed: speed, sea: sea, stats: stats,
      totalVolume: totalVolume, massBalance: massBalance, setTarget: setTarget, setLevel: setLevel,
      reset: reset, step: step, cflLimit: cflLimit
    };
  }

  return { validate: validate, createSimulation: createSimulation };
}));
