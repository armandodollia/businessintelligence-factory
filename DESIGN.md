---
name: Business Intelligence Factory
description: A workspace that reads like a surveyed map sheet of the business, with every claim walkable back to its evidence.
colors:
  paper: "#f6f4ee"
  surface: "#fcfbf8"
  sunken: "#eeebe2"
  ink: "#1a1e22"
  ink2: "#454b53"
  ink3: "#626870"
  rule: "#dcd7ca"
  rule-strong: "#8a8373"
  rail: "#16324a"
  rail-ink: "#e9eff4"
  rail-muted: "#a8bccc"
  rail-active: "#25506f"
  rail-active-ink: "#ffffff"
  rail-rule: "#2b4b66"
  accent: "#0a5f9e"
  accent-hover: "#074a7c"
  accent-ink: "#ffffff"
  accent-soft: "#e1edf6"
  verified: "#2c6a37"
  unverified: "#875a00"
  unverified-soft: "#f8edd5"
  failed: "#b0261d"
  failed-soft: "#f8e2df"
  simulated: "#5a45ad"
  simulated-soft: "#ebe7f7"
  withheld: "#595d63"
  withheld-soft: "#e8e6e0"
  changed: "#a54a08"
  changed-soft: "#fbe8d8"
  waiting: "#7a5300"
  waiting-soft: "#fbf0d2"
  waiting-rule: "#d9a83a"
  focus: "#0a5f9e"
  selection: "#cbe0f2"
  scrim: "rgba(16, 24, 32, 0.45)"
  brand: "#c026d3"
  brand-ink: "#ffffff"
typography:
  display:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  title:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body-lead:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.65
  body:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "\"tnum\" 1"
  body-small:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "\"Frutiger\", \"Avenir Next\", \"Segoe UI\", system-ui, -apple-system, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "0.06em"
  mono:
    fontFamily: "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "2px"
  md: "4px"
  lg: "6px"
  round: "999px"
spacing:
  half: "2px"
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "4px 12px"
    height: "32px"
  button-hover:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    rounded: "{rounded.md}"
    padding: "4px 12px"
    height: "32px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
    textColor: "{colors.accent-ink}"
  button-link:
    textColor: "{colors.accent}"
    padding: "0"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "4px 8px"
    height: "32px"
  segmented-option:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink2}"
    typography: "{typography.body-small}"
    height: "26px"
  segmented-option-on:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
  nav-item:
    textColor: "{colors.rail-ink}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
    height: "26px"
  nav-item-current:
    backgroundColor: "{colors.rail-active}"
    textColor: "{colors.rail-active-ink}"
  rec-row:
    textColor: "{colors.ink2}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  rec-row-current:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
  rec-detail:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "24px"
  tag:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink2}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 8px"
  tag-simulated:
    backgroundColor: "{colors.simulated-soft}"
    textColor: "{colors.simulated}"
    rounded: "{rounded.sm}"
  waiting-strip:
    backgroundColor: "{colors.waiting-soft}"
    textColor: "{colors.waiting}"
    rounded: "{rounded.lg}"
    padding: "12px 16px"
  simulated-zone:
    backgroundColor: "{colors.simulated-soft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "12px 16px"
---

# Design System: Business Intelligence Factory

**Where the values live.** Every token value lives in one theme JSON file, read at runtime: `web/public/themes/survey.json` ("Survey sheet", the default) and `web/public/themes/slate.json` (an alternative). `web/src/logic/theme.ts` turns each key into a CSS variable (`schemes.light.color.inkSoft` becomes `--color-ink-soft`). The stylesheet `web/src/views/styles.css` reads only those variables, and `test/web/themeContract.test.tsx` fails on any literal colour or length outside the theme files. The values in this file are a record of the Survey sheet theme as built. If this file and the theme JSON ever differ, the JSON wins. To change or add a token, follow `docs/ui/theming.md`.

## Overview

**Creative North Star: "The Survey Sheet"**

A workspace reads like a surveyed map sheet of the business. The ranked recommendations are the sheet itself. Every claim on it can be walked back along a surveyed route to its findings and their evidence. The look is a printed map: warm paper, near-black ink, a deep sheet-blue rail down the left, hairline rules, and a legend that keys every mark.

Density is high and calm. Lists are rows divided by hairlines, not stacks of boxed cards. Type carries the hierarchy, so chrome stays thin. Figures sit right-aligned in tabular numerals. Colour is used the way a map uses it: water blue for things you can act on, woodland green for verified, contour amber for unverified and changed, survey red for failed, overlay violet for anything simulated, and hatched grey for withheld. Each of those states also has its own printed shape, so no state depends on colour.

