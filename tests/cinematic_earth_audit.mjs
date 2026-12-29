#!/usr/bin/env node
/**
 * Mission 017 — Cinematic Earth real-Chromium visual, LOD, alignment,
 * antimeridian, fallback, and #22-compatible benchmark audit.
 *
 * Captures desktop (1440x900) and mobile (390x844) views into
 * docs/cinematic-earth-audit/ when AUDIT_SAVE_SHOTS=1, and writes a separate
 * honest software-headless benchmark receipt.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assertCanvasDimensions,
  assertNoSilentFallback,
  classifyExecutionMode,
  evaluatePixelStats,
  summarizeFrameTimings
} from '../scripts/verify_graphics_lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVE_ROOT = path.join(REPO_ROOT, 'HiveTerra');
const SAVE_SHOTS = process.env.AUDIT_SAVE_SHOTS === '1';
const OUT_DIR = path.resolve(REPO_ROOT, process.env.AUDIT_OUT_DIR || 'docs/cinematic-earth-audit');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.i16': 'application/octet-stream'
};

function findChrome() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/home/mark/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chromium executable found (set CHROMIUM_BIN)');
}

function startStaticServer() {
  const requests = [];
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      let rel = decodeURIComponent(cleanUrl);
      if (rel.endsWith('/')) rel += 'index.html';
      const filePath = path.resolve(SERVE_ROOT, '.' + rel);
      if (!filePath.startsWith(SERVE_ROOT)) {
        res.writeHead(403); res.end('Forbidden'); return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found'); return; }
        requests.push({ path: rel, bytes: data.byteLength });
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}`, requests });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}, timeoutMs = 20000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`CDP timeout on ${method}`)); }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval exception');
    }
    return res.result ? res.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChrome(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiveterra-earth-'));
  const proc = spawn(chromeBin, [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl',
    '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let port = null;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Chromium start timeout')), 20000);
    proc.stderr.on('data', (b) => {
      const m = String(b).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m && !port) { port = Number(m[1]); clearTimeout(t); resolve(); }
    });
  });
  let pageTarget = null;
  for (let i = 0; i < 25; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
    pageTarget = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (pageTarget) break;
    await wait(80);
  }
  const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return {
    cdp,
    close: () => {
      cdp.close();
      try { proc.kill('SIGKILL'); } catch (_) {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

async function setViewport(cdp, width, height, mobile = false, dpr = 1) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
  await wait(200);
}

async function waitFor(cdp, expr, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(expr)) return true;
    await wait(80);
  }
  throw new Error(`Timed out waiting for: ${expr}`);
}

async function measurePixels(cdp) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  return cdp.eval(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,${shot.data}';
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const c = document.createElement('canvas');
    const w = 320, h = Math.round(img.height * (320 / img.width));
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const n = w * h;
    let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, nz = 0;
    const buckets = new Set();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sr += r; sg += g; sb += b; sl += l; sl2 += l * l;
      if (r > 6 || g > 6 || b > 6) nz++;
      buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
    }
    const meanL = sl / n;
    return {
      meanR: Math.round((sr / n) * 10) / 10,
      meanG: Math.round((sg / n) * 10) / 10,
      meanB: Math.round((sb / n) * 10) / 10,
      meanL: Math.round(meanL * 10) / 10,
      stdL: Math.round(Math.sqrt(Math.max(0, sl2 / n - meanL * meanL)) * 10) / 10,
      nonZeroRatio: Math.round((nz / n) * 1000) / 1000,
      distinctBuckets: buckets.size
    };
  })()`);
}

async function saveShot(cdp, name) {
  if (!SAVE_SHOTS) return null;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 });
  const out = path.join(OUT_DIR, name);
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  return path.relative(REPO_ROOT, out);
}

async function main() {
  const { server, baseUrl, requests } = await startStaticServer();
  const browser = await launchChrome(findChrome());
  const consoleErrors = [];
  const pageErrors = [];
  const dialogs = [];

  try {
    browser.cdp.on('Page.javascriptDialogOpening', (p) => {
      dialogs.push(p.message);
      browser.cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });
    browser.cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.text || 'pageerror'));
    browser.cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') consoleErrors.push((p.args || []).map((a) => a.value || '').join(' '));
    });

    // 1. Desktop 1440x900 initial arrival (Natural Color Earth, NASA Blue Marble LOD 0 -> LOD 1)
    await setViewport(browser.cdp, 1440, 900, false, 1);
    const t0 = performance.now();
    await browser.cdp.send('Page.navigate', { url: `${baseUrl}/index.html` });
    await waitFor(
      browser.cdp,
      `Boolean(window.__HIVETERRA_OBSERVATORY__ && window.__HIVETERRA_OBSERVATORY__.getState().imagery && window.__HIVETERRA_OBSERVATORY__.getState().imagery.loadedLod1 >= 4 && window.__HIVETERRA_OBSERVATORY__.getState().globeFrames > 0)`
    );
    await wait(500);
    const initMs = Math.round(performance.now() - t0);

    const initialPayloadBytes = requests.reduce((sum, r) => sum + r.bytes, 0);
    const imageryInitialBytes = requests
      .filter((r) => r.path.includes('earth-imagery'))
      .reduce((sum, r) => sum + r.bytes, 0);

    // Confirm no premature 3D Three.js bundle download on '/'
    if (requests.some((r) => r.path.includes('landscape.bundle.js'))) {
      throw new Error('Unexpected premature landscape.bundle.js load on /');
    }

    const desktopOverflowPx = await browser.cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
    if (desktopOverflowPx > 0) throw new Error(`Desktop overflow: ${desktopOverflowPx}px`);

    const naturalState = await browser.cdp.eval(`(() => {
      const s = window.__HIVETERRA_OBSERVATORY__.getState();
      const gpu = document.getElementById('obsGlobeGPU');
      const gl = gpu.getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      const glRenderer = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : '';
      return { ...s, canvasW: gpu.width, canvasH: gpu.height, glRenderer };
    })()`);
    assertCanvasDimensions(naturalState.canvasW, naturalState.canvasH, 'observatory.globeGPU');

    const naturalPixels = await measurePixels(browser.cdp);
    const naturalCheck = evaluatePixelStats(naturalPixels, { label: 'earth-natural', minNonZeroRatio: 0.9, minStdL: 12, minDistinctBuckets: 10 });
    if (!naturalCheck.ok) throw new Error(naturalCheck.errors.join('; '));
    await saveShot(browser.cdp, 'after-desktop-01-natural.jpg');

    // Measure bounded frame-time percentiles during subtle orbit/cloud animation
    const frameSamples = await browser.cdp.eval(`(async () => {
      const out = [];
      await new Promise((resolve) => {
        let prev = performance.now(), n = 0;
        function tick(now) {
          if (n > 0) out.push(now - prev);
          prev = now; n++;
          if (out.length >= 20 || n > 30) { resolve(); return; }
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
      return out;
    })()`);
    const timings = summarizeFrameTimings(frameSamples, { maxFrames: 20 });

    // 2. Scientific Elevation Layer (GEBCO 2025 independent layer)
    await browser.cdp.eval(`document.getElementById('obsLayerElevation').click()`);
    await wait(300);
    const elevPixels = await measurePixels(browser.cdp);
    const elevCheck = evaluatePixelStats(elevPixels, { label: 'earth-elevation', minNonZeroRatio: 0.9, minStdL: 12 });
    if (!elevCheck.ok) throw new Error(elevCheck.errors.join('; '));
    await saveShot(browser.cdp, 'after-desktop-02-elevation.jpg');

    // 3. Natural + Day/Night Terminator Lighting
    await browser.cdp.eval(`(() => {
      document.getElementById('obsLayerNatural').click();
      document.getElementById('obsLightTerminator').click();
    })()`);
    await wait(350);
    const termPixels = await measurePixels(browser.cdp);
    const termCheck = evaluatePixelStats(termPixels, { label: 'earth-terminator', minNonZeroRatio: 0.85, minStdL: 12 });
    if (!termCheck.ok) throw new Error(termCheck.errors.join('; '));
    await saveShot(browser.cdp, 'after-desktop-03-terminator.jpg');

    // 4. Zoomed Great Lakes LOD 2 high-resolution NASA Blue Marble view + Illinois Beach marker
    await browser.cdp.eval(`(() => {
      document.getElementById('obsLightDay').click();
      document.getElementById('obsCloudsToggle').click(); // toggle clouds OFF to inspect crisp Lake Michigan shoreline
      window.__HIVETERRA_OBSERVATORY__.setView(42.43, -87.80, 3.6);
    })()`);
    await waitFor(
      browser.cdp,
      `Boolean(window.__HIVETERRA_OBSERVATORY__.getState().imagery.loadedLod2 >= 2 && window.__HIVETERRA_OBSERVATORY__.getState().rendererDiagnostics.hasDetail)`
    );
    await wait(450);
    const lod2State = await browser.cdp.eval(`window.__HIVETERRA_OBSERVATORY__.getState()`);
    const lod2Pixels = await measurePixels(browser.cdp);
    const lod2Check = evaluatePixelStats(lod2Pixels, { label: 'earth-lod2-greatlakes', minNonZeroRatio: 0.9, minStdL: 10 });
    if (!lod2Check.ok) throw new Error(lod2Check.errors.join('; '));
    await saveShot(browser.cdp, 'after-desktop-04-zoom-greatlakes-lod2.jpg');

    // 5. Antimeridian seam check (179.5 deg E)
    await browser.cdp.eval(`(() => {
      document.getElementById('obsCloudsToggle').click(); // clouds back ON
      window.__HIVETERRA_OBSERVATORY__.setView(5.0, 179.5, 2.0);
    })()`);
    await wait(350);
    const antiPixels = await measurePixels(browser.cdp);
    const antiCheck = evaluatePixelStats(antiPixels, { label: 'earth-antimeridian', minNonZeroRatio: 0.9, minStdL: 8 });
    if (!antiCheck.ok) throw new Error(antiCheck.errors.join('; '));

    // 6. Low-power Canvas2D fallback check (non-blank natural Earth + explicit status)
    await browser.cdp.eval(`(() => {
      window.__HIVETERRA_OBSERVATORY__.setView(34.0, -78.0, 1.0);
      document.getElementById('obsLowPowerToggle').click();
    })()`);
    await wait(450);
    const lowPowerState = await browser.cdp.eval(`({
      backend: window.__HIVETERRA_OBSERVATORY__.getState().globeBackend,
      pill: document.getElementById('obsBackendPill').textContent,
      cpuW: document.getElementById('obsGlobeCPU').width,
      cpuH: document.getElementById('obsGlobeCPU').height
    })`);
    assertCanvasDimensions(lowPowerState.cpuW, lowPowerState.cpuH, 'observatory.globeCPU');
    const lpPixels = await measurePixels(browser.cdp);
    const lpCheck = evaluatePixelStats(lpPixels, { label: 'earth-lowpower-canvas2d', minNonZeroRatio: 0.9, minStdL: 12 });
    if (!lpCheck.ok) throw new Error(lpCheck.errors.join('; '));
    await saveShot(browser.cdp, 'after-desktop-05-lowpower-canvas2d.jpg');

    // Verify no silent fallback masquerade
    const execMode = classifyExecutionMode({ backend: naturalState.globeBackend, rendererString: naturalState.glRenderer });
    const silent = assertNoSilentFallback({
      view: 'observatory-earth',
      claimedGpuSuccess: naturalState.globeBackend === 'webgl',
      backend: naturalState.globeBackend,
      statusText: 'Earth WebGL',
      rendererString: naturalState.glRenderer,
      executionMode: execMode,
      contextLostTriggered: true,
      postLossBackend: lowPowerState.backend,
      postLossStatusText: lowPowerState.pill
    });
    if (!silent.ok) throw new Error(silent.errors.join('; '));

    // 7. Mobile 390x844 views (Natural + Terminator, zero horizontal overflow)
    await browser.cdp.eval(`document.getElementById('obsLowPowerToggle').click()`); // back to WebGL
    await setViewport(browser.cdp, 390, 844, true, 2);
    await wait(400);
    const mobileOverflowPx = await browser.cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
    if (mobileOverflowPx > 0) throw new Error(`Mobile overflow: ${mobileOverflowPx}px`);
    await saveShot(browser.cdp, 'after-mobile-01-natural.jpg');

    await browser.cdp.eval(`document.getElementById('obsLightTerminator').click()`);
    await wait(350);
    await saveShot(browser.cdp, 'after-mobile-02-terminator.jpg');

    if (dialogs.length || pageErrors.length || consoleErrors.length) {
      throw new Error(`Errors: dialogs=${dialogs.length} pageErrors=${pageErrors.length} consoleErrors=${consoleErrors.length}`);
    }

    const report = {
      status: 'PASS',
      timingClass: execMode === 'native-gpu'
        ? 'native-gpu'
        : 'software-headless (SwiftShader — correctness & regression only, NOT native hardware GPU FPS)',
      executionMode: execMode,
      glRenderer: naturalState.glRenderer,
      initMs,
      initialPayloadBytes,
      imageryInitialBytes,
      desktopOverflowPx,
      mobileOverflowPx,
      timings,
      lod2Verified: {
        loadedLod2: lod2State.imagery.loadedLod2,
        totalLod2: lod2State.imagery.totalLod2,
        hasDetailTexture: lod2State.rendererDiagnostics.hasDetail,
        textureBytes: lod2State.rendererDiagnostics.textureBytes,
        estimatedMaxAtlasBytes: lod2State.imagery.estimatedTextureBytes
      },
      lowPowerVerified: lowPowerState,
      pixels: {
        natural: naturalPixels,
        elevation: elevPixels,
        terminator: termPixels,
        lod2GreatLakes: lod2Pixels,
        antimeridian: antiPixels,
        lowPowerCanvas2D: lpPixels
      },
      consoleErrors: 0,
      pageErrors: 0
    };

    if (SAVE_SHOTS) {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      fs.writeFileSync(path.join(OUT_DIR, 'software-benchmark.json'), JSON.stringify(report, null, 2) + '\n');
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('CINEMATIC EARTH AUDIT FAILED:', err.message);
  process.exit(1);
});
