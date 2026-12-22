import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AppearanceState } from "../../lib/appearance";
import { Sidebar } from "./Sidebar";

const BASE_APPEARANCE: AppearanceState = {
  pack: "signal",
  mode: "dark",
  resolved: "dark",
  font: "system",
  density: "default",
  repoTint: "identity",
  repoColor: null,
};

function renderSidebar(overrides?: {
  collapsed?: boolean;
  isTablet?: boolean;
  drawerOpen?: boolean;
}) {
  return renderToStaticMarkup(
    <Sidebar
      route={{ kind: "now" }}
      repos={[]}
      epics={[]}
      tasks={[]}
      scope="all"
      repoSwitcherOpen={false}
      onRepoSwitcherOpenChange={() => {}}
      offline={false}
      collapsed={overrides?.collapsed ?? false}
      isTablet={overrides?.isTablet ?? false}
      drawerOpen={overrides?.drawerOpen ?? false}
      drawerTrigger={null}
      onCloseDrawer={() => {}}
      appearance={BASE_APPEARANCE}
      onNavigate={() => {}}
      onSelectScope={() => {}}
      onOpenSync={() => {}}
      onOpenAppearance={() => {}}
      onOpenAttachRepo={() => {}}
      onRetryConnect={() => {}}
      onToggleCollapse={() => {}}
    />,
  );
}

describe("Sidebar footer utility bar", () => {
  it("renders Appearance, Settings, and Collapse controls without a duplicate shortcuts trigger", () => {
    const html = renderSidebar();

    const appearanceIdx = html.indexOf('aria-label="Appearance"');
    const settingsIdx = html.indexOf('aria-label="Settings"');
    const collapseIdx = html.indexOf('aria-label="Collapse sidebar"');

    expect(appearanceIdx).toBeGreaterThan(-1);
    expect(settingsIdx).toBeGreaterThan(appearanceIdx);
    expect(collapseIdx).toBeGreaterThan(settingsIdx);
    expect(html).not.toContain('aria-label="Keyboard shortcuts"');
  });

  it("marks the sidebar inert when collapsed", () => {
    const html = renderSidebar({ collapsed: true });
    expect(html).toMatch(/<aside[^>]*inert=""/);
    expect(html).not.toContain('aria-label="Keyboard shortcuts"');
  });

  it("handles tablet drawer open and closed states cleanly without duplicating shortcuts", () => {
    const openHtml = renderSidebar({ isTablet: true, drawerOpen: true });
    expect(openHtml).not.toMatch(/<aside[^>]*inert=/);
    expect(openHtml).not.toContain('aria-label="Keyboard shortcuts"');

    const closedHtml = renderSidebar({ isTablet: true, drawerOpen: false });
    expect(closedHtml).toMatch(/<aside[^>]*inert=""/);
  });
});
