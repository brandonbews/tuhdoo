export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";
export type ColorPackId = "signal" | "slate" | "paper";
export type FontProfileId = "system" | "geometric" | "editorial" | "technical";
export type DensityId = "compact" | "default" | "comfortable";
export type RepoTintMode = "identity" | "adaptive";

export interface ColorPackSpec {
  id: ColorPackId;
  name: string;
  tagline: string;
  dark: { bg: string; surface: string; accent: string; fg: string };
  light: { bg: string; surface: string; accent: string; fg: string };
}

export interface FontProfileSpec {
  id: FontProfileId;
  name: string;
  sample: string;
  tagline: string;
}

export interface DensitySpec {
  id: DensityId;
  name: string;
  row: string;
}

export interface RepoSwatchSpec {
  id: string;
  name: string;
  hex: string;
}

export interface PersistedAppearance {
  mode: AppearanceMode;
  pack: ColorPackId;
  font: FontProfileId;
  density: DensityId;
  repoTint: RepoTintMode;
}

export interface AppearanceState extends PersistedAppearance {
  repoColor: string | null;
  resolved: ResolvedTheme;
}

export interface AppearanceTargetElement {
  dataset: Record<string, string | undefined>;
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

export const APPEARANCE_STORAGE_KEY = "tuhdoo.appearance.v1";

export const PACKS: readonly ColorPackSpec[] = [
  {
    id: "signal",
    name: "Signal",
    tagline: "Brand emerald on obsidian & alpine",
    dark: { bg: "#0a0c0b", surface: "#121614", accent: "#2fe884", fg: "#edf2ee" },
    light: { bg: "#ffffff", surface: "#f6f8f6", accent: "#0a7a44", fg: "#131814" },
  },
  {
    id: "slate",
    name: "Slate",
    tagline: "Cool neutrals + electric indigo",
    dark: { bg: "#0d0e10", surface: "#15161a", accent: "#7c8aff", fg: "#ecedee" },
    light: { bg: "#ffffff", surface: "#f7f8f9", accent: "#4f46e5", fg: "#14171f" },
  },
  {
    id: "paper",
    name: "Paper",
    tagline: "Warm parchment & espresso + botanical",
    dark: { bg: "#141311", surface: "#1d1c19", accent: "#4ee38a", fg: "#eeebe6" },
    light: { bg: "#fbfaf7", surface: "#f4f1eb", accent: "#0f7645", fg: "#1d1c1a" },
  },
];

export const FONTS: readonly FontProfileSpec[] = [
  { id: "system", name: "System Sans", sample: "SF Pro / Inter", tagline: "Crisp native UI precision" },
  { id: "geometric", name: "Geometric", sample: "Plus Jakarta Sans + Avenir Next", tagline: "Expressive headings, clean UI" },
  { id: "editorial", name: "Editorial", sample: "New York + Sans", tagline: "Serif titles & specs, crisp chrome" },
  { id: "technical", name: "Technical", sample: "SF Mono / Menlo", tagline: "Instrument-grade monospace UI" },
];

export const DENSITIES: readonly DensitySpec[] = [
  { id: "compact", name: "Compact", row: "32px" },
  { id: "default", name: "Default", row: "38px" },
  { id: "comfortable", name: "Comfortable", row: "44px" },
];

export const REPO_SWATCHES: readonly RepoSwatchSpec[] = [
  { id: "emerald", name: "Emerald", hex: "#10b981" },
  { id: "violet", name: "Violet", hex: "#a855f7" },
  { id: "sky", name: "Sky", hex: "#0ea5e9" },
  { id: "indigo", name: "Indigo", hex: "#6366f1" },
  { id: "amber", name: "Amber", hex: "#f59e0b" },
  { id: "rose", name: "Rose", hex: "#f43f5e" },
  { id: "teal", name: "Teal", hex: "#14b8a6" },
  { id: "coral", name: "Coral", hex: "#f97316" },
];

export const DEFAULT_APPEARANCE: PersistedAppearance = {
  mode: "system",
  pack: "signal",
  font: "system",
  density: "default",
  repoTint: "identity",
};

const VALID_MODES = new Set<string>(["system", "light", "dark"]);
const VALID_PACKS = new Set<string>(PACKS.map((p) => p.id));
const VALID_FONTS = new Set<string>(FONTS.map((f) => f.id));
const VALID_DENSITIES = new Set<string>(DENSITIES.map((d) => d.id));
const VALID_TINTS = new Set<string>(["identity", "adaptive"]);

export function isValidMode(v: unknown): v is AppearanceMode {
  return typeof v === "string" && VALID_MODES.has(v);
}

export function isValidPack(v: unknown): v is ColorPackId {
  return typeof v === "string" && VALID_PACKS.has(v);
}

export function isValidFont(v: unknown): v is FontProfileId {
  return typeof v === "string" && VALID_FONTS.has(v);
}

export function isValidDensity(v: unknown): v is DensityId {
  return typeof v === "string" && VALID_DENSITIES.has(v);
}

export function isValidRepoTint(v: unknown): v is RepoTintMode {
  return typeof v === "string" && VALID_TINTS.has(v);
}

export function validHex(v: unknown): v is string {
  return typeof v === "string" && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim());
}

