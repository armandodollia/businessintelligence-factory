/**
 * The theme: one JSON file per theme under `web/public/themes/` (served at `/themes/<id>.json`) is the only
 * home of every colour, type, spacing, radius, border, size, breakpoint, shadow and motion value. It is
 * read at runtime and turned into CSS custom properties, so editing the served file re-themes the app on
 * the next page load without a rebuild (docs/ui/theming.md).
 *
 * `tokens` hold the values every colour scheme shares; `schemes.light` and `schemes.dark` hold the rest.
 * A nested key becomes one variable: `schemes.light.color.inkSoft` is `--color-ink-soft`.
 */
import { useCallback, useEffect, useState } from 'react';
import bundledDefault from '../../public/themes/survey.json';

type TokenTree = { [key: string]: string | number | TokenTree };

export interface ThemeFile {
  name: string;
  description?: string;
  tokens: TokenTree;
  schemes: { light: TokenTree; dark: TokenTree };
}

export type ColorMode = 'system' | 'light' | 'dark';
export const COLOR_MODES: ColorMode[] = ['system', 'light', 'dark'];

/** Where the theme files are served from. */
export const THEMES_PATH = '/themes';
const STYLE_ID = 'bif-theme';
const PREF_THEME = 'bif.theme';
const PREF_MODE = 'bif.mode';

/** The theme built into the bundle: the same file as `/themes/survey.json`, used until (or when) the served one cannot be read. */
export const DEFAULT_THEME = bundledDefault as ThemeFile;

const KEY = /^[A-Za-z0-9]+$/;
/** A value may not close the declaration or the rule it sits in, nor open markup. */
const UNSAFE_VALUE = /[{};<>]/;

const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** `{ color: { inkSoft: '#000' } }` → `{ '--color-ink-soft': '#000' }`. */
export function flattenTokens(tree: TokenTree, prefix = '-'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tree)) {
    const name = `${prefix}-${kebab(key)}`;
    if (typeof value === 'object') Object.assign(out, flattenTokens(value, name));
    else out[name] = String(value);
  }
  return out;
}

function isTree(x: unknown): x is TokenTree {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  return Object.entries(x).every(
    ([k, v]) => KEY.test(k) && (typeof v === 'number' || (typeof v === 'string' && !UNSAFE_VALUE.test(v)) || isTree(v)),
  );
}

/** The problem with a parsed theme file, or null when it can be used. */
export function themeProblem(x: unknown): string | null {
  if (typeof x !== 'object' || x === null) return 'not a JSON object';
  const t = x as Partial<ThemeFile>;
  if (typeof t.name !== 'string') return '"name" is missing';
  if (!isTree(t.tokens)) return '"tokens" is missing or holds an unsafe key or value';
  if (!t.schemes || !isTree(t.schemes.light) || !isTree(t.schemes.dark)) return '"schemes.light" or "schemes.dark" is missing or holds an unsafe key or value';
  return null;
}

function merge(base: TokenTree, over: TokenTree): TokenTree {
  const out: TokenTree = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    out[k] = typeof v === 'object' && typeof b === 'object' ? merge(b, v) : v;
  }
  return out;
}

/** A theme laid over the default, so a theme that leaves a token out still gets one. */
export function withDefaults(theme: ThemeFile, base: ThemeFile = DEFAULT_THEME): ThemeFile {
  return {
    ...theme,
    tokens: merge(base.tokens, theme.tokens),
    schemes: { light: merge(base.schemes.light, theme.schemes.light), dark: merge(base.schemes.dark, theme.schemes.dark) },
  };
}

const declarations = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(([k, v]) => `${k}: ${v};`)
    .join(' ');

/**
 * The stylesheet of a theme. Light is the base. Dark applies when the system asks for it and the owner did
 * not pick light (`data-mode="light"`), or whenever the owner picked dark (`data-mode="dark"`).
 */
export function themeCss(theme: ThemeFile): string {
  const shared = declarations(flattenTokens(theme.tokens));
  const light = declarations(flattenTokens(theme.schemes.light));
  const dark = declarations(flattenTokens(theme.schemes.dark));
  return [
    `:root { ${shared} ${light} color-scheme: light; }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-mode="light"]) { ${dark} color-scheme: dark; } }`,
    `:root[data-mode="dark"] { ${dark} color-scheme: dark; }`,
  ].join('\n');
}

/** The narrow-layout breakpoint lives in the theme too; CSS cannot read a variable in a media query, so the root carries `data-viewport`. */
let viewportQuery: MediaQueryList | null = null;
const viewportListeners = new Set<(narrow: boolean) => void>();
const onViewport = (e: { matches: boolean }) => {
  document.documentElement.dataset.viewport = e.matches ? 'narrow' : 'wide';
  for (const listener of viewportListeners) listener(e.matches);
};

/** Calls `listener` whenever the layout crosses the theme's narrow breakpoint. Returns the unsubscribe. */
export function onViewportChange(listener: (narrow: boolean) => void): () => void {
  viewportListeners.add(listener);
  return () => viewportListeners.delete(listener);
}
function watchViewport(theme: ThemeFile): void {
  const tokens = theme.tokens as { breakpoint?: { narrow?: string } };
  const width = tokens.breakpoint?.narrow;
  viewportQuery?.removeEventListener('change', onViewport);
  viewportQuery = width && typeof window.matchMedia === 'function' ? window.matchMedia(`(max-width: ${width})`) : null;
  viewportQuery?.addEventListener('change', onViewport);
  onViewport({ matches: viewportQuery?.matches ?? false });
}

