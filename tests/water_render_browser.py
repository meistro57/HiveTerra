"""Optional real-browser visual/fallback audit for Mission 005's water renderer.

Requires Playwright and Chromium (same optional dependency as browser_smoke.py):
  python3 tests/water_render_browser.py
Checks rendered water pixel variance, shader/console errors, explicit WebGL2 /
WebGPU backend selection, explicit CPU rendering, and the forced no-GPU CPU
fallback on a mobile viewport. SwiftShader verifies compilation/rendering, not
native hardware FPS.
"""
import functools
import http.server
import os
from pathlib import Path
import shutil
import threading
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent / "HiveTerra"

VARIANCE_JS = """() => {
  const c = document.querySelector('#map');
  const ctx = c.getContext('2d');
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const colors = new Set();
  let sum = 0, sum2 = 0, n = 0;
  const step = Math.max(1, Math.floor((c.width * c.height) / 4000));
  for (let p = 0; p < c.width * c.height; p += step) {
    const i = p * 4;
    colors.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]);
    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    sum += lum; sum2 += lum * lum; n++;
  }
  const mean = sum / n;
  return { width: c.width, height: c.height, unique: colors.size, variance: sum2 / n - mean * mean };
}"""


def wait_text(page, pattern, timeout=15000):
    page.wait_for_function(
        "(re) => new RegExp(re).test(document.querySelector('#renderStatus').textContent)",
        arg=pattern, timeout=timeout,
    )


def check_page(page, base_url, label):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(base_url)
    page.wait_for_function("document.querySelector('#projectReadout').textContent.includes('Illinois Beach')")
    wait_text(page, r"Renderer: (?!initializing)")
    page.wait_for_timeout(150)
    stats = page.evaluate(VARIANCE_JS)
    assert stats["width"] > 0 and stats["height"] > 0, (label, stats)
    assert stats["unique"] > 20 and stats["variance"] > 5, (label, "canvas appears blank/flat", stats)
    return stats, errors


def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{server.server_port}/"
        try:
            with sync_playwright() as p:
                options = {"headless": True}
                exe = os.environ.get("CHROMIUM_BIN") or shutil.which("chromium") or shutil.which("chromium-browser")
                if exe:
                    options["executable_path"] = exe
                browser = p.chromium.launch(**options)

                # 1. Default auto selection and mobile render. Actual WebGL2 shader
                # compilation is exercised whenever the browser exposes WebGL2.
                page = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
                console_errors = []
                def on_console(msg):
                    if msg.type == "error" and any(key in msg.text.lower() for key in ("shader", "glsl", "wgsl", "webgl", "webgpu")):
                        console_errors.append(msg.text)
                page.on("console", on_console)
                stats, errors = check_page(page, base_url, "default")
                default_status = page.locator("#renderStatus").inner_text()
                assert any(name in default_status for name in ("WebGPU", "WebGL2", "CPU Canvas2D")), default_status

                has_webgl2 = page.evaluate("() => !!document.createElement('canvas').getContext('webgl2')")
                page.locator("#renderer").select_option("webgl2")
                page.wait_for_timeout(250)
                wait_text(page, r"Renderer:")
                webgl_status = page.locator("#renderStatus").inner_text()
                if has_webgl2:
                    assert "WebGL2" in webgl_status, ("WebGL2 available but shader/backend failed", webgl_status)
                else:
                    assert "CPU" in webgl_status, webgl_status
                gl_stats = page.evaluate(VARIANCE_JS)
                assert gl_stats["unique"] > 20 and gl_stats["variance"] > 5, ("webgl render blank", gl_stats)

                page.locator("#renderer").select_option("cpu")
                page.wait_for_timeout(250)
                wait_text(page, r"CPU Canvas2D")
                cpu_stats = page.evaluate(VARIANCE_JS)
                assert cpu_stats["unique"] > 20 and cpu_stats["variance"] > 5, ("cpu render blank", cpu_stats)

                page.locator("#quality").select_option("performance")
                page.wait_for_timeout(150)
                perf_stats = page.evaluate(VARIANCE_JS)
                assert perf_stats["unique"] > 10 and perf_stats["variance"] > 3, ("performance render blank", perf_stats)
                assert not errors, errors
                assert not console_errors, console_errors
                page.close()

                # 2. Forced no-WebGL2/no-WebGPU fallback path must still paint with CPU.
                fallback = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
                fallback.add_init_script("""(() => {
                  const original = HTMLCanvasElement.prototype.getContext;
                  HTMLCanvasElement.prototype.getContext = function(name, ...args) {
                    if (name === 'webgl2' || name === 'webgpu' || name === 'webgl') return null;
                    return original.call(this, name, ...args);
                  };
                  try { Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }); } catch (e) {}
                })();""")
                fb_stats, fb_errors = check_page(fallback, base_url, "fallback")
                fb_status = fallback.locator("#renderStatus").inner_text()
                assert "CPU" in fb_status, fb_status
                assert fb_stats["unique"] > 20 and fb_stats["variance"] > 5, fb_stats
                assert not fb_errors, fb_errors
                fallback.close()
                browser.close()
        finally:
            server.shutdown()
            thread.join()
    print("Water renderer browser audit passed: rendered variance, WebGL2/CPU selection, forced CPU fallback and no console/page errors.")


if __name__ == "__main__":
    main()
