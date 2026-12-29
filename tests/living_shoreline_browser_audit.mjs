#!/usr/bin/env node
// Real-Chromium desktop/mobile/fallback audit for Mission 020 Living water 3D shoreline.
// Software-headless only (ANGLE/SwiftShader); no native GPU FPS claim.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REPORT_PATH = process.env.LIVING_AUDIT_OUT || path.join(REPO_ROOT, 'docs', 'living-shoreline-audit.json');
const SHOT_DIR = process.env.LIVING_SHOTS_DIR || path.join(REPO_ROOT, 'docs');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8'
};

function findChromium() {
  for (const c of [process.env.CHROMIUM_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean)) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chromium executable found. Set CHROMIUM_BIN.');
}
function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      let filePath = path.join(REPO_ROOT, urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) filePath = path.join(filePath, 'index.html');
      if (!filePath.startsWith(REPO_ROOT) || !fs.existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}
class CDPClient {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.listeners = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => { this.ws.addEventListener('open', resolve, { once: true }); this.ws.addEventListener('error', reject, { once: true }); });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`)); else resolve(msg.result);
      } else if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
    });
  }
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('Page eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws?.close(); } catch (_) {} }
}
async function launchChrome(bin) {
  const dir = fs.mkdtempSync('/tmp/hiveterra-living-cdp-');
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=0',
    '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    `--user-data-dir=${dir}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools:\n' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}):\n${stderr}`)); });
  });
  const base = wsUrl.replace(/^ws:\/\//, 'http://').split('/devtools/')[0];
  const targets = await (await fetch(`${base}/json/list`)).json();
  const page = targets.find(t => t.type === 'page') || targets[0];
  const client = new CDPClient(page.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable'); await client.send('Runtime.enable'); await client.send('Log.enable');
  return { client, cleanup() { client.close(); try { proc.kill('SIGKILL'); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} } };
}
async function waitFor(client, expr, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await client.eval(`Boolean(${expr})`)) return;
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error('Timed out waiting for ' + expr);
}
const DIGEST_FN = `
function fnvStates(s) {
  let h = 2166136261 >>> 0;
  const nums = ['bedIgld85', 'bedLocal', 'depthMeters', 'surfaceElevationIgld85', 'velocityEastU', 'velocityNorthV'];
  for (const key of nums) {
    const arr = s.states[key];
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i] === null ? 1234567 : arr[i];
      h ^= (Math.round(v * 1e6) | 0); h = Math.imul(h, 16777619) >>> 0;
    }
  }
  for (const key of ['validMask', 'activeMask', 'wetMask', 'noDataMask', 'reservoirMask']) {
    const arr = s.states[key];
    for (let i = 0; i < arr.length; i++) { h ^= arr[i]; h = Math.imul(h, 16777619) >>> 0; }
  }
  return h >>> 0;
}`;
const MAP_RAW_FN = `
function mapRawSnapshot(raw) {
  const cols = raw.grid.cols, rows = raw.grid.rows, n = cols * rows;
  const keys = ['bedIgld85', 'bedLocal', 'depthMeters', 'surfaceElevationIgld85', 'velocityEastU', 'velocityNorthV'];
  const states = {};
  for (const key of keys) states[key] = new Array(n);
  for (const key of ['validMask', 'activeMask', 'wetMask', 'noDataMask', 'reservoirMask']) states[key] = new Uint8Array(n);
  for (let sr = 0; sr < rows; sr++) for (let c = 0; c < cols; c++) {
    const sIdx = sr * cols + c, cIdx = (rows - 1 - sr) * cols + c;
    for (const key of keys) states[key][sIdx] = raw.states[key][cIdx];
    for (const key of ['validMask', 'activeMask', 'wetMask', 'noDataMask', 'reservoirMask']) states[key][sIdx] = raw.states[key][cIdx];
  }
  return { format: raw.format, elapsedSimSeconds: raw.elapsedSimSeconds, grid: raw.grid, vertical: raw.vertical, source: raw.source, provenance: raw.provenance, ledger: raw.ledger, boundary: raw.boundary, diagnostics: raw.diagnostics, flags: raw.flags, states };
}`;
async function canvasStats(client, storeSample = false) {
  return client.eval(`(() => {
    console.log('audit-render'); window.__HIVETERRA_LANDSCAPE__.renderFrame();
    const st = window.__HIVETERRA_LANDSCAPE__.getState();
    const src = st.backend === 'webgl2' ? document.getElementById('scene') : document.getElementById('fallbackCanvas');
    const tmp = document.createElement('canvas'); tmp.width = 96; tmp.height = 54;
    const ctx = tmp.getContext('2d'); ctx.drawImage(src, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    let sumL = 0, sumL2 = 0, nonZero = 0; const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 0) nonZero++;
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sumL += l; sumL2 += l * l;
    }
    const meanL = sumL / n; const stdL = Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL));
    ${storeSample ? 'window.__livingAuditSample = Array.from(d);' : ''}
    return { meanL: Number(meanL.toFixed(2)), stdL: Number(stdL.toFixed(2)), nonZeroRatio: Number((nonZero / n).toFixed(3)) };
  })()`);
}
async function changedSinceSample(client) {
  return client.eval(`(() => {
    window.__HIVETERRA_LANDSCAPE__.renderFrame();
    const st = window.__HIVETERRA_LANDSCAPE__.getState();
    const src = st.backend === 'webgl2' ? document.getElementById('scene') : document.getElementById('fallbackCanvas');
    const tmp = document.createElement('canvas'); tmp.width = 96; tmp.height = 54;
    const ctx = tmp.getContext('2d'); ctx.drawImage(src, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    const prev = window.__livingAuditSample || [];
    let changed = 0;
    for (let i = 0; i < d.length; i += 4) {
      const diff = Math.abs(d[i] - (prev[i] || 0)) + Math.abs(d[i + 1] - (prev[i + 1] || 0)) + Math.abs(d[i + 2] - (prev[i + 2] || 0));
      if (diff > 12) changed++;
    }
    return { changedPixels: changed, ratio: Number((changed / (d.length / 4)).toFixed(3)) };
  })()`);
}
async function saveViewportShot(client, name, format = 'jpeg', quality = 84) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await client.eval(`window.__HIVETERRA_LANDSCAPE__.renderFrame()`);
  await new Promise(r => setTimeout(r, 80));
  const res = await client.send('Page.captureScreenshot', format === 'jpeg' ? { format: 'jpeg', quality } : { format: 'png' });
  const buf = Buffer.from(res.data, 'base64');
  const out = path.join(SHOT_DIR, name);
  fs.writeFileSync(out, buf);
  return { file: path.relative(REPO_ROOT, out), bytes: buf.length };
}
async function saveFullShot(client, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await client.eval(`window.__HIVETERRA_LANDSCAPE__.renderFrame()`);
  const metrics = await client.send('Page.getLayoutMetrics');
  const cs = metrics.cssContentSize;
  const res = await client.send('Page.captureScreenshot', {
    format: 'jpeg', quality: 64, captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.ceil(cs.height), scale: 0.72 }
  });
  const buf = Buffer.from(res.data, 'base64');
  const out = path.join(SHOT_DIR, name);
  fs.writeFileSync(out, buf);
  return { file: path.relative(REPO_ROOT, out), bytes: buf.length, width: Math.ceil(cs.width), height: Math.ceil(cs.height) };
}

