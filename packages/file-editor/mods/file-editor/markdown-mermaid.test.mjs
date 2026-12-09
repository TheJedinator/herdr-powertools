import assert from "node:assert/strict";
import test from "node:test";
import { scanMermaid, withMermaid } from "./markdown-mermaid.mjs";
import { scanMarkdownImages } from "./markdown-images.mjs";

const page = (...parts) => parts.join("\n");
const whole = text => [{ type: "text", start: 0, end: text.length, text }];

test("mermaid fences are found with their exact source range and code", () => {
  const text = page("# Title", "", "```mermaid", "graph TD;", "  A --> B", "```", "", "After");
  const fences = scanMermaid(text);
  const start = text.indexOf("```mermaid"), end = text.indexOf("```", start + 3) + 4;
  assert.deepEqual(fences, [{ start, end, code: "graph TD;\n  A --> B\n" }]);
});

test("a fence closes only on its own marker, longer or equal, alone on the line", () => {
  const text = page("````Mermaid", "graph TD;", "```", "A-->B", "````", "tail");
  const [fence] = scanMermaid(text);
  assert.equal(fence.code, "graph TD;\n```\nA-->B\n");
  assert.equal(fence.end, text.indexOf("````", 4) + 5);
  // A tilde fence is closed by tildes only, and a marker inside a line does not close it.
  assert.deepEqual(scanMermaid(page("~~~mermaid", "A-->B", "~~~")), [
    { start: 0, end: 20, code: "A-->B\n" },
  ]);
  assert.equal(scanMermaid(page("```mermaid", "A-->B", "``` x", "```"))[0].code, "A-->B\n``` x\n");
});

test("other fences, indented code, prose and fenced examples are left to the renderer", () => {
  assert.equal(scanMermaid(page("```js", "graph TD;", "```")), null);
  assert.equal(scanMermaid(page("    ```mermaid", "graph TD;", "    ```")), null);
  assert.equal(scanMermaid("A paragraph that says mermaid without a fence."), null);
  // A fence of two characters is not fenced code at all, so it holds no diagram.
  assert.equal(scanMermaid(page("``mermaid", "graph TD;", "``")), null);
  // A diagram shown as an example, inside a longer fence, is that fence's text.
  const example = page("````md", "```mermaid", "graph TD; A-->B", "```", "````");
  assert.equal(scanMermaid(example), null);
  assert.equal(scanMermaid(page("~~~", "```mermaid", "graph TD;", "```", "~~~")), null);
});

test("the first eight diagrams are drawn, and a ninth fence stays its code", () => {
  const many = Array.from({ length: 10 }, () => page("```mermaid", "graph TD; A-->B", "```")).join("\n");
  const fences = scanMermaid(many);
  assert.equal(fences.length, 8);
  const text = withMermaid(many, whole(many), fences);
  // The ninth and tenth fences are in the text after the last diagram, as they are in the draft.
  const tail = text.at(-1);
  assert.equal(tail.type, "text");
  assert.equal(tail.text.split("```mermaid").length - 1, 2);
});

test("an enormous fence stays its code, and so does one that never closes", () => {
  const huge = page("```mermaid", "x".repeat(64 * 1024 + 1), "```");
  assert.equal(scanMermaid(huge), null);
  assert.equal(scanMermaid(page("```mermaid", "graph TD;")), null, "an unclosed fence is not a diagram");
});

