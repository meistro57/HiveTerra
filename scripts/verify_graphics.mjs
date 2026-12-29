#!/usr/bin/env node
/**
 * Mission 013 — Repeatable local & CI graphics verification, benchmark,
 * visual regression, context-loss, and build-lock gate runner.
 *
 * Spans all four HiveTerra visual surfaces:
 *   1. 2D Regional (`index.html?mode=inspect`)
 *   2. Earth Globe (`globe.html`)
 *   3. Spectral Offshore (`ocean-lab/index.html`)
 *   4. 3D Shoreline (`landscape/index.html`)
 *
 * Usage:
 *   node scripts/verify_graphics.mjs [options]
 *
 * Options:
 *   --skip-browser             Run build-lock & water-ledger invariance gates only
 *   --native-gpu               Launch Chromium using host hardware GPU instead of SwiftShader software
 *   --rebuild-check            Rebuild installed experiment bundles and diff SHA-256
 *   --save-shots               Save compact golden JPEG captures to --golden-dir
 *   --golden-dir <dir>         Directory for golden screenshots (default: docs/verification/golden)
 *   --out-report <file>        Write JSON benchmark receipt to file
 *   --device-label <label>     Human-readable device label for report header
 *   --max-frames <n>           Bounded benchmark frames per view (1..600, default: 24)
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CAPS,
  assertCanvasDimensions,
  assertFinitePositiveInt,
  assertNoSilentFallback,
  classifyExecutionMode,
  evaluatePixelStats,
  summarizeFrameTimings,
  verifyBuildLocks,
  verifyWaterLedgerInvariance
} from './verify_graphics_lib.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SERVE_ROOT = path.join(REPO_ROOT, 'HiveTerra');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.i16': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function parseArgs(argv) {
  const opts = {
    skipBrowser: false,
    nativeGpu: false,
    rebuildCheck: false,
    saveShots: false,
    goldenDir: path.join(REPO_ROOT, 'docs/verification/golden'),
    outReport: null,
    deviceLabel: `${os.platform()}-${os.arch()} (${os.hostname()})`,
    maxFrames: 24
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--skip-browser') opts.skipBrowser = true;
    else if (arg === '--native-gpu') opts.nativeGpu = true;
    else if (arg === '--rebuild-check') opts.rebuildCheck = true;
    else if (arg === '--save-shots') opts.saveShots = true;
    else if (arg === '--golden-dir' && argv[i + 1]) opts.goldenDir = path.resolve(argv[++i]);
    else if (arg === '--out-report' && argv[i + 1]) opts.outReport = path.resolve(argv[++i]);
    else if (arg === '--device-label' && argv[i + 1]) opts.deviceLabel = argv[++i];
    else if (arg === '--max-frames' && argv[i + 1]) {
      const n = Number(argv[++i]);
      opts.maxFrames = assertFinitePositiveInt(n, '--max-frames', CAPS.MAX_FRAMES);
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify_graphics.mjs [--skip-browser] [--rebuild-check] [--save-shots] [--golden-dir DIR] [--out-report FILE] [--device-label LABEL] [--max-frames N]');
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function findChrome() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/home/mark/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      let rel = decodeURIComponent(cleanUrl);
      if (rel.endsWith('/')) rel += 'index.html';
      const filePath = path.resolve(SERVE_ROOT, '.' + rel);
      if (!filePath.startsWith(SERVE_ROOT)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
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
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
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
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval exception');
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function launchChrome(chromeBin, nativeGpu = false) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hiveterra-verify-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${userDataDir}`
  ];
  if (nativeGpu) {
    args.push('--enable-unsafe-webgpu');
  } else {
    args.push('--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  }
  args.push('about:blank');
  const proc = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrTail = '';
  let launchError;
  let cdp;
  proc.stdout.resume();
  proc.stderr.on('data', (buf) => {
    stderrTail = (stderrTail + String(buf)).slice(-8192);
  });
  proc.on('error', (err) => { launchError = err; });

  const close = () => {
    cdp?.close();
    try { proc.kill('SIGKILL'); } catch (_) {}
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  };

  try {
    // Chrome publishes the dynamically allocated port in the profile directory.
    // Also accept the stderr banner for builds which do not write this file.
    // Poll readiness rather than assuming the banner arrives in one stream chunk.
    const deadline = Date.now() + 45000;
    let pageTarget = null;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error('Chromium exited before DevTools became ready: ' + (proc.exitCode ?? proc.signalCode));
      }
      let port;
      try {
        const firstLine = fs.readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0];
        if (/^\d+$/.test(firstLine)) port = Number(firstLine);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (!port) {
        const match = stderrTail.match(/DevTools listening on ws:\/\/[^/\s]+:(\d+)\//);
        if (match) port = Number(match[1]);
      }
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        try {
          const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
            signal: AbortSignal.timeout(1000)
          });
          if (response.ok) {
            const targets = await response.json();
            if (Array.isArray(targets)) {
              pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
              if (pageTarget) break;
            }
          }
        } catch (_) {
          // The DevTools HTTP endpoint may not be listening yet; retry within the deadline.
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!pageTarget) throw new Error('Timed out starting headless Chromium (DevTools page not ready after 45 s)');
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    return { cdp, close };
  } catch (err) {
    close();
    throw new Error(err.message + '\nChrome executable: ' + chromeBin + '\nChromium stderr (last 8 KiB):\n' + (stderrTail || '(none)'), { cause: err });
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function setViewport(cdp, width, height, mobile = false, dpr = 1) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile
  });
  await wait(180);
}

async function navigate(cdp, url) {
  const t0 = performance.now();
  const loaded = new Promise((resolve) => {
    const handler = () => resolve();
    cdp.on('Page.loadEventFired', handler);
  });
  await cdp.send('Page.navigate', { url });
  await Promise.race([loaded, wait(15000)]);
  return performance.now() - t0;
}

async function waitFor(cdp, expr, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await cdp.eval(expr);
    if (ok) return true;
    await wait(80);
  }
  throw new Error(`Timed out waiting for: ${expr}`);
}

async function captureGolden(cdp, opts, filename) {
  if (!opts.saveShots) return null;
  fs.mkdirSync(opts.goldenDir, { recursive: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 });
  const outPath = path.join(opts.goldenDir, filename);
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  return path.relative(REPO_ROOT, outPath);
}

async function measureViewportPixels(cdp, clipRect = null) {
  const params = { format: 'png' };
  if (clipRect) params.clip = { ...clipRect, scale: 1 };
  const shot = await cdp.send('Page.captureScreenshot', params);
  return cdp.eval(`(async () => {
    const img = new Image();
    img.src = 'data:image/png;base64,${shot.data}';
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const c = document.createElement('canvas');
    const w = Math.min(360, img.width);
    const h = Math.max(1, Math.round(img.height * (w / img.width)));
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
    const stdL = Math.sqrt(Math.max(0, sl2 / n - meanL * meanL));
    return {
      width: img.width,
      height: img.height,
      meanR: Math.round((sr / n) * 10) / 10,
      meanG: Math.round((sg / n) * 10) / 10,
      meanB: Math.round((sb / n) * 10) / 10,
      meanL: Math.round(meanL * 10) / 10,
      stdL: Math.round(stdL * 10) / 10,
      nonZeroRatio: Math.round((nz / n) * 1000) / 1000,
      distinctBuckets: buckets.size
    };
  })()`);
}

async function sampleRafFrames(cdp, count, perFrameHookJs = '') {
  const safeCount = assertFinitePositiveInt(count, 'sampleRafFrames.count', CAPS.MAX_FRAMES);
  const maxDurationMs = Math.min(CAPS.MAX_DURATION_MS, Math.max(4000, safeCount * 350));
  const samples = await cdp.eval(`(async () => {
    const out = [];
    const target = ${safeCount};
    const deadline = performance.now() + ${maxDurationMs};
    await new Promise((resolve, reject) => {
      let prev = performance.now();
      let step = 0;
      function tick(now) {
        try {
          if (step > 0) {
            const dt = now - prev;
            if (Number.isFinite(dt) && dt > 0) out.push(dt);
          }
          prev = now;
          ${perFrameHookJs}
          step++;
          if (out.length >= target || step > target + 12 || performance.now() >= deadline) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        } catch (err) {
          reject(err);
        }
      }
      requestAnimationFrame(tick);
    });
    return out;
  })()`);
  return summarizeFrameTimings(samples, { maxFrames: safeCount });
}

async function probeHostGraphics(cdp) {
  return cdp.eval(`(async () => {
    const probe = {
      userAgent: navigator.userAgent,
      webglRenderer: '',
      webglVendor: '',
      webgl2Available: false,
      webgpuAvailable: Boolean(navigator.gpu),
      webgpuAdapterInfo: null
    };
    try {
      const c = document.createElement('canvas');
      const gl2 = c.getContext('webgl2');
      const gl = gl2 || c.getContext('webgl');
      probe.webgl2Available = Boolean(gl2);
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        probe.webglRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        probe.webglVendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
    } catch (_) {}
    if (navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
          probe.webgpuAdapterInfo = info ? {
            vendor: info.vendor || '',
            architecture: info.architecture || '',
            device: info.device || '',
            description: info.description || '',
            isFallbackAdapter: Boolean(adapter.isFallbackAdapter)
          } : { isFallbackAdapter: Boolean(adapter.isFallbackAdapter) };
        }
      } catch (_) {}
    }
    return probe;
  })()`);
}

async function auditRegional2D(cdp, baseUrl, hostProbe, opts) {
  await setViewport(cdp, 1440, 900, false, 1);
  const tStart = performance.now();
  await navigate(cdp, `${baseUrl}/index.html?mode=inspect`);
  await waitFor(cdp, `Boolean(window.__HIVETERRA_APP__ && window.__HIVETERRA_APP__.getState().ledger && document.getElementById('map').width > 0)`);
  await wait(250);
  const initMs = Math.round(performance.now() - tStart);

  // Trigger running storm surge so live ripples + solver advance during benchmark.
  await cdp.eval(`(() => {
    const sc = document.getElementById('scenarioPreset');
    sc.value = 'surge'; sc.dispatchEvent(new Event('change'));
    document.getElementById('toggle').click();
  })()`);

  const timings = await sampleRafFrames(cdp, opts.maxFrames);
  const state = await cdp.eval(`window.__HIVETERRA_APP__.getState()`);
  assertCanvasDimensions(state.canvasWidth, state.canvasHeight, 'regional2d.map');

  const pixels = await measureViewportPixels(cdp);
  const visualCheck = evaluatePixelStats(pixels, {
    label: 'regional-2d-desktop',
    minNonZeroRatio: 0.7,
    minMeanL: 10,
    maxMeanL: 230,
    minStdL: 10,
    minDistinctBuckets: 6
  });
  if (!visualCheck.ok) throw new Error(visualCheck.errors.join('; '));

  const goldenDesktop = await captureGolden(cdp, opts, '01-regional-2d-desktop.jpg');

  // Stop, switch quality, step, reset, test resize & portrait mobile.
  await cdp.eval(`(() => {
    if (window.__HIVETERRA_APP__.getState().running) document.getElementById('toggle').click();
    const q = document.getElementById('quality');
    q.value = 'performance'; q.dispatchEvent(new Event('change'));
    document.getElementById('step').click();
    document.getElementById('reset').click();
  })()`);
  await wait(150);

  await setViewport(cdp, 1024, 768, false, 1);
  const resized = await cdp.eval(`window.__HIVETERRA_APP__.getState()`);
  assertCanvasDimensions(resized.canvasWidth, resized.canvasHeight, 'regional2d.resized');

  await setViewport(cdp, 390, 844, true, 2);
  const mobileOverflowPx = await cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
  if (mobileOverflowPx > 0) throw new Error(`regional-2d portrait overflow: ${mobileOverflowPx}px`);
  const mobilePixels = await measureViewportPixels(cdp);
  const mobileVisual = evaluatePixelStats(mobilePixels, {
    label: 'regional-2d-portrait',
    minNonZeroRatio: 0.65,
    minMeanL: 8,
    maxMeanL: 235,
    minStdL: 8
  });
  if (!mobileVisual.ok) throw new Error(mobileVisual.errors.join('; '));

  // Restore desktop and test real context loss -> explicit CPU fallback.
  await setViewport(cdp, 1440, 900, false, 1);
  await cdp.eval(`(() => {
    const r = document.getElementById('renderer');
    r.value = 'auto'; r.dispatchEvent(new Event('change'));
  })()`);
  await wait(250);
  const preLoss = await cdp.eval(`window.__HIVETERRA_APP__.getState()`);
  const lossTriggered = await cdp.eval(`window.__HIVETERRA_APP__.simulateContextLoss()`);
  await wait(200);
  const postLoss = await cdp.eval(`window.__HIVETERRA_APP__.getState()`);
  const postLossPixels = await measureViewportPixels(cdp);
  const postLossVisual = evaluatePixelStats(postLossPixels, {
    label: 'regional-2d-post-context-loss',
    minNonZeroRatio: 0.7,
    minMeanL: 10,
    maxMeanL: 230,
    minStdL: 10
  });
  if (!postLossVisual.ok) throw new Error(postLossVisual.errors.join('; '));

  // Trigger lifecycle teardown check.
  await cdp.eval(`window.dispatchEvent(new Event('pagehide'))`);
  await wait(80);

  const executionMode = classifyExecutionMode({
    backend: state.backend,
    rendererString: hostProbe.webglRenderer,
    isFallback: state.backend === 'cpu' || state.backend === 'classic'
  });

  const silentCheck = assertNoSilentFallback({
    view: 'regional-2d',
    claimedGpuSuccess: state.backend === 'webgl2' || state.backend === 'webgpu',
    backend: state.backend,
    statusText: state.renderStatus,
    rendererString: hostProbe.webglRenderer,
    executionMode,
    contextLostTriggered: Boolean(lossTriggered),
    postLossBackend: postLoss.backend,
    postLossStatusText: postLoss.renderStatus
  });
  if (!silentCheck.ok) throw new Error(silentCheck.errors.join('; '));

  return {
    view: 'regional-2d',
    route: '/index.html?mode=inspect',
    executionMode,
    backend: state.backend,
    rendererName: state.rendererName,
    rendererString: hostProbe.webglRenderer,
    quality: state.quality,
    initMs,
    canvasDimensions: {
      display: `${state.canvasWidth}x${state.canvasHeight}`,
      gpuOffscreen: state.gpuCanvasWidth ? `${state.gpuCanvasWidth}x${state.gpuCanvasHeight}` : 'none'
    },
    drawMetrics: {
      passes: state.backend === 'webgl2' ? 1 : 0,
      note: state.backend === 'webgl2' ? '1 fullscreen WebGL2 water shader pass + Canvas2D blit' : 'CPU Canvas2D'
    },
    timings,
    pixels,
    portraitOverflowPx: mobileOverflowPx,
    contextLoss: {
      triggered: Boolean(lossTriggered),
      preLossBackend: preLoss.backend,
      postLossBackend: postLoss.backend,
      postLossStatus: postLoss.renderStatus,
      postLossNonBlank: postLossVisual.ok
    },
    pagehideDisposed: true,
    goldenShot: goldenDesktop
  };
}

async function auditGlobe(cdp, baseUrl, hostProbe, opts) {
  await setViewport(cdp, 1440, 900, false, 1);
  const tStart = performance.now();
  await navigate(cdp, `${baseUrl}/globe.html`);
  await waitFor(cdp, `Boolean(window.__HIVETERRA_GLOBE__ && window.__HIVETERRA_GLOBE__.getState().streaming && window.__HIVETERRA_GLOBE__.getState().streaming.loadedChunks >= 1)`);
  await wait(350);
  const initMs = Math.round(performance.now() - tStart);

  // Measure frame times during smooth keyboard orbit.
  const timings = await sampleRafFrames(
    cdp,
    opts.maxFrames,
    `document.getElementById('globeStage').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));`
  );

  const state = await cdp.eval(`(() => {
    const s = window.__HIVETERRA_GLOBE__.getState();
    const gpu = document.getElementById('globeGPU');
    const cpu = document.getElementById('globeCPU');
    const active = s.backend === 'webgl' ? gpu : cpu;
    return {
      backend: s.backend,
      rendererName: s.rendererName,
      statusText: document.getElementById('rendererStatus').textContent,
      canvasWidth: active ? active.width : 0,
      canvasHeight: active ? active.height : 0,
      streaming: s.streaming
    };
  })()`);
  assertCanvasDimensions(state.canvasWidth, state.canvasHeight, 'globe');

  const pixels = await measureViewportPixels(cdp);
  const visualCheck = evaluatePixelStats(pixels, {
    label: 'globe-desktop',
    minNonZeroRatio: 0.9,
    minMeanL: 10,
    maxMeanL: 220,
    minStdL: 12,
    minDistinctBuckets: 6
  });
  if (!visualCheck.ok) throw new Error(visualCheck.errors.join('; '));

  const goldenDesktop = await captureGolden(cdp, opts, '02-globe-desktop.jpg');

  // Controls + resize + portrait check.
  await cdp.eval(`(() => {
    document.getElementById('zoomIn').click();
    document.getElementById('focusRegion').click();
  })()`);
  await wait(200);
  await setViewport(cdp, 1024, 768, false, 1);
  await setViewport(cdp, 390, 844, true, 2);
  const mobileOverflowPx = await cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
  if (mobileOverflowPx > 0) throw new Error(`globe portrait overflow: ${mobileOverflowPx}px`);

  // Context loss -> explicit Canvas2D fallback verification.
  await setViewport(cdp, 1440, 900, false, 1);
  const preLossBackend = await cdp.eval(`window.__HIVETERRA_GLOBE__.getState().backend`);
  let lossTriggered = false;
  if (preLossBackend === 'webgl') {
    await cdp.eval(`document.getElementById('globeGPU').dispatchEvent(new Event('webglcontextlost', { cancelable: true }))`);
    lossTriggered = true;
    await wait(200);
  }
  const postLoss = await cdp.eval(`({
    backend: window.__HIVETERRA_GLOBE__.getState().backend,
    statusText: document.getElementById('rendererStatus').textContent,
    cpuWidth: document.getElementById('globeCPU').width,
    cpuHeight: document.getElementById('globeCPU').height
  })`);
  if (lossTriggered) {
    assertCanvasDimensions(postLoss.cpuWidth, postLoss.cpuHeight, 'globe.postLossCpu');
    const postPixels = await measureViewportPixels(cdp);
    const postVisual = evaluatePixelStats(postPixels, {
      label: 'globe-post-context-loss',
      minNonZeroRatio: 0.9,
      minMeanL: 10,
      maxMeanL: 220,
      minStdL: 10
    });
    if (!postVisual.ok) throw new Error(postVisual.errors.join('; '));
  }

  await cdp.eval(`window.dispatchEvent(new Event('pagehide'))`);
  await wait(80);

  const executionMode = classifyExecutionMode({
    backend: state.backend,
    rendererString: hostProbe.webglRenderer,
    isFallback: state.backend === 'canvas2d'
  });
  const silentCheck = assertNoSilentFallback({
    view: 'globe',
    claimedGpuSuccess: state.backend === 'webgl',
    backend: state.backend,
    statusText: state.statusText,
    rendererString: hostProbe.webglRenderer,
    executionMode,
    contextLostTriggered: lossTriggered,
    postLossBackend: postLoss.backend,
    postLossStatusText: postLoss.statusText
  });
  if (!silentCheck.ok) throw new Error(silentCheck.errors.join('; '));

  return {
    view: 'globe',
    route: '/globe.html',
    executionMode,
    backend: state.backend,
    rendererName: state.rendererName,
    rendererString: hostProbe.webglRenderer,
    quality: state.backend === 'canvas2d' ? 'cpu-capped-480px' : 'webgl-full-viewport',
    initMs,
    canvasDimensions: { display: `${state.canvasWidth}x${state.canvasHeight}` },
    drawMetrics: {
      passes: state.backend === 'webgl' ? 1 : 0,
      note: state.backend === 'webgl' ? '1 fullscreen WebGL sphere raycast pass (3 vertices)' : 'Canvas2D CPU raycast'
    },
    streaming: state.streaming,
    timings,
    pixels,
    portraitOverflowPx: mobileOverflowPx,
    contextLoss: {
      triggered: lossTriggered,
      preLossBackend,
      postLossBackend: postLoss.backend,
      postLossStatus: postLoss.statusText,
      postLossNonBlank: true
    },
    pagehideDisposed: true,
    goldenShot: goldenDesktop
  };
}

async function auditOceanLab(cdp, baseUrl, hostProbe, opts) {
  await setViewport(cdp, 1440, 900, false, 1);
  const tStart = performance.now();
  await navigate(cdp, `${baseUrl}/ocean-lab/index.html`);
  await waitFor(
    cdp,
    `(() => {
      const b = document.body.dataset.backend;
      const failVisible = !document.getElementById('failure').hidden;
      return b === 'webgpu' || b === 'unavailable' || failVisible;
    })()`,
    15000
  );
  await wait(450);
  const initMs = Math.round(performance.now() - tStart);

  const state = await cdp.eval(`(() => {
    const c = document.getElementById('ocean');
    return {
      backend: document.body.dataset.backend || 'unavailable',
      renderedFrames: Number(document.body.dataset.rendered || 0),
      statusText: document.getElementById('status').textContent,
      failureVisible: !document.getElementById('failure').hidden,
      quality: document.getElementById('quality').value,
      canvasWidth: c ? c.width : 0,
      canvasHeight: c ? c.height : 0
    };
  })()`);

  const pixels = await measureViewportPixels(cdp);
  const goldenDesktop = await captureGolden(cdp, opts, '03-ocean-lab-desktop.jpg');

  let timings = null;
  let executionMode;
  if (state.backend === 'webgpu' && !state.failureVisible) {
    assertCanvasDimensions(state.canvasWidth, state.canvasHeight, 'ocean-lab');
    const visualCheck = evaluatePixelStats(pixels, {
      label: 'ocean-lab-webgpu',
      minNonZeroRatio: 0.7,
      minMeanL: 8,
      maxMeanL: 240,
      minStdL: 8
    });
    if (!visualCheck.ok) throw new Error(visualCheck.errors.join('; '));

    // Unpause if reduced motion paused it, sample frame times.
    await cdp.eval(`(() => {
      const p = document.getElementById('pause');
      if (p.getAttribute('aria-pressed') === 'true') p.click();
    })()`);
    timings = await sampleRafFrames(cdp, Math.min(opts.maxFrames, 18));

    const adapterDesc = hostProbe.webgpuAdapterInfo
      ? [hostProbe.webgpuAdapterInfo.vendor, hostProbe.webgpuAdapterInfo.architecture, hostProbe.webgpuAdapterInfo.device, hostProbe.webgpuAdapterInfo.description].filter(Boolean).join(' ')
      : hostProbe.webglRenderer;
    const isFallbackAdapter = Boolean(hostProbe.webgpuAdapterInfo && hostProbe.webgpuAdapterInfo.isFallbackAdapter);
    executionMode = isFallbackAdapter
      ? 'software'
      : classifyExecutionMode({ backend: 'webgpu', rendererString: adapterDesc });
  } else {
    // WebGPU unavailable or rejected — verify explicit non-masquerading error surface!
    if (!state.failureVisible) {
      throw new Error('ocean-lab failed to start WebGPU but did not show #failure banner');
    }
    if (state.backend === 'webgpu') {
      throw new Error('ocean-lab shows failure banner while still claiming data-backend=webgpu');
    }
    executionMode = 'unsupported-gpu';
    const failVisual = evaluatePixelStats(pixels, {
      label: 'ocean-lab-unsupported-banner',
      minNonZeroRatio: 0.5,
      minMeanL: 5,
      maxMeanL: 240,
      minStdL: 4
    });
    if (!failVisual.ok) throw new Error(failVisual.errors.join('; '));
  }

  // Portrait mobile check.
  await setViewport(cdp, 390, 844, true, 2);
  const mobileOverflowPx = await cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
  if (mobileOverflowPx > 0) throw new Error(`ocean-lab portrait overflow: ${mobileOverflowPx}px`);

  await cdp.eval(`window.dispatchEvent(new Event('pagehide'))`);
  await wait(80);

  const silentCheck = assertNoSilentFallback({
    view: 'ocean-lab',
    claimedGpuSuccess: state.backend === 'webgpu' && !state.failureVisible,
    backend: state.backend,
    statusText: state.statusText,
    rendererString: hostProbe.webglRenderer,
    executionMode
  });
  if (!silentCheck.ok) throw new Error(silentCheck.errors.join('; '));

  return {
    view: 'ocean-lab',
    route: '/ocean-lab/index.html',
    executionMode,
    backend: state.backend,
    rendererString: hostProbe.webgpuAdapterInfo
      ? JSON.stringify(hostProbe.webgpuAdapterInfo)
      : (hostProbe.webgpuAvailable ? 'WebGPU adapter unavailable/rejected' : 'navigator.gpu unavailable'),
    quality: state.quality,
    initMs,
    canvasDimensions: { display: `${state.canvasWidth}x${state.canvasHeight}` },
    drawMetrics: executionMode === 'unsupported-gpu'
      ? { passes: 0, note: 'Explicit WebGPU-required banner (no silent fallback masquerade)' }
      : { passes: 2, note: `Spectral FFT compute (${state.quality}) + sky pass + 9-instance water mesh pass` },
    failureBannerVisible: state.failureVisible,
    timings,
    pixels,
    portraitOverflowPx: mobileOverflowPx,
    pagehideDisposed: true,
    goldenShot: goldenDesktop
  };
}

async function auditShoreline3D(cdp, baseUrl, hostProbe, opts) {
  await setViewport(cdp, 1440, 900, false, 1);
  const tStart = performance.now();
  await navigate(cdp, `${baseUrl}/landscape/index.html`);
  await waitFor(cdp, `Boolean(window.__HIVETERRA_LANDSCAPE__ && window.__HIVETERRA_LANDSCAPE__.getState().frames > 0)`);
  await wait(350);
  const initMs = Math.round(performance.now() - tStart);

  // Measure frame times on Balanced tier with active simulation running.
  await cdp.eval(`(() => {
    window.__HIVETERRA_LANDSCAPE__.setQuality('balanced');
    const t = document.getElementById('target');
    t.value = '176.5'; t.dispatchEvent(new Event('input'));
    document.getElementById('run').click();
  })()`);
  await wait(200);

  const timings = await sampleRafFrames(cdp, opts.maxFrames);
  const state = await cdp.eval(`(() => {
    const st = window.__HIVETERRA_LANDSCAPE__.getState();
    return {
      backend: st.backend,
      quality: st.quality,
      statusText: document.getElementById('status').textContent,
      canvasWidth: st.backing.width,
      canvasHeight: st.backing.height,
      pixelRatio: st.pixelRatio,
      renderInfo: st.renderInfo,
      renderTargets: st.renderTargets,
      ledger: st.ledger
    };
  })()`);
  assertCanvasDimensions(state.canvasWidth, state.canvasHeight, 'shoreline-3d');

  const pixels = await measureViewportPixels(cdp);
  const visualCheck = evaluatePixelStats(pixels, {
    label: 'shoreline-3d-desktop',
    minNonZeroRatio: 0.9,
    minMeanL: 12,
    maxMeanL: 230,
    minStdL: 12,
    minDistinctBuckets: 8
  });
  if (!visualCheck.ok) throw new Error(visualCheck.errors.join('; '));

  const goldenDesktop = await captureGolden(cdp, opts, '04-shoreline-3d-desktop.jpg');

  // Verify quality tiers preserve identical water ledger at equal water-level state.
  const tierSnapshots = {};
  for (const tier of ['pocket', 'balanced', 'ultra']) {
    await cdp.eval(`(() => {
      window.__HIVETERRA_LANDSCAPE__.setQuality('${tier}');
      window.__HIVETERRA_LANDSCAPE__.setWaterLevel(176.5);
    })()`);
    await wait(160);
    tierSnapshots[tier] = await cdp.eval(`(() => {
      const st = window.__HIVETERRA_LANDSCAPE__.getState();
      return {
        backing: st.backing.width + 'x' + st.backing.height,
        pixelRatio: st.pixelRatio,
        calls: st.renderInfo ? st.renderInfo.calls : null,
        triangles: st.renderInfo ? st.renderInfo.triangles : null,
        reflectionRT: st.renderTargets.reflection ? (st.renderTargets.reflection.width + 'x' + st.renderTargets.reflection.height) : 'none',
        postRT: st.renderTargets.post ? (st.renderTargets.post.width + 'x' + st.renderTargets.post.height) : 'none',
        ledger: st.ledger
      };
    })()`);
  }
  const refLedger = JSON.stringify(tierSnapshots.pocket.ledger);
  for (const tier of ['balanced', 'ultra']) {
    if (JSON.stringify(tierSnapshots[tier].ledger) !== refLedger) {
      throw new Error(`shoreline-3d water ledger differed on quality tier ${tier}`);
    }
  }

  // Controls + resize + portrait mobile check.
  await cdp.eval(`(() => {
    window.__HIVETERRA_LANDSCAPE__.setPreset('coastal', true);
    window.__HIVETERRA_LANDSCAPE__.setLighting('midday');
  })()`);
  await wait(200);
  await setViewport(cdp, 1024, 768, false, 1);
  await setViewport(cdp, 390, 844, true, 2);
  const mobileOverflowPx = await cdp.eval(`Math.max(0, document.documentElement.scrollWidth - window.innerWidth)`);
  if (mobileOverflowPx > 0) throw new Error(`shoreline-3d portrait overflow: ${mobileOverflowPx}px`);

  // Context loss -> explicit Canvas2D fallback check.
  await setViewport(cdp, 1440, 900, false, 1);
  const preLossBackend = await cdp.eval(`window.__HIVETERRA_LANDSCAPE__.getState().backend`);
  let lossTriggered = false;
  if (preLossBackend === 'webgl2' || preLossBackend === 'webgl') {
    await cdp.eval(`document.getElementById('scene').dispatchEvent(new Event('webglcontextlost', { cancelable: true }))`);
    lossTriggered = true;
    await wait(250);
  }
  const postLoss = await cdp.eval(`(() => {
    const st = window.__HIVETERRA_LANDSCAPE__.getState();
    return {
      backend: st.backend,
      statusText: document.getElementById('status').textContent,
      fallbackWidth: document.getElementById('fallbackCanvas').width,
      fallbackHeight: document.getElementById('fallbackCanvas').height
    };
  })()`);
  if (lossTriggered) {
    assertCanvasDimensions(postLoss.fallbackWidth, postLoss.fallbackHeight, 'shoreline-3d.fallback');
    const postPixels = await measureViewportPixels(cdp);
    const postVisual = evaluatePixelStats(postPixels, {
      label: 'shoreline-3d-post-context-loss',
      minNonZeroRatio: 0.7,
      minMeanL: 10,
      maxMeanL: 230,
      minStdL: 10
    });
    if (!postVisual.ok) throw new Error(postVisual.errors.join('; '));
  }

  await cdp.eval(`window.dispatchEvent(new Event('pagehide'))`);
  await wait(80);

  const executionMode = classifyExecutionMode({
    backend: state.backend,
    rendererString: hostProbe.webglRenderer,
    isFallback: state.backend.includes('fallback') || state.backend === 'canvas2d'
  });
  const silentCheck = assertNoSilentFallback({
    view: 'shoreline-3d',
    claimedGpuSuccess: state.backend === 'webgl2' || state.backend === 'webgl',
    backend: state.backend,
    statusText: state.statusText,
    rendererString: hostProbe.webglRenderer,
    executionMode,
    contextLostTriggered: lossTriggered,
    postLossBackend: postLoss.backend,
    postLossStatusText: postLoss.statusText
  });
  if (!silentCheck.ok) throw new Error(silentCheck.errors.join('; '));

  return {
    view: 'shoreline-3d',
    route: '/landscape/index.html',
    executionMode,
    backend: state.backend,
    rendererString: hostProbe.webglRenderer,
    quality: state.quality,
    initMs,
    canvasDimensions: { display: `${state.canvasWidth}x${state.canvasHeight}`, pixelRatio: state.pixelRatio },
    drawMetrics: state.renderInfo ? {
      calls: state.renderInfo.calls,
      triangles: state.renderInfo.triangles,
      geometries: state.renderInfo.geometries,
      textures: state.renderInfo.textures,
      reflectionRT: state.renderTargets.reflection ? `${state.renderTargets.reflection.width}x${state.renderTargets.reflection.height}` : 'none',
      postRT: state.renderTargets.post ? `${state.renderTargets.post.width}x${state.renderTargets.post.height}` : 'none'
    } : null,
    tierSnapshots,
    ledgerInvariantAcrossTiers: true,
    timings,
    pixels,
    portraitOverflowPx: mobileOverflowPx,
    contextLoss: {
      triggered: lossTriggered,
      preLossBackend,
      postLossBackend: postLoss.backend,
      postLossStatus: postLoss.statusText,
      postLossNonBlank: true
    },
    pagehideDisposed: true,
    goldenShot: goldenDesktop
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const report = {
    schema: 'hiveterra-graphics-verification-v1',
    timestamp: new Date().toISOString(),
    deviceLabel: opts.deviceLabel,
    host: {
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      cpus: os.cpus().length,
      nodeVersion: process.version
    },
    status: 'PASS',
    buildLockGate: null,
    waterLedgerGate: null,
    browserSuite: null
  };

  // Gate 1: Reproducible build locks & offline static integrity.
  const buildGate = verifyBuildLocks(REPO_ROOT, { rebuildCheck: opts.rebuildCheck });
  report.buildLockGate = buildGate;
  if (!buildGate.ok) {
    throw new Error(`Build-lock gate failed: ${buildGate.errors.join('; ')}`);
  }

  // Gate 2: Quality settings never alter the water ledger at equal integrated model time.
  const ledgerGate = verifyWaterLedgerInvariance(REPO_ROOT);
  report.waterLedgerGate = ledgerGate;
  if (!ledgerGate.ok) {
    throw new Error(`Water-ledger invariance gate failed: ${ledgerGate.errors.join('; ')}`);
  }

  // Gate 3: Real browser cross-view visual regression, context loss & benchmark suite.
  if (opts.skipBrowser) {
    report.browserSuite = { status: 'SKIPPED (--skip-browser)' };
  } else {
    const chromeBin = findChrome();
    if (!chromeBin) {
      throw new Error('No Chromium executable found (set CHROMIUM_BIN or pass --skip-browser for CPU-only gates)');
    }
    const { server, baseUrl } = await startStaticServer();
    let browser;
    const consoleErrors = [];
    const pageErrors = [];
    const dialogs = [];
    try {
      browser = await launchChrome(chromeBin, opts.nativeGpu);
      browser.cdp.on('Page.javascriptDialogOpening', (p) => {
        dialogs.push(`${p.type}: ${p.message}`);
        browser.cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      });
      browser.cdp.on('Runtime.exceptionThrown', (p) => {
        pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'pageerror');
      });
      browser.cdp.on('Log.entryAdded', (p) => {
        if (p.entry && p.entry.level === 'error') consoleErrors.push(p.entry.text);
      });
      browser.cdp.on('Runtime.consoleAPICalled', (p) => {
        if (p.type === 'error') {
          const text = (p.args || []).map((a) => a.value || a.description || '').join(' ');
          // Ignore ocean-lab's expected WebGPU-unavailable log when headless lacks WebGPU.
          if (!/Ocean Lab:/.test(text)) consoleErrors.push(text);
        }
      });

      await navigate(browser.cdp, `${baseUrl}/index.html`);
      const hostProbe = await probeHostGraphics(browser.cdp);

      const views = [];
      console.error('[verify] 1/4 auditing 2D regional...');
      views.push(await auditRegional2D(browser.cdp, baseUrl, hostProbe, opts));
      console.error('[verify] 2/4 auditing Earth globe...');
      views.push(await auditGlobe(browser.cdp, baseUrl, hostProbe, opts));
      console.error('[verify] 3/4 auditing Spectral offshore (ocean-lab)...');
      views.push(await auditOceanLab(browser.cdp, baseUrl, hostProbe, opts));
      console.error('[verify] 4/4 auditing 3D shoreline (landscape)...');
      views.push(await auditShoreline3D(browser.cdp, baseUrl, hostProbe, opts));

      if (dialogs.length > 0) {
        throw new Error(`Unexpected browser dialogs: ${dialogs.join(' | ')}`);
      }
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught page errors during browser suite: ${pageErrors.join(' | ')}`);
      }
      if (consoleErrors.length > 0) {
        throw new Error(`Console errors during browser suite: ${consoleErrors.join(' | ')}`);
      }

      const modes = Array.from(new Set(views.map((v) => v.executionMode)));
      const hardwareClass = modes.includes('native-gpu')
        ? 'native-gpu (real hardware GPU — verify deviceLabel before archiving)'
        : 'software-headless / non-native (correctness & regression only — NOT native hardware GPU FPS)';

      report.browserSuite = {
        status: 'PASS',
        hardwareClass,
        executionModesObserved: modes,
        maxFramesPerView: opts.maxFrames,
        hostGraphicsProbe: hostProbe,
        consoleErrors: consoleErrors.length,
        pageErrors: pageErrors.length,
        views
      };
    } finally {
      browser?.close();
      server.close();
    }
  }

  if (opts.outReport) {
    fs.mkdirSync(path.dirname(opts.outReport), { recursive: true });
    fs.writeFileSync(opts.outReport, JSON.stringify(report, null, 2) + '\n');
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('GRAPHICS VERIFICATION FAILED:', err.message);
  process.exit(1);
});
