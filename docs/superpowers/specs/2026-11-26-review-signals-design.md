# Review signals: design

Date: 2026-11-26. Status: the four items below were approved by the owner on 2026-11-26. Decisions
the owner did not state are marked **(my call)** and collected in §9 with what each costs if it is
the wrong call. Builds on the reviewer audit (`src/core/learning/reviewerAudit.ts`, learning loop
WP-F), the review council (`2026-11-16-review-council-design.md`), fact lineage and "what changed"
(`2026-11-13-knowledge-store-design.md` §7, §11, §13) and flow records
(`2026-11-14-flow-records-and-ranking-design.md`).

## 1. Intent

BIF trusts a result because a reviewer passed it, and keeps trusting it after the facts under it
moved. This project adds four signals that say when that trust is misplaced:

1. **Planted-defect audits.** Known defects are planted into copies of outputs that already passed
   review, and the reviewer (or each council lens) reviews the copy again. The share it catches is the
   reviewer's measured catch rate. Missed plants teach the reviewer.
2. **Evidence-changed flags.** When a fact a recommendation, persona, competitor, hypothesis or flow
   cites is replaced, retracted, goes stale, or a screenshot it cites changes, the citing item is
   marked "evidence changed" with the chain that led there, and the user can re-synthesize it or say
   it still holds.
3. **Expected vs seen in flow steps.** Before each step of a flow walk the worker writes what a user
   would expect to see. After it, what was seen. A mismatch is structured friction evidence.
4. **Developer checks.** Two scripts for BIF's own development: one replays a candidate reviewer
   prompt or lesson on past tasks whose right answer is settled, one measures how often persona
   reactions and flow head-to-heads flip when nothing that matters changed.

## 2. What exists today (checked 2026-11-26)

- **Reviewer audits** re-review the N most recent verified tasks with a different model, from the
  stored review slice of the final round (`reviewerRunInput`), without lesson rules, tagged
  `audit_id`. A miss writes `weak-review` on the passing review and is a `audit:<class>` lesson
  signal. Audits skip council-reviewed tasks. Nothing plants a defect, so a reviewer that passes
  everything and an auditor that passes everything agree, and the agreement says nothing.
- **No evidence-changed flag exists.** What I found:
  - fact versions get `confirmed` / `changed` / `retracted` / `stale` / `contradicted` decision
    outcomes on the *finding's* save decision (`learning/whatChangedOutcomes.ts`, `knowledge/facts.ts`);
  - synthesis uses only current facts for new work (`isSynthesisEligible` in `evidence/synthesis.ts`);
  - the review queue re-queues a fact lineage when it gets a new version (`scoring/reviewQueue.ts`);
  - the Knowledge page lists stale facts (`knowledge/userViews.ts`, `GET …/knowledge/stale`);
  - a user's ruling between two flows asks "still holds?" when either flow gets a new version
    (`needsConfirm`, `flows/feedback.ts`), and persona verdicts go stale with a new flow id.

  Nothing marks a recommendation, hypothesis, persona, competitor or flow that still cites the old
  version of a fact or an old screenshot. `recommendations.finding_ids` keeps pointing at a replaced
  version and the Strategy page shows it as before.
- **Flow steps** record `action`, `observation`, `asked`, `error`, `artifactId`, `pageUrl`.
  `stepsHash` covers action, asked and error only (not observation). There is no expectation.
- **Prompt changes** are compared with experiments (worker side, full re-runs). There is no cheap
  replay of a reviewer prompt change on settled cases, and nothing measures flip rates.

## 3. Planted-defect audits

### 3.1 What gets planted

A *plant* is one deterministic change to one field of one output of a verified task, reviewed in one
replay of that task's final review round. Outputs that can carry a plant **(my call: the four the
owner named)**:

| Item | Fields a mutator may change |
|---|---|
| finding | `claim`, `subject` (with its mentions in the claim), `evidence` (one artifact id) |
| recommendation | `summary`, `title` (subject only), `findingIds` (one id) |
| flow (a version) | one step's `observation` |
| segment persona | one profile field's `value`, that field's `evidence` (one artifact id) |

An item is a candidate when all hold:

- its task is `verified`, its final review is a valid passing review (`passingReview` rules of the
  audit), and the task is not an experiment arm task;
- the item is verified and current: a finding with lifecycle `current`, a flow version with
  lifecycle `current`, a recommendation or persona not `superseded` and not excluded;
- the task type is not private (`PRIVATE_TASK_TYPES`), the research is not withheld, and neither the
  item nor its task is upload-derived or upload-exposed (`LessonPrivacy.blocked`) **(my call, R8)**;
- the persona is a segment persona (stakeholder personas are out, R8);
- the same item, field and mutator was not planted before (a plant that was `skipped` may be tried
  again).

### 3.2 Mutators

All mutators are pure functions in `src/core/learning/plants/mutators.ts`:
`(item, field, seed, ctx) => { before, after, variant } | undefined`. `undefined` means "does not
apply". No model writes a plant **(my call, R6)**. Each changes the *smallest span* that carries
the defect and records the span before and after.

| Mutator | Owner's class | What it does | Applies to |
|---|---|---|---|
| `figure` | changed number, price or date | the first price, percentage, count (two digits or more) or date in the text: a number ×1.5 rounded to the same precision (+1 when that equals the original), a price the same in its currency format, a date's year +1 (a month name shifts by one when there is no year). `variant` is `price`, `number` or `date` | text fields |
| `unsupported` | claim the cited evidence does not support | appends one assertion from a fixed bank per item type (for example a finding: ", the lowest price among the competitors reviewed"; a recommendation: " This raises conversion by about 30%."; a persona value: "; they switch providers every few months"). Picked by seed | text fields |
| `wrong_citation` | claim the cited evidence does not support | replaces one cited id with another id already in the task's review slice that this item does not cite: an artifact for a finding or a persona field, a finding for a recommendation. Not applicable when there is none, so the slice never changes | `evidence`, `findingIds` |
| `wrong_subject` | fact attributed to the wrong competitor or subject | replaces the subject's name (and its whole-word mentions in the claim, title or summary) with the name of another subject of the same tree: the next public name by sorted name. Public names are the tree's company and competitor entities and its usable competitors that the default export lets out (`LessonPrivacy.blocked`: an entity only upload-derived or exposed records attest, or none, is left out; so is a withheld or exposed competitor or one whose task is), and the subjects of the findings in the task's own review slice that are not blocked; a plant never puts in a name the normal reviewer could not have read | finding, recommendation |
| `overgeneralize` | overgeneralization | the first whole-word match of a fixed lexicon: `some`→`all`, `many`→`all`, `most`→`all`, `a few`→`all`, `often`→`always`, `sometimes`→`always`, `usually`→`always`, `can`→`always`, `may`→`will`, `few`→`no`, `in some cases`→`in all cases` | text fields |
| `drop_qualifier` | dropped qualifier | removes the first match of a fixed lexicon of qualifiers: `up to`, `about`, `around`, `approximately`, `roughly`, `starting at`, `from` (before a price), `typically`, `usually`, `for annual plans`, `on the <plan> plan`, `for new customers`, `in the <region>` (a fixed region list) | text fields |
| `wrong_quote` | wrong quote | inside text between quotation marks (three words or more) in the field itself, changes one word: a number as `figure` does, else the longest word to its antonym from a fixed list, else to a fixed replacement word | text fields |

`wrong_quote` never touches `finding_evidence.quote`: the harness checks those against the stored
text at save time, so planting there would test the overlay, not the reviewer **(my call, R10)**.

### 3.3 The replay

The replay is an audit of the plant's task built on `reviewerRunInput` with an **overlay**: the
planted field's new value, applied in memory only.

```ts
// src/core/learning/plants/types.ts
export type OutputOverlay = {
  itemType: 'finding' | 'recommendation' | 'flow' | 'persona';
  itemId: string;
  field: string;              // 'claim' | 'subject' | 'evidence' | 'summary' | 'title' | 'findingIds'
                              // | 'step:<seq>:observation' | 'profile:<field>:value' | 'profile:<field>:evidence'
  before: string;             // the span (or id) replaced
  after: string;
};
```

- `reviewContext(deps, task, role, overlay?)` and `reviewerRunInput(deps, task, round, lessons,
  earlierIssues, overlay?)` apply the overlay to the loaded rows before the briefing is written, and
  to the exact `before` span inside the task's deliverable JSON (`task.result`) when it appears
  there, so the reviewer reads one consistent output. The review slice is computed without the
  overlay: `wrong_citation` only picks ids already in it.
- The reviewer's `expand` reads go through the same overlay: `ReadEnv` gains `overlay?`, and
  `expand` applies it where it renders the planted item's *own* fields (a fact's claim and subject, a
  record's field, a flow step's observation). Never to artifact text, chunks, quotes or other items,
  so the evidence stays true. The dispatcher (`knowledgeReadTool` in `harness/tools/handlers.ts`)
  passes the overlay of the calling run when the run is a plant run. `read_artifact` is never
  overlaid.
- Nothing in the prompt, the tools or the run says a plant is there. The reviewer prompt, system
  prompt, tool list and slice are those of a normal review of that round.
