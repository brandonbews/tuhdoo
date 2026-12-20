import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  countMarkdownCheckboxes,
  isSafeLinkUrl,
  renderMarkdown,
  toggleMarkdownCheckbox,
} from "./markdown";

function toHtml(md: string, opts?: Parameters<typeof renderMarkdown>[1]): string {
  const node = renderMarkdown(md, opts);
  return node ? renderToStaticMarkup(createElement(Fragment, null, node)) : "";
}

describe("renderMarkdown safety", () => {
  it("escapes raw HTML tags as literal text and never injects executable elements", () => {
    const html = toHtml(
      'Hello <script>alert("xss")</script> and <img src="x" onerror="alert(1)"> world',
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;");
  });

  it("rejects javascript:, data:, and vbscript: links and renders them as text", () => {
    expect(isSafeLinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeLinkUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeLinkUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeLinkUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeLinkUrl("file:///etc/passwd")).toBe(false);

    const html = toHtml(
      "[click](javascript:alert(1)) [data](data:text/html,hi) [vb](vbscript:foo)",
    );
    expect(html).not.toContain("<a ");
    expect(html).toContain("click");
    expect(html).toContain("data");
    expect(html).toContain("vb");
  });

  it("allows http:, https:, and mailto: links with target=_blank and rel=noopener noreferrer", () => {
    const html = toHtml(
      "[Site](https://tuhdoo.com) [HTTP](http://example.com) [Mail](mailto:test@example.com)",
    );
    expect(html).toContain(
      '<a href="https://tuhdoo.com" target="_blank" rel="noopener noreferrer" class="md-link">Site</a>',
    );
    expect(html).toContain(
      '<a href="http://example.com" target="_blank" rel="noopener noreferrer" class="md-link">HTTP</a>',
    );
    expect(html).toContain(
      '<a href="mailto:test@example.com" target="_blank" rel="noopener noreferrer" class="md-link">Mail</a>',
    );
  });

  it("renders Markdown images as safe links instead of <img> tags", () => {
    const safeImg = toHtml("![Diagram](https://example.com/arch.png)");
    expect(safeImg).not.toContain("<img");
    expect(safeImg).toContain(
      '<a href="https://example.com/arch.png" target="_blank" rel="noopener noreferrer" class="md-link">Diagram</a>',
    );

    const unsafeImg = toHtml("![Bad](javascript:alert(1))");
    expect(unsafeImg).not.toContain("<img");
    expect(unsafeImg).not.toContain("<a ");
    expect(unsafeImg).toContain("Bad");
  });
});

describe("renderMarkdown formatting and checkboxes", () => {
  it("renders headings, formatting, code blocks, lists, and blockquotes", () => {
    const md = [
      "## Summary",
      "",
      "Ship **bold**, *italic*, and `inline`.",
      "",
      "```ts",
      "const x = 1 < 2;",
      "```",
      "",
      "> Quoted line",
      "",
      "1. First",
      "2. Second",
    ].join("\n");
    const html = toHtml(md);
    expect(html).toContain('<h2 class="md-h md-h2">Summary</h2>');
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain('<code class="md-code">inline</code>');
    expect(html).toContain('<pre class="md-pre"><code class="md-code-block language-ts">const x = 1 &lt; 2;</code></pre>');
    expect(html).toContain('<blockquote class="md-blockquote">');
    expect(html).toContain('<ol class="md-list md-ol">');
  });

  it("renders task-list checkboxes and respects checkboxesDisabled", () => {
    const md = "- [x] Done\n- [ ] Todo";
    const enabled = toHtml(md, { onToggleCheckbox: () => {}, checkboxesDisabled: false });
    expect(enabled).toContain('type="checkbox" class="md-task-checkbox" checked=""');
    expect(enabled).not.toContain("disabled");

    const disabled = toHtml(md, { onToggleCheckbox: () => {}, checkboxesDisabled: true });
    expect(disabled).toContain("disabled");
  });

  it("rewrites only the targeted task-list item in toggleMarkdownCheckbox", () => {
    const src = [
      "# Plan",
      "- [ ] First item",
      "```md",
      "- [ ] Inside fence must not count",
      "```",
      "- [x] Second item",
      "- [ ] Third item",
    ].join("\n");

    expect(countMarkdownCheckboxes(src)).toEqual({ checked: 1, total: 3 });

    const toggledSecond = toggleMarkdownCheckbox(src, 1);
    expect(toggledSecond).toBe(
      [
        "# Plan",
        "- [ ] First item",
        "```md",
        "- [ ] Inside fence must not count",
        "```",
        "- [ ] Second item",
        "- [ ] Third item",
      ].join("\n"),
    );

    const toggledThird = toggleMarkdownCheckbox(src, 2);
    expect(toggledThird).toContain("- [x] Third item");
    expect(toggledThird).toContain("- [ ] First item");
    expect(toggledThird).toContain("- [x] Second item");
    expect(toggledThird).toContain("- [ ] Inside fence must not count");
  });

  it("handles CRLF line endings in checkbox count and toggle while preserving CRLF", () => {
    const src = "- [ ] First\r\n```md\r\n- [ ] Fenced\r\n```\r\n- [x] Second\r\n";
    expect(countMarkdownCheckboxes(src)).toEqual({ checked: 1, total: 2 });
    expect(toggleMarkdownCheckbox(src, 0)).toBe(
      "- [x] First\r\n```md\r\n- [ ] Fenced\r\n```\r\n- [x] Second\r\n",
    );
    expect(toggleMarkdownCheckbox(src, 1)).toBe(
      "- [ ] First\r\n```md\r\n- [ ] Fenced\r\n```\r\n- [ ] Second\r\n",
    );
  });

  it("renders inline mode as the first paragraph without block wrappers or following headings", () => {
    const md = "First **line** with [link](https://tuhdoo.com)\n## Heading\nSecond paragraph\n\n- bullet";
    const html = toHtml(md, { inline: true });
    expect(html).not.toContain("<p");
    expect(html).not.toContain("<div");
    expect(html).not.toContain("Heading");
    expect(html).not.toContain("Second paragraph");
    expect(html).toContain("<strong>line</strong>");
    expect(html).toContain('rel="noopener noreferrer"');

    const noLinks = toHtml(
      "Visit [docs](https://tuhdoo.com), ![fig](https://example.com/a.png), or https://example.com",
      { inline: true, disableLinks: true },
    );
    expect(noLinks).not.toContain("<a ");
    expect(noLinks).toContain("docs");
    expect(noLinks).toContain("fig");
    expect(noLinks).toContain("https://example.com");
  });
});