async function main() {
  const bin = findChromium();
  const { server, baseUrl } = await startStaticServer();
  const { client, cleanup } = await launchChrome(bin);
  const consoleErrors = [], pageErrors = [], dialogs = [];
  client.on('Runtime.consoleAPICalled', ev => {
    if (ev.type === 'error') consoleErrors.push(ev.args.map(a => a.value ?? a.description ?? '').join(' '));
  });
  client.on('Runtime.exceptionThrown', ev => pageErrors.push(ev.exceptionDetails.exception?.description || ev.exceptionDetails.text));
  client.on('Log.entryAdded', ev => { if (ev.entry.level === 'error') consoleErrors.push(ev.entry.text); });
  client.on('Page.javascriptDialogOpening', ev => { dialogs.push(ev.message); client.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });
  const shots = [];
  try {
    // 1. Desktop WebGL2 Living water audit.
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?living=1&quality=balanced&time=1.4&reducedMotion=1&livingScenario=rise&preset=coastal` });
    await waitFor(client, `window.__HIVETERRA_LANDSCAPE__ && window.__HIVETERRA_LANDSCAPE__.getState().living.active && window.__HIVETERRA_LANDSCAPE__.getState().living.ready && Number(document.body.dataset.frames || 0) >= 1`);
    await new Promise(r => setTimeout(r, 120));
    const glRenderer = await client.eval(`(() => { const c = document.getElementById('scene'); const gl = c.getContext('webgl2'); if (!gl) return 'none'; const dbg = gl.getExtension('WEBGL_debug_renderer_info'); return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`);
    const software = /swiftshader|llvmpipe|software/i.test(String(glRenderer));

    const initial = await client.eval(`(() => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__; const st = api.getState(); const snap = api.getLivingSnapshot();
      const hud = id => document.getElementById(id).textContent;
      return {
        state: st, digest: fnvStates(snap),
        snapshotSummary: st.living.snapshot,
        snapshotCounts: snap.counts,
        noDataNullBed: snap.states.noDataMask.reduce((a, v, i) => a + (v === 1 && snap.states.bedIgld85[i] === null ? 1 : 0), 0),
        noDataWet: snap.states.noDataMask.reduce((a, v, i) => a + (v === 1 && snap.states.wetMask[i] === 1 ? 1 : 0), 0),
        reservoirCount: snap.states.reservoirMask.reduce((a, v) => a + v, 0),
        hud: { wet: hud('wet'), boundary: hud('boundary'), delta: hud('delta'), elapsed: hud('elapsed'), volume: hud('volume'), residual: hud('residual') },
        controls: {
          waterMode: document.getElementById('waterMode').value,
          runDisabled: document.getElementById('run').disabled,
          initializeDisabled: document.getElementById('initialize').disabled,
          resetDisabled: document.getElementById('reset').disabled,
          targetDisabled: document.getElementById('target').disabled,
          rateDisabled: document.getElementById('rate').disabled,
          playbackDisabled: document.getElementById('playback').disabled,
          livingScenario: document.getElementById('livingScenario').value,
          livingBoundary: document.getElementById('livingBoundary').value
        },
        readout: document.getElementById('livingReadout').textContent,
        status: document.getElementById('status').textContent,
        scriptsLoaded: Boolean(window.HiveTerraHydro && window.HiveTerraHydroTerrain)
      };
    })()`);
    assert.equal(initial.state.backend, 'webgl2');
    assert.equal(initial.state.quality, 'balanced');
    assert.equal(initial.state.reducedMotion, true);
    assert.equal(initial.scriptsLoaded, true);
    assert.equal(initial.state.living.available, true);
    assert.equal(initial.state.living.active, true);
    assert.equal(initial.state.living.ready, true);
    assert.equal(initial.state.living.error, null);
    assert.equal(initial.state.living.mode, 'living');
    assert.equal(initial.state.living.scenario, 'rise');
    assert.equal(initial.state.living.boundaryMode, 'reservoir');
    assert.equal(initial.state.living.targetLevelIgld85, 176.3);
    assert.equal(initial.state.living.riseRateMHour, 0.6);
    assert.equal(initial.state.living.quantumSeconds, 1);
    assert.equal(initial.state.living.cadenceMs, 100);
    assert.equal(initial.state.living.snapshotElapsed, 0);
    assert.equal(initial.state.living.wetCells, 1704);
    assert.equal(initial.state.living.waterGeometryVertices, (1704 + 100) * 6);
    assert.equal(initial.state.living.wetMaskTexture, true);
    assert.equal(initial.state.living.arrowsVisible, false, 'at rest there are no fake arrows');
    assert.equal(initial.snapshotSummary.format, 'hiveterra-hydro-snapshot-v1');
    assert.equal(initial.snapshotSummary.source.fileSha256, '2eedd0e9f6d02f47baaa6c3700a4ec28d38c1ce63df34563d399cc4d0125f7d8');
    assert.equal(initial.snapshotSummary.source.subsetSha256, 'd9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
    assert.equal(initial.snapshotSummary.source.checksumsVerified, true);
    assert.equal(initial.snapshotSummary.vertical.localReferenceIgld85, 176);
    assert.match(initial.snapshotSummary.vertical.mapping, /z_IGLD85 = z_local \+ 176\.0 m/);
    assert.equal(initial.snapshotSummary.ledger.initialVolume, 2746323.681640625);
    assert.ok(Math.abs(initial.snapshotSummary.ledger.residual) < 1e-8);
    assert.equal(initial.snapshotCounts.noDataCells, 5);
    assert.equal(initial.snapshotCounts.reservoirCells, 100);
    assert.equal(initial.snapshotCounts.activeCells, 2895);
    assert.equal(initial.noDataNullBed, 5);
    assert.equal(initial.noDataWet, 0);
    assert.equal(initial.reservoirCount, 100);
    assert.ok(initial.snapshotSummary.flags.some(f => f.code === 'UNDER_RESOLVED_WET_DRY_FRONT'));
    assert.equal(initial.controls.waterMode, 'living');
    for (const k of ['runDisabled', 'initializeDisabled', 'resetDisabled', 'targetDisabled', 'rateDisabled', 'playbackDisabled']) {
      assert.equal(initial.controls[k], true, `stable control should be disabled in living mode: ${k}`);
    }
    assert.equal(initial.hud.wet, '1,704');
    assert.equal(initial.hud.boundary, '176.00 m');
    assert.equal(initial.hud.elapsed, '0.0 s');
    assert.match(initial.hud.volume, /2,746,32/);
    assert.match(initial.readout, /Living water snapshot/);
    assert.match(initial.readout, /not current conditions, a forecast/);
    assert.match(initial.readout, /Historical 2012/);
    assert.match(initial.readout, /fixed 1 s solver quanta/);

    const initialCanvas = await canvasStats(client);
    assert.ok(initialCanvas.stdL > 15 && initialCanvas.nonZeroRatio > 0.99, `living initial canvas blank: ${JSON.stringify(initialCanvas)}`);

    // 60 s fixed-quantum digest for later 2D vs 3D snapshot agreement.
    const sixty = await client.eval(`(() => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      const r = api.stepLiving(60);
      const st = api.getState(); const snap = api.getLivingSnapshot();
      return { ok: r.ok, solverElapsed: st.living.solverElapsed, snapshotElapsed: st.living.snapshotElapsed, digest: fnvStates(snap), ledger: snap.ledger, diagnostics: { wetCells: snap.diagnostics.wetCells, residual: snap.diagnostics.residual, steps: snap.diagnostics.steps } };
    })()`);
    assert.equal(sixty.ok, true);
    assert.equal(sixty.solverElapsed, 60);
    assert.equal(sixty.snapshotElapsed, 60);
    const resetAfter60 = await client.eval(`window.__HIVETERRA_LANDSCAPE__.resetLiving()`);
    assert.equal(resetAfter60.ok, true);

    // Controlled hypothetical rise: before/after screenshots, geometry change and live pixels.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('coastal', true);`);
    const beforeStats = await canvasStats(client, true);
    shots.push(await saveViewportShot(client, 'living-shoreline-desktop-before.jpg'));

    const active = await client.eval(`(() => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      api.resetLiving();
      const t0 = performance.now();
      const r = api.stepLiving(1800);
      const ms = performance.now() - t0;
      const st = api.getState(); const snap = api.getLivingSnapshot();
      const hud = id => document.getElementById(id).textContent;
      return {
        ms, r: { ok: r.ok, error: r.error }, state: st, digest: fnvStates(snap),
        snapshotSummary: st.living.snapshot,
        counts: snap.counts,
        noDataNull: snap.states.noDataMask.reduce((a, v, i) => a + (v === 1 && snap.states.depthMeters[i] === null ? 1 : 0), 0),
        noDataWet: snap.states.noDataMask.reduce((a, v, i) => a + (v === 1 && snap.states.wetMask[i] === 1 ? 1 : 0), 0),
        hud: { wet: hud('wet'), boundary: hud('boundary'), elapsed: hud('elapsed'), volume: hud('volume'), residual: hud('residual') },
        readout: document.getElementById('livingReadout').textContent,
        status: document.getElementById('status').textContent
      };
    })()`);
    assert.equal(active.r.ok, true, JSON.stringify(active.r));
    assert.equal(active.state.living.solverElapsed, 1800);
    assert.equal(active.state.living.snapshotElapsed, 1800);
    assert.equal(active.state.living.wetCells, 1719);
    assert.equal(active.state.living.waterGeometryVertices, (1719 + 100) * 6);
    assert.equal(active.state.living.arrowsVisible, true);
    assert.equal(active.counts.wetCells, 1719);
    assert.equal(active.noDataNull, 5);
    assert.equal(active.noDataWet, 0);
    assert.ok(active.snapshotSummary.ledger.boundaryIn > 1e5);
    assert.equal(active.snapshotSummary.ledger.boundaryOut, 0);
    assert.ok(Math.abs(active.snapshotSummary.ledger.residual) < 1e-6);
    assert.ok(Math.abs(active.snapshotSummary.boundary.reservoirLevelIgld85 - 176.3) < 1e-6);
    assert.ok(active.snapshotSummary.flags.some(f => f.code === 'UNDER_RESOLVED_WET_DRY_FRONT'));
    assert.equal(active.hud.wet, '1,719');
    assert.equal(active.hud.boundary, '176.30 m');
    assert.equal(active.hud.elapsed, '1800.0 s');
    assert.match(active.readout, /rendered snapshot 1800\.0 s/);
    assert.match(active.readout, /boundary in 194984/);
    assert.doesNotMatch(active.readout, /rejected|unavailable/i);
    assert.match(active.status, /Living water snapshot/);
    const activeStats = await canvasStats(client);
    assert.ok(activeStats.stdL > 15 && activeStats.nonZeroRatio > 0.99);
    const changed = await changedSinceSample(client);
    assert.ok(changed.changedPixels > 80, `3D living canvas should visibly change: ${JSON.stringify(changed)}`);
    shots.push(await saveViewportShot(client, 'living-shoreline-desktop-after.jpg'));
    // Meaningful depth/mask inspection overlay with arrows still visible.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('depth');`);
    const depthStats = await canvasStats(client);
    assert.ok(depthStats.stdL > 10);
    shots.push(await saveViewportShot(client, 'living-shoreline-desktop-depth.jpg'));
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('nodata');`);
    const nodataStats = await canvasStats(client);
    assert.ok(nodataStats.stdL > 5);
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('final');`);

    // Live playback loop: bounded snapshot cadence, actual elapsed advances, canvas keeps changing.
    const live = await client.eval(`(async () => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      api.resetLiving(); api.setLivingCadence(200); api.setLivingPlayback(600); api.renderFrame();
      const start = performance.now();
      api.setLivingRun(true);
      await new Promise(r => setTimeout(r, 760));
      api.setLivingRun(false);
      const st = api.getState();
      return { wallMs: performance.now() - start, solverElapsed: st.living.solverElapsed, snapshotElapsed: st.living.snapshotElapsed, snapshotCount: st.living.snapshotCount, running: st.living.running, cadenceMs: st.living.cadenceMs, playback: st.living.playback, digest: fnvStates(api.getLivingSnapshot()) };
    })()`);
    assert.ok(live.solverElapsed > 0, `live solver did not advance: ${JSON.stringify(live)}`);
    assert.ok(live.snapshotElapsed > 0);
    assert.equal(live.running, false);
    assert.equal(live.cadenceMs, 200);
    assert.equal(live.playback, 600);
    assert.ok(live.snapshotCount >= 2 && live.snapshotCount <= 12, `snapshots should be bounded by 200 ms cadence: ${live.snapshotCount}`);
    const liveChanged = await changedSinceSample(client);
    assert.ok(liveChanged.changedPixels > 20, `live playback should change pixels: ${JSON.stringify(liveChanged)}`);
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setLivingCadence(100); window.__HIVETERRA_LANDSCAPE__.setLivingPlayback(300);`);

    // Exact ledger/digest invariance across rendering quality presets, cadence and playback timescale.
    const invariance = await client.eval(`(async () => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      const runs = [];
      for (const tier of ['pocket', 'balanced', 'ultra', 'cinematic']) {
        api.setQuality(tier);
        api.setLivingCadence(100);
        api.setLivingPlayback(300);
        api.resetLiving();
        const r = api.stepLiving(900);
        const st = api.getState(); const snap = api.getLivingSnapshot();
        runs.push({ label: tier, ok: r.ok, quality: st.quality, ledger: snap.ledger, digest: fnvStates(snap), elapsed: snap.elapsedSimSeconds, wet: snap.diagnostics.wetCells });
        api.renderFrame();
      }
      for (const variant of [{ cadence: 500, playback: 60 }, { cadence: 200, playback: 1200 }]) {
        api.setQuality('balanced'); api.setLivingCadence(variant.cadence); api.setLivingPlayback(variant.playback);
        api.resetLiving(); const r = api.stepLiving(900);
        const st = api.getState(); const snap = api.getLivingSnapshot();
        runs.push({ label: 'cadence' + variant.cadence + '_playback' + variant.playback, ok: r.ok, quality: st.quality, ledger: snap.ledger, digest: fnvStates(snap), elapsed: snap.elapsedSimSeconds, wet: snap.diagnostics.wetCells });
        api.renderFrame();
      }
      api.setQuality('balanced'); api.setLivingCadence(100); api.setLivingPlayback(300);
      return runs;
    })()`);
    for (const run of invariance) {
      assert.equal(run.ok, true, run.label);
      assert.equal(run.elapsed, 900, run.label);
      assert.equal(run.wet, invariance[0].wet, run.label);
      assert.deepEqual(run.ledger, invariance[0].ledger, `ledger mismatch on ${run.label}`);
      assert.equal(run.digest, invariance[0].digest, `snapshot state digest mismatch on ${run.label}`);
    }
    assert.ok(invariance[0].ledger.boundaryIn > 0 && Math.abs(invariance[0].ledger.residual) < 1e-6);

    // Fall/closed scenarios and stable/living toggle without hidden reset.
    const scenarios = await client.eval(`(async () => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      api.setLivingScenario('fall'); api.setLivingBoundary('reservoir'); api.resetLiving();
      api.stepLiving(1800);
      const fallSnap = api.getLivingSnapshot(); const fallState = api.getState();
      api.setLivingBoundary('closed'); api.resetLiving(); api.stepLiving(300);
      const closedSnap = api.getLivingSnapshot(); const closedState = api.getState();
      api.setLivingScenario('rise'); api.setLivingBoundary('reservoir'); api.resetLiving(); api.stepLiving(300);
      const beforeToggle = api.getLivingSnapshot(); const beforeState = api.getState();
      const stableSwitch = await api.setWaterMode('stable');
      const stableState = api.getState();
      const stableControlsEnabled = ['run','initialize','reset','target','rate','playback'].every(id => !document.getElementById(id).disabled);
      const livingSwitch = await api.setWaterMode('living');
      const afterToggle = api.getLivingSnapshot(); const afterState = api.getState();
      const invalidTarget = api.setLivingTarget(179);
      return {
        fall: { wet: fallSnap.diagnostics.wetCells, out: fallSnap.ledger.boundaryOut, residual: fallSnap.ledger.residual, mode: fallState.living.boundaryMode },
        closed: { wet: closedSnap.diagnostics.wetCells, in: closedSnap.ledger.boundaryIn, out: closedSnap.ledger.boundaryOut, residual: closedSnap.ledger.residual, mode: closedState.living.boundaryMode },
        stableSwitch, stableMode: stableState.living.mode, stableActive: stableState.living.active, stableControlsEnabled,
        livingSwitch, afterMode: afterState.living.mode, afterActive: afterState.living.active,
        beforeElapsed: beforeState.living.snapshotElapsed, afterElapsed: afterState.living.snapshotElapsed,
        beforeDigest: fnvStates(beforeToggle), afterDigest: fnvStates(afterToggle),
        beforeLedger: beforeToggle.ledger, afterLedger: afterToggle.ledger,
        invalidTarget
      };
    })()`);
    assert.ok(scenarios.fall.wet < 1704);
    assert.ok(scenarios.fall.out > 1e5);
    assert.ok(Math.abs(scenarios.fall.residual) < 1e-6);
    assert.equal(scenarios.closed.wet, 1704);
    assert.equal(scenarios.closed.in, 0);
    assert.equal(scenarios.closed.out, 0);
    assert.ok(Math.abs(scenarios.closed.residual) < 1e-8);
    assert.equal(scenarios.stableMode, 'stable');
    assert.equal(scenarios.stableActive, false);
    assert.equal(scenarios.stableControlsEnabled, true);
    assert.equal(scenarios.afterMode, 'living');
    assert.equal(scenarios.afterActive, true);
    assert.equal(scenarios.afterElapsed, scenarios.beforeElapsed);
    assert.equal(scenarios.afterDigest, scenarios.beforeDigest);
    assert.deepEqual(scenarios.afterLedger, scenarios.beforeLedger);
    assert.equal(scenarios.invalidTarget.ok, false);
    assert.match(scenarios.invalidTarget.error, /175\.5/);
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setLivingScenario('rise'); window.__HIVETERRA_LANDSCAPE__.resetLiving(); window.__HIVETERRA_LANDSCAPE__.setPreset('coastal', true);`);
    shots.push(await saveFullShot(client, 'living-shoreline-desktop-controls.jpg'));

    // Backend loss during an active Living water session must dispose WebGL cleanly and keep the snapshot simulation running on Canvas2D.
    const backendLoss = await client.eval(`(() => {
      ${DIGEST_FN}
      const api = window.__HIVETERRA_LANDSCAPE__;
      api.setLivingScenario('rise'); api.resetLiving(); api.stepLiving(300);
      api.forceFallback('living backend-loss audit');
      const fallbackState = api.getState();
      const r = api.stepLiving(60);
      const afterState = api.getState(); const snap = api.getLivingSnapshot();
      return { backend: afterState.backend, fallbackStateBackend: fallbackState.backend, active: afterState.living.active, mode: afterState.living.mode, ok: r.ok, elapsed: snap.elapsedSimSeconds, wet: snap.diagnostics.wetCells, residual: snap.ledger.residual, arrows: afterState.living.arrowsVisible, readout: document.getElementById('livingReadout').textContent };
    })()`);
    assert.equal(backendLoss.backend, 'canvas2d-fallback');
    assert.equal(backendLoss.fallbackStateBackend, 'canvas2d-fallback');
    assert.equal(backendLoss.active, true);
    assert.equal(backendLoss.mode, 'living');
    assert.equal(backendLoss.ok, true);
    assert.equal(backendLoss.elapsed, 360);
    assert.ok(backendLoss.wet > 1704);
    assert.ok(Math.abs(backendLoss.residual) < 1e-6);
    assert.equal(backendLoss.arrows, true);
    assert.match(backendLoss.readout, /Living water snapshot/);
    const backendLossStats = await canvasStats(client);
    assert.ok(backendLossStats.stdL > 12 && backendLossStats.nonZeroRatio > 0.99);

    // 2. Mobile viewport Living water rise before/after.
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?living=1&quality=pocket&time=1.4&reducedMotion=1&livingScenario=rise&livingPlayback=60&preset=coastal` });
    await waitFor(client, `window.__HIVETERRA_LANDSCAPE__ && window.__HIVETERRA_LANDSCAPE__.getState().living.active && window.__HIVETERRA_LANDSCAPE__.getState().living.ready`);
    const mobileInitial = await client.eval(`(() => { const a = window.__HIVETERRA_LANDSCAPE__; a.resetLiving(); a.setPreset('coastal', true); a.renderFrame(); const s = a.getState(); return { quality: s.quality, wet: s.living.wetCells, overflow: document.documentElement.scrollWidth - window.innerWidth, active: s.living.active, reduced: s.reducedMotion, backend: s.backend }; })()`);
    assert.equal(mobileInitial.quality, 'pocket');
    assert.equal(mobileInitial.active, true);
    assert.equal(mobileInitial.reduced, true);
    assert.equal(mobileInitial.wet, 1704);
    assert.ok(mobileInitial.overflow <= 1, `mobile horizontal overflow ${mobileInitial.overflow}`);
    const mobileBefore = await canvasStats(client, true);
    assert.ok(mobileBefore.stdL > 15);
    shots.push(await saveViewportShot(client, 'living-shoreline-mobile-before.jpg'));
    const mobileActive = await client.eval(`(() => { const a = window.__HIVETERRA_LANDSCAPE__; const r = a.stepLiving(1800); const s = a.getState(); const snap = a.getLivingSnapshot(); return { ok: r.ok, wet: s.living.wetCells, elapsed: s.living.snapshotElapsed, arrows: s.living.arrowsVisible, geom: s.living.waterGeometryVertices, residual: snap.ledger.residual, readout: document.getElementById('livingReadout').textContent, overflow: document.documentElement.scrollWidth - window.innerWidth }; })()`);
    assert.equal(mobileActive.ok, true);
    assert.equal(mobileActive.wet, 1719);
    assert.equal(mobileActive.elapsed, 1800);
    assert.equal(mobileActive.arrows, true);
    assert.equal(mobileActive.geom, (1719 + 100) * 6);
    assert.ok(Math.abs(mobileActive.residual) < 1e-6);
    assert.ok(mobileActive.overflow <= 1);
    const mobileChanged = await changedSinceSample(client);
    assert.ok(mobileChanged.changedPixels > 30, `mobile living pixels should change: ${JSON.stringify(mobileChanged)}`);
    shots.push(await saveViewportShot(client, 'living-shoreline-mobile-after.jpg'));
    shots.push(await saveFullShot(client, 'living-shoreline-mobile-controls.jpg'));

    // 3. CPU/Canvas2D fallback living mode.
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?living=1&fallback=2d&time=1.4&reducedMotion=1&livingScenario=rise` });
    await waitFor(client, `window.__HIVETERRA_LANDSCAPE__ && window.__HIVETERRA_LANDSCAPE__.getState().living.active && window.__HIVETERRA_LANDSCAPE__.getState().living.ready`);
    const fb = await client.eval(`(() => { const a = window.__HIVETERRA_LANDSCAPE__; a.resetLiving(); a.setPreset('coastal', true); a.renderFrame(); const before = a.getState().living.wetCells; const r = a.stepLiving(1800); const s = a.getState(); return { backend: s.backend, ok: r.ok, before, wet: s.living.wetCells, elapsed: s.living.snapshotElapsed, arrows: s.living.arrowsVisible, residual: s.living.snapshot.ledger.residual, readout: document.getElementById('livingReadout').textContent }; })()`);
    assert.equal(fb.backend, 'canvas2d-fallback');
    assert.equal(fb.ok, true);
    assert.equal(fb.before, 1704);
    assert.equal(fb.wet, 1719);
    assert.equal(fb.elapsed, 1800);
    assert.equal(fb.arrows, true);
    assert.ok(Math.abs(fb.residual) < 1e-6);
    assert.match(fb.readout, /Living water snapshot/);
    const fbStats = await canvasStats(client, true);
    assert.ok(fbStats.stdL > 12 && fbStats.nonZeroRatio > 0.99);
    shots.push(await saveViewportShot(client, 'living-shoreline-fallback-after.jpg'));

    // 4. 2D measured-lab vs 3D living snapshot data agreement (mapped survey order, exact initial & 60 s states).
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/measured-hydro-lab/?tile=il-beach-0-0&scenario=rise&paused=1` });
    await waitFor(client, `window.__HIVETERRA_MEASURED_HYDRO__ && document.body.dataset.ready === 'true'`);
    const agree = await client.eval(`(() => {
      ${DIGEST_FN}
      ${MAP_RAW_FN}
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      api.setScenario('rise'); api.reset();
      const raw0 = api.getSnapshot();
      const mapped0 = mapRawSnapshot(raw0);
      const digest0 = fnvStates(mapped0);
      for (let i = 0; i < 60; i++) api.step(1);
      const raw60 = api.getSnapshot();
      const mapped60 = mapRawSnapshot(raw60);
      return {
        initial: { digest: digest0, elapsed: raw0.elapsedSimSeconds, counts: { wet: raw0.diagnostics.wetCells, noDataWet: raw0.states.noDataMask.reduce((a, v, i) => a + (v === 1 && raw0.states.wetMask[i] === 1 ? 1 : 0), 0), noDataNull: raw0.states.noDataMask.reduce((a, v, i) => a + (v === 1 && raw0.states.bedIgld85[i] === null ? 1 : 0), 0) }, ledger: raw0.ledger, boundary: raw0.boundary },
        sixty: { digest: fnvStates(mapped60), elapsed: raw60.elapsedSimSeconds, ledger: raw60.ledger, diagnostics: { wetCells: raw60.diagnostics.wetCells, residual: raw60.diagnostics.residual, steps: raw60.diagnostics.steps } }
      };
    })()`);
    assert.equal(agree.initial.digest, initial.digest);
    assert.equal(agree.initial.elapsed, 0);
    assert.equal(agree.initial.counts.wet, 1704);
    assert.equal(agree.initial.counts.noDataWet, 0);
    assert.equal(agree.initial.counts.noDataNull, 5);
    assert.equal(agree.initial.ledger.initialVolume, initial.snapshotSummary.ledger.initialVolume);
    assert.equal(agree.sixty.digest, sixty.digest);
    assert.equal(agree.sixty.elapsed, 60);
    assert.deepEqual(agree.sixty.ledger, sixty.ledger);

    assert.equal(consoleErrors.length, 0, 'Console errors:\n' + consoleErrors.join('\n'));
    assert.equal(pageErrors.length, 0, 'Page errors:\n' + pageErrors.join('\n'));
    assert.equal(dialogs.length, 0, 'Dialogs: ' + dialogs.join(' | '));

    const report = {
      format: 'hiveterra-living-shoreline-audit-v1',
      date: new Date().toISOString(),
      verificationClass: 'software-headless (Google Chrome + ANGLE Vulkan SwiftShader; CPU shallow-water reference + WebGL2/Canvas2D)',
      hardwareVerification: 'not run; native desktop/mobile GPU FPS not measured and not claimed',
      renderer: glRenderer,
      softwareWebGL: software,
      initial: {
        living: initial.state.living,
        snapshot: initial.snapshotSummary,
        counts: initial.snapshotCounts,
        controls: initial.controls,
        readout: initial.readout,
        status: initial.status,
        canvas: initialCanvas
      },
      activeRise: {
        stepMs: Number(active.ms.toFixed(2)),
        living: active.state.living,
        snapshot: active.snapshotSummary,
        counts: active.counts,
        readout: active.readout,
        status: active.status,
        canvas: activeStats,
        changedPixels: changed,
        depthCanvas: depthStats,
        nodataCanvas: nodataStats
      },
      livePlayback: { ...live, canvasChanged: liveChanged },
      invarianceAcrossQualityCadencePlayback: invariance,
      scenarios,
      mobile: { initial: mobileInitial, active: mobileActive, canvasChanged: mobileChanged },
      fallback2d: { ...fb, canvas: fbStats },
      backendLossDuringLiving: { ...backendLoss, canvas: backendLossStats },
      twoDvsThreeDAgreement: agree,
      screenshots: shots,
      consoleErrors,
      pageErrors,
      dialogs,
      passed: true
    };
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    cleanup();
    server.close();
  }
}

main().catch(err => { console.error(err.stack || String(err)); process.exit(1); });