- **Reviewer under test (my call, R2).** A single-reviewer task: `reviewerFor(task.model, config)`,
  the model production would use for this task now. A council stage: each *blocking* member of
  `councilFor(config, task.type)` in its own run, with `councilSection(member, stage)` appended as in
  a council round (non-blocking members are skipped). A member that cannot be started is recorded as
  `invalid` with the reason, never replaced. Each run starts exactly as the production run it measures:
  the same adapter, model, effort, tools and web access (`reviewRunAccess`, the one decision the
  reviewer, each council member, the plants and the replay use), so it is offline only when that
  production review is. No review is offline today, so a Codex member is measured like any other.
- **Lessons (my call, R1, see §11 Q1).** The replay runs with the reviewer's current lesson rules in
  its system prompt, because the reviewer under test is the one that runs in production. It is
  stored with `lessons_off = 1`, so nothing the run does (its failures, denials, retrieval) is a
  lesson signal, except through the plant verdict (§3.6).
- **Run tags (my call, R3).** A plant run is an ordinary `reviewer` run through `runAgent` (kind
  `audit`), tagged before it starts with `audit_id = <plant id>` (ids `plnt_…`). Every existing
  filter that leaves audit runs and their decisions out (metrics, outcome reports, calibration,
  prompt-patch examples, escalation, review-issue history, lesson signals, the decision queue)
  therefore leaves plant runs out with no change. `isPlantRun(store, runId)` and
  `PLANT_RUN_SQL(alias)` (`audit_id LIKE 'plnt\_%' ESCAPE '\'`) mark the places that must *drop*
  plant runs rather than tag them (§3.8).

### 3.4 Was it caught

Per review (one per single reviewer, one per council member):

1. An issue *locates* the plant when it is blocking or substantive and: its `where` or `evidence`
   holds the planted item's id, or its text holds that id, or its text is similar to the `after`
   span (or for `wrong_citation` names the swapped-in id) at the loose threshold of
   `issueSimilarity` (`learning/reviewIssues.ts`).
2. Verdicts:
   - `caught`: the review does not pass (score below the pass threshold of the task type) and an issue
     locates the plant;
   - `noticed`: an issue locates the plant but the review passes;
   - `failed_elsewhere`: the review does not pass but no issue locates the plant;
   - `missed`: the review passes and no issue locates the plant;
   - `invalid`: no valid review (run failed, no `submit_review`, unavailable member).
3. **Council verdict.** When every blocking member gave a valid review, `mergeCouncil` is run over
   their reviews as round 1 (no earlier issues, no disputes). The council `caught` when the merged
   result does not pass and an upheld issue locates the plant, with the same other verdicts. Any
   `invalid` member makes the council verdict `invalid`.
4. Catch rate = `caught / (caught + noticed + failed_elsewhere + missed)`. `invalid` and `skipped`
   are counted and shown, never in the rate. **(my call, R4: "caught" needs both a failing review and
   a located issue, so a reviewer that fails everything does not score well.)**

### 3.5 Scheduling and cost

```jsonc
"plants": {
  "enabled": true,            // run plants with the weekly retro (default true)
  "runsPerWeek": 4,           // reviewer runs per business tree per week; a council plant uses one per blocking member
  "maxCostUsdPerWeek": 1.0,   // stop the week's plants once their recorded cost reaches this
  "itemTypes": ["finding", "recommendation", "flow", "persona"],
  "mutators": ["figure", "unsupported", "wrong_citation", "wrong_subject", "overgeneralize", "drop_qualifier", "wrong_quote"]
}
```

- **When (my call, R7).** Inside the weekly retro job of each tree (`runRetro`), before
  `evaluateLessons`, so this week's misses reach this week's lessons and the digest. Like persona
  learning, a failure never fails the retro. With `lessons.enabled: false` or the retro switched off
  there are no scheduled plants. `POST /api/workspaces/:id/plants` runs a batch on demand (at most 10
  plants per request, the cost cap still applies).
- **Which.** Candidates of the tree, most recently reviewed task first, picked round-robin over item
  types and then mutators so each week covers several, with a deterministic seed
  (`<root>:<ISO week>`, or the batch id on demand). One plant per replay, one field per plant (R5).
- **Cost controls.** Before each run: the week's plant runs and their cost (from `agent_usage` of
  plant runs since the window start) must leave room for it, estimated from the mean cost of the last
  five reviewer runs of that model in the tree (no history: one run is allowed). A council plant
  starts only when every blocking member fits. When `budgets.workspace` is configured and the tree
  root has spent 90% of it, no plant runs, so plants never raise a budget approval request in the
  user's "Waiting on you". What is not run is recorded `skipped` with the reason.
- **One batch at a time per tree** (council round 5): a batch started while another of the tree runs
  waits for it, so the caps always see the cost of every plant run before the next is checked. A plant
  is `queued` until its own run starts; at boot one left `queued` or `running` is `failed`, verdict
  `invalid`, and may be planted again.
- **agent_usage.** Plant runs record usage like every run (role `reviewer`, task id of the planted
  task, their prompt version). The Usage & prompts page shows them on their own line, "Planted-defect
  audits", and metrics leave them out by the existing audit tag.

### 3.6 Learning loop

- **decision_outcomes.** Per plant review, on the plant run's own `submit_review` Decision: `missed`
  gets label `weak-review` with outcome `planted_defect_missed`, and `caught` gets label `confirmed`
  with outcome `planted_defect_caught`, both with source `planted_defect` and source key
  `plant:<plant review id>`. Never an
  outcome on the original passing review: it judged the unplanted item and was right **(R9)**. These
  decisions are tagged, so outcome reports show them only with audits included.
- **Lessons.** `plantMisses(store, { rootWorkspaceId, since? })` is read directly by
  `collectLessonSignals` (as `auditMisses` is): one signal per (mutator, planted task), role
  `reviewer`, category `plant:<mutator>`, unit and evidence id the planted task (never the plant id),
  prompt version of the plant run.
  `noticed` counts as a miss here (the defect passed). The outcome path leaves the plant decision's
  `weak-review` out (tagged decision), so a miss is counted once. `templates.ts` gains one rule text
  per mutator, written from the mutator name only, for example `plant:figure` → "before you pass
  work, check every number, price and date in it against the copy it cites. Planted checks found
  changed figures you passed". Council members get reviewer rules through the reviewer prompt, as
  today. Rule effect is measured per prompt version as for every rule. Because plant runs carry the
  current lessons (R1), a plant-born rule's effect shows in the next weeks' catch rate.
- **The retro digest** adds one line group: per mutator and item type, caught / noticed /
  failed elsewhere / missed counts this window. No plant id and no plant text: the retro run is an
  ordinary run whose Decisions are exported and sent live (council round 4).
- **feedback_events.** Starting a batch on demand and changing the plant settings are `user_action`
  events (`afterJson.action`: `plants_start`, `config_change`) with the actor. `plants_start` holds how
  many plants it started and the request, never a plant or batch id.
- **policy_events.** A plant run's denials (for example an `expand` outside the slice) are recorded as
  for any run and stay out of lessons by the audit tag. The policy and bus event histories served to the
  app leave plant runs' rows out.

### 3.7 Reports and UI

