import {
  createElement,
} from "react";
import {
  renderToStaticMarkup,
} from "react-dom/server";
import {
  describe,
  expect,
  it,
} from "vitest";

import {
  LessonMarkdown,
  parseTerminalExample,
  safeMarkdownUrl,
  shouldRenderLiteralOperatorContent,
} from "./index";
import { normalizeMathDelimiters } from "./normalizeMathDelimiters";

describe("lesson renderer contracts", () => {
  it.each([
    ">",
    ">>",
    "..",
    "~",
    "&&",
    "||",
    "<=",
    ">=",
    "!=",
    "+",
    "-",
  ])(
    "renders %s as a literal operator",
    (value) => {
      expect(
        shouldRenderLiteralOperatorContent(
          value,
        ),
      ).toBe(true);
    },
  );

  it("allows only learner-safe link protocols", () => {
    expect(
      safeMarkdownUrl(
        "https://example.com/lesson",
      ),
    ).toBe("https://example.com/lesson");
    expect(
      safeMarkdownUrl("/courses/python"),
    ).toBe("/courses/python");
    expect(
      safeMarkdownUrl("images/diagram.png"),
    ).toBe("images/diagram.png");
    expect(
      safeMarkdownUrl("//untrusted.example"),
    ).toBe("");
    expect(
      safeMarkdownUrl(
        "javascript:alert(1)",
      ),
    ).toBe("");
    expect(
      safeMarkdownUrl(
        "data:text/html,unsafe",
      ),
    ).toBe("");
  });

  it("parses terminal metadata and line roles", () => {
    expect(
      parseTerminalExample(
        "@meta Accepted | Python\n$ python app.py\nDone",
      ),
    ).toEqual({
      meta: "Accepted • Python",
      status: "accepted",
      lines: [
        {
          text: "$ python app.py",
          kind: "system",
        },
        {
          text: "Done",
          kind: "output",
        },
      ],
    });
  });

  it("renders headings, safe external links, math, and code tools", () => {
    const html = renderToStaticMarkup(
      createElement(LessonMarkdown, {
        content: [
          "# Heading",
          "",
          "[Docs](https://example.com/docs)",
          "",
          "$$x^2$$",
          "",
          "```python",
          "print('hello')",
          "```",
        ].join("\n"),
      }),
    );

    expect(html).toContain("<h1>Heading</h1>");
    expect(html).toContain(
      'rel="noopener noreferrer"',
    );
    expect(html).toContain("katex");
    expect(html).toContain(
      "zoe-code-language",
    );
    expect(html).toContain("Python");
    expect(html).toContain(
      'aria-label="Copy code"',
    );
  });

  it("does not render authored raw HTML", () => {
    const html = renderToStaticMarkup(
      createElement(LessonMarkdown, {
        content:
          "<script>alert('unsafe')</script>",
      }),
    );

    expect(html).not.toContain("<script>");
  });
});

it("renders public commentary Markdown without automatically loading images", () => {
  const content = "**Inspecting staged sources**\n\n- Check `package.json`\n- Review the schema\n\n![tracking](https://example.com/pixel.png)\n\n$x^2$";
  const html = renderToStaticMarkup(createElement(LessonMarkdown, {content, allowImages: false}));
  expect(html).toContain("<strong>Inspecting staged sources</strong>");
  expect(html).toContain("<ul>");
  expect(html).toContain('class="zoe-inline-code"');
  expect(html).toContain("katex");
  expect(html).not.toContain("<img");
  expect(html).not.toContain("pixel.png");
  expect(renderToStaticMarkup(createElement(LessonMarkdown, {content}))).toContain("<img");
});

describe("shared model math rendering", () => {
  it("renders backslash-delimited inline and display calculus as accessible math", () => {
    const content = String.raw`**Problem.** Evaluate \[ \int_1^e x\ln(x)\,dx. \]

**Solution.** With \(u=\ln(x)\), integrate by parts:
\[
\left[\frac{x^2}{2}\ln(x)-\frac{x^2}{4}\right]_1^e
=\boxed{\frac{e^2+1}{4}}
\]`;
    const html = renderToStaticMarkup(createElement(LessonMarkdown, {content}));
    expect(html).toContain("<strong>Problem.</strong>");
    expect(html).toContain("<strong>Solution.</strong>");
    expect(html.match(/class="katex-display"/g)).toHaveLength(2);
    expect(html.match(/class="katex-mathml"/g)).toHaveLength(3);
    expect(html).toContain("<math");
    expect(html).not.toContain("katex-error");
  });

  it("retains existing dollar math and converts mixed delimiter forms", () => {
    const content = String.raw`$x^2$ and \(y^2\)` + "\n\n$$\nz^2\n$$";
    const html = renderToStaticMarkup(createElement(LessonMarkdown, {content}));
    expect(html.match(/class="katex-mathml"/g)).toHaveLength(3);
    expect(html.match(/class="katex-display"/g)).toHaveLength(1);
  });

  it("preserves literal delimiters in inline, fenced and indented code", () => {
    const code = String.raw`\[x^2\] and \(y\)`;
    const source = [
      "`" + code + "`",
      "",
      "```tex",
      code,
      "```",
      "",
      "~~~",
      code,
      "~~~",
      "",
      "    " + code,
      "",
      String.raw`\(z\)`,
    ].join("\n");
    expect(normalizeMathDelimiters(source)).toBe(source.replace(String.raw`\(z\)`, "$z$"));
    const html = renderToStaticMarkup(createElement(LessonMarkdown, {content: source}));
    expect(html.match(/class="katex-mathml"/g)).toHaveLength(1);
    expect(html).toContain(code);
  });

  it("does not normalize escaped delimiters, plain brackets or incomplete streamed expressions", () => {
    const literal = String.raw`\\[x\\] [ordinary] \(unclosed`;
    expect(normalizeMathDelimiters(literal)).toBe(literal);
    const fenced = "```tex\n" + String.raw`\[x^2\]`;
    expect(normalizeMathDelimiters(fenced)).toBe(fenced);
    expect(normalizeMathDelimiters(String.raw`\(incomplete then \(x\)`))
      .toBe(String.raw`\(incomplete then $x$`);
  });

  it("does not break list or quote structure when math is embedded", () => {
    const content = String.raw`- First: \[x^2\]
- Second: \(y\)

> Compare \[z^2\]`;
    const html = renderToStaticMarkup(createElement(LessonMarkdown, {content}));
    expect(html).toContain("<ul>");
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html).toContain("<blockquote>");
    expect(html.match(/class="katex-mathml"/g)).toHaveLength(3);
  });
});
