/* Mission 017: Cinematic orbital Earth renderer.
 * Supports natural-color progressive NASA Blue Marble imagery (LOD 0/1 + regional LOD 2),
 * independent GEBCO 2025 scientific elevation/bathymetry layer, hybrid blend,
 * realistic directional solar shading, smooth day/night twilight terminator,
 * thin Rayleigh atmospheric limb & halo, optional seam-free 3D procedural clouds,
 * and low-power Canvas2D fallback parity.
 * Pure ES5 UMD; zero external dependencies. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HiveTerraGlobeRender = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEG = Math.PI / 180;

  function clamp(x, min, max) { return Math.max(min, Math.min(max, x)); }

  function defaultOptions() {
    return {
      layer: 'elevation',       // 'natural' | 'elevation' | 'hybrid'
      lighting: 'daylight',     // 'daylight' | 'terminator' | 'flat'
      sunLonOffset: 38,         // degrees offset from view longitude in daylight mode
      sunLat: 18,               // solar declination in degrees
      clouds: false,            // illustrative procedural orbital clouds (never live weather)
      cloudPhase: 0,            // radians longitudinal drift
      atmosphere: true,         // thin Rayleigh limb + outer corona
      starfield: true           // subtle deep-space background stars
    };
  }

  function mergeOptions(base, next) {
    if (!next || typeof next !== 'object') return base;
    if (next.layer === 'natural' || next.layer === 'elevation' || next.layer === 'hybrid') base.layer = next.layer;
    if (next.lighting === 'daylight' || next.lighting === 'terminator' || next.lighting === 'flat') base.lighting = next.lighting;
    if (Number.isFinite(next.sunLonOffset)) base.sunLonOffset = next.sunLonOffset;
    if (Number.isFinite(next.sunLat)) base.sunLat = clamp(next.sunLat, -60, 60);
    if (typeof next.clouds === 'boolean') base.clouds = next.clouds;
    if (Number.isFinite(next.cloudPhase)) base.cloudPhase = next.cloudPhase;
    if (typeof next.atmosphere === 'boolean') base.atmosphere = next.atmosphere;
    if (typeof next.starfield === 'boolean') base.starfield = next.starfield;
    return base;
  }

  function computeSunDir(v, opts) {
    var lonOffset = opts.lighting === 'terminator' ? 84 : opts.sunLonOffset;
    var sunLon = (v.lon + lonOffset) * DEG;
    var sunLat = (opts.lighting === 'terminator' ? 12 : opts.sunLat) * DEG;
    var cl = Math.cos(sunLat);
    return [cl * Math.cos(sunLon), Math.sin(sunLat), cl * Math.sin(sunLon)];
  }

  // Fast seam-free 3D trigonometric cloud veil for Canvas2D low-power fallback.
  function cpuCloudDensity(wx, wy, wz, phase) {
    var cp = Math.cos(phase), sp = Math.sin(phase);
    var rx = wx * cp - wz * sp;
    var rz = wx * sp + wz * cp;
    var ry = wy;
    var w1 = Math.sin(rx * 5.3 + ry * 3.1 + rz * 4.7);
    var w2 = Math.sin(rx * 11.2 - ry * 8.4 + rz * 9.6 + w1 * 1.4);
    var w3 = Math.cos(rx * 21.0 + ry * 14.0 - rz * 17.5 + w2 * 0.9);
    var band = 0.65 + 0.35 * Math.cos(ry * 4.2);
    var raw = (0.5 + 0.28 * w1 + 0.16 * w2 + 0.08 * w3) * band;
    return clamp((raw - 0.56) * 2.8, 0, 0.72);
  }

  /**
   * Preserves original signature cpuPixels(core, texture, v, w, h, pixels, opticalScale)
   * while supporting optional 8th argument `state` for Mission 017 natural imagery,
   * directional terminator, atmosphere rim, and procedural clouds.
   */
  function cpuPixels(core, texture, v, w, h, pixels, opticalScale, state) {
    var scale = Number.isFinite(opticalScale) && opticalScale > 0 ? opticalScale : 1;
    var r = core.radius(w, h, v) * scale;
    var b = core.basis(v);
    var cx = w / 2, cy = h / 2;

    var useEnhanced = Boolean(state && state.enhanced);
    var opts = useEnhanced ? state.opts : null;
    var imgData = useEnhanced ? state.imageryData : null;
    var imgW = useEnhanced ? state.imageryW : 0;
    var imgH = useEnhanced ? state.imageryH : 0;
    var sun = useEnhanced ? computeSunDir(v, opts) : null;
    var layer = useEnhanced ? opts.layer : 'elevation';
    var flatLight = useEnhanced && opts.lighting === 'flat';
    var cloudsOn = useEnhanced && opts.clouds;
    var cloudPhase = useEnhanced ? opts.cloudPhase : 0;
    var atmoOn = !useEnhanced || opts.atmosphere;

    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var k = (y * w + x) * 4;
        var nx = (x + 0.5 - cx) / r;
        var ny = (cy - y - 0.5) / r;
        var q = nx * nx + ny * ny;

        if (q > 1) {
          var halo = atmoOn ? Math.max(0, 1 - (q - 1) / 0.065) : 0;
          halo = halo * halo * 0.48;
          if (useEnhanced && halo > 0.002) {
            var invLen = 1 / Math.sqrt(q);
            var hwx = b.right[0] * nx * invLen + b.up[0] * ny * invLen;
            var hwy = b.right[1] * nx * invLen + b.up[1] * ny * invLen;
            var hwz = b.right[2] * nx * invLen + b.up[2] * ny * invLen;
            var hSun = flatLight ? 1 : clamp((hwx * sun[0] + hwy * sun[1] + hwz * sun[2]) * 1.1 + 0.45, 0.14, 1.0);
            halo *= hSun;
          }
          pixels[k] = Math.min(255, Math.round(7 + 52 * halo));
          pixels[k + 1] = Math.min(255, Math.round(15 + 145 * halo));
          pixels[k + 2] = Math.min(255, Math.round(27 + 215 * halo));
          pixels[k + 3] = 255;
          continue;
        }

        var p = core.fromDisk(nx, ny, b);
        var cr, cg, cb;

        if (!useEnhanced) {
          var ei = 4 * core.sampleIndex(p.lat, p.lon);
          var light = Math.max(0, (-0.47 * nx + 0.32 * ny + 0.82 * p.z));
          var s = 0.58 + 0.42 * light + 0.10 * Math.pow(1 - p.z, 2);
          pixels[k] = Math.min(255, Math.round(texture[ei] * s));
          pixels[k + 1] = Math.min(255, Math.round(texture[ei + 1] * s));
          pixels[k + 2] = Math.min(255, Math.round(texture[ei + 2] * s));
          pixels[k + 3] = 255;
          continue;
        }

        // Sample GEBCO scientific elevation color if needed
        var elevIdx = 4 * core.sampleIndex(p.lat, p.lon);
        var er = texture[elevIdx], eg = texture[elevIdx + 1], eb = texture[elevIdx + 2];

        if ((layer === 'natural' || layer === 'hybrid') && imgData && imgW > 0 && imgH > 0) {
          var u = ((p.lon + 180) / 360) % 1;
          if (u < 0) u += 1;
          var vImg = clamp((90 - p.lat) / 180, 0, 0.9999);
          var ix = Math.floor(u * imgW) % imgW;
          var iy = Math.floor(vImg * imgH);
          var ii = (iy * imgW + ix) * 4;
          var nr = imgData[ii], ng = imgData[ii + 1], nb = imgData[ii + 2];
          if (layer === 'hybrid') {
            cr = nr * 0.62 + er * 0.38;
            cg = ng * 0.62 + eg * 0.38;
            cb = nb * 0.62 + eb * 0.38;
          } else {
            cr = nr; cg = ng; cb = nb;
          }
        } else {
          cr = er; cg = eg; cb = eb;
        }

        // World normal on unit sphere
        var wx = b.right[0] * nx + b.up[0] * ny + b.front[0] * p.z;
        var wy = b.right[1] * nx + b.up[1] * ny + b.front[1] * p.z;
        var wz = b.right[2] * nx + b.up[2] * ny + b.front[2] * p.z;

        var ndotl = flatLight ? 0.95 : (wx * sun[0] + wy * sun[1] + wz * sun[2]);
        var day = flatLight ? 1.0 : clamp((ndotl + 0.08) / 0.28, 0, 1);
        day = day * day * (3 - 2 * day);
        var diffuse = flatLight ? 1.0 : (0.16 + 0.88 * Math.max(0, ndotl) * 0.82 + 0.22 * day);
        var twilight = flatLight ? 0 : Math.exp(-Math.pow((ndotl + 0.01) / 0.068, 2));

        // Optional procedural clouds
        if (cloudsOn) {
          var cd = cpuCloudDensity(wx, wy, wz, cloudPhase);
          if (cd > 0.01) {
            var cLit = flatLight ? 0.96 : (0.14 + 0.86 * day);
            cr = cr * (1 - cd * 0.82) + (242 * cLit + 36 * twilight) * cd * 0.82;
            cg = cg * (1 - cd * 0.82) + (246 * cLit + 18 * twilight) * cd * 0.82;
            cb = cb * (1 - cd * 0.82) + (252 * cLit + 8 * twilight) * cd * 0.82;
          }
        }

        // Apply solar lighting + delicate twilight band + cool night ambient
        var rOut = cr * diffuse + twilight * 13;
        var gOut = cg * diffuse + twilight * 5;
        var bOut = cb * (diffuse + (1 - day) * 0.08) + twilight * 2;

        // Thin Rayleigh blue atmospheric rim
        if (atmoOn) {
          var rim = Math.pow(1 - p.z, 2.8) * (flatLight ? 0.55 : (0.14 + 0.72 * day));
          rOut += 62 * rim;
          gOut += 155 * rim;
          bOut += 245 * rim;
        }

        pixels[k] = clamp(Math.round(rOut), 0, 255);
        pixels[k + 1] = clamp(Math.round(gOut), 0, 255);
        pixels[k + 2] = clamp(Math.round(bOut), 0, 255);
        pixels[k + 3] = 255;
      }
    }
    return pixels;
  }

  function canvasRenderer(core, canvas, texture) {
    var ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw Error('Canvas rendering unavailable.');
    var image = null;
    var currentTexture = texture;
    var opts = defaultOptions();
    var enhanced = false;
    var imageryData = null, imageryW = 0, imageryH = 0;
    var scratchCanvas = null, scratchCtx = null;

    function extractCanvasPixels(sourceCanvas) {
      if (!sourceCanvas || !(sourceCanvas.width > 0) || !(sourceCanvas.height > 0)) return;
      // Downsample imagery to 512x256 for fast low-power Canvas2D pixel sampling (512 KiB).
      var tw = Math.min(512, sourceCanvas.width);
      var th = Math.min(256, sourceCanvas.height);
      if (typeof document !== 'undefined' && document.createElement) {
        if (!scratchCanvas) {
          scratchCanvas = document.createElement('canvas');
          scratchCtx = scratchCanvas.getContext ? scratchCanvas.getContext('2d') : null;
        }
        if (scratchCtx) {
          if (scratchCanvas.width !== tw || scratchCanvas.height !== th) {
            scratchCanvas.width = tw;
            scratchCanvas.height = th;
          }
          scratchCtx.drawImage(sourceCanvas, 0, 0, tw, th);
          try {
            imageryData = scratchCtx.getImageData(0, 0, tw, th).data;
            imageryW = tw;
            imageryH = th;
          } catch (_) {
            imageryData = null;
          }
        }
      }
    }

    return {
      name: 'Canvas2D fallback',
      updateTexture: function (nextTexture) { currentTexture = nextTexture; },
      setImagery: function (sourceCanvas) {
        enhanced = true;
        extractCanvasPixels(sourceCanvas);
      },
      setDetailImagery: function () { /* low-power Canvas2D uses global imagery only */ },
      setOptions: function (nextOpts) {
        enhanced = true;
        mergeOptions(opts, nextOpts);
      },
      getDiagnostics: function () {
        return {
          name: 'Canvas2D fallback',
          backend: 'canvas2d',
          layer: opts.layer,
          lighting: opts.lighting,
          clouds: opts.clouds,
          hasImagery: Boolean(imageryData),
          hasDetail: false,
          textureBytes: (currentTexture ? currentTexture.byteLength : 0) + (imageryData ? imageryData.byteLength : 0)
        };
      },
      dispose: function () {
        image = null;
        imageryData = null;
        if (scratchCanvas) { scratchCanvas.width = 0; scratchCanvas.height = 0; }
      },
      draw: function (v, opticalScale) {
        var w = canvas.width, h = canvas.height;
        if (!image || image.width !== w || image.height !== h) image = ctx.createImageData(w, h);
        cpuPixels(core, currentTexture, v, w, h, image.data, opticalScale, {
          enhanced: enhanced,
          opts: opts,
          imageryData: imageryData,
          imageryW: imageryW,
          imageryH: imageryH
        });
        ctx.putImageData(image, 0, 0);
      }
    };
  }

  function webglRenderer(core, canvas, texture) {
    var gl = canvas.getContext('webgl', {
      alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power'
    });
    if (!gl) throw Error('WebGL unavailable.');
    var high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    var opts = defaultOptions();
    var hasImagery = false;
    var hasDetail = false;
    var detailBounds = [-99, 36, -72, 54];
    var imageryBytes = 0;
    var detailBytes = 0;

    var vertex = 'attribute vec2 a; void main(){gl_Position=vec4(a,0.0,1.0);}';
    var fragment = [
      'precision ' + (high && high.precision > 0 ? 'highp' : 'mediump') + ' float;',
      'uniform vec2 size;',
      'uniform float radius;',
      'uniform vec3 front;',
      'uniform vec3 right;',
      'uniform vec3 up;',
      'uniform vec3 sunDir;',
      'uniform sampler2D surface;',
      'uniform sampler2D imagery;',
      'uniform sampler2D detailTex;',
      'uniform float hasImagery;',
      'uniform float hasDetail;',
      'uniform vec4 detailBounds;',
      'uniform float layerMode;',   // 0 = elevation, 1 = natural, 2 = hybrid
      'uniform float lightingMode;', // 0 = daylight, 1 = terminator, 2 = flat
      'uniform float cloudsOn;',
      'uniform float cloudPhase;',
      'uniform float atmoOn;',
      'uniform float starsOn;',
      'const float PI = 3.141592653589793;',
      'const float RAD2DEG = 57.29577951308232;',
      '',
      'float hash31(vec3 p) {',
      '  p = fract(p * 0.1031);',
      '  p += dot(p, p.yzx + 33.33);',
      '  return fract((p.x + p.y) * p.z);',
      '}',
      'float noise3(vec3 p) {',
      '  vec3 i = floor(p);',
      '  vec3 f = fract(p);',
      '  f = f * f * (3.0 - 2.0 * f);',
      '  float n000 = hash31(i);',
      '  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));',
      '  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));',
      '  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));',
      '  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));',
      '  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));',
      '  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));',
      '  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));',
      '  float nx00 = mix(n000, n100, f.x);',
      '  float nx10 = mix(n010, n110, f.x);',
      '  float nx01 = mix(n001, n101, f.x);',
      '  float nx11 = mix(n011, n111, f.x);',
      '  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);',
      '}',
      'float cloudFbm(vec3 w, float phase) {',
      '  float c = cos(phase); float s = sin(phase);',
      '  vec3 p = vec3(w.x * c - w.z * s, w.y, w.x * s + w.z * c);',
      '  vec3 warp = vec3(noise3(p * 2.6 + 4.1), noise3(p * 2.6 + 11.7), noise3(p * 2.6 + 19.3)) - 0.5;',
      '  vec3 q = p * 3.8 + warp * 1.15;',
      '  float f = 0.52 * noise3(q);',
      '  f += 0.27 * noise3(q * 2.07 + 7.3);',
      '  f += 0.14 * noise3(q * 4.19 + 13.1);',
      '  f += 0.07 * noise3(q * 8.31 + 23.7);',
      '  float latBand = 0.80 + 0.20 * cos(w.y * 4.2);',
      '  return smoothstep(0.49, 0.77, f * latBand);',
      '}',
      '',
      'void main() {',
      '  vec2 p = (gl_FragCoord.xy - size * 0.5) / radius;',
      '  float q = dot(p, p);',
      '  if (q > 1.0) {',
      '    vec3 bg = vec3(7.0, 15.0, 27.0) / 255.0;',
      '    if (starsOn > 0.5) {',
      '      vec2 cell = floor(gl_FragCoord.xy / 3.0);',
      '      float sh = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);',
      '      float star = step(0.9965, sh) * (0.22 + 0.55 * fract(sh * 97.1));',
      '      bg += vec3(0.75, 0.86, 1.0) * star;',
      '    }',
      '    if (atmoOn > 0.5) {',
      '      float dist = sqrt(q) - 1.0;',
      '      float outerGlow = exp(-dist * 24.0) * 0.58 + exp(-dist * 7.5) * 0.16;',
      '      vec2 pn = p / sqrt(q);',
      '      vec3 limbW = normalize(right * pn.x + up * pn.y);',
      '      float limbSun = lightingMode > 1.5 ? 0.92 : clamp(dot(limbW, sunDir) * 1.15 + 0.42, 0.12, 1.0);',
      '      vec3 atmoColor = mix(vec3(0.10, 0.26, 0.58), vec3(0.28, 0.64, 1.0), limbSun);',
      '      bg += atmoColor * outerGlow * limbSun;',
      '    }',
      '    gl_FragColor = vec4(min(vec3(1.0), bg), 1.0);',
      '    return;',
      '  }',
      '',
      '  float z = sqrt(max(0.0, 1.0 - q));',
      '  vec3 world = normalize(right * p.x + up * p.y + front * z);',
      '  float lon = atan(world.z, world.x);',
      '  float lat = asin(clamp(world.y, -1.0, 1.0));',
      '  float u = fract((lon + PI) / (2.0 * PI));',
      '  float vElev = clamp((lat + PI * 0.5) / PI, 0.0, 1.0);',
      '  float vImg = clamp((PI * 0.5 - lat) / PI, 0.0, 1.0);',
      '',
      '  vec3 elevCol = texture2D(surface, vec2(u, vElev)).rgb;',
      '  vec3 natCol = elevCol;',
      '  if (hasImagery > 0.5) {',
      '    natCol = texture2D(imagery, vec2(u, vImg)).rgb;',
      '    if (hasDetail > 0.5) {',
      '      float lonDeg = lon * RAD2DEG;',
      '      float latDeg = lat * RAD2DEG;',
      '      if (lonDeg >= detailBounds.x && lonDeg <= detailBounds.z && latDeg >= detailBounds.y && latDeg <= detailBounds.w) {',
      '        float du = (lonDeg - detailBounds.x) / (detailBounds.z - detailBounds.x);',
      '        float dv = (detailBounds.w - latDeg) / (detailBounds.w - detailBounds.y);',
      '        float edge = smoothstep(0.0, 0.03, du) * smoothstep(0.0, 0.03, 1.0 - du) * smoothstep(0.0, 0.03, dv) * smoothstep(0.0, 0.03, 1.0 - dv);',
      '        vec3 detCol = texture2D(detailTex, vec2(du, dv)).rgb;',
      '        natCol = mix(natCol, detCol, edge);',
      '      }',
      '    }',
      '  }',
      '',
      '  vec3 baseCol = elevCol;',
      '  if (layerMode > 0.5 && layerMode < 1.5) {',
      '    baseCol = natCol;',
      '  } else if (layerMode >= 1.5) {',
      '    baseCol = mix(natCol, elevCol, 0.38);',
      '  }',
      '',
      '  float ndotl = dot(world, sunDir);',
      '  float dayMask = lightingMode > 1.5 ? 1.0 : smoothstep(-0.10, 0.16, ndotl);',
      '  float lambert = lightingMode > 1.5 ? 0.96 : max(0.0, ndotl);',
      '  float twilight = lightingMode > 1.5 ? 0.0 : exp(-pow((ndotl + 0.01) / 0.065, 2.0));',
      '',
      '  // Subtle solar ocean specular glint over deep-water pixels',
      '  float oceanMask = clamp((baseCol.b - max(baseCol.r, baseCol.g)) * 4.5 + 0.12, 0.0, 1.0);',
      '  vec3 halfVec = normalize(sunDir + front);',
      '  float spec = lightingMode > 1.5 ? 0.0 : pow(max(0.0, dot(world, halfVec)), 28.0) * oceanMask * dayMask * 0.24;',
      '',
      '  vec3 dayLit = baseCol * (0.28 + 0.88 * pow(lambert, 0.82)) + vec3(0.75, 0.86, 1.0) * spec;',
      '  vec3 nightLit = baseCol * vec3(0.11, 0.15, 0.24);',
      '  vec3 color = mix(nightLit, dayLit, dayMask);',
      '  color += vec3(0.12, 0.048, 0.022) * twilight * (0.35 + 0.65 * (1.0 - oceanMask));',
      '',
      '  // Optional seam-free 3D procedural orbital cloud layer',
      '  if (cloudsOn > 0.5) {',
      '    float cd = cloudFbm(world, cloudPhase);',
      '    float shadow = cloudFbm(normalize(world + sunDir * 0.012), cloudPhase);',
      '    color *= 1.0 - shadow * 0.22 * dayMask;',
      '    vec3 cloudDay = vec3(0.95, 0.97, 1.0) * (0.34 + 0.72 * lambert);',
      '    vec3 cloudNight = vec3(0.08, 0.12, 0.20);',
      '    vec3 cloudCol = mix(cloudNight, cloudDay, dayMask) + vec3(0.45, 0.20, 0.09) * twilight;',
      '    color = mix(color, cloudCol, cd * 0.68);',
      '  }',
      '',
      '  // Thin Rayleigh atmospheric limb scattering',
      '  if (atmoOn > 0.5) {',
      '    float fresnel = pow(1.0 - z, 3.1);',
      '    float atmoLit = lightingMode > 1.5 ? 0.68 : (0.12 + 0.88 * dayMask);',
      '    vec3 rimCol = mix(vec3(0.16, 0.36, 0.76), vec3(0.36, 0.72, 1.0), atmoLit);',
      '    rimCol += vec3(0.42, 0.18, 0.06) * twilight * 0.8;',
      '    color += rimCol * fresnel * (0.28 + 0.62 * atmoLit);',
      '  }',
      '',
      '  gl_FragColor = vec4(min(vec3(1.0), color), 1.0);',
      '}'
    ].join('\n');

    function compileShader(type, source) {
      var s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw Error(gl.getShaderInfoLog(s) || 'Shader compile failed.');
      }
      return s;
    }

    var vs = compileShader(gl.VERTEX_SHADER, vertex);
    var fs = compileShader(gl.FRAGMENT_SHADER, fragment);
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw Error(gl.getProgramInfoLog(prog) || 'Shader link failed.');
    }
    gl.useProgram(prog);

    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var pos = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    function createTex(unit, wrapS) {
      var t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }

    var texSurface = createTex(0, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, core.COLS, core.ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, texture);

    // 1x1 placeholder textures for imagery (unit 1, REPEAT on S for zero antimeridian seam!)
    // and regional detail patch (unit 2, CLAMP_TO_EDGE) so shader units are always complete.
    var blank1x1 = new Uint8Array([7, 15, 27, 255]);
    var texImagery = createTex(1, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, blank1x1);

    var texDetail = createTex(2, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, blank1x1);

    var u = {};
    [
      'size', 'radius', 'front', 'right', 'up', 'sunDir',
      'surface', 'imagery', 'detailTex',
      'hasImagery', 'hasDetail', 'detailBounds',
      'layerMode', 'lightingMode', 'cloudsOn', 'cloudPhase', 'atmoOn', 'starsOn'
    ].forEach(function (n) { u[n] = gl.getUniformLocation(prog, n); });

    gl.uniform1i(u.surface, 0);
    gl.uniform1i(u.imagery, 1);
    gl.uniform1i(u.detailTex, 2);

    return {
      name: 'WebGL',
      updateTexture: function (nextTexture) {
        if (gl.isContextLost()) return;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texSurface);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, core.COLS, core.ROWS, gl.RGBA, gl.UNSIGNED_BYTE, nextTexture);
      },
      setImagery: function (sourceCanvas) {
        if (gl.isContextLost() || !sourceCanvas || !(sourceCanvas.width > 0)) return;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, texImagery);
        // Ensure NPOT/POT compatibility: power-of-two atlas (2048x1024 or 4096x2048) supports REPEAT in WebGL1!
        var isPot = (sourceCanvas.width & (sourceCanvas.width - 1)) === 0 && (sourceCanvas.height & (sourceCanvas.height - 1)) === 0;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, isPot ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
        hasImagery = true;
        imageryBytes = sourceCanvas.width * sourceCanvas.height * 4;
      },
      setDetailImagery: function (sourceCanvas, bounds, ready) {
        if (gl.isContextLost()) return;
        if (!sourceCanvas || !ready || !bounds || bounds.length !== 4 || !(sourceCanvas.width > 0)) {
          hasDetail = false;
          detailBytes = 0;
          return;
        }
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, texDetail);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
        detailBounds = bounds.slice();
        hasDetail = true;
        detailBytes = sourceCanvas.width * sourceCanvas.height * 4;
      },
      setOptions: function (nextOpts) {
        mergeOptions(opts, nextOpts);
      },
      getDiagnostics: function () {
        return {
          name: 'WebGL',
          backend: 'webgl',
          layer: opts.layer,
          lighting: opts.lighting,
          clouds: opts.clouds,
          hasImagery: hasImagery,
          hasDetail: hasDetail,
          textureBytes: core.COLS * core.ROWS * 4 + imageryBytes + detailBytes
        };
      },
      dispose: function () {
        if (gl.isContextLost()) return;
        gl.deleteTexture(texSurface);
        gl.deleteTexture(texImagery);
        gl.deleteTexture(texDetail);
        gl.deleteBuffer(buffer);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      },
      draw: function (v, opticalScale) {
        if (gl.isContextLost()) throw Error('WebGL context lost.');
        var scale = Number.isFinite(opticalScale) && opticalScale > 0 ? opticalScale : 1;
        var w = canvas.width, h = canvas.height, b = core.basis(v);
        var sun = computeSunDir(v, opts);
        var layerNum = opts.layer === 'natural' ? 1 : (opts.layer === 'hybrid' ? 2 : 0);
        var lightNum = opts.lighting === 'terminator' ? 1 : (opts.lighting === 'flat' ? 2 : 0);

        gl.viewport(0, 0, w, h);
        gl.uniform2f(u.size, w, h);
        gl.uniform1f(u.radius, core.radius(w, h, v) * scale);
        gl.uniform3fv(u.front, b.front);
        gl.uniform3fv(u.right, b.right);
        gl.uniform3fv(u.up, b.up);
        gl.uniform3fv(u.sunDir, sun);
        gl.uniform1f(u.hasImagery, hasImagery ? 1 : 0);
        gl.uniform1f(u.hasDetail, hasDetail ? 1 : 0);
        if (gl.uniform4f) gl.uniform4f(u.detailBounds, detailBounds[0], detailBounds[1], detailBounds[2], detailBounds[3]);
        gl.uniform1f(u.layerMode, layerNum);
        gl.uniform1f(u.lightingMode, lightNum);
        gl.uniform1f(u.cloudsOn, opts.clouds ? 1 : 0);
        gl.uniform1f(u.cloudPhase, opts.cloudPhase);
        gl.uniform1f(u.atmoOn, opts.atmosphere ? 1 : 0);
        gl.uniform1f(u.starsOn, opts.starfield ? 1 : 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
  }

  return { cpuPixels: cpuPixels, canvasRenderer: canvasRenderer, webglRenderer: webglRenderer };
}));