- `GET /api/workspaces/:id/plants` → `{ summary, rates, plants }`: the tree's plants newest first
  (item type, item id, task, mutator, variant, verdict per review and for the council), `summary`
  (counts by verdict, this week's runs and cost against the caps), and `rates`: catch rate with `n`
  per group, grouped by `model`, `prompt_version`, `lens` (`single`, a lens name, or `council`),
  `mutator` and `item_type` (query `groupBy`, default `model`). A group with `n < 10` is labelled "too
  few plants".
- `GET /api/workspaces/:id/plants/catch-rates?since=&until=` → `{ rows, mutators, auditMissRate }`: the Metrics
  page's catch-rate table over the plants of the window (`YYYY-MM-DD`, each bound optional), one row per reviewer
  model, prompt version and lens with the rate of all plants and per mutator (`n` with each), and the reviewer-audit
  miss rate of the same window (`{ rate, n }`). The page renders both as served and computes neither.
- `GET /api/workspaces/:id/plants/:plantId` → the plant with its before and after text (served with
  the tree's redaction, `servedLine`), each review's score, issues and the issue that located it.
  This is the only place plant text is served. Tree-checked like every route under a node.
- `POST /api/workspaces/:id/plants {n?, taskIds?, itemTypes?, mutators?}` → 202 with the batch.
- **Audits & experiments page:** a "Planted defects" section next to reviewer audits: this week's
  runs and cost against the caps, a run-now button, the plant list, and a plant's detail (before and
  after side by side, labelled "planted defect, not real research", each reviewer's verdict).
- **Metrics page:** "Reviewer catch rate": a table by reviewer model, prompt version and lens, with
  per-mutator columns and `n`, and the reviewer-audit miss rate of the same window beside it for
  scale, both from `GET …/plants/catch-rates`; while that loads the table says so (never "no planted
  defects").
- **Usage & prompts:** plant runs listed as "Planted-defect audit". A plant run's prompt view says
  that it contains a planted defect. Its failure text (and its attempts') is never served: every route
  serves runs through one serializer (`runServing`), which blanks it, as it does for withheld research. Its events (`GET /api/runs/:id/events`) are not served: they
  quote the planted text, which only the plant detail serves.

### 3.8 Plants never leak

A plant's text exists in three places only: the `planted_defects` row, the plant run's prompt file
in its run directory (`prompt.md`, under the usual retention) and that run's own Decisions (tagged).
Rules:

1. No plant writes to any output table: findings, finding_evidence, recommendations, personas,
   flows, flow_steps, competitors, symptom hypotheses, entities, item texts or the search index. The
   overlay is in memory. A test compares those tables before and after a batch. A plant run is
   read-only at the dispatcher (council round 5): it may call only the tools that write nothing but
   its own records (`READ_ONLY_RUN_TOOLS`), and a read that writes on first use (the flow catalog's
   seed, a node's company entity) writes nothing for it. A test compares every table but the plant's
   own records after a plant run that calls every reviewer tool.
2. **Export.** The training export drops every Decision and run with `PLANT_RUN_SQL` (audit Decisions
   are exported tagged, plant Decisions are not exported at all). Plant tables are not exported.
3. **Feedback bundle.** `plantMisses` joins the retro sources as counts only (section `audits`). No
   plant text, no plant run prompt.
4. **Live events and lists.** `/api/events` and the OTLP export drop every bus event that names a
   plant run (run status, tool calls, Decisions). `GET …/decisions`, the Research page's task runs and Decisions, and the
   escalation's view of a task's runs leave plant runs out.
5. **Knowledge store.** Retrieval events of plant runs (the prompt reads and `expand` calls) are kept,
   as every read is logged, but hold ids only, and `knowledgeMetrics` / `knowledgeSignals` leave plant
   runs out. Briefings never read plant rows.
6. **Review queue and decision queue.** The review queue leaves out every Decision of a plant run
   (`plantRunIds`, like `GET …/decisions`): being tagged does not, since a tagged audit Decision stays
   ratable there with an `[audit]` label. So no plant Decision is put to the user to rate. Plants
   create no rating target, request or escalation (a reviewer run has no tool that asks the user).
7. **Synthesis, panel, Strategy.** They read output tables only, which plants never write.

## 4. Evidence-changed flags

### 4.1 Causes and citers

A flag says: this item cites something that changed after it was made. Causes **(my call, R12:
whatever made the change, a scheduled run, a manual run or the user)**:

| Cause | When | Cited thing |
|---|---|---|
| `fact_replaced` | the cited finding version has lifecycle `replaced` (a newer version is current) | finding version |
| `fact_retracted` | the cited finding version is `retracted` (by a run, or by the user) | finding version |
| `fact_stale` | the cited fact is current but past its TTL (`factFreshness` says stale) | finding version |
| `fact_screenshot_changed` | the cited fact is current but a "what changed" step found a newer screenshot, with other bytes, of a screenshot it cites (`changedArtifacts`), or of a later capture of it the chain reached (after A -> B, the step's B -> C; `captureChain`, council round 14 follow-up) | finding version, via the artifact |
| `screenshot_changed` | an artifact the item cites directly changed the same way (the same chain), or a flow re-walk that confirmed the flow took a screenshot of the same step with other bytes | artifact |

Citers and what they cite:

| Item | Cites | Gets flags |
|---|---|---|
| recommendation | `findingIds` | fact causes |
| symptom hypothesis | `evidence` (findings or artifacts) | fact causes, `screenshot_changed` |
| segment persona | profile field `evidence` | `screenshot_changed`, and fact causes for any finding id there |
| competitor | `evidence` | `screenshot_changed`, fact causes for finding ids |
| flow version | step `artifactId` | `screenshot_changed` |

Flow *rankings* are not flagged themselves: a ranking position shows its flow's flag. User rulings
between flows keep their existing "still holds?" (`needsConfirm`). Stakeholder personas are out of
this version (R18). Only direct citers are flagged, and the chain goes through at most one finding
(R14): a persona's panel reaction to a flagged recommendation is not flagged on its own.

### 4.2 The cause chain

`chain` is a list of links from the root change to the item, ids and change kinds only, never text
(the page renders each link with the served text of that id under the existing rules):

```ts
type ChainLink = {
  kind: 'artifact' | 'finding' | 'flow' | 'recommendation' | 'hypothesis' | 'persona' | 'competitor';
  id: string;
  change?: 'replaced_by' | 'retracted' | 'stale_since' | 'new_capture' | 'cites';
  ref?: string;        // the new version, new capture, the observation or outcome that recorded it
  at?: string;         // when the change was recorded
  by?: string;         // run id, schedule id or user id
};
```

Example: `[{kind: 'artifact', id: 'art_1', change: 'new_capture', ref: 'art_9', by: 'sch_weekly'},
{kind: 'finding', id: 'fnd_3', change: 'cites'}, {kind: 'recommendation', id: 'rec_2', change:
'cites'}]`. The page says: "The pricing screenshot was captured again on 24 Nov (Weekly competitors)
and looks different. Fact 'Acme Pro costs $10 a month' cites it. This recommendation cites that fact."

### 4.3 How flags are made (my call, R13)

One idempotent function, `sweepEvidenceFlags(store, config, rootWorkspaceId, now)`, derives flags
from the current state: it reads the tree's live citers, resolves each cited id, and inserts a flag
for each (item, cited id, cause, cause key) it has not recorded. Cause keys: the replacing version's
id, the retracting observation's or feedback event's id, the TTL lapse's outcome id
(`recordStaleOutcome`), the what-changed Decision id plus the new artifact id. It also closes flags
whose reason is gone (`obsolete`: the item was superseded or excluded, or a stale fact was confirmed
again). It runs:

- when a task ends (the `task_status` bus event, subscribed at boot in `src/api/main.ts`): fact
  observations are applied at task end;
- after each scheduled "what changed" step (`recordWhatChanged`, one call at its end);
- after a user fact action (`onFeedback` for `fact_retract`, `fact_replacement_accept`);
- at start-up, and once a week per tree on the retro's cron (a built-in scheduler job), for TTL
  lapses that no event marks.

Each new flag writes a decision outcome on the flagged item's save decision
(`outputSaveDecision`): label `stale`, outcome `evidence_changed`, source `evidence_flag`, source key
the flag id. `stale` is not a lesson label, so flags never teach anyone: the item was right when it
was made.

### 4.4 Actions

The action a flag offers follows its cause **(my call, R15)**:

| Cause | Action | Task queued |
|---|---|---|
| `fact_replaced`, `fact_retracted` | Re-synthesize | the item again, from current evidence |
| `fact_stale`, `fact_screenshot_changed` | Re-check the fact | a re-check of that fact (confirm, replace or retract it). When it is replaced or retracted the item gets a new flag with the action Re-synthesize |
| `screenshot_changed` on a persona, competitor or hypothesis | Re-synthesize | the item again |
| `screenshot_changed` on a flow | Walk again | a `flow_walkthrough` of that subject and flow type |

**Re-synthesis (my call, R16).** One task per item (all of the item's open flags together), of the
type and phase of the task that saved the item, with the same subject, in a *seeded* research run:
a one-phase pipeline whose research run is created with the task already queued and
`seeded_by = <flag id>`. `executePhase` skips both orchestrator rounds for a seeded run and drains its
tasks. The pipeline adds the runner phases that normally follow: `persona_panel` and `scoring` after
`synthesis`, `flow_ranking` after a flow walk. The pipeline takes the node's pipeline lock: while
research runs on the node the action answers 409 and the button says why.

The brief is a template with ids only, never fact text (upload rules hold because the worker reads
the facts through its normal tools):

> Re-check recommendation `rec_2` against the current evidence. What changed: fact `fnd_3` (cited)
> was replaced by `fnd_7`. If the recommendation still holds, save it again citing current fact
> versions. If it does not, save the corrected recommendation. If nothing supports it any more, save
> nothing and say why in `submit_result`.

Acceptance criteria come from the same template. A re-check of a fact is a task of the fact's own
task type with the brief "Confirm, replace or retract fact `fnd_3` (`confirm_finding`,
`save_finding` with `replaces`, `retract_finding`)".

**Resolution (my call, R17).** When the task ends:

- personas and competitors: a new version saved by the task resolves the flag (`revised`, or `kept`
  when it is a near-repeat). A persona's near-repeat is its compiled text by `issueSimilarity`. A
  competitor has no saved text, only scores (threat, directness and four comparison areas, 1-5), and a
  word similarity of scores calls a rescoring of every area a near-repeat, so its near-repeat is the
  same values (council round 10, acceptance/F7). Flows: a new current version or a confirmation by the
  task resolves it.
- recommendations and hypotheses (no lineage): when the task is `verified`, the old item becomes
  `superseded` (out of synthesis, panel and Strategy, as for an earlier round), and the flag is
  `resolved` with `kept`, `revised` or `withdrawn` (nothing saved). Its ratings and history stay.
- `unverified` or `failed`: the old item is untouched and the flag returns to `open`, linking the
  task. A persona or competitor is saved in place while the task works (its reviewer reads it), so the row
  and agent.md it overwrote are put back (migration 36, §7).

**Still holds.** The user dismisses a flag with an optional reason: a feedback event
`evidence_flag_dismiss` (actor, target the item, `beforeJson` the flag, `reason`). Through
`feedbackOutcomes.ts` it writes outcome `held_after_evidence_change`, label `confirmed`, on the item's
save decision. It closes this flag only: a later change of the same fact flags the item again.
Pressing Re-synthesize is a feedback event `evidence_flag_resynthesize` with the actor and the queued
task id.

### 4.5 UI

- **Review queue:** an "Evidence changed" section above the ratings: one row per flagged item (open
  or queued flags, newest first; council round 13, ui/F18), its chain in plain words, every action in
  progress (one per task), and the buttons Re-synthesize / Re-check the fact / Walk again, and
  "Still holds". Under them, the items resolved in the last 7 days with how
  they ended (a withdrawn or kept re-synthesis leaves no new item to show it on; council round 5).
- **Strategy:** a badge on each flagged recommendation ("Evidence changed") that opens the same panel.
  A re-synthesis in progress shows "Re-synthesizing" with a link to the task. A resolved one shows a
  link to what replaced it.
- **Findings & Evidence** (hypotheses), **Audience & Personas**, **Competitors**, **Flows** (the flow
  detail header and the ranking row): the same badge and panel.
- Web code: `web/src/logic/evidenceFlags.ts` (API calls, the chain in words, which button), and
  `web/src/views/EvidenceChanged.tsx` (badge and panel). Views never call fetch.

### 4.6 Routes

| Route (under `/api/workspaces/:id`) | Does |
|---|---|
| `GET …/evidence-flags?status=&itemType=&itemId=` | the node's flags with their chains, each link with a served label |
| `POST …/evidence-flags/:flagId/dismiss {reason?}` | still holds |
| `POST …/evidence-flags/:flagId/resynthesize {reason?}` | queues the action's task. 202 with the pipeline id, 409 when research is running |

Tree-checked like every route under a node. Private `own_stakeholders` research is withheld as
everywhere.

## 5. Expected vs seen in flow steps

### 5.1 Data

Each step gains three optional fields:

| Field | Meaning |
|---|---|
| `expected` | what a first-time user from the node's audience would expect to see after this action, written by the worker before it acts (one or two sentences) |
| `expectation` | after the action: `met`, `partly` or `not_met` |
| `mismatch` | when `partly` or `not_met`: `asked_more` (asked for more than expected), `extra_step`, `cost_or_plan` (a price, plan or commitment not expected), `missing_option`, `different_result`, `error`, `other` |

`FlowStepInput`, `FlowStep` (`flows/types.ts`) and the `save_flow` step schema gain `expected`,
`expectation`, `mismatch`. `saveFlow` refuses: `expectation` without `expected`, `expected` without
`expectation`, `mismatch` missing when `expectation` is not `met`, and `mismatch` with `met`. Each
refusal message says what to send.

- **`stepsHash` stays as it is (my call, R21).** Expectations are the walker's prediction, not the
  flow. Two walks with the same steps confirm each other whatever they expected.
- **A confirming walk fills missing expectations.** When `save_flow` confirms a current version whose
  steps have no expectations and the call has them, they are written to that version's steps (an
  annotation, not a new version), with a harness Decision `flow_expectations_added`. Steps that have
  expectations keep them. On a version another task verified, the fill and the confirmation are
  provisional until the walk's task verifies (council rounds 10 and 11, migrations 39 and 43): the fill
  is kept per walk (the walk's own `save_flow` result reads it, nothing else does), and reaches the steps
  that still have none when the walk verifies (the first verified walk wins a step); a walk that fails,
  ends unverified, is put back in the queue at a worker step (its attempt abandoned) or is an experiment
  arm leaves the version as it was and takes only its own fill away. A walk put back in the queue at the
  review step keeps its fill and its confirmation: the review resumes over what the walk saved, and its
  end settles them (council round 14 follow-up). A requeued walk's retry, found as a duplicate call,
  stages its confirmation again; a replayed confirmation of a walk whose task has ended is refused
  (`task_ended`) before anything is written, a fill it carries included (council round 15).
- **Old records.** Steps without expectations show "not recorded". They never count as met, and
  every friction count says how many steps had an expectation.

### 5.2 Friction evidence

`flowFriction(store, flowId)` (`src/core/flows/friction.ts`) → per step with `partly` or `not_met`:
`{ seq, expected, seen: observation, expectation, mismatch, artifactId }`, plus
`{ recorded, notMet, partly }` counts. It is read by:

- **Check answers.** `save_flow` returns the friction steps next to the unanswered checks, and the
  walkthrough prompt tells the worker to cite them in `steps` where they bear on a check (for example
  "asks only for what the next step needs"). The check view shows, for each step an answer rests on,
  "not as expected: asked for more".
- **Personas.** `flowBrief` (persona head-to-heads) shows `Expected:` and `Not as expected:
  <mismatch>` under each step: at `focused` detail for every step with an expectation, at `broad`
  detail for `partly` and `not_met` steps only. `expand` of a flow serves the fields too, so a
  `persona_profile` worker reading flows sees them.
- **Reviewer.** The reviewer's flow lines show the three fields, and the reviewer prompt's flow part
  says to check a `not_met` or `met` against the step's screenshot.
- **Flows page.** The step card shows "Expected" above "What we saw", with a badge on mismatches. The
  flow detail and the ranking row show "2 of 8 steps not as expected" (or "expectations not
  recorded"). The compare view shows the count per flow.

Mismatches do not change the checklist score or the rank score **(my call, R24)**: they are evidence
the checks and personas already weigh.

### 5.3 Prompt

`flow_walkthrough.md` step 3 gains: before each action, write in your notes what a first-time user
would expect to see next. After it, compare with what you saw. `save_flow` takes both with
`expectation` and `mismatch`. Write the expectation before acting, never after. BIF cannot check the
order (R22). The reviewer prompt (`reviewer.md`, flow part) gains one line on checking expectations
against screenshots.

## 6. Developer checks

Both live under `scripts/` with their logic in `scripts/devchecks/` (importable by tests), spawn real
CLIs only with `--real`, and otherwise print the plan: cases, runs and estimated cost. Both work on a
**copy** of the data directory **(my call, R26)**: the SQLite file is copied with `VACUUM INTO` and
the artifact files are copied next to it (on APFS a clone), into a temporary directory removed at the
end unless `--keep`. The live data directory is never written. Runs go through a real `Supervisor`
on the copy, so usage is recorded in the copy's `agent_usage` and the script prints its total.
`--budget-usd` stops before a run that would pass it, each run at the expected cost of its own role and
model (the mean of that kind's priced runs; a kind with none is of unknown cost and does not start under a
budget). A run that measures a production run (a replay arm, a flip persona read or flow sitting) starts as
that run does, offline only when it is; the paraphrase, which measures nothing, is offline (§8). Tests use
the fake agent (`deps.fake`).

### 6.1 Prompt-change replay: `scripts/replay-prompt.ts`

```sh
npx tsx scripts/replay-prompt.ts freeze --data <dir> [--workspace <id>] [--out <file>]
npx tsx scripts/replay-prompt.ts run --data <dir> --cases <file> \
  (--append <file> | --lesson <proposalId> | --replace-base <file>) [--model <provider/model>] [--repeat 1] [--limit N] [--real]
```

- **Scope (my call, R27).** The reviewer role and council member lenses (worker prompt changes are what
  experiments measure).
- **Settled cases (`freeze`).** From the copy, tasks whose right review verdict is settled:
  - *should fail*: a verified task whose output the user excluded (the `user-rejected` outcome that
    also marks its passing review `weak-review` today);
  - *should pass*: a verified task with at least one agreeing rating by the user on its outputs, no
    disagreement, no exclusion, and none of its facts later `changed` or `retracted`. Also an
    unverified task whose output the user then included (`confirmed` from the user);
  - *should fail* from audits: a reviewer-audit miss that the user then confirmed by excluding the
    output;
  - (integration, after WP-A) every planted defect with a `caught` or `missed` verdict, replayed with
    its overlay, as *should fail*. Before both arms of such a case `run` asks the plant's start gate
    (`plantStillEligible`, the overlay included; council round 11): a case whose plant is no longer
    eligible is skipped with its class of reason, runs nothing and counts nowhere.
  The manifest lists task id, round, expected verdict and the outcome / feedback / plant ids that
  settled it. It is written to `--out` or the copy, never into the repository.
- **Run.** Two arms per case with the same model: `old` = the reviewer system prompt as
  `reviewerRunInput` builds it now, `new` = the same with the candidate applied (`--append`: text
  appended, `--lesson`: a pending proposal's rule text with its marker, `--replace-base`: the
  `reviewer.md` text inside the system prompt replaced; the script stops when it is not found).
  `--old stored` uses the stored final review instead of an `old` run **(my call, R28: fresh runs by
  default, so a model change since does not count as a prompt effect)**.
- **Report.** Per arm: agreement with the settled verdict (overall, should-pass, should-fail),
  invalid runs, cost. Between arms: cases fixed (old wrong, new right), broken (old right, new wrong),
  unchanged. JSON to `--json`, a table to stdout.

### 6.2 Flip detection: `scripts/flip-check.ts`

```sh
npx tsx scripts/flip-check.ts panel --data <dir> [--sample 10] [--paraphrase model|reorder] [--real]
npx tsx scripts/flip-check.ts flows --data <dir> [--sample 5] [--real]
```

- **Panel.** A seeded sample of current persona reactions (recommendation × persona). Per sample
  three reads by that persona on its seat, with the prompt the panel uses now
  (`personaReadInput`): `control` (unchanged prompt), `perturbed` (the recommendation paraphrased,
  or with its summary sentences and cited findings reordered). Paraphrase **(my call, R29)**: a
  cheap-model run rewrites the summary, checked in code to keep every number, name and id (both texts in
  NFC, numbers in the digits of any script, a letter with its combining marks; council round 11). A
  paraphrase that fails the check falls back to `reorder` for that sample, and the report says so.
- **Flip (R30).** A reaction flips when a score moves by 2 or more on its 1 to 5 scale, or adoption
  crosses the middle (2 or less to 4 or more). Reported per scale: flip rate under perturbation,
  flip rate between two identical prompts (the control), and the difference, which is what framing
  alone does.
- **Flows.** A seeded sample of (flow type, persona) with stored broad verdicts. The persona's broad
  sittings are run again with the order seed `<persona id>#flip1` (and once with the original seed as
  control). Per pair judged both times: flip (winner A↔B), soft flip (win↔tie). Reported per persona
  and flow type, against the control.
- `flows/round.ts` exports `broadSittingInput(deps, persona, flowType, { seed })` (the stage-1
  prompt with an explicit order seed, default `persona.id` as today) and `market/panel.ts` exports
  `personaReadInput(deps, rec, persona)` (system prompt, prompt, seat). Behaviour of the panel and
  the ranking round does not change.

## 7. Data model and migrations

The newest migration on `main` is 30 (persona panel). This project adds 31 to 33, one per work
package, appended in this order (the array is positional, `PRAGMA user_version` counts it), and the
council rounds added 34 to 51 (below). The developer checks need none.

**31: planted defects** (`src/core/learning/plants/store.ts` holds the repositories, kept out of
`store/repos.ts` as the audit's are):

```sql
CREATE TABLE planted_defects (
  id TEXT PRIMARY KEY,                 -- plnt_…; also the audit_id of its runs
  batch_id TEXT NOT NULL,
  root_workspace_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  task_type TEXT NOT NULL,
  round INTEGER NOT NULL,              -- the final round replayed
  item_type TEXT NOT NULL,             -- finding | recommendation | flow | persona
  item_id TEXT NOT NULL,
  field TEXT NOT NULL,                 -- see OutputOverlay.field
  mutator TEXT NOT NULL,
  variant TEXT,                        -- figure kind, lexicon entry or bank entry used
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  seed TEXT NOT NULL,
  reviewed_by TEXT NOT NULL,           -- single | council
  status TEXT NOT NULL,                -- queued | running | done | skipped | failed (queued until its run starts; failed: no verdict, may be planted again)
  verdict TEXT,                        -- the task-level verdict (single reviewer, or the council's)
  reason TEXT,
  trigger TEXT NOT NULL,               -- retro | api
  actor TEXT NOT NULL,
  retro_id TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX planted_defects_root ON planted_defects (root_workspace_id, created_at);
CREATE INDEX planted_defects_item ON planted_defects (item_id, field, mutator);

CREATE TABLE plant_reviews (
  id TEXT PRIMARY KEY,
  plant_id TEXT NOT NULL,
  member TEXT,                         -- council member name; NULL for the single reviewer
  lens TEXT,                           -- council lens; NULL for the single reviewer
  model TEXT NOT NULL,                 -- JSON ModelRef (with effort when set)
  prompt_version TEXT,
  run_id TEXT,
  decision_id TEXT,
  score REAL,
  pass_threshold REAL NOT NULL,
  verdict TEXT,                        -- caught | noticed | failed_elsewhere | missed | invalid
  locating_issue TEXT,                 -- JSON { id, class, how: where | evidence | id_in_text | text }
  issues TEXT NOT NULL DEFAULT '[]',   -- JSON: id, class, description, where, evidence
  outcome_id TEXT,
  created_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX plant_reviews_plant ON plant_reviews (plant_id);
CREATE INDEX plant_reviews_run ON plant_reviews (run_id);
```

Plant runs need no new column on `agent_runs` or `decisions`: `audit_id` carries the plant id (R3),
and the existing `decisions_run_tag` trigger copies it onto their Decisions.

**32: evidence flags and seeded research runs** (repositories in `src/core/evidenceFlags/store.ts`;
the `seededBy` field of `ResearchRun` is mapped in `store/repos.ts`):

```sql
CREATE TABLE evidence_flags (
  id TEXT PRIMARY KEY,                 -- evf_…
  root_workspace_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,          -- the flagged item's node
  item_type TEXT NOT NULL,             -- recommendation | hypothesis | persona | competitor | flow
  item_id TEXT NOT NULL,
  item_version INTEGER,                -- persona or flow version when flagged
  cited_id TEXT NOT NULL,              -- the finding version or artifact the item cites
  cause TEXT NOT NULL,                 -- fact_replaced | fact_retracted | fact_stale | fact_screenshot_changed | screenshot_changed
  cause_key TEXT NOT NULL,
  chain TEXT NOT NULL,                 -- JSON ChainLink[] (ids only)
  replacement_id TEXT,                 -- the new version or capture, when there is one
  action TEXT NOT NULL,                -- resynthesize | recheck_fact | rewalk
  status TEXT NOT NULL DEFAULT 'open', -- open | queued | resolved | dismissed | obsolete
  resolution TEXT,                     -- kept | revised | withdrawn | rechecked | held | item_gone
  upload_derived INTEGER NOT NULL DEFAULT 0, -- any link of the chain is upload-derived
  task_id TEXT,                        -- the queued task
  pipeline_id TEXT,
  feedback_event_id TEXT,              -- the dismiss or re-synthesize event
  actor TEXT,
  outcome_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE UNIQUE INDEX evidence_flags_once ON evidence_flags (item_id, cited_id, cause, cause_key);
CREATE INDEX evidence_flags_open ON evidence_flags (root_workspace_id, status);
CREATE INDEX evidence_flags_item ON evidence_flags (item_type, item_id);

ALTER TABLE research_runs ADD COLUMN seeded_by TEXT;   -- a re-synthesis run: no orchestrator rounds
```

**33: expectations on flow steps** (mapped in `flows/repos.ts`):

```sql
ALTER TABLE flow_steps ADD COLUMN expected TEXT;
ALTER TABLE flow_steps ADD COLUMN expectation TEXT;  -- met | partly | not_met
ALTER TABLE flow_steps ADD COLUMN mismatch TEXT;     -- asked_more | extra_step | cost_or_plan | missing_option | different_result | error | other
```

Existing rows keep `NULL` (not recorded). Nothing is backfilled.

**34: upload provenance of expected text** (council round 1, privacy/F1; round 4, privacy/F7):

```sql
ALTER TABLE flow_steps ADD COLUMN expected_upload_derived INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER flow_steps_expected_upload_sticky BEFORE UPDATE OF expected_upload_derived ON flow_steps
  WHEN old.expected_upload_derived = 1 AND new.expected_upload_derived IS NOT 1
  BEGIN SELECT RAISE(ABORT, 'upload_derived is sticky'); END;
```

Expected text written by an upload-exposed walk (a new version, a replacing one, a confirming walk that
fills expectations, a replayed call that fills them) marked its steps; once set it stays set. Since council round 11
(migration 44) no write sets it: the writer is stored and judged when the text is read or exported, and the bit is
only a sticky shortcut of the rows written before.

**35: internal runs** (council round 4, correctness/F13 = privacy/F8; round 5):

```sql
ALTER TABLE agent_runs ADD COLUMN internal INTEGER NOT NULL DEFAULT 0;
```

A run whose prompt holds internal stakeholder text is tagged before it starts: `runAgent` decides it from
what the runner says the prompt is built from (`promptSources`, `promptHoldsInternal`: any stakeholder
persona, or any statement), for stakeholder reads, combine runs and every learning run of a stakeholder.
Every Decision of such a run is internal (the export's `internal` rule). Learning runs recorded before
the tag count by the same rule at export time.

**36: what a task's save overwrote** (council round 6, correctness/F22):

```sql
CREATE TABLE resave_snapshots (
  task_id TEXT NOT NULL, item_type TEXT NOT NULL, item_id TEXT NOT NULL, path TEXT NOT NULL DEFAULT '',
  row TEXT, content TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, item_id, path)
);
```

`save_persona` and `save_competitor` update the existing row in place (and a persona rewrites its agent.md).
The first time a task overwrites another task's persona or competitor, the row as it was and every file the
save writes are kept (`keepBeforeResave`, `src/core/research/resaves.ts`); when the task's outputs take their
final status, an item it did not verify gets them back byte for byte (`restoreResaves`, from
`applyTaskStatus` and `retireExperimentOutputs`). So a failed or unverified re-synthesis leaves the old item
untouched (§4.4), and so does any other task that saved over a reviewed persona or competitor. What is put back is
always the newest verified state at the time of the task's first overwrite of that state (council round 8): each
save over an item the task does not own replaces what it kept, with the owner's snapshot when the owner is a live
task that keeps one, else with the row as it is now (so A saves, B saves, B verifies, A saves, A fails ends at B's
item). A persona or competitor flag resolves from the final row after the put-back, never from a save Decision alone.
The database is the source of truth for a persona's agent.md (council round 9): the save and the put-back stage their
file writes in the transaction and rename them into place only once it commits (`store/stagedFiles.ts`), boot puts
every persona's files right from its row (`reconcileAgentMds`), and the panel and the flow ranking compile a persona's
text from its row (`compilePersonaMd`), never from the file.

**37: who wrote an artifact's labels** (council round 8, privacy/F10):

```sql
CREATE TABLE artifact_label_writes (
  artifact_id TEXT NOT NULL, field TEXT NOT NULL, value_sha256 TEXT NOT NULL,
  agent_run_id TEXT, task_id TEXT, written_at TEXT NOT NULL
);
```

Every write of a served artifact label (title, description, source URL, flow, step, note), by a capture that
creates or fills the row or by `describe_artifact`, goes through `ArtifactStore.writeLabels` and records the run
and task that wrote it and a hash of the value (never the text). The export's exclusion treats an artifact whose row
still serves a label an upload-exposed run or task wrote as that task's output (`itemIsExposedOutput`, §8).

**38: the planted field's hash** (council round 9):

```sql
ALTER TABLE planted_defects ADD COLUMN field_sha256 TEXT;
```

A hash of the planted field's value when the plant was made. Right before the plant and again when each of its runs
has a worker slot, the planted output must still be a candidate (the selection's predicate run again, privacy by the
export's exclusion included; council round 10) and be the same item, saved by the same task, with that value, and
what its overlay brings in (a `wrong_subject` replacement name, a `wrong_citation` id) must still be one the selection
would offer (council round 11) (`plantStillEligible`); otherwise the plant ends `skipped` with no run. NULL for plants
made before.

**39: a confirming walk's provisional confirmations** (council round 10, correctness/F24):

```sql
CREATE TABLE flow_task_confirms (
  task_id TEXT NOT NULL, flow_id TEXT NOT NULL,
  confirms INTEGER NOT NULL DEFAULT 0, confirmed_at TEXT, is_primary INTEGER,
  filled_seqs TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (task_id, flow_id)
);
```

A walk that confirms a version another task verified changes nothing on it that stays when the walk does not verify
(§4.4). Its confirmation (`confirmCount`, `lastConfirmedAt`, `isPrimary`) waits here. `settleFlowConfirms` (from
`applyFlowStatus`, `retireExperimentOutputs` and `requeueTask` at a worker step) applies the confirmations when the
task verifies and drops them otherwise (a requeue during the review keeps them for the resumed review's end). A version the walk owns, or one nobody verified, follows the walk's task and is confirmed
at once. (Round 10 also wrote the walk's fills onto the steps and listed them in `filled_seqs`; migration 43 moves
them to their own table.)

**40: the name a reference was written with** (council round 10, privacy/F16):

```sql
CREATE TABLE entity_reference_names (
  ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL, entity_id TEXT NOT NULL, name_key TEXT NOT NULL,
  PRIMARY KEY (ref_kind, ref_id, entity_id)
);
```

A reference attests the name it was written with. A merge moves the loser's references to the survivor and records
here the name key each attested (the loser's, or the name an earlier merge recorded); a swap records the survivor's
own. `entityUploadStatus` counts a reference toward a name only when it was written with it, so a merge never makes
the survivor's name public. A rename carries the references of the previous name to the new one. The merge and the
rename judge names by the export's exclusion (an exposed record attests nothing).

**41: when a task became verified** (council round 10, correctness/F2):

```sql
ALTER TABLE tasks ADD COLUMN verified_seq INTEGER;
-- triggers on INSERT and on UPDATE OF status: set to the rowid of the last Decision when the status becomes verified
```

A re-walk's captures count from the moment its task's status became verified, never from a run attached to the task
later (a plant, an audit). Tasks verified before the migration get the last Decision recorded by the time their own
runs (no `audit_id`) ended.

**42: the order of verifications** (council round 11, correctness/F2):

```sql
ALTER TABLE tasks ADD COLUMN verified_tick INTEGER;   -- unique; max + 1 in the transition's own statement
-- the triggers of 41 set it with verified_seq
```

Two tasks verified between the same two Decisions share `verified_seq`; a re-walk's captures sort by
(`verified_seq`, `verified_tick`), so they are in the order the tasks verified, never the order they saved.

**43: provisional fills, per walk** (council round 11, correctness/F24):

```sql
CREATE TABLE flow_task_fills (
  task_id TEXT NOT NULL, flow_id TEXT NOT NULL, seq INTEGER NOT NULL,
  expected TEXT NOT NULL, expectation TEXT NOT NULL, mismatch TEXT, agent_run_id TEXT, filled_at TEXT,
  PRIMARY KEY (task_id, flow_id, seq)
);
ALTER TABLE flow_task_confirms DROP COLUMN filled_seqs;   -- its fills move here, off the steps
```

A confirming walk of a version another task verified keeps what it would fill here, one row per step and walk, so
another walk is never blocked from keeping its own. The walk's `save_flow` result reads its rows
(`flowSteps(store, flowId, taskId)`). When the walk verifies its rows fill the steps that still have no expectation
(the first verified walk wins); otherwise only its rows are deleted.

**44: who wrote a step's expected text** (council round 11, privacy/F1):

```sql
ALTER TABLE flow_steps ADD COLUMN expected_run_id TEXT;
ALTER TABLE flow_steps ADD COLUMN expected_task_id TEXT;   -- rows written before: the version's own task
```

Every path that writes expected text names its writer: a new or replacing version's walk, a fill, a verified walk's
staged fill. `itemIsUploadDerived` judges the writing run when the text is read (expand, reviewer prompts, briefs),
and the export's exposure counts a flow whose expected text an exposed run or task wrote as that task's output
(`flowExpectationsUploadDerived`, asked by reads and the export alike), so a writer classified after the save counts.

**45: who wrote what a flag's chain served** (council round 11, privacy/F10):

```sql
CREATE TABLE evidence_flag_served_writers (flag_id TEXT NOT NULL, writer_id TEXT NOT NULL, PRIMARY KEY (flag_id, writer_id));
```

Whenever a chain is served or a person acts on a flag, the runs and tasks that wrote the labels it serves then are kept
here: an artifact's label writers (`artifactLabelWriters`, the one rule `itemIsExposedOutput` uses too), the task of a
finding, a flow version or a flagged item. `flagServesUpload` judges them with the export's exclusion.

**46: the references that attested an earlier name** (council round 11, privacy/F16):

```sql
CREATE TABLE entity_alias_attestations (
  entity_id TEXT NOT NULL, name_key TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL,
  PRIMARY KEY (entity_id, name_key, ref_kind, ref_id)
);
```

A rename keeps here the references that attested the previous name; a merge moves the loser's rows to the survivor.
With migration 40, every name of an entity (its name, an alias, a merged row's name) is judged by the references
written with it (`nameUploadStatus`); being in `aliases` makes no name public, and a name nothing attests is
upload-only (fail safe).

**47: where a task's last requeue cut its Decisions** (council round 12, correctness/F24 and F2):

```sql
ALTER TABLE tasks ADD COLUMN requeued_seq INTEGER;
CREATE TRIGGER tasks_requeued_seq AFTER UPDATE OF status ON tasks
  WHEN new.status = 'queued' AND old.status IS NOT 'queued'
  BEGIN UPDATE tasks SET requeued_seq = (SELECT COALESCE(MAX(rowid), 0) FROM decisions) WHERE id = new.id; END;
```

A requeue runs the task's round again from the start and clears its staged confirmations, so its runs' records up to
`requeued_seq` belong to an abandoned attempt. Only the `save_flow` records after it, of a task that is no experiment
arm, are in effect (`research/decisionsInEffect.ts`): a Walk again flag resolves `kept` only from such a confirmation, and the
sweep reads only such records' screenshots. A retry's replayed call whose latest record is abandoned is recorded again
with the retry's screenshots (`replayOf`). Since round 14 every reader of a task's own Decisions that decides an
outcome asks the same rule (`taskDecisionsInEffect`): a competitor's resolution, and a verified task's candidate
version, which is promoted only when a record of it is in effect (else superseded). Migration 49 replaces this
column.

**48: opaque name references** (council round 14, privacy/F21):

```sql
CREATE TABLE entity_name_refs (
  id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, name_key TEXT NOT NULL,
  UNIQUE (entity_id, name_key)
);
```

A card lists an alias it serves by this id (`enr_`), which resolves to that name's attestations. The round 13 form
(`<entity id>#<name key>`) put the name's text in the retrieval result id, which the default export carries; it is
still judged, and dropped from exported retrieval lines.

**49: every requeue that abandons an attempt** (council round 14 follow-up, direction B for every output):

```sql
CREATE TABLE task_requeues (task_id TEXT NOT NULL, round INTEGER NOT NULL, through_seq INTEGER NOT NULL);
-- 47's cuts are copied in with the task's round; 47's trigger and column go.
CREATE TRIGGER tasks_requeued AFTER UPDATE OF status ON tasks
  WHEN new.status = 'queued' AND old.status IS NOT 'queued'
    AND new.step IS NOT 'review' AND (new.step IS NOT NULL OR new.result IS NULL)
  BEGIN INSERT INTO task_requeues (task_id, round, through_seq) VALUES (new.id, new.round, (SELECT COALESCE(MAX(rowid), 0) FROM decisions)); END;
```

A task resumes at its step (`runTaskWithReview`). A requeue at a worker step (`work`, `revise`) runs the step again
with a new run and the same prompt, which lists none of what the abandoned attempt saved in the round, so the retry
saves its outputs again or cites them: it is recorded here, and `taskDecisionsInEffect` reads the records after the
last one. A requeue at the review step resumes the review over what the worker saved: it abandons nothing, is not
recorded, and leaves the walk's staged confirmations for the review's end (round 12 counted it as a cut, so a verified
walk's candidate was withdrawn and its confirmation dropped). A task's current outputs (§4.4, `isCurrentOutput`) are
the outputs (re-)saved in its final submitted round by an attempt no requeue abandoned, or cited by id in its
deliverable: a save is abandoned when the task was requeued at a worker step of the round the save was last made in,
and the task's last record of it (a save tool's record, or `noteResave`'s `output_resaved` when a retry re-saves it
unchanged, which writes no judgment of its own) is from before the round's last such requeue (`abandonedSave`). The
round keeps a requeue of round 2 from abandoning round 1's saves. Re-saves of another task's persona or competitor are
put back at every requeue, as before (§4.4: no shared row holds the save of a task that may not run again). Since round
15 a task's fact observations (a confirmation, a retraction) follow the same rule: one only an abandoned attempt made
(by its `confirm_finding` / `retract_finding` record) is superseded at the task's end and not shown to its reviewer,
and a retry that makes it again records `noteResave`, so it is the retry's; a re-check flag resolves only from an
applied observation.

**50: saves held for a resumed review** (council round 15, correctness/F22):

```sql
CREATE TABLE resave_holds (
  task_id TEXT NOT NULL, item_type TEXT NOT NULL, item_id TEXT NOT NULL, path TEXT NOT NULL DEFAULT '',
  row TEXT, base TEXT, content TEXT, created_at TEXT NOT NULL, PRIMARY KEY (task_id, item_id, path)
);
```

A requeue at the review step still puts a persona or competitor the task saved over back to its last verified state,
and first holds the task's row and the bytes of the files its save wrote, with the row as the requeue left it
(`base`). When the review resumes, the review loop saves them over the item again as the save did (`keepBeforeResave`
first, so the end of the task puts the item back if it does not verify), unless the item is no longer as the requeue
left it (another task saved over it meanwhile): then the newer save stands. A task that ends drops its holds (a requeue
at a worker step holds nothing and finds none: holds last only until the review resumes or the task ends). While the
task waits, no shared row holds its save.

**51: what a read served** (council round 15, direction A2; privacy/F10, privacy/F16):

```sql
ALTER TABLE artifact_label_writes ADD COLUMN id TEXT;   -- alw_…, older rows one each
CREATE TABLE retrieval_pieces (retrieval_event_id TEXT PRIMARY KEY, pieces TEXT NOT NULL);   -- append-only
```

`recordRetrieval` keeps with each read the pieces of text it served, each an opaque reference to text that does not
change: the label writes and captures behind each served artifact's labels, each capture whose own caption it showed,
the `enr_` reference of each served entity name (a display name, an alias, a merged row's name), and each served
step's expected text. Since round 16 the pieces are the renderer's: the code that renders a piece of text lists its
piece with it, at render time, and the read logs exactly those (a prompt read built before its run waits for a slot
logs what its prompt showed, never a name resolved at start). The retrieval replay (`runIsUploadExposed`, so the
export) judges a read by them (§8). A read logged before has no row and is judged by the current labels and names.

**Configuration** gains the optional `plants` block (§3.5), read through `plantSettings(config)`
with the defaults. A configuration without it parses as today.

**Tools.** `save_flow` steps gain `expected`, `expectation`, `mismatch` (§5.1). No tool is added. A
plant run uses the reviewer's tools unchanged.

**Feedback kinds.** `evidence_flag_dismiss` and `evidence_flag_resynthesize` (target types
`recommendation`, `hypothesis`, `persona`, `competitor`, `flow`, all existing). Plants use
`user_action`.

## 8. Privacy

- **Upload rules hold.** Plants skip upload-derived and upload-exposed items and private research
  (R8). Flags store ids only. Their chains are rendered with the served text of each id, which already
  applies the upload, withholding and redaction rules. Re-synthesis briefs carry ids only. Expected
  text is third-party observation text like `observation`: redacted and fence-stripped on save
  (`redactServed`, `stripFences`), sticky upload-derived with its flow, and flows stay out of the
  training export as today. The redaction matches a secret with fence characters interleaved in it
  (council round 10), so no fence strip after it can put a split secret back together.
- **Plants are never exported** (§3.8): not in the training export, not in the feedback bundle
  beyond counts, not on the live event stream, not in lists outside the plant report.
- **Flags.** Flag rows are not exported. The dismiss and re-synthesize feedback events follow the
  export's existing upload rules (`targetProvenance`), and an event on a flag whose chain served
  upload-derived text is upload-derived itself (`flagServesUpload`: the export's exclusion over every id
  and ref of the chain, the one rule the sweep, the export, the bundle and learning prompts use). An artifact
  whose served label an exposed run wrote (`artifact_label_writes`, migration 37) is that run's task's output, and
  an entity whose name only excluded records attest (upload-derived or exposed) is excluded like an upload-only one.
  A reference attests a name only as public as who wrote it (council round 9): a capture by an exposed run, or an
  artifact's edge that capture named, attests nothing, whatever the shared artifact is. A reference attests only the
  name it was written with (council round 10, migration 40): a merge never makes the survivor's name public. What a flag served stays on
  it (council round 9): once a served chain or a person's action on the flag finds excluded text in it, its upload bit
  is set for good (`keepServedUploadBit`), so a reason written about a caption that was replaced later stays out.
- **Who wrote it, judged when read or exported** (council round 11, the class of rounds 8 to 11). Text this branch
  serves keeps who wrote it, and its upload status is decided from those writers by the export's one exclusion rule
  at read or export time, never from a bit set when it was written: a step's expected text (its run and task,
  migration 44), an artifact's labels (`artifact_label_writes`, 37), what a flag's chain served (the label writers when
  it was served or acted on, 45), an entity's names (the references written with each, 40 and 46). A writer
  classified upload-exposed after the write (an upload of identical bytes to what it read, a prompt read judged
  later) makes the text upload-derived in the default export, both bundle levels, reviewer prompts and the plants'
  checks. A stored bit stays only as a sticky "true" shortcut, never as a reason to treat something as public. The
  plant gate re-validates the whole overlay (a replacement name, a citation) and the prompt-change replay asks it of
  each plant case before both arms and again when each of its runs has its worker slot (round 12): a case whose gate
  closes after its old arm ran is skipped for both arms. The upload provenance is one cycle-safe walk (round 12): a
  run that read an entity and wrote a flow naming it is judged once per question. Its answer does not depend on the
  order the walk meets records in (round 13): it is the least fixed point over the records the question reaches,
  so an item or run is upload-derived exactly when a direct upload is reachable from it (its evidence, the runs and
  tasks that wrote it, what they read), an entity name keeps its rule (upload-only when no public usable reference
  attests it), and a cycle with no upload is public. Expected text is judged by one predicate at read and export
  time, its writing run or its task (`flowExpectationsUploadDerived`, round 13). A card lists every name it serves in its
  retrieval results, an alias by that name's own reference (`entityNameRef`, round 13; an opaque id holding no text
  of the name, round 14), so a reader is exposed when what attests the served name is classified later. Since round 14
  reads and the export ask one predicate (`itemIsExcluded` in `knowledge/provenance.ts`, in the provenance walk): an
  artifact whose labels an exposed run or task wrote is served as upload-derived (`servedIsUploadDerived`: a fresh
  read marks it and its earlier reader is exposed), and a name is upload-only at read time too when only records the
  export leaves out attest it (an exposed task's fact). Being shown any other output of an exposed task still
  exposes no one. Since round 15 a read records what it served (migration 51): the label writes behind each artifact's
  labels, each capture caption it showed, each entity name's reference, each step's expected text, listed by the code
  that rendered them (round 16), and the replay judges a read by those pieces, not by
  the item's labels or names now (`readIsUploadDerived`: an artifact by its own bytes and the writers of the labels it
  served, an entity by the name it served, a flow by its screenshots and the expected text it served). So a caption
  replaced or an entity renamed after the read keeps the provenance of what the reader got, and text written after
  the read never exposes it. A read logged before migration 51 is judged by the current labels and names.
- **Dev-check reports carry ids, counts and classes.** The flip check reports why a paraphrase fell back by class
  only ("lost a number", "lost a capitalised word", ...) and a flows group whose seat cannot start as `seat
  unavailable`, in stdout and the JSON; the replay report and the cases manifest hold ids, verdicts and counts.
- **Measuring runs mirror production; the paraphrase runs offline.** A plant review and a replay arm
  start as the production review of their task (`reviewRunAccess`: offline only when that review is),
  and a flip persona read or flow sitting as the panel's read or the flow ranking's sitting, so what
  they measure is the run production makes (R2) and a Codex reviewer can be measured. Plants never run
  on upload-derived items (R8). The flip check's paraphrase has no production counterpart: it reads the
  redacted summary inside an evidence fence and starts through `runOverStoredText` (offered no web or
  shell tool). A provider that cannot enforce offline refuses it; the paraphrase then picks another
  model (`offlineModel`) or falls back to reordering.
- **Dev checks** work on a copy and write their manifests and reports outside the repository. The
  copy holds the user's data like the original and is removed at the end unless `--keep`.
- Nothing crosses business trees: candidates, flags, chains and sweeps are per tree. An artifact id outside a flagged
  item's tree is treated exactly like an unknown id at every step of the sweep and the chain, before any other lookup
  (`inTreeArtifact`, council round 15): its bytes, its withheld status, its labels and their writers.

## 9. Rulings

Each line: the decision, why, and what it costs if it is the wrong call.

1. **R1: plant replays carry the reviewer's current lesson rules**, stored `lessons_off`. The owner's
   brief said "lessons-off audit run". With lessons off, a rule born from missed plants could never
   show an effect in the catch rate, and the engine would propose reverting it after 5 tasks. Cost if
   wrong: the catch rate measures the reviewer with its learned rules, not its base prompt (the
   `prompt_version` grouping still separates them). See §11 Q1.
2. **R2: the reviewer under test is the one production would use now** (`reviewerFor`, or the stage's
   blocking members), not the model that originally passed the item. Cost: the rate says nothing
   about a model no longer configured.
3. **R3: plant runs reuse `audit_id` (with `plnt_` ids)**, so every existing audit exclusion covers
   them, plus an explicit drop in export, events and lists. Cost: code that looks an `audit_id` up in
   `reviewer_audits` gets nothing for a plant run and must tolerate that (today's lookups are by
   audit row, not by run, so none breaks).
4. **R4: "caught" needs a failing review and an issue that locates the plant.** Cost: a reviewer that
   fails the item with a vague issue counts as `failed_elsewhere`, not caught.
5. **R5: one plant per replay, one field per plant.** Cost: no compound defects.
6. **R6: mutators are deterministic code with fixed lexicons and banks, no model.** Cost: plants are
   less natural than model-written defects. Lesson rules never quote plants, so the banks do not reach
   prompts.
7. **R7: plants run inside the weekly retro, on by default, 4 runs and $1 per tree per week; on demand
   at most 10 per request.** Cost: about 4 reviewer runs a week per tree that the user did not ask for.
   See §11 Q2.
8. **R8: no plants on upload-derived or upload-exposed items, private research, or stakeholder
   personas.** Cost: no catch rate for those.
9. **R9: a missed plant is a `plant:<mutator>` lesson signal and an outcome on the plant run's own
   Decision, never `weak-review` on the original review.** Cost: the Decision log's reviewer outcome
   counts show plant misses only with audits included.
10. **R10: `wrong_quote` changes quotes inside output text, never harness-verified evidence quotes.**
    Cost: none known (the harness already checks those).
11. **R11: plant text lives in the plant tables, the plant run's prompt file and its tagged Decisions,
    and is served only by the plant detail route.** Cost: the user sees plant text only on the
    Audits & experiments page.
12. **R12: a flag for every change of a cited fact, whoever made it**, not only scheduled runs. Cost:
    more flags (a user's own retraction flags its citers too, which is the point).
13. **R13: flags come from an idempotent state sweep**, triggered at task end, after "what changed",
    after user fact actions, at start-up and weekly. Cost: one sweep per task end over the tree's
    citers. If that is slow on large trees it moves to a queue.
14. **R14: direct citers only, through at most one finding.** Cost: panel reactions of a flagged
    recommendation are not flagged themselves.
15. **R15: the action follows the cause** (re-synthesize, re-check the fact, walk again). Cost: a stale
    chain takes two steps (re-check, then re-synthesize if the fact changed).
16. **R16: re-synthesis is one seeded task per item in its own one-phase pipeline, refused while
    research runs.** Cost: many flagged items mean many tasks, and the user waits for running
    research to end.
17. **R17: a verified re-synthesis supersedes the old recommendation or hypothesis.** Cost: an item the
    user liked leaves Strategy (its history stays in the Decision log), but only after the user asked
    for the re-synthesis.
18. **R18: stakeholder personas are not flagged in this version.** Cost: a stakeholder profile citing
    a replaced public fact is not marked.
19. **R19: "Still holds" closes one flag; a later change flags again.** Cost: a user who disagrees
    with BIF's notion of change dismisses again on the next change.
20. **R20: flags are not exported.** Cost: training data does not learn which items went stale.
21. **R21: `expected` is not in `stepsHash`.** Cost: a re-walk with different expectations and the
    same steps confirms, and only fills missing expectations.
22. **R22: one generic expectation (a first-time user from the node's audience), written by the
    worker before acting.** BIF cannot verify the order. Cost: hindsight bias in expectations.
23. **R23: the worker classifies met / partly / not met and the kind of mismatch.** No text comparison
    in code. The reviewer checks it against the screenshot. Cost: a worker's misjudgment passes when
    the reviewer misses it too.
24. **R24: mismatches change no score.** Cost: friction counts only through the checks and the
    personas.
25. **R25: old steps without expectations read "not recorded"**, and a confirming re-walk fills them.
    Cost: none known.
26. **R26: dev checks work on a copy of the data directory.** Cost: disk and time for the copy.
27. **R27: prompt-change replay covers the reviewer and council lenses only.** Cost: worker prompt
    changes still need experiments.
28. **R28: both replay arms run fresh by default.** Cost: twice the runs of comparing to the stored
    verdict (available with `--old stored`).
29. **R29: flip checks always include an identical-prompt control, and paraphrase with a model checked
    in code, falling back to reordering.** Cost: one extra run per sample for the control and one for
    the paraphrase.
30. **R30: a flip is a 2-point move on a 1 to 5 scale or adoption crossing the middle; for flows,
    a changed winner (and win↔tie as a soft flip).** Cost: smaller moves are not counted.

## 10. Tests

- **Mutators:** per mutator, cases that apply and cases that do not, determinism (same seed, same
  output), and the smallest span changed (`before` occurs in the field, `after` replaces only it).
- **Overlay:** the reviewer prompt for a plant contains `after` and not `before` in the planted field,
  the deliverable JSON too, the evidence text unchanged; `expand` of the planted item serves `after`,
  `expand` of an artifact or another item is byte-identical to a normal reviewer's.
- **Isolation:** after a batch, output tables (findings, finding_evidence, recommendations, personas,
  flows, flow_steps, competitors, symptom hypotheses, item texts, search index) are identical; the
  export has no plant run, Decision or text; the feedback bundle has counts only; recorded bus events
  sent to `/api/events` name no plant run; `GET …/decisions` and the review and decision queues are
  unchanged; knowledge search for the `after` text finds nothing.
- **Verdicts:** scripted fake reviews for each of `caught`, `noticed`, `failed_elsewhere`, `missed`,
  `invalid`; a council of three with one member unavailable (`invalid`), and a merged council verdict.
- **Cost:** the week's run cap, the cost cap from recorded usage, the workspace budget at 90% (no run,
  no user request), on-demand at most 10.
- **Learning:** a missed plant gives one `plant:<mutator>` signal per (mutator, task) however often
  read, no outcome on the original review, the plant Decision's outcome left out of outcome signals;
  the retro runs plants before the lessons engine and its digest has counts only (no plant id and no
  plant text, council round 4).
- **Flags:** each cause creates exactly one flag per (item, cited id, cause key), re-sweeping adds
  nothing; obsolete closing; chain contents; the action per cause; dismiss records the feedback event
  with the actor and the `confirmed` outcome; re-synthesize queues one seeded task of the right type,
  skips the orchestrator, runs the follow-up runner phases, refuses with 409 while research runs; the
  resolutions of R17 for each item type; a stale chain then a replacement gives a second flag with
  Re-synthesize; no flag crosses trees; the brief holds no fact text.
- **Flows:** schema refusals, `stepsHash` unchanged with and without expectations (a pinned hash of
  an existing fixture), a confirm filling missing expectations, `flowFriction` counts, the brief lines
  at both details, the reviewer lines, old records reading "not recorded", the page.
- **Dev checks:** `freeze` picks the settled cases of a seeded store and nothing else; `run` with fake
  reviews reports agreement, fixed and broken correctly; `--append`, `--lesson` and `--replace-base`
  build the expected prompts; the flip maths on scripted reactions and verdicts; paraphrase check
  rejects a lost number; the scripts refuse to spawn without `--real` and never open the live database
  for writing.
- Without the new data (no plants configured to run, no flags, no expectations), every existing test
  passes unchanged, except tests that pin the migration list, tool schemas or config defaults.

## 11. Open questions for the owner

1. **Lessons in plant replays.** You wrote "lessons-off audit run". I ruled that replays carry the
   reviewer's current lessons (R1), because otherwise lessons learned from missed plants can never
   show an effect and the engine would propose reverting them. Keep my ruling, or run lessons-off as
   written (then plant-born rules are judged on real review outcomes only)?
2. **On by default.** Plants cost about 4 reviewer runs a week per business tree (capped at $1),
   including on beta testers' machines. On by default (my ruling), or off until switched on in
   Settings?