const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

const linearToSrgb = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;

export function srgbToOklab([red, green, blue]: [number, number, number]): [number, number, number] {
  const r = srgbToLinear(red);
  const g = srgbToLinear(green);
  const b = srgbToLinear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToSrgb([lightness, a, b]: [number, number, number]): [number, number, number] {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export function hexToSrgb(hex: string): [number, number, number] {
  const digits = hex.trim().slice(1);
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

function srgbToHex(rgb: [number, number, number]): string {
  return (
    "#" +
    rgb
      .map((c) =>
        Math.round(Math.min(1, Math.max(0, c)) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

const GAMUT_SLACK = 0.0005;
const inSrgbGamut = (rgb: [number, number, number]): boolean =>
  rgb.every((c) => c >= -GAMUT_SLACK && c <= 1 + GAMUT_SLACK);

export function oklchToHex(lightness: number, chroma: number, hueRadians: number): string {
  const at = (c: number) =>
    oklabToSrgb([lightness, c * Math.cos(hueRadians), c * Math.sin(hueRadians)]);
  if (inSrgbGamut(at(chroma))) return srgbToHex(at(chroma));
  let inside = 0;
  let outside = chroma;
  for (let i = 0; i < 20; i++) {
    const mid = (inside + outside) / 2;
    if (inSrgbGamut(at(mid))) inside = mid;
    else outside = mid;
  }
  return srgbToHex(at(inside));
}

const ADAPTIVE_ACCENT_LIGHTNESS: Record<
  ResolvedTheme,
  { min: number; max: number; strongShift: number }
> = {
  dark: { min: 0.68, max: 1, strongShift: 0.07 },
  light: { min: 0, max: 0.51, strongShift: -0.08 },
};

export function hexToOklch(hex: string): { lightness: number; chroma: number; hue: number } {
  const [lightness, a, b] = srgbToOklab(hexToSrgb(hex));
  return { lightness, chroma: Math.hypot(a, b), hue: Math.atan2(b, a) };
}

export function adaptiveAccent(hex: string, theme: ResolvedTheme): { accent: string; strong: string } {
  const { lightness, chroma, hue } = hexToOklch(hex);
  const { min, max, strongShift } = ADAPTIVE_ACCENT_LIGHTNESS[theme];
  const clamped = Math.min(max, Math.max(min, lightness));
  const strong = Math.min(1, Math.max(0, clamped + strongShift));
  return {
    accent: oklchToHex(clamped, chroma, hue),
    strong: oklchToHex(strong, chroma, hue),
  };
}

const REPO_CSS_PROPERTY_NAMES = [
  "--repo-color",
  "--repo-hue",
  "--repo-chroma",
  "--repo-adaptive-accent",
  "--repo-adaptive-accent-strong",
] as const;

export function repoColorCssProperties(
  hex: string,
  theme: ResolvedTheme,
): Record<(typeof REPO_CSS_PROPERTY_NAMES)[number], string> {
  const { chroma, hue } = hexToOklch(hex);
  const derived = adaptiveAccent(hex, theme);
  return {
    "--repo-color": hex,
    "--repo-hue": (((hue * 180) / Math.PI + 360) % 360).toFixed(2),
    "--repo-chroma": chroma.toFixed(4),
    "--repo-adaptive-accent": derived.accent,
    "--repo-adaptive-accent-strong": derived.strong,
  };
}

export function resolveMode(mode: AppearanceMode): ResolvedTheme {
  if (mode === "dark" || mode === "light") return mode;
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
  } catch {
    // matchMedia unavailable
  }
  return "dark";
}

export function parseStoredAppearance(raw: string | null): PersistedAppearance {
  if (!raw) return { ...DEFAULT_APPEARANCE };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_APPEARANCE };
    return {
      mode: isValidMode(parsed.mode) ? parsed.mode : DEFAULT_APPEARANCE.mode,
      pack: isValidPack(parsed.pack) ? parsed.pack : DEFAULT_APPEARANCE.pack,
      font: isValidFont(parsed.font) ? parsed.font : DEFAULT_APPEARANCE.font,
      density: isValidDensity(parsed.density) ? parsed.density : DEFAULT_APPEARANCE.density,
      repoTint: isValidRepoTint(parsed.repoTint) ? parsed.repoTint : DEFAULT_APPEARANCE.repoTint,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function applyAppearanceToElement(
  root: AppearanceTargetElement,
  state: AppearanceState,
): void {
  root.dataset.theme = state.resolved;
  root.dataset.mode = state.mode;
  root.dataset.pack = state.pack;
  root.dataset.font = state.font;
  root.dataset.density = state.density;
  root.dataset.repoTint = state.repoTint;

  if (state.repoColor) {
    root.dataset.hasRepoColor = "1";
    const props = repoColorCssProperties(state.repoColor, state.resolved);
    for (const name of REPO_CSS_PROPERTY_NAMES) {
      root.style.setProperty(name, props[name]);
    }
  } else {
    delete root.dataset.hasRepoColor;
    for (const name of REPO_CSS_PROPERTY_NAMES) {
      root.style.removeProperty(name);
    }
  }
}

type Listener = (state: AppearanceState) => void;

let initialized = false;
let current: PersistedAppearance = { ...DEFAULT_APPEARANCE };
let activeRepoColor: string | null = null;
let snapshot: AppearanceState = {
  ...DEFAULT_APPEARANCE,
  repoColor: null,
  resolved: "dark",
};
const listeners = new Set<Listener>();

function rebuildSnapshot(): AppearanceState {
  snapshot = {
    ...current,
    repoColor: activeRepoColor,
    resolved: resolveMode(current.mode),
  };
  return snapshot;
}

function applyToDom(): void {
  if (typeof document !== "undefined") {
    applyAppearanceToElement(document.documentElement, snapshot);
  }
}

function notify(): void {
  listeners.forEach((fn) => fn(snapshot));
}

export function initAppearance(): AppearanceState {
  if (initialized) return snapshot;
  initialized = true;
  if (typeof localStorage !== "undefined") {
    try {
      current = parseStoredAppearance(localStorage.getItem(APPEARANCE_STORAGE_KEY));
    } catch {
      current = { ...DEFAULT_APPEARANCE };
    }
  }
  rebuildSnapshot();
  applyToDom();

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener("change", () => {
        if (current.mode === "system") {
          rebuildSnapshot();
          applyToDom();
          notify();
        }
      });
    } catch {
      // matchMedia listener unsupported
    }
  }
  return snapshot;
}

export function getAppearance(): AppearanceState {
  if (!initialized) initAppearance();
  return snapshot;
}

export function setAppearance(patch: Partial<PersistedAppearance>): AppearanceState {
  if (!initialized) initAppearance();
  const next: PersistedAppearance = {
    mode: isValidMode(patch.mode) ? patch.mode : current.mode,
    pack: isValidPack(patch.pack) ? patch.pack : current.pack,
    font: isValidFont(patch.font) ? patch.font : current.font,
    density: isValidDensity(patch.density) ? patch.density : current.density,
    repoTint: isValidRepoTint(patch.repoTint) ? patch.repoTint : current.repoTint,
  };
  current = next;
  rebuildSnapshot();
  applyToDom();
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(current));
    } catch {
      // ignore storage errors
    }
  }
  notify();
  return snapshot;
}

export function setActiveRepoColor(hex: string | null): AppearanceState {
  if (!initialized) initAppearance();
  const normalized = validHex(hex) ? hex.trim() : null;
  if (normalized === activeRepoColor) return snapshot;
  activeRepoColor = normalized;
  rebuildSnapshot();
  applyToDom();
  notify();
  return snapshot;
}

export function subscribeAppearance(fn: Listener): () => void {
  if (!initialized) initAppearance();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
