"""Render one Mermaid diagram to a PNG with the local browser. Offline, no remote service.

The draft's fence text arrives in a file; this writes a page that runs the Mermaid bundle beside
this script, rasterizes the SVG it made through a canvas, and reads the PNG back out of the
rendered page. Nothing a diagram can name is fetched: the page's Content-Security-Policy allows
no connection at all and no script but its own two, and every host name resolves nowhere, so a
URL by name or by address stays inside the page.
"""
import base64
import html
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
LIBRARY = HERE / "vendor" / "mermaid.min.js"
SCALE = 2
MOST = 2400
# No connection of any kind, no script but the bundle and the bootstrap (by their nonce), no
# image but what the page builds, no frame, no base URL and no form.
CSP = ("default-src 'none'; script-src 'nonce-__NONCE__'; style-src 'unsafe-inline'; "
       "img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; "
       "frame-src 'none'; object-src 'none'")
PAGE = """<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="__CSP__">
<style>html,body{margin:0;background:transparent}#out{display:inline-block}</style>
<script nonce="__NONCE__">__LIBRARY__</script>
</head><body><div id="out"></div><pre id="result">pending</pre>
<script nonce="__NONCE__">
const code = __CODE__, options = __OPTIONS__;
const done = value => { document.getElementById("result").textContent = JSON.stringify(value); };
const message = error => String((error && error.message) || error).replace(/\\s+/g, " ").slice(0, 300);
if (typeof mermaid === "undefined") { done({ error: "The Mermaid bundle did not load" }); }
else {
  mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", htmlLabels: false, theme: options.theme,
    fontFamily: "Helvetica, Arial, sans-serif",
    themeVariables: {
      background: "transparent", primaryColor: options.surface, primaryTextColor: options.foreground,
      primaryBorderColor: options.border, lineColor: options.muted, secondaryColor: options.raised,
      tertiaryColor: options.surface, textColor: options.foreground, mainBkg: options.surface,
      nodeBorder: options.border, clusterBkg: options.surface, clusterBorder: options.border,
      edgeLabelBackground: options.surface, titleColor: options.foreground,
    },
    flowchart: { htmlLabels: false, useMaxWidth: false },
    sequence: { useMaxWidth: false }, gantt: { useMaxWidth: false }, class: { htmlLabels: false, useMaxWidth: false },
  });
  mermaid.render("herdr-mermaid-1", code).then(async ({ svg }) => {
    const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = parsed.documentElement;
    if (root.nodeName === "parsererror") throw new Error("Mermaid made no SVG");
    // Mermaid sizes the drawing in CSS px; the PNG is SCALE times that, and no more than MOST.
    const box = (root.getAttribute("viewBox") || "").split(/[\\s,]+/).map(Number);
    let width = Number(root.getAttribute("width")) || box[2], height = Number(root.getAttribute("height")) || box[3];
    if (!(width > 0 && height > 0)) throw new Error("Mermaid made an empty drawing");
    root.setAttribute("width", width); root.setAttribute("height", height);
    root.removeAttribute("style");
    const scale = Math.min(__SCALE__, __MOST__ / Math.max(width, height));
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve; image.onerror = () => reject(new Error("The drawing could not be rasterized"));
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(root));
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * scale); canvas.height = Math.ceil(height * scale);
    const context = canvas.getContext("2d");
    context.scale(scale, scale);
    context.drawImage(image, 0, 0, width, height);
    done({ width: Math.ceil(width), height: Math.ceil(height), png: canvas.toDataURL("image/png").split(",")[1] });
  }).catch(error => done({ error: message(error) }));
}
</script></body></html>
"""


def chrome(home):
    # A browser for a test of this script on a machine where it is not where this looks.
    if "HERDR_MERMAID_CHROME" in os.environ:
        named = os.environ["HERDR_MERMAID_CHROME"]
        if os.access(named, os.X_OK):
            return named
        raise RuntimeError("Install Chrome or Chromium on this desktop to draw Mermaid diagrams.")
    for name in ("chromium", "chromium-browser", "google-chrome", "chrome", "msedge"):
        if executable := shutil.which(name):
            return executable
    for folder in (Path("/Applications"), Path(home) / "Applications"):
        for name in ("Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"):
            executable = folder / f"{name}.app/Contents/MacOS/{name}"
            if os.access(executable, os.X_OK):
                return str(executable)
    raise RuntimeError("Install Chrome or Chromium on this desktop to draw Mermaid diagrams.")


def render(source, output, options, home):
    code = Path(source).read_text(encoding="utf-8")
    if not LIBRARY.is_file():
        raise RuntimeError("The Mermaid bundle is missing from this mod (vendor/mermaid.min.js).")
    settings = json.loads(Path(options).read_text(encoding="utf-8"))
    nonce = "mermaid-" + base64.b64encode(os.urandom(16)).decode("ascii")
    page = (PAGE.replace("__CSP__", CSP.replace("__NONCE__", nonce))
            .replace("__NONCE__", nonce)
            .replace("__LIBRARY__", LIBRARY.read_text(encoding="utf-8"))
            .replace("__CODE__", json.dumps(code).replace("<", "\\u003c"))
            .replace("__OPTIONS__", json.dumps(settings).replace("<", "\\u003c"))
            .replace("__SCALE__", str(SCALE)).replace("__MOST__", str(MOST)))
    document = Path(output) / "page.html"
    document.write_text(page, encoding="utf-8")
    with tempfile.TemporaryDirectory() as profile:
        try:
            result = subprocess.run([
                chrome(home), "--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
                "--no-default-browser-check", "--disable-extensions", "--disable-sync",
                "--no-proxy-server", "--disable-background-networking", "--mute-audio",
                "--window-size=1280,1024", "--force-device-scale-factor=1",
                # Nothing a diagram names can be fetched, and every drawing is fresh.
                "--host-resolver-rules=MAP * ~NOTFOUND", "--virtual-time-budget=20000",
                "--dump-dom", f"--user-data-dir={profile}", document.as_uri(),
            ], capture_output=True, text=True, timeout=40)
        except subprocess.TimeoutExpired:
            raise RuntimeError("The browser did not finish drawing this diagram")
    found = re.search(r'<pre id="result">(.*?)</pre>', result.stdout, re.S)
    try:
        answer = json.loads(html.unescape(found.group(1))) if found else {"error": "The browser drew nothing"}
    except ValueError:
        answer = {"error": "The browser drew nothing"}
    if answer.get("error"):
        raise RuntimeError(answer["error"])
    Path(output, "image.png").write_bytes(base64.b64decode(answer["png"]))
    print(json.dumps({"width": answer["width"], "height": answer["height"]}))


if __name__ == "__main__":
    try:
        render(*sys.argv[1:5])
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
