# Theming

Every colour, font, type size, space, radius, border, size, breakpoint, shadow and motion value of the web
app comes from one theme file. Change the file and the whole app changes. No rebuild and no server restart
is needed: the app reads the file each time a page loads.

## Where the files are

```
web/public/themes/
  index.json     which themes exist, and the default
  survey.json    "Survey sheet", the default theme
  slate.json     "Slate", an alternative
```

`npm run build:web` copies the folder to `web/dist/themes/`, and the server serves it at `/themes/`. The Vite
dev server (`npm run web`) serves `web/public/themes/` directly.

## Switch themes

**In the app.** Settings → Appearance → Theme. Pick a theme and a colour mode (Follow the system, Light or
Dark). It applies at once and is kept in this browser only. Nothing on the server or in the data changes.

**For everyone who opens the app.** Set `"default"` in `index.json` to the theme's name (its file name without
`.json`). A browser that picked a theme in Settings keeps its own pick.

## Change a theme

Edit its JSON file and reload the page.

- With `npm run web` (the Vite dev server), edit `web/public/themes/<name>.json`.
- With `npm start` in a checkout, the server serves `web/dist/themes/<name>.json`. Edit that file for an
  instant change, and the same file under `web/public/themes/` so the next `npm run build:web` keeps it. Or
  edit the one under `web/public/themes/` and run `npm run build:web` (a second or two, no restart).
- The desktop app ships the built `web` folder inside the application (`npm run build:server` copies
  `web/dist` into the server bundle). Its theme files are part of the signed app, so they are not edited in
  place: pick among the shipped themes in Settings → Appearance, and change or add a theme in a checkout,
  then build the app again ([desktop-app.md](../desktop-app.md)).

## Add a theme

1. Copy `survey.json` to `web/public/themes/<name>.json`. The name is letters and digits only.
2. Change `name`, `description` and any values.
3. Add `<name>` to `"themes"` in `index.json`.
4. Run `npm test`. `test/web/themeContract.test.tsx` checks that the new file has the same tokens as the
   default.

A theme may leave tokens out: the app fills them from the built-in default. A complete file is clearer.

## The file

```json
{
  "name": "Survey sheet",
  "description": "One line shown under the picker.",
  "tokens":  { "font": {}, "text": {}, "leading": {}, "weight": {}, "tracking": {}, "space": {},
               "radius": {}, "border": {}, "size": {}, "breakpoint": {}, "motion": {} },
  "schemes": {
    "light": { "color": {}, "chart": {}, "shadow": {} },
    "dark":  { "color": {}, "chart": {}, "shadow": {} }
  }
}
```

- `tokens` hold the values light and dark share.
- `schemes.light` and `schemes.dark` hold the colours, chart colours and shadows of each mode. Both must
  have the same keys.
- A nested key becomes one CSS variable: `tokens.space.4` is `--space-4`, `schemes.light.color.inkSoft`
  would be `--color-ink-soft`.
- Values are plain CSS values (`#16324a`, `14px`, `0.875rem`, `cubic-bezier(...)`). A value with `{`, `}`,
  `;`, `<` or `>` is refused, and so is a key with anything but letters and digits. A refused file leaves the
  app on the built-in default and logs why in the browser console.

### What the tokens do

| Group | Used for |
|---|---|
| `font.sans`, `font.mono` | all text, with mono only for code, ids and the live log |
| `text.*` | type sizes, `xs` to `2xl` |
| `leading.*`, `weight.*`, `tracking.*` | line height, weights, letter spacing for small capitals and titles |
| `space.*` | every margin, padding and gap, on a 4px step |
| `radius.*`, `border.*` | corners, hairlines, focus ring width |
| `size.*` | the rail width, content width, reading measure, control heights, marks, thumbnails, chart heights and the other fixed sizes |
| `breakpoint.narrow` | below this width the rail becomes a drawer and two-column pages stack |
| `motion.*` | transition times and easing. The app turns motion off when the system asks for reduced motion |
| `color.paper`, `surface`, `sunken` | page ground, raised panels, wells and code |
| `color.ink`, `ink2`, `ink3` | text, secondary text, quiet text |
| `color.rule`, `ruleStrong` | hairlines and input borders |
| `color.rail*` | the navigation rail and the top bar on a narrow screen |
| `color.accent*` | links, primary buttons, the current item, focus |
| `color.verified`, `unverified`, `failed`, `simulated`, `withheld`, `changed`, `waiting` (each with `Soft`) | the markings. Each has its own shape too (see [information-architecture.md](information-architecture.md#markings)) |
| `color.brand`, `brandInk` | the BF mark |
| `color.selection`, `focus`, `scrim` | selected text, the focus ring, the shade behind the drawer |
| `chart.*` | the Metrics charts and figures |
| `shadow.raised`, `shadow.overlay` | the chosen recommendation and the drawer |

Text colours were picked to reach WCAG AA (4.5:1) on the grounds they sit on, in both modes. Check new
colours the same way.

## How it works

`web/src/logic/theme.ts` builds a stylesheet from the file and puts it in a `<style id="bif-theme">` element:
light values on `:root`, dark values under `@media (prefers-color-scheme: dark)` (unless the owner picked
Light) and under `:root[data-mode="dark"]`. It sets `data-viewport="narrow"` on `:root` below the breakpoint,
since a CSS media query cannot read a variable.

At start the app applies the default theme built into the bundle (the same `survey.json`), so the first paint
is never unstyled, then reads the served file and applies it.

## The rule for code

`web/src/views/styles.css` and every component read theme variables only. No hex colour, colour function,
named colour or length (`px`, `rem`, `em`, `vh` and the like) may appear in `web/src` or `web/index.html`.
`test/web/themeContract.test.tsx` fails on one, and also checks that every variable the stylesheet reads is in
the default theme, in both modes, and that every theme has the same tokens. Unitless numbers (opacity, a
multiplier inside `calc()`) are fine.
