import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RepoBadge } from "./RepoBadge";

describe("RepoBadge display names", () => {
  it("renders bare name with full owner/repo tooltip when shortened", () => {
    const repos = [
      { id: "r1", name: "brandonbews/tuhdoo" },
      { id: "r2", name: "acme/docs" },
    ];
    const html = renderToStaticMarkup(
      <RepoBadge
        repo={{ id: "r1", name: "brandonbews/tuhdoo", prefix: "TUH", color: "#10b981" }}
        allRepos={repos}
      />,
    );

    expect(html).toContain('title="brandonbews/tuhdoo"');
    expect(html).toContain('<span class="truncate">tuhdoo</span>');
  });

  it("falls back to full name without redundant tooltip when bare names collide", () => {
    const repos = [
      { id: "r1", name: "brandonbews/api" },
      { id: "r2", name: "acme/API" },
    ];
    const html = renderToStaticMarkup(
      <RepoBadge
        repo={{ id: "r1", name: "brandonbews/api", prefix: "API", color: "#10b981" }}
        allRepos={repos}
      />,
    );

    expect(html).not.toContain("title=");
    expect(html).toContain('<span class="truncate">brandonbews/api</span>');
  });

  it("strips owner prefix when allRepos is omitted and honors explicit displayName overrides", () => {
    const fallbackHtml = renderToStaticMarkup(
      <RepoBadge repo={{ name: "brandonbews/tuhdoo", prefix: "TUH", color: "#10b981" }} />,
    );
    expect(fallbackHtml).toContain('title="brandonbews/tuhdoo"');
    expect(fallbackHtml).toContain('<span class="truncate">tuhdoo</span>');

    const overrideHtml = renderToStaticMarkup(
      <RepoBadge
        repo={{ id: "r1", name: "brandonbews/api", prefix: "API", color: "#10b981" }}
        displayName="brandonbews/api"
      />,
    );
    expect(overrideHtml).not.toContain("title=");
    expect(overrideHtml).toContain('<span class="truncate">brandonbews/api</span>');
  });
});
