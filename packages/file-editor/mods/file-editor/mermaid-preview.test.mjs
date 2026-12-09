// The Mermaid renderer, run for real: Python 3 and a local Chrome or Chromium. Skipped on a
// machine without them, as the mod says what it needs. Nothing is fetched: the page is local.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const helper = join(here, "mermaid-preview.py");
const browser = process.env.HERDR_MERMAID_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function python(args) {
  return new Promise(resolve => {
    execFile("python3", [helper, ...args], { env: { ...process.env, HERDR_MERMAID_CHROME: browser } },
      (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }));
  });
}

function pngSize(file) {
  const header = readFileSync(file).subarray(0, 24);
  assert.deepEqual([...header.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const size = at => header.subarray(at, at + 4).reduce((value, byte) => 256 * value + byte, 0);
  return { width: size(16), height: size(20) };
}

const usable = existsSync(browser);
const options = JSON.stringify({ theme: "dark", surface: "#1e2227", foreground: "#e6e6e6", border: "#444444",
  muted: "#999999", raised: "#2a2f36" });

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "mermaid-"));
  writeFileSync(join(dir, "options.json"), options);
  return dir;
}

test("a Mermaid fence becomes a PNG of the diagram's size, twice over", { skip: !usable && "no Chrome or Chromium" }, async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "diagram.mmd"), "graph TD; A[Start] --> B{Choice}; B -->|yes| C[Done]\n");
    const result = await python([join(dir, "diagram.mmd"), dir, join(dir, "options.json"), tmpdir()]);
    assert.equal(result.code, 0, result.stderr);
    const { width, height } = JSON.parse(result.stdout);
    const image = pngSize(join(dir, "image.png"));
    assert.deepEqual(image, { width: width * 2, height: height * 2 });
    assert.ok(width > 40 && height > 40, `${width}x${height}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the same fence draws the same size, and a URL in it is drawn, not fetched", { skip: !usable && "no Chrome or Chromium" }, async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "diagram.mmd"), 'graph TD; click A "https://example.com/never" "Nothing"; A[Start] --> B[Done]\n');
    const sizes = [];
    for (const name of ["one", "two"]) {
      const folder = join(dir, name);
      mkdirSync(folder);
      const result = await python([join(dir, "diagram.mmd"), folder, join(dir, "options.json"), tmpdir()]);
      assert.equal(result.code, 0, result.stderr);
      sizes.push(result.stdout.trim());
      assert.ok(pngSize(join(folder, "image.png")).width > 0);
    }
    assert.deepEqual(sizes[0], sizes[1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a fence that is not a diagram fails with what Mermaid said, and writes no image", { skip: !usable && "no Chrome or Chromium" }, async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "diagram.mmd"), "this is not mermaid\n");
    const result = await python([join(dir, "diagram.mmd"), dir, join(dir, "options.json"), tmpdir()]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /diagram|Mermaid|Parse/i);
    assert.equal(existsSync(join(dir, "image.png")), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the page carries its own policy and its own scripts: nothing can be fetched", { skip: !usable && "no Chrome or Chromium" }, async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "diagram.mmd"), "graph TD; A-->B\n");
    const result = await python([join(dir, "diagram.mmd"), dir, join(dir, "options.json"), tmpdir()]);
    assert.equal(result.code, 0, result.stderr);
    const page = readFileSync(join(dir, "page.html"), "utf8");
    assert.match(page, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
    assert.match(page, /connect-src 'none'/);
    assert.match(page, /base-uri 'none'/);
    assert.match(page, /img-src data:/);
    // The bundle is in the page, under the policy's nonce: no script source is ever fetched.
    assert.doesNotMatch(page, /<script[^>]*\ssrc=/);
    const nonce = /script-src 'nonce-([^']+)'/.exec(page)[1];
    assert.equal(page.split(`nonce="${nonce}"`).length - 1, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a missing browser is reported as what the desktop needs", { skip: !usable && "no Chrome or Chromium" }, async () => {
  const dir = scratch();
  try {
    writeFileSync(join(dir, "diagram.mmd"), "graph TD; A-->B\n");
    const result = await new Promise(resolve => execFile("python3", [helper, join(dir, "diagram.mmd"), dir,
      join(dir, "options.json"), tmpdir()], { env: { ...process.env, HERDR_MERMAID_CHROME: "/nonexistent/browser",
      HOME: join(dir, "empty-home"), PATH: "/usr/bin:/bin" } }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr })));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Chrome or Chromium/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
