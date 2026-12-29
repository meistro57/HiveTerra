(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraSolver = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function validate(data) {
    if (!data || typeof data !== 'object') throw new Error('Terrain data must be an object.');
    var cols = Number(data.cols);
    var rows = Number(data.rows);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 3 || rows < 3) {
      throw new Error('cols and rows must be integers of at least 3.');
    }
    if (!Array.isArray(data.elevation) || data.elevation.length !== cols * rows) {
      throw new Error('elevation must contain cols * rows entries.');
    }
    if (typeof data.cellSize !== 'number' || !Number.isFinite(data.cellSize) || data.cellSize <= 0) {
      throw new Error('cellSize must be a positive finite number of metres.');
    }
    var n = cols * rows;
    var elevation = new Float64Array(n);
    var inside = new Uint8Array(n);
    var mask = data.mask;
    if (mask !== undefined && (!Array.isArray(mask) || mask.length !== n)) {
      throw new Error('mask must contain cols * rows entries when provided.');
    }
    var interior = 0;
    for (var i = 0; i < n; i++) {
      var e = Number(data.elevation[i]);
      if (!Number.isFinite(e)) throw new Error('elevation[' + i + '] must be finite.');
      elevation[i] = e;
      inside[i] = (mask === undefined || Number(mask[i]) !== 0) ? 1 : 0;
      if (inside[i]) interior++;
    }
    if (interior === 0) throw new Error('Terrain has no cells inside the domain.');
    return { cols: cols, rows: rows, cellSize: data.cellSize, elevation: elevation, inside: inside };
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
    var n = cols * rows;
    var minDepth = opts.minDepth > 0 ? opts.minDepth : 1e-4;
    var maxDepth = opts.maxDepth > 0 ? opts.maxDepth : 400;
    var maxDt = opts.maxDt > 0 ? opts.maxDt : 10;
    var maxIterations = opts.maxIterations > 0 ? opts.maxIterations : 1200;
    var maxSubsteps = opts.maxSubsteps > 0 ? opts.maxSubsteps : 20;
    var exchange = opts.exchange > 0 ? opts.exchange : 0.05;
    var buildup = opts.buildup >= 0 ? opts.buildup : 0.05;
    var buildMode = opts.mode === 'lake' ? 'lake' : 'ocean';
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
      return inside[i - 1] === 0 || inside[i + 1] === 0 || inside[i - cols] === 0 || inside[i + cols] === 0;
    }
    function touchesSource(i) {
      var x = i % cols;
      var y = (i - x) / cols;
      if (x > 0 && inside[i - 1] === 0 && elev[i - 1] < sea.level) return true;
      if (x < cols - 1 && inside[i + 1] === 0 && elev[i + 1] < sea.level) return true;
      if (y > 0 && inside[i - cols] === 0 && elev[i - cols] < sea.level) return true;
      if (y < rows - 1 && inside[i + cols] === 0 && elev[i + cols] < sea.level) return true;
      return false;
    }
    function applySource(h) {
      var lake = sea.mode === 'lake';
      var added = 0;
      var removed = 0;
      var cap = buildup > 0 ? buildup * h / area : Infinity;
      for (var i = 0; i < n; i++) {
        if (inside[i] !== 1) continue;
        var exposed = lake ? touchesSource(i) : isBoundary(i);
        if (!exposed || elev[i] >= sea.level) continue;
        var want = Math.min(maxDepth, sea.level - elev[i]);
        if (want > water[i]) {
          var add = Math.min(want - water[i], cap);
          added += add * area;
          water[i] += add;
        }
        if (want < water[i]) {
          var remove = Math.min(water[i] - want, cap);
          removed += remove * area;
          water[i] -= remove;
        }
      }
      stats.sourceAdded += added;
      stats.sourceRemoved += removed;
    }
    function setTarget(level, mode) {
      if (Number.isFinite(level)) sea.targetLevel = level;
      if (mode === 'ocean' || mode === 'lake') sea.mode = mode;
    }
    function setLevel(level) {
      if (Number.isFinite(level)) sea.level = level;
    }
    function reset(targetLevel, mode) {
      water.fill(0);
      depth.fill(0);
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
      applySource(Infinity);
      stats.initialVolume = totalVolume();
    }
    function cflLimit() {
      var hMax = minDepth;
      var sourceDepth = 0;
      for (var i = 0; i < n; i++) {
        if (inside[i] === 1 && water[i] > hMax) hMax = water[i];
        if (inside[i] === 0 && sea.level - elev[i] > sourceDepth) sourceDepth = sea.level - elev[i];
      }
      var wave = Math.sqrt(9.81 * hMax) + Math.sqrt(9.81 * Math.max(0, sourceDepth));
      return wave > 0 ? Math.min(maxDt, 0.35 * dx / wave) : maxDt;
    }

    sea.level = sea.targetLevel;
    applySource(Infinity);
    stats.initialVolume = totalVolume();

    function substep(dt) {
      var wetIndices = [];
      var wetIndex = new Uint8Array(n);
      var eta = new Float64Array(n);
      var flood = new Float64Array(n);
      var outflowRate = new Float64Array(n);
      var inflowRate = new Float64Array(n);
      var velocityX = new Float64Array(n);
      var velocityY = new Float64Array(n);
      var iteration = 0;
      var changed = false;
      var maxDelta = 0;
      var i, wi, r, er, rx, ry, wc;
      var cx, cy, targets, weights, total, cand, k, w, fill, fillVolume, out;

      for (i = 0; i < n; i++) {
        if (inside[i] === 1) {
          if (water[i] > minDepth) {
            wetIndices.push(i);
            wetIndex[i] = 1;
            eta[i] = elev[i] + water[i];
          } else {
            eta[i] = -Infinity;
          }
          flood[i] = eta[i];
        } else {
          eta[i] = elev[i] < sea.level ? sea.level : -Infinity;
          flood[i] = eta[i];
        }
      }

      for (iteration = 0; iteration < maxIterations; iteration++) {
        changed = false;
        maxDelta = 0;
        for (wi = 0; wi < wetIndices.length; wi++) {
          r = wetIndices[wi];
          er = eta[r];
          rx = r % cols;
          ry = (r - rx) / cols;
          if (rx > 0 && isLand(r - 1) && wetIndex[r - 1] === 0 && er > flood[r - 1]) {
            if (er - flood[r - 1] > maxDelta) maxDelta = er - flood[r - 1];
            flood[r - 1] = er;
            changed = true;
          }
          if (rx < cols - 1 && isLand(r + 1) && wetIndex[r + 1] === 0 && er > flood[r + 1]) {
            if (er - flood[r + 1] > maxDelta) maxDelta = er - flood[r + 1];
            flood[r + 1] = er;
            changed = true;
          }
          if (ry > 0 && isLand(r - cols) && wetIndex[r - cols] === 0 && er > flood[r - cols]) {
            if (er - flood[r - cols] > maxDelta) maxDelta = er - flood[r - cols];
            flood[r - cols] = er;
            changed = true;
          }
          if (ry < rows - 1 && isLand(r + cols) && wetIndex[r + cols] === 0 && er > flood[r + cols]) {
            if (er - flood[r + cols] > maxDelta) maxDelta = er - flood[r + cols];
            flood[r + cols] = er;
            changed = true;
          }
        }
        if (!changed || maxDelta <= 1e-12) break;
        for (wi = 0; wi < wetIndices.length; wi++) {
          wc = wetIndices[wi];
          if (flood[wc] > eta[wc]) eta[wc] = flood[wc];
        }
      }

      for (i = 0; i < n; i++) {
        if (!isLand(i) || wetIndex[i] === 1 || flood[i] === -Infinity) continue;
        fill = flood[i] - elev[i];
        if (fill <= 0) continue;
        fillVolume = fill * area;
        out = dx * (1 / 3) * Math.pow(fill, 1.5) * Math.sqrt(2 * 9.81) * exchange * dt;
        if (out > fillVolume) out = fillVolume;
        if (out <= 0) continue;
        outflowRate[i] = out;
        cx = i % cols;
        cy = (i - cx) / cols;
        targets = [];
        weights = [];
        total = 0;
        cand = [cy > 0 ? i - cols : -1, cy < rows - 1 ? i + cols : -1, cx > 0 ? i - 1 : -1, cx < cols - 1 ? i + 1 : -1];
        for (k = 0; k < 4; k++) {
          if (cand[k] < 0) continue;
          targets.push(cand[k]);
          w = 0;
          if (isLand(cand[k]) && flood[cand[k]] >= flood[i] - 1e-9) {
            w = wetIndex[cand[k]] === 1 ? 4 : 1;
            if (w > 0) {
              velocityX[i] += (k === 3 ? 1 : k === 2 ? -1 : 0);
              velocityY[i] += (k === 1 ? 1 : k === 0 ? -1 : 0);
              velocityX[cand[k]] -= (k === 3 ? 1 : k === 2 ? -1 : 0);
              velocityY[cand[k]] -= (k === 1 ? 1 : k === 0 ? -1 : 0);
            }
          }
          weights.push(w);
          total += w;
        }
        if (total === 0) {
          outflowRate[i] = 0;
          continue;
        }
        for (k = 0; k < targets.length; k++) {
          if (weights[k] === 0) continue;
          inflowRate[targets[k]] += out * weights[k] / total;
        }
      }

      var boundaryOut = 0;
      var inflow = 0;
      var outflow = 0;
      for (i = 0; i < n; i++) {
        if (!isLand(i)) continue;
        var next = water[i] + (inflowRate[i] - outflowRate[i]) / area;
        if (next < 0) next = 0;
        if (next > maxDepth) {
          boundaryOut += (next - maxDepth) * area;
          next = maxDepth;
        }
        water[i] = next;
        inflow += inflowRate[i];
        outflow += outflowRate[i];
        speed[i] = (inflowRate[i] + outflowRate[i]) / area * exchange;
      }
      stats.boundaryOut += boundaryOut;
      stats.lastInflow = inflow;
      stats.lastOutflow = outflow;
      stats.lastIterations = iteration + 1;
      stats.lastConverged = !changed || maxDelta <= 1e-12;
    }

    function step(dtRequested) {
      var limit = cflLimit();
      var requested = dtRequested > 0 ? dtRequested : limit;
      var target = Math.min(requested, limit * maxSubsteps);
      var done = 0;
      var sub = 0;
      while (done < target - 1e-12 && sub < maxSubsteps) {
        var h = Math.min(limit, target - done);
        applySource(h);
        substep(h);
        done += h;
        sub++;
      }
      stats.steps++;
      stats.elapsed += done;
      stats.lastDt = done;
      for (var i = 0; i < n; i++) {
        depth[i] = isLand(i) ? water[i] : 0;
      }
      return done;
    }

    return {
      cols: cols, rows: rows, cellSize: dx, minDepth: minDepth,
      water: water, depth: depth, speed: speed, sea: sea, stats: stats,
      totalVolume: totalVolume, setTarget: setTarget, setLevel: setLevel,
      reset: reset, step: step, cflLimit: cflLimit
    };
  }

  return { validate: validate, createSimulation: createSimulation };
}));
