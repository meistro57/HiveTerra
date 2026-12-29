#!/usr/bin/env node
// Real-Chromium visual/diagnostic audit for Mission 018 hydrodynamics lab.
// Zero external dependencies; headless software-rendered Canvas2D audit only.
// Hardware GPU/phone performance is not claimed.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REPORT_PATH = process.env.HYDRO_AUDIT_OUT || path.join(REPO_ROOT, 'docs', 'hydro-lab-audit.json');
const SHOT_DIR = process.env.HYDRO_AUDIT_SHOTS || path.join(REPO_ROOT, 'docs');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg'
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
  const dir = fs.mkdtempSync('/tmp/hiveterra-hydro-cdp-');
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
async function waitFor(client, expr, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await client.eval(`Boolean(${expr})`)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for ' + expr);
}
async function canvasStats(client) {
  return client.eval(`(() => {
    const api = window.__HIVETERRA_HYDRO__;
    api.renderFrame();
    const canvas = document.getElementById('tankCanvas');
    const tmp = document.createElement('canvas');
    tmp.width = 128; tmp.height = 64;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    const buckets = new Set();
    let sumL = 0, sumL2 = 0, nonZero = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      sumL += l; sumL2 += l * l;
      if (d[i] + d[i + 1] + d[i + 2] > 12) nonZero++;
      buckets.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4));
    }
    const n = d.length / 4;
    const meanL = sumL / n;
    const stats = {
      meanL: Number(meanL.toFixed(2)),
      stdL: Number(Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL)).toFixed(2)),
      nonZeroRatio: Number((nonZero / n).toFixed(3)),
      distinctBuckets: buckets.size
    };
    window.__hydroAuditSample = Array.from(d);
    return stats;
  })()`);
}
async function changedPixelsSinceSample(client) {
  return client.eval(`(() => {
    const api = window.__HIVETERRA_HYDRO__;
    api.renderFrame();
    const canvas = document.getElementById('tankCanvas');
    const tmp = document.createElement('canvas');
    tmp.width = 128; tmp.height = 64;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
    const d = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    const prev = window.__hydroAuditSample || [];
    let changed = 0;
    for (let i = 0; i < d.length; i += 4) {
      const diff = Math.abs(d[i] - (prev[i] || 0)) + Math.abs(d[i + 1] - (prev[i + 1] || 0)) + Math.abs(d[i + 2] - (prev[i + 2] || 0));
      if (diff > 12) changed++;
    }
    return { changedPixels: changed, ratio: Number((changed / (d.length / 4)).toFixed(3)) };
  })()`);
}
async function saveShot(client, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const res = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
  const buf = Buffer.from(res.data, 'base64');
  const out = path.join(SHOT_DIR, name);
  fs.writeFileSync(out, buf);
  return { file: path.relative(REPO_ROOT, out), bytes: buf.length };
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
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1220, height: 930, deviceScaleFactor: 1, mobile: false });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/hydro-lab/?tank=sill-overflow&res=64&paused=1` });
    await waitFor(client, `window.__HIVETERRA_HYDRO__ && document.body.dataset.ready === 'true'`);
    await new Promise(r => setTimeout(r, 160));

    const initial = await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      const s = api.getState();
      const t = id => document.getElementById(id).textContent;
      return {
        state: s,
        status: t('status'),
        tankDescription: t('tankDescription'),
        readouts: {
          elapsed: t('elapsedReadout'), dt: t('dtReadout'), volume: t('volumeReadout'),
          ledger: t('ledgerReadout'), minDepth: t('minDepthReadout'), peak: t('peakSpeedReadout'),
          wet: t('wetReadout'), energy: t('energyReadout'), vector: t('vectorReadout')
        }
      };
    })()`);
    assert.equal(initial.state.tank, 'sill-overflow');
    assert.deepEqual(initial.state.resolution, { longSide: 64, nx: 64, ny: 32, dx: initial.state.resolution.dx, dy: initial.state.resolution.dy });
    assert.equal(initial.state.resolution.dx, 0.03125);
    assert.equal(initial.state.resolution.dy, 0.03125);
    assert.equal(initial.state.cells, 2048);
    assert.equal(initial.state.backend, 'CPU Canvas2D diagnostic');
    assert.equal(initial.state.syntheticOnly, true);
    assert.match(initial.status, /synthetic educational/i);
    assert.match(initial.status, /not a flood or tsunami forecast/i);
    assert.match(initial.tankDescription, /Two basins with low sill/);
    assert.match(initial.readouts.ledger, /closed-wall residual/);
    assert.match(initial.readouts.vector, /actual computed velocity/);
    assert.ok(initial.state.diagnostics.minDepth >= 0);
    assert.ok(Math.abs(initial.state.diagnostics.residual) < 1e-8);

    const beforeStats = await canvasStats(client);
    assert.ok(beforeStats.meanL > 10 && beforeStats.stdL > 5, `blank canvas: ${JSON.stringify(beforeStats)}`);
    assert.ok(beforeStats.nonZeroRatio > 0.9, 'nonzero ' + JSON.stringify(beforeStats));
    assert.ok(beforeStats.distinctBuckets >= 5);

    const advanced = await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      api.setPaused(true);
      api.reset();
      const r = api.advanceTo(3.0);
      const s = api.getState();
      const d = s.diagnostics;
      let rightWet = 0, maxMomentum = 0, wetSum = 0;
      // Inspect actual solver arrays through diagnostics plus canvas pixels; state exposes counts.
      return { r, state: s, tank: s.tank, diag: d };
    })()`);
    assert.equal(advanced.r.advanced, true, JSON.stringify(advanced.r));
    const ad = advanced.diag;
    assert.ok(Math.abs(ad.elapsed - 3.0) < 1e-6);
    assert.ok(ad.peakSpeed > 0.05, `peak speed too small: ${ad.peakSpeed}`);
    assert.ok(ad.wetCells > initial.state.diagnostics.wetCells, 'wet cells did not grow with overflow');
    assert.ok(Math.abs(ad.residual) < 1e-8, `mass residual ${ad.residual}`);
    assert.ok(ad.minDepth >= 0, `negative min depth ${ad.minDepth}`);
    assert.ok(ad.lastDt > 0 && ad.lastCfl > 0 && ad.lastCfl <= ad.cflLimit + 1e-9);
    assert.equal(ad.unstable, false);
    assert.equal(ad.roundoffClipped, 0);
    const afterStats = await changedPixelsSinceSample(client);
    assert.ok(afterStats.changedPixels > 80, `canvas did not change enough: ${JSON.stringify(afterStats)}`);
    assert.ok(afterStats.ratio > 0.01);

    // All synthetic tanks load, advance and conserve mass; flat still basin remains at rest.
    const tankResults = {};
    for (const tank of ['flat-still', 'smooth-ripple', 'slope', 'shallow-beach', 'sill-overflow']) {
      const r = await client.eval(`(() => {
        const api = window.__HIVETERRA_HYDRO__;
        api.setTank(${JSON.stringify(tank)});
        api.setResolution(48);
        api.setPaused(true);
        api.reset();
        const r = api.advanceTo(0.8);
        const s = api.getState();
        window.__hydroAuditSample = null;
        return { r, state: s };
      })()`);
      assert.equal(r.r.advanced, true, `${tank}: ${JSON.stringify(r.r)}`);
      const d = r.state.diagnostics;
      assert.ok(d.volume > 0);
      assert.ok(Math.abs(d.residual) < 1e-8, `${tank} residual ${d.residual}`);
      assert.ok(d.minDepth >= 0);
      assert.equal(d.unstable, false);
      if (tank === 'flat-still') {
        assert.ok(d.peakSpeed < 1e-9, `flat still moved: ${d.peakSpeed}`);
      } else {
        assert.ok(d.peakSpeed > 1e-5, `${tank} peak speed ${d.peakSpeed}`);
      }
      const st = await canvasStats(client);
      if (tank === 'flat-still') {
        assert.ok(st.nonZeroRatio > 0.9 && st.distinctBuckets >= 1, `${tank} blank: ${JSON.stringify(st)}`);
      } else {
        assert.ok(st.stdL > 1 && st.distinctBuckets >= 2, `${tank} blank: ${JSON.stringify(st)}`);
      }
      tankResults[tank] = {
        elapsed: d.elapsed, volume: d.volume, residual: d.residual, minDepth: d.minDepth,
        peakSpeed: d.peakSpeed, wetCells: d.wetCells, lastDt: d.lastDt, lastCfl: d.lastCfl,
        canvas: st
      };
    }

    // Diagnostic views color actual model state without altering physics.
    const viewResult = await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      api.setTank('sill-overflow');
      api.setResolution(64);
      api.setPaused(true);
      api.reset();
      api.advanceTo(2.0);
      const before = api.getState().diagnostics;
      const samples = {};
      for (const view of ['depth', 'surface', 'momentum']) {
        api.setView(view);
        const c = document.getElementById('tankCanvas');
        const tmp = document.createElement('canvas'); tmp.width = 96; tmp.height = 48;
        const ctx = tmp.getContext('2d'); ctx.drawImage(c, 0, 0, 96, 48);
        samples[view] = Array.from(ctx.getImageData(0, 0, 96, 48).data.slice(0, 960));
      }
      const after = api.getState().diagnostics;
      return { before, after, samples };
    })()`);
    assert.deepEqual(viewResult.after, viewResult.before, 'view controls changed physical state');
    assert.notDeepEqual(viewResult.samples.depth, viewResult.samples.surface);
    assert.notDeepEqual(viewResult.samples.depth, viewResult.samples.momentum);

    // Transport UI: Step, Reset, Start/Pause.
    const transport = await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      api.setTank('smooth-ripple'); api.setResolution(48); api.reset();
      document.getElementById('step').click();
      const elapsedAfterStep = api.getState().diagnostics.elapsed;
      const pausedAfterStep = api.getState().running;
      document.getElementById('reset').click();
      const elapsedAfterReset = api.getState().diagnostics.elapsed;
      document.getElementById('toggle').click();
      const runningAfterStart = api.getState().running;
      const labelStarted = document.getElementById('toggle').textContent;
      document.getElementById('toggle').click();
      const runningAfterPause = api.getState().running;
      const labelPaused = document.getElementById('toggle').textContent;
      return { elapsedAfterStep, pausedAfterStep, elapsedAfterReset, runningAfterStart, labelStarted, runningAfterPause, labelPaused };
    })()`);
    assert.ok(transport.elapsedAfterStep >= 0.049 && transport.elapsedAfterStep <= 0.06, `step elapsed ${transport.elapsedAfterStep}`);
    assert.equal(transport.pausedAfterStep, false);
    assert.equal(transport.elapsedAfterReset, 0);
    assert.equal(transport.runningAfterStart, true);
    assert.equal(transport.labelStarted, 'Pause');
    assert.equal(transport.runningAfterPause, false);
    assert.equal(transport.labelPaused, 'Start');

    // Bounded resolution API.
    const bounded = await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      const badTank = api.setTank('nope');
      const badRes = api.setResolution('999');
      api.setTank('smooth-ripple'); api.setResolution(128); api.setPaused(true); api.reset();
      const s = api.getState();
      return { badTank, badRes, cells: s.cells, nx: s.resolution.nx, ny: s.resolution.ny, maxCells: 32768 };
    })()`);
    assert.equal(bounded.badTank, false);
    assert.equal(bounded.badRes, false);
    assert.equal(bounded.nx, 128);
    assert.equal(bounded.ny, 128);
    assert.ok(bounded.cells <= bounded.maxCells);

    // Save evidence screenshots from the software-headless audit.
    await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      api.setTank('sill-overflow'); api.setResolution(64); api.setView('depth');
      api.setPaused(true); api.reset(); api.advanceTo(0.3);
    })()`);
    const shotSill = await saveShot(client, 'hydro-sill-overflow-preview.jpg');
    await client.eval(`(() => {
      const api = window.__HIVETERRA_HYDRO__;
      api.setTank('shallow-beach'); api.setResolution(64); api.setView('surface');
      api.setPaused(true); api.reset(); api.advanceTo(1.1);
    })()`);
    const shotBeach = await saveShot(client, 'hydro-shallow-beach-preview.jpg');
    assert.ok(shotSill.bytes > 20000, `sill screenshot too small: ${shotSill.bytes}`);
    assert.ok(shotBeach.bytes > 20000, `beach screenshot too small: ${shotBeach.bytes}`);

    assert.equal(consoleErrors.length, 0, `console errors: ${consoleErrors.join(' | ')}`);
    assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ')}`);
    assert.equal(dialogs.length, 0, `dialogs: ${dialogs.join(' | ')}`);

    const report = {
      format: 'hiveterra-hydro-lab-audit-v1',
      date: new Date().toISOString(),
      verificationClass: 'software-headless (Google Chrome + ANGLE Vulkan SwiftShader; Canvas2D diagnostic renderer)',
      hardwareVerification: 'not run; CPU numerical solver and Canvas2D view only, no hardware GPU FPS or real-world validation claim',
      defaultState: initial.state,
      readouts: initial.readouts,
      overflowRun: { elapsed: ad.elapsed, volume: ad.volume, residual: ad.residual, minDepth: ad.minDepth, peakSpeed: ad.peakSpeed, wetCells: ad.wetCells, lastDt: ad.lastDt, lastCfl: ad.lastCfl },
      canvas: { before: beforeStats, changedAfter3s: afterStats },
      tanks: tankResults,
      viewsDoNotChangePhysics: true,
      transport,
      boundedResolution: bounded,
      screenshots: [shotSill, shotBeach],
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
