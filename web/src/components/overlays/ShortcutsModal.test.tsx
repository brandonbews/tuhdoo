import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ShortcutsModalContent,
  handleShortcutsModalKeyDown,
  type ShortcutsModalKeyEvent,
} from "./ShortcutsModal";

function makeKeyEvent(
  overrides: Partial<ShortcutsModalKeyEvent>,
): ShortcutsModalKeyEvent & { prevented: boolean; stopped: boolean } {
  const ev = {
    key: "?",
    target: null as EventTarget | null,
    prevented: false,
    stopped: false,
    preventDefault() {
      ev.prevented = true;
    },
    stopPropagation() {
      ev.stopped = true;
    },
    ...overrides,
  };
  return ev;
}

describe("ShortcutsModalContent", () => {
  it("renders spotlighted In this view section alongside Anywhere above Other views", () => {
    const html = renderToStaticMarkup(
      <ShortcutsModalContent
        context={{ view: "now", hasRepos: true }}
        titleId="sc-title"
        onClose={() => {}}
      />,
    );

    const spotlightIdx = html.indexOf("In this view — Now");
    const anywhereIdx = html.indexOf("Anywhere");
    const otherIdx = html.indexOf("Other views &amp; pickers");

    expect(spotlightIdx).toBeGreaterThan(-1);
    expect(anywhereIdx).toBeGreaterThan(spotlightIdx);
    expect(otherIdx).toBeGreaterThan(anywhereIdx);
    expect(html).toContain("shortcuts-spotlight");
    expect(html).toContain("Answer the first task that needs you");
  });

  it("renders Active board spotlight with column movement and without duplicate Lists & board section", () => {
    const html = renderToStaticMarkup(
      <ShortcutsModalContent
        context={{ view: "active", activeLayout: "board", hasRepos: true }}
        titleId="sc-title"
        onClose={() => {}}
      />,
    );

    expect(html).toContain("In this view — Active board");
    expect(html).toContain("Move focused card one column");
    expect(html).not.toContain("Lists &amp; board");
  });

  it("renders Task split pane spotlight when splitPaneOpen is true", () => {
    const html = renderToStaticMarkup(
      <ShortcutsModalContent
        context={{ view: "active", activeLayout: "list", splitPaneOpen: true, hasRepos: true }}
        titleId="sc-title"
        onClose={() => {}}
      />,
    );

    expect(html).toContain("In this view — Task split pane");
    expect(html).toContain("Expand to full page");
    expect(html).toContain("Close split pane");
    expect(html).not.toContain("Split pane &amp; task detail");
  });

  it("renders Welcome spotlight and accessible scrollable region on first-run empty state", () => {
    const html = renderToStaticMarkup(
      <ShortcutsModalContent
        context={{ view: "now", hasRepos: false, isWelcome: true }}
        titleId="sc-title"
        onClose={() => {}}
      />,
    );

    const spotlightEnd = html.indexOf("</section>");
    const spotlightHtml = html.slice(0, spotlightEnd);

    expect(spotlightHtml).toContain("In this view — Welcome");
    expect(spotlightHtml).toContain("Attach repository");
    expect(spotlightHtml).not.toContain("Answer the first task that needs you");
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-label="Shortcut reference"');
  });
});

describe("handleShortcutsModalKeyDown", () => {
  it("closes on ? and stops propagation", () => {
    const onClose = vi.fn();
    const ev = makeKeyEvent({ key: "?", shiftKey: true });
    expect(handleShortcutsModalKeyDown(ev, "active", onClose)).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(ev.prevented).toBe(true);
    expect(ev.stopped).toBe(true);
  });

  it("closes on Escape and stops propagation", () => {
    const onClose = vi.fn();
    const ev = makeKeyEvent({ key: "Escape" });
    expect(handleShortcutsModalKeyDown(ev, "active", onClose)).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(ev.prevented).toBe(true);
    expect(ev.stopped).toBe(true);
  });

  it("does not close on ? when typing in an input or textarea", () => {
    const originalHTMLElement = globalThis.HTMLElement;
    class FakeHTMLElement {
      tagName: string;
      isContentEditable = false;
      constructor(tagName: string) {
        this.tagName = tagName;
      }
      closest() {
        return null;
      }
    }
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeHTMLElement;
    try {
      for (const tag of ["INPUT", "TEXTAREA"]) {
        const onClose = vi.fn();
        const ev = makeKeyEvent({
          key: "?",
          shiftKey: true,
          target: new FakeHTMLElement(tag) as unknown as EventTarget,
        });
        expect(handleShortcutsModalKeyDown(ev, "active", onClose)).toBe(false);
        expect(onClose).not.toHaveBeenCalled();
        expect(ev.prevented).toBe(false);
        expect(ev.stopped).toBe(false);
      }
    } finally {
      (globalThis as { HTMLElement?: unknown }).HTMLElement = originalHTMLElement;
    }
  });

  it("ignores ? with modifiers, key repeat, or IME composition and lets ⌘K bubble", () => {
    const onClose = vi.fn();
    for (const patch of [
      { key: "?", metaKey: true },
      { key: "?", ctrlKey: true },
      { key: "?", altKey: true },
      { key: "?", repeat: true },
      { key: "?", isComposing: true },
      { key: "k", metaKey: true },
    ]) {
      const ev = makeKeyEvent(patch);
      expect(handleShortcutsModalKeyDown(ev, "active", onClose)).toBe(false);
      expect(ev.prevented).toBe(false);
      expect(ev.stopped).toBe(false);
    }
    expect(onClose).not.toHaveBeenCalled();
  });
});
