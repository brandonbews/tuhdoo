import { createElement, Fragment, type ReactNode } from "react";

export interface MarkdownRenderOptions {
  inline?: boolean;
  disableLinks?: boolean;
  onToggleCheckbox?: (checkboxIndex: number, nextChecked: boolean) => void;
  checkboxesDisabled?: boolean;
}

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function sanitizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/[\u0000-\u001f\u007f]+/g, "");
  const colonIdx = normalized.indexOf(":");
  if (colonIdx === -1) return null;
  const scheme = normalized.slice(0, colonIdx + 1).toLowerCase();
  if (!ALLOWED_PROTOCOLS.has(scheme)) return null;
  try {
    const parsed = new URL(normalized);
    return ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? normalized : null;
  } catch {
    return null;
  }
}

export function isSafeLinkUrl(raw: string): boolean {
  return sanitizeSafeUrl(raw) !== null;
}

function renderSafeAnchor(
  key: string,
  href: string,
  label: ReactNode,
  disableLinks?: boolean,
): ReactNode {
  if (disableLinks) {
    return createElement(Fragment, { key }, label);
  }
  const safeHref = sanitizeSafeUrl(href);
  if (!safeHref) {
    return createElement(Fragment, { key }, label);
  }
  return createElement(
    "a",
    {
      key,
      href: safeHref,
      target: "_blank",
      rel: "noopener noreferrer",
      className: "md-link",
    },
    label,
  );
}

