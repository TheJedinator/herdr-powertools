// Mermaid fences in a Markdown draft: find them, and cut the page into the blocks the editor
// draws. A fence's own source stays in the text as an ordinary code block, so a draft is never
// changed and a diagram that cannot be drawn still reads as its code. This module touches
// nothing of Herdr: test it under `node`.

// A fence line: three or more backticks or tildes, then the info string's first word.
const OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)/;
// A closing fence: the same marker, at least as long, with nothing else on the line.
const CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const MERMAID = /^mermaid$/i;
// The first eight diagrams are drawn; a ninth fence stays the code it is.
const MAX_FENCES = 8;
// Mermaid runs in a browser page of its own; this bounds how much text one fence hands it.
const MAX_CHARS = 64 * 1024;
const SCAN_BUDGET_MS = 250;

// The lines of `display` with their endings, as [start, textEnd, next]: CRLF, CR and LF.
function* lines(display) {
  let start = 0;
  const breaks = /\r\n|\r|\n/g;
  let found;
  while ((found = breaks.exec(display))) {
    yield [start, found.index, breaks.lastIndex];
    start = breaks.lastIndex;
  }
  if (start < display.length) yield [start, display.length, display.length];
}

// Where each ```mermaid fence starts and ends: `{ start, end, code }`, `start` at the opening
// fence's line and `end` just past the closing fence's line. `null` when there is none. A
// fence inside another fence, such as one shown as an example, is not a diagram; nor is one
// after the sixteenth. Those fences stay the code they are in the draft.
export function scanMermaid(display) {
  if (typeof display !== "string" || !/mermaid/i.test(display)) return null;
  const deadline = performance.now() + SCAN_BUDGET_MS;
  const found = [];
  let fence = null; // the fence open now: { char, size, mermaid, start, codeStart }
  let lines_ = 0;
  for (const [start, textEnd, next] of lines(display)) {
    if ((++lines_ & 511) === 0 && performance.now() >= deadline) return null;
    const line = display.slice(start, textEnd);
    if (fence) {
      const close = CLOSE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.size) {
        const code = display.slice(fence.codeStart, start);
        if (fence.mermaid && code.length <= MAX_CHARS) found.push({ start: fence.start, end: next, code });
        fence = null;
      }
      continue;
    }
    const open = OPEN.exec(line);
    if (!open) continue;
    const marker = open[1], info = open[2];
    // Backtick and math fences cannot repeat their marker in the opening line's info string.
    if (marker[0] === "`" && line.slice(open[0].length).includes("`")) continue;
    fence = { char: marker[0], size: marker.length, start, codeStart: next,
      mermaid: MERMAID.test(info) && found.length < MAX_FENCES };
  }
  return found.length ? found : null;
}

// The page's blocks with each fence made a diagram block: the text around it stays as it is,
// split where the fence was, and the fence's own source is not drawn (its code remains in the
// draft the editor saves). `blocks` is what scanMarkdownImages() made, or one text block for
// the whole page. Each block keeps its source range, so selections and find matches still go
// to the draft. A fence of the source is inside one text block: both scanners agree on them.
export function withMermaid(display, blocks, fences) {
  if (!fences?.length) return blocks;
  const text = (block, from, to) => {
    // The text of a block is its source with the link definitions prepended after a BOM. Each
    // part keeps that prefix, as a TextView has references of its own.
    const prefixLength = block.prefixLength ?? 0, prefix = block.text.slice(0, prefixLength);
    const at = p => (p === block.start ? 0 : p - block.start + prefixLength);
    return { type: "text", start: from, end: to, text: prefix + block.text.slice(at(from), at(to)), prefixLength };
  };
  const out = [];
  for (const block of blocks) {
    if (block.type !== "text") { out.push(block); continue; }
    const inside = fences.filter(fence => fence.start >= block.start && fence.end <= block.end);
    if (!inside.length) { out.push(block); continue; }
    let start = block.start;
    for (const fence of inside) {
      if (fence.start > start) out.push(text(block, start, fence.start));
      out.push({ type: "mermaid", start: fence.start, end: fence.end, code: fence.code,
        text: display.slice(fence.start, fence.end) });
      start = fence.end;
    }
    if (start < block.end) out.push(text(block, start, block.end));
  }
  return out;
}
