#!/usr/bin/env node
// Real-Chromium desktop/mobile browser audit for Mission 019 measured-terrain hydrodynamics lab.
// Zero external dependencies; headless software CPU/Canvas2D audit only. Hardware FPS is not claimed.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REPORT_PATH = process.env.MEASURED_HYDRO_AUDIT_OUT || path.join(REPO_ROOT, 'docs', 'measured-hydro-lab-audit.json');
const SHOT_DIR = process.env.MEASURED_HYDRO_SHOTS || path.join(REPO_ROOT, 'docs');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg'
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
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); resolve({ server, baseUrl: `http://127.0.0.1:${port}` }); });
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
  const dir = fs.mkdtempSync('/tmp/hiveterra-measured-cdp-');
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--remote-debugging-port=0',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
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
  return {
    client,
    cleanup() { client.close(); try { proc.kill('SIGKILL'); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  };
}
async function waitFor(client, expr, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await client.eval(`Boolean(${expr})`)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for ' + expr);
}
async function canvasStats(client) {
  return client.eval(`(() => {
    const api = window.__HIVETERRA_MEASURED_HYDRO__;
    api.renderFrame();
    const canvas = document.getElementById('tankCanvas');
    const tmp = document.createElement('canvas');
    tmp.width = 144; tmp.height = 120;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    const buckets = new Set();
    let sumL = 0, sumL2 = 0, nonZero = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sumL += l; sumL2 += l * l;
      if (d[i] + d[i + 1] + d[i + 2] > 12) nonZero++;
      if (d[i] + d[i + 1] + d[i + 2] < 8) dark++;
      buckets.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    }
    const n = d.length / 4;
    const meanL = sumL / n;
    window.__measuredAuditSample = Array.from(d);
    return {
      meanL: Number(meanL.toFixed(2)),
      stdL: Number(Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL)).toFixed(2)),
      nonZeroRatio: Number((nonZero / n).toFixed(3)),
      darkPixels: dark,
      distinctBuckets: buckets.size
    };
  })()`);
}
async function changedSinceSample(client) {
  return client.eval(`(() => {
    const api = window.__HIVETERRA_MEASURED_HYDRO__;
    api.renderFrame();
    const canvas = document.getElementById('tankCanvas');
    const tmp = document.createElement('canvas');
    tmp.width = 144; tmp.height = 120;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    const prev = window.__measuredAuditSample || [];
    let changed = 0;
    for (let i = 0; i < d.length; i += 4) {
      const diff = Math.abs(d[i] - (prev[i] || 0)) + Math.abs(d[i + 1] - (prev[i + 1] || 0)) + Math.abs(d[i + 2] - (prev[i + 2] || 0));
      if (diff > 12) changed++;
    }
    return { changedPixels: changed, ratio: Number((changed / (d.length / 4)).toFixed(3)) };
  })()`);
}
async function saveFullShot(client, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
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
  client.on('Runtime.consoleAPICalled', ev => { if (ev.type === 'error') consoleErrors.push(ev.args.map(a => a.value ?? a.description ?? '').join(' ')); });
  client.on('Runtime.exceptionThrown', ev => pageErrors.push(ev.exceptionDetails.exception?.description || ev.exceptionDetails.text));
  client.on('Log.entryAdded', ev => { if (ev.entry.level === 'error') consoleErrors.push(ev.entry.text); });
  client.on('Page.javascriptDialogOpening', ev => { dialogs.push(ev.message); client.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });

  try {
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 980, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/measured-hydro-lab/?tile=il-beach-0-0&scenario=rise&boundary=reservoir&paused=1` });
    await waitFor(client, `window.__HIVETERRA_MEASURED_HYDRO__ && document.body.dataset.ready === 'true'`);
    await new Promise(r => setTimeout(r, 180));

    const initial = await client.eval(`(() => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      const s = api.getState();
      const snap = api.getSnapshot();
      const read = id => document.getElementById(id).textContent;
      return {
        state: s,
        snapshotSummary: {
          format: snap.format, elapsed: snap.elapsedSimSeconds, cols: snap.grid.cols, rows: snap.grid.rows,
          mapping: snap.vertical.mapping, source: snap.source, vertical: snap.vertical,
          noDataMaskCount: Array.from(snap.states.noDataMask).reduce((a, b) => a + b, 0),
          reservoirMaskCount: Array.from(snap.states.reservoirMask).reduce((a, b) => a + b, 0),
          wetMaskCount: Array.from(snap.states.wetMask).reduce((a, b) => a + b, 0),
          noDataBedNullCount: snap.states.bedIgld85.filter((v, i) => snap.states.noDataMask[i] && v === null).length,
          noDataDepthNullCount: snap.states.depthMeters.filter((v, i) => snap.states.noDataMask[i] && v === null).length,
          validMaskCount: Array.from(snap.states.validMask).reduce((a, b) => a + b, 0),
          ledgerResidual: snap.ledger.residual,
          flags: snap.flags.map(f => f.code),
          limitations: snap.limitations.length
        },
        readouts: {
          status: read('status'), tileInfo: read('tileInfo'), coverage: read('coverageReadout'),
          checksum: read('checksumReadout'), vertical: read('verticalReadout'),
          provenance: read('provenanceReadout'), limitations: read('limitationsReadout'),
          initial: read('initialReadout'), target: read('targetReadout'), reservoir: read('reservoirLevelReadout'),
          elapsed: read('elapsedReadout'), actualSurface: read('actualSurfaceReadout'),
          dt: read('dtReadout'), volume: read('volumeReadout'), ledger: read('ledgerReadout'),
          wet: read('wetReadout'), flags: read('flagsReadout'), vector: read('vectorReadout'),
          snapshot: read('snapshotReadout')
        },
        canvas: [document.getElementById('tankCanvas').width, document.getElementById('tankCanvas').height]
      };
    })()`);
    assert.equal(initial.state.tileId, 'il-beach-0-0');
    assert.equal(initial.state.boundaryMode, 'reservoir');
    assert.equal(initial.state.referenceLevelIgld85, 176);
    assert.equal(initial.state.targetLevelIgld85, 176.3);
    assert.equal(initial.state.riseRateMHour, 0.6);
    assert.deepEqual(initial.state.grid, { cols: 60, rows: 50, dx: 20, dy: 20, cells: 3000 });
    assert.equal(initial.state.coverage.activeCells, 2895);
    assert.equal(initial.state.coverage.reservoirCells, 100);
    assert.equal(initial.state.coverage.noDataCells, 5);
    assert.equal(initial.state.checksums.fileSha256, '2eedd0e9f6d02f47baaa6c3700a4ec28d38c1ce63df34563d399cc4d0125f7d8');
    assert.equal(initial.state.checksums.subsetSha256, 'd9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
    assert.equal(initial.state.checksums.verified, true);
    assert.match(initial.state.vertical, /z_IGLD85 = z_local \+ 176\.0 m/);
    assert.equal(initial.state.diagnostics.elapsed, 0);
    assert.equal(initial.state.diagnostics.wetCells, 1704);
    assert.ok(Math.abs(initial.state.diagnostics.residual) < 1e-8);
    assert.ok(initial.snapshotSummary.flags.includes('UNDER_RESOLVED_WET_DRY_FRONT'));
    assert.equal(initial.snapshotSummary.noDataMaskCount, 5);
    assert.equal(initial.snapshotSummary.noDataBedNullCount, 5);
    assert.equal(initial.snapshotSummary.noDataDepthNullCount, 5);
    assert.equal(initial.snapshotSummary.reservoirMaskCount, 100);
    assert.equal(initial.snapshotSummary.wetMaskCount, 1704);
    assert.equal(initial.snapshotSummary.validMaskCount, 2995);
    assert.equal(initial.snapshotSummary.source.checksumsVerified, true);
    assert.match(initial.readouts.provenance, /2012 USACE NCMP/);
    assert.match(initial.readouts.provenance, /historical 2012 survey-derived terrain/i);
    assert.match(initial.readouts.coverage, /5 blocked no-data/);
    assert.match(initial.readouts.checksum, /2eedd0e9/);
    assert.match(initial.readouts.initial, /explicit hypothetical chart-datum reference/);
    assert.match(initial.readouts.target, /176\.30 m IGLD85/);
    assert.match(initial.readouts.limitations, /not a forecast/);
    assert.match(initial.readouts.snapshot, /hiveterra-hydro-snapshot-v1/);
    assert.ok(initial.canvas[0] > 600 && initial.canvas[1] > 400);

    const initialCanvas = await canvasStats(client);
    assert.ok(initialCanvas.meanL > 20 && initialCanvas.stdL > 10, `blank initial canvas ${JSON.stringify(initialCanvas)}`);
    assert.ok(initialCanvas.nonZeroRatio > 0.9 && initialCanvas.distinctBuckets >= 8);
    const desktopInitialShot = await saveFullShot(client, 'measured-hydro-desktop-initial.jpg');

    // Active rise experiment: real computed state, wet growth, ledger, no-data blocking, flags and changed pixels.
    const active = await client.eval(`(() => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      api.setPaused(true);
      api.reset();
      const t0 = performance.now();
      const r = api.advanceTo(1800);
      const ms = performance.now() - t0;
      const s = api.getState();
      const snap = api.getSnapshot();
      const noData = [];
      let noDataWet = 0, noDataNonZeroDepth = 0;
      for (let i = 0; i < snap.states.noDataMask.length; i++) {
        if (snap.states.noDataMask[i]) {
          noData.push(i);
          if (snap.states.wetMask[i]) noDataWet++;
          if (snap.states.depthMeters[i] !== null) noDataNonZeroDepth++;
        }
      }
      const read = id => document.getElementById(id).textContent;
      return {
        r, ms, state: s,
        snapshot: {
          elapsed: snap.elapsedSimSeconds,
          wetMaskCount: Array.from(snap.states.wetMask).reduce((a, b) => a + b, 0),
          noDataWet, noDataNonZeroDepth, noDataCount: noData.length,
          boundary: snap.boundary, ledger: snap.ledger,
          flags: snap.flags.map(f => f.code),
          drain: Array.from(snap.states.depthMeters).reduce((a, b) => a + (b || 0), 0)
        },
        readouts: {
          elapsed: read('elapsedReadout'), reservoir: read('reservoirLevelReadout'),
          actualSurface: read('actualSurfaceReadout'), dt: read('dtReadout'),
          volume: read('volumeReadout'), ledger: read('ledgerReadout'),
          wet: read('wetReadout'), flags: read('flagsReadout'), vector: read('vectorReadout'),
          status: read('status')
        }
      };
    })()`);
    assert.equal(active.r.advanced, true, JSON.stringify(active.r));
    assert.ok(active.r.elapsed >= 1800 - 1e-6);
    const ad = active.state.diagnostics;
    assert.ok(Math.abs(ad.elapsed - 1800) < 1e-3);
    assert.ok(ad.wetCells > 1704, `wet cells did not grow: ${ad.wetCells}`);
    assert.equal(active.snapshot.wetMaskCount, ad.wetCells);
    assert.ok(ad.boundaryIn > 1e5, `boundary inflow missing: ${ad.boundaryIn}`);
    assert.equal(ad.boundaryOut, 0);
    assert.ok(Math.abs(ad.residual) < 1e-6, `mass residual ${ad.residual}`);
    assert.ok(ad.minDepth >= 0);
    assert.ok(ad.peakSpeed > 0.01);
    assert.ok(Math.abs(ad.reservoirLevel + 176 - 176.3) < 1e-6);
    assert.equal(active.snapshot.noDataWet, 0);
    assert.equal(active.snapshot.noDataNonZeroDepth, 0);
    assert.equal(active.snapshot.noDataCount, 5);
    assert.equal(active.snapshot.boundary.boundaryIn > 0, true);
    assert.match(active.readouts.actualSurface, /m IGLD85 across/);
    assert.match(active.readouts.flags, /UNDER_RESOLVED_WET_DRY_FRONT/);
    assert.match(active.readouts.flags, /CLOSED_LAND_WALLS/);
    assert.match(active.readouts.ledger, /boundaryIn/);
    assert.match(active.readouts.status, /not a forecast|not.*prediction/i);
    const activeCanvas = await changedSinceSample(client);
    assert.ok(activeCanvas.changedPixels > 100, `canvas did not change: ${JSON.stringify(activeCanvas)}`);
    const desktopActiveShot = await saveFullShot(client, 'measured-hydro-desktop-active.jpg');

    // Deterministic replay equality at equal simulated time.
    const replay = await client.eval(`(() => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      api.reset();
      api.advanceTo(600);
      const a = api.getSnapshot();
      const diagA = api.getState().diagnostics;
      api.reset();
      api.advanceTo(600);
      const b = api.getSnapshot();
      const diagB = api.getState().diagnostics;
      function digest(s) {
        let h = 2166136261 >>> 0;
        const arrs = [s.states.depthMeters, s.states.velocityEastU, s.states.velocityNorthV];
        for (const arr of arrs) for (let i = 0; i < arr.length; i++) {
          const val = arr[i] === null ? 1234567 : arr[i];
          h ^= Math.round(val * 1e6) | 0;
          h = Math.imul(h, 16777619) >>> 0;
        }
        return h;
      }
      return { diagEqual: JSON.stringify(diagA) === JSON.stringify(diagB), digestA: digest(a), digestB: digest(b), a: a.states.depthMeters.filter(x => x > 1e-6).length };
    })()`);
    assert.equal(replay.diagEqual, true);
    assert.equal(replay.digestA, replay.digestB);

    // Scenario fall, closed-domain reference, playback independence, and invalid custom control flag.
    const controls = await client.eval(`(async () => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      const fallSet = api.setScenario('fall');
      const fallRun = api.advanceTo(1800);
      const fallState = api.getState();
      const closedSet = api.setBoundaryMode('closed');
      const closedRun = api.advanceTo(300);
      const closedState = api.getState();
      const holdSet = api.setScenario('hold');
      api.reset();
      api.setPlayback('1200');
      api.advanceTo(60);
      const playState = api.getState();
      const snapBeforeBad = api.getSnapshot();
      const targetWithZeroRate = api.setTarget(176.2);
      const rateSet = api.setRate(0.6);
      const badRate = api.setRate(0);
      const badState = api.getState();
      const recover = api.setScenario('rise');
      const north = await api.loadTile('il-beach-0-1');
      return {
        fallSet, fallRun: { advanced: fallRun.advanced, elapsed: fallRun.elapsed }, fallState: { wet: fallState.diagnostics.wetCells, out: fallState.diagnostics.boundaryOut, residual: fallState.diagnostics.residual },
        closedSet, closedRun: { advanced: closedRun.advanced }, closedState: { wet: closedState.diagnostics.wetCells, in: closedState.diagnostics.boundaryIn, out: closedState.diagnostics.boundaryOut, residual: closedState.diagnostics.residual, mode: closedState.boundaryMode },
        holdSet, playState: { playback: playState.playback, elapsed: playState.diagnostics.elapsed, res: playState.diagnostics.residual },
        targetWithZeroRate: { ok: targetWithZeroRate.ok, error: targetWithZeroRate.error },
        rateSet: { ok: rateSet.ok }, badRate, badState: { error: badState.lastError, ready: badState.ready, diagnostics: badState.diagnostics },
        recover: { ok: recover.ok, target: recover.state ? recover.state.targetLevelIgld85 : null },
        north: north
      };
    })()`);
    assert.equal(controls.fallRun.advanced, true);
    assert.ok(controls.fallState.wet < 1704, `fall wet ${controls.fallState.wet}`);
    assert.ok(controls.fallState.out > 1e5);
    assert.ok(Math.abs(controls.fallState.residual) < 1e-6);
    assert.equal(controls.closedState.wet, 1704);
    assert.equal(controls.closedState.in, 0);
    assert.equal(controls.closedState.out, 0);
    assert.ok(Math.abs(controls.closedState.residual) < 1e-8);
    assert.equal(controls.closedState.mode, 'closed');
    assert.equal(controls.playState.playback, 1200);
    assert.ok(controls.playState.elapsed >= 60 - 1e-6);
    assert.ok(Math.abs(controls.playState.res) < 1e-8);
    assert.equal(controls.targetWithZeroRate.ok, false);
    assert.match(controls.targetWithZeroRate.error, /positive rise\/fall rate/i);
    assert.equal(controls.rateSet.ok, true);
    assert.equal(controls.badRate.ok, false);
    assert.match(controls.badRate.error, /positive rise\/fall rate/i);
    assert.match(controls.badState.error, /positive rise\/fall rate/i);
    assert.equal(controls.recover.ok, true);
    assert.equal(controls.recover.target, 176.3);
    assert.equal(controls.north.ok, true, JSON.stringify(controls.north));
    assert.equal(controls.north.state ? controls.north.state.tileId : null, 'il-beach-0-1');
    assert.equal(controls.north.state.coverage.noDataCells, 32);
    assert.equal(controls.north.state.checksums.subsetSha256, '4048d543f061866bd6c63366c6f06f44d56f832094aaf7606ba0102f123e1888');
    const badUnknownTile = await client.eval(`window.__HIVETERRA_MEASURED_HYDRO__.loadTile('il-beach-9-9')`);
    assert.equal(badUnknownTile.ok, false);
    assert.match(badUnknownTile.error, /Unknown\/unavailable tile/i);

    // Restore south tile rise for consistent evidence, then mobile desktop/mobile screenshots.
    await client.eval(`window.__HIVETERRA_MEASURED_HYDRO__.loadTile('il-beach-0-0').then(() => window.__HIVETERRA_MEASURED_HYDRO__.setScenario('rise'))`);
    await waitFor(client, `window.__HIVETERRA_MEASURED_HYDRO__.getState().tileId === 'il-beach-0-0'`);
    await client.eval(`(() => { const api = window.__HIVETERRA_MEASURED_HYDRO__; api.setPaused(true); api.setScenario('rise'); api.reset(); api.renderFrame(); })()`);

    // Mobile emulation fresh navigation, screenshots initial + active + diagnostics.
    await client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/measured-hydro-lab/?tile=il-beach-0-0&scenario=rise&boundary=reservoir&paused=1` });
    await waitFor(client, `window.__HIVETERRA_MEASURED_HYDRO__ && document.body.dataset.ready === 'true'`);
    await new Promise(r => setTimeout(r, 180));
    const mobileInitial = await client.eval(`(() => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      api.setPaused(true); api.reset(); api.renderFrame();
      const c = document.getElementById('tankCanvas');
      return { state: api.getState(), scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, canvas: [c.width, c.height], clientWidth: c.clientWidth };
    })()`);
    assert.ok(mobileInitial.scrollWidth <= mobileInitial.innerWidth + 1, `mobile overflow ${mobileInitial.scrollWidth} > ${mobileInitial.innerWidth}`);
    assert.ok(mobileInitial.canvas[0] <= 900 && mobileInitial.canvas[1] <= 760);
    const mobileInitialShot = await saveFullShot(client, 'measured-hydro-mobile-initial.jpg');
    const mobileActive = await client.eval(`(() => {
      const api = window.__HIVETERRA_MEASURED_HYDRO__;
      api.advanceTo(1800);
      const s = api.getState();
      return { wet: s.diagnostics.wetCells, elapsed: s.diagnostics.elapsed, residual: s.diagnostics.residual, flags: s.flags.map(f => f.code) };
    })()`);
    assert.ok(mobileActive.wet > 1704);
    assert.ok(Math.abs(mobileActive.elapsed - 1800) < 1e-3);
    assert.ok(Math.abs(mobileActive.residual) < 1e-6);
    const mobileActiveShot = await saveFullShot(client, 'measured-hydro-mobile-active.jpg');
    assert.ok(desktopInitialShot.bytes > 20000 && desktopActiveShot.bytes > 20000);
    assert.ok(mobileInitialShot.bytes > 15000 && mobileActiveShot.bytes > 15000);

    assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ')}`);
    assert.equal(dialogs.length, 0, `dialogs: ${dialogs.join(' | ')}`);

    const report = {
      format: 'hiveterra-measured-hydro-lab-audit-v1',
      date: new Date().toISOString(),
      verificationClass: 'software-headless (Google Chrome + ANGLE Vulkan SwiftShader; CPU shallow-water core + Canvas2D diagnostic)',
      hardwareVerification: 'not run; CPU numerical prototype and Canvas2D rendering only; no native GPU/phone/Raspberry Pi FPS or real-world validation claim',
      initial: {
        tileId: initial.state.tileId, grid: initial.state.grid, coverage: initial.state.coverage,
        checksums: initial.state.checksums, vertical: initial.state.vertical,
        diagnostics: { elapsed: initial.state.diagnostics.elapsed, wetCells: initial.state.diagnostics.wetCells, residual: initial.state.diagnostics.residual },
        snapshot: initial.snapshotSummary, canvas: initialCanvas,
        readouts: initial.readouts
      },
      activeRise: {
        elapsed: ad.elapsed, wetCells: ad.wetCells, wetDelta: ad.wetCells - 1704,
        boundaryIn: ad.boundaryIn, boundaryOut: ad.boundaryOut, residual: ad.residual,
        minDepth: ad.minDepth, peakSpeed: ad.peakSpeed, reservoirLevelIgld85: ad.reservoirLevel + 176,
        noDataWetCells: active.snapshot.noDataWet, noDataNullDepthCount: active.snapshot.noDataNonZeroDepth,
        snapshot: active.snapshot, readouts: active.readouts, changedCanvas: activeCanvas,
        browserAdvanceMs: Number(active.ms.toFixed(2))
      },
      deterministicReplay: replay,
      controlsAndBounds: controls,
      mobile: {
        scrollWidth: mobileInitial.scrollWidth, innerWidth: mobileInitial.innerWidth,
        canvas: mobileInitial.canvas, active: mobileActive
      },
      screenshots: [desktopInitialShot, desktopActiveShot, mobileInitialShot, mobileActiveShot],
      pageErrors, consoleErrors, dialogs,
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