The system refuses the category default of a flat tab strip over white cards with a blue accent. Navigation is a grouped rail, the answer is a two-pane sheet, and the selected item is the one route that burns brightest while the rest of the list recedes.

**Key Characteristics:**
- Warm paper ground with one slightly lighter surface and one sunken tone.
- A dark sheet-blue rail holds navigation, workspace name and the legend.
- Every marking pairs a shape with a word. Colour is the third signal, never the only one.
- Hairline rules and a 4px grid. Small radii (2px to 6px).
- Humanist sans at small sizes, tabular figures everywhere, mono only for ids, logs and code.
- Light and dark schemes from the same theme file, chosen by the system or the owner.

## Colors

A map palette on warm paper: one action blue, five state hues each with a soft fill, and a dark rail.

### Primary
- **Water Blue** (accent): links, the primary button, the selected segmented option, the selected row's rank figure, focus rings, checkbox and radio fill. Darker **Deep Water** (accent-hover) on hover. **Shallow Water** (accent-soft) fills the owner's own turns in the interview transcript.

### Secondary
- **Sheet Blue** (rail): the navigation rail and the narrow-screen top bar. Its text is **Rail Ink** (rail-ink), group labels and secondary links are **Rail Muted** (rail-muted), hairlines inside it are **Rail Rule** (rail-rule), and the current page sits on **Rail Active** (rail-active) with white text.

### Tertiary: the marking hues
Each marking hue except verified has a soft partner for fills behind it (verified needs none: a verified item is the plain case).
- **Woodland Green** (verified): passed review.
- **Contour Amber** (unverified, unverified-soft): ran out of review rounds. Also the review-note box.
- **Survey Red** (failed, failed-soft): failed review, failed runs, errors and invalid inputs.
- **Overlay Violet** (simulated, simulated-soft): persona and stakeholder reactions. Never evidence.
- **Hatch Grey** (withheld, withheld-soft): research held back while it is private.
- **Burnt Orange** (changed, changed-soft): a cited fact or screenshot changed after it was made.
- **Ochre** (waiting, waiting-soft, waiting-rule): anything waiting on the owner.

### Neutral
- **Paper** (paper): the page ground.
- **Sheet** (surface): raised panels, inputs, buttons, the selected row and the detail pane.
- **Sunken** (sunken): code blocks, logs, image wells, button hover.
- **Ink, Ink 2, Ink 3** (ink, ink2, ink3): primary text, secondary text and labels, then tertiary text such as rank numbers, list meta and pending marks.
- **Rule, Rule Strong** (rule, rule-strong): hairline dividers, then control borders and table head rules. Rule Strong keeps at least 3:1 against Sheet and Paper in both modes, so an input's edge is visible (WCAG non-text contrast).
- **Selection** (selection) for selected text, **Scrim** (scrim) behind the open rail on narrow screens.

### Brand
- **Factory Magenta** (brand, brand-ink): the "BF" brand mark only. It comes from the app icon (`assets/icon.svg`) and appears nowhere else.

### Dark scheme
The same keys hold dark values under `schemes.dark` in the theme file. Paper becomes a deep blue-black, the rail goes darker still, and every hue lifts in lightness to keep contrast. The roles above do not change between schemes.

**The Map Colour Rule.** Each hue has one meaning across the whole app. Blue is action, green is verified, amber is unverified, red is failed, violet is simulated, grey is withheld. Do not borrow a marking hue for decoration or for a different meaning.

**The One Mark Of Identity Rule.** Factory Magenta is the brand mark and nothing else. It never becomes an accent, a link or a state.

## Typography

**Body Font:** Frutiger (with Avenir Next, Segoe UI, system-ui fallbacks)
**Mono Font:** ui-monospace (with SF Mono, Menlo, Consolas)

**Character:** One humanist sans does every job, the kind printed on survey sheets and signage. Mono appears only where the text is literally an id, a log line or code.

### Hierarchy
- **Display** (650, 1.75rem, 1.25): the page title, one per page.
- **Headline** (650, 1.375rem, 1.25): the title of the selected recommendation in the detail pane.
- **Title** (650, 1.125rem, 1.25): section headings inside a page. Smaller subheads step down to 1rem and then 0.875rem at the same weight.
- **Body lead** (400, 1rem, 1.65): the summary of the selected recommendation, the one passage meant for slow reading.
- **Body** (400, 0.875rem, 1.5): everything else. Paragraphs stop at 72ch.
- **Body small** (400, 0.75rem): meta lines, table heads, status words, figure captions.
- **Label** (500, 0.6875rem, tracked 0.06em, uppercase): printed markings (SIMULATED, EVIDENCE CHANGED, WITHHELD), rail group labels and speaker labels in the transcript.

