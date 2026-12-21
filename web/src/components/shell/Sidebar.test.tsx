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
  shortcutsOpen?: boolean;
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
      onOpenShortcuts={() => {}}
      shortcutsOpen={overrides?.shortcutsOpen ?? false}
      onOpenAttachRepo={() => {}}
      onRetryConnect={() => {}}
      onToggleCollapse={() => {}}
    />,
  );
}

describe("Sidebar desktop shortcuts trigger", () => {
  it("renders a keyboard shortcuts icon button in the footer utility bar beside theme and collapse controls", () => {
    const html = renderSidebar();

    const appearanceIdx = html.indexOf('aria-label="Appearance"');
    const shortcutsIdx = html.indexOf('aria-label="Keyboard shortcuts"');
    const settingsIdx = html.indexOf('aria-label="Settings"');
    const collapseIdx = html.indexOf('aria-label="Collapse sidebar"');

    expect(appearanceIdx).toBeGreaterThan(-1);
    expect(shortcutsIdx).toBeGreaterThan(appearanceIdx);
    expect(settingsIdx).toBeGreaterThan(shortcutsIdx);
    expect(collapseIdx).toBeGreaterThan(settingsIdx);
    expect(html).toContain('aria-label="Keyboard shortcuts"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("marks the shortcuts button active and expanded while ShortcutsModal is open", () => {
    const html = renderSidebar({ shortcutsOpen: true });

    expect(html).toMatch(
      /class="icon-btn active"[^>]*aria-label="Keyboard shortcuts"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"/,
    );
  });

  it("marks the sidebar inert when collapsed", () => {
    const html = renderSidebar({ collapsed: true });
    expect(html).toMatch(/<aside[^>]*inert=""/);
  });

  it("handles tablet drawer open and closed states cleanly", () => {
    const openHtml = renderSidebar({ isTablet: true, drawerOpen: true });
    expect(openHtml).not.toMatch(/<aside[^>]*inert=/);
    expect(openHtml).toContain('aria-label="Keyboard shortcuts"');

    const closedHtml = renderSidebar({ isTablet: true, drawerOpen: false });
    expect(closedHtml).toMatch(/<aside[^>]*inert=""/);
  });
});
