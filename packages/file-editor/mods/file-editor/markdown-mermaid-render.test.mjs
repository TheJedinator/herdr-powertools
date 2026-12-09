import assert from "node:assert/strict";
import test from "node:test";
import { functionsFrom } from "../../../../docs/tests/mod-view.mjs";

const url = new URL("./markdown-mermaid-render.js", import.meta.url);

// A view context as Herdr gives it: spawn runs a task now, sleep is a real later turn, and a
// timer is recorded so a test can cancel it (the module's deadline must not outlive it).
function context() {
  const tasks = [], timers = [];
  const cx = {
    notify() {},
    spawn(body) { tasks.push(body(cx)); },
    sleep(ms = 0) { return new Promise(resolve => setTimeout(resolve, ms)); },
    timer: { after(ms, body) { const timer = { ms, body, cancelled: false, cancel() { this.cancelled = true; } }; timers.push(timer); return timer; } },
  };
  return { cx, async settle() { while (tasks.length) await Promise.all(tasks.splice(0)); }, timers };
}
const palette = {
  surface: "#1e2227", foreground: "#e6e6e6", border: "#444", muted: "#999", raised: "#2a2f36",
};

// A host that draws nothing: it records what was asked and answers as the helper would.
function host(overrides = {}) {
  const calls = { exec: [], write: [], discard: [], directory: 0 };
  let dark = true;
  const draw = overrides.draw ?? (async () => ({ code: 0, stdout: '{"width": 100, "height": 50}', stderr: "" }));
  const api = {
    appHome: () => "/app",
    home: () => "/home",
    settings: () => ({ dark }),
    theme: () => palette,
    writeFile: async (path, text) => calls.write.push([path, text]),
    discard: async dir => calls.discard.push(dir),
    directory: async () => { calls.directory++; return `/app/data/preview.${calls.directory}`; },
    exec: async (command, args, options) => { calls.exec.push([command, args, options]); return draw(calls.exec.length); },
  };
  const module = functionsFrom(url, api, ["prepareMermaid", "mermaidFor", "closeMermaid"]);
  return {
    module, calls,
    setDark: value => { dark = value; },
  };
}

test("a fence is drawn once, and the page finds it by its code", async () => {
  const { module, calls } = host();
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: null };
  const fences = [{ code: "graph TD; A-->B\n" }];
  module.prepareMermaid(doc, fences, cx, "check");
  assert.equal(module.mermaidFor(doc, fences[0].code), null, "nothing is drawn yet");
  await settle();
  await settle();
  assert.equal(calls.exec.length, 1);
  const [command, args] = calls.exec[0];
  assert.equal(command, "python3");
  assert.equal(args[0], "/app/mods/file-editor/mermaid-preview.py");
  assert.match(calls.write[0][1], /graph TD; A-->B/);
  // The drawing is told the theme's colours: they come from the page's state, not the entry.
  assert.deepEqual(JSON.parse(calls.write[1][1]), { ...palette, theme: "dark" });
  assert.deepEqual(JSON.parse(JSON.stringify(module.mermaidFor(doc, fences[0].code))), {
    asset: `data/preview.${calls.directory}/image.png`, width: 100, height: 50,
  });
  // The same page again draws nothing new.
  module.prepareMermaid(doc, fences, cx, "check");
  await settle();
  assert.equal(calls.exec.length, 1);
});

test("a diagram is drawn again when its code or the theme's colours change, and only then", async () => {
  const { module, calls, setDark } = host();
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: null };
  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  assert.equal(calls.exec.length, 1);

  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "reload");
  await settle();
  assert.equal(calls.exec.length, 2, "an explicit reload draws it again");

  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  assert.equal(calls.exec.length, 2);

  setDark(false);
  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  assert.equal(calls.exec.length, 3, "the colours are the theme's now");
  assert.ok(calls.discard.length >= 1, "the light drawing's files are gone");
});

test("a page drawn again with nothing new asks for nothing, and its queue empties", async () => {
  const { module, calls } = host();
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: null };
  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  for (let i = 0; i < 5; i++) module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  assert.equal(calls.exec.length, 1);
});

test("a drawing that fails keeps its reason, and the page says it instead of a diagram", async () => {
  const { module } = host({ draw: async () => ({ code: 1, stdout: "", stderr: "Install Chrome or Chromium on this desktop\n" }) });
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: null };
  module.prepareMermaid(doc, [{ code: "not a diagram\n" }], cx, "check");
  await settle();
  const media = module.mermaidFor(doc, "not a diagram\n");
  assert.equal(media.asset, undefined);
  assert.match(media.error, /Chrome or Chromium/);
});

test("a fence that is no longer in the page takes its files with it, and so does the page closing", async () => {
  const { module, calls } = host();
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: null };
  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  assert.equal(calls.discard.length, 0);
  module.prepareMermaid(doc, [], cx, "check");
  await settle();
  assert.equal(calls.discard.length, 1);
  assert.equal(module.mermaidFor(doc, "graph TD; A-->B\n"), null);

  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  await module.closeMermaid(doc);
  assert.equal(calls.discard.length, 2);
});

test("the page of another machine's file is drawn here and finds its files the same way", async () => {
  const { module, calls } = host();
  const { cx, settle } = context();
  const doc = { path: "/p/notes.md", on: "vps" };
  module.prepareMermaid(doc, [{ code: "graph TD; A-->B\n" }], cx, "check");
  await settle();
  const [, args, options] = calls.exec[0];
  // Nothing runs on the other machine: the helper runs here, on text this pane holds.
  assert.equal(args[0], "/app/mods/file-editor/mermaid-preview.py");
  assert.equal(options.on, undefined);
  assert.equal(module.mermaidFor(doc, "graph TD; A-->B\n").width, 100);
});
