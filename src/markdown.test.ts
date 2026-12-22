import { describe, expect, it } from "vitest";
import { codeBlock, formatted, isWrapped, plain } from "./markdown";

it("does not let text close its code block", () => {
  expect(codeBlock("a\n```\n![x](https://example.com)")).toBe("````\na\n```\n![x](https://example.com)\n````");
});

it("breaks long lines without losing any of the text", () => {
  const command = `echo ${"x".repeat(200)} && rm -rf /`;
  const lines = codeBlock(command).split("\n").slice(1, -1);
  expect(isWrapped(command)).toBe(true);
  expect(lines.every((line) => line.length <= 82)).toBe(true);
  expect(lines.join("").replaceAll("↳ ", "")).toBe(command);
});

it("shows formatting as text", () => {
  expect(plain("![a](b) `c`\n# d")).toBe("\\!\\[a](b\\) \\`c\\`  \n\\# d");
});

it("never makes a formula, which Raycast draws between escaped brackets", () => {
  const text = String.raw`ok (a - b), [c] and \(d\) \[e\] $$f$$ \begin{math}g\end{math}`;
  for (const shown of [plain(text), formatted(text)]) {
    expect(shown).not.toMatch(/\\\(|\\\]|\$\$|\\begin/);
  }
  expect(plain("(a - b)")).toBe(String.raw`(a \- b\)`);
});

it("keeps indentation without turning it into code", () => {
  expect(plain("a\n\n    b\n1) c")).toBe("a  \n  \n\u00a0\u00a0\u00a0\u00a0b  \n1\\) c");
});

describe("formatted", () => {
  it("keeps the usual formatting", () => {
    const text = "# Title\n\n- **bold** and _soft_\n  1. `a & b`\n\n> quote\n\n| a | b |\n|:--|--:|\n| 1 | 2 |";
    expect(formatted(text)).toBe(text);
  });

  it("shows tasks as boxes", () => {
    expect(formatted("- [ ] open\n- [x] done")).toBe("- ☐ open\n- ☑ done");
  });

  it.each([
    ["[docs](https://a.example/x)", String.raw`docs (https\:\/\/a\.example\/x)`],
    ["[**docs**](https://a.example)", String.raw`**docs** (https\:\/\/a\.example)`],
    ["![pixel](https://a.example/p.png)", String.raw`Image: pixel (https\:\/\/a\.example\/p\.png)`],
    ["see https://a.example", String.raw`see https\:\/\/a.example`],
    ["<https://a.example>", String.raw`\<https\:\/\/a.example\>`],
    ["www.a.example or me@a.example", String.raw`www\.a.example or me\@a.example`],
    ["_WWW.a.example<img src=x>", String.raw`_WWW\.a.example\<img src=x\>`],
    ["<img src=x>", String.raw`\<img src=x\>`],
    ["[x]: https://a.example", String.raw`\[x]\: https\:\/\/a.example`],
    [String.raw`\![x][y]`, String.raw`&#92;\!\[x]\[y]`],
    ["&#33; $x$", String.raw`\&#33; \$x\$`],
  ])("makes %j harmless", (text, expected) => {
    expect(formatted(text)).toBe(expected);
  });

  it("keeps raw text only in code that closes on its line and stands outside table cells", () => {
    expect(formatted("`![x](y)` ok")).toBe("`![x](y)` ok");
    expect(formatted("`![x](y)")).toBe(String.raw`\`Image: x (y)`);
    expect(formatted("| `a | ![x](y)` |")).not.toContain("](");
    expect(formatted("*a `*![x](y)`")).not.toContain("](");
    expect(formatted("`snake_case` `a<b>`")).toBe("`snake_case` `a<b>`");
    expect(formatted("``a ` ![x](y)``")).toBe("``a ` ![x](y)``");
  });

  it("writes fences anew, so that nothing can leave them", () => {
    expect(formatted("a\n```ts\n[x](y)\n```\n[x](y)")).toBe("a\n\n```ts\n[x](y)\n```\n\nx (y)");
    // Four spaces make the renderer see plain text where the agent wrote a fence.
    expect(formatted("    ```\n![x](y)")).toBe("\n```\n![x](y)\n```\n");
    expect(formatted("~~~\n```\n~~~")).toBe("\n````\n```\n````\n");
    expect(formatted("- ~~~\n![x](y)")).not.toContain("](");
  });

  it("closes a fence that is still being written", () => {
    expect(formatted("```sh\nls")).toBe("\n```sh\nls\n```\n");
  });

  it("does not turn indented text into code", () => {
    expect(formatted("text\n\n     a/b")).toBe(String.raw`text` + "\n\n" + String.raw`a\/b`);
  });
});