export function applyTheme(theme: ThemeFile): void {
  const full = withDefaults(theme);
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    document.head.prepend(style);
  }
  style.textContent = themeCss(full);
  document.documentElement.dataset.themeName = full.name;
  watchViewport(full);
}

export function applyMode(mode: ColorMode): void {
  if (mode === 'system') delete document.documentElement.dataset.mode;
  else document.documentElement.dataset.mode = mode;
}

/** Per-browser preferences: a viewer convenience, so a blocked storage only means the default. */
function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private window or blocked storage: the choice holds until the page reloads.
  }
}

export const preferredMode = (): ColorMode => {
  const m = readPref(PREF_MODE);
  return COLOR_MODES.includes(m as ColorMode) ? (m as ColorMode) : 'system';
};

export interface ThemeIndex {
  default: string;
  themes: string[];
}

async function fetchJson(path: string): Promise<unknown> {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export async function fetchThemeIndex(): Promise<ThemeIndex> {
  const x = (await fetchJson(`${THEMES_PATH}/index.json`)) as Partial<ThemeIndex>;
  const themes = Array.isArray(x.themes) ? x.themes.filter((id): id is string => typeof id === 'string' && KEY.test(id)) : [];
  return { default: typeof x.default === 'string' && themes.includes(x.default) ? x.default : (themes[0] ?? 'survey'), themes };
}

export async function fetchTheme(id: string): Promise<ThemeFile> {
  if (!KEY.test(id)) throw new Error(`"${id}" is not a theme name`);
  const x = await fetchJson(`${THEMES_PATH}/${id}.json`);
  const problem = themeProblem(x);
  if (problem) throw new Error(`theme ${id}: ${problem}`);
  return x as ThemeFile;
}

/**
 * Each load of a theme claims a number before it waits for anything. Only the latest claim may apply a theme or
 * save a pick, so a slow answer to an earlier one (the start-up read and its fallback, an earlier pick) never
 * overwrites what the owner picked last.
 */
let latestClaim = 0;
function claimTheme(): () => boolean {
  const claim = ++latestClaim;
  return () => claim === latestClaim;
}

/** The served theme in use, by id, and who wants to know when it changes (the picker in Settings). */
let appliedId: string | null = null;
const appliedListeners = new Set<(id: string) => void>();

/** Reads a theme and applies it if its claim is still the latest. True when it applied. */
async function loadTheme(id: string | Promise<string>, isLatest: () => boolean): Promise<boolean> {
  const name = await id;
  const theme = await fetchTheme(name);
  if (!isLatest()) return false;
  applyTheme(theme);
  appliedId = name;
  for (const listener of appliedListeners) listener(name);
  return true;
}

/**
 * Start-up: the bundled default at once (no unstyled first paint), the owner's colour mode, then the served
 * theme they picked, or the index's default when that one is gone, read fresh so an edited file shows on the
 * next load.
 */
export async function startTheme(): Promise<void> {
  applyTheme(DEFAULT_THEME);
  applyMode(preferredMode());
  const isLatest = claimTheme();
  const picked = readPref(PREF_THEME);
  const fallback = () => fetchThemeIndex().then((index) => index.default);
  try {
    await loadTheme(picked ?? fallback(), isLatest).catch((e: unknown) => {
      if (!picked) throw e;
      return loadTheme(fallback(), isLatest);
    });
  } catch (e) {
    console.warn(`[bif] theme: ${(e as Error).message}; using the built-in theme`);
  }
}

/** Settings → Appearance: the served themes by name, the one in use, and the colour mode. */
export function useThemeSettings() {
  const [themes, setThemes] = useState<Array<{ id: string; name: string; description?: string }>>([]);
  // The picker shows the theme in use: what start-up or a pick (this one or one made before this page opened) applied.
  const [themeId, setThemeId] = useState<string | null>(() => appliedId ?? readPref(PREF_THEME));
  useEffect(() => {
    appliedListeners.add(setThemeId);
    return () => void appliedListeners.delete(setThemeId);
  }, []);
  const [mode, setModeState] = useState<ColorMode>(preferredMode);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const index = await fetchThemeIndex();
        const files = await Promise.all(index.themes.map(async (id) => ({ id, file: await fetchTheme(id).catch(() => null) })));
        if (!live) return;
        setThemes(files.filter((f) => f.file).map(({ id, file }) => ({ id, name: file!.name, ...(file!.description ? { description: file!.description } : {}) })));
        setThemeId((cur) => cur ?? index.default);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const chooseTheme = useCallback(async (id: string) => {
    const isLatest = claimTheme();
    try {
      // A pick that a later pick overtook neither applies nor saves.
      if (!(await loadTheme(id, isLatest))) return;
      writePref(PREF_THEME, id);
      setError(null);
    } catch (e) {
      if (isLatest()) setError((e as Error).message);
    }
  }, []);

  const chooseMode = useCallback((m: ColorMode) => {
    applyMode(m);
    writePref(PREF_MODE, m);
    setModeState(m);
  }, []);

  return { themes, themeId, mode, error, chooseTheme, chooseMode };
}
