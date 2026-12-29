/* Mission 016: Planetary Observatory Cockpit controller.
 * Reuses Mission 009 globe-core.js, globe-geo.js and globe-render.js (no competing renderer,
 * no 3D Three.js bundle loaded until the user enters the 3D shoreline).
 * Pure ES5 IIFE; zero external dependencies. */
(function () {
  'use strict';

  var core = window.HiveTerraGlobe || null;
  var geo = window.HiveTerraGlobeGeo || null;
  var render = window.HiveTerraGlobeRender || null;
  var $ = function (id) { return document.getElementById(id); };

  var params = new URLSearchParams(window.location ? window.location.search : '');
  var reducedMotion = Boolean(
    (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    params.get('reducedMotion') === '1'
  );
  var forceLowPower = params.get('lowpower') === '1' || params.get('mode') === 'lowpower';

  // Determine initial cockpit mode: default '/' opens Earth Observatory;
  // direct deep links (?mode=inspect, ?terrain=lake, ?terrain=synthetic) open Scientific Inspection.
  var requestedMode = params.get('mode');
  var requestedTerrain = params.get('terrain');
  var initialMode = (requestedMode === 'inspect' || requestedTerrain === 'lake' || requestedTerrain === 'synthetic')
    ? 'inspect'
    : 'earth';
  var drawerOpen = params.get('drawer') === 'open';

  var activeMode = initialMode;
  var stage = $('obsGlobeStage');
  var gpu = $('obsGlobeGPU');
  var cpu = $('obsGlobeCPU');
  var marker = $('obsGlobeMarkers');
  var overlay = marker && marker.getContext ? marker.getContext('2d') : null;

  var manifest = null;
  var streamer = null;
  var values = null;
  var texture = null;
  var renderer = null;
  var usingCPU = false;
  var frameId = 0;
  var drawCount = 0;
  var opticalScale = 1;
  var activeTransition = null;
  var hoverCoord = null;

  // Frame North America & Lake Michigan prominently on initial observatory arrival.
  var v = core ? core.view(35.5, -76.0, 1.18) : { lat: 35.5, lon: -76.0, zoom: 1.18 };
  var selected = geo && geo.REGIONS && geo.REGIONS[0]
    ? { lat: geo.REGIONS[0].lat, lon: geo.REGIONS[0].lon, region: true, regionId: geo.REGIONS[0].id }
    : null;

  var pointers = new Map();
  var gestureMoved = false;
  var downAt = null;

  function setDrawer(open) {
    drawerOpen = Boolean(open);
    var drawer = $('inspectorDrawer');
    var btn = $('toggleDrawer');
    var dockBtn = $('dockInstruments');
    if (drawer) drawer.hidden = !drawerOpen;
    if (document.body) document.body.dataset.drawer = drawerOpen ? 'open' : 'closed';
    if (btn) btn.setAttribute('aria-expanded', String(drawerOpen));
    if (dockBtn) dockBtn.setAttribute('aria-expanded', String(drawerOpen));
  }

  function setMode(mode) {
    activeMode = mode === 'inspect' ? 'inspect' : 'earth';
    if (document.body) document.body.dataset.cockpitMode = activeMode;
    var earthLayer = $('earthLayer');
    var inspectLayer = $('inspectLayer');
    if (earthLayer) earthLayer.hidden = activeMode !== 'earth';
    if (inspectLayer) inspectLayer.hidden = activeMode !== 'inspect';

    var tabEarth = $('tabEarth');
    var tabInspect = $('tabInspect');
    if (tabEarth) tabEarth.setAttribute('aria-selected', String(activeMode === 'earth'));
    if (tabInspect) tabInspect.setAttribute('aria-selected', String(activeMode === 'inspect'));

    if (activeMode === 'earth') {
      requestVisibleBands();
      redraw();
    } else if (window.__HIVETERRA_APP__ && window.__HIVETERRA_APP__.onInspectShown) {
      window.__HIVETERRA_APP__.onInspectShown();
    }
  }

  function size() {
    if (!stage) return { w: 1, h: 1 };
    var r = stage.getBoundingClientRect();
    return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
  }

  function dimension(c, w, h) {
    if (c && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; }
  }

  function fit() {
    var s = size();
    var ratio = usingCPU ? Math.min(1, 480 / Math.max(s.w, s.h)) : Math.min(1.5, window.devicePixelRatio || 1);
    var c = usingCPU ? cpu : gpu;
    dimension(c, Math.max(1, Math.round(s.w * ratio)), Math.max(1, Math.round(s.h * ratio)));
    var overlayRatio = Math.min(1.5, window.devicePixelRatio || 1);
    dimension(marker, Math.max(1, Math.round(s.w * overlayRatio)), Math.max(1, Math.round(s.h * overlayRatio)));
    return s;
  }

  function updateBackendBadge() {
    var pill = $('obsBackendPill');
    if (document.body) document.body.dataset.globeBackend = usingCPU ? 'canvas2d' : 'webgl';
    if (pill) {
      pill.textContent = usingCPU ? 'Low-power Canvas2D' : 'Earth WebGL';
      pill.dataset.mode = usingCPU ? 'cpu' : 'gpu';
    }
    var btn = $('obsLowPowerToggle');
    if (btn) {
      btn.setAttribute('aria-pressed', String(forceLowPower || usingCPU));
      btn.textContent = (forceLowPower || usingCPU) ? 'Standard GPU' : 'Low-power';
    }
  }

  function fallbackCPU() {
    if (!core || !render || !cpu || !texture) return;
    if (renderer && renderer.dispose) try { renderer.dispose(); } catch (_) {}
    usingCPU = true;
    if (gpu) gpu.hidden = true;
    cpu.hidden = false;
    renderer = render.canvasRenderer(core, cpu, texture);
    updateBackendBadge();
  }

  function initRenderer() {
    if (!core || !render || !texture) return;
    if (renderer && renderer.dispose) try { renderer.dispose(); } catch (_) {}
    if (forceLowPower) {
      fallbackCPU();
      return;
    }
    try {
      renderer = render.webglRenderer(core, gpu, texture);
      usingCPU = false;
      if (gpu) gpu.hidden = false;
      if (cpu) cpu.hidden = true;
      updateBackendBadge();
    } catch (_) {
      fallbackCPU();
    }
  }

  function projectScaled(lat, lon, s) {
    var p = core.project(lat, lon, v, s.w, s.h);
    if (opticalScale === 1) return p;
    return {
      x: s.w / 2 + (p.x - s.w / 2) * opticalScale,
      y: s.h / 2 + (p.y - s.h / 2) * opticalScale,
      visible: p.visible
    };
  }

  function coordsText(lat, lon) {
    return Math.abs(lat).toFixed(2) + '° ' + (lat >= 0 ? 'N' : 'S') + ' · ' +
      Math.abs(lon).toFixed(2) + '° ' + (lon >= 0 ? 'E' : 'W');
  }

  function drawOverlay(s) {
    if (!overlay || !core) return;
    overlay.setTransform(marker.width / s.w, 0, 0, marker.height / s.h, 0, 0);
    overlay.clearRect(0, 0, s.w, s.h);

    // Subtle expedition graticule
    overlay.save();
    overlay.strokeStyle = 'rgba(150, 204, 224, 0.10)';
    overlay.lineWidth = 1;
    var step = v.zoom >= 3 ? 15 : 30;
    for (var lat = -60; lat <= 60; lat += step) {
      overlay.beginPath();
      var started = false;
      for (var lon = -180; lon <= 180; lon += 6) {
        var gp = projectScaled(lat, lon, s);
        if (gp.visible) {
          if (!started) { overlay.moveTo(gp.x, gp.y); started = true; }
          else overlay.lineTo(gp.x, gp.y);
        } else started = false;
      }
      overlay.stroke();
    }
    for (var mlon = -180; mlon < 180; mlon += step) {
      overlay.beginPath();
      var mStarted = false;
      for (var mlat = -84; mlat <= 84; mlat += 6) {
        var mp = projectScaled(mlat, mlon, s);
        if (mp.visible) {
          if (!mStarted) { overlay.moveTo(mp.x, mp.y); mStarted = true; }
          else overlay.lineTo(mp.x, mp.y);
        } else mStarted = false;
      }
      overlay.stroke();
    }
    overlay.restore();

    // Draw verified registered survey coverage brackets & beacon.
    var regions = (geo && geo.REGIONS) ? geo.REGIONS : [core.REGION];
    for (var i = 0; i < regions.length; i++) {
      var reg = regions[i];
      var rp = projectScaled(reg.lat, reg.lon, s);
      if (!rp.visible || rp.x < -30 || rp.x > s.w + 30 || rp.y < -30 || rp.y > s.h + 30) continue;

      // Exact polygon if visible at zoom
      if (reg.footprintLatLon && reg.footprintLatLon.length === 4) {
        var pts = [];
        var allVis = true;
        for (var k = 0; k < 4; k++) {
          var fp = projectScaled(reg.footprintLatLon[k].lat, reg.footprintLatLon[k].lon, s);
          if (!fp.visible) allVis = false;
          pts.push(fp);
        }
        if (allVis && Math.hypot(pts[2].x - pts[0].x, pts[2].y - pts[0].y) >= 4) {
          overlay.beginPath();
          overlay.moveTo(pts[0].x, pts[0].y);
          for (var j = 1; j < 4; j++) overlay.lineTo(pts[j].x, pts[j].y);
          overlay.closePath();
          overlay.fillStyle = 'rgba(255, 210, 127, 0.24)';
          overlay.fill();
          overlay.lineWidth = 2;
          overlay.strokeStyle = '#ffd27f';
          overlay.stroke();
        }
      }

      // High-contrast locator bracket + luminous beacon
      var box = Math.max(14, Math.min(34, 12 + v.zoom * 3.0 * opticalScale));
      var corner = Math.max(5, box * 0.36);
      var bx = rp.x, by = rp.y;
      overlay.strokeStyle = '#ffd27f';
      overlay.lineWidth = 2;
      overlay.beginPath();
      overlay.moveTo(bx - box, by - box + corner); overlay.lineTo(bx - box, by - box); overlay.lineTo(bx - box + corner, by - box);
      overlay.moveTo(bx + box - corner, by - box); overlay.lineTo(bx + box, by - box); overlay.lineTo(bx + box, by - box + corner);
      overlay.moveTo(bx + box, by + box - corner); overlay.lineTo(bx + box, by + box); overlay.lineTo(bx + box - corner, by + box);
      overlay.moveTo(bx - box + corner, by + box); overlay.lineTo(bx - box, by + box); overlay.lineTo(bx - box, by + box - corner);
      overlay.stroke();

      overlay.beginPath();
      overlay.arc(bx, by, 7, 0, 2 * Math.PI);
      overlay.fillStyle = 'rgba(6, 14, 24, 0.85)';
      overlay.fill();
      overlay.lineWidth = 2;
      overlay.strokeStyle = '#ffd27f';
      overlay.stroke();

      overlay.beginPath();
      overlay.arc(bx, by, 2.8, 0, 2 * Math.PI);
      overlay.fillStyle = '#ffd27f';
      overlay.fill();

      var label = reg.shortName || 'Illinois Beach';
      var sub = '20 m IGLD85 · 1.2×1.0 km';
      overlay.font = '600 13px system-ui, -apple-system, sans-serif';
      overlay.textBaseline = 'middle';
      var lw = overlay.measureText(label).width;
      overlay.font = '11px system-ui, -apple-system, sans-serif';
      var sw = overlay.measureText(sub).width;
      var blockW = Math.max(lw, sw);
      var lx = bx + box + 10;
      if (lx + blockW > s.w - 10) lx = bx - box - 10 - blockW;
      lx = Math.max(10, Math.min(s.w - blockW - 10, lx));
      overlay.font = '600 13px system-ui, -apple-system, sans-serif';
      overlay.lineWidth = 4;
      overlay.strokeStyle = 'rgba(6, 14, 24, 0.92)';
      overlay.strokeText(label, lx, by - 7);
      overlay.fillStyle = '#f2f9ff';
      overlay.fillText(label, lx, by - 7);

      overlay.font = '11px system-ui, -apple-system, sans-serif';
      overlay.lineWidth = 3;
      overlay.strokeStyle = 'rgba(6, 14, 24, 0.92)';
      overlay.strokeText(sub, lx, by + 9);
      overlay.fillStyle = '#ffd27f';
      overlay.fillText(sub, lx, by + 9);
    }

    if (selected && !selected.region) {
      var sp = projectScaled(selected.lat, selected.lon, s);
      if (sp.visible) {
        overlay.beginPath();
        overlay.arc(sp.x, sp.y, 7, 0, 2 * Math.PI);
        overlay.fillStyle = 'rgba(6, 14, 24, 0.78)';
        overlay.fill();
        overlay.lineWidth = 2;
        overlay.strokeStyle = '#7de6ff';
        overlay.stroke();
      }
    }
  }

  function updateRegionCard() {
    var titleEl = $('obsRegionTitle');
    var metaEl = $('obsRegionMeta');
    var badgeEl = $('obsCoveragePill');
    var coordEl = $('obsCoordReadout');
    var pt = hoverCoord || (selected ? selected : v);

    if (coordEl && pt) {
      var utmStr = '';
      if (geo && pt.lat >= -80 && pt.lat <= 84) {
        var u = geo.latLonToUTM(pt.lat, pt.lon, (selected && selected.region) ? 16 : undefined);
        utmStr = ' · UTM ' + u.zone + u.hemisphere + ' E' + Math.round(u.easting) + ' N' + Math.round(u.northing);
      }
      coordEl.textContent = coordsText(pt.lat, pt.lon) + utmStr;
    }

    if (!selected) return;
    var row = core ? core.clamp(Math.round((selected.lat - core.LAT0) / core.STEP), 0, core.ROWS - 1) : 0;
    var bandReady = !streamer || streamer.isRowLoaded(row);
    var sample = (values && bandReady && core) ? core.sample(values, selected.lat, selected.lon) : null;
    var sampleStr = sample ? (sample.meters.toLocaleString() + ' m GEBCO MSL') : 'Loading GEBCO…';

    if (selected.region) {
      if (titleEl) titleEl.textContent = 'Illinois Beach — Lake Michigan';
      if (metaEl) metaEl.textContent = 'NOAA / USACE 2012 · 20 m IGLD85 (176 m chart datum) · GEBCO coarse sample: ' + sampleStr;
      if (badgeEl) { badgeEl.textContent = 'Verified 20 m survey'; badgeEl.dataset.state = 'available'; }
    } else {
      var near = geo ? geo.nearestRegion(selected.lat, selected.lon) : null;
      var distNote = near ? (' · ' + Math.round(near.distanceKm).toLocaleString() + ' km to Illinois Beach') : '';
      if (titleEl) titleEl.textContent = coordsText(selected.lat, selected.lon);
      if (metaEl) metaEl.textContent = '0.5° GEBCO navigation sample (' + sampleStr + '). No local high-resolution survey here' + distNote + '.';
      if (badgeEl) { badgeEl.textContent = 'No local coverage'; badgeEl.dataset.state = 'none'; }
    }
  }

  function requestVisibleBands() {
    if (!streamer || !stage) return;
    var s = size();
    streamer.requestVisible(v, s.w, s.h);
  }

  function paint(now) {
    frameId = 0;
    if (!renderer || activeMode !== 'earth') return;
    if (activeTransition && geo) {
      var t = Math.max(0, Math.min(1, (now - activeTransition.startMs) / Math.max(1, activeTransition.durationMs)));
      v = geo.interpolateGlobeView(activeTransition.fromView, activeTransition.toView, t);
      var e = geo.easeInOutCubic(t);
      opticalScale = activeTransition.fromScale + (activeTransition.toScale - activeTransition.fromScale) * e;
      if (t >= 1) {
        var done = activeTransition.onComplete;
        activeTransition = null;
        if (done) done();
      } else {
        redraw();
      }
    }
    var s = fit();
    try {
      renderer.draw(v, opticalScale);
    } catch (_) {
      if (!usingCPU) {
        fallbackCPU();
        s = fit();
        renderer.draw(v, opticalScale);
      } else return;
    }
    drawOverlay(s);
    updateRegionCard();
    drawCount++;
    if (document.body) document.body.dataset.globeFrames = String(drawCount);
  }

  function redraw() {
    if (!frameId && activeMode === 'earth') frameId = requestAnimationFrame(paint);
  }

  function cancelTransition() {
    if (activeTransition) {
      activeTransition = null;
      opticalScale = 1;
      var banner = $('obsHandoffBanner');
      if (banner) banner.hidden = true;
    }
  }

  function setView(next) {
    cancelTransition();
    v = next;
    requestVisibleBands();
    redraw();
  }

  function selectAt(x, y) {
    if (!values || !core) return;
    var s = size();
    var reg = geo ? geo.getRegion('lake') : core.REGION;
    var rp = projectScaled(reg.lat, reg.lon, s);
    if (rp.visible && Math.hypot(rp.x - x, rp.y - y) < 26) {
      selected = { lat: reg.lat, lon: reg.lon, region: true, regionId: 'lake' };
      updateRegionCard();
      redraw();
      return;
    }
    var p = core.pick(x, y, v, s.w, s.h);
    if (p) {
      var hit = geo ? geo.findRegionAt(p.lat, p.lon, 0.02) : null;
      selected = { lat: p.lat, lon: p.lon, region: Boolean(hit), regionId: hit ? hit.id : null };
      updateRegionCard();
      redraw();
    }
  }

  function flyToShoreline3D(dryRun) {
    if (!geo || !core) {
      if (!dryRun) window.location.href = 'landscape/';
      return 'landscape/';
    }
    var reg = geo.getRegion('lake');
    var url = geo.buildSurveyHandoffUrl(reg, v, { entry: 'orbit-flyin' });
    selected = { lat: reg.lat, lon: reg.lon, region: true, regionId: reg.id };
    var banner = $('obsHandoffBanner');
    if (banner) {
      banner.hidden = false;
      banner.textContent = 'Entering Illinois Beach 3D shoreline · WGS84/GEBCO MSL → EPSG:6345 UTM 16N · EPSG:5609 IGLD85…';
    }
    function finish() {
      if (!dryRun) window.location.href = url;
    }
    if (reducedMotion || dryRun) {
      v = core.view(reg.lat, reg.lon, 5.2);
      opticalScale = 1;
      redraw();
      finish();
      return url;
    }
    activeTransition = {
      startMs: performance.now(),
      durationMs: 850,
      fromView: { lat: v.lat, lon: v.lon, zoom: v.zoom },
      toView: core.view(reg.lat, reg.lon, 5.5),
      fromScale: opticalScale,
      toScale: 1.38,
      onComplete: finish
    };
    requestVisibleBands();
    redraw();
    return url;
  }

  function focusIllinoisBeach() {
    if (!core) return;
    var reg = geo ? geo.getRegion('lake') : core.REGION;
    selected = { lat: reg.lat, lon: reg.lon, region: true, regionId: 'lake' };
    if (reducedMotion || !geo) {
      setView(core.view(reg.lat, reg.lon, 3.6));
      return;
    }
    activeTransition = {
      startMs: performance.now(),
      durationMs: 650,
      fromView: { lat: v.lat, lon: v.lon, zoom: v.zoom },
      toView: core.view(reg.lat, reg.lon, 3.6),
      fromScale: 1,
      toScale: 1,
      onComplete: function () { requestVisibleBands(); redraw(); }
    };
    requestVisibleBands();
    redraw();
  }

  function bindGlobeInput() {
    if (!stage || !core) return;
    function rel(e) {
      var r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    stage.addEventListener('pointerdown', function (e) {
      if (!values || e.button > 0) return;
      cancelTransition();
      var p = rel(e);
      if (!pointers.size) { gestureMoved = false; downAt = p; } else gestureMoved = true;
      pointers.set(e.pointerId, p);
      if (stage.setPointerCapture) stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', function (e) {
      var p = rel(e), s = size();
      if (!pointers.has(e.pointerId)) {
        if (values) {
          var hp = core.pick(p.x, p.y, v, s.w, s.h);
          if (hp) { hoverCoord = hp; updateRegionCard(); }
        }
        return;
      }
      var old = pointers.get(e.pointerId), prev = Array.from(pointers.values());
      pointers.set(e.pointerId, p);
      if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 4) gestureMoved = true;
      if (pointers.size === 1) {
        if (gestureMoved) setView(core.orbit(v, p.x - old.x, p.y - old.y, s.w, s.h));
      } else if (pointers.size === 2) {
        var next = Array.from(pointers.values());
        var d0 = Math.hypot(prev[0].x - prev[1].x, prev[0].y - prev[1].y);
        var d1 = Math.hypot(next[0].x - next[1].x, next[0].y - next[1].y);
        if (d0 > 4 && d1 > 4) setView(core.view(v.lat, v.lon, v.zoom * d1 / d0));
        gestureMoved = true;
      }
    });
    function onUp(e) {
      if (!pointers.has(e.pointerId)) return;
      var p = rel(e), single = pointers.size === 1;
      pointers.delete(e.pointerId);
      if (single && !gestureMoved && e.type === 'pointerup') selectAt(p.x, p.y);
      if (!pointers.size) downAt = null;
    }
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    stage.addEventListener('lostpointercapture', onUp);
    stage.addEventListener('wheel', function (e) {
      if (!values) return;
      e.preventDefault();
      setView(core.view(v.lat, v.lon, v.zoom * Math.exp(-core.clamp(e.deltaY, -200, 200) * 0.002)));
    }, { passive: false });
    stage.addEventListener('keydown', function (e) {
      if (!values) return;
      var handled = true;
      if (e.key === 'ArrowLeft') setView(core.view(v.lat, v.lon - 8 / v.zoom, v.zoom));
      else if (e.key === 'ArrowRight') setView(core.view(v.lat, v.lon + 8 / v.zoom, v.zoom));
      else if (e.key === 'ArrowUp') setView(core.view(v.lat + 8 / v.zoom, v.lon, v.zoom));
      else if (e.key === 'ArrowDown') setView(core.view(v.lat - 8 / v.zoom, v.lon, v.zoom));
      else if (e.key === '+' || e.key === '=') setView(core.view(v.lat, v.lon, v.zoom * 1.25));
      else if (e.key === '-') setView(core.view(v.lat, v.lon, v.zoom / 1.25));
      else if (e.key === 'Enter' || e.key === ' ') focusIllinoisBeach();
      else handled = false;
      if (handled) e.preventDefault();
    });
    if (gpu) {
      gpu.addEventListener('webglcontextlost', function (e) {
        e.preventDefault();
        if (texture && !usingCPU) { fallbackCPU(); redraw(); }
      });
    }
  }

  function verifySHA(buffer, expected) {
    if (!window.crypto || !window.crypto.subtle) return Promise.resolve();
    return window.crypto.subtle.digest('SHA-256', buffer).then(function (hash) {
      var actual = Array.from(new Uint8Array(hash)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      if (actual !== expected) throw new Error('Globe data checksum mismatch.');
    });
  }

  function loadGlobeData() {
    if (!core || !render || !stage) return;
    fetch('data/globe/manifest.json').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (m) {
      core.validateManifest(m);
      manifest = m;
      if (geo) {
        streamer = geo.createChunkStreamer(m, {
          maxConcurrent: 2,
          maxCacheBytes: 518400,
          fetchChunk: function (meta) {
            return fetch('data/globe/' + meta.file).then(function (r) {
              if (!r.ok) throw new Error('HTTP ' + r.status);
              return r.arrayBuffer();
            });
          },
          verifyHash: verifySHA,
          onBandLoaded: function () {
            values = streamer.values;
            texture = geo.buildProgressiveTexture(core, values, streamer.isRowLoaded);
            if (!renderer) {
              initRenderer();
              var loadEl = $('obsGlobeLoading');
              if (loadEl) loadEl.hidden = true;
            } else if (renderer.updateTexture) {
              renderer.updateTexture(texture);
            }
            updateRegionCard();
            redraw();
          }
        });
        values = streamer.values;
        requestVisibleBands();
      }
    }).catch(function () {
      var loadEl = $('obsGlobeLoading');
      if (loadEl) loadEl.textContent = 'Globe unavailable offline. Switch to Scientific inspection above.';
    });
  }

  function bindChrome() {
    var tabEarth = $('tabEarth');
    var tabInspect = $('tabInspect');
    var toggleDrawerBtn = $('toggleDrawer');
    var dockInstBtn = $('dockInstruments');
    var closeDrawerBtn = $('closeDrawer');
    var enter3D = $('obsEnter3D');
    var enterInspect = $('obsEnterInspect');
    var focusBtn = $('obsFocusRegion');
    var lowPowerBtn = $('obsLowPowerToggle');
    var zoomInBtn = $('obsZoomIn');
    var zoomOutBtn = $('obsZoomOut');
    var resetBtn = $('obsResetGlobe');

    if (tabEarth) tabEarth.addEventListener('click', function () { setMode('earth'); });
    if (tabInspect) tabInspect.addEventListener('click', function () { setMode('inspect'); });
    if (toggleDrawerBtn) toggleDrawerBtn.addEventListener('click', function () { setDrawer(!drawerOpen); });
    if (dockInstBtn) dockInstBtn.addEventListener('click', function () { setDrawer(!drawerOpen); });
    if (closeDrawerBtn) closeDrawerBtn.addEventListener('click', function () { setDrawer(false); });
    if (enter3D) enter3D.addEventListener('click', function () { flyToShoreline3D(false); });
    if (enterInspect) enterInspect.addEventListener('click', function () { setMode('inspect'); });
    if (focusBtn) focusBtn.addEventListener('click', focusIllinoisBeach);
    if (zoomInBtn) zoomInBtn.addEventListener('click', function () { if (core) setView(core.view(v.lat, v.lon, v.zoom * 1.38)); });
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', function () { if (core) setView(core.view(v.lat, v.lon, v.zoom / 1.38)); });
    if (resetBtn) resetBtn.addEventListener('click', function () { if (core) setView(core.view(35.5, -76.0, 1.18)); });
    if (lowPowerBtn) {
      lowPowerBtn.addEventListener('click', function () {
        forceLowPower = !(forceLowPower || usingCPU);
        if (texture) { initRenderer(); redraw(); }
        // Sync 2D inspection renderer to low-power CPU too when requested.
        var rendSel = $('renderer');
        if (rendSel) {
          rendSel.value = forceLowPower ? 'cpu' : 'auto';
          rendSel.dispatchEvent(new Event('change'));
        }
        var qualSel = $('quality');
        if (qualSel && forceLowPower) {
          qualSel.value = 'performance';
          qualSel.dispatchEvent(new Event('change'));
        }
      });
    }

    // Keyboard shortcuts: Escape closes drawer; I toggles Scientific Inspection / Earth.
    window.addEventListener('keydown', function (e) {
      if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
      if (e.key === 'Escape' && drawerOpen) setDrawer(false);
    });
    window.addEventListener('resize', function () {
      if (activeMode === 'earth') { requestVisibleBands(); redraw(); }
    });
    if (window.ResizeObserver && stage) {
      new ResizeObserver(function () {
        if (activeMode === 'earth') { requestVisibleBands(); redraw(); }
      }).observe(stage);
    }
  }

  window.__HIVETERRA_OBSERVATORY__ = {
    getState: function () {
      return {
        mode: activeMode,
        drawerOpen: drawerOpen,
        globeBackend: usingCPU ? 'canvas2d' : 'webgl',
        reducedMotion: reducedMotion,
        forceLowPower: forceLowPower,
        view: { lat: v.lat, lon: v.lon, zoom: v.zoom },
        selected: selected,
        globeFrames: drawCount,
        streaming: streamer ? streamer.getStats() : null,
        app: window.__HIVETERRA_APP__ ? window.__HIVETERRA_APP__.getState() : null
      };
    },
    setMode: setMode,
    setDrawer: setDrawer,
    focusRegion: focusIllinoisBeach,
    flyToShoreline3D: flyToShoreline3D,
    setLowPower: function (on) {
      forceLowPower = Boolean(on);
      if (texture) { initRenderer(); redraw(); }
      var rendSel = $('renderer');
      if (rendSel) {
        rendSel.value = forceLowPower ? 'cpu' : 'auto';
        rendSel.dispatchEvent(new Event('change'));
      }
    }
  };

  bindChrome();
  bindGlobeInput();
  setDrawer(drawerOpen);
  setMode(initialMode);
  loadGlobeData();
  if (forceLowPower) {
    // Wait a tick for app.js to boot and apply low-power CPU path cleanly.
    setTimeout(function () {
      var rendSel = $('renderer');
      if (rendSel) { rendSel.value = 'cpu'; rendSel.dispatchEvent(new Event('change')); }
      var qualSel = $('quality');
      if (qualSel) { qualSel.value = 'performance'; qualSel.dispatchEvent(new Event('change')); }
    }, 60);
  }
}());
