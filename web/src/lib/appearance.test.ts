import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  PACKS,
  REPO_SWATCHES,
  adaptiveAccent,
  applyAppearanceToElement,
  oklabToSrgb,
  parseStoredAppearance,
  validHex,
  type AppearanceState,
  type AppearanceTargetElement,
  type ColorPackId,
  type ResolvedTheme,
} from "./appearance";

const SURFACES = ["--bg-app", "--bg-sidebar", "--bg-surface", "--bg-raised", "--bg-subtle"] as const;
const CANVAS = ["--bg-app", "--bg-surface"] as const;

const MARKS = [
  "--st-inbox",
  "--st-hold",
  "--st-ready",
  "--st-progress",
  "--st-blocked",
  "--st-done",
  "--pri-urgent",
  "--pri-high",
  "--pri-medium",
  "--pri-low",
  "--danger",
  "--warning",
  "--info",
] as const;

const PAIRS: ReadonlyArray<{
  name: string;
  fg: readonly string[];
  on: readonly string[];
  floor: number;
}> = [
  { name: "body", fg: ["--fg-primary"], on: SURFACES, floor: 7 },
  { name: "second", fg: ["--fg-secondary"], on: SURFACES, floor: 7 },
  { name: "muted", fg: ["--fg-muted"], on: SURFACES, floor: 4.5 },
  { name: "subtle", fg: ["--fg-subtle"], on: CANVAS, floor: 4.5 },
  { name: "subtle*", fg: ["--fg-subtle"], on: SURFACES, floor: 4 },
  { name: "accent", fg: ["--accent"], on: SURFACES, floor: 4.5 },
  { name: "on-acc", fg: ["--accent-fg"], on: ["--accent", "--accent-strong"], floor: 4.5 },
  { name: "live", fg: ["--live"], on: SURFACES, floor: 4.5 },
  { name: "marks", fg: MARKS, on: CANVAS, floor: 3 },
];

const EDGE_HEXES = ["#ffe600", "#ffffff", "#000000", "#0b1f5c"] as const;
const MODES: readonly ResolvedTheme[] = ["dark", "light"];
const SWEEP_STEPS = [0, 0x33, 0x66, 0x99, 0xcc, 0xff] as const;

interface CssRule {
  conditions: Array<[string, string]>;
  declarations: Array<[string, string]>;
}

function toRules(selectorList: string, body: string): CssRule[] {
  const declarations = [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(
    (m): [string, string] => [m[1], m[2].trim()],
  );
  return selectorList.split(",").map((selector) => {
    const conditions = [...selector.matchAll(/\[data-([\w-]+)="([^"]*)"\]/g)].map(
      (m): [string, string] => [m[1].replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), m[2]],
    );
    if (selector.trim().replace(/\[[^\]]*\]/g, "") !== ":root") {
      throw new Error(`Expected :root selector, got "${selector.trim()}"`);
    }
    return { conditions, declarations };
  });
}

function parseRootRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let start = 0;
  let prelude = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      if (depth === 0) {
        prelude = text.slice(start, i).trim();
        start = i + 1;
      }
      depth++;
    } else if (text[i] === "}") {
      depth--;
      if (depth === 0) {
        if (!prelude.startsWith("@")) {
          rules.push(...toRules(prelude, text.slice(start, i)));
        }
        start = i + 1;
      }
    }
  }
  return rules;
}

function cascade(
  rules: CssRule[],
  dataset: Record<string, string | undefined>,
  inline: Map<string, string>,
): Map<string, string> {
  const properties = new Map<string, string>();
  rules
    .filter((rule) => rule.conditions.every(([key, value]) => dataset[key] === value))
    .map((rule, order) => ({ rule, order }))
    .sort((a, b) => a.rule.conditions.length - b.rule.conditions.length || a.order - b.order)
    .forEach(({ rule }) => rule.declarations.forEach(([name, value]) => properties.set(name, value)));
  inline.forEach((value, name) => properties.set(name, value));
  return properties;
}

function substituteVars(value: string, properties: Map<string, string>): string {
  let out = value;
  while (out.includes("var(")) {
    out = out.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const resolved = properties.get(name);
      if (resolved === undefined) throw new Error(`${name} is not defined`);
      return resolved;
    });
  }
  return out;
}

const sumOfProducts = (expression: string): number =>
  expression
    .split("+")
    .reduce((sum, term) => sum + term.split("*").reduce((p, f) => p * Number(f), 1), 0);

