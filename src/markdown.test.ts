import { expect, it } from "vitest";
import { codeBlock, isWrapped, plain } from "./markdown";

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
  expect(plain("![a](b) `c`\n# d")).toBe("\\!\\[a\\]\\(b\\) \\`c\\`  \n\\# d");
});
