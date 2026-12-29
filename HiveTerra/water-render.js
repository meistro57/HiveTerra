/* Mission 005: cinematic real-time water shading with WebGPU, WebGL2 and CPU backends.
   Illustrative rendering only: not calibrated optics, not a flow model, not a forecast. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraWaterRender = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WET_EPS = 1e-4;
  var DEFAULT_WIND = [0.8, 0.6];
  var NO_DATA = [85, 85, 85];
  var RESERVOIR = [8, 39, 61];
  var TERRAIN_LOW = [52, 48, 44];
  var TERRAIN_SPAN = [150, 110, 70];
  var WATER_SHALLOW = [72, 186, 190];
  var WATER_MID = [24, 112, 152];
  var WATER_DEEP = [6, 34, 72];
  var SKY_ZENITH = [36, 92, 158];
  var SKY_HORIZON = [176, 208, 228];
  var SUN_COLOR = [255, 244, 214];
  var FOAM_COLOR = [238, 248, 252];
  var QUALITY = {
    high: { name: 'high', cpuMaxSide: 384, gpuMaxSide: 1440, maxFps: 60, cpuFps: 24 },
    balanced: { name: 'balanced', cpuMaxSide: 288, gpuMaxSide: 1024, maxFps: 45, cpuFps: 16 },
    performance: { name: 'performance', cpuMaxSide: 192, gpuMaxSide: 640, maxFps: 30, cpuFps: 10 }
  };

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }
  function clamp01(value) {
    return clamp(value, 0, 1);
  }
  function mix(a, b, t) {
    return a + (b - a) * t;
  }
  function smoothstep(edge0, edge1, x) {
    var t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }
  function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function terrainColorInto(value, min, max, out) {
    var t = clamp01((value - min) / Math.max(1e-6, max - min));
    out[0] = Math.round(TERRAIN_LOW[0] + TERRAIN_SPAN[0] * t);
    out[1] = Math.round(TERRAIN_LOW[1] + TERRAIN_SPAN[1] * t);
    out[2] = Math.round(TERRAIN_LOW[2] + TERRAIN_SPAN[2] * t);
    return out;
  }

  function terrainColor(value, min, max) {
    return terrainColorInto(value, min, max, [0, 0, 0]);
  }

  function speedColor(value, scale) {
    var t = clamp01(value / Math.max(scale || 0, 1e-9));
    return [255 * (0.3 + 0.7 * t), 120 * (1 - t), 60];
  }

  function depthColor(depth) {
    var d = Math.max(0, depth);
    var t = clamp01(d / (d + 2));
    var r, g, b;
    if (t < 0.5) {
      var k = smoothstep(0, 0.5, t);
      r = mix(WATER_SHALLOW[0], WATER_MID[0], k);
      g = mix(WATER_SHALLOW[1], WATER_MID[1], k);
      b = mix(WATER_SHALLOW[2], WATER_MID[2], k);
    } else {
      var j = smoothstep(0.5, 1, t);
      r = mix(WATER_MID[0], WATER_DEEP[0], j);
      g = mix(WATER_MID[1], WATER_DEEP[1], j);
      b = mix(WATER_MID[2], WATER_DEEP[2], j);
    }
    return [Math.round(clamp(r, 0, 255)), Math.round(clamp(g, 0, 255)), Math.round(clamp(b, 0, 255))];
  }

  function hash2(x, y) {
    var value = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return value - Math.floor(value);
  }

  function valueNoise(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var xf = x - xi, yf = y - yi;
    var u = xf * xf * (3 - 2 * xf);
    var v = yf * yf * (3 - 2 * yf);
    var a = hash2(xi, yi), b = hash2(xi + 1, yi);
    var c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return mix(mix(a, b, u), mix(c, d, u), v);
  }

  // Directional multi-wave gradient. The solver flux proxy scales amplitude and
  // wave speed; it is not a measured physical wave or velocity field.
  function rippleGrad(x, y, time, windX, windY, fluxNorm, out) {
    var f = clamp01(fluxNorm || 0);
    var amp = 0.5 + 0.5 * f;
    var speed = 0.85 + 0.65 * f;
    var gx = 0, gy = 0;

    var ph1 = (x * windX + y * windY) * 2.0 - time * speed * 1.5;
    var s1 = Math.cos(ph1) * 0.5 * 2.0;
    gx += s1 * windX;
    gy += s1 * windY;

    var w2x = windX * 0.743 - windY * 0.669;
    var w2y = windX * 0.669 + windY * 0.743;
    var ph2 = (x * w2x + y * w2y) * 3.3 - time * speed * 1.1 + 1.7;
    var s2 = Math.cos(ph2) * 0.28 * 3.3;
    gx += s2 * w2x;
    gy += s2 * w2y;

    var ph3 = (-x * windY + y * windX) * 1.7 - time * speed * 0.7 + 4.2;
    var s3 = Math.cos(ph3) * 0.2 * 1.7;
    gx += -s3 * windY;
    gy += s3 * windX;

    out[0] = gx * amp * 0.28;
    out[1] = gy * amp * 0.28;
    return out;
  }

  function rippleNormal(x, y, time, windX, windY, fluxNorm) {
    return rippleGrad(x, y, time, windX, windY, fluxNorm, [0, 0]);
  }

  function foamAmount(depth, u, v, time, windX, windY, fluxNorm) {
    if (!(depth > WET_EPS)) return 0;
    var shore = 1 - smoothstep(0.04, 0.6, depth);
    if (shore <= 0) return 0;
    var noise = valueNoise(
      u * 3.1 + windX * time * 0.6 + 3.2,
      v * 3.1 + windY * time * 0.6 + 8.1
    );
    var lace = smoothstep(0.45, 0.85, noise + 0.22 * shore);
    var strength = clamp01((0.35 + 0.45 * shore + 0.35 * clamp01(fluxNorm || 0)) * (0.55 + 0.45 * lace));
    return clamp01(shore * strength * 0.9);
  }

  function opticalTerms(depth, u, v, time, windX, windY, fluxNorm) {
    var f = clamp01(fluxNorm || 0);
    var n = rippleNormal(u, v, time, windX, windY, f);
    var nx = n[0], ny = n[1];
    var len = Math.sqrt(nx * nx + ny * ny + 1);
    nx /= len; ny /= len;
    var nz = 1 / len;
    var vx = 0, vy = 0.32, vz = 0.947;
    var ndv = clamp01(nx * vx + ny * vy + nz * vz);
    var fresnel = 0.03 + 0.97 * Math.pow(1 - ndv, 5);
    var skyMix = clamp01(0.45 + 0.35 * ny + 0.15 * nx);
    var lx = -0.42, ly = -0.55, lz = 0.72;
    var hx = lx + vx, hy = ly + vy, hz = lz + vz;
    var hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
    hx /= hl; hy /= hl; hz /= hl;
    var ndh = clamp01(nx * hx + ny * hy + nz * hz);
    return {
      nx: nx, ny: ny, nz: nz,
      fresnel: fresnel,
      skyMix: skyMix,
      specular: Math.pow(ndh, 96) * (0.85 + 0.5 * f),
      shade: 0.88 + 0.12 * clamp01((nx * windX + ny * windY) * 0.5 + 0.5),
      foam: foamAmount(depth, u, v, time, windX, windY, f)
    };
  }

  // Hot-path scalar shading; writes rounded RGB into out and avoids per-pixel allocations.
  function shadeRgb(terrainR, terrainG, terrainB, depth, speed, fluxNorm, u, v, time,
    windX, windY, view, speedScale, out, rip) {
    if (view === 'speed') {
      if (depth > WET_EPS) {
        var sc = speedColor(speed, speedScale);
        out[0] = Math.round(clamp(sc[0], 0, 255));
        out[1] = Math.round(clamp(sc[1], 0, 255));
        out[2] = Math.round(clamp(sc[2], 0, 255));
      } else {
        out[0] = terrainR; out[1] = terrainG; out[2] = terrainB;
      }
      return out;
    }
    if (!(depth > WET_EPS)) {
      out[0] = terrainR; out[1] = terrainG; out[2] = terrainB;
      return out;
    }

    var t = clamp01(depth / (depth + 2));
    var baseR, baseG, baseB;
    if (t < 0.5) {
      var k = smoothstep(0, 0.5, t);
      baseR = mix(WATER_SHALLOW[0], WATER_MID[0], k);
      baseG = mix(WATER_SHALLOW[1], WATER_MID[1], k);
      baseB = mix(WATER_SHALLOW[2], WATER_MID[2], k);
    } else {
      var j = smoothstep(0.5, 1, t);
      baseR = mix(WATER_MID[0], WATER_DEEP[0], j);
      baseG = mix(WATER_MID[1], WATER_DEEP[1], j);
      baseB = mix(WATER_MID[2], WATER_DEEP[2], j);
    }

    var bedMix = 1 - Math.exp(-depth / 0.9);
    var r = mix(terrainR, baseR, bedMix);
    var g = mix(terrainG, baseG, bedMix);
    var b = mix(terrainB, baseB, bedMix);

    var f = clamp01(fluxNorm || 0);
    rippleGrad(u, v, time, windX, windY, f, rip);
    var nx = rip[0], ny = rip[1];
    var len = Math.sqrt(nx * nx + ny * ny + 1);
    nx /= len; ny /= len;
    var nz = 1 / len;
    var ndv = clamp01(ny * 0.32 + nz * 0.947);
    var fresnel = 0.03 + 0.97 * Math.pow(1 - ndv, 5);
    var skyMix = clamp01(0.45 + 0.35 * ny + 0.15 * nx);
    var hx = -0.42, hy = -0.23, hz = 1.667;
    var hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
    var ndh = clamp01((nx * hx + ny * hy + nz * hz) / hl);
    var specular = Math.pow(ndh, 96) * (0.85 + 0.5 * f);
    var shade = 0.88 + 0.12 * clamp01((nx * windX + ny * windY) * 0.5 + 0.5);
    r *= shade; g *= shade; b *= shade;

    var skyR = mix(SKY_HORIZON[0], SKY_ZENITH[0], skyMix);
    var skyG = mix(SKY_HORIZON[1], SKY_ZENITH[1], skyMix);
    var skyB = mix(SKY_HORIZON[2], SKY_ZENITH[2], skyMix);
    r = mix(r, skyR, fresnel * 0.6);
    g = mix(g, skyG, fresnel * 0.6);
    b = mix(b, skyB, fresnel * 0.6);

    r += SUN_COLOR[0] * specular * 0.9;
    g += SUN_COLOR[1] * specular * 0.9;
    b += SUN_COLOR[2] * specular * 0.9;

    var foam = foamAmount(depth, u, v, time, windX, windY, f);
    r = mix(r, FOAM_COLOR[0], foam);
    g = mix(g, FOAM_COLOR[1], foam);
    b = mix(b, FOAM_COLOR[2], foam);

    out[0] = Math.round(clamp(r, 0, 255));
    out[1] = Math.round(clamp(g, 0, 255));
    out[2] = Math.round(clamp(b, 0, 255));
    return out;
  }

  function shadeWaterPixel(opts) {
    var terrain = opts.terrain || TERRAIN_LOW;
    var speedScale = Number.isFinite(opts.speedScale) ? opts.speedScale : 0;
    var fluxNorm = Number.isFinite(opts.fluxNorm) ? opts.fluxNorm :
      (speedScale > 0 ? clamp01((opts.speed || 0) / speedScale) : 0);
    return shadeRgb(terrain[0], terrain[1], terrain[2], opts.depth || 0, opts.speed || 0,
      fluxNorm, opts.u || 0, opts.v || 0, opts.time || 0,
      Number.isFinite(opts.windX) ? opts.windX : DEFAULT_WIND[0],
      Number.isFinite(opts.windY) ? opts.windY : DEFAULT_WIND[1],
      opts.view === 'speed' ? 'speed' : 'depth', speedScale, [0, 0, 0], [0, 0]);
  }

  function maxSpeedValue(sim) {
    var max = 0;
    var speeds = sim && sim.speed;
    if (!speeds) return 0;
    for (var i = 0; i < speeds.length; i++) if (speeds[i] > max) max = speeds[i];
    return max;
  }

  function bilerp(array, a, b, c, d, tx, ty) {
    return array[a] * (1 - tx) * (1 - ty) + array[b] * tx * (1 - ty) +
      array[c] * (1 - tx) * ty + array[d] * tx * ty;
  }

  function renderPixels(grid, sim, options) {
    var opts = options || {};
    var width = opts.width, height = opts.height;
    if (!grid || !sim || !(width > 0) || !(height > 0)) throw new Error('grid, sim and positive dimensions are required.');
    var out = opts.out || new Uint8ClampedArray(width * height * 4);
    if (out.length !== width * height * 4) throw new Error('out buffer dimensions do not match.');
    var cols = grid.cols, rows = grid.rows;
    var elevation = grid.elevation, cells = grid.cells;
    var depthArray = sim.depth, speedArray = sim.speed;
    var seaLevel = finiteNumber(opts.seaLevel) ? opts.seaLevel : (sim.sea && finiteNumber(sim.sea.level) ? sim.sea.level : 0);
    var speedScale = finiteNumber(opts.speedScale) ? opts.speedScale : Math.max(1e-4, maxSpeedValue(sim));
    var ifSpeedScale = speedScale > 0 ? speedScale : 1e-9;
    var view = opts.view === 'speed' ? 'speed' : 'depth';
    var time = finiteNumber(opts.time) ? opts.time : 0;
    var windX = finiteNumber(opts.windX) ? opts.windX : DEFAULT_WIND[0];
    var windY = finiteNumber(opts.windY) ? opts.windY : DEFAULT_WIND[1];
    var legacyV1 = grid.format === 'hiveterra-grid-v1';
    var terrainMin = grid.min, terrainMax = grid.max;
    var rgb = [0, 0, 0], rip = [0, 0], terrainScratch = [0, 0, 0];

    for (var py = 0; py < height; py++) {
      var gy = (py + 0.5) / height * rows;
      for (var px = 0; px < width; px++) {
        var gx = (px + 0.5) / width * cols;
        var x = Math.floor(gx); if (x < 0) x = 0; if (x >= cols) x = cols - 1;
        var y = Math.floor(gy); if (y < 0) y = 0; if (y >= rows) y = rows - 1;
        var idx = y * cols + x;
        var state = cells[idx];
        var outIndex = (py * width + px) * 4;
        var color;

        if (state === 0) {
          color = NO_DATA;
        } else if (state === 2) {
          if (legacyV1 || elevation[idx] < seaLevel) {
            color = RESERVOIR;
          } else {
            color = terrainColorInto(elevation[idx], terrainMin, terrainMax, terrainScratch);
          }
        } else {
          var fx = gx - 0.5, fy = gy - 0.5;
          var x0 = Math.floor(fx), y0 = Math.floor(fy);
          var tx = fx - x0, ty = fy - y0;
          var x1 = x0 + 1, y1 = y0 + 1;
          var i00, i10, i01, i11;
          if (x0 >= 0 && y0 >= 0 && x1 < cols && y1 < rows) {
            i00 = y0 * cols + x0; i10 = y0 * cols + x1;
            i01 = y1 * cols + x0; i11 = y1 * cols + x1;
          }
          if (x0 >= 0 && y0 >= 0 && x1 < cols && y1 < rows &&
              cells[i00] === 1 && cells[i10] === 1 && cells[i01] === 1 && cells[i11] === 1) {
            var elev = bilerp(elevation, i00, i10, i01, i11, tx, ty);
            var depth = bilerp(depthArray, i00, i10, i01, i11, tx, ty);
            var speed = bilerp(speedArray, i00, i10, i01, i11, tx, ty);
            terrainColorInto(elev, terrainMin, terrainMax, terrainScratch);
            var flux = speedScale > 0 ? clamp01(speed / ifSpeedScale) : 0;
            shadeRgb(terrainScratch[0], terrainScratch[1], terrainScratch[2], depth, speed, flux, gx, gy, time,
              windX, windY, view, speedScale, rgb, rip);
            color = rgb;
          } else {
            var nearElev = elevation[idx];
            var nearDepth = depthArray[idx];
            var nearSpeed = speedArray[idx];
            terrainColorInto(nearElev, terrainMin, terrainMax, terrainScratch);
            var nearFlux = speedScale > 0 ? clamp01(nearSpeed / ifSpeedScale) : 0;
            shadeRgb(terrainScratch[0], terrainScratch[1], terrainScratch[2], nearDepth, nearSpeed, nearFlux,
              gx, gy, time, windX, windY, view, speedScale, rgb, rip);
            color = rgb;
          }
        }
        out[outIndex] = color[0];
        out[outIndex + 1] = color[1];
        out[outIndex + 2] = color[2];
        out[outIndex + 3] = 255;
      }
    }
    return out;
  }

  function packTerrainTexture(grid, out) {
    var n = grid.cols * grid.rows;
    var data = out && out.length === n * 4 ? out : new Float32Array(n * 4);
    for (var i = 0; i < n; i++) {
      data[i * 4] = finiteNumber(grid.elevation[i]) ? grid.elevation[i] : 0;
      data[i * 4 + 1] = grid.cells[i];
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 0;
    }
    return data;
  }

  function packWaterTexture(grid, sim, out) {
    var n = grid.cols * grid.rows;
    var data = out && out.length === n * 4 ? out : new Float32Array(n * 4);
    var depth = sim && sim.depth, speed = sim && sim.speed;
    for (var i = 0; i < n; i++) {
      data[i * 4] = depth ? depth[i] : 0;
      data[i * 4 + 1] = speed ? speed[i] : 0;
      data[i * 4 + 2] = 0;
      data[i * 4 + 3] = 0;
    }
    return data;
  }

  function resolveQuality(preference, env) {
    var chosen;
    if (preference === 'high' || preference === 'balanced' || preference === 'performance') {
      var fixed = QUALITY[preference];
      return {
        name: fixed.name, cpuMaxSide: fixed.cpuMaxSide, gpuMaxSide: fixed.gpuMaxSide,
        maxFps: fixed.maxFps, cpuFps: fixed.cpuFps, reduceMotion: false
      };
    }
    var context = env || {};
    var nav = context.navigator || {};
    var matchMedia = context.matchMedia;
    var reduceMotion = false;
    if (typeof matchMedia === 'function') {
      try { reduceMotion = !!(matchMedia('(prefers-reduced-motion: reduce)') || {}).matches; } catch (err) { reduceMotion = false; }
    }
    var ua = String(nav.userAgent || '');
    var cores = Number(nav.hardwareConcurrency) || 0;
    var memory = Number(nav.deviceMemory) || 0;
    var low = reduceMotion || /Raspberry|Android|iPhone|iPad|iPod|Mobi|Mobile|armv7|aarch64/i.test(ua) ||
      (cores > 0 && cores <= 4) || (memory > 0 && memory <= 4);
    var high = !low && cores >= 8 && (memory === 0 || memory >= 8);
    chosen = low ? QUALITY.performance : high ? QUALITY.high : QUALITY.balanced;
    return {
      name: chosen.name, cpuMaxSide: chosen.cpuMaxSide, gpuMaxSide: chosen.gpuMaxSide,
      maxFps: chosen.maxFps, cpuFps: chosen.cpuFps, reduceMotion: reduceMotion
    };
  }

  function canUseWebGPU(env) {
    var context = env || {};
    var nav = context.navigator;
    if (nav === undefined) {
      nav = typeof navigator !== 'undefined' ? navigator : null;
    }
    return !!(nav && nav.gpu && typeof nav.gpu.requestAdapter === 'function');
  }

  function pickBackend(preference, features) {
    var chain;
    if (preference === 'cpu') chain = ['cpu'];
    else if (preference === 'webgl2') chain = ['webgl2', 'cpu'];
    else if (preference === 'webgpu') chain = ['webgpu', 'webgl2', 'cpu'];
    else chain = ['webgpu', 'webgl2', 'cpu'];
    var f = features || {};
    for (var i = 0; i < chain.length; i++) {
      var b = chain[i];
      if (b === 'cpu' || (b === 'webgpu' && f.webgpu) || (b === 'webgl2' && f.webgl2)) {
        return { backend: b, preference: preference || 'auto', fallback: b !== (preference || 'auto') && preference !== 'auto' };
      }
    }
    return { backend: 'cpu', preference: preference || 'auto', fallback: preference !== 'auto' && preference !== 'cpu' };
  }

  function createCpuRenderer() {
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is unavailable.');
    var image = null, imageW = 0, imageH = 0;
    return {
      backend: 'cpu',
      name: 'CPU Canvas2D',
      canvas: canvas,
      resize: function (w, h) {
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
          image = null;
        }
      },
      draw: function (frame) {
        var w = canvas.width, h = canvas.height;
        if (!(w > 0) || !(h > 0)) return;
        if (!image || imageW !== w || imageH !== h) {
          image = ctx.createImageData(w, h);
          imageW = w; imageH = h;
        }
        renderPixels(frame.grid, frame.sim, {
          width: w, height: h, out: image.data,
          time: frame.time, view: frame.view,
          windX: frame.windX, windY: frame.windY,
          seaLevel: frame.seaLevel, speedScale: frame.speedScale
        });
        ctx.putImageData(image, 0, 0);
      },
      dispose: function () {}
    };
  }

  var GLSL_VERTEX = [
    '#version 300 es',
    'in vec2 a;',
    'out vec2 vUv;',
    'void main(){ vUv = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }'
  ].join('\n');

  var GLSL_FRAGMENT = [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    'uniform sampler2D uTerrain;',
    'uniform sampler2D uWater;',
    'uniform vec2 uGrid;',
    'uniform float uTime;',
    'uniform vec2 uWind;',
    'uniform float uSeaLevel;',
    'uniform float uTerrainMin;',
    'uniform float uTerrainMax;',
    'uniform float uLegacyV1;',
    'uniform float uViewMode;',
    'uniform float uSpeedScale;',
    'in vec2 vUv;',
    'out vec4 outColor;',
    'const vec3 TERRAIN_LOW = vec3(52.0, 48.0, 44.0);',
    'const vec3 TERRAIN_SPAN = vec3(150.0, 110.0, 70.0);',
    'const vec3 WATER_SHALLOW = vec3(72.0, 186.0, 190.0);',
    'const vec3 WATER_MID = vec3(24.0, 112.0, 152.0);',
    'const vec3 WATER_DEEP = vec3(6.0, 34.0, 72.0);',
    'const vec3 SKY_ZENITH = vec3(36.0, 92.0, 158.0);',
    'const vec3 SKY_HORIZON = vec3(176.0, 208.0, 228.0);',
    'const vec3 SUN_COLOR = vec3(255.0, 244.0, 214.0);',
    'const vec3 FOAM_COLOR = vec3(238.0, 248.0, 252.0);',
    'vec3 terrainColor(float e){',
    '  float t = clamp((e - uTerrainMin) / max(1e-6, uTerrainMax - uTerrainMin), 0.0, 1.0);',
    '  return TERRAIN_LOW + TERRAIN_SPAN * t;',
    '}',
    'vec3 depthColor(float d){',
    '  float t = clamp(d / (d + 2.0), 0.0, 1.0);',
    '  if (t < 0.5) return mix(WATER_SHALLOW, WATER_MID, smoothstep(0.0, 0.5, t));',
    '  return mix(WATER_MID, WATER_DEEP, smoothstep(0.5, 1.0, t));',
    '}',
    'vec3 speedColor(float s, float scale){',
    '  float t = clamp(s / max(scale, 1e-9), 0.0, 1.0);',
    '  return vec3(255.0 * (0.3 + 0.7 * t), 120.0 * (1.0 - t), 60.0);',
    '}',
    'float hash21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }',
    'float vnoise(vec2 p){',
    '  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),',
    '             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);',
    '}',
    'float foamAmount(float depth, vec2 uv, float time, vec2 wind, float flux){',
    '  if (depth <= 1e-4) return 0.0;',
    '  float shore = 1.0 - smoothstep(0.04, 0.6, depth);',
    '  if (shore <= 0.0) return 0.0;',
    '  float n = vnoise(vec2(uv.x * 3.1 + wind.x * time * 0.6 + 3.2, uv.y * 3.1 + wind.y * time * 0.6 + 8.1));',
    '  float lace = smoothstep(0.45, 0.85, n + 0.22 * shore);',
    '  float strength = clamp((0.35 + 0.45 * shore + 0.35 * flux) * (0.55 + 0.45 * lace), 0.0, 1.0);',
    '  return clamp(shore * strength * 0.9, 0.0, 1.0);',
    '}',
    'vec2 rippleNormal(float x, float y, float time, vec2 wind, float flux){',
    '  float f = clamp(flux, 0.0, 1.0);',
    '  float amp = 0.5 + 0.5 * f;',
    '  float sp = 0.85 + 0.65 * f;',
    '  float gx = 0.0, gy = 0.0;',
    '  float ph1 = (x * wind.x + y * wind.y) * 2.0 - time * sp * 1.5;',
    '  float s1 = cos(ph1) * 0.5 * 2.0;',
    '  gx += s1 * wind.x; gy += s1 * wind.y;',
    '  vec2 w2 = vec2(wind.x * 0.743 - wind.y * 0.669, wind.x * 0.669 + wind.y * 0.743);',
    '  float ph2 = (x * w2.x + y * w2.y) * 3.3 - time * sp * 1.1 + 1.7;',
    '  float s2 = cos(ph2) * 0.28 * 3.3;',
    '  gx += s2 * w2.x; gy += s2 * w2.y;',
    '  float ph3 = (-x * wind.y + y * wind.x) * 1.7 - time * sp * 0.7 + 4.2;',
    '  float s3 = cos(ph3) * 0.2 * 1.7;',
    '  gx += -s3 * wind.y; gy += s3 * wind.x;',
    '  return vec2(gx, gy) * amp * 0.28;',
    '}',
    'vec3 shadeWater(vec3 terrain, float depth, float speed, float flux, vec2 uv, float time){',
    '  if (depth <= 1e-4) return terrain;',
    '  vec3 base = depthColor(depth);',
    '  float bedMix = 1.0 - exp(-depth / 0.9);',
    '  vec3 rgb = mix(terrain, base, bedMix);',
    '  vec2 n = rippleNormal(uv.x, uv.y, time, uWind, flux);',
    '  vec3 N = normalize(vec3(n.x, n.y, 1.0));',
    '  vec3 V = vec3(0.0, 0.32, 0.947);',
    '  float ndv = clamp(dot(N, V), 0.0, 1.0);',
    '  float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 5.0);',
    '  float skyMix = clamp(0.45 + 0.35 * N.y + 0.15 * N.x, 0.0, 1.0);',
    '  vec3 L = vec3(-0.42, -0.55, 0.72);',
    '  vec3 H = normalize(L + V);',
    '  float specular = pow(clamp(dot(N, H), 0.0, 1.0), 96.0) * (0.85 + 0.5 * flux);',
    '  float shade = 0.88 + 0.12 * clamp(dot(N.xy, uWind) * 0.5 + 0.5, 0.0, 1.0);',
    '  rgb *= shade;',
    '  vec3 reflectCol = mix(SKY_HORIZON, SKY_ZENITH, skyMix);',
    '  rgb = mix(rgb, reflectCol, fresnel * 0.6);',
    '  rgb += SUN_COLOR * specular * 0.9;',
    '  float foam = foamAmount(depth, uv, time, uWind, flux);',
    '  rgb = mix(rgb, FOAM_COLOR, foam);',
    '  return clamp(rgb, 0.0, 255.0);',
    '}',
    'void main(){',
    '  vec2 gridPos = vec2(vUv.x * uGrid.x, (1.0 - vUv.y) * uGrid.y);',
    '  ivec2 size = ivec2(uGrid);',
    '  ivec2 cell = clamp(ivec2(floor(gridPos)), ivec2(0), size - ivec2(1));',
    '  vec4 tNear = texelFetch(uTerrain, cell, 0);',
    '  float state = tNear.g;',
    '  if (state < 0.5) { outColor = vec4(85.0, 85.0, 85.0, 255.0) / 255.0; return; }',
    '  if (state < 1.5) {',
    '    if (uLegacyV1 > 0.5 || tNear.r < uSeaLevel) { outColor = vec4(8.0, 39.0, 61.0, 255.0) / 255.0; return; }',
    '  outColor = vec4(terrainColor(tNear.r) / 255.0, 1.0); return;',
    '  }',
    '  vec2 cp = gridPos - 0.5;',
    '  vec2 c0f = floor(cp);',
    '  ivec2 c0 = ivec2(c0f);',
    '  vec2 f = fract(cp);',
    '  ivec2 c00 = clamp(c0, ivec2(0), size - ivec2(1));',
    '  ivec2 c10 = clamp(c0 + ivec2(1, 0), ivec2(0), size - ivec2(1));',
    '  ivec2 c01 = clamp(c0 + ivec2(0, 1), ivec2(0), size - ivec2(1));',
    '  ivec2 c11 = clamp(c0 + ivec2(1, 1), ivec2(0), size - ivec2(1));',
    '  vec4 t00 = texelFetch(uTerrain, c00, 0); vec4 t10 = texelFetch(uTerrain, c10, 0);',
    '  vec4 t01 = texelFetch(uTerrain, c01, 0); vec4 t11 = texelFetch(uTerrain, c11, 0);',
    '  vec4 w00 = texelFetch(uWater, c00, 0); vec4 w10 = texelFetch(uWater, c10, 0);',
    '  vec4 w01 = texelFetch(uWater, c01, 0); vec4 w11 = texelFetch(uWater, c11, 0);',
    '  bool inside = c0.x >= 0 && c0.y >= 0 && c0.x + 1 < size.x && c0.y + 1 < size.y &&',
    '    t00.g > 0.5 && t00.g < 1.5 && t10.g > 0.5 && t10.g < 1.5 &&',
    '    t01.g > 0.5 && t01.g < 1.5 && t11.g > 0.5 && t11.g < 1.5;',
    '  float elev, depth, speed;',
    '  if (inside) {',
    '    elev = mix(mix(t00.r, t10.r, f.x), mix(t01.r, t11.r, f.x), f.y);',
    '    depth = mix(mix(w00.r, w10.r, f.x), mix(w01.r, w11.r, f.x), f.y);',
    '    speed = mix(mix(w00.g, w10.g, f.x), mix(w01.g, w11.g, f.x), f.y);',
    '  } else {',
    '    elev = tNear.r;',
    '    vec4 wn = texelFetch(uWater, cell, 0);',
    '    depth = wn.r; speed = wn.g;',
    '  }',
    '  vec3 terr = terrainColor(elev);',
    '  vec3 col;',
    '  if (uViewMode > 0.5) {',
    '    col = depth > 1e-4 ? speedColor(speed, uSpeedScale) : terr;',
    '  } else {',
    '    float flux = uSpeedScale > 0.0 ? clamp(speed / max(uSpeedScale, 1e-9), 0.0, 1.0) : 0.0;',
    '    col = shadeWater(terr, depth, speed, flux, gridPos, uTime);',
    '  }',
    '  outColor = vec4(clamp(col, vec3(0.0), vec3(255.0)) / 255.0, 1.0);',
    '}'
  ].join('\n');

  function createWebGL2Renderer(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    var gl;
    try {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: false, stencil: false, powerPreference: 'default' });
    } catch (err) { return null; }
    if (!gl || typeof gl.createShader !== 'function' || typeof gl.createProgram !== 'function' ||
        typeof gl.texImage2D !== 'function' || typeof gl.texSubImage2D !== 'function' ||
        typeof gl.drawArrays !== 'function' || typeof gl.useProgram !== 'function' ||
        typeof gl.uniform1f !== 'function' || typeof gl.uniform2f !== 'function') return null;

    function compile(type, source) {
      var shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        var log = gl.getShaderInfoLog ? gl.getShaderInfoLog(shader) : '';
        if (gl.deleteShader) gl.deleteShader(shader);
        if (typeof console !== 'undefined' && console.warn) console.warn('HiveTerra WebGL2 shader:', log);
        return null;
      }
      return shader;
    }
    var vs = compile(gl.VERTEX_SHADER, GLSL_VERTEX);
    var fs = compile(gl.FRAGMENT_SHADER, GLSL_FRAGMENT);
    if (!vs || !fs) {
      if (vs && gl.deleteShader) gl.deleteShader(vs);
      if (fs && gl.deleteShader) gl.deleteShader(fs);
      return null;
    }
    var program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      var linkLog = gl.getProgramInfoLog ? gl.getProgramInfoLog(program) : '';
      if (typeof console !== 'undefined' && console.warn) console.warn('HiveTerra WebGL2 link:', linkLog);
      if (gl.deleteShader) { gl.deleteShader(vs); gl.deleteShader(fs); }
      if (gl.deleteProgram) gl.deleteProgram(program);
      return null;
    }
    gl.useProgram(program);
    if (gl.deleteShader) { gl.deleteShader(vs); gl.deleteShader(fs); }

    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var pos = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    var uniforms = {};
    ['uTerrain', 'uWater', 'uGrid', 'uTime', 'uWind', 'uSeaLevel', 'uTerrainMin', 'uTerrainMax',
      'uLegacyV1', 'uViewMode', 'uSpeedScale'].forEach(function (name) {
      uniforms[name] = gl.getUniformLocation ? gl.getUniformLocation(program, name) : null;
    });

    var terrainTex = gl.createTexture();
    var waterTex = gl.createTexture();
    gl.uniform1i(uniforms.uTerrain, 0);
    gl.uniform1i(uniforms.uWater, 1);
    var lastGrid = null, lastCols = 0, lastRows = 0;
    var waterScratch = null, terrainScratch = null;
    var renderer = {
      backend: 'webgl2',
      name: 'WebGL2',
      canvas: canvas,
      lost: false,
      resize: function (w, h) {
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
      },
      draw: function (frame) {
        if (renderer.lost) throw new Error('WebGL2 context lost.');
        if (typeof gl.isContextLost === 'function' && gl.isContextLost()) throw new Error('WebGL2 context lost.');
        var grid = frame.grid;
        var cols = grid.cols, rows = grid.rows;
        var rebuild = lastGrid !== grid || lastCols !== cols || lastRows !== rows;
        if (rebuild) {
          terrainScratch = packTerrainTexture(grid, terrainScratch);
          waterScratch = packWaterTexture(grid, frame.sim, waterScratch);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, terrainTex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, rows, 0, gl.RGBA, gl.FLOAT, terrainScratch);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, waterTex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, rows, 0, gl.RGBA, gl.FLOAT, waterScratch);
          lastCols = cols; lastRows = rows;
          lastGrid = grid;
        } else {
          waterScratch = packWaterTexture(grid, frame.sim, waterScratch);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, waterTex);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, cols, rows, gl.RGBA, gl.FLOAT, waterScratch);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, terrainTex);

        gl.useProgram(program);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(uniforms.uGrid, cols, rows);
        gl.uniform1f(uniforms.uTime, frame.time || 0);
        gl.uniform2f(uniforms.uWind,
          Number.isFinite(frame.windX) ? frame.windX : DEFAULT_WIND[0],
          Number.isFinite(frame.windY) ? frame.windY : DEFAULT_WIND[1]);
        gl.uniform1f(uniforms.uSeaLevel, Number.isFinite(frame.seaLevel) ? frame.seaLevel : 0);
        gl.uniform1f(uniforms.uTerrainMin, grid.min);
        gl.uniform1f(uniforms.uTerrainMax, grid.max);
        gl.uniform1f(uniforms.uLegacyV1, grid.format === 'hiveterra-grid-v1' ? 1 : 0);
        gl.uniform1f(uniforms.uViewMode, frame.view === 'speed' ? 1 : 0);
        gl.uniform1f(uniforms.uSpeedScale, Number.isFinite(frame.speedScale) ? frame.speedScale : 1e-4);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return true;
      },
      dispose: function () {
        if (gl.deleteTexture) {
          if (terrainTex) gl.deleteTexture(terrainTex);
          if (waterTex) gl.deleteTexture(waterTex);
        }
        if (gl.deleteBuffer && buffer) gl.deleteBuffer(buffer);
        if (gl.deleteProgram && program) gl.deleteProgram(program);
      }
    };
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', function (event) {
        if (event && event.preventDefault) event.preventDefault();
        renderer.lost = true;
        if (typeof renderer.onLost === 'function') renderer.onLost();
      });
    }
    return renderer;
  }

  var WGSL_SHADER = [
    'struct Params {',
    '  a: vec4<f32>,',
    '  b: vec4<f32>,',
    '  c: vec4<f32>',
    '};',
    '@group(0) @binding(0) var<uniform> params: Params;',
    '@group(0) @binding(1) var uTerrain: texture_2d<f32>;',
    '@group(0) @binding(2) var uWater: texture_2d<f32>;',
    'struct VOut {',
    '  @builtin(position) pos: vec4<f32>,',
    '  @location(0) uv: vec2<f32>',
    '};',
    '@vertex',
    'fn vs(@builtin(vertex_index) index: u32) -> VOut {',
    '  var out: VOut;',
    '  var p: vec2<f32> = vec2<f32>(-1.0, -1.0);',
    '  if (index == 1u) { p = vec2<f32>(3.0, -1.0); }',
    '  if (index == 2u) { p = vec2<f32>(-1.0, 3.0); }',
    '  out.pos = vec4<f32>(p, 0.0, 1.0);',
    '  out.uv = p * 0.5 + vec2<f32>(0.5, 0.5);',
    '  return out;',
    '}',
    'fn terrainColor(e: f32) -> vec3<f32> {',
    '  let t = clamp((e - params.b.z) / max(1e-6, params.b.w - params.b.z), 0.0, 1.0);',
    '  return vec3<f32>(52.0, 48.0, 44.0) + vec3<f32>(150.0, 110.0, 70.0) * t;',
    '}',
    'fn depthColor(d: f32) -> vec3<f32> {',
    '  let t = clamp(d / (d + 2.0), 0.0, 1.0);',
    '  if (t < 0.5) {',
    '    return mix(vec3<f32>(72.0, 186.0, 190.0), vec3<f32>(24.0, 112.0, 152.0), smoothstep(0.0, 0.5, t));',
    '  }',
    '  return mix(vec3<f32>(24.0, 112.0, 152.0), vec3<f32>(6.0, 34.0, 72.0), smoothstep(0.5, 1.0, t));',
    '}',
    'fn speedColor(s: f32, scale: f32) -> vec3<f32> {',
    '  let t = clamp(s / max(scale, 1e-9), 0.0, 1.0);',
    '  return vec3<f32>(255.0 * (0.3 + 0.7 * t), 120.0 * (1.0 - t), 60.0);',
    '}',
    'fn hash21(p: vec2<f32>) -> f32 {',
    '  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453123);',
    '}',
    'fn vnoise(p: vec2<f32>) -> f32 {',
    '  let i = floor(p);',
    '  var f = fract(p);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  return mix(mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), f.x),',
    '             mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0, 1.0)), f.x), f.y);',
    '}',
    'fn foamAmount(depth: f32, uv: vec2<f32>, time: f32, wind: vec2<f32>, flux: f32) -> f32 {',
    '  if (depth <= 1e-4) { return 0.0; }',
    '  let shore = 1.0 - smoothstep(0.04, 0.6, depth);',
    '  if (shore <= 0.0) { return 0.0; }',
    '  let n = vnoise(vec2<f32>(uv.x * 3.1 + wind.x * time * 0.6 + 3.2, uv.y * 3.1 + wind.y * time * 0.6 + 8.1));',
    '  let lace = smoothstep(0.45, 0.85, n + 0.22 * shore);',
    '  let strength = clamp((0.35 + 0.45 * shore + 0.35 * flux) * (0.55 + 0.45 * lace), 0.0, 1.0);',
    '  return clamp(shore * strength * 0.9, 0.0, 1.0);',
    '}',
    'fn rippleNormal(x: f32, y: f32, time: f32, wind: vec2<f32>, flux: f32) -> vec2<f32> {',
    '  let f = clamp(flux, 0.0, 1.0);',
    '  let amp = 0.5 + 0.5 * f;',
    '  let sp = 0.85 + 0.65 * f;',
    '  var g = vec2<f32>(0.0, 0.0);',
    '  let ph1 = (x * wind.x + y * wind.y) * 2.0 - time * sp * 1.5;',
    '  let s1 = cos(ph1) * 0.5 * 2.0;',
    '  g = g + vec2<f32>(wind.x, wind.y) * s1;',
    '  let w2 = vec2<f32>(wind.x * 0.743 - wind.y * 0.669, wind.x * 0.669 + wind.y * 0.743);',
    '  let ph2 = (x * w2.x + y * w2.y) * 3.3 - time * sp * 1.1 + 1.7;',
    '  let s2 = cos(ph2) * 0.28 * 3.3;',
    '  g = g + w2 * s2;',
    '  let ph3 = (-x * wind.y + y * wind.x) * 1.7 - time * sp * 0.7 + 4.2;',
    '  let s3 = cos(ph3) * 0.2 * 1.7;',
    '  g = g + vec2<f32>(-wind.y, wind.x) * s3;',
    '  return g * amp * 0.28;',
    '}',
    'fn shadeWater(terrain: vec3<f32>, depth: f32, speed: f32, flux: f32, uv: vec2<f32>, time: f32) -> vec3<f32> {',
    '  if (depth <= 1e-4) { return terrain; }',
    '  let base = depthColor(depth);',
    '  let bedMix = 1.0 - exp(-depth / 0.9);',
    '  var rgb = mix(terrain, base, bedMix);',
    '  let wind = params.c.xy;',
    '  let n = rippleNormal(uv.x, uv.y, time, wind, flux);',
    '  let N = normalize(vec3<f32>(n.x, n.y, 1.0));',
    '  let V = vec3<f32>(0.0, 0.32, 0.947);',
    '  let ndv = clamp(dot(N, V), 0.0, 1.0);',
    '  let fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 5.0);',
    '  let skyMix = clamp(0.45 + 0.35 * N.y + 0.15 * N.x, 0.0, 1.0);',
    '  let L = vec3<f32>(-0.42, -0.55, 0.72);',
    '  let H = normalize(L + V);',
    '  let specular = pow(clamp(dot(N, H), 0.0, 1.0), 96.0) * (0.85 + 0.5 * flux);',
    '  let shade = 0.88 + 0.12 * clamp(dot(N.xy, wind) * 0.5 + 0.5, 0.0, 1.0);',
    '  rgb = rgb * shade;',
    '  let reflectCol = mix(vec3<f32>(176.0, 208.0, 228.0), vec3<f32>(36.0, 92.0, 158.0), skyMix);',
    '  rgb = mix(rgb, reflectCol, fresnel * 0.6);',
    '  rgb = rgb + vec3<f32>(255.0, 244.0, 214.0) * specular * 0.9;',
    '  let foam = foamAmount(depth, uv, time, wind, flux);',
    '  rgb = mix(rgb, vec3<f32>(238.0, 248.0, 252.0), foam);',
    '  return clamp(rgb, vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(255.0, 255.0, 255.0));',
    '}',
    '@fragment',
    'fn fs(input: VOut) -> @location(0) vec4<f32> {',
    '  let grid = params.b.xy;',
    '  let gridPos = vec2<f32>(input.uv.x * grid.x, (1.0 - input.uv.y) * grid.y);',
    '  let size = vec2<i32>(i32(grid.x), i32(grid.y));',
    '  let maxIndex = size - vec2<i32>(1, 1);',
    '  let cell = vec2<i32>(clamp(i32(floor(gridPos.x)), 0, maxIndex.x), clamp(i32(floor(gridPos.y)), 0, maxIndex.y));',
    '  let tNear = textureLoad(uTerrain, cell, 0);',
    '  let state = tNear.g;',
    '  if (state < 0.5) { return vec4<f32>(85.0 / 255.0, 85.0 / 255.0, 85.0 / 255.0, 1.0); }',
    '  if (state < 1.5) {',
    '    if (params.a.w > 0.5 || tNear.r < params.a.z) {',
    '      return vec4<f32>(8.0 / 255.0, 39.0 / 255.0, 61.0 / 255.0, 1.0);',
    '    }',
    '    return vec4<f32>(terrainColor(tNear.r) / 255.0, 1.0);',
    '  }',
    '  let cp = gridPos - vec2<f32>(0.5, 0.5);',
    '  let c0 = vec2<i32>(i32(floor(cp.x)), i32(floor(cp.y)));',
    '  let f = fract(cp);',
    '  let c00 = vec2<i32>(clamp(c0.x, 0, maxIndex.x), clamp(c0.y, 0, maxIndex.y));',
    '  let c10 = vec2<i32>(clamp(c0.x + 1, 0, maxIndex.x), clamp(c0.y, 0, maxIndex.y));',
    '  let c01 = vec2<i32>(clamp(c0.x, 0, maxIndex.x), clamp(c0.y + 1, 0, maxIndex.y));',
    '  let c11 = vec2<i32>(clamp(c0.x + 1, 0, maxIndex.x), clamp(c0.y + 1, 0, maxIndex.y));',
    '  let t00 = textureLoad(uTerrain, c00, 0);',
    '  let t10 = textureLoad(uTerrain, c10, 0);',
    '  let t01 = textureLoad(uTerrain, c01, 0);',
    '  let t11 = textureLoad(uTerrain, c11, 0);',
    '  let w00 = textureLoad(uWater, c00, 0);',
    '  let w10 = textureLoad(uWater, c10, 0);',
    '  let w01 = textureLoad(uWater, c01, 0);',
    '  let w11 = textureLoad(uWater, c11, 0);',
    '  let inside = c0.x >= 0 && c0.y >= 0 && c0.x + 1 < size.x && c0.y + 1 < size.y &&',
    '    t00.g > 0.5 && t00.g < 1.5 && t10.g > 0.5 && t10.g < 1.5 &&',
    '    t01.g > 0.5 && t01.g < 1.5 && t11.g > 0.5 && t11.g < 1.5;',
    '  var elev: f32 = 0.0;',
    '  var depth: f32 = 0.0;',
    '  var speed: f32 = 0.0;',
    '  if (inside) {',
    '    elev = mix(mix(t00.r, t10.r, f.x), mix(t01.r, t11.r, f.x), f.y);',
    '    depth = mix(mix(w00.r, w10.r, f.x), mix(w01.r, w11.r, f.x), f.y);',
    '    speed = mix(mix(w00.g, w10.g, f.x), mix(w01.g, w11.g, f.x), f.y);',
    '  } else {',
    '    elev = tNear.r;',
    '    let wn = textureLoad(uWater, cell, 0);',
    '    depth = wn.r;',
    '    speed = wn.g;',
    '  }',
    '  let terr = terrainColor(elev);',
    '  var col: vec3<f32> = vec3<f32>(0.0, 0.0, 0.0);',
    '  let time = params.a.x;',
    '  let viewMode = params.a.y;',
    '  let speedScale = params.c.z;',
    '  if (viewMode > 0.5) {',
    '    if (depth > 1e-4) { col = speedColor(speed, speedScale); } else { col = terr; }',
    '  } else {',
    '    let flux = select(0.0, clamp(speed / max(speedScale, 1e-9), 0.0, 1.0), speedScale > 0.0);',
    '    col = shadeWater(terr, depth, speed, flux, gridPos, time);',
    '  }',
    '  return vec4<f32>(clamp(col, vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(255.0, 255.0, 255.0)) / 255.0, 1.0);',
    '}'
  ].join('\n');

  function createWebGPURenderer(canvas, env) {
    var context = env || {};
    var nav = context.navigator;
    if (nav === undefined) nav = typeof navigator !== 'undefined' ? navigator : null;
    if (!canvas || typeof canvas.getContext !== 'function' || !nav || !nav.gpu ||
        typeof nav.gpu.requestAdapter !== 'function') return Promise.resolve(null);
    var device = null, gpuContext = null, pipeline = null, uniformBuffer = null;
    var terrainTex = null, waterTex = null, bindGroup = null, lastGrid = null;
    var terrainScratch = null, waterScratch = null;
    var renderer = null;
    var format = typeof nav.gpu.getPreferredCanvasFormat === 'function' ? nav.gpu.getPreferredCanvasFormat() : 'bgra8unorm';
    var texUsage = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage : { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
    var bufUsage = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage : { UNIFORM: 0x40, COPY_DST: 0x08 };
    var texFlags = (texUsage.TEXTURE_BINDING || 0x04) | (texUsage.COPY_DST || 0x02);
    var bufFlags = (bufUsage.UNIFORM || 0x40) | (bufUsage.COPY_DST || 0x08);
    var params = new Float32Array(12);
    var padCache = null;

    function preparePad(cols, rows) {
      var stride = Math.ceil(cols / 16) * 16;
      if (padCache && padCache.cols === cols && padCache.rows === rows) return padCache;
      padCache = {
        cols: cols, rows: rows, stride: stride, bytesPerRow: stride * 16,
        terrain: stride === cols ? null : new Float32Array(stride * rows * 4),
        water: stride === cols ? null : new Float32Array(stride * rows * 4)
      };
      return padCache;
    }

    function uploadTexture(texture, data, cols, rows, kind) {
      var pad = preparePad(cols, rows);
      var payload = data;
      if (pad.stride !== cols) {
        payload = kind === 'terrain' ? pad.terrain : pad.water;
        for (var y = 0; y < rows; y++) {
          payload.set(data.subarray(y * cols * 4, (y + 1) * cols * 4), y * pad.stride * 4);
        }
      }
      device.queue.writeTexture(
        { texture: texture },
        payload,
        { bytesPerRow: pad.bytesPerRow, rowsPerImage: rows },
        { width: cols, height: rows, depthOrArrayLayers: 1 }
      );
    }

    return Promise.resolve().then(function () {
      return nav.gpu.requestAdapter();
    }).then(function (adapter) {
      if (!adapter) return null;
      return adapter.requestDevice();
    }).then(function (createdDevice) {
      if (!createdDevice) return null;
      device = createdDevice;
      gpuContext = canvas.getContext('webgpu');
      if (!gpuContext || typeof gpuContext.configure !== 'function') throw new Error('WebGPU canvas context unavailable.');
      gpuContext.configure({ device: device, format: format, alphaMode: 'opaque' });
      var module = device.createShaderModule({ code: WGSL_SHADER });
      var checkCompilation = module.getCompilationInfo ? module.getCompilationInfo() : Promise.resolve({ messages: [] });
      return Promise.resolve(checkCompilation).then(function (info) {
        var messages = (info && info.messages) || [];
        for (var i = 0; i < messages.length; i++) {
          if (messages[i].type === 'error') throw new Error('WGSL error: ' + messages[i].message);
        }
        pipeline = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module: module, entryPoint: 'vs' },
          fragment: { module: module, entryPoint: 'fs', targets: [{ format: format }] },
          primitive: { topology: 'triangle-list' }
        });
        uniformBuffer = device.createBuffer({ size: 48, usage: bufFlags });
        renderer = {
          backend: 'webgpu',
          name: 'WebGPU',
          canvas: canvas,
          lost: false,
          resize: function (w, h) {
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
          },
          draw: function (frame) {
            if (renderer.lost) throw new Error('WebGPU device lost.');
            var grid = frame.grid;
            var cols = grid.cols, rows = grid.rows;
            if (lastGrid !== grid) {
              if (terrainTex && terrainTex.destroy) terrainTex.destroy();
              if (waterTex && waterTex.destroy) waterTex.destroy();
              terrainTex = device.createTexture({ size: [cols, rows, 1], format: 'rgba32float', usage: texFlags });
              waterTex = device.createTexture({ size: [cols, rows, 1], format: 'rgba32float', usage: texFlags });
              terrainScratch = packTerrainTexture(grid, terrainScratch);
              uploadTexture(terrainTex, terrainScratch, cols, rows, 'terrain');
              bindGroup = device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries: [
                  { binding: 0, resource: { buffer: uniformBuffer } },
                  { binding: 1, resource: terrainTex.createView() },
                  { binding: 2, resource: waterTex.createView() }
                ]
              });
              lastGrid = grid;
            }
            waterScratch = packWaterTexture(grid, frame.sim, waterScratch);
            uploadTexture(waterTex, waterScratch, cols, rows, 'water');
            params[0] = frame.time || 0;
            params[1] = frame.view === 'speed' ? 1 : 0;
            params[2] = Number.isFinite(frame.seaLevel) ? frame.seaLevel : 0;
            params[3] = grid.format === 'hiveterra-grid-v1' ? 1 : 0;
            params[4] = cols; params[5] = rows; params[6] = grid.min; params[7] = grid.max;
            params[8] = Number.isFinite(frame.windX) ? frame.windX : DEFAULT_WIND[0];
            params[9] = Number.isFinite(frame.windY) ? frame.windY : DEFAULT_WIND[1];
            params[10] = Number.isFinite(frame.speedScale) ? frame.speedScale : 1e-4;
            params[11] = 0;
            device.queue.writeBuffer(uniformBuffer, 0, params);
            var view = gpuContext.getCurrentTexture().createView();
            var encoder = device.createCommandEncoder();
            var pass = encoder.beginRenderPass({
              colorAttachments: [{
                view: view,
                clearValue: { r: 7 / 255, g: 23 / 255, b: 36 / 255, a: 1 },
                loadOp: 'clear',
                storeOp: 'store'
              }]
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.draw(3);
            pass.end();
            device.queue.submit([encoder.finish()]);
            return true;
          },
          dispose: function () {
            try {
              if (terrainTex) terrainTex.destroy();
              if (waterTex) waterTex.destroy();
              if (uniformBuffer) uniformBuffer.destroy();
              if (device && device.destroy) device.destroy();
            } catch (err) { /* ignore cleanup errors */ }
          }
        };
        if (device.lost && device.lost.then) {
          device.lost.then(function () {
            if (!renderer) return;
            renderer.lost = true;
            if (typeof renderer.onLost === 'function') renderer.onLost();
          });
        }
        return renderer;
      });
    }).catch(function () {
      if (device && device.destroy) {
        try { device.destroy(); } catch (err) { /* ignore */ }
      }
      return null;
    });
  }

  return {
    WET_EPS: WET_EPS,
    DEFAULT_WIND: DEFAULT_WIND,
    QUALITY: QUALITY,
    colors: {
      noData: NO_DATA, reservoir: RESERVOIR, terrainLow: TERRAIN_LOW, terrainSpan: TERRAIN_SPAN,
      shallow: WATER_SHALLOW, mid: WATER_MID, deep: WATER_DEEP
    },
    terrainColor: terrainColor,
    depthColor: depthColor,
    speedColor: speedColor,
    rippleNormal: rippleNormal,
    foamAmount: foamAmount,
    opticalTerms: opticalTerms,
    shadeWaterPixel: shadeWaterPixel,
    renderPixels: renderPixels,
    packTerrainTexture: packTerrainTexture,
    packWaterTexture: packWaterTexture,
    resolveQuality: resolveQuality,
    canUseWebGPU: canUseWebGPU,
    pickBackend: pickBackend,
    createCpuRenderer: createCpuRenderer,
    createWebGL2Renderer: createWebGL2Renderer,
    createWebGPURenderer: createWebGPURenderer,
    glslSources: { vertex: GLSL_VERTEX, fragment: GLSL_FRAGMENT },
    wgslSource: WGSL_SHADER
  };
}));