test("the page's blocks split at each fence and keep the source text around them", () => {
  const text = page("# Title", "", "```mermaid", "graph TD; A-->B", "```", "", "Plain paragraph.", "", "```mermaid", "sequenceDiagram", "  A->>B: hi", "```", "", "End.");
  const fences = scanMermaid(text);
  const blocks = withMermaid(text, whole(text), fences);
  assert.deepEqual(blocks.map(block => block.type), ["text", "mermaid", "text", "mermaid", "text"]);
  assert.equal(blocks[0].text, "# Title\n\n");
  assert.equal(blocks[1].text, text.slice(blocks[1].start, blocks[1].end));
  assert.equal(blocks[1].code, "graph TD; A-->B\n");
  assert.equal(blocks[2].text, "\nPlain paragraph.\n\n");
  assert.equal(blocks[3].code, "sequenceDiagram\n  A->>B: hi\n");
  assert.equal(blocks[3].text, text.slice(blocks[3].start, blocks[3].end));
  assert.equal(blocks[4].text, "\nEnd.");
  // Every block starts where the one before it ended: a selection maps to the draft.
  for (let i = 1; i < blocks.length; i++) assert.equal(blocks[i].start, blocks[i - 1].end);
  assert.equal(blocks.at(-1).end, text.length);
});

test("the blocks of an image scan keep their link prefix and source offsets around a fence", () => {
  const definition = "[guide]: https://example.com";
  const text = page(definition, "", "See [guide].", "", "```mermaid", "graph TD; A-->B", "```", "", "![Figure](figure.png)");
  const pictures = scanMarkdownImages(text);
  assert.ok(pictures);
  const blocks = withMermaid(text, pictures, scanMermaid(text));
  const fence = blocks.find(block => block.type === "mermaid");
  assert.ok(fence);
  const before = blocks[blocks.indexOf(fence) - 1];
  const after = blocks[blocks.indexOf(fence) + 1];
  assert.equal(before.type, "text");
  assert.equal(after.type, "text");
  // The prefix goes on the next text view too, and its offsets still count from its own start.
  assert.equal(after.start, fence.end);
  // A text view repeats the document's link definitions in front of its own text.
  assert.equal(after.text, `${definition}\n\n${text.slice(after.start, after.end)}`);
});

test("a document of only fences has no empty text blocks", () => {
  const text = page("```mermaid", "graph TD; A-->B", "```");
  const blocks = withMermaid(text, whole(text), scanMermaid(text));
  assert.deepEqual(blocks.map(block => block.type), ["mermaid"]);
  assert.equal(blocks[0].start, 0);
  assert.equal(blocks[0].end, text.length);
});

test("a fence is drawn from its own code, and the draft is never changed", () => {
  const text = page("Before", "", "~~~mermaid", "graph LR; A-->B", "~~~", "", "After");
  const copy = text;
  const [diagram] = withMermaid(text, whole(text), scanMermaid(text)).filter(block => block.type === "mermaid");
  assert.equal(diagram.code, "graph LR; A-->B\n");
  assert.equal(text, copy);
});

test("CRLF, lone CR and LF line endings keep their offsets in a fence", () => {
  for (const [eol, label] of [["\r\n", "CRLF"], ["\r", "CR"], ["\n", "LF"]]) {
    const text = `a${eol}\`\`\`mermaid${eol}graph TD; A-->B${eol}\`\`\`${eol}b${eol}`;
    const [fence] = scanMermaid(text);
    assert.equal(fence.start, 1 + eol.length, label);
    assert.equal(fence.end, 1 + eol.length + `\`\`\`mermaid${eol}graph TD; A-->B${eol}\`\`\`${eol}`.length, label);
    assert.equal(fence.code, `graph TD; A-->B${eol}`, label);
    const blocks = withMermaid(text, whole(text), [fence]);
    assert.equal(blocks.at(-1).text, `b${eol}`, label);
  }
});

test("old CRLF offsets are unchanged", () => {
  const text = "a\r\n```mermaid\r\ngraph TD; A-->B\r\n```\r\nb\r\n";
  const [fence] = scanMermaid(text);
  assert.equal(fence.start, 3);
  assert.equal(fence.end, 3 + "```mermaid\r\ngraph TD; A-->B\r\n```\r\n".length);
  assert.equal(fence.code, "graph TD; A-->B\r\n");
  const blocks = withMermaid(text, whole(text), [fence]);
  assert.equal(blocks.at(-1).text, "b\r\n");
});