**The Tabular Figures Rule.** The whole app sets `tabular-nums`. Numbers in a column (priority, ratings, counts) sit right-aligned so they line up like a printed table.

**The Weight Not Size Rule.** The selected row turns bold. The answer group in the rail is bold. Emphasis comes from weight on the same small size, not from bigger type.

## Layout

The page is a two-column grid: a fixed 248px rail and a main column capped at 1280px, padded 24px top and 32px sides. Everything snaps to a 4px armature (4, 8, 12, 16, 20, 24, 32, 40, 48, with a 2px half step for tight gaps).

The answer page is two panes. The ranked list takes the left (minmax 300px, 2fr) and stays sticky while it scrolls on its own. The selected recommendation takes the right (3fr). The gap is 24px. Other pages use a 2:1 split, an even split, or a side pane of 200px to 248px.

Above 960px the rail is always visible. At 960px and below the layout goes to one column. A sheet-blue top bar with a Menu button replaces the rail, the rail slides in from the left over a scrim, main padding drops to 16px, and the answer page shows either the list or the detail (with a back link), never both. Wide tables scroll inside their own box. The breakpoint is a theme token too, so the root carries `data-viewport="narrow"` instead of a media query.

**The Columns Never Move Rule.** A state change restyles a row in place. Rows do not reorder, jump or animate on selection.

## Elevation & Depth

The system is flat paper with two exceptions. Depth mostly comes from tone (paper, sheet, sunken) and from hairline rules.

### Shadow Vocabulary
- **Raised** (shadow.raised in the theme): a faint two-layer shadow under the selected row in the ranked list and under the recommendation detail pane. It marks the one thing being read.
- **Overlay** (shadow.overlay in the theme): the rail when it slides over the page on narrow screens.

**The One Lifted Sheet Rule.** At most one row and its detail pane are raised at a time. Everything else lies flat on the paper.

## Shapes

Corners are small and nearly square: 2px on tags and thumbnails, 4px on controls, inputs, rows and boxes, 6px on the detail pane, the waiting strip, empty states and the brand mark. The only full pill is the "waiting on you" count in the rail. Borders are 1px hairlines. 2px is kept for the route line, chart lines and the focus outline.

Dashed borders carry meaning: an unverified stretch of route, the simulated zone, a tag for uploaded material, an empty state. Solid borders mean settled.

The marks are small 10px glyphs drawn as CSS masks, one shape per marking:

| Marking | Shape |
| :--- | :--- |
| Verified | filled circle |
| Unverified | dashed ring |
| Failed | cross |
| Superseded | ring struck through (and the word struck through) |
| Pending or running | plain ring |
| Waiting on you | square with a dot |
| Simulated | filled diamond |
| Withheld | hatched square |
| Evidence changed | filled triangle |

## Components

### Buttons
Quiet and tactile, like a ruled form.
- **Shape:** 4px corners, 32px tall, 1px Rule Strong border.
- **Default:** Sheet fill, Ink text, medium weight. Hover goes to Sunken with an Ink 3 border. Press goes to Rule.
- **Primary:** Water Blue fill and border, white text. Hover goes to Deep Water.
- **Link button:** no border or fill, Water Blue text, underline on hover.
- **Small:** rating buttons (Agree, Disagree) drop to 26px tall with 0.75rem text.
- **Disabled:** half opacity, not-allowed cursor.

### Segmented control
Filters such as All, Verified and Not verified, and the colour mode in Appearance. A 1px Rule Strong outline with square inner joins, 26px tall, small text. The pressed option fills Water Blue with white text. Counts sit in the label, for example "Verified (73)".

### Inputs / Fields
- **Style:** Sheet fill, 1px Rule Strong border, 4px corners, 32px tall. Placeholder in Ink 3.
- **Hover:** border darkens to Ink 3.
- **Focus:** a 2px Water Blue outline offset 2px, the same ring as every other focusable thing.
- **Invalid:** Survey Red border on a Survey Red soft fill.

