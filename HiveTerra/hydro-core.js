/* Mission 018: experimental 2D shallow-water finite-volume core.
   CPU-first research prototype for synthetic educational tanks only.
   Not a validated flood, tsunami, impact-wave or Lake Michigan prediction tool. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraHydro = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var G = 9.81;
  var DEFAULT_CFL = 0.45;
  var DEFAULT_DRY = 1e-6;
  var DEFAULT_MAX_SUBSTEPS = 64;
  var DEFAULT_DT_MIN = 1e-10;
  var DEFAULT_DT_MAX = 10;
  var MAX_CELLS = 32768;
  var MIN_CELLS = 2;
  var TANK_NAMES = ['flat-still', 'smooth-ripple', 'slope', 'sill-overflow', 'shallow-beach'];
  var TANK_META = Object.freeze({
    'flat-still': Object.freeze({ id: 'flat-still', name: 'Flat still basin', description: 'Flat bed with a horizontal lake at rest (well-balanced check).' }),
    'smooth-ripple': Object.freeze({ id: 'smooth-ripple', name: 'Small smooth surface ripple', description: 'Flat closed basin with a small smooth Gaussian surface perturbation.' }),
    slope: Object.freeze({ id: 'slope', name: 'Sloping basin', description: 'Sloping bed with an initial water column that spreads and wets/dries terrain.' }),
    'sill-overflow': Object.freeze({ id: 'sill-overflow', name: 'Two basins with low sill', description: 'Left basin spills over a low sill and pools in the right basin; closed walls.' }),
    'shallow-beach': Object.freeze({ id: 'shallow-beach', name: 'Shallow beach run-up', description: 'Water column on a shallow sloping beach advancing and receding over dry cells.' })
  });

  function finite(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(name + ' must be a finite number');
    return value;
  }

  function positive(value, name) {
    finite(value, name);
    if (!(value > 0)) throw new Error(name + ' must be positive');
    return value;
  }

  function arrayLike(value, n, name) {
    if (!value || typeof value.length !== 'number' || value.length !== n) throw new Error(name + ' must have ' + n + ' entries');
    return value;
  }

  function copyArray(value, n, name) {
    arrayLike(value, n, name);
    var out = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var v = value[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(name + '[' + i + '] must be finite');
      out[i] = v;
    }
    return out;
  }

  function createTank(name, options) {
    if (TANK_NAMES.indexOf(name) === -1) throw new Error('Unknown tank: ' + name);
    var opts = options || {};
    var nx = opts.nx === undefined ? 48 : opts.nx;
    var ny = opts.ny === undefined ? (name === 'flat-still' || name === 'smooth-ripple' ? 8 : 24) : opts.ny;
    if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < MIN_CELLS || ny < MIN_CELLS || nx * ny > MAX_CELLS) {
      throw new Error('Invalid tank dimensions: need ' + MIN_CELLS + '..' + MAX_CELLS + ' bounded cells');
    }
    var width = positive(opts.width === undefined ? (name === 'sill-overflow' ? 2.0 : 1.0) : opts.width, 'width');
    var height = positive(opts.height === undefined ? 1.0 : opts.height, 'height');
    var dx = width / nx;
    var dy = height / ny;
    var n = nx * ny;
    var b = new Float64Array(n);
    var h = new Float64Array(n);
    var hu = new Float64Array(n);
    var hv = new Float64Array(n);
    var x, y, i, j, idx, bed, depth;
    for (j = 0; j < ny; j++) {
      y = (j + 0.5) * dy;
      for (i = 0; i < nx; i++) {
        x = (i + 0.5) * dx;
        idx = j * nx + i;
        bed = 0;
        depth = 0;
        if (name === 'flat-still') {
          bed = 0;
          depth = 1.0;
        } else if (name === 'smooth-ripple') {
          bed = 0;
          depth = 1.0 + 0.025 * Math.exp(-(
            Math.pow(x - width * 0.5, 2) + Math.pow(y - height * 0.5, 2)
          ) / (2 * Math.pow(Math.min(width, height) * 0.11, 2)));
        } else if (name === 'slope') {
          bed = 0.25 * (x / width);
          if (x < width * 0.38) depth = 0.42;
        } else if (name === 'sill-overflow') {
          if (x >= width * 0.38 && x <= width * 0.62) {
            var s = (x - width * 0.38) / (width * 0.24);
            bed = 0.14 * Math.sin(Math.PI * Math.max(0, Math.min(1, s)));
          } else {
            bed = 0;
          }
          if (x < width * 0.33) depth = 0.34;
        } else if (name === 'shallow-beach') {
          bed = 0.55 * (x / width);
          if (x < width * 0.22) depth = Math.max(0, 0.35 - bed);
        }
        b[idx] = bed;
        h[idx] = Math.max(0, depth);
      }
    }
    return {
      name: name,
      nx: nx, ny: ny, dx: dx, dy: dy, width: width, height: height,
      g: opts.g === undefined ? G : opts.g,
      b: b, h: h, hu: hu, hv: hv
    };
  }

  var HLL_OUT = new Float64Array(3);

  function hllFlux(hL, unL, utL, hR, unR, utR, g) {
    if (hL <= 0 && hR <= 0) {
      HLL_OUT[0] = 0; HLL_OUT[1] = 0; HLL_OUT[2] = 0;
      return HLL_OUT;
    }
    var cL = hL > 0 ? Math.sqrt(g * hL) : 0;
    var cR = hR > 0 ? Math.sqrt(g * hR) : 0;
    var sL = Math.min(unL - cL, unR - cR);
    var sR = Math.max(unL + cL, unR + cR);
    var FLh = hL * unL;
    var FLmn = hL * unL * unL + 0.5 * g * hL * hL;
    var FLmt = hL * unL * utL;
    var FRh = hR * unR;
    var FRmn = hR * unR * unR + 0.5 * g * hR * hR;
    var FRmt = hR * unR * utR;
    if (sL >= 0) {
      HLL_OUT[0] = FLh; HLL_OUT[1] = FLmn; HLL_OUT[2] = FLmt;
      return HLL_OUT;
    }
    if (sR <= 0) {
      HLL_OUT[0] = FRh; HLL_OUT[1] = FRmn; HLL_OUT[2] = FRmt;
      return HLL_OUT;
    }
    var denom = sR - sL;
    if (Math.abs(denom) < 1e-14) {
      HLL_OUT[0] = 0.5 * (FLh + FRh);
      HLL_OUT[1] = 0.5 * (FLmn + FRmn);
      HLL_OUT[2] = 0.5 * (FLmt + FRmt);
      return HLL_OUT;
    }
    var inv = 1 / denom;
    HLL_OUT[0] = (sR * FLh - sL * FRh + sL * sR * (hR - hL)) * inv;
    HLL_OUT[1] = (sR * FLmn - sL * FRmn + sL * sR * (hR * unR - hL * unL)) * inv;
    HLL_OUT[2] = (sR * FLmt - sL * FRmt + sL * sR * (hR * utR - hL * utL)) * inv;
    return HLL_OUT;
  }

  function createSimulation(input) {
    if (!input || typeof input !== 'object') throw new Error('Simulation input must be an object');
    var nx = input.nx, ny = input.ny;
    if (!Number.isInteger(nx) || !Number.isInteger(ny) || nx < MIN_CELLS || ny < MIN_CELLS || nx * ny > MAX_CELLS) {
      throw new Error('Invalid grid dimensions: need ' + MIN_CELLS + '..' + MAX_CELLS + ' bounded cells');
    }
    var n = nx * ny;
    var dx = positive(input.dx, 'dx');
    var dy = positive(input.dy, 'dy');
    var g = input.g === undefined ? G : positive(input.g, 'g');
    if (g > 100) throw new Error('g must be bounded (<= 100)');
    var cfl = input.cfl === undefined ? DEFAULT_CFL : finite(input.cfl, 'cfl');
    if (!(cfl > 0 && cfl <= 0.9)) throw new Error('cfl must be within (0, 0.9]');
    var dryTolerance = input.dryTolerance === undefined ? DEFAULT_DRY : finite(input.dryTolerance, 'dryTolerance');
    if (dryTolerance < 0 || dryTolerance > 1) throw new Error('dryTolerance must be within [0, 1]');
    var maxSubsteps = input.maxSubsteps === undefined ? DEFAULT_MAX_SUBSTEPS : input.maxSubsteps;
    if (!Number.isInteger(maxSubsteps) || maxSubsteps < 1 || maxSubsteps > 512) throw new Error('maxSubsteps must be an integer within [1, 512]');
    var dtMin = input.dtMin === undefined ? DEFAULT_DT_MIN : positive(input.dtMin, 'dtMin');
    var dtMax = input.dtMax === undefined ? DEFAULT_DT_MAX : positive(input.dtMax, 'dtMax');
    if (dtMax > 1000) throw new Error('dtMax must be bounded (<= 1000)');
    var manning = input.manning === undefined ? 0 : finite(input.manning, 'manning');
    if (manning < 0 || manning > 0.5) throw new Error('manning must be within [0, 0.5]');
    var wetTolerance = input.wetTolerance === undefined ? dryTolerance : finite(input.wetTolerance, 'wetTolerance');
    if (wetTolerance < 0 || wetTolerance > 1) throw new Error('wetTolerance must be within [0, 1]');

    var b = copyArray(input.b, n, 'b');
    var initialH = copyArray(input.h, n, 'h');
    var initialHu = copyArray(input.hu || new Float64Array(n), n, 'hu');
    var initialHv = copyArray(input.hv || new Float64Array(n), n, 'hv');
    for (var i = 0; i < n; i++) {
      if (initialH[i] < 0) throw new Error('Depth must be nonnegative (h[' + i + ']=' + initialH[i] + ')');
      if (initialH[i] === 0 && (initialHu[i] !== 0 || initialHv[i] !== 0)) {
        throw new Error('Zero-depth cells must have zero momentum (cell ' + i + ')');
      }
    }

    var H = new Float64Array(initialH);
    var HU = new Float64Array(initialHu);
    var HV = new Float64Array(initialHv);
    var HNew = new Float64Array(n);
    var HUNew = new Float64Array(n);
    var HVNew = new Float64Array(n);
    var hXL = new Float64Array(n), hXR = new Float64Array(n), hYL = new Float64Array(n), hYR = new Float64Array(n);
    var faceXH = new Float64Array((nx + 1) * ny);
    var faceXHu = new Float64Array((nx + 1) * ny);
    var faceXHv = new Float64Array((nx + 1) * ny);
    var faceYH = new Float64Array((ny + 1) * nx);
    var faceYHu = new Float64Array((ny + 1) * nx);
    var faceYHv = new Float64Array((ny + 1) * nx);

    var area = dx * dy;
    var minDx = Math.min(dx, dy);
    var EPS_H = 1e-12;
    var stats = {
      calls: 0,
      steps: 0,
      elapsed: 0,
      lastDt: 0,
      lastCfl: 0,
      maxCflObserved: 0,
      clampedCalls: 0,
      roundoffClipped: 0,
      maxSubstepsHit: 0,
      stopReason: '',
      unstable: false,
      instability: ''
    };
    var initialVolume = volumeOf(initialH);
    var sourceAdded = 0;
    var sourceRemoved = 0;
    var boundaryOut = 0;

    function volumeOf(arr) {
      var sum = 0;
      for (var k = 0; k < n; k++) sum += arr[k];
      return sum * area;
    }

    function computeMaxWaveSpeed() {
      var maxSpeed = 0;
      for (var k = 0; k < n; k++) {
        var depth = H[k];
        if (depth <= 0) continue;
        var u = HU[k] / depth;
        var v = HV[k] / depth;
        var speed = Math.sqrt(u * u + v * v);
        var wave = Math.sqrt(g * depth) + speed;
        if (wave > maxSpeed) maxSpeed = wave;
      }
      return maxSpeed;
    }

    function fail(message) {
      stats.unstable = true;
      stats.instability = message;
      stats.stopReason = message;
      throw new Error(message);
    }

    function substep(dt) {
      var i, j, idx, idxL, idxR, idxS, idxN;
      var hL, hR, uL, vL, uR, vR, bL, bR, bstar, hLs, hRs;
      var out;
      var g = input.g === undefined ? G : input.g;

      // X faces: face index j*(nx+1)+i, i=0..nx.
      for (j = 0; j < ny; j++) {
        for (i = 0; i <= nx; i++) {
          var f = j * (nx + 1) + i;
          if (i === 0) {
            idx = j * nx;
            faceXH[f] = 0;
            faceXHu[f] = 0.5 * g * H[idx] * H[idx];
            faceXHv[f] = 0;
            hXL[idx] = H[idx];
          } else if (i === nx) {
            idx = j * nx + nx - 1;
            faceXH[f] = 0;
            faceXHu[f] = 0.5 * g * H[idx] * H[idx];
            faceXHv[f] = 0;
            hXR[idx] = H[idx];
          } else {
            idxL = j * nx + i - 1;
            idxR = idxL + 1;
            hL = H[idxL]; hR = H[idxR];
            bL = b[idxL]; bR = b[idxR];
            bstar = bL > bR ? bL : bR;
            hLs = hL + bL - bstar;
            if (hLs < 0) hLs = 0;
            hRs = hR + bR - bstar;
            if (hRs < 0) hRs = 0;
            hXR[idxL] = hLs;
            hXL[idxR] = hRs;
            if (hL > EPS_H) { uL = HU[idxL] / hL; vL = HV[idxL] / hL; } else { uL = 0; vL = 0; }
            if (hR > EPS_H) { uR = HU[idxR] / hR; vR = HV[idxR] / hR; } else { uR = 0; vR = 0; }
            if (hLs <= 0) { uL = 0; vL = 0; }
            if (hRs <= 0) { uR = 0; vR = 0; }
            out = hllFlux(hLs, uL, vL, hRs, uR, vR, g);
            faceXH[f] = out[0];
            faceXHu[f] = out[1];
            faceXHv[f] = out[2];
          }
        }
      }

      // Y faces: face index j*nx+i, j=0..ny.
      for (j = 0; j <= ny; j++) {
        for (i = 0; i < nx; i++) {
          var f = j * nx + i;
          if (j === 0) {
            idx = i;
            faceYH[f] = 0;
            faceYHu[f] = 0;
            faceYHv[f] = 0.5 * g * H[idx] * H[idx];
            hYL[idx] = H[idx];
          } else if (j === ny) {
            idx = (ny - 1) * nx + i;
            faceYH[f] = 0;
            faceYHu[f] = 0;
            faceYHv[f] = 0.5 * g * H[idx] * H[idx];
            hYR[idx] = H[idx];
          } else {
            idxS = (j - 1) * nx + i;
            idxN = idxS + nx;
            hL = H[idxS]; hR = H[idxN];
            bL = b[idxS]; bR = b[idxN];
            bstar = bL > bR ? bL : bR;
            hLs = hL + bL - bstar;
            if (hLs < 0) hLs = 0;
            hRs = hR + bR - bstar;
            if (hRs < 0) hRs = 0;
            hYR[idxS] = hLs;
            hYL[idxN] = hRs;
            if (hL > EPS_H) { uL = HU[idxS] / hL; vL = HV[idxS] / hL; } else { uL = 0; vL = 0; }
            if (hR > EPS_H) { uR = HU[idxN] / hR; vR = HV[idxN] / hR; } else { uR = 0; vR = 0; }
            if (hLs <= 0) { uL = 0; vL = 0; }
            if (hRs <= 0) { uR = 0; vR = 0; }
            // normal is v; tangential is u.
            out = hllFlux(hLs, vL, uL, hRs, vR, uR, g);
            faceYH[f] = out[0];
            faceYHv[f] = out[1];
            faceYHu[f] = out[2];
          }
        }
      }

      var invDx = dt / dx;
      var invDy = dt / dy;
      var sourceXFactor = 0.5 * g * dt / dx;
      var sourceYFactor = 0.5 * g * dt / dy;
      var sloshing = manning > 0;
      var fL, fR, fB, fT;

      for (j = 0; j < ny; j++) {
        for (i = 0; i < nx; i++) {
          idx = j * nx + i;
          fL = j * (nx + 1) + i;
          fR = fL + 1;
          fB = j * nx + i;
          fT = fB + nx;
          var hNext = H[idx] - invDx * (faceXH[fR] - faceXH[fL]) - invDy * (faceYH[fT] - faceYH[fB]);
          var huNext = HU[idx] - invDx * (faceXHu[fR] - faceXHu[fL]) - invDy * (faceYHu[fT] - faceYHu[fB])
            + sourceXFactor * (hXR[idx] * hXR[idx] - hXL[idx] * hXL[idx]);
          var hvNext = HV[idx] - invDx * (faceXHv[fR] - faceXHv[fL]) - invDy * (faceYHv[fT] - faceYHv[fB])
            + sourceYFactor * (hYR[idx] * hYR[idx] - hYL[idx] * hYL[idx]);
          if (!Number.isFinite(hNext) || !Number.isFinite(huNext) || !Number.isFinite(hvNext)) {
            fail('Hydrodynamic instability: non-finite state at cell ' + idx);
          }
          if (hNext < 0) {
            if (hNext > -1e-9) {
              hNext = 0;
              stats.roundoffClipped++;
            } else {
              fail('Hydrodynamic instability: negative depth ' + hNext + ' at cell ' + idx);
            }
          }
          if (hNext <= 0) {
            huNext = 0;
            hvNext = 0;
          } else if (sloshing) {
            var uu = huNext / hNext;
            var vv = hvNext / hNext;
            var sp = Math.sqrt(uu * uu + vv * vv);
            if (sp > 0) {
              var factor = 1 + g * manning * manning * sp * dt / Math.pow(hNext, 4 / 3);
              huNext /= factor;
              hvNext /= factor;
            }
          }
          HNew[idx] = hNext;
          HUNew[idx] = huNext;
          HVNew[idx] = hvNext;
        }
      }

      H.set(HNew);
      HU.set(HUNew);
      HV.set(HVNew);
    }

    function step(dtRequested) {
      if (stats.unstable) throw new Error(stats.stopReason || stats.instability || 'Simulation stopped after instability');
      var requested = finite(dtRequested, 'dtRequested');
      if (requested < 0) throw new Error('dtRequested must be nonnegative');
      stats.calls++;
      stats.stopReason = '';
      if (requested === 0) return { integrated: 0, requested: 0, substeps: 0, clamped: false, elapsed: stats.elapsed, lastDt: 0, lastCfl: 0 };
      var remaining = requested;
      var integrated = 0;
      var substeps = 0;
      var lastDt = 0;
      var lastCfl = 0;
      var clamped = false;
      while (remaining > 1e-13 && substeps < maxSubsteps) {
        var maxWave = computeMaxWaveSpeed();
        if (!Number.isFinite(maxWave)) fail('Hydrodynamic instability: non-finite wave speed');
        if (!(maxWave > 0)) {
          stats.stopReason = 'No water or velocity to advance';
          clamped = true;
          break;
        }
        var dtCfl = cfl * minDx / maxWave;
        var dt = Math.min(remaining, dtMax, dtCfl);
        if (!(dt > 0) || !Number.isFinite(dt)) fail('Hydrodynamic stop: invalid CFL timestep');
        if (dt < dtMin) fail('Hydrodynamic stop: CFL timestep below minimum (' + dt + ' s)');
        substep(dt);
        lastDt = dt;
        lastCfl = maxWave * dt / minDx;
        if (lastCfl > stats.maxCflObserved) stats.maxCflObserved = lastCfl;
        stats.lastDt = lastDt;
        stats.lastCfl = lastCfl;
        stats.elapsed += dt;
        stats.steps++;
        substeps++;
        integrated += dt;
        remaining -= dt;
      }
      if (remaining > 1e-12) {
        clamped = true;
        stats.clampedCalls++;
        stats.maxSubstepsHit++;
        stats.stopReason = stats.stopReason || 'maxSubsteps limit reached';
      }
      return {
        integrated: integrated,
        requested: requested,
        substeps: substeps,
        clamped: clamped,
        elapsed: stats.elapsed,
        lastDt: lastDt,
        lastCfl: lastCfl
      };
    }

    function diagnostics() {
      var volume = 0;
      var minDepth = Infinity;
      var maxDepth = 0;
      var peakSpeed = 0;
      var wetCells = 0;
      var kineticEnergy = 0;
      var potentialEnergy = 0;
      var maxWave = 0;
      for (var k = 0; k < n; k++) {
        var depth = H[k];
        if (depth < minDepth) minDepth = depth;
        if (depth > maxDepth) maxDepth = depth;
        volume += depth * area;
        var bed = b[k];
        potentialEnergy += g * (depth * bed + 0.5 * depth * depth) * area;
        if (depth > wetTolerance) wetCells++;
        if (depth > EPS_H) {
          var u = HU[k] / depth;
          var v = HV[k] / depth;
          var speed = Math.sqrt(u * u + v * v);
          if (speed > peakSpeed) peakSpeed = speed;
          kineticEnergy += 0.5 * depth * (u * u + v * v) * area;
          var wave = Math.sqrt(g * depth) + speed;
          if (wave > maxWave) maxWave = wave;
        }
      }
      if (minDepth === Infinity) minDepth = 0;
      var residual = volume - (initialVolume + sourceAdded - sourceRemoved - boundaryOut);
      return {
        elapsed: stats.elapsed,
        steps: stats.steps,
        calls: stats.calls,
        volume: volume,
        initialVolume: initialVolume,
        sourceAdded: sourceAdded,
        sourceRemoved: sourceRemoved,
        boundaryOut: boundaryOut,
        residual: residual,
        minDepth: minDepth,
        maxDepth: maxDepth,
        peakSpeed: peakSpeed,
        wetCells: wetCells,
        wetFraction: wetCells / n,
        wetArea: wetCells * area,
        kineticEnergy: kineticEnergy,
        potentialEnergy: potentialEnergy,
        totalEnergy: kineticEnergy + potentialEnergy,
        maxWaveSpeed: maxWave,
        lastDt: stats.lastDt,
        lastCfl: stats.lastCfl,
        maxCflObserved: stats.maxCflObserved,
        cflLimit: cfl,
        roundoffClipped: stats.roundoffClipped,
        unstable: stats.unstable,
        stopReason: stats.stopReason,
        instability: stats.instability,
        gridCells: n
      };
    }

    function reset() {
      H.set(initialH);
      HU.set(initialHu);
      HV.set(initialHv);
      stats.calls = 0;
      stats.steps = 0;
      stats.elapsed = 0;
      stats.lastDt = 0;
      stats.lastCfl = 0;
      stats.maxCflObserved = 0;
      stats.clampedCalls = 0;
      stats.roundoffClipped = 0;
      stats.maxSubstepsHit = 0;
      stats.stopReason = '';
      stats.unstable = false;
      stats.instability = '';
      sourceAdded = 0;
      sourceRemoved = 0;
      boundaryOut = 0;
    }

    return {
      nx: nx, ny: ny, dx: dx, dy: dy, n: n, g: g, cfl: cfl, dryTolerance: dryTolerance,
      wetTolerance: wetTolerance, manning: manning, maxSubsteps: maxSubsteps, dtMin: dtMin, dtMax: dtMax,
      b: b, h: H, hu: HU, hv: HV, stats: stats,
      initialVolume: initialVolume,
      step: step,
      reset: reset,
      diagnostics: diagnostics,
      volume: function () { return volumeOf(H); },
      ledger: function () {
        var vol = volumeOf(H);
        return {
          initialVolume: initialVolume,
          currentVolume: vol,
          sourceAdded: sourceAdded,
          sourceRemoved: sourceRemoved,
          boundaryOut: boundaryOut,
          residual: vol - (initialVolume + sourceAdded - sourceRemoved - boundaryOut)
        };
      }
    };
  }

  function createTankSimulation(name, options) {
    var tank = createTank(name, options || {});
    var opts = options || {};
    return createSimulation({
      nx: tank.nx, ny: tank.ny, dx: tank.dx, dy: tank.dy, g: tank.g,
      b: tank.b, h: tank.h, hu: tank.hu, hv: tank.hv,
      cfl: opts.cfl, dryTolerance: opts.dryTolerance, wetTolerance: opts.wetTolerance,
      maxSubsteps: opts.maxSubsteps, dtMin: opts.dtMin, dtMax: opts.dtMax, manning: opts.manning
    });
  }

  // Advance a simulation to a target simulated time using bounded calls; deterministic.
  function advanceTo(sim, targetElapsed, maxCalls) {
    if (!sim || typeof sim.step !== 'function') throw new Error('Simulation required');
    var target = finite(targetElapsed, 'targetElapsed');
    if (target < sim.stats.elapsed) throw new Error('targetElapsed is before current elapsed time');
    var limit = Number.isInteger(maxCalls) && maxCalls > 0 ? maxCalls : 100000;
    var calls = 0;
    while (sim.stats.elapsed < target - 1e-12 && calls < limit) {
      var before = sim.stats.elapsed;
      var result = sim.step(target - sim.stats.elapsed);
      calls++;
      if (!(result.integrated > 0)) break;
      if (sim.stats.elapsed <= before) break;
    }
    if (sim.stats.elapsed < target - 1e-9) throw new Error('Could not reach target time within bounded step calls');
    return { calls: calls, elapsed: sim.stats.elapsed };
  }

  return {
    G: G,
    DEFAULT_CFL: DEFAULT_CFL,
    DEFAULT_DRY: DEFAULT_DRY,
    MAX_CELLS: MAX_CELLS,
    TANK_NAMES: TANK_NAMES,
    TANK_META: TANK_META,
    createTank: createTank,
    createSimulation: createSimulation,
    createTankSimulation: createTankSimulation,
    advanceTo: advanceTo
  };
}));
