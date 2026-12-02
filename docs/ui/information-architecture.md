# Information architecture of the web app

How the pages of a workspace are grouped, named and ordered, and why. The flows behind each page are in
[flows.md](flows.md). The look is in [DESIGN.md](../../DESIGN.md) and the theme files in [theming.md](theming.md).

## The question the app answers

An owner opens a workspace to find out three things, in this order:

1. **What should I do?** The ranked recommendations.
2. **Can I trust it?** For each recommendation, the findings it cites, their review status and the evidence
   behind them (screenshots, saved pages, documents).
3. **What does BIF need from me?** Questions and approvals from agents, items whose evidence changed, ratings
   and proposals to accept.

Running research, cost, prompts and metrics matter, but less often. They are the machine room.

The old app treated all 18 workspace pages as equals in one row of tabs, opened a workspace on the Business
map, and put the recommendations ninth, under the name "Strategy". The answer was two clicks away and the
evidence behind it five clicks away (journey J5 in [flows.md](flows.md#j5-read-the-answer)).

## Before

```
Header: Business Intelligence Factory · Workspaces · Settings · Send feedback
Workspace name
Tabs (one row, 18 equal tabs, wraps on small screens):
  Business map* · Interview · Audience & Personas · Stakeholders · Research · Findings & Evidence ·
  Competitors · Flows · Strategy · Review queue · Decision log · Schedule · Usage & prompts ·
  Knowledge · Lessons · Audits & experiments · Metrics · You
  (* where a workspace opened)
"Waiting on you" banner above every page
```

## After

```
Rail (left, a drawer behind "Menu" on a narrow screen)
  Business Intelligence Factory
  All workspaces · parent part · this workspace's name · its scope description
  [Waiting on you: N]                  only when something waits, jumps to the banner

  ANSWER
    Recommendations*                   was Strategy. Where a workspace opens.
  EVIDENCE
    Findings                           was Findings & Evidence
    Competitors
    Flows
    Personas                           was Audience & Personas
    Stakeholders
    Knowledge
  YOUR REVIEW
    Review queue
    Decision log
    Lessons
    About you                          was You
  RESEARCH
    Interview
    Runs & tasks                       was Research
    Schedule
    Business map
  SYSTEM
    Usage & prompts
    Metrics
    Audits & experiments

  Settings · Send feedback · Legend (the key to every marking)

Page
  "Waiting on you" banner (when something waits)
  Page title, where research stands (running now, or the last run), one line on what the page is for
  The page
```

The rail is the single navigation. The page list, its groups, labels and one-line descriptions live in one
place, `WORKSPACE_PAGES` in `web/src/logic/router.ts`. The rail, the page titles and the links between pages
all read it.

## The answer page

Recommendations is a list beside a detail, so the answer and its trail are on one screen.

- **Left: the ranked list.** Rank, title, priority, status mark, number of findings cited, and an
  "evidence changed" mark. Filters for All, Verified and Not verified (each with its count) and a search over
  titles and summaries. Failed recommendations stay behind `Show failed (N)` as before.
- **Right: the chosen recommendation** (`#/w/<ws>/strategy/<id>`, else the first one the filter lists). A
  link to a failed recommendation opens the hidden list for it. A link to one that is gone says so and shows
  no other one. Picking one moves keyboard focus to its heading.
  1. its rank and title, then its standing ("Priority 4.34, 3 of 144"), status and evidence-changed badge,
     then the summary (long ones clamped, with `Read all`).
  2. the last review and council when it did not pass.
  3. **Evidence trail**: each cited finding as a waypoint on a route, solid past a verified finding and
     dashed past any other, with links to the finding on the Findings page and to the task that found it.
     `Evidence (N)` opens its screenshots, pages and documents. While the findings load, or if they cannot
     be read, the trail says so instead of calling a finding missing.
  4. **Why it ranks here**: priority and every criterion, each with Agree and Disagree.
  5. **Simulated reactions**, in their own violet, dashed panel and marked "simulated, not evidence": the
     include toggle, then the persona panel and stakeholder reads behind one disclosure.
- **Priority weights** sit closed at the foot, since they change every workspace.

On a narrow screen the list and the detail are separate screens. Picking a recommendation shows its detail
with an `All recommendations` link back, which returns focus to the recommendation's link in the list.

Reading the first piece of evidence now takes 3 clicks from the workspace list (workspace, `Evidence (N)`,
the item), down from 5. On a narrow screen it takes 4, since the list and the detail are separate screens.

## The drawer on a narrow screen

Below the theme's narrow breakpoint the rail is a drawer. `Menu` opens it and moves focus to its `Close menu`
button. While it is open everything behind it is inert: the skip link, the top bar and the page. Escape,
`Close menu` or a tap on the shade closes it and gives focus back to `Menu`. Following any link in it closes
it and puts focus on the page. `Waiting on you: N` closes it, then moves focus to the banner. If the window
becomes wide while it is open, it closes. Closed, the drawer is hidden, so its links are not in the tab order.

The workspace's scope description sits under its name. A long one shows its first lines with `Read all`.

## Why this grouping

- **Answer first.** The recommendations are what the research is for, so they get their own group at the
  top and are where a workspace opens. The old landing page, the Business map, is set-up work that is done
  once.
- **Evidence together.** Findings, competitors, flows, personas, stakeholders and the knowledge store are
  all "what research found". They answer "can I trust it" and are where the evidence trail leads.
  Knowledge closes the group because it searches across all of them.
- **Your review together.** Everything that asks the owner to rate, decide or accept (the review queue,
  the decision log with calibration, lessons, the picture of you) is in one group, so "what does BIF need
  from me" has one place to look besides the banner.
- **Research is the workshop.** Interview, runs and tasks, schedules and the business map are how research
  is set up and started. They come after the results because an owner with a finished run reads far more
  often than they start one.
- **System last.** Usage, metrics and audits are for checking BIF itself.

## Naming

| Old | New | Why |
|---|---|---|
| Strategy | Recommendations | It lists recommendations. "Strategy" did not say what is on the page. |
| Findings & Evidence | Findings | Evidence now appears wherever an item is shown. The page lists findings. |
| Audience & Personas | Personas | Shorter, and the page lists personas. Audiences are a workspace setting. |
| Research | Runs & tasks | "Research" is the whole activity and the group name. The page shows runs and tasks. |
| You | About you | "You" alone read like a menu of account settings. |

Page slugs did not change (`strategy`, `findings`, `personas`, `research`, `you` and the rest), so links,
bookmarks and the evidence-changed task links from before still work.

## Markings

Every marking has its own shape as well as its colour, and its word next to it, so none relies on colour
alone. The legend at the foot of the rail lists them.

| Marking | Shape | Where |
|---|---|---|
| Verified (and done) | filled circle | statuses, waypoints |
| Unverified | dashed ring | statuses, waypoints (the route is dashed past it) |
| Failed | cross | statuses, waypoints |
| Superseded | struck ring, struck text | statuses |
| Pending, queued, running, reviewing | open ring | statuses |
| Waiting on you | square in a square | task status, the banner |
| Simulated | diamond, violet | persona and stakeholder reads, the simulated panel, the persona weight |
| Withheld | hatched square | withheld research text |
| Evidence changed | triangle, orange | badges, the review queue section, the list mark |

## What did not change

Every page, control, write and API call of the old app is still there. [flows.md](flows.md) lists them and
its "after the redesign" section lists what moved. The server and the data were not changed.

Two behaviours changed on purpose:

- **Evidence loads when opened.** Evidence lists inside a finding, a waypoint, a persona field or a
  stakeholder field open on a click. A full run has over 1,400 findings and 4,000 pieces of evidence, and the
  old Findings page asked for all of them at once, which the browser refused.
- **Findings come 50 at a time**, with filters (All, Verified, Not verified, Used in recommendations), a
  search and `Show 50 more`. A link to one finding (`#/w/<ws>/findings/<id>`) shows it wherever it is in the
  list.
