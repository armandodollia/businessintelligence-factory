/**
 * The theming contract (docs/ui/theming.md): the theme files under web/public/themes are the only home of
 * colours and sizes. Everything else reads theme variables, so changing one theme file re-themes the app.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flattenTokens, themeProblem, type ThemeFile } from '../../web/src/logic/theme.js';

const WEB = join(import.meta.dirname, '../../web');
const THEMES = join(WEB, 'public/themes');

function files(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, exts);
    return exts.some((e) => name.endsWith(e)) ? [path] : [];
  });
}

const sources = [...files(join(WEB, 'src'), ['.css', '.ts', '.tsx']), join(WEB, 'index.html')];
/** Comments and `url(...)` (the mark shapes are masks: their fill is never shown) say nothing about the theme. */
const code = (path: string) =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/url\((["'])[\s\S]*?\1\)/g, 'url()');

const HEX = /#[0-9a-fA-F]{3,8}\b/;
const COLOR_FUNCTION = /\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|device-cmyk)\(/;
/** Every CSS named colour (CSS Color 4), so none can stand in for a theme colour. */
const NAMES =
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const NAMED = `(${NAMES.split(' ').join('|')})`;
/** In a stylesheet: a named colour as (part of) a property value. */
const NAMED_COLOR = new RegExp(`:\\s*[^;{}]*\\b${NAMED}\\b`, 'i');
/** In markup and code: a colour-taking attribute or style key given a named colour. */
const MARKUP_COLOR_KEYS = '(fill|stroke|color|stop-?color|flood-?color|lighting-?color|background(-?color)?|border(-?(top|right|bottom|left))?(-?color)?|outline(-?color)?|caret-?color|text-?decoration-?color)';
const MARKUP_NAMED_COLOR = new RegExp(`\\b${MARKUP_COLOR_KEYS}\\s*[:=]\\s*\\{?\\s*['"\`]\\s*${NAMED}\\b`, 'i');
const LENGTH = /(?<![\w-])-?\d*\.?\d+(px|rem|em|vh|vw|dvh|svh|lvh|vmin|vmax|pt|ch|ex)\b/;
/** An inline style with a length, or with a bare number on a property React would turn into pixels. */
const STYLE_LENGTH = /style=\{\{[^}]*(\d(px|rem|em|vh|vw|ch)|(?<!['"]--[\w-]*['"]\s*):\s*-?\d)/;
/** A size given to a shape in markup (the theme sizes shapes, as with the chart dots). */
const SVG_SIZE = /<(circle|ellipse|rect)\b[^>]*\s(r|rx|ry|width|height|strokeWidth)=\{?\s*['"]?\d/;

function offending(pattern: RegExp, only: (path: string) => boolean): string[] {
  return sources.filter(only).flatMap((path) =>
    code(path)
      .split('\n')
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => pattern.test(line))
      .map(({ line, i }) => `${relative(WEB, path)}:${i + 1}: ${line.trim()}`),
  );
}

const css = (p: string) => p.endsWith('.css');
const any = () => true;

describe('theme contract: no colour or size outside the theme files', () => {
  it('has no hex colour anywhere in web/src or index.html', () => {
    expect(offending(HEX, any)).toEqual([]);
  });

  it('has no colour function (rgb, hsl, oklch…) anywhere in web/src or index.html', () => {
    expect(offending(COLOR_FUNCTION, any)).toEqual([]);
  });

  it('has no named colour in a stylesheet', () => {
    expect(offending(NAMED_COLOR, css)).toEqual([]);
  });

  it('has no named colour in markup, inline styles or index.html', () => {
    expect(offending(MARKUP_NAMED_COLOR, (p) => !css(p))).toEqual([]);
  });

  it('has no shape sized in markup', () => {
    expect(offending(SVG_SIZE, (p) => p.endsWith('.tsx'))).toEqual([]);
  });

  it('has no length literal (px, rem, em, vh…) in a stylesheet', () => {
    expect(offending(LENGTH, css)).toEqual([]);
  });

  it('has no length literal in an inline style', () => {
    expect(offending(STYLE_LENGTH, (p) => p.endsWith('.tsx'))).toEqual([]);
  });

  it('catches a planted literal (the scan itself works)', () => {
    expect(HEX.test('color: #fff;')).toBe(true);
    expect(LENGTH.test('padding: 4px;')).toBe(true);
    expect(LENGTH.test('padding: var(--space-1);')).toBe(false);
    expect(NAMED_COLOR.test('color: white;')).toBe(true);
    expect(NAMED_COLOR.test('background: transparent;')).toBe(false);
    expect(NAMED_COLOR.test('color: rebeccapurple;')).toBe(true);
    expect(COLOR_FUNCTION.test('color: color(srgb 1 0 0);')).toBe(true);
    expect(MARKUP_NAMED_COLOR.test(`<span style={{ color: 'red' }}>`)).toBe(true);
    expect(MARKUP_NAMED_COLOR.test('<path stroke="black" />')).toBe(true);
    expect(MARKUP_NAMED_COLOR.test(`<p className="red">`)).toBe(false);
    expect(STYLE_LENGTH.test('<div style={{ width: 4 }} />')).toBe(true);
    expect(STYLE_LENGTH.test(`<li style={{ '--depth': 2 } as React.CSSProperties}>`)).toBe(false);
    expect(SVG_SIZE.test('<circle cx={1} cy={2} r={4} />')).toBe(true);
    expect(SVG_SIZE.test('<circle className="chart-dot" cx={d.x} cy={d.y} />')).toBe(false);
  });
});

const theme = (id: string) => JSON.parse(readFileSync(join(THEMES, `${id}.json`), 'utf8')) as ThemeFile;
const index = JSON.parse(readFileSync(join(THEMES, 'index.json'), 'utf8')) as { default: string; themes: string[] };
const keysOf = (t: ThemeFile) => ({
  tokens: Object.keys(flattenTokens(t.tokens)).sort(),
  light: Object.keys(flattenTokens(t.schemes.light)).sort(),
  dark: Object.keys(flattenTokens(t.schemes.dark)).sort(),
});

describe('theme contract: the theme files', () => {
  it('lists the default and at least one alternative, each a file the app accepts', () => {
    expect(index.themes).toContain(index.default);
    expect(index.themes.length).toBeGreaterThanOrEqual(2);
    for (const id of index.themes) {
      expect(id).toMatch(/^[A-Za-z0-9]+$/);
      expect(themeProblem(theme(id))).toBeNull();
    }
  });

  it('defines every variable the stylesheet reads, in light and in dark', () => {
    const t = theme(index.default);
    const defined = new Set([...keysOf(t).tokens, ...keysOf(t).light]);
    const darkDefined = new Set([...keysOf(t).tokens, ...keysOf(t).dark]);
    const sheet = files(join(WEB, 'src'), ['.css']).map(code).join('\n');
    // Variables a rule or a component's inline style sets itself (`--mark-shape`, `--depth`) are not theme tokens.
    const markup = files(join(WEB, 'src'), ['.tsx']).map(code).join('\n');
    const local = new Set([...[...sheet.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!), ...[...markup.matchAll(/'(--[\w-]+)'\s*:/g)].map((m) => m[1]!)]);
    const used = [...new Set([...sheet.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))].filter((v) => !local.has(v));
    expect(used.filter((v) => !defined.has(v))).toEqual([]);
    expect(used.filter((v) => !darkDefined.has(v))).toEqual([]);
  });

  it('gives light and dark the same colour tokens', () => {
    for (const id of index.themes) expect(keysOf(theme(id)).dark).toEqual(keysOf(theme(id)).light);
  });

  it('gives every theme the same tokens as the default, so switching never leaves a variable unset', () => {
    const base = keysOf(theme(index.default));
    for (const id of index.themes) expect(keysOf(theme(id))).toEqual(base);
  });
});
