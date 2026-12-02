# Interaction flows of the web app

This is a map of every page, control and write in the web app. Sections 1 to 11 describe the app as it was
at commit `726354d`, before the redesign, so the redesign could be checked against it. The section
[After the redesign](#after-the-redesign) says what moved, what was renamed and how the owner journeys
changed. Every job, control, state and marking of sections 1 to 11 is still reachable.

Sections 1 to 11 were written from the code in `web/src` (views in `web/src/views`, behaviour in `web/src/logic`) as committed at `726354d`. The redesign was then checked against them by clicking through the app (see After the redesign).

How to read it:

- Text in backticks is exact. Button labels, empty texts and notices are quoted as the app shows them, with their own punctuation (some contain em dashes, semicolons or `…`).
- **WRITE** marks a call that changes stored data. The HTTP method and path follow, then the function in `web/src/logic/api.ts` (or the logic module named).
- "No write" marks a call that only reads, or a POST that stores nothing.
- `<ws>` is a workspace id. "Node" means one workspace (a business or one part of it). "Tree" means the business with all its parts.
- Click counts start at the workspace list (`#/`) unless a step says otherwise. Typing, scrolling and file dialogs of the operating system are not counted.

## Contents

- After the redesign (what moved, the journeys now, the states)
1. App shell and routes
2. Workspaces (`#/`)
3. Settings (`#/settings`)
4. Send feedback (`#/feedback`)
5. Cross-cutting pieces
6. Workspace pages, one by one
7. Every write action
8. Every marking
9. Owner journeys
10. Things a redesign can lose by accident
11. Unclear or odd behaviour found while reading

---

## After the redesign

The redesign changed the navigation and the look, not what the app can do. The API calls and writes in
section 7 are the same. The information architecture and its reasons are in
[information-architecture.md](information-architecture.md).

### What moved or was renamed

| Before | After |
|---|---|
| A header with Workspaces, Settings and Send feedback, then a row of 18 tabs | A rail on the left: the workspace, its pages in five groups (Answer, Evidence, Your review, Research, System), then Settings, Send feedback and the Legend. On a narrow screen the rail is a drawer behind `Menu` |
| `#/w/<ws>` opens the Business map | `#/w/<ws>` opens Recommendations |
| Strategy, Findings & Evidence, Audience & Personas, Research, You | Recommendations, Findings, Personas, Runs & tasks, About you. The slugs (`strategy`, `findings`, `personas`, `research`, `you`) did not change |
| Each page's own `h2` title | One `h1` title from `WORKSPACE_PAGES` with a line on what the page is for |
| Strategy: one table, every recommendation with its criteria, findings, persona panel and stakeholder reads in one row | Recommendations: the ranked list beside one recommendation (`#/w/<ws>/strategy/<id>`). The detail has the Evidence trail, then Why it ranks here (priority and criteria to rate), then Simulated reactions (behind `Show N persona reactions and the stakeholder reads`). A link to a failed recommendation opens the hidden list. A link to one that is gone says so. Filters All, Verified, Not verified with counts, and a search. Priority weights closed at the foot |
| `N findings` then a finding opened its evidence | The trail lists each finding with its status, a `finding` link (`#/w/<ws>/findings/<id>`), a `task` link (`#/w/<ws>/research/<run>/<task>`) and `Evidence (N)` |
| Findings listed all findings, each with its evidence loaded | 50 at a time with `Show 50 more`, filters All, Verified, Not verified, Used in recommendations, a search, and `Evidence (N)` that loads when opened. A link to one finding marks it and scrolls to it |
| Persona and stakeholder evidence disclosures loaded their evidence while closed | They load when opened |
| Persona reactions named by id | Named by segment, with the id beside it |
| Withheld text in grey | Withheld text in its own style with the withheld mark |
| `[x]` and `[ ]` in the interview coverage | A mark and the topic, with "covered" or "not covered yet" for screen readers |
| No theme choice | Settings → Appearance: theme and colour mode, kept in the browser (`docs/ui/theming.md`) |
| Waiting on you: the banner only | The banner, and a `Waiting on you: N` button in the rail that closes the drawer and moves focus to the banner |
| The workspace name with its scope description under it | The name and the scope description in the rail. A long one shows its first lines with `Read all` |
| No research status outside Research | Every workspace page head shows the run in progress, or the last run and how it ended, linked to that run. It re-reads the runs every 15 seconds while the tab is in view |
| Business map tree and tags opened another node's Business map | Unchanged: they still open that node's Business map. The parent link in the rail opens the same page on the parent |
| `what replaced it` opened the Strategy table | For a recommendation it opens the recommendation that replaced it |
| Agent ids, criterion keys (`timeToValue`) | Criterion keys in words (`time to value`) |

The `data-*` attributes, accessible names and test classes of section 10 are kept, except `td.simulated` on
Strategy (the reactions are now in `.simulated-zone`, the persona blocks in `.persona-reactions`) and the old
`data-theme` attribute (the colour mode is `data-mode`).

### Owner journeys now

Clicks from the workspace list (`#/`), counted as in section 9.

| Journey | Before | After | What changed |
|---|---|---|---|
| J1. Set up a new business | 8 (5 without Settings) | 8 (5 without Settings) | Same steps. The tabs are rail links: Interview, then Runs & tasks |
| J2. Accept the parts of the business | 2 per proposal | 3 per proposal | The workspace opens on Recommendations, so Business map is one rail click |
| J3. Answer an agent question | 2 | 2 | The rail also shows the count and jumps to the banner |
| J4. Answer the stakeholder questions | 3 | 3 | Rail link Stakeholders |
| J5. Read the answer | 2 to the list, 5 to the first evidence | 1 to the list, 3 to the first evidence (4 on a narrow screen) | The workspace opens on the ranked list with the first recommendation's trail beside it. `Evidence (N)` (1), then the item (1). On a narrow screen the recommendation is picked first (1) |
| J6. Check a flagged item | 3 | 3 | Rail link Review queue. The list on Recommendations marks "evidence changed" too |
| J7. Rate the agents and tune their prompts | 3 + 3 to 4 | 3 + 3 to 4 | Rail links |
| J8. Judge a flow ranking | 4 to 6 | 4 to 6 | Rail link Flows |
| J9. Decide what BIF learns | 3 per lesson | 3 per lesson | Rail link Lessons. Its links name the new pages (Personas, About you) |
| J10. Stop or repeat research | 4 to stop, 3 to schedule | 4 to stop, 3 to schedule | Rail links Runs & tasks and Schedule |

### States checked in the redesign

| State | Where it shows now |
|---|---|
| Loading | "Loading recommendations…", "Loading the cited findings…" in the trail, and each page's own loading line |
| Empty | Recommendations explains where recommendations come from and links Interview and Runs & tasks. The other pages keep their own empty text (section 6) |
| Error | The `.error` box on each page, unchanged text. The trail says "Could not load the cited findings" instead of marking them missing |
| Withheld | The withheld mark and text wherever `WITHHELD_TEXT` was shown (banner, escalations, task rows, decisions, audits, agent runs) and the council line |
| Unverified, failed, superseded, pending | A status word with its own mark shape, in lists, the trail (dashed route past a finding that is not verified) and tables |
| Simulated | The violet, dashed Simulated reactions panel marked "simulated, not evidence", `simulated` tags on every persona and stakeholder read, the persona weight row |
| Evidence changed | The orange badge and panel, the mark in the recommendation list, the Review queue section |

---

## 1. App shell and routes

### Routes (`web/src/logic/router.ts`)

| Hash | What it shows | Component |
|---|---|---|
| `#/` (and any hash that is not one below) | Workspace list | `Workspaces.tsx` |
| `#/settings` | Settings | `Settings.tsx` |
| `#/feedback` | Send feedback | `SendFeedback.tsx` |
| `#/w/<ws>` | The workspace's Business map (default page) | `App.tsx` `WorkspaceShell` |
| `#/w/<ws>/<page>` | One workspace page (`page` from `WORKSPACE_PAGES`) | see section 6 |
| `#/w/<ws>/research/<runId>/<taskId>` | Research with that run selected and that task marked and scrolled into view | `Research.tsx` |

An unknown page name falls back to the Business map. Path segments after the page name are kept (`path`), but only Research reads them. `workspaceHref(ws, page, ...path)` builds these links.

`WORKSPACE_PAGES`, in tab order: `map` Business map, `interview` Interview, `personas` Audience & Personas, `stakeholders` Stakeholders, `research` Research, `findings` Findings & Evidence, `competitors` Competitors, `flows` Flows, `strategy` Strategy, `review` Review queue, `decisions` Decision log, `schedule` Schedule, `usage` Usage & prompts, `knowledge` Knowledge, `lessons` Lessons, `experiments` Audits & experiments, `metrics` Metrics, `you` You.

### Header (every page)

- Brand link `Business Intelligence Factory` goes to `#/`.
- Nav links `Workspaces` (`#/`), `Settings` (`#/settings`), `Send feedback` (`#/feedback`). The current one gets class `current`.

### Workspace shell (every `#/w/...` page)

- Breadcrumb: when the node has a parent, a muted link `<parent name> ›` to the parent's Business map. Then the node's label in bold (`workspaceLabel`) and its scope description, if any.
- Tab bar with all 18 pages. The current tab gets class `current`.
- The "Waiting on you" banner (`PendingRequests`) under the tabs on every page except Research. Research renders the same banner itself, under its heading, so it shows exactly once there too.
- The shell is keyed by workspace id. Switching workspace resets every page's local state.
- Loads `GET /api/workspaces` and `GET /api/workspaces/<ws>/profile` (`api.listWorkspaces`, `api.getProfile`). No write.

### Live updates

Pages subscribe to the server's event stream `GET /api/events?workspaceId=<ws>` (`eventsUrl`, `logic/sse.ts`). What reloads on what:

| Event | Reloads |
|---|---|
| `task_status` | findings, tree findings, recommendations, personas, competitors, hypotheses, stakeholders and question round, stakeholder reads, persona learning, lessons, outcomes, flow types, ranking, flow detail, checklists, evidence flags |
| `run_status` | runs and tasks on Research (0.5 s later), costs and agent runs on Usage (when a run ends), evidence flags (when a run ends) |
| `decision` | Research runs and tasks, Decision log rows (appended), What changed, feedback log, persona learning, You, lessons, competitors (on `save_competitor`), flows (on flow tool decisions) |
| `user_request`, `user_request_resolved` | the "Waiting on you" banner, feedback log |

Audits, experiments and planted defects have no event. Those lists poll every 2 seconds while something runs.

### State that is not in the URL

A reload or a shared link loses these. A redesign that wants deep links has to add them.

- Flows: the picked flow type, the persona filter, "show every way through", an open flow detail, an open comparison, an open row panel.
- Knowledge: scope, search, open entity, open item, storage report.
- Research: the selected run (except through the task focus route), open council tables.
- Decision log: the kind filter, the prompt patch draft.
- Metrics: every filter.
- Usage: the open prompt text, the open run events.
- Audits & experiments: the selected experiment, the selected plant.
- Every open "Evidence changed" panel, every `<details>` section.

---

## 2. Workspaces (`#/`)

**Jobs.** See every business and its parts as a tree. Open one. Jump straight to its Interview or Research. Create a new business, or a part under an existing one.

**Entry points.** Header link `Workspaces`, brand link, any unknown hash.

**List.** `GET /api/workspaces` (`api.listWorkspaces`). Rows are ordered as a tree and indented by depth (`orderAsTree`). Each row has:

- the workspace label as a link to its Business map (`#/w/<ws>`),
- muted `<sector> · <created date>`,
- links `interview` (`#/w/<ws>/interview`) and `research` (`#/w/<ws>/research`).

**New workspace form** (heading `New workspace`):

| Field | Control | Default |
|---|---|---|
| `Name` | text | empty |
| `Sector` | text | empty |
| `Scope` | select `company`, `division`, `slice` | `company` |
| `Scope name` | text, placeholder `defaults to name` | empty (sends Name) |
| `Description` | textarea | empty |
| `Audiences` | checkboxes `external`, `internal` | `external` checked |
| `Parent` | select, first option `(none — new business)`, then every workspace indented | none |

Button `Create` (primary). **WRITE:** `POST /api/workspaces` (`api.createWorkspace`). Disabled while creating, when Name is empty, or when no audience is ticked. On success the form resets and the list reloads. The app does not open the new workspace.

**States.** `loading…`. Empty: `No workspaces yet.` Errors (list or create) show the server's message in a red box.

---

## 3. Settings (`#/settings`)

**Jobs.** Check this computer can run research (agent CLIs installed and signed in, Chrome found), write or replace the configuration from what was found, open the data folder, edit `bif.config.json` by hand, read the review council's set-up.

**Entry points.** Header link `Settings`. Text on the Audits & experiments page points here (`set experiments.allowBrowser in Settings`), with no link.

### 3.1 This computer (`SetupCheck.tsx`, `logic/setup.ts`)

Loads `GET /api/setup` (`setupApi.get`). No write.

- While the first check runs: `checking…`.
- `Version <v>.` then `Your data is in:` (or, packaged, `Your data, the configuration and the logs are in the application folder:`) and the folder path. Button `Open folder` (only when the server can open it): `POST /api/setup/open-folder` (`setupApi.openFolder`). It opens the file manager on the server's computer. No data write.
- A muted list: `Data:`, `Configuration:` (with ` (not written yet: the defaults are in use)` when there is none), `Logs:`, `Research browser profile:`.
- Red box `Noticed while agents ran:` with a list, when the server has CLI notices.
- When the server has no report: `The setup check is not available on this server.`
- Table `Needed | State | Version | Where | What to do`. One row per agent CLI. State words: `not found`, `does not run`, `signed in`, `not signed in`, `sign-in not known` (green when ready, red otherwise). Where can add ` (not on PATH: found in a usual install folder)`. What to do shows the problem, the how-to, and the sign-in detail. Last row `Google Chrome` with `found` / `not found`.
- The summary line (red when research cannot run).
- `Checked <date>. The check runs each command's version and status commands. It starts no model and reads no login file.`

Buttons:

| Label | When shown | Call |
|---|---|---|
| `Check again` (`Checking…`) | always | `GET /api/setup?refresh=1`. No write. |
| `Write the configuration for what was found` (`Writing…`) | no configuration exists | **WRITE:** `POST /api/setup/apply` (`setupApi.apply(false)`) |
| `Replace the configuration with what was found` | a configuration exists | opens a confirmation, no call |
| `Replace it` | in the confirmation | **WRITE:** `POST /api/setup/apply` with `{ overwrite: true }` |
| `Cancel` | in the confirmation | closes it |

The confirmation text is `REPLACE_WARNING`: `This switches off the agent CLIs that were not found, moves their roles to the first one that was found, and adds the cost caps when you have none. Your other settings are kept.`

After a write: `The configuration was written for what was found on this computer. It is in use now.` The configuration editor below reloads. All buttons are disabled while any of them runs. Errors show in red, including `This server did not answer the setup check.`

### 3.2 Configuration

Loads `GET /api/config` (`api.getConfig`) into a JSON textarea.

- Text: `Edits bif.config.json (providers, models, roles, loop, limits, browser, identity, action policy, scoring).` and a note that priority weights are edited on each workspace's Strategy page and that a scoring change saved here rescores every workspace and is logged as a decision. The note is text, not a link.
- Live parse: `Invalid JSON: <message>`.
- `Save` (`Saving…`). **WRITE:** `PUT /api/config` (`api.putConfig`). Disabled until edited, while the JSON is invalid, or while saving. A failed save keeps the draft.
- `Revert` drops the draft (no call). Disabled until edited.
- After a save: `saved <date>`.
- States: `loading…`, red error box.

### 3.3 Review council

Loads `GET /api/council` (`councilApi.getCouncil`), again after each config save. Read only.

- No council: `No council is configured: every task type is reviewed by its single reviewer. To have a stage reviewed by several reviewers, add a council block (see docs/council.md).`
- Otherwise a sentence (`At most N rounds, pass score X, an issue blocks when ..., ...`), a members table `Member | CLI / model | Lens | Blocking | On this machine | Stages` (`available`, or red `unavailable: <reason>`, `not seated`), and a stages table `Stage (task type) | Seated members | Rounds | Pass score`. With no stages: `No task type is reviewed by the council: name the stages under council.stages.`
- Closing note that it is read only and that no other model ever takes a member's place.

---

## 4. Send feedback (`#/feedback`)

**Jobs.** Make one file of figures about how the tool worked (runs, failures, review rounds, costs, ratings and decisions) and save it to send by your own means. The app sends nothing.

**Entry point.** Header link `Send feedback`.

**Steps.**

1. `Period`: date inputs `From` and `To`. `Leave both empty for everything.`
2. `What the file includes`: radios `Standard` and `With review texts`, each with a line of what it includes. A paragraph (`data-testid="never-included"`) lists what no file ever holds.
3. `Note`: textarea `Note (optional)`, 4,000 characters max, with a hint on how typed text is treated.
4. `Preview` (`Preparing…`): `POST /api/feedback-bundle/preview` (`feedbackBundleApi.preview`). No write.
5. `Save` (`Saving…`): `POST /api/feedback-bundle` (`feedbackBundleApi.download`). No write on the server. The browser downloads the file. Disabled until a preview exists. Until then: `Preview the file first, then save it.`

After saving: `<file name> was offered for saving. If you chose a place for it, it is there now; a browser puts it with its downloads. Nothing was sent: send the file to the person who asked you for it.`

**Preview.** `File size: <size>, compressed.` Table `Section | Rows | Size before compression` with `Show first rows` per section (another preview call with that section). The rows show as JSON under `First rows of <section>` with `Hide`. Empty: `This section has no rows.`

**Rules.** Changing any choice clears the preview, the first rows and the saved notice, so what is saved is what was shown. All buttons are disabled while one runs. Errors in red.

---

## 5. Cross-cutting pieces

### 5.1 "Waiting on you" banner (`PendingRequests.tsx`)

**Jobs.** Answer what an agent needs from the owner: approve or deny an action, do a login, register or captcha by hand, answer an escalation question.

**Where.** Under the tabs of every workspace page except Research, and under the heading on Research. It renders nothing when there are no pending requests and no error. It covers only the open workspace. There is no count across workspaces.

**Data.** `GET /api/workspaces/<ws>/requests?status=pending` (`api.listPendingRequests`). New requests appear and answered ones disappear live (`user_request`, `user_request_resolved`).

**Layout.** Section with class `pending` and `aria-live="polite"`. Heading `Waiting on you (N)`. One row per request. Kind `escalation` uses `EscalationRow`, every other kind uses `RequestRow`.

**RequestRow.** Tag with the kind (`register`, `login`, `captcha`, `approval`, `other`), the site in bold, the date. The details, or `WITHHELD_TEXT` for withheld research. An input with placeholder `note (optional)` (approval) or `what you did / notes (optional)` (others).

| Kind | Buttons | Call |
|---|---|---|
| `approval` | `Approve`, `Deny` | **WRITE:** `POST /api/requests/<id>` with `{ status: 'resolved' | 'denied', response? }` (`api.resolveRequest`) |
| any other | `Done`, `Can't / skip` | same call, `resolved` / `denied` |

The row leaves the banner on success. If the server answers 404 or 409 (answered elsewhere), the row is dropped and the list reloads without an error. No confirmation.

### 5.2 Escalation answers (`EscalationRow.tsx`)

An escalation is a structured question raised when a task ended unverified or failed.

- Tag `question`, ` task <taskId>`, the date. The question, or `WITHHELD_TEXT`. The agent's rationale, muted.
- Radio options in a fieldset (`aria-label="options for <id>"`). The agent's recommended option is preselected and tagged `recommended`.
- Input `note (optional)`.
- `Answer`: **WRITE:** `POST /api/requests/<id>/escalation-answer` with `{ choice, note? }` (`api.answerEscalation`). Disabled when the request carries no options. Per the code comment, answering every question of an escalation re-runs the task.
- `Dismiss`: **WRITE:** `POST /api/requests/<id>` with `{ status: 'denied' }`.

### 5.3 Last review note (`LastReviewNote.tsx`)

Shown on an output whose review did not pass. Places: findings not verified (Findings), recommendations not verified and hidden failed ones (Strategy), personas not verified (Personas), competitors not used (Competitors).

- `Last review score N/10`, plus ` by a council` when a council reviewed it.
- When the review was recorded by the harness: ` (the council round did not count; nothing was put to the worker)` or ` (reviewer run failed; recorded by the harness)`.
- The issues, each with its class tag, or ` (no issues listed)`.
- For a council review: link button `Show the council` / `Hide the council` (`aria-expanded`). It opens the `CouncilTable` below.

### 5.4 Council table (`CouncilTable.tsx`, `logic/council.ts`)

Read only. Loaded when opened: `GET /api/workspaces/<ws>/tasks/<taskId>/council` (`councilApi.getTaskCouncil`).

Places: Research task rows (`Show the council` in the Status cell of a council-reviewed task) and `LastReviewNote`.

| State | What shows |
|---|---|
| loading | `loading…` |
| error | red error |
| withheld | `N council round(s), withheld while this research is private.` |
| no rounds | `No council round is recorded for this task.` |
| rounds | stage line, then the table and lists below |

- Stage line: `Council: pass score X, at most N rounds, an issue blocks when ..., unavailable member: <rule>`.
- Table: members down, `Round N` across. Each member row: name, `provider/model · lens`, tag `non-blocking` for a non-blocking member. Cells: `N/10`, `no score`, `unavailable`, `not waited for`, or `—` when not seated. A score not backed by an upheld issue adds ` (counted as X: no upheld issue backs it)`. Hover shows the reason. Last row `Result`: `passed (score)`, `not passed (score)` or `did not count`.
- A red line per failed round: `Round N did not count: <reason>`.
- List `Members without a score` (`Round N, <name>: <state> (<reason>)`).
- Lists `Open issues` (upheld) and `Not blocking` (advisory), each issue with its id tag, class tag, an action tag when not `fix`, ` (about ...)` and `raised by ...`.
- Lists `Questions` (`asked by ...`) and `Follow-ups` (`raised by ... (round N)`).

### 5.5 Evidence list (`EvidenceList.tsx`)

Shows the artifacts an item cites. Loads `GET /api/artifacts/<id>/meta` per artifact (`api.getArtifactMeta`). A failed lookup is tolerated and the link is named by its id.

- Screenshots are grouped by flow name and ordered by step. Each is a thumbnail link (opens `/api/artifacts/<id>` in a new tab) labelled `step N`.
- Everything else is a link list: the label (title, else source URL), a kind tag, and a muted `source` link to the original page.
- States: `no evidence` (no ids), `loading evidence…`.

Used on: Business map proposals, Findings (findings and symptoms), Strategy (each cited finding), Personas (each profile field, inside a `<details>` with the count), Competitors, Stakeholder profile tables and the position's "What research last saw".

Other artifact links outside this component: Interview uploads, Research "What changed" `before` / `after`, Flow step screenshots, Decision log export downloads.

### 5.6 Criterion ratings (`CriterionRating.tsx`, `useCriterionRating` in `hooks.ts`)

**Job.** Agree or disagree with one value an agent gave (a score, a confidence, a priority).

One row: criterion name, the agent's value, then:

1. `Agree`: **WRITE:** `POST /api/ratings` with `verdict: 'agree'` (`api.rate`).
2. `Disagree` opens an input (`aria-label="Your <criterion>"`, prefilled with the agent's value or your earlier value) and a reason input (`aria-label="Reason (optional)"`, placeholder `reason (optional)`). `Save` (disabled while the value is empty): **WRITE:** `POST /api/ratings` with `verdict: 'disagree', userValue, reason?`. `Cancel` goes back.
3. Done: `agreed` or `you: <value>`, with a link button `change`.

Ratings are append-only. The latest per target and criterion wins. Sending the same rating again sends nothing. Existing ratings load once per workspace (`GET /api/workspaces/<ws>/ratings`) and are shared by every control, so a rated value shows as done. Errors show inline in red.

`CriteriaRatings` lists one row per criterion, or `no criteria`.

| Target type | Where | Criteria |
|---|---|---|
| `symptom` | Findings, Business map roll-up (rated in the source node) | the symptom's criteria |
| `finding` | Findings | `relevance`, `reliability`, `novelty` only |
| `recommendation` | Strategy | `priority`, and the recommendation's criteria |
| `persona_feedback` (id `<recId>:<personaId>`) | Strategy persona panel, Review queue | the persona's scores |
| `competitor` | Competitors (used list only) | `threat`, `directness`, `pricing`, `onboarding`, `ux`, `features` |
| `persona` | Personas | each profile field's confidence |
| `decision` | Decision log | `confidence`, `score` when present |

### 5.7 Include toggles

Each toggle is a checkbox that overrides the default (verified items are used, others are not). The label gets ` (your override)` when an override is set, or ` (excluded: not verified)` when the default leaves the item out. A link button `reset to default` appears only when an override is set and sends `include: null`. All are disabled while saving. No confirmation.

| Label | Page and item | Checkbox `aria-label` | Call (all **WRITE**) | Notes |
|---|---|---|---|---|
| `Use in recommendations` | Findings, each finding | `use <id> in synthesis` | `POST /api/findings/<id>/include` (`api.setFindingInclude`) | disabled when superseded, label `(excluded: superseded by a later revision)` |
| `Use in persona panel` | Strategy, each recommendation (main table and hidden failed list) | `use <id> in persona panel` | `POST /api/recommendations/<id>/include` (`api.setRecommendationInclude`) | including a failed recommendation also brings it back into the Strategy table |
| `Use in persona panel` | Personas, each persona | `use <id> in persona panel` | `POST /api/personas/<id>/include` (`api.setPersonaInclude`) | disabled when superseded |
| `Use this competitor` | Competitors, used and not used lists | `use <id>` | `POST /api/competitors/<id>/include` (`api.setCompetitorInclude`) | moves the competitor between the two lists |
| `Use in interview drill-down` | Findings, each symptom hypothesis | `use <id> in interview drill-down` | `POST /api/hypotheses/<id>/include` (`feedbackApi.setHypothesisInclude`) | |
| `Use for reads and learning` | Stakeholders, each card that is not verified | `use <id> for reads and learning` | `POST /api/personas/<id>/include` (`api.setPersonaInclude`) | shown only when not verified, checked only when you included it, disabled when superseded |

### 5.8 Evidence changed (`EvidenceChanged.tsx`, `logic/evidenceFlags.ts`)

**Jobs.** See which outputs cite a fact or screenshot that changed after they were made, then either redo the output or say it still holds.

**Data.** `GET /api/workspaces/<ws>/evidence-flags` (`evidenceFlagsApi.list`). Reloaded when a task or run ends in this node, or in another node where one of its queued tasks runs. A load error shows nothing on item pages. The Review queue shows it.

**Badge (`EvidenceBadge`).** Shown next to: recommendations (Strategy main table), hypotheses (Findings), personas (Personas), competitors (Competitors, used list only), flows (Flows ranking rows and the flow detail header).

| Item state | What the badge shows |
|---|---|
| an action is in progress | tag `Re-synthesizing`, `Re-checking the fact` or `Walking again`, and a link `task <taskId>` to the task on Research (`taskHref`, the node it runs in, focus route) |
| an open flag | button `Evidence changed` (`aria-expanded`). It toggles the panel next to the badge. |
| nothing open, resolved in the last 7 days | muted text such as `Re-synthesized: it still holds`, `Walked again: still the same flow`, `Re-synthesized: revised`, `Walked again: revised`, `Re-synthesized: withdrawn, nothing supports it any more`, `The fact was re-checked`, a link `what replaced it` (to the item's page, not the item), and on a new item `Re-synthesized from "<old label>"` (or `Walked again from ...`) |
| none of these | nothing |

**Panel (`EvidencePanel`, class `evidence-panel card`).** For each open flag:

- The chain in words, one sentence per link. Examples: `Fact "<label>" was replaced by "<new>" on <date>.`, `Fact "<label>" was retracted on <date>.`, `Fact "<label>" has not been confirmed since <date> and is past its freshness window.`, `The screenshot "<label>" was captured again on <date> (<by>) and looks different.`, `This recommendation cites that fact.` A withheld link reads `from private research (withheld)`.
- Tag `rests on material you uploaded` when the flag is upload-derived.
- When an earlier attempt ended badly: `The last re-synthesis failed.` (or `ended unverified`, `ended without redoing the item`, `ended without re-checking the fact`, `was stopped`) with a link `task <id>`.

Then one input `Why (optional)` (`aria-label="reason"`) and the buttons:

| Button | Call (all **WRITE**) |
|---|---|
| `Re-synthesize`, `Re-check the fact` (or `Re-check the fact "<label>"` when several facts), `Walk again` | `POST /api/workspaces/<ws>/evidence-flags/<flagId>/resynthesize` with `{ reason? }` (`evidenceFlagsApi.act`). All three actions use this route. It queues a task. |
| `Still holds` (one per open flag, named `Still holds (fact "X")`, `Still holds (fact "X", replaced)` or `Still holds (fact "X", replaced, 1 of 2)` when needed to tell them apart) | `POST /api/workspaces/<ws>/evidence-flags/<flagId>/dismiss` with `{ reason? }` (`evidenceFlagsApi.dismiss`) |

Disabled states: every button while any flag action runs. Action buttons also for 5 seconds after a 409 (research is running, or the flag was closed elsewhere), with the server's message as tooltip and as a muted line. Other errors show in red. No confirmation.

**Review queue section (`EvidenceChangedSection`).** See the Review queue page (6.10).

### 5.9 Persona panel (`personas/Panel.tsx`)

**Job.** Read how each simulated persona reacted to a recommendation, side by side, never averaged, and rate their scores.

**Where.** Strategy, the `Simulated` column of each recommendation. Data comes with the recommendation (`rec.personaFeedback`, `rec.panel`).

Without a stored panel: one cell per persona, or `no persona feedback`.

With a panel (section `aria-label="persona panel of <recId>"`):

- `Where they disagree: <scale> <min> to <max>; ...` with tag `simulated`. A range, never an average.
- `1 reaction is not counted here: it adds nothing beyond a general reader.` (or N reactions).
- One cell per persona (class `feedback`): tag `simulated`, persona id, tag `Round N`, `Runs on <provider> <model> (effort x)`. Lines when they apply: `Adds nothing beyond a general reader`, `Unavailable (round N): <reason>. Runs on <seat>; no other model was tried.`, `Round limit reached: it has not read the text as it is now (its last read was round N).`
- The persona's scores as `CriteriaRatings` (target `persona_feedback`). **WRITE** ratings only.
- Its reaction: concerns, each with `Rests on: ...` or `No basis in the profile`. `The other side:`, `Another route:`, `Unsure:` list, `Rulings on its earlier concerns:` each tagged `Resolved`, `Still stands` or `No ruling`. A `reasoning` details with the reasoning and `Would change mind:`. Passages about other people are struck out (`<s>`) and followed by ` About other people: not counted (<reason>)`.
- `Earlier rounds (N)` details with the earlier reads (scores as text, not ratable).
- Personas that were unavailable and gave no reaction are listed with their unavailable line.
- `General reader (no persona)` details: the baseline read, with `The same text, read with no persona. ...`, and `This is its reaction to an earlier text of the recommendation.` when it is old. Not ratable.

### 5.10 Stakeholder reads (`stakeholders/Reads.tsx`)

**Jobs.** Read how each simulated stakeholder would react to a recommendation, agree or disagree with a read, and record what a real stakeholder actually decided.

**Where.** Strategy, under the persona panel in the `Simulated` column. Section `aria-label="stakeholder reads of <recId>"`. Hidden when there is no read, no own open stakeholder and nothing recorded.

**Data.** `GET /api/workspaces/<ws>/recommendations/<recId>/stakeholder-reads` (`stakeholdersApi.reads`), reloaded on `task_status`.

- Heading `Stakeholder reads (simulated)`.
- Each read (class `feedback`): tag `simulated`, label, type tag, stance tag. `Conditions:` list, `Concerns:` list, reasoning, `Would change mind:`.
- Input `Reason (optional)` (`aria-label="reason for <readId>"`), `Agree`, `Disagree`. **WRITE:** `POST /api/workspaces/<ws>/stakeholder-reads/<readId>/reaction` with `{ reaction, reason? }` (`stakeholdersApi.react`). Afterwards `You agreed.` or `You disagreed: <reason>`.
- Link button `Record the real decision` (only when the node has own open stakeholders). It opens a fieldset: `Stakeholder` select, `Decision` select (`approved`, `approved with conditions`, `rejected`, `deferred`), `Reasoning` textarea (required, 2,000 max), `Save` and `Cancel`. **WRITE:** `POST /api/workspaces/<ws>/recommendations/<recId>/stakeholder-decisions` (`stakeholdersApi.recordDecision`). Afterwards `Recorded: <decision> (<label>)`.

### 5.11 Withheld research

Research about the owner's own stakeholders is withheld until the owner answers, skips or reveals in the stakeholder question round (so the owner's answers are their own). `WITHHELD_TEXT` (`logic/stakeholders.ts`) is `Withheld until you answer the stakeholder questions`.

| Where | What is replaced |
|---|---|
| Banner request rows and escalation rows | the details |
| Research, Tasks table | subject and brief |
| Research, Orchestrator plan and Review rounds | the decision payload |
| Research, Live log | decision payloads in event lines |
| Decision log | the payload cell |
| Usage, Agent runs | the Failure cell (only for failed runs, blank otherwise) |
| Usage, run events | the whole event log (one line) |
| Audits & experiments, audit rows | the Result cell (and the miss highlight is not applied) |

Related wording that is not `WITHHELD_TEXT`:

- Council table: `N council round(s), withheld while this research is private.`
- Evidence chain: `from private research (withheld)`.
- Review queue item name: `an item you can't see here` (never the word "withheld").
- Flow detail review: `Quote withheld: its stored copy is private stakeholder research.`
- Stakeholders page: `Research on these stakeholders is kept out of the activity log until you answer, skip or choose to see it.`

---

## 6. Workspace pages

### 6.1 Business map (`map`, `BusinessMap.tsx`)

**Jobs.** See the parts of the business as a tree. Accept, edit or reject parts an agent suggested (mapping proposals). Read the roll-up across parts: possible company-wide issues, symptoms and strengths, recommendations. Rate roll-up symptom criteria.

**Entry points.** Tab `Business map`. Default page of `#/w/<ws>`. Workspace list links. The parent breadcrumb. Tree links and source tags on this page.

**Data.** `GET .../tree`, `GET .../rollup` (failure ignored), `GET .../unit-proposals` for every node of the tree (`useBusinessMap`).

**Sections.**

1. `Tree`: nested links to each node's Business map. The current node has class `current`. Empty: `No tree.`
2. `Mapping proposals (N)`. Empty: `No open proposals. Run research with the mapping phase to get some.` Each proposal card: name, level tag, audiences tag, `under <parent>`, description, `Reasoning: ...`, `EvidenceList`.
   - `Edit` / `Hide edit` shows `Name`, `Description`, `Level`, `Audiences`.
   - `Accept` (becomes `Accept with edits` after an edit). **WRITE:** `POST /api/unit-proposals/<id>` with `{ action: 'accept', edits? }` (`api.resolveUnitProposal`). It creates the child workspace. Disabled while busy, with an empty name (tooltip `Name is required`) or no audience (tooltip `Select at least one audience`).
   - Input `reject reason (optional)` and `Reject`. **WRITE:** same route with `{ action: 'reject', reason? }`.
   - No confirmation.
3. `Decided proposals (N)` (collapsed `<details>`): `<name> — <status>`, then `→` and a tag link to the created child node.
4. `Roll-up` (when it loaded):
   - Flag box `Possible company-wide issues`: `<title> — seen in N units:` and a tag link per node.
   - `Symptoms & strengths` table `Source | Kind | Title | Criteria`. Source is a tag link to that node. Criteria are `CriteriaRatings` rated against the source node (**WRITE** ratings).
   - `Recommendations` table `Source | Priority | Title`, by priority. Not ratable here.

**States.** `loading…`, red error (load or action).

**Cross-links.** Tag links go to `#/w/<other node>` (its Business map).

### 6.2 Interview (`interview`, `Interview.tsx`)

**Jobs.** Describe the business to the interviewer agent, watch topic coverage, upload files as evidence.

**Entry points.** Tab `Interview`. Link `interview` on the workspace list.

**Data.** `GET .../interview` (turns and coverage).

**Steps.**

1. Type in the composer textarea. `Send` (primary), or Ctrl+Enter / Cmd+Enter. **WRITE:** `POST /api/workspaces/<ws>/interview` with `{ text }` (`api.sendInterview`). The message shows at once. If the server did not store it, the text goes back into the composer and the error shows. If the server stored it but the interviewer failed (502 with turns), the stored turns show and the error shows. `Send` is disabled while sending or when the text is empty.
2. Aside `Coverage`: each topic as `[x] topic` or `[ ] topic`.
3. Aside `Uploads (optional)`: `KPI exports, financials, decks, PDFs. Stored locally as evidence.` A file input (disabled while uploading). **WRITE:** `POST /api/workspaces/<ws>/uploads` multipart (`api.upload`). `uploading…`. Each uploaded file then shows as a link to `/api/artifacts/<id>` (new tab).

**States.** Turns labelled `You` and `Interviewer`. Empty: `Say hello — the interviewer will ask about your business.` While waiting: `interviewer is thinking…`. Errors in red. There is no loading text.

### 6.3 Audience & Personas (`personas`, `Personas.tsx`, `personas/Learning.tsx`)

**Jobs.** Read the personas built from evidence. Rate each profile field's confidence. Choose which personas the persona panel uses. Read what the tool learned from your reactions to a persona, and accept, edit, reject or retire those changes.

**Entry points.** Tab `Audience & Personas`. Lessons link `N persona proposals waiting`. `what replaced it` on a persona's resolved flag.

**Data.** `GET .../personas`, `GET .../persona-learning` (`personaLearningApi.view`), evidence flags.

**Page.** Intro: `Personas are built from evidence; their feedback on recommendations is simulated.` When learning is off: `Persona learning is off (config personaLearning.enabled).` Empty: `No personas yet — run research.` `loading…`. Errors in red.

**Persona card.**

- Segment, slug tag, audience tag, status, `v<version> · <agentMdPath>`, `EvidenceBadge` (persona).
- `LastReviewNote` when not verified.
- Toggle `Use in persona panel` (5.7).
- Table `Field | Value | Confidence (ratable) | Evidence`. Confidence is a `CriterionRating` (**WRITE** ratings). Evidence is a `<details>` with the count, opening an `EvidenceList`.
- Learning block (below).

**Learning block** (section `aria-label="what the tool has learned about <personaId>"`, shared with Stakeholders):

- `What the tool has learned` and its intro line.
- `Reactions not yet used by a retro: N (x agree, y disagree) on N different things.` with a link button `▸ show` / `▾ hide`. The first show loads `GET .../personas/<id>/signals` (no write). Signal list or `No reactions.` / `loading…`.
- Gate lines: `Enough for a change; the proposals below wait for your answer.`, `Enough for a change at the next retro.`, or `Not enough for a change yet: <what is missing>.`
- `Assumption (retro of <date>): ...`.
- Each pending proposal (class `pending`): tags `Proposed`, `<action> (<field>)`, `not helping` (engine proposals). The text in quotes, or a textarea (`aria-label="text of <id>"`, 400 max) while editing. Rationale. `Rests on N reactions (x disagree, y agree)` with `▸ show` for the cited signals. Input `Reason (optional)` (`aria-label="reason for <id>"`).
  - `Accept`: **WRITE:** `POST .../persona-proposals/<id>/accept` with `{ text?, reason? }` (`personaLearningApi.accept`). `text` is sent only when edited. Disabled while the edit box is empty.
  - `Edit` (not for retire proposals) opens the textarea.
  - `Reject`: **WRITE:** `POST .../persona-proposals/<id>/reject` with `{ reason? }`.
- Each active adjustment (card): tags `Active`, `<marker>.v<version>`, field, text, `Disagreement before X% of N · since Y% of M`, input `Reason (optional)`, `Retire`. **WRITE:** `POST .../persona-adjustments/<id>/retire` with `{ reason? }`.
- `Decided proposals (N)` details: status tag, label tag, final text, `by <actor> <date> — <reason>`.

One busy flag covers every learning button on the page.

### 6.4 Stakeholders (`stakeholders`, `Stakeholders.tsx`, `stakeholders/*`)

**Jobs.** Answer questions about your own stakeholders before seeing what the tool drafted, or skip them, or reveal the draft. Read stakeholder cards (own, at competitors, former). Add notes on what you know. Record position changes (left, moved, promoted, demoted, moved to another company, returned). Choose whether an unverified stakeholder is used. Handle learning proposals as on Personas.

**Entry point.** Tab `Stakeholders`. No other page links here.

**Data.** `GET .../stakeholders`, `GET .../stakeholder-questions`, `GET .../persona-learning`. Per card `GET .../stakeholders/<id>/statements` and, for own or former stakeholders, `GET .../stakeholders/<id>/positions`.

**Page.**

- Intro ending `Their reads of recommendations are simulated.`
- `KEPT_OUT_NOTE` while there is a round with hidden stakeholders (see 5.11).
- When off: `Stakeholder personas are off (config stakeholders.enabled).`
- `loading…` (first load only), errors in red.
- Empty: `No stakeholders yet — run research.`
- Order: question round, own open cards, one section per competitor (`<h3>` competitor name, `aria-label="stakeholders of <name>"`), `Former stakeholders`.

**Question round** (section `aria-label="questions for you"`, class `pending`). Shown when stakeholders are on and there are questions or hidden stakeholders.

| Control | Call |
|---|---|
| Heading `Questions for you (N stakeholders)` and `Skip all` | **WRITE:** `POST .../stakeholder-questions/answers` with `{ answers: [], skipAll: true }` (`stakeholdersApi.answer`) |
| Per hidden stakeholder (fieldset named by its label): label, type tag, `Skip` | **WRITE:** same route with `{ answers: [], skip: [id] }` |
| `Show what the tool found` | **WRITE:** `POST .../stakeholders/<id>/reveal` (`stakeholdersApi.reveal`). Recorded as a skip of its questions. |
| One textarea per question (`aria-label` = the question, 4,000 max) | none until sent |
| `Send answers` (primary) | **WRITE:** `POST .../stakeholder-questions/answers` with `{ answers }`. Only typed answers are sent. A stakeholder left blank stays in the round. Disabled until one answer is typed. |

Intro line `QUESTIONS_INTRO`: `The tool has drafted a picture of each of these. It will show you after you answer, so your answers are your own.` Node-level questions without a stakeholder are listed too. Hidden stakeholders with no open question are listed with only their buttons. After every change both lists and the learning block reload. No confirmation, including `Skip all`.

While stakeholders are off but some are hidden: `The tool found these stakeholders before the feature was turned off.` Each hidden stakeholder with only `Show what the tool found`.

**Stakeholder card** (section `aria-label="stakeholder <label>"`):

- Label, type tag, tag `simulated`, status, `v<version>`.
- A former colleague: `Former colleague, left <date>. Was <title> at <place>.`
- The relation (unless it repeats the title).
- Position block (below).
- Toggle `Use for reads and learning` when not verified (5.7).
- Profile table `Field | Value | Confidence | Evidence` (read only, no rating here). A former colleague shows `Combined` with an extra `Rests on` column (`from what we knew`, `from public sources`, `from both`, `concluded from both`) and `Sources disagree: ...`, then `What we knew` (`Nothing stored.`) and `What is public` (`Nothing found yet.`) with notes `Not used: the research that found this failed`, `Used, although the research that found this was not verified`, `Not combined yet`.
- `What you have told the tool`: list of statements `<text> (<source>[: <decision>], <date>)`, or `Nothing yet.` A textarea with placeholder `Add a note` (`aria-label="note about <id>"`, 4,000 max) and button `Add a note`. **WRITE:** `POST .../stakeholders/<id>/notes` (`stakeholdersApi.addNote`).
- Learning block (as on Personas).

**Position block** (own stakeholders still here, and former colleagues):

- `Position: <title or type>, since <date>`, or for a former colleague `Position: <title> at <company>` / `Position: not known`.
- `What research last saw: ...` with `evidence (N)` details.
- Link buttons: `Change position` (own), `Moved to another company` and `Returned` (former).
- The form (fieldset `aria-label="position of <id>"`):

| Field | When |
|---|---|
| `What changed`: `Left the company`, `Moved to another team or division` (disabled when the tree has no other node), `Promoted`, `Demoted` | `Change position` only |
| `Date` (no later than today) | always |
| `Where to`: each competitor, `A company not listed`, `Elsewhere` | left, moved on |
| `Company name` (required for not listed, `Optional` for elsewhere), `Site` (not listed) | left, moved on |
| `New name`, `Title there` | left, moved on |
| `Team or division` (with `Stays here` for promoted and demoted) | moved, promoted, demoted, returned |
| `Type` (stakeholder types) | moved, promoted, demoted, returned |
| `New name` | returned |
| `Title`, `Note` | as above, `Note` always |

`Save` (disabled until the form is complete). **WRITE:** `POST .../stakeholders/<id>/position` (`stakeholdersApi.changePosition`). A refusal shows in the server's words (for example a 409 when the name is in use where the person goes) and keeps the form. On success the history and the lists reload, so the card can move to another section. `Cancel` closes it.

### 6.5 Research (`research`, `Research.tsx`)

**Jobs.** Start a run with chosen phases. Stop running research. Follow runs, tasks and live events. Open a task's council. See what changed between scheduled runs. Read the orchestrator's plan and the review rounds. Answer pending requests.

**Entry points.** Tab `Research`. Link `research` on the workspace list. Task links `task <id>` in evidence badges and panels, which use the focus route `#/w/<ws>/research/<runId>/<taskId>` (in the node where the task runs, which can be another node).

**Focus route.** Selects that run, gives the task row class `focus` (highlighted) and scrolls it to the centre once the tasks load. The row id is `task-<taskId>` (`taskRowId`).

**Data.** `GET .../runs`, `GET .../tasks?runId=`, `GET .../decisions?kind=task_proposal`, `GET .../decisions?kind=review`, `GET .../changes`, events stream.

**Sections, top to bottom.**

1. `Research` heading, then the "Waiting on you" banner, then errors.
2. `Start a run`: phase checkboxes `mapping` (unchecked), `market_research`, `competitor_discovery`, `deep_dives`, `stakeholders`, `flow_ranking`, `synthesis`, `persona_panel`, `scoring` (all checked). `Start research` (`Starting…`, disabled with no phase). **WRITE:** `POST .../research` with `{ phases }` (`api.startResearch`). The latest run becomes selected.
3. `Research is running` (while any run is running or a stop is in progress): `Stop research` (`Stopping…`) opens a confirmation with `STOP_RESEARCH_NOTE`: `Running agents are stopped. You can start again later; finished work is kept.` `Yes, stop it` **WRITE:** `POST .../research/stop` (`api.stopResearch`). It stops runs and agents, requeues tasks and closes their pending requests. `Keep it running` closes the confirmation.
4. `What changed`: `Differences between consecutive scheduled runs of the same phase.` Empty: `No scheduled runs compared yet.` Each entry: schedule name, phase, date, ` — no changes` when empty, counts (`N new finding(s)`, `N finding(s) changed (new version)`, `N finding(s) retracted`, `N finding(s) confirmed unchanged`, `N new flow(s)`, `N flow(s) changed (new version)`, `N flow(s) confirmed unchanged`, `N flow(s) moved in a ranking`), `No longer found: ...`, and `Screenshot changed: <label> (before / after)` with artifact links.
5. `Runs`: one link button per run, `<phase> — <status>`, with start and end dates. The selected run has class `current`. Empty: `No runs yet.`
6. `Tasks` table `Phase | Type | Subject / brief | Model | Round | Status`. Status is a `status <status>` span. A council-reviewed task adds `Show the council` / `Hide the council` (`aria-expanded`), which opens a row with the `CouncilTable` (region `aria-label="council of task <id>"`). No empty text.
7. `Live`: the stream's events, newest first, at most 200 shown of the last 500 kept. Each line: the run id's last 6 characters and a one-line description. Empty: `waiting for events…`. The log starts empty on each visit.
8. Aside `Orchestrator plan`: last 20 `task_proposal` decisions. Aside `Review rounds`: last 30 review decisions with date and tag `council member: <name> (<lens>)` or `council review`.

Runs and tasks reload 0.5 s after `run_status` or `decision` events. There is no link from a task to the outputs it produced.

### 6.6 Findings & Evidence (`findings`, `Findings.tsx`, `Hypotheses.tsx`)

**Jobs.** Read what is going badly and well. Read every finding with its evidence. Choose which findings recommendations may use. Rate criteria. Review symptom hypotheses: choose which feed the interviewer's drill-down, and correct their text or confidence.

**Entry points.** Tab `Findings & Evidence`. `what replaced it` on a hypothesis's resolved flag.

**Data.** `GET .../findings`, `GET .../symptoms`, `GET .../hypotheses` (`feedbackApi.listHypotheses`), evidence flags. Findings reload on `task_status`.

**Sections.**

1. Two columns `What's going badly` and `What's going well`. Cards: title, detail, `CriteriaRatings` (symptom), `EvidenceList` when there is evidence. Empty: `none yet`.
2. `Symptom hypotheses (N)` (only when there is one, superseded ones left out). Card: `Symptom: <title>`, status (`pending` when none), `EvidenceBadge` (hypothesis), the hypothesis with `(N% confidence)`, toggle `Use in interview drill-down`. Details `Correct this hypothesis`: `Hypothesis` textarea, `Confidence %` (0 to 100), `Why`. `Save correction` (disabled until the text or confidence changed and is valid). **WRITE:** `POST /api/hypotheses/<id>/correct` with `{ hypothesis?, confidence?, reason? }` (`feedbackApi.correctHypothesis`).
3. `Findings (N)`. Card: subject, status, date, claim, toggle `Use in recommendations`, `LastReviewNote` when not verified, `CriteriaRatings` (`relevance`, `reliability`, `novelty`), `EvidenceList`. Superseded findings stay listed, marked, with the toggle disabled.

**States.** `loading…`, errors in red. No empty text for findings.

### 6.7 Competitors (`competitors`, `Competitors.tsx`)

**Jobs.** Read the competitors, highest threat first. Rate each criterion. Decide which competitors are used.

**Entry points.** Tab `Competitors`. `what replaced it` on a competitor's resolved flag.

**Data.** `GET .../competitors`, reloaded on `task_status` and on `save_competitor` decisions. Evidence flags.

- Intro: `Comparison areas: 5 = the competitor is much better than you, 3 = on par, 1 = much worse.`
- Used list (verified, or included by you): name, site, status when not verified, `EvidenceBadge`, six `CriterionRating`s, toggle `Use this competitor` (checked), `EvidenceList`.
- Empty used list: `No verified competitors yet — run competitor discovery.`
- Collapsed details `N competitor(s) not used (pending, unverified, failed or excluded)`: name, site, status, `LastReviewNote`, toggle (unchecked), `EvidenceList`. No ratings and no evidence badge here.
- Superseded competitors are not shown at all.
- `loading…`, errors in red.

### 6.8 Flows (`flows`, `Flows.tsx`, `FlowDetail.tsx`, `flows/*`)

**Jobs.** Compare how companies handle a job (signing up, paying...) by flow type. Read the ranking and how each score is made. Agree or disagree with a position. Rule that one flow is better than another, keep, drop or remove rulings. Open a flow and read its steps, checks, reviews and simulated persona verdicts. Correct a check answer or what a review is about. React to a persona verdict. Compare two flows step by step. Edit checklists. Accept, edit, reject or merge proposed flow types and checklists.

**Entry points.** Tab `Flows`. `what replaced it` on a flow's resolved flag. Flow detail and comparison are opened only from inside the page (no URL).

**Layout.** Intro line. Left aside: `Flow types` and the page's own `Waiting on you (N)` (flow proposals, separate from the banner). Main area: the ranking plus the checklist, or a flow detail, or a comparison.

**Flow types list.** One link button per type (class `current` when picked) with `N flows` and a `proposed` tag. Empty: `No flow types yet: they appear when research walks the flows.` Default type: the picked one, else the first active type with flows, else the first active type, else the first. Data: `GET .../flows/types` (`flowsApi.types`).

**Ranking** (`GET .../flows/rankings/<typeId>[?persona=&variants=all]`, `flowsApi.ranking`):

- Heading (type name) and definition.
- `Judged by` select (`aria-label="persona filter"`): `all personas` or one persona. Re-queries the ranking.
- Checkbox `show every way through (not only each company's main one)`. Re-queries with all variants.
- Flags: `Not ranked until you accept this flow type.` (proposed type), `No persona judgment: this part of the business has no usable persona yet, so the order rests on the checklist alone.`, `Ranked on one persona's simulated verdicts only.`
- Notice (after an action) or red error.
- Empty: `No flow of this type has been walked yet.`
- Table (class `ranking`) `# | Flow | Rank score | Checklist | Personas (simulated) | Reviews | Notes | (actions)`. Each row has `data-flow="<flowId>"`.
  - `#` is `—` for an unranked type. Flow: label, `EvidenceBadge` (flow), flow name. Personas: `wins x/y`. Reviews: `N (k neg)`.
  - Notes: tags `partial`, `no comparison`, `overridden`, `shared position`, `decided by personas` (simulated style), `stopped at: <reason>`, `N of M steps not as expected`, `Your reason: ...`.
  - Actions: `open`, `compare` (more than one row), `agree / disagree` (ranked type), `override` (ranked type, more than one row).
- Clicking an action opens a row panel under the row (`tr.row-panel`). One panel at a time. Clicking the same action again closes it.
- Under the table: `Rank score = X% checklist + Y% personas. ...` (or checklist alone), ignored-ruling sentences, `Your rulings` (the override list), and `Waiting on you: 1 new flow type, 1 checklist to accept.`

**Row panels** (`flows/RowPanel.tsx`). Each has a reason box `Why? (optional)` (`aria-label="reason"`, 2,000 max, a counter near the limit).

| Panel | Steps | Call |
|---|---|---|
| `data-panel="react"` | `Is position N right for <name>?` then `Agree` or `Disagree` | **WRITE:** `POST .../flows/<flowId>/reaction` with `{ flowTypeId, reaction, reason? }` (`flowsApi.reactToPosition`). Notice `Recorded: you agree with this position.` The ranking does not change. |
| `data-panel="override"` | `<name> is better than` select (`aria-label="better than"`), note `Your ruling always wins over the scores. A new ruling on the same two flows replaces the earlier one.`, `Save ruling` | **WRITE:** `POST .../flows/overrides` with `{ flowTypeId, winnerFlowId, loserFlowId, reason? }` (`flowsApi.override`). Notice `Your ruling is saved; the ranking follows it.` The panel closes. |
| `data-panel="compare"` | `Compare <name> with` select (`aria-label="compare with"`), `Compare` | opens the comparison. No write. |

**Rulings list** (`OverrideList`, each `data-override="<id>"`): `<winner> is better than <loser>`, `your ruling, <date>`, `Your reason: ...`.

- A ruling whose flow was walked again (class `pending`): `Still holds? One of these flows was walked again since you ruled.` Reason box, `Keep` or `Drop`. **WRITE:** `POST .../flows/overrides/<id>/confirm` with `{ keep, reason? }` (`flowsApi.confirmOverride`).
- Any other ruling: details `Remove this ruling`, reason box, `Remove ruling`. **WRITE:** `DELETE .../flows/overrides/<id>` with `{ reason? }` (`flowsApi.revokeOverride`).

**Checklist** (`flows/ChecklistPanel.tsx`, `GET .../flows/checklists?flowTypeId=`). Heading `Checklist`. Cards `Checks for <type>` (the type's own, if any) and `Checks for every flow` (`data-checklist="<id>"`): version, origin (`built in`, `drafted by an agent`, `edited by you`), coverage sentence, table `Check | Score | Weight`.

- `Edit` turns cells into inputs: question (`aria-label="question of <key>"`), weight (`aria-label="weight of <key>"`, above 0 up to 100), `Remove` checkbox (`aria-label="remove <key>"`), and coverage % (`aria-label="checklist coverage"`). `Keep at least one check.` Reason box. `Save checklist` (disabled until something valid changed). **WRITE:** `POST .../flows/checklists/<id>/edit` (`flowsApi.editChecklist`). Saves a new version. Notice `Checklist saved. No flow needs a re-walk.` or `... N flows need a re-walk to answer all its checks.` The ranking reloads. `Cancel` closes.
- Adding checks is not offered.

**Flow proposals** (`flows/FlowProposals.tsx`, in the aside). Heading `Waiting on you (N)`. Empty: `Nothing to decide.` Each has a reason box. Each card has `data-proposal="<id>"`.

| Proposal | Controls | Call (all **WRITE**) |
|---|---|---|
| New flow type (tag `new flow type`) | `Accept`, `Edit` then `Save changes` (fields `aria-label="flow type name"`, `aria-label="flow type definition"`), `Reject`, `Same job as` select (`aria-label="merge into"`) and `Merge` | `POST .../flows/types/<id>/decision` with `{ action: 'accept' | 'edit' | 'reject' | 'merge', ... }` (`flowsApi.decideFlowType`). Notices `Flow type accepted.` etc. |
| Checklist (tag `checklist`) | `N checks` details, coverage input (`aria-label="coverage"`), `Accept` (disabled when coverage is invalid), `Reject` | `POST .../flows/checklists/<id>/decision` (`flowsApi.decideChecklist`). Notice says how many flows need a re-walk. |

The ranking and checklists reload after a decision.

**Flow detail** (`FlowDetail.tsx`, class `flow-detail`, `GET .../flows/<flowId>`). Link `← back to the ranking`.

- Heading `<subject> — <flow name>`. Tags: `main way: <variant>` or `other way: <variant>`, `partial` with stop text, `earlier version`, `rests on material you uploaded`. `EvidenceBadge` (flow). `version N · first seen <date>`. `Goal: ...`. `Starts at <link>` (http and https only, opens in a new tab).
- `Why it is here`: `Checklist score X · personas (simulated) Y` (or `no comparison`) and the explanation.
- `Steps`: `N of M steps not as expected` and an ordered list of step cards (class `flow-step`, anchor `flow-<flowId>-step-<n>`): screenshot link (new tab) or `no screenshot`, `What was done`, `Expected` (with a tag like `not as expected: asked for more`, or `as expected`, or `not recorded`), `What we saw`, `What it asked for`, `Error`. Then `Anything else notable: ...`.
- `Checks` table `Question | Answer | Rests on` (each row `data-check="<key>"`). Answer words such as `yes, passes`, `no, fails`, `does not apply`, plus `corrected by you` and the note. Rests on: link buttons `step N` (scroll to the step), `N reviews`, mismatch notes. Link `correct` opens `The right answer` select (`aria-label="corrected answer"`, scored checks pass / fail / does not apply, others recorded / does not apply), `Note` (`aria-label="note"`), reason box, `Save answer`. **WRITE:** `POST .../flows/<flowId>/checks` (`flowsApi.correctCheck`). Notice `Answer corrected; the checklist score is updated.` Empty: `No check answered yet.`
- `Reviews (N)` (each `data-mention="<id>"`): the quote, or `Quote withheld: its stored copy is private stakeholder research.`, then source type, `source` link, date, polarity, rating, and `counted in the review numbers` or `not counted (too old, or not clearly about this flow)`. `About the check: ...`. Details `not about this` (`data-attribution="<id>"`): radios `not about this flow`, `about a different check`, `about a different flow type`, selects (`aria-label="which check"`, `aria-label="which flow type"`), reason box, `Save`. **WRITE:** `POST .../flows/mentions/<id>/attribution` (`flowsApi.correctAttribution`). Notice `Saved: the review is filed where you said.` Empty: `No review found for this flow.`
- `What the personas said (simulated)` and `These are simulated judgments by personas, not evidence.` Verdict cards (class `card simulated`, `data-verdict="<id>"`): tag `simulated`, persona, outcome (`clearly prefers this flow over X`, `a tie with X`), stage, confidence, reason. Details `agree / disagree` with reason box and `Agree` / `Disagree`. **WRITE:** `POST .../flows/verdicts/<id>/reaction` (`flowsApi.reactToVerdict`). A disagree notice adds `The persona looks at this pair again in the next ranking round.` Verdicts not part of the score are in a details `N verdicts not part of the score (the other flow is not in the current ranking)`. Empty: `No comparison: no persona has judged this flow.`
- `Your rulings`: the override list (Keep, Drop, Remove ruling as above). Empty: `No ruling on this flow.`

**Comparison** (`flows/FlowCompare.tsx`, class `flow-compare`, `GET .../flows/compare?a=&b=`). Read only. Link `← back to the ranking`. Heading `<type>: <A> and <B>`. Two columns with step count, friction line, `partial`. One row per step (`no step N` on the missing side). `What the personas said about this pair (simulated)` with read-only verdict cards, or `No persona has judged this pair.` Your rulings on the pair, with `Waiting for you to say whether it still holds (see the ranking).`

**States.** `loading…` for ranking, checklist, detail and comparison. Errors in red. All write buttons are disabled while busy. No confirmations.

### 6.9 Strategy (`strategy`, `Strategy.tsx`)

**Jobs.** Read the recommendations in priority order. Open each one's findings and their evidence. Rate priority and criteria. Read the simulated persona panel and stakeholder reads. React to reads and record real decisions. Choose which recommendations go to the persona panel. Show failed ones. Act on evidence-changed flags. Edit the global priority weights.

**Entry points.** Tab `Strategy`. `what replaced it` on a recommendation's resolved flag. Settings mentions it in text.

**Data.** `GET .../recommendations`, `GET .../findings?scope=tree` (to resolve cited findings anywhere in the tree), `GET .../stakeholders`, evidence flags, per row stakeholder reads, `GET .../scoring-weights`.

**Page.**

- Intro: `Ranked by priority (evidence-backed criteria). Persona feedback is simulated and shown separately; by default it does not affect priority.`
- `N recommendation(s) hidden (failed review or superseded by a later revision).` When failed ones are hidden, checkbox `Show failed (N)` (`aria-label="show hidden recommendations"`). It shows the section `Failed review (hidden)`: cards with title, status, summary, `LastReviewNote`, toggle `Use in persona panel`. Ticking that toggle includes the recommendation and returns it to the main table.
- Table (class `strategy`) `# | Recommendation | Priority | Criteria (evidence-backed) | Simulated` (the last header has class `simulated`, its cells `td.simulated`).
  - Recommendation cell: title, status, `EvidenceBadge`, summary, `LastReviewNote` when not verified, toggle `Use in persona panel`, then the cited findings: `no findings cited`, or details `N findings`. Each finding is a nested details `<subject>: <claim> <status>` with a tag `from <source node id>` when it is from another node (raw id, not a link). Opening it shows its `EvidenceList`. Missing ones: `<id> (not found)`.
  - Priority cell: a `CriterionRating` for `priority`.
  - Criteria cell: `CriteriaRatings`.
  - Simulated cell: persona panel (5.9) and stakeholder reads (5.10).
- No empty text for the table. `loading…`. Errors in red.

**Priority weights** (heading `Priority weights`):

- Text: `Weights apply to all workspaces. Saving rescores every recommendation and is logged as a decision. Persona weight is the share of simulated feedback in priority (default 0).`
- Table `Criterion | Weight | Proposed from your ratings` (last column only when there is a proposal). Number inputs `aria-label="weight <key>"` for `upside`, `difficulty`, `cost`, `timeToValue`, `risk`, `confidence`, `strategicFit`, `competitiveUrgency`, and the row `personaWeight (simulated)` (`aria-label="persona weight"`). Invalid inputs get class `invalid` and `Weights must be numbers ≥ 0: ...`.
- `Save weights` (`Saving…`). **WRITE:** `PUT .../scoring-weights` with `{ weights, personaWeight }` (`api.putScoringWeights`). Global for every workspace, rescores everything and logs a decision. Afterwards `saved (decision <id>)` and the recommendations reload. Disabled until edited and valid. No confirmation.
- `Use proposed` fills the proposed values (no call). `Revert` drops the draft.

### 6.10 Review queue (`review`, `ReviewQueue.tsx`)

**Jobs.** Act on items whose evidence changed. Rate every agent criterion you have not rated yet.

**Entry point.** Tab `Review queue`. No other page links here.

**Data.** `GET .../review-queue`, evidence flags.

**Evidence changed section** (first on the page, class `evidence-changed`). Hidden when nothing is flagged and nothing was resolved lately.

- Heading `Evidence changed (N)` with `Items that cite a fact or screenshot that changed after they were made.`, or `Evidence changed` with `Nothing is flagged now.` when only resolved ones are listed.
- One card per flagged item: item type tag, item name (or `an item you can't see here`), in-progress tags with `task <id>` links, the chain of each queued flag, and the full panel (5.8) already open. No badge click needed. The card does not link to the item's page.
- `Resolved in the last 7 days (N)` (details, open by default): type tag, name, resolution text.
- Load error: `Could not load the evidence-changed flags: <message>`.

**Rating queue.**

- `Items with criteria you haven't rated yet. Rated criteria drop off the queue.`
- Each card: tag with the target type (or `persona feedback (simulated)` in simulated style) and the title, then `CriteriaRatings` of the unrated criteria only. A rated criterion leaves at once, and the card leaves when none is left.
- `loading…`. Empty: `All caught up.` Errors in red.
- Cards do not link to the item's page.

### 6.11 Decision log (`decisions`, `DecisionLog.tsx`, `FeedbackLog.tsx`, `Outcomes.tsx`)

**Jobs.** Browse every agent decision, filtered by kind. Rate decision confidence and review scores. Download the training export. See what the export leaves out. Read your own feedback history. Read calibration (where your ratings disagree with agents) and decision outcomes. Propose, edit and apply a prompt calibration patch for one role.

**Entry point.** Tab `Decision log`.

**Top row.**

- `Kind` select: `all`, `decision`, `review`, `pushback`, `task_proposal`, `persona_feedback`, `score`, `flow_verdicts`. Re-queries `GET .../decisions?kind=`.
- Link `Export decisions + ratings (JSONL)`: download of `GET .../export`.
- `Compute export exclusions`: `GET .../export/summary` (`api.exportSummary`). No write. `Runs the whole export, so it is computed only when you ask.` Result (`aria-label="export summary"`): headline (for example `The export leaves out N judgment(s) by default (and M other line(s)).`), one line per cause, the include hint and a link `Export including uploads (JSONL)` (`GET .../export?includeUploads=1`).

**Decisions table** `When | Role / model | Kind | Payload | Refs | Prompt | Rate`. Kind tags `persona_feedback` and `flow_verdicts` are in simulated style. Payload is a details (summary and JSON) or `WITHHELD_TEXT`. Rate shows `CriteriaRatings` for `confidence` and `score` when the decision has them. New decisions are appended live. `loading…`, errors. No empty text.

**`Your feedback`** (`FeedbackLog`, `GET .../feedback`). `Every override, edit, correction, answer and approval you made, with the agent run and prompt version it applied to.` Table `When | Who | Action | Target | Change | Reason | Agent run / prompt`. Action is a label tag (for example `include override`, `evidence change: still holds`). Change is a details with before and after JSON. Empty: `No feedback yet.`

**`Calibration`** (`GET .../calibration`). `Where your ratings disagree with the agents, per criterion.` Table `Target | Criterion | n | Agree rate | Mean delta`, and a second table by role and task type when present. No empty text.

**`Decision outcomes`** (`GET .../outcomes[?scope=tree]`). Checkbox `Whole business tree`. Table `Role | Task type | Prompt | <labels> | Total`. `loading…`. Empty: `No outcomes yet.`

**`Prompt calibration patch`.** `Builds a prompt appendix for one role from the ratings you disagreed with. Nothing is written until you apply it.`

1. `Role` select: `orchestrator`, `worker`, `reviewer`, `interviewer`, `persona`, `synthesizer`. Changing it clears the draft.
2. `Propose patch` (`Proposing…`): `POST .../calibration/prompt-patch` with `{ role }` (`api.proposePromptPatch`). No write.
3. `Based on N disagreement(s)` (` (edited)` once changed), and the patch in a textarea (`aria-label="Patch text"`).
4. `Apply patch` (primary, disabled when empty). **WRITE:** `POST .../calibration/prompt-patch/apply` (`api.applyPromptPatch`). Afterwards `Applied. Written to <path> (decision <id>).`
5. `Discard` drops the draft.

**Cross-links.** Applied patches show on Usage & prompts under `Calibration history`, where they can be reverted. No link between the two.

### 6.12 Schedule (`schedule`, `Schedule.tsx`)

**Jobs.** See recurring research runs, turn them on or off, add one.

**Data.** `GET .../schedules`.

- `Recurring runs while the local server is running; missed runs execute on next start.`
- Table `Name | Cron | Phases | Last run | Enabled`. Last run shows `never` when empty. The Enabled checkbox **WRITES** at once: `PATCH .../schedules` with `{ id, enabled }` (`api.updateSchedule`). No empty text.
- `New schedule`: `Name` (placeholder `weekly competitor re-walk`), `Cron` (default `0 9 * * 1`), `Phases` checkboxes (every phase but `mapping`, default `deep_dives`), `enabled` (checked). `Add schedule` (disabled while saving or with no name, no cron or no phase). **WRITE:** `POST .../schedules` (`api.createSchedule`). The form resets on success.
- Errors in red. There is no edit or delete of a schedule, only on and off.

### 6.13 Usage & prompts (`usage`, `Usage.tsx`, `logic/usage.ts`)

**Jobs.** See cost and budgets. Compare prompt versions per role. Read a prompt's text. Revert a calibration patch. Browse agent runs and read a run's events.

**Data.** `GET /api/costs?workspaceId=`, `GET .../metrics/prompt-versions`, `GET .../calibration/versions`, `GET .../agent-runs`, `GET .../plants` (to mark plant runs). Costs and runs reload when a run ends.

**Sections.**

1. `Costs`: `$X · N tokens · N runs`, ` · N usage records without a price`, the pricing version and where to edit it. A card per budget: `<kind> budget: spent ... of ...`, ` (N extensions)`, and when exceeded (flag style) ` — extension denied, new runs stopped` or ` — reached; approve the request above to continue` (the banner). Four tables: `By role`, `By model`, `By prompt version`, `By task` (first 20), each `Runs | Input | Cache read | Output | Cost`. `Loading costs…`, errors.
2. `Prompt versions`: table `Role | Version | First used | Runs | Ratings | Agree | Mean Δ | Tasks | Pass | 1st-round pass | Rounds | Cost`. Each version is a link button that opens the prompt text card (`GET /api/prompts/<hash>`): `Prompt version <hash>`, role, `Close`, the text.
3. `Calibration history`: `Approved prompt patches of this business, per role. Reverting restores an earlier appendix and is logged.` One card per role with versions (date, source tag, `current` tag, actor, `N lines` or `(no calibration)`). `Revert to this` on non-current versions. **WRITE:** `POST .../calibration/versions/<id>/revert` (`usageApi.revertCalibration`). No confirmation. Afterwards `Reverted <role> calibration (decision <id>).` Empty: `No calibration patches yet.`
4. `Agent runs`: a line about planted-defect runs when there are any. Table `Started | Role | Model | Prompt | Status | Attempts | Failure | Tokens | Cost`. Role adds the task type, `rN`, and the tag `Planted-defect audit` for plant runs. Prompt is a link button to the prompt text. Failure shows `WITHHELD_TEXT` for withheld failed runs. Button `Events` per run (selected row gets class `current`).
5. Run events card: `Run <id>`, `events a–b of N`, `Previous`, `Next` (pages of 100), `Close`. The plant note for plant runs. Attempts list (`attempt N: exit X, rate limited — reason, back-off N s`). The event log, or `WITHHELD_TEXT` for withheld runs.

### 6.14 Knowledge (`knowledge`, `Knowledge.tsx`, `logic/knowledge.ts`)

**Jobs.** Search everything BIF knows. Browse entities and open their cards. Open any fact, document or record with its evidence. Retract a fact, or retract it as a duplicate of another. Apply an unverified update. Merge or reject entity merge suggestions. Review stale facts and conflicts. See recent changes. Prune stored files nothing refers to.

**Entry point.** Tab `Knowledge`.

**Scope.** Radios `This part of the business` and `Whole business` (default this part). Every list re-queries with `scope=node` or `scope=tree`.

**Data.** `GET .../knowledge/stats`, `/entities`, `/stale`, `/conflicts`, `/merge-suggestions`, `/changes`, on demand `/search`, `/entities/<id>`, `/items/<id>` (all pages), `/gc`.

**Sections.**

1. Stats line: `N usable facts (N stale, N unverified updates, N conflicts), N documents, N entities, N merge suggestions`.
2. Notice after an action (`retracted <id>`, `applied update <id>`, `entities merged`, `suggestion rejected`, `pruned N file(s)`), or red error.
3. Search form: input (`aria-label="search the knowledge store"`, placeholder `Search facts, documents, entities…`) and `Search` (Enter works). Results: `Results for “q” (<scope>)`, ` — no exact match, showing any-word matches`, `no matches`. Each hit: type tag, title as a link button (opens the item, or the entity card for `ent_` ids), source tag, flag tags, entity name, upload mark, and the snippet as untrusted evidence text.
4. Left panel: the open item, else the open entity card, else `Pick an entity or a search hit to see its card and evidence.`
   - Entity card: name, kind tag, `home <node>`, upload mark, card lines where `[fnd_...]` style ids are link buttons, `N more lines left out`.
   - Item detail: `← back`, kind tag, id, source tag, upload mark, field list (evidence fields as untrusted text with `evidence from <artifact> (untrusted text)`), item parts with `open` links and evidence. `(outside this part of the business: switch to whole business)` where it applies. `N more item(s) not loaded`.
   - For a current fact: `Retract this fact`. **WRITE:** `POST .../knowledge/facts/<id>/retract` (`knowledgeApi.retractFact`, no reason sent from the UI). And `Duplicate of (fact id)` (placeholder `fnd_…`) with `Retract as a duplicate`. **WRITE:** same route with `{ duplicateOf }`.
   - On an `unverified update` part: `Apply this update`. **WRITE:** `POST .../knowledge/facts/<id>/accept-replacement` (`knowledgeApi.acceptReplacement`).
5. Right panel `Entities (N)`: link button per entity, kind tag, `N facts`, source tag, upload mark.
6. `Merge suggestions (N)` (only when any): `“A” may be the same as “B”`, kind tags, similarity, upload mark. `Merge` **WRITE:** `POST .../knowledge/merge-suggestions/<id>/accept`. `Not the same` **WRITE:** `.../reject`.
7. `Stale facts (N)`, `Conflicts (N)`, `Unverified updates (N)` (each `none` when empty). Each fact: claim as a link button, entity, `vN <lifecycle> · <status> · confirmed <date or never> · age N / ttl N days`, source, upload mark. Unverified updates add `Apply` (**WRITE**, `acceptReplacement`).
8. `Recent changes (N)`: change tag and text (`old → new` for replacements), `upload-derived` tag. Empty: `nothing changed recently`.
9. `Storage`: `Show storage report` loads the report. Totals sentence, `Nothing is removed automatically. Pruning removes only the stored file; the description and extracted text stay.`, per-node lines, candidate files with checkboxes (title, kind tag, size, last captured, age, node, `upload-derived` tag), `N more not listed`. `Prune N selected file(s)` **WRITE:** `POST .../knowledge/gc/prune` with `{ artifactIds }` (`knowledgeApi.prune`). Refused as a whole if a file is still referenced, and the error lists each refused file. No confirmation.

All action buttons are disabled while one runs. After an action every list reloads.

Not in the UI: `knowledgeApi.setFactScopes` and `knowledgeApi.artifactText` exist in `api.ts` but no view calls them.

### 6.15 Lessons (`lessons`, `Lessons.tsx`, `logic/lessons.ts`)

**Jobs.** Accept or reject rules BIF proposes for an agent role. See active rules and whether they help. Propose taking a rule out. Run the signal check or the weekly retro now. Read past rules and retros. Jump to persona proposals waiting elsewhere.

**Entry point.** Tab `Lessons`.

**Data.** `GET .../lessons`, persona learning. Reloads on `task_status` and `decision`.

- Intro: `Rules learned from ... per role, for this whole business. Nothing reaches a prompt until you accept it.`
- Settings line: `Lessons on` / `Lessons off (config lessons.enabled)`, thresholds, `weekly retro (<cron>, next <date>)` or `off`.
- `Check signals now` **WRITE:** `POST .../lessons/evaluate`. Notice `Signals checked.`
- `Run retro now` (disabled when the retro is off) **WRITE:** `POST .../lessons/retro`. Notice `Retro started; its proposals appear here when it ends.`
- `Waiting for you (N)`:
  - Link `N persona proposals waiting` to Audience & Personas, ` on Audience & Personas.`
  - Link `N proposal(s) about you waiting` to You, ` on You.`
  - Empty: `No proposals.`
  - Each proposal (class `pending`): action, role and source tags, the text, rationale, evidence list (kind, id, task, quote), what accepting does, input `Reason (optional)` (`aria-label="reason"`), `Accept` **WRITE:** `POST .../lessons/proposals/<id>/accept`, `Reject` **WRITE:** `.../reject`. Notices `Accepted.` / `Rejected.`
- `Active rules`: per role counts, then each rule card (role, `<marker>.vN`, source or category, text, who accepted it and when, prompt version before and after, effect verdict, clean streak, a per-version table `Prompt version | Rule | Tasks | With this category | Pass rate | Rating agreement | Cost`). `Propose taking it out` **WRITE:** `POST .../lessons/rules/<id>/propose-retire`. Notice `Retirement proposed: accept it below to take the rule out.` Empty: `No active rules.`
- `Past rules`, `Retros` (`No retro yet.`), `Decided proposals`.
- `Loading…`, errors in red.

### 6.16 Audits & experiments (`experiments`, `Experiments.tsx`, `PlantedDefects.tsx`)

**Jobs.** Have another model re-review verified work (reviewer audits), now or on a schedule. Plant known defects into copies of passed work to measure the reviewer's catch rate. Re-run a finished task under two arms (model or prompt version) and compare.

**Entry point.** Tab `Audits & experiments`. Usage's plant note points here in text.

**Reviewer audits** (`GET .../audits`, polled every 2 s while any runs):

- Intro text. Summary `N audits · N agree · N misses · N invalid · N skipped · miss rate X%` and ` · N running…`.
- `Tasks` number (1 to 50, default 5) and `Audit now` **WRITE:** `POST .../audits` with `{ n }` (`wpfApi.startAudit`).
- Table `When | Task | Reviewer | Score | Auditor | Score | Result`. A miss row gets class `flag` and lists the auditor's issues. Result shows `agrees (passed)`, `MISS: auditor failed it`, `auditor gave no valid review`, `skipped (no other model)`, `running…`, `failed: <reason>`, or `WITHHELD_TEXT`.
- `Audit schedules`: each `<cron> · N tasks · on/off · last run <date>` with `Turn off` / `Turn on` **WRITE:** `POST /api/audit-schedules/<id>` with `{ enabled }`. `Cron` input (default `0 3 * * 1`) and `Add schedule` **WRITE:** `POST .../audit-schedules` with `{ cron, n }` (uses the Tasks number).

**Planted defects** (`GET .../plants`, polled while any runs):

- Intro text. Week line and counts line.
- `Plants` number (default 4, max from the server or 10) and `Run now` **WRITE:** `POST .../plants` with `{ n }` (`plantsApi.start`).
- Table `When | Task | Item | Field | Defect | Variant | Reviewers | Result`. A missed plant row gets class `flag`. `Details` / `Close` per row.
- Detail card (`data-testid="plant-detail"`, `GET .../plants/<id>`, polled while running): `planted defect, not real research`, item, field, defect, `Before` and `After (planted)`, result, each reviewer's verdict, score, locating issue and issues.

**Experiments** (`GET .../experiments`, `GET .../tasks`, `GET /api/config`, polled while one runs):

- Intro text (results are kept apart, browser tasks are off unless allowed).
- Form: `Task` select (finished tasks only, `choose a finished task`), `Name`, `Repeats` (1 to 5). For a browser task, a warning box saying the real-world actions repeat per arm and repeat, with checkbox `I understand: these actions will be repeated` when allowed, or `Experiments on browser tasks are off (set experiments.allowBrowser in Settings).` Arms `Arm A` and `Arm B`: `Worker model` (`task's model` or an enabled model) and `Worker prompt version` (placeholder `current`).
- `Start experiment` **WRITE:** `POST .../experiments` (`wpfApi.startExperiment`). Validation errors show in red before any call (`pick a finished task`, `repeats must be 1–5`, `arms A and B are the same: change the model or prompt version of one`, browser rules).
- List of experiments (name link button, status, date, arms). Clicking one opens the comparison card: `Worker model`, `Worker prompt`, `Reviewer`, `Finished tasks`, `Review pass rate`, `First-round pass rate`, `Mean rounds`, `Mean review score`, `User ratings (agree)`, `Cost`, `Cost per task`, per arm. `Loading experiment…`.

### 6.17 Metrics (`metrics`, `Metrics.tsx`, `logic/metrics.ts`)

**Jobs.** Read quality and cost over time and by role, task type, prompt version or model. Read failures, review issues, outcome labels, lessons effect, knowledge use, reviewer catch rate, and on demand the training export exclusions.

**Entry point.** Tab `Metrics`. Read only (no writes).

- Filters: `Scope` (`Whole business` default, `This part only`), `Group by` (`Role` default, `Task type`, `Prompt version`, `Model`), `Per` (`Day` default, `Week`), `From`, `To` dates, checkbox `Include experiment and audit runs` (off). Each change re-queries `GET .../metrics?...`.
- Scope line (`Whole business (N parts)`, experiments included or `N experiment / audit runs left out`, times note).
- KPI tiles: `Review pass rate`, `First-round pass`, `Rounds to pass`, `Run failures`, `Cost`, `Rating agreement`, `Outcomes`.
- `Over time`: six line charts (SVG, hover titles, `no data`) and `Series as a table` details.
- `By <group>` (`No agent work in this window.`), `Run failures by reason` (`No failed runs.`), `Review issues by class` (`No review issues.`), `Outcome labels` (`No decision outcomes in this window.`), `Lessons effect per rule and prompt version` (`data-testid="lessons-slot"`, `No lesson rules in this business yet.`), `Knowledge` (store, agent retrieval, human reads, by-group table).
- `Reviewer catch rate` (`data-testid="reviewer-catch-rate"`, `GET .../plants/catch-rates?since=&until=`): `Loading the catch rates…`, `No planted defects in this window.`, table per reviewer model, prompt version and lens with per-defect columns.
- `Training export exclusions`: `Compute export exclusions` (`GET .../export/summary`, no write), result card.
- `Loading metrics…`, errors in red.

### 6.18 You (`you`, `You.tsx`, `logic/userPersona.ts`)

**Jobs.** See how the tool describes you (learned from what you accept, reject, edit and correct), see what each line rests on, retire lines, and accept, edit or reject the retro's proposals about you.

**Entry points.** Tab `You` (page heading `How the tool sees you`). Lessons link `N proposal(s) about you waiting`.

**Data.** `GET .../user-persona`, on demand `GET .../user-persona/interactions?line=<id>`. Reloads on `decision`.

- Intro text. A line `Used by: <roles> · on` or `· off (config userPersona.useInPrompts)`, and ` · learning off (config userPersona.enabled, lessons or the retro)`.
- One heading per field, then each line (section `aria-label="line <marker>"`): `<marker>.vN` tag and text, `Rests on N of your actions` with `▸ show` / `▾ hide` (loads the actions: stance tag, detail, your reason, date, or `No actions found.`), input `Reason (optional)` (`aria-label="reason for <id>"`), `Retire` **WRITE:** `POST .../persona-adjustments/<id>/retire`. Empty: `Nothing learned yet.`
- `Proposed by the retro of <date>` (only with pending proposals), `Assumption: ...`, proposal cards as on Personas (`Accept`, `Edit`, `Reject`, same routes as 6.3).
- `What the tool has seen you do`: `Accepted N · rejected N · edited N · other N (N actions)` or `Nothing yet.`, and the next-retro line.
- `Decided proposals (N)` details.
- `Loading…`, errors in red.

---

## 7. Every write action

All paths start with `/api`. `ws/` is `/api/workspaces/<ws>`.

| Page | Control label | API function | Call | What it changes |
|---|---|---|---|---|
| Workspaces | `Create` | `api.createWorkspace` | `POST /workspaces` | creates a business or a part |
| Settings | `Write the configuration for what was found` | `setupApi.apply(false)` | `POST /setup/apply` | writes `bif.config.json` |
| Settings | `Replace it` (after `Replace the configuration with what was found`) | `setupApi.apply(true)` | `POST /setup/apply` | overwrites the configuration |
| Settings | `Save` | `api.putConfig` | `PUT /config` | the configuration (a scoring change rescores every workspace and logs a decision) |
| Banner | `Approve`, `Done`, `Deny`, `Can't / skip` | `api.resolveRequest` | `POST /requests/<id>` | request status and your note |
| Banner | `Answer` | `api.answerEscalation` | `POST /requests/<id>/escalation-answer` | your choice and note, can re-run the task |
| Banner | `Dismiss` | `api.resolveRequest` | `POST /requests/<id>` (denied) | closes the question |
| Business map | `Accept` / `Accept with edits` | `api.resolveUnitProposal` | `POST /unit-proposals/<id>` | creates a child workspace |
| Business map | `Reject` | `api.resolveUnitProposal` | `POST /unit-proposals/<id>` | rejects the proposal |
| Interview | `Send` (or Ctrl/Cmd+Enter) | `api.sendInterview` | `POST ws/interview` | stores your turn, the reply and coverage |
| Interview | file input | `api.upload` | `POST ws/uploads` | stores an uploaded file |
| Research | `Start research` | `api.startResearch` | `POST ws/research` | starts runs |
| Research | `Yes, stop it` | `api.stopResearch` | `POST ws/research/stop` | stops runs, requeues tasks, closes their requests |
| Findings | `Use in recommendations`, `reset to default` | `api.setFindingInclude` | `POST /findings/<id>/include` | finding include override |
| Findings | `Use in interview drill-down`, `reset to default` | `feedbackApi.setHypothesisInclude` | `POST /hypotheses/<id>/include` | hypothesis include override |
| Findings | `Save correction` | `feedbackApi.correctHypothesis` | `POST /hypotheses/<id>/correct` | hypothesis text or confidence |
| Strategy | `Use in persona panel`, `reset to default` | `api.setRecommendationInclude` | `POST /recommendations/<id>/include` | recommendation include override |
| Personas | `Use in persona panel`, `reset to default` | `api.setPersonaInclude` | `POST /personas/<id>/include` | persona include override |
| Stakeholders | `Use for reads and learning`, `reset to default` | `api.setPersonaInclude` | `POST /personas/<id>/include` | stakeholder include override |
| Competitors | `Use this competitor`, `reset to default` | `api.setCompetitorInclude` | `POST /competitors/<id>/include` | competitor include override |
| Any rating | `Agree`, `Save` (after `Disagree`) | `api.rate` | `POST /ratings` | appends a rating |
| Strategy | `Save weights` | `api.putScoringWeights` | `PUT ws/scoring-weights` | global weights, rescoring, a decision |
| Strategy | `Agree` / `Disagree` on a read | `stakeholdersApi.react` | `POST ws/stakeholder-reads/<id>/reaction` | your reaction |
| Strategy | `Save` (Record the real decision) | `stakeholdersApi.recordDecision` | `POST ws/recommendations/<id>/stakeholder-decisions` | a real decision statement |
| Evidence panel (Strategy, Findings, Personas, Competitors, Flows, Review queue) | `Re-synthesize`, `Re-check the fact`, `Walk again` | `evidenceFlagsApi.act` | `POST ws/evidence-flags/<id>/resynthesize` | queues a task, flag becomes queued |
| Evidence panel | `Still holds` | `evidenceFlagsApi.dismiss` | `POST ws/evidence-flags/<id>/dismiss` | dismisses the flag |
| Personas, Stakeholders, You | `Accept` (proposal) | `personaLearningApi.accept` | `POST ws/persona-proposals/<id>/accept` | adds or changes a persona or user line |
| Personas, Stakeholders, You | `Reject` (proposal) | `personaLearningApi.reject` | `POST ws/persona-proposals/<id>/reject` | rejects it |
| Personas, Stakeholders, You | `Retire` | `personaLearningApi.retire` | `POST ws/persona-adjustments/<id>/retire` | retires an adjustment or line |
| Stakeholders | `Send answers` | `stakeholdersApi.answer` | `POST ws/stakeholder-questions/answers` | your answers, opens stakeholders |
| Stakeholders | `Skip`, `Skip all` | `stakeholdersApi.answer` | same, with `skip` / `skipAll` | skips questions, opens stakeholders |
| Stakeholders | `Show what the tool found` | `stakeholdersApi.reveal` | `POST ws/stakeholders/<id>/reveal` | opens the stakeholder (recorded as a skip) |
| Stakeholders | `Add a note` | `stakeholdersApi.addNote` | `POST ws/stakeholders/<id>/notes` | adds a statement |
| Stakeholders | `Save` (position) | `stakeholdersApi.changePosition` | `POST ws/stakeholders/<id>/position` | position history, can create a competitor |
| Flows | `Agree` / `Disagree` (position) | `flowsApi.reactToPosition` | `POST ws/flows/<flowId>/reaction` | your reaction |
| Flows | `Save ruling` | `flowsApi.override` | `POST ws/flows/overrides` | a ruling that reorders the ranking |
| Flows, Flow detail | `Keep` / `Drop` | `flowsApi.confirmOverride` | `POST ws/flows/overrides/<id>/confirm` | keeps or drops a ruling |
| Flows, Flow detail | `Remove ruling` | `flowsApi.revokeOverride` | `DELETE ws/flows/overrides/<id>` | removes a ruling |
| Flows | `Save checklist` | `flowsApi.editChecklist` | `POST ws/flows/checklists/<id>/edit` | new checklist version |
| Flows | `Accept`, `Save changes`, `Reject`, `Merge` (flow type) | `flowsApi.decideFlowType` | `POST ws/flows/types/<id>/decision` | flow type status |
| Flows | `Accept`, `Reject` (checklist) | `flowsApi.decideChecklist` | `POST ws/flows/checklists/<id>/decision` | checklist status and coverage |
| Flow detail | `Save answer` | `flowsApi.correctCheck` | `POST ws/flows/<flowId>/checks` | a check answer |
| Flow detail | `Save` (not about this) | `flowsApi.correctAttribution` | `POST ws/flows/mentions/<id>/attribution` | what a review is about |
| Flow detail | `Agree` / `Disagree` (verdict) | `flowsApi.reactToVerdict` | `POST ws/flows/verdicts/<id>/reaction` | your reaction |
| Decision log | `Apply patch` | `api.applyPromptPatch` | `POST ws/calibration/prompt-patch/apply` | a role's prompt appendix, a decision |
| Schedule | Enabled checkbox | `api.updateSchedule` | `PATCH ws/schedules` | schedule on or off |
| Schedule | `Add schedule` | `api.createSchedule` | `POST ws/schedules` | new schedule |
| Usage | `Revert to this` | `usageApi.revertCalibration` | `POST ws/calibration/versions/<id>/revert` | prompt appendix, a decision |
| Knowledge | `Retract this fact` | `knowledgeApi.retractFact` | `POST ws/knowledge/facts/<id>/retract` | retracts a fact |
| Knowledge | `Retract as a duplicate` | `knowledgeApi.retractFact` | same, with `duplicateOf` | retracts it as a duplicate |
| Knowledge | `Apply this update`, `Apply` | `knowledgeApi.acceptReplacement` | `POST ws/knowledge/facts/<id>/accept-replacement` | applies an unverified update |
| Knowledge | `Merge` | `knowledgeApi.acceptSuggestion` | `POST ws/knowledge/merge-suggestions/<id>/accept` | merges entities |
| Knowledge | `Not the same` | `knowledgeApi.rejectSuggestion` | `POST ws/knowledge/merge-suggestions/<id>/reject` | rejects the merge |
| Knowledge | `Prune N selected file(s)` | `knowledgeApi.prune` | `POST ws/knowledge/gc/prune` | deletes stored files |
| Lessons | `Check signals now` | `lessonsApi.evaluate` | `POST ws/lessons/evaluate` | can create proposals, logged |
| Lessons | `Run retro now` | `lessonsApi.startRetro` | `POST ws/lessons/retro` | starts a retro |
| Lessons | `Accept` / `Reject` | `lessonsApi.accept` / `reject` | `POST ws/lessons/proposals/<id>/accept` or `/reject` | a rule reaches or not a prompt |
| Lessons | `Propose taking it out` | `lessonsApi.proposeRetire` | `POST ws/lessons/rules/<id>/propose-retire` | a retire proposal |
| Audits & experiments | `Audit now` | `wpfApi.startAudit` | `POST ws/audits` | starts audits |
| Audits & experiments | `Add schedule` | `wpfApi.createAuditSchedule` | `POST ws/audit-schedules` | new audit schedule |
| Audits & experiments | `Turn on` / `Turn off` | `wpfApi.updateAuditSchedule` | `POST /audit-schedules/<id>` | audit schedule on or off |
| Audits & experiments | `Run now` (plants) | `plantsApi.start` (`logic/plants.ts`) | `POST ws/plants` | starts planted-defect audits |
| Audits & experiments | `Start experiment` | `wpfApi.startExperiment` | `POST ws/experiments` | starts an experiment |

POSTs that do not store data: `Open folder` (`POST /setup/open-folder`, opens a file manager), `Preview` and `Save` on Send feedback (`POST /feedback-bundle/preview`, `POST /feedback-bundle`), `Propose patch` (`POST ws/calibration/prompt-patch`).

Only two writes ask for confirmation: `Stop research` and replacing the configuration. Everything else writes on the first click.

---

## 8. Every marking

| Marking | What it looks like | Where it shows |
|---|---|---|
| verified | `status verified` (green) | Research tasks, Findings, Strategy (rows and cited findings), Personas, Stakeholders, hypotheses |
| unverified | `status unverified` (red), `LastReviewNote`, ` (excluded: not verified)` on toggles | same places, plus competitors (not used list), Stakeholders public layer note `Used, although the research that found this was not verified` |
| failed | `status failed` (red), `LastReviewNote` | Research tasks, Findings, Competitors not used, Strategy (hidden unless `Show failed (N)` or included), audits and plants `failed: <reason>`, Settings unavailable council member and setup check rows |
| superseded | `status superseded` (grey, struck through) | Findings (listed, toggle disabled, `(excluded: superseded by a later revision)`), Personas (toggle disabled). Hidden on Strategy (counted in `N recommendation(s) hidden`), Competitors, hypotheses |
| pending | `status pending` | hypotheses with no status, competitors not used, Research tasks |
| waiting_user | `status waiting_user` (amber, bold) | Research tasks waiting on a request |
| simulated | tag `simulated`, class `simulated` (tinted), `(simulated)` in headings | Strategy `Simulated` column, persona panel, stakeholder reads, Review queue `persona feedback (simulated)`, Decision log kinds `persona_feedback` and `flow_verdicts`, Flows `Personas (simulated)` column and `decided by personas`, flow detail and comparison verdicts, stakeholder cards, weights row `personaWeight (simulated)`, intros on Personas and Stakeholders |
| withheld | `WITHHELD_TEXT` and related wording | see 5.11 |
| evidence changed | button `Evidence changed`, in-progress tags, resolved text | Strategy, Findings (hypotheses), Personas, Competitors (used list), Flows ranking and flow detail, Review queue section |
| upload-derived | tag `upload-derived` with ` excluded from export by default: <why>`, or tag `rests on material you uploaded` | Knowledge (entities, hits, entity card, item detail, merge suggestions, facts, changes, storage candidates), evidence panels, flow detail |
| non-blocking | tag `non-blocking`, list `Not blocking`, Settings `Blocking: no` | council table, Settings |
| council | ` by a council`, tags `council member: <name> (<lens>)`, `council review`, `Show the council` | `LastReviewNote`, Research tasks and Review rounds |
| harness-recorded review | ` (reviewer run failed; recorded by the harness)`, ` (the council round did not count; nothing was put to the worker)` | `LastReviewNote` |
| your override | ` (your override)` and `reset to default` | every include toggle |
| corrected by you, your ruling, your reason | `corrected by you`, `your ruling, <date>`, `Your reason: ...`, `edited by you` | flow checks, rulings, checklists |
| proposed | tag `proposed`, `Proposed`, `new flow type`, `checklist` | flow types, persona and user proposals, flow proposals |
| active / not helping | tags `Active`, `not helping` | persona learning |
| recommended | tag `recommended` | escalation options |
| partial, earlier version, main way, other way | tags | Flows ranking, flow detail, comparison |
| no comparison, overridden, shared position, decided by personas | tags in Notes | Flows ranking |
| not as expected | `not as expected: <how>`, `partly as expected: <how>`, `N of M steps not as expected` | flow steps, checks, ranking notes, comparison |
| stale, conflict, unverified update | separate lists and line fields | Knowledge |
| planted defect | `planted defect, not real research`, tag `Planted-defect audit`, plant run note | Audits & experiments plant detail, Usage agent runs and run events |
| miss | row class `flag`, `MISS: auditor failed it`, missed plants flagged | Audits & experiments |
| budget reached | flag-style card | Usage costs |
| adds nothing, unavailable, round limit | `Adds nothing beyond a general reader`, `Unavailable (round N): ...`, `Round limit reached: ...` | persona panel |
| about other people | struck-out text with ` About other people: not counted (<reason>)` | persona panel |
| focus | row class `focus` | Research task from a focus link |

---

## 9. Owner journeys

Clicks are counted from the workspace list (`#/`). Typing, scrolling and file dialogs are not counted.

### J1. Set up a new business

1. Header `Settings` (1). Read `This computer`. Click `Write the configuration for what was found` (1). Only needed once per computer.
2. Header `Workspaces` (1). Fill `Name`, `Sector`, maybe `Scope`, `Description`, `Audiences`. Click `Create` (1). The app stays on the list.
3. Click the new row's `interview` link (1). Type and `Send` (1 per message). Upload files with the file input (1 each).
4. Tab `Research` (1). Tick `mapping` if parts of the business should be proposed (1, optional). `Start research` (1).
5. Later, tab `Business map` (1) to accept proposed parts (see J2).

Current count: 8 clicks to start the first research with a written configuration, 5 without the Settings step, plus 1 per message and 1 per upload.

### J2. Accept the parts of the business

1. Click the workspace (1). It opens on the Business map.
2. For each proposal under `Mapping proposals`, read the reasoning and evidence. Then `Accept` (1), or `Edit` (1), change fields, `Accept with edits` (1), or type a reason and `Reject` (1).
3. Open a new part from the tree or the tag in `Decided proposals` (1).

Current count: 2 clicks per accepted proposal, 3 with edits.

### J3. Answer an agent question

1. Click the workspace (1). The `Waiting on you (N)` banner is on every page.
2. For an approval: type an optional note, then `Approve` or `Deny` (1). For a login, register or captcha: do it in the research browser, then `Done` or `Can't / skip` (1).
3. For an escalation: pick an option if not the recommended one (0 or 1), optional note, `Answer` (1), or `Dismiss` (1).

Current count: 2 clicks, 3 for an escalation with another option. The owner must open each workspace to see its requests (no cross-workspace count).

### J4. Answer the stakeholder questions

1. Click the workspace (1). Tab `Stakeholders` (1).
2. Type answers in the question boxes. `Send answers` (1). Or `Skip` per stakeholder (1), `Skip all` (1), or `Show what the tool found` (1).
3. Read the cards that opened. Add notes with `Add a note` (1 each).

Current count: 3 clicks.

### J5. Read the answer

1. Click the workspace (1). Tab `Strategy` (1).
2. Read the top recommendation, its priority and criteria, and the simulated column (persona panel and stakeholder reads).
3. Open `N findings` (1). Open a finding (1). Its evidence shows. Click a screenshot or link (1, new tab).
4. Optional: `reasoning` per persona (1), `General reader (no persona)` (1), `Show the council` on a review note (1).

Current count: 5 clicks to the first piece of evidence, plus 2 per further finding and evidence item.

### J6. Check a flagged item

1. Click the workspace (1). Tab `Review queue` (1). The `Evidence changed` section is at the top with each panel open.
2. Read the chain. Type an optional reason. Click `Re-synthesize`, `Re-check the fact` or `Walk again` (1), or `Still holds` (1).
3. Follow progress with `task <id>` (1). It opens Research on that task, possibly in another node.

From an item page instead: tab (1), `Evidence changed` (1), action (1).

Current count: 3 clicks from the list (4 through the item page), plus 1 to follow the task.

### J7. Rate the agents and tune their prompts

1. Click the workspace (1). Tab `Review queue` (1).
2. Per criterion: `Agree` (1), or `Disagree` (1), type your value and reason, `Save` (1).
3. Tab `Decision log` (1). Read `Calibration`. Pick a `Role` (1). `Propose patch` (1). Edit the text. `Apply patch` (1).
4. To undo: tab `Usage & prompts` (1), `Revert to this` (1).

Current count: 3 clicks for the first agree, 3 to 4 more to apply a patch (the role pick is optional), 2 more to revert one.

### J8. Judge a flow ranking

1. Click the workspace (1). Tab `Flows` (1). Pick a flow type if not the default (1).
2. Agree or disagree with a position: `agree / disagree` (1), `Agree` or `Disagree` (1).
3. Rule on a pair: `override` (1), pick the other flow (1), `Save ruling` (1).
4. Look inside a flow: `open` (1). Correct a check: `correct` (1), pick the answer (1), `Save answer` (1). `← back to the ranking` (1).
5. Decide proposals in `Waiting on you` on the left: `Accept` (1).

Current count: 4 to 5 clicks for a reaction, 5 to 6 for a ruling.

### J9. Decide what BIF learns

1. Click the workspace (1). Tab `Lessons` (1).
2. For each proposal: optional reason, `Accept` or `Reject` (1).
3. Follow `N persona proposals waiting` (1) to Audience & Personas. `Accept`, `Edit` or `Reject` on the proposal (1).
4. Tab `Lessons` again (1) and follow `N proposal(s) about you waiting` (1) to You. `Accept` (1).

Current count: 3 clicks per lesson, 2 more per persona or user proposal.

### J10. Stop or repeat research

1. Click the workspace (1). Tab `Research` (1). `Stop research` (1). `Yes, stop it` (1).
2. To repeat on a schedule: tab `Schedule` (1). Fill name, cron and phases. `Add schedule` (1). Later, `What changed` on Research shows differences between scheduled runs.

Current count: 4 clicks to stop, 3 to add a schedule.

---

## 10. Things a redesign can lose by accident

**Deep links and anchors.**

- `#/w/<ws>/research/<runId>/<taskId>`: run selection, row class `focus`, row id `task-<taskId>`, scroll to centre. Built by `taskHref` and used by every evidence task link.
- Flow step anchors `flow-<flowId>-step-<n>` and the `step N` buttons that scroll to them.
- `#/w/<ws>` landing on the Business map.

**Controls that are easy to miss.**

- `Show failed (N)` on Strategy, shown only when failed recommendations are hidden.
- `reset to default` on every include toggle, shown only when an override exists.
- `Use for reads and learning` on stakeholder cards, shown only when not verified.
- `Show the council` on Research rows and review notes.
- Ctrl/Cmd+Enter in the interview composer, and the text going back into the box when a send fails.
- The `Waiting on you` banner on every workspace page, and on Research inside the page.
- Collapsed sections: `Decided proposals` (Business map, persona learning, You), competitors not used, `Earlier rounds`, `General reader (no persona)`, `reasoning`, `Correct this hypothesis`, `not about this`, `Remove this ruling`, `Series as a table`.
- The Flows page's own `Waiting on you (N)` for flow types and checklists.
- Lessons links to persona proposals on Personas and You.
- The Review queue's evidence panel open without a click.
- The 5-second disabled state with the server's reason after a 409 on evidence actions.
- Changing a choice on Send feedback clears the preview.

**`data-*` attributes used by tests (`test/web`).**

| Attribute | Element |
|---|---|
| `data-flow="<flowId>"` | ranking row |
| `data-panel="react" / "override" / "compare"` | row panel |
| `data-override="<id>"` | ruling |
| `data-proposal="<id>"` | flow type or checklist proposal |
| `data-checklist="<id>"` | checklist card |
| `data-check="<key>"` | flow detail check row |
| `data-mention="<id>"` | flow detail review |
| `data-attribution="<id>"` | `not about this` details |
| `data-verdict="<id>"` | persona verdict card |
| `data-testid="never-included"` | Send feedback paragraph |
| `data-testid="plant-detail"` | plant detail card |
| `data-testid="reviewer-catch-rate"` | Metrics catch rate section |
| `data-testid="lessons-slot"` | Metrics lessons section |

`data-theme="light" | "dark"` on `:root` switches the Metrics chart colours (`styles.css`).

**Accessible names tests rely on** (examples): `use <id> in persona panel`, `use <id> in synthesis`, `use <id>`, `use <id> in interview drill-down`, `use <id> for reads and learning`, `reason`, `reason for <id>`, `text of <id>`, `note about <id>`, `position of <id>` (group), `stakeholder <label>` and `line <marker>` (regions), `persona panel of <recId>`, `stakeholder reads of <recId>`, `council of task <id>`, `Members without a score`, `Open issues`, `Not blocking`, `options for <id>`, `show hidden recommendations`, `weight <key>`, `persona weight`, `Patch text`, `search the knowledge store`, `persona filter`, `better than`, `compare with`, `corrected answer`, `which check`, `which flow type`, `merge into`, `coverage`, `checklist coverage`, `question of <key>`, `weight of <key>`, `remove <key>`, `Your <criterion>`, `Reason (optional)`, and labels `Where to`, `Date`, `New name`, `What changed`, `Team or division`, `Type`, `Title`, `Title there`, `Company name`. Tests also find buttons by their exact text (for example `Save`, `Accept`, `Re-synthesize`, `Still holds`, `Yes, stop it`, `▸ show`).

**Classes tests rely on.** `.card`, `.feedback`, `.tag`, `.flow-step`, `td.simulated`, `.flow-detail`, `.flow-compare`, `.flow-compare .card.simulated`, `.evidence-panel`, `.crits`, `.knowledge`, `.row.wrap`, `.error`, `tr.focus`, and status spans `status <status>`.

---

## 11. Unclear or odd behaviour found while reading

These are as the code reads now. Some may be intended.

1. The banner's `Approve` / `Done` / `Deny` buttons are not disabled while the call runs. `useRequests` calls the API directly and only uses the busy flag on the error path, so `resolving` stays false during a normal answer.
2. The Interview `Uploads` list shows only files uploaded during this visit. Earlier uploads are not loaded from the server.
3. Strategy tags a finding from another node with its raw workspace id (`from <id>`), not a name or a link.
4. Review queue cards (ratings and evidence changed) do not link to the item's page.
5. `what replaced it` links to the page that shows the item, not the item itself.
6. Competitors in the not-used list show no evidence-changed badge and cannot be rated.
7. Flow detail, comparison, Knowledge items and entity cards have no URL, so they cannot be linked or reloaded.
8. `Create` on the workspace list does not open the new workspace.
9. Only `Stop research` and replacing the configuration ask for confirmation. Retracting facts, pruning files, reverting a calibration, saving global weights and `Skip all` act on one click.
10. There is no way to edit or delete a research schedule or an audit schedule, only to turn it on or off.
11. `api.getArtifactMeta` (`GET /api/artifacts/<id>/meta`) is marked in `api.ts` as an assumed route that callers must tolerate failing. Evidence links fall back to the artifact id.
12. One busy flag covers all learning buttons on a page (Personas, Stakeholders, You), so one action disables the others everywhere on the page.
13. The "Waiting on you" banner only covers the open workspace. A request in another workspace is not visible until you open it.