function findClosingBracket(src: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      i++;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingParen(src: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      i++;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseInline(
  text: string,
  keyPrefix: string,
  disableLinks?: boolean,
): ReactNode[] {
  const out: ReactNode[] = [];
  let buf = "";
  let i = 0;
  let tok = 0;

  const flush = () => {
    if (buf) {
      out.push(buf);
      buf = "";
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Escaped punctuation
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~]/.test(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    // Inline code `...`
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push(
          createElement("code", { key: `${keyPrefix}-c-${tok++}`, className: "md-code" }, text.slice(i + 1, end)),
        );
        i = end + 1;
        continue;
      }
    }

    // Image ![alt](url) -> rendered as a safe link so nothing is fetched externally
    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const alt = text.slice(i + 2, closeBracket).trim();
          const url = text.slice(closeBracket + 2, closeParen).trim();
          flush();
          const label = alt || url;
          out.push(renderSafeAnchor(`${keyPrefix}-img-${tok++}`, url, label, disableLinks));
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Link [label](url)
    if (ch === "[") {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const labelRaw = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen).trim();
          flush();
          const id = `${keyPrefix}-a-${tok++}`;
          const labelNodes = parseInline(labelRaw, id, disableLinks);
          if (isSafeLinkUrl(url)) {
            out.push(renderSafeAnchor(id, url, labelNodes, disableLinks));
          } else {
            out.push(createElement(Fragment, { key: id }, labelNodes));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if ((ch === "*" && text[i + 1] === "*") || (ch === "_" && text[i + 1] === "_")) {
      const delim = ch + ch;
      const end = text.indexOf(delim, i + 2);
      if (end > i + 2) {
        flush();
        const id = `${keyPrefix}-b-${tok++}`;
        out.push(
          createElement("strong", { key: id }, parseInline(text.slice(i + 2, end), id, disableLinks)),
        );
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._ (avoid mid-word underscores like foo_bar_baz)
    if (ch === "*" || (ch === "_" && (i === 0 || /\s|[([{"']/.test(text[i - 1])))) {
      let end = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\" && j + 1 < text.length) {
          j++;
          continue;
        }
        if (text[j] === ch && text[j + 1] !== ch) {
          if (ch === "_" && j + 1 < text.length && /\w/.test(text[j + 1])) {
            continue;
          }
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        flush();
        const id = `${keyPrefix}-i-${tok++}`;
        out.push(
          createElement("em", { key: id }, parseInline(text.slice(i + 1, end), id, disableLinks)),
        );
        i = end + 1;
        continue;
      }
    }

    // Bare autolink http(s)://... or mailto:...
    if (
      (text.startsWith("https://", i) ||
        text.startsWith("http://", i) ||
        text.startsWith("mailto:", i)) &&
      (i === 0 || /[\s(]/.test(text[i - 1]))
    ) {
      let end = i;
      while (end < text.length && !/[\s<>"'`)\]]/.test(text[end])) {
        end++;
      }
      while (end > i && /[.,;:!?]$/.test(text.slice(i, end))) {
        end--;
      }
      const candidate = text.slice(i, end);
      if (isSafeLinkUrl(candidate)) {
        flush();
        out.push(renderSafeAnchor(`${keyPrefix}-u-${tok++}`, candidate, candidate, disableLinks));
        i = end;
        continue;
      }
    }

    buf += ch;
    i++;
  }

  flush();
  return out;
}

const TASK_ITEM_RE = /^(\s*[-*+]\s+)\[([ xX])\](\s+.*)$/;
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/;
const ORDERED_ITEM_RE = /^\s*\d+\.\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```(.*)$/;

/**
 * Rewrites only the target task-list checkbox (0-based index among all non-fenced
 * task-list items in the source Markdown), preserving every other line verbatim.
 */
export function toggleMarkdownCheckbox(source: string, targetIndex: number): string {
  if (targetIndex < 0) return source;
  const lines = source.split("\n");
  let inFence = false;
  let seen = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const hasCr = rawLine.endsWith("\r");
    const line = hasCr ? rawLine.slice(0, -1) : rawLine;
    if (FENCE_RE.test(line.trimStart())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const match = line.match(TASK_ITEM_RE);
    if (!match) continue;
    if (seen === targetIndex) {
      const nextMark = match[2].toLowerCase() === "x" ? " " : "x";
      lines[i] = `${match[1]}[${nextMark}]${match[3]}${hasCr ? "\r" : ""}`;
      return lines.join("\n");
    }
    seen++;
  }

  return source;
}

export function countMarkdownCheckboxes(source: string): { checked: number; total: number } {
  const lines = source.split("\n");
  let inFence = false;
  let checked = 0;
  let total = 0;
  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (FENCE_RE.test(line.trimStart())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(TASK_ITEM_RE);
    if (match) {
      total++;
      if (match[2].toLowerCase() === "x") checked++;
    }
  }
  return { checked, total };
}

function extractFirstParagraphInline(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const collected: string[] = [];
  let inFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (FENCE_RE.test(trimmed)) {
      if (collected.length > 0) break;
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!trimmed) {
      if (collected.length > 0) break;
      continue;
    }
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      if (collected.length === 0) collected.push(heading[2].trim());
      break;
    }
    const quote = trimmed.match(BLOCKQUOTE_RE);
    if (quote) {
      collected.push(quote[1].trim());
      continue;
    }
    const task = rawLine.match(TASK_ITEM_RE);
    if (task) {
      if (collected.length === 0) collected.push(task[3].trim());
      break;
    }
    const ul = rawLine.match(UNORDERED_ITEM_RE);
    if (ul) {
      if (collected.length === 0) collected.push(ul[1].trim());
      break;
    }
    const ol = rawLine.match(ORDERED_ITEM_RE);
    if (ol) {
      if (collected.length === 0) collected.push(ol[1].trim());
      break;
    }
    collected.push(trimmed);
  }

  return collected.join(" ");
}

export function renderMarkdown(source: string, options: MarkdownRenderOptions = {}): ReactNode {
  if (!source || !source.trim()) return null;

  if (options.inline) {
    const first = extractFirstParagraphInline(source);
    if (!first) return null;
    return createElement(Fragment, null, parseInline(first, "inl", options.disableLinks));
  }

  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;
  let checkboxIdx = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.trimStart().match(FENCE_RE);
    if (fence) {
      const rawLang = fence[1].trim();
      const lang = /^[a-z0-9_+-]+$/i.test(rawLang) ? rawLang : "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i].trimStart())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        createElement(
          "pre",
          { key: `b-${blockKey++}`, className: "md-pre" },
          createElement(
            "code",
            {
              className: lang ? `md-code-block language-${lang}` : "md-code-block",
            },
            codeLines.join("\n"),
          ),
        ),
      );
      continue;
    }

    // Heading
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1].length));
      const tag = `h${level}`;
      const key = `b-${blockKey++}`;
      blocks.push(
        createElement(
          tag,
          { key, className: `md-h md-h${level}` },
          parseInline(heading[2].trim(), key, options.disableLinks),
        ),
      );
      i++;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i].trim())) {
        const m = lines[i].trim().match(BLOCKQUOTE_RE);
        quoteLines.push(m ? m[1] : "");
        i++;
      }
      const key = `b-${blockKey++}`;
      blocks.push(
        createElement(
          "blockquote",
          { key, className: "md-blockquote" },
          renderMarkdown(quoteLines.join("\n"), {
            checkboxesDisabled: options.checkboxesDisabled,
          }),
        ),
      );
      continue;
    }

    // Unordered or task list
    if (TASK_ITEM_RE.test(line) || UNORDERED_ITEM_RE.test(line)) {
      const items: ReactNode[] = [];
      let hasTaskItems = false;
      const listKey = `b-${blockKey++}`;

      while (i < lines.length && (TASK_ITEM_RE.test(lines[i]) || UNORDERED_ITEM_RE.test(lines[i]))) {
        const currentLine = lines[i];
        const taskMatch = currentLine.match(TASK_ITEM_RE);
        const itemKey = `${listKey}-li-${items.length}`;
        if (taskMatch) {
          hasTaskItems = true;
          const idx = checkboxIdx++;
          const checked = taskMatch[2].toLowerCase() === "x";
          const content = taskMatch[3].trim();
          const interactive = Boolean(options.onToggleCheckbox) && !options.checkboxesDisabled;
          items.push(
            createElement(
              "li",
              { key: itemKey, className: `md-task-item${checked ? " is-checked" : ""}` },
              createElement(
                "label",
                { className: "md-task-label" },
                createElement("input", {
                  type: "checkbox",
                  className: "md-task-checkbox",
                  checked,
                  disabled: !interactive,
                  onChange: interactive
                    ? () => options.onToggleCheckbox?.(idx, !checked)
                    : undefined,
                }),
                createElement(
                  "span",
                  { className: "md-task-text" },
                  parseInline(content, itemKey, options.disableLinks),
                ),
              ),
            ),
          );
        } else {
          const ulMatch = currentLine.match(UNORDERED_ITEM_RE);
          items.push(
            createElement(
              "li",
              { key: itemKey },
              parseInline(ulMatch ? ulMatch[1] : currentLine, itemKey, options.disableLinks),
            ),
          );
        }
        i++;
      }

      blocks.push(
        createElement(
          "ul",
          { key: listKey, className: hasTaskItems ? "md-list md-task-list" : "md-list" },
          items,
        ),
      );
      continue;
    }

    // Ordered list
    if (ORDERED_ITEM_RE.test(line)) {
      const items: ReactNode[] = [];
      const listKey = `b-${blockKey++}`;
      while (i < lines.length && ORDERED_ITEM_RE.test(lines[i])) {
        const m = lines[i].match(ORDERED_ITEM_RE);
        const itemKey = `${listKey}-li-${items.length}`;
        items.push(
          createElement("li", { key: itemKey }, parseInline(m ? m[1] : lines[i], itemKey, options.disableLinks)),
        );
        i++;
      }
      blocks.push(createElement("ol", { key: listKey, className: "md-list md-ol" }, items));
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        FENCE_RE.test(cur.trimStart()) ||
        HEADING_RE.test(curTrim) ||
        BLOCKQUOTE_RE.test(curTrim) ||
        TASK_ITEM_RE.test(cur) ||
        UNORDERED_ITEM_RE.test(cur) ||
        ORDERED_ITEM_RE.test(cur)
      ) {
        break;
      }
      paraLines.push(curTrim);
      i++;
    }
    const key = `b-${blockKey++}`;
    blocks.push(
      createElement("p", { key, className: "md-p" }, parseInline(paraLines.join(" "), key, options.disableLinks)),
    );
  }

  return createElement("div", { className: "md-prose" }, blocks);
}
