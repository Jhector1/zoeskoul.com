// remark-math understands dollar delimiters. Model replies also commonly use
// LaTeX's backslash delimiters, which CommonMark otherwise treats as escapes.
// Normalize only for rendering; keep the stored/copyable message unchanged.
export function normalizeMathDelimiters(source: string): string {
  if (!source.includes("\\(") && !source.includes("\\[")) return source;

  let output = "";
  let i = 0;
  let fence: { marker: string; length: number } | undefined;

  const runEnd = (start: number, marker: string) => {
    let end = start;
    while (source[end] === marker) end++;
    return end;
  };

  const matchingRun = (start: number, marker: string, length: number) => {
    for (let cursor = start; cursor < source.length;) {
      if (marker === "$" && source[cursor] === "\\") {
        cursor += 2;
      } else if (source[cursor] === marker) {
        const end = runEnd(cursor, marker);
        if (end - cursor === length) return end;
        cursor = end;
      } else {
        if (marker === "$" && length === 1 && source[cursor] === "\n") return -1;
        cursor++;
      }
    }
    return -1;
  };

  while (i < source.length) {
    if (i === 0 || source[i - 1] === "\n") {
      const newline = source.indexOf("\n", i);
      const nextLine = newline < 0 ? source.length : newline + 1;
      const line = source.slice(i, nextLine);
      // Include common blockquote/list fence prefixes. Never normalize their
      // contents, even when the streaming response hasn't closed the fence.
      const marker = line.match(/^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})([^\r\n]*)/);
      if (fence) {
        if (marker && marker[1][0] === fence.marker &&
            marker[1].length >= fence.length && !marker[2].trim()) {
          fence = undefined;
        }
      } else if (marker) {
        fence = { marker: marker[1][0], length: marker[1].length };
      } else if (/^(?: {4}|\t)/.test(line)) {
        output += line;
        i = nextLine;
        continue;
      }
      if (marker || fence) {
        output += line;
        i = nextLine;
        continue;
      }
    }

    const char = source[i];
    if (char === "`" || char === "$") {
      const end = runEnd(i, char);
      const close = matchingRun(end, char, end - i);
      // Preserve existing Markdown code spans and dollar math.
      const next = close < 0 ? end : close;
      output += source.slice(i, next);
      i = next;
      continue;
    }

    if (char === "\\" && (source[i + 1] === "(" || source[i + 1] === "[")) {
      const display = source[i + 1] === "[";
      const closing = display ? "]" : ")";
      let end = i + 2;
      for (; end < source.length; end++) {
        if (source[end] === "`" || source[end] === "$" ||
            (source[end] === "\n" && (!display || /^\r?\n[ \t]*\r?\n/.test(source.slice(end))))) break;
        if (source[end] !== "\\") continue;
        if (source[end + 1] === closing) break;
        // Do not swallow a later, possibly complete expression while streaming.
        if (source[end + 1] === "(" || source[end + 1] === "[") break;
        if (source[end + 1] === "\\") end++;
      }
      if (source[end] === "\\" && source[end + 1] === closing) {
        const body = source.slice(i + 2, end).trim();
        if (body) {
          const linePrefix = source.slice(source.lastIndexOf("\n", i - 1) + 1, i);
          const nested = /^[ \t]*(?:>|[-+*][ \t]+|\d+[.)][ \t]+)/.test(linePrefix) || /^ {2,}/.test(linePrefix);
          // Display blocks need their own lines. Inside a list/quote or table
          // prefer inline display-style math to avoid breaking its structure.
          if (display && !nested && !linePrefix.includes("|")) {
            output += `\n\n$$\n${body}\n$$\n\n`;
          } else {
            output += `$${display ? "\\displaystyle " : ""}${body.replace(/\r?\n/g, " ")}$`;
          }
          i = end + 2;
          continue;
        }
      }
    }

    // Escaped backslashes (and escaped Markdown punctuation) are literal.
    const next = char === "\\" && i + 1 < source.length ? i + 2 : i + 1;
    output += source.slice(i, next);
    i = next;
  }

  return output;
}
