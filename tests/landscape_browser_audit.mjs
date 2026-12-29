#!/usr/bin/env node
// Real-Chromium visual, shader, fallback, mobile and water-ledger audit for
// HiveTerra Shoreline Observatory (Mission 008). Zero external dependencies:
// uses Node's built-in http, WebSocket and Chrome DevTools Protocol (CDP).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = process.env.AUDIT_OUT_DIR || path.join(REPO_ROOT, 'docs', 'shoreline-audit');
const SAVE_SHOTS = process.env.AUDIT_SAVE_SHOTS === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

function findChromium() {
  const candidates = [
    process.env.CHROMIUM_BIN,
    '/home/mark/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome',
    '/home/mark/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
    '/home/mark/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chromium executable found. Set CHROMIUM_BIN.');
}

function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(REPO_ROOT, urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!filePath.startsWith(REPO_ROOT) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.listeners.get(msg.method);
        if (list) for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error('Page eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }
  close() {
    try { this.ws?.close(); } catch (_) {}
  }
}

async function launchChrome(chromiumBin, extraArgs = []) {
  const userDataDir = fs.mkdtempSync('/tmp/hiveterra-cdp-');
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    `--user-data-dir=${userDataDir}`,
    ...extraArgs,
    'about:blank'
  ];
  const proc = spawn(chromiumBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools:\n' + stderr)), 15000);
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const base = wsUrl.replace(/^ws:\/\//, 'http://').split('/devtools/')[0];
  const listRes = await fetch(`${base}/json/list`);
  const targets = await listRes.json();
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  const client = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Log.enable');

  return {
    client,
    cleanup() {
      client.close();
      try { proc.kill('SIGKILL'); } catch (_) {}
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

async function waitForReady(client, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await client.eval(`Boolean(window.__HIVETERRA_LANDSCAPE__ && Number(document.body.dataset.frames || 0) >= 1)`);
    if (ok) return;
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error('Timed out waiting for Shoreline Observatory to finish initial render');
}

async function sampleCanvasStats(client) {
  return client.eval(`(() => {
    const api = window.__HIVETERRA_LANDSCAPE__;
    api.renderFrame();
    const st = api.getState();
    const src = st.backend === 'webgl2'
      ? document.getElementById('scene')
      : document.getElementById('fallbackCanvas');
    const tmp = document.createElement('canvas');
    tmp.width = 96;
    tmp.height = 54;
    const ctx = tmp.getContext('2d');
    ctx.drawImage(src, 0, 0, tmp.width, tmp.height);
    const data = ctx.getImageData(0, 0, tmp.width, tmp.height).data;
    let sumR = 0, sumG = 0, sumB = 0, sumL = 0, sumL2 = 0, nonZero = 0;
    const n = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r + g + b > 0) nonZero++;
      sumR += r; sumG += g; sumB += b;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sumL += l; sumL2 += l * l;
    }
    const meanL = sumL / n;
    const stdL = Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL));
    return {
      meanR: Number((sumR / n).toFixed(1)),
      meanG: Number((sumG / n).toFixed(1)),
      meanB: Number((sumB / n).toFixed(1)),
      meanL: Number(meanL.toFixed(1)),
      stdL: Number(stdL.toFixed(1)),
      nonZeroRatio: Number((nonZero / n).toFixed(3))
    };
  })()`);
}

async function saveShot(client, fileName, format = 'png', quality = 90) {
  if (!SAVE_SHOTS) return;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await client.eval(`window.__HIVETERRA_LANDSCAPE__?.renderFrame()`);
  await new Promise(r => setTimeout(r, 80));
  const res = await client.send('Page.captureScreenshot', format === 'jpeg' ? { format: 'jpeg', quality } : { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, fileName), Buffer.from(res.data, 'base64'));
}

async function main() {
  const chromiumBin = findChromium();
  const { server, baseUrl } = await startStaticServer();
  const { client, cleanup } = await launchChrome(chromiumBin);

  const consoleErrors = [];
  const pageErrors = [];
  client.on('Runtime.consoleAPICalled', ev => {
    if (ev.type === 'error') {
      consoleErrors.push(ev.args.map(a => a.value || a.description || '').join(' '));
    }
  });
  client.on('Runtime.exceptionThrown', ev => {
    pageErrors.push(ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || 'exception');
  });
  client.on('Log.entryAdded', ev => {
    if (ev.entry?.level === 'error') consoleErrors.push(ev.entry.text);
  });

  try {
    // 1. Desktop WebGL2 audit (1440x900).
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?quality=cinematic&time=1.4` });
    await waitForReady(client);

    const glRenderer = await client.eval(`(() => {
      const c = document.getElementById('scene');
      const gl = c.getContext('webgl2');
      if (!gl) return 'none';
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    })()`);
    const isSoftwareWebGL = /swiftshader|llvmpipe|software/i.test(String(glRenderer));

    const initialState = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
    assert.equal(initialState.backend, 'webgl2', 'Desktop should boot WebGL2 backend');
    assert.equal(initialState.quality, 'cinematic');
    assert(initialState.renderTargets.reflection, 'Cinematic should allocate planar reflection RT');
    assert(initialState.renderTargets.post, 'Cinematic should allocate HDR post RT');

    // Check navigation links exist and return HTTP 200.
    const navHrefs = await client.eval(`Array.from(document.querySelectorAll('header nav a')).map(a => a.getAttribute('href'))`);
    assert(navHrefs.includes('../globe.html'), 'Earth atlas link intact');
    assert(navHrefs.includes('../index.html'), 'Flow map link intact');
    assert(navHrefs.includes('../ocean-lab/'), 'Offshore lab link intact');
    for (const href of navHrefs) {
      const targetUrl = new URL(href, `${baseUrl}/HiveTerra/landscape/`).href;
      const resp = await fetch(targetUrl);
      assert.equal(resp.status, 200, `Nav link ${href} should return 200`);
    }

    // Measure hero Golden Hour Cinematic shot + warm-up frames.
    await client.eval(`for (let i = 0; i < 6; i++) window.__HIVETERRA_LANDSCAPE__.renderFrame();`);
    const goldenStats = await sampleCanvasStats(client);
    assert(goldenStats.stdL > 18, `Hero scene should have strong visual contrast (stdL=${goldenStats.stdL})`);
    assert(goldenStats.nonZeroRatio > 0.99);
    await saveShot(client, '01-hero-golden-cinematic.png');
    await saveShot(client, 'shoreline-preview.jpg', 'jpeg', 88);

    // Coastal preset (Golden Hour Cinematic).
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('coastal', true)`);
    const coastalStats = await sampleCanvasStats(client);
    assert(Math.abs(coastalStats.meanL - goldenStats.meanL) > 1.5 || Math.abs(coastalStats.stdL - goldenStats.stdL) > 1.5, 'Coastal preset must visibly change framing');
    await saveShot(client, '02-coastal-golden-cinematic.png');
    await saveShot(client, 'shoreline-coastal-preview.jpg', 'jpeg', 88);

    // Bluff & no-data survey gap close-up.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('bluff', true)`);
    await saveShot(client, '03-bluff-nodata-gaps.png');

    // Midday clear vs Moonlit Night contrast check.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('overview', true); window.__HIVETERRA_LANDSCAPE__.setLighting('midday');`);
    const middayStats = await sampleCanvasStats(client);
    await saveShot(client, '04-overview-midday.png');

    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setLighting('night');`);
    const nightStats = await sampleCanvasStats(client);
    assert(middayStats.meanL > nightStats.meanL + 15, `Midday (${middayStats.meanL}) must be significantly brighter than Moonlit night (${nightStats.meanL})`);
    await saveShot(client, '05-overview-night.png');

    // Twilight coastal sweep.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('offshore', true); window.__HIVETERRA_LANDSCAPE__.setLighting('twilight');`);
    await saveShot(client, '06-offshore-twilight.png');

    // No-post baseline & Diagnostic modes.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setPreset('overview', true); window.__HIVETERRA_LANDSCAPE__.setLighting('golden'); window.__HIVETERRA_LANDSCAPE__.setDebug('no-post');`);
    const noPostStats = await sampleCanvasStats(client);
    assert(noPostStats.stdL > 18, 'No-post baseline must still read clearly');
    await saveShot(client, '07-no-post-baseline.png');

    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('nodata');`);
    await saveShot(client, '08-diagnostic-nodata.png');

    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('masks');`);
    await saveShot(client, '09-diagnostic-masks.png');
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setDebug('final');`);

    // Lakebed bathymetry reveal + elevated water level check.
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setViewWet(false);`);
    const dryStats = await sampleCanvasStats(client);
    await saveShot(client, '10-lakebed-revealed.png');
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setViewWet(true); window.__HIVETERRA_LANDSCAPE__.setWaterLevel(179.0);`);
    const highWaterState = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
    assert(highWaterState.ledger.wetCells > initialState.ledger.wetCells, '179 m hypothetical level must increase wet cells');
    await saveShot(client, '11-high-water-179m.png');
    await client.eval(`window.__HIVETERRA_LANDSCAPE__.setWaterLevel(176.0);`);

    // Compare water-ledger & measure timings across all four quality tiers.
    const tierReport = {};
    const ledgers = [];
    for (const tier of ['pocket', 'balanced', 'ultra', 'cinematic']) {
      await client.eval(`window.__HIVETERRA_LANDSCAPE__.setQuality('${tier}')`);
      await client.eval(`for (let i = 0; i < 8; i++) window.__HIVETERRA_LANDSCAPE__.renderFrame();`);
      const st = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
      const px = await sampleCanvasStats(client);
      assert(px.stdL > 15, `${tier} tier must render cleanly`);
      ledgers.push(st.ledger);
      tierReport[tier] = {
        pixelRatio: Number(st.pixelRatio.toFixed(2)),
        backing: `${st.backing.width}x${st.backing.height}`,
        avgCpuMs: st.timing.avgCpuMs,
        p95CpuMs: st.timing.p95CpuMs,
        calls: st.renderInfo?.calls,
        triangles: st.renderInfo?.triangles,
        reflectionRT: st.renderTargets.reflection ? `${st.renderTargets.reflection.width}x${st.renderTargets.reflection.height}` : 'none',
        postRT: st.renderTargets.post ? `${st.renderTargets.post.width}x${st.renderTargets.post.height}` : 'none'
      };
    }
    for (let i = 1; i < ledgers.length; i++) {
      assert.deepEqual(ledgers[i], ledgers[0], 'Browser water-ledger must be identical across all 4 quality tiers');
    }

    // 2. Canvas2D Fallback audit.
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?fallback=2d` });
    await waitForReady(client);
    const fbState = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
    assert.equal(fbState.backend, 'canvas2d-fallback');
    const fbStats = await sampleCanvasStats(client);
    assert(fbStats.stdL > 15, `Canvas2D fallback must render visible scene (stdL=${fbStats.stdL})`);
    await saveShot(client, '12-canvas2d-fallback.png');

    // 3. Phone / Mobile viewport audit (390x844).
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await client.send('Page.navigate', { url: `${baseUrl}/HiveTerra/landscape/?time=1.4` });
    await waitForReady(client);
    const mobileState = await client.eval(`window.__HIVETERRA_LANDSCAPE__.getState()`);
    assert.equal(mobileState.quality, 'pocket', 'Phone viewport should auto-select Pocket quality tier');
    const overflow = await client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert(overflow <= 1, `Phone viewport must have no horizontal overflow (got ${overflow}px)`);
    const mobileStats = await sampleCanvasStats(client);
    assert(mobileStats.stdL > 15);
    await saveShot(client, '13-mobile-pocket.png');

    assert.equal(consoleErrors.length, 0, 'Console errors detected:\n' + consoleErrors.join('\n'));
    assert.equal(pageErrors.length, 0, 'Uncaught page errors detected:\n' + pageErrors.join('\n'));

    console.log(JSON.stringify({
      status: 'PASS',
      renderer: glRenderer,
      timingClass: isSoftwareWebGL ? 'software-headless (SwiftShader)' : 'hardware-webgl2',
      metrics: {
        goldenStats,
        coastalStats,
        middayStats,
        nightStats,
        noPostStats,
        dryStats,
        fbStats,
        mobileStats
      },
      tiers: tierReport,
      ledgerInvariantAcrossTiers: true,
      mobileOverflowPx: overflow,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length
    }, null, 2));
  } finally {
    cleanup();
    server.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
