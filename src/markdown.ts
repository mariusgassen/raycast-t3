const LINE_WIDTH = 80;

/** Text from an agent, shown as is: no links, images or formatting. */
export const plain = (text: string) => text.replace(/[!-/:-@[-`{-~]/g, String.raw`\$&`).replace(/\n/g, "  \n");

/** Breaks long lines, because a command that runs out of view could hide its end. */
function wrap(line: string): string {
  const characters = Array.from(line);
  const parts: string[] = [];
  for (let start = 0; start < characters.length; start += LINE_WIDTH) {
    parts.push(characters.slice(start, start + LINE_WIDTH).join(""));
  }
  return parts.join("\n↳ ");
}

export const isWrapped = (text: string) => text.split("\n").some((line) => Array.from(line).length > LINE_WIDTH);

/** A code block that the text cannot close early. */
export function codeBlock(text: string): string {
  const longestRun = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = "`".repeat(longestRun + 1);
  return `${fence}\n${text.split("\n").map(wrap).join("\n")}\n${fence}`;
}