function parseColor(
  value: string,
  properties: Map<string, string>,
): [number, number, number, number] {
  const v = substituteVars(value, properties).trim();
  let m: RegExpExecArray | null;
  if ((m = /^#([0-9a-f]{6})$/i.exec(v))) {
    return [
      parseInt(m[1].slice(0, 2), 16) / 255,
      parseInt(m[1].slice(2, 4), 16) / 255,
      parseInt(m[1].slice(4, 6), 16) / 255,
      1,
    ];
  }
  if ((m = /^rgba?\(([^()]+)\)$/.exec(v))) {
    const [r, g, b, alpha = 1] = m[1].split(",").map(Number);
    return [r / 255, g / 255, b / 255, alpha];
  }
  if ((m = /^oklch\(([\d.]+) (?:calc\(([^()]+)\)|([\d.]+)) ([\d.]+)\)$/.exec(v))) {
    const chroma = m[2] === undefined ? Number(m[3]) : sumOfProducts(m[2]);
    const hue = (Number(m[4]) * Math.PI) / 180;
    const rgb = oklabToSrgb([Number(m[1]), chroma * Math.cos(hue), chroma * Math.sin(hue)]);
    return [
      Math.min(1, Math.max(0, rgb[0])),
      Math.min(1, Math.max(0, rgb[1])),
      Math.min(1, Math.max(0, rgb[2])),
      1,
    ];
  }
  throw new Error(`Cannot evaluate CSS color "${value}" (${v})`);
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(
  fg: [number, number, number, number],
  bg: [number, number, number, number],
): number {
  if (fg[3] !== 1 || bg[3] !== 1) throw new Error("Contrast pairs must be opaque");
  const [lighter, darker] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const tokensCss = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
const RULES = parseRootRules(tokensCss);

function evaluateTheme(state: Partial<AppearanceState> & { resolved: ResolvedTheme }) {
  const inline = new Map<string, string>();
  const root: AppearanceTargetElement = {
    dataset: {},
    style: {
      setProperty: (name, value) => inline.set(name, value),
      removeProperty: (name) => inline.delete(name),
    },
  };
  const fullState: AppearanceState = {
    ...DEFAULT_APPEARANCE,
    mode: state.resolved,
    pack: (state.pack ?? "signal") as ColorPackId,
    repoTint: state.repoTint ?? "identity",
    repoColor: state.repoColor ?? null,
    resolved: state.resolved,
  };
  applyAppearanceToElement(root, fullState);
  const properties = cascade(RULES, root.dataset, inline);
  const color = (name: string) => parseColor(`var(${name})`, properties);
  const ratios = PAIRS.map((pair) => ({
    name: pair.name,
    floor: pair.floor,
    ratio: Math.min(...pair.fg.flatMap((fg) => pair.on.map((bg) => contrast(color(fg), color(bg))))),
  }));
  return { properties, color, ratios };
}

describe("appearance tokens and contrast floors", () => {
  for (const pack of PACKS) {
    for (const mode of MODES) {
      it(`${pack.id} ${mode} meets all contrast floors and keeps text hierarchy distinct`, () => {
        const { color, ratios } = evaluateTheme({ pack: pack.id, resolved: mode });
        for (const item of ratios) {
          expect(item.ratio, `${pack.id} ${mode} ${item.name}`).toBeGreaterThanOrEqual(item.floor);
        }

        const lPrimary = luminance(color("--fg-primary"));
        const lSecondary = luminance(color("--fg-secondary"));
        const lMuted = luminance(color("--fg-muted"));
        const lSubtle = luminance(color("--fg-subtle"));
        if (mode === "dark") {
          expect(lPrimary).toBeGreaterThan(lSecondary);
          expect(lSecondary).toBeGreaterThan(lMuted);
          expect(lMuted).toBeGreaterThan(lSubtle);
        } else {
          expect(lPrimary).toBeLessThan(lSecondary);
          expect(lSecondary).toBeLessThan(lMuted);
          expect(lMuted).toBeLessThan(lSubtle);
        }
      });
    }
  }

  for (const hex of [...EDGE_HEXES, ...REPO_SWATCHES.map((s) => s.hex)]) {
    for (const mode of MODES) {
      it(`adaptive tint for ${hex} in ${mode} meets all contrast floors`, () => {
        const { properties, ratios } = evaluateTheme({
          resolved: mode,
          repoTint: "adaptive",
          repoColor: hex,
        });
        for (const item of ratios) {
          expect(item.ratio, `adaptive ${hex} ${mode} ${item.name}`).toBeGreaterThanOrEqual(
            item.floor,
          );
        }
        expect(properties.get("--live")).toBe(mode === "dark" ? "#2fe884" : "#0a7a44");
      });
    }
  }

  it("supports both #RGB and #RRGGBB repo colors", () => {
    expect(validHex("#f0a")).toBe(true);
    expect(validHex("#10b981")).toBe(true);
    expect(validHex("10b981")).toBe(false);
    expect(validHex("#12345")).toBe(false);

    expect(adaptiveAccent("#ff0", "dark")).toEqual(adaptiveAccent("#ffff00", "dark"));
    expect(adaptiveAccent("#000", "light")).toEqual(adaptiveAccent("#000000", "light"));
    expect(adaptiveAccent("#fff", "light")).toEqual(adaptiveAccent("#ffffff", "light"));
  });

  it("passes contrast floors across the 6-step sRGB sweep in both modes", () => {
    for (const mode of MODES) {
      for (const r of SWEEP_STEPS) {
        for (const g of SWEEP_STEPS) {
          for (const b of SWEEP_STEPS) {
            const hex =
              "#" + [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("");
            const { ratios } = evaluateTheme({
              resolved: mode,
              repoTint: "adaptive",
              repoColor: hex,
            });
            for (const item of ratios) {
              expect(item.ratio, `sweep ${hex} ${mode} ${item.name}`).toBeGreaterThanOrEqual(
                item.floor,
              );
            }
          }
        }
      }
    }
  });

  it("falls back safely when stored appearance is malformed or unsupported", () => {
    expect(parseStoredAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(parseStoredAppearance("not-json")).toEqual(DEFAULT_APPEARANCE);
    expect(
      parseStoredAppearance(
        JSON.stringify({ mode: "weird", pack: "amber", font: "toString", density: 5, repoTint: "x" }),
      ),
    ).toEqual(DEFAULT_APPEARANCE);
    expect(
      parseStoredAppearance(
        JSON.stringify({
          mode: "light",
          pack: "paper",
          font: "editorial",
          density: "compact",
          repoTint: "adaptive",
        }),
      ),
    ).toEqual({
      mode: "light",
      pack: "paper",
      font: "editorial",
      density: "compact",
      repoTint: "adaptive",
    });
  });
});
