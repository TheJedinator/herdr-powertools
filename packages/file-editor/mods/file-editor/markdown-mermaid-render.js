// The diagrams of a Markdown preview: the PNG of each fence, staged under data/ for GPUI's
// image loader. The lifetime rules are the preview's pictures' (markdown-media.js): a diagram
// is drawn again only when its code or the theme's colours change, and its files go when the
// page closes or a reload replaces them.
import { writeFile } from "fs/promises";
import { appHome, exec, home, settings, theme } from "herdr";
import { discard, directory } from "./preview.js";

const CONCURRENT = 1;
const MAX_DIAGRAMS = 8;
const TIMEOUT = 30000;
const ERROR_MOST = 300;
const NEEDS = "Mermaid diagrams need Python 3.9+ and a local Chrome or Chromium.";

const documents = new WeakMap();
const running = new WeakMap();

// What a diagram's look comes from: the theme now, so a draft drawn light is not reused dark.
function palette() {
  const t = theme();
  return { theme: settings()?.dark === false ? "default" : "dark", surface: t.surface, foreground: t.foreground,
    border: t.border, muted: t.muted, raised: t.raised ?? t.surface };
}

function unchanged(state) {
  return documents.get(state.doc) === state && state.machine === (state.doc.on ?? null);
}

function keyOf(code, colours) {
  return `${JSON.stringify(colours)}\n${code}`;
}

function asset(file) {
  return file.slice(appHome().length + 1);
}

function removeEntries(state, keep) {
  const dirs = [];
  for (const [key, entry] of state.entries) {
    if (keep.has(key)) continue;
    state.entries.delete(key);
    if (entry.dir) dirs.push(entry.dir);
  }
  return dirs;
}

function pump(state, cx) {
  const doc = state.doc;
  while (unchanged(state) && (running.get(doc) ?? 0) < CONCURRENT) {
    // A queue item for an entry that has been replaced or removed is skipped, and the loop
    // stops when the queue runs out: an empty queue must not keep it going.
    const entry = state.queue.shift();
    if (!entry) break;
    if (state.entries.get(entry.key) !== entry) continue;
    running.set(doc, (running.get(doc) ?? 0) + 1);
    const active = () => unchanged(state) && state.entries.get(entry.key) === entry;
    let timedOut = false;
    const timer = cx.timer.after(TIMEOUT, cx => {
      timedOut = true;
      if (!active()) return;
      entry.error = "Drawing this diagram took too long";
      cx.notify();
    });
    cx.spawn(async cx => {
      await cx.sleep(0);
      let dir = null;
      try {
        if (!active() || timedOut) return;
        dir = await directory();
        if (!active()) return;
        const media = await draw(entry, state.colours, dir);
        if (!active() || timedOut) return;
        entry.dir = dir;
        entry.media = media;
        dir = null;
      } catch (error) {
        if (active()) entry.error = String(error?.message ?? error).split("\n")[0].slice(0, ERROR_MOST);
      } finally {
        timer.cancel();
        if (dir) await discard(dir);
        running.set(doc, running.get(doc) - 1);
        cx.notify();
        pump(state, cx);
      }
    }, { owner: null });
  }
}

// A fence on a file of another machine is drawn here from the text this pane holds: nothing is
// installed there, and it needs no browser on that machine.
async function draw(entry, colours, dir) {
  const code = `${dir}/diagram.mmd`, options = `${dir}/options.json`, image = `${dir}/image.png`;
  await writeFile(code, entry.code);
  await writeFile(options, JSON.stringify(colours));
  let result;
  try {
    result = await exec("python3", [`${appHome()}/mods/file-editor/mermaid-preview.py`, code, dir, options, home()],
      { timeout: TIMEOUT - 2000 });
  } catch {
    throw new Error(NEEDS);
  }
  if (result.code !== 0) {
    const said = result.stderr.trim().split("\n")[0] ?? "";
    throw new Error(said.includes("Install Chrome") || said.includes("Python") ? NEEDS : said || "This diagram could not be drawn");
  }
  let size;
  try { size = JSON.parse(result.stdout.trim()); } catch { throw new Error("This diagram could not be drawn"); }
  if (!(size.width > 0 && size.height > 0)) throw new Error("This diagram came out empty");
  return { asset: asset(image), width: size.width, height: size.height };
}

// `fences` are what scanMermaid() found, each with its `code`, in document order. `mode` is a
// look's "check" (draw what is new) or "reload" (draw every diagram again).
export function prepareMermaid(doc, fences, cx, mode) {
  const machine = doc.on ?? null;
  const colours = palette();
  let state = documents.get(doc);
  const clear = [];
  if (!state || state.machine !== machine) {
    if (state) clear.push(...removeEntries(state, new Set()));
    state = { doc, machine, entries: new Map(), queue: [], colours };
    documents.set(doc, state);
  }
  // The theme changed: every drawing's colours are stale.
  if (JSON.stringify(state.colours) !== JSON.stringify(colours)) {
    clear.push(...removeEntries(state, new Set()));
    state.colours = colours;
  }
  const keep = new Map();
  for (const fence of fences.slice(0, MAX_DIAGRAMS)) {
    const key = keyOf(fence.code, colours);
    if (!keep.has(key)) keep.set(key, fence.code);
  }
  clear.push(...removeEntries(state, new Set(mode === "reload" ? [] : keep.keys())));
  state.queue = state.queue.filter(entry => keep.has(entry.key) && state.entries.get(entry.key) === entry);
  for (const [key, code] of keep) {
    if (state.entries.has(key)) continue;
    const entry = { key, code, dir: null, media: null, error: null };
    state.entries.set(key, entry);
    state.queue.push(entry);
  }
  if (clear.length) cx.spawn(async cx => { await cx.sleep(0); for (const dir of clear) discard(dir).catch(() => {}); }, { owner: null });
  pump(state, cx);
}

// What the page draws for one fence: its media, why it has none, or null while it is being drawn.
export function mermaidFor(doc, code) {
  const state = documents.get(doc);
  if (!state || !unchanged(state)) return null;
  const entry = state.entries.get(keyOf(code, state.colours));
  if (!entry) return null;
  if (entry.error) return { error: entry.error };
  if (!entry.media) return null;
  return entry.media;
}

export async function closeMermaid(doc, renderContext) {
  const state = documents.get(doc);
  if (!state) return;
  documents.delete(doc);
  state.queue = [];
  const dirs = removeEntries(state, new Set());
  if (!dirs.length) return;
  if (renderContext) renderContext.spawn(async cx => { await cx.sleep(0); for (const dir of dirs) discard(dir).catch(() => {}); }, { owner: null });
  else for (const dir of dirs) await discard(dir);
}
