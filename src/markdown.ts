const LINE_WIDTH = 80;

/**
 * Text shown as is: no links, images or formatting. Raycast draws `\(…\)` and `\[…\]` as formulas,
 * so an escape must never produce such a pair. That is why `(` and `]` stay, and `\` is an entity.
 */
export const plain = (text: string) =>
  text
    .replace(/[!-')-/:-@[\\^-`{-~]/g, (sign) => (sign === "\\" ? "&#92;" : `\\${sign}`))
    .replace(/^[ \t]+/gm, (indent) => "\u00a0".repeat(indent.replace(/\t/g, "    ").length))
    .replace(/\n/g, "  \n");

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

const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})\s*([\w+#.-]*)/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
const LINE_START = /^(\s*(?:>\s?)*)((?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\]\s)?/;
const INLINE = /(`+)|(!?)\[([^[\]]*)\]\(\s*<?([^\s()<>]*)>?(?:\s+"[^"]*")?\s*\)|[\\<>&$![\]:/@]|~{3,}|www\./gi;

/** Keeps emphasis and code of one line. Links and images become text that shows their address. */
function formatInline(line: string): string {
  let output = "";
  let position = 0;
  for (let match = nextMatch(line, 0); match; match = nextMatch(line, position)) {
    output += line.slice(position, match.index);
    const [text, ticks, bang, label, address] = match;
    position = match.index + text.length;
    if (ticks) {
      const code = closedCode(line, position, ticks);
      if (code === undefined || canEscape(code)) output += plain(ticks);
      else {
        output += ticks + code + ticks;
        position += code.length + ticks.length;
      }
    } else if (label !== undefined && address !== undefined) {
      const name = formatInline(label);
      const shownAddress = address && address !== label ? `${name ? " " : ""}(${plain(address)})` : "";
      output += (bang ? `Image: ${name}` : name) + shownAddress;
    } else output += plain(text);
  }
  return output + line.slice(position);
}

function nextMatch(line: string, from: number): RegExpExecArray | null {
  INLINE.lastIndex = from;
  return INLINE.exec(line);
}

/**
 * Whether a renderer could see something else than code. Tables split their cells before they look
 * for code, and some renderers do the same with emphasis.
 */
const canEscape = (code: string) => code.includes("|") || (/[*_~]/.test(code) && /[[<:@]|www\./i.test(code));

/** What stands between backticks and the next run of the same length. */
function closedCode(line: string, from: number, ticks: string): string | undefined {
  for (const run of line.slice(from).matchAll(/`+/g)) {
    if (run[0].length === ticks.length) return line.slice(from, from + run.index);
  }
  return undefined;
}

/**
 * Markdown from an agent with its formatting, but without anything that loads or can be clicked.
 * Everything that could become a link, an image or HTML is escaped. Raw text is only kept where
 * the renderer must see code too: in code on one line, and in fences that are written anew.
 */
export function formatted(text: string): string {
  const output: string[] = [];
  let fence: { readonly mark: string; readonly language: string; readonly lines: string[] } | undefined;
  let isInList = false;
  const endFence = () => {
    if (!fence) return;
    const code = fence.lines.join("\n");
    const longestRun = Math.max(2, ...Array.from(code.matchAll(/`+/g), ([run]) => run.length));
    const mark = "`".repeat(longestRun + 1);
    // Without indentation a fence always counts as one, also inside a list.
    output.push("", mark + fence.language, code, mark, "");
    fence = undefined;
  };

  for (const line of text.split("\n")) {
    if (fence) {
      const end = line.trim();
      if (end.length >= fence.mark.length && end === fence.mark.charAt(0).repeat(end.length)) endFence();
      else fence.lines.push(line);
      continue;
    }
    const [, mark, language = ""] = FENCE.exec(line) ?? [];
    if (mark) {
      fence = { mark, language, lines: [] };
      continue;
    }
    if (LIST_ITEM.test(line)) isInList = true;
    else if (/^\S/.test(line)) isInList = false;
    if (TABLE_RULE.test(line)) {
      output.push(line);
      continue;
    }
    const [start = "", quote = "", task = ""] = LINE_START.exec(line) ?? [];
    const rest = formatInline(line.slice(start.length));
    const box = task && task.replace(/\[ \]/, "☐").replace(/\[[xX]\]/, "☑");
    // Outside a list, deep indentation would turn text into code and show the escapes.
    output.push((isInList ? quote : quote.replace(/^\s{4,}/, "")) + box + rest);
  }
  endFence();
  return output.join("\n");
}
