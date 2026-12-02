// @vitest-environment jsdom
/** Runtime theme loading (web/src/logic/theme.ts, docs/ui/theming.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyMode,
  applyTheme,
  DEFAULT_THEME,
  fetchTheme,
  flattenTokens,
  startTheme,
  themeCss,
  themeProblem,
  withDefaults,
  type ThemeFile,
} from '../../web/src/logic/theme.js';
import { useMemoryLocalStorage } from './memoryStorage.js';

const themeStyle = () => document.getElementById('bif-theme')?.textContent ?? '';

const served = (files: Record<string, unknown>) =>
  vi.fn(async (path: string) => {
    const body = files[path];
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  });

const other: ThemeFile = {
  name: 'Other',
  tokens: { space: { '1': '5px' } },
  schemes: { light: { color: { ink: '#010203' } }, dark: { color: { ink: '#a0b0c0' } } },
};

const localStorage = useMemoryLocalStorage();

beforeEach(() => {
  localStorage.clear();
  document.getElementById('bif-theme')?.remove();
  delete document.documentElement.dataset.mode;
});
afterEach(() => vi.unstubAllGlobals());

describe('turning a theme file into CSS variables', () => {
  it('names a nested camelCase key as one kebab-case variable', () => {
    expect(flattenTokens({ color: { inkSoft: '#000' }, space: { '2': '8px' } })).toEqual({ '--color-ink-soft': '#000', '--space-2': '8px' });
  });

  it('puts light on :root and dark under both the system preference and an explicit dark mode', () => {
    const css = themeCss(withDefaults(other));
    expect(css).toMatch(/^:root \{[^}]*--color-ink: #010203;[^}]*color-scheme: light;/);
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-mode="light"\]\) \{[^}]*--color-ink: #a0b0c0;/);
    expect(css).toMatch(/:root\[data-mode="dark"\] \{[^}]*--color-ink: #a0b0c0;/);
  });

  it('fills what a theme leaves out from the default theme', () => {
    const vars = flattenTokens(withDefaults(other).tokens);
    expect(vars['--space-1']).toBe('5px');
    expect(vars['--radius-md']).toBe(flattenTokens(DEFAULT_THEME.tokens)['--radius-md']);
  });
});

describe('checking a theme file', () => {
  it('accepts the default theme', () => {
    expect(themeProblem(DEFAULT_THEME)).toBeNull();
  });

  it.each([
    ['not an object', 'x'],
    ['no name', { tokens: {}, schemes: { light: {}, dark: {} } }],
    ['no dark scheme', { name: 'x', tokens: {}, schemes: { light: {} } }],
    ['a value that closes the rule', { name: 'x', tokens: { a: 'red; } body { display: none' }, schemes: { light: {}, dark: {} } }],
    ['a key that is not a plain name', { name: 'x', tokens: { 'a b': '1px' }, schemes: { light: {}, dark: {} } }],
  ])('refuses %s', (_why, file) => {
    expect(themeProblem(file)).not.toBeNull();
  });
});

describe('loading at runtime', () => {
  it('applies the built-in theme at once, then the served default from the index', async () => {
    vi.stubGlobal('fetch', served({ '/themes/index.json': { default: 'other', themes: ['other'] }, '/themes/other.json': other }));
    const started = startTheme();
    expect(themeStyle()).toContain(`--color-ink: ${(DEFAULT_THEME.schemes.light as { color: { ink: string } }).color.ink};`);
    await started;
    expect(themeStyle()).toContain('--color-ink: #010203;');
    expect(document.documentElement.dataset.themeName).toBe('Other');
  });

  it('loads the theme the owner picked before', async () => {
    localStorage.setItem('bif.theme', 'other');
    const fetch = served({ '/themes/other.json': other });
    vi.stubGlobal('fetch', fetch);
    await startTheme();
    expect(fetch).toHaveBeenCalledWith('/themes/other.json', expect.anything());
    expect(themeStyle()).toContain('--space-1: 5px;');
  });

  it('keeps the built-in theme when the served file is missing or broken', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', served({ '/themes/index.json': { default: 'gone', themes: ['gone'] } }));
    await startTheme();
    expect(themeStyle()).toContain(`--space-1: ${(DEFAULT_THEME.tokens as { space: Record<string, string> }).space['1']};`);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('refuses a theme name that is not a plain name (no path in the request)', async () => {
    const fetch = served({});
    vi.stubGlobal('fetch', fetch);
    await expect(fetchTheme('../secrets')).rejects.toThrow(/not a theme name/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the index default when the theme the owner picked is gone', async () => {
    localStorage.setItem('bif.theme', 'removed');
    vi.stubGlobal('fetch', served({ '/themes/index.json': { default: 'other', themes: ['other'] }, '/themes/other.json': other }));
    await startTheme();
    expect(document.documentElement.dataset.themeName).toBe('Other');
  });

  it('reuses one style element when the theme changes', () => {
    applyTheme(DEFAULT_THEME);
    applyTheme(other);
    expect(document.querySelectorAll('#bif-theme')).toHaveLength(1);
    expect(themeStyle()).toContain('--color-ink: #010203;');
  });
});

describe('colour mode', () => {
  it('follows the system unless the owner picks light or dark', () => {
    applyMode('dark');
    expect(document.documentElement.dataset.mode).toBe('dark');
    applyMode('system');
    expect(document.documentElement.dataset.mode).toBeUndefined();
  });

  it('starts in the mode the owner saved', async () => {
    localStorage.setItem('bif.mode', 'light');
    vi.stubGlobal('fetch', served({ '/themes/index.json': { default: 'survey', themes: ['survey'] }, '/themes/survey.json': DEFAULT_THEME }));
    await startTheme();
    expect(document.documentElement.dataset.mode).toBe('light');
  });
});