### Navigation: the rail
The workspace block also carries the workspace's scope description in Rail Muted, its first four lines with a `Read all` text button. Below the narrow breakpoint the rail is a drawer with its own `Close menu` button, everything behind it inert while it is open, and it is hidden when closed. It closes when the layout turns wide. Each workspace page head carries where research stands, right of the title: a status mark, "research running" or "last run done", the phase and the time, linked to that run.
Brand mark and name at the top, then the workspace block between two Rail Rule hairlines (all workspaces link, workspace name in bold, the waiting count pill). Then the groups Answer, Evidence, Your review, Research and System, each under an uppercase label in Rail Muted. Items are 26px tall with 4px corners. Hover and current both use Rail Active, and the current page is bold white. Settings, Send feedback and the Legend sit at the foot.

### The ranked list
Each row is a three-column grid: rank in Ink 3 (right-aligned), the title with a meta line under it (status mark and word, finding count, any marking), and on the right the priority figure with a 56px priority bar under it (its share of the top priority, in Water Blue on a Rule track). Rows rest without a border, titles in Ink 2 at regular weight, so the list recedes. The selected row lifts onto Sheet with a Rule Strong border and the Raised shadow, its title goes Ink and bold, and its rank turns Water Blue. Filters (All, Verified, Not verified, with counts) and a search sit above the list.

### The recommendation detail
A Sheet panel with a Rule border, 6px corners, 24px padding and the Raised shadow. The rank as a Water Blue numeral leads the title in Headline. Under it one line holds the standing ("Priority 4.34, 3 of 144"), the status and any evidence-changed badge. The summary follows in Body lead, clamped to four lines with Read all. Then, divided by hairlines: the Evidence trail first, Why it ranks here (criteria to rate) second, and the Simulated zone last with its reactions behind one disclosure.

### The surveyed route (signature)
The evidence trail of a recommendation, drawn as a route. Each finding is a waypoint: a 9px mark in its state colour at the left, the claim in Ink beside it (clamped to three lines until its evidence is opened), meta and evidence under it. A 2px line runs down to the next waypoint. It is solid past a verified waypoint and dashed past any other. Opening a waypoint's evidence loads its screenshots and links on demand.

### Markings and tags
- **Status:** the mark and the status word together, small, in the state colour. Superseded is struck through. Waiting on you is bold.
- **Printed marking:** the mark plus an uppercase Label word (SIMULATED, EVIDENCE CHANGED, WITHHELD).
- **Tag:** small labels for kind, lens or source. 2px corners, 1px Rule Strong border, Sheet fill, Ink 2 text. The simulated tag takes Overlay Violet on its soft fill, the evidence-changed tag takes Burnt Orange on its soft fill, and the uploaded-material tag is dashed on Sunken.
- **Withheld text:** the hatched square, then the withheld sentence in italic Hatch Grey. The real text is never shown.

### Waiting on you
A strip at the top of the page: Ochre soft fill, Ochre rule border, 6px corners, a heading with the waiting mark. Each request inside is split by an Ochre hairline.

### Simulated zone
Persona and stakeholder reactions live in a box with Overlay Violet soft fill and a dashed violet border, headed with the diamond mark. Nothing simulated appears outside a violet zone or tag.

### Evidence thumbnails
Screenshots grouped by flow, 148 by 96px, cropped from the top, 2px corners, 1px Rule border on a Sunken well. The border turns Water Blue on hover. The row scrolls sideways.

### Legend
A disclosure at the foot of the rail. Each line is the mark in Rail Ink, the marking's name in bold and a short note in Rail Muted. It is the key to every mark in the app.

## Do's and Don'ts

### Do:
- **Do** take every value from a theme variable. A new value goes into the theme JSON first (`docs/ui/theming.md`), then into the stylesheet as `var(--...)`.
- **Do** pair every state with its mark shape and its word. Add a new marking to the legend in `Legend.tsx` and give it a shape of its own.
- **Do** keep lists as rows split by 1px hairlines, with numbers right-aligned in tabular figures.
- **Do** keep simulated reactions inside an Overlay Violet zone or tag, apart from evidence.
- **Do** use the Raised shadow only on the selected row and the detail pane being read.
- **Do** keep the 2px Water Blue focus outline on everything focusable, and Rail Ink focus inside the rail.
- **Do** check both schemes (light and dark) and the narrow layout at 960px and below.

### Don't:
- **Don't** write a literal colour or length in `styles.css`. The theme contract test fails on it.
- **Don't** tell a state by colour alone, and don't give two markings the same shape.
- **Don't** style unverified, simulated or withheld work like verified work.
- **Don't** wrap list items in boxed cards with their own shadows. Only the selected row lifts.
- **Don't** use Factory Magenta anywhere but the brand mark.
- **Don't** use a marking hue for decoration or for a second meaning.
- **Don't** reorder or animate rows when the selection or a state changes.
- **Don't** set prose in mono. Mono is for ids, logs and code.
