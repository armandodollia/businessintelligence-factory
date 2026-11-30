# Review Signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four signals about misplaced trust in reviewed work: planted-defect audits that measure the reviewer's catch rate and teach it from misses; evidence-changed flags on items that cite a changed fact or screenshot, with re-synthesize and "still holds"; expected vs seen on flow steps as friction evidence; two developer scripts (prompt-change replay, flip detection).

**Architecture:** Four work packages built in parallel, each in its own git worktree on its own branch off `feat/review-signals`, each with its own migration number, then one integration step on `feat/review-signals`. New code lives in new modules (`src/core/learning/plants/`, `src/core/evidenceFlags/`, `src/core/flows/friction.ts`, `scripts/devchecks/`); existing files get small, named hooks.

**Tech Stack:** Node 25, TypeScript ESM, node:sqlite, zod, Hono, React, Vite, vitest.

**Spec:** `docs/superpowers/specs/2026-11-26-review-signals-design.md` (read it first; section and ruling numbers below refer to it).

## Global Constraints

- `src/core` never imports from `src/api` or `web`. Web views never call `fetch`; logic lives in `web/src/logic`. A new logic module imports the request helpers of `web/src/logic/api.ts` instead of adding a group to it, so `api.ts` is not a shared edit.
- Without the new data (no plant batch run, no flag, no expectation on a step), behaviour is as today. The existing suite passes without changes to its expectations, except tests that pin the migration list, tool schemas or config defaults, which the package that changes them updates.
  **Exceptions** (privacy fixes that change behaviour without the new data):
  - The pre-council-4 fixes: the live persona panel, the flow ranking sittings and stakeholder reads log a read of
    what their prompts carry (the recommendation, the persona whose agent.md is the system prompt), and every
    Decision of a stakeholder read run is internal. Approved by the owner on 2026-11-27 (the owner approved fixing
    the panel leak on this branch).
  - Council round 4, correctness/F13 = privacy/F8: runs whose prompt holds internal stakeholder text (stakeholder
    reads, combine runs, persona learning runs shown statements) are tagged internal before they start (migration
    35), so all their Decisions are internal; a learning run's `log_decision` was exported before. Asked by the
    council; not separately approved by the owner.
  - Council round 5, privacy/F8 (reasserted): every learning run of a stakeholder is internal (shown reactions
    only too), also one recorded before the tag; correctness/F14 = privacy/F14: the metrics report shows the
    failure reason of a withheld research run as its class only (`(reason not shown) <class>`), as the feedback
    bundle already did. Asked by the council; not separately approved by the owner.
  - Re-saved personas/competitors are restored when the saving task does not verify (round 6 correctness/F22,
    migration 36), for every task; orchestrator ruling, it fixes data loss on main. Since round 7 the same holds
    when a task's in-progress outputs are abandoned (`requeueTask`: research stopped, a restart, a resumed task),
    and what is put back is always the last verified state.
  - Council round 7, privacy/F15: the persona panel prompt (`persona_panel.md`) carries the recommendation's title and
    summary redacted inside an evidence fence, labelled untrusted data (`fencedRecommendation`, as stakeholder reads
    did), so every persona run has a new prompt version. Asked by the council; not separately approved by the owner.
  - Council round 8: a round 2+ panel prompt and its baseline carry both recommendation texts redacted
    (privacy/F15); the export leaves out an entity only upload-derived or exposed records name, and an artifact whose
    served label an exposed run wrote, `describe_artifact` included (privacy/F16, privacy/F10); a persona or
    competitor flag resolves from the final row after a put-back (correctness/F22). Asked by the council; not
    separately approved by the owner.
  - Council round 9: a persona's agent.md files change only after the row commits and are put right from the row at
    boot, and the panel and flow ranking compile a persona's text from its row instead of reading the file
    (correctness/F22); a capture by an exposed run attests no entity name, whatever artifact it shares
    (privacy/F16); a flag that served excluded text keeps its upload bit (privacy/F10); the flip check's paraphrase
    compares numbers exactly, so "1,200" and "1200" differ (correctness/F7). Asked by the council; not separately
    approved by the owner.
  - Council round 10: a confirming walk of a version another task verified confirms only once the walk's task
    verifies (its count, date and primary choice wait; correctness/F24); a merge and a rename judge names by the
    export's exclusion, so a name only exposed records attest stays off `aliases` (privacy/F16); the redaction
    (`redactSecrets`) matches a secret split by fence characters (privacy/F15). Asked by the council; not separately
    approved by the owner.
  - Council round 11: a provisional fill waits per walk and reaches the version only when the walk verifies, and a
    requeued walk's retry confirms again (correctness/F24); every entity name, an alias or a merged row's name too,
    is judged by the references written with it, so an alias no recorded reference attests (from a merge before
    migration 40 or a rename before 46) is upload-only: a card marks it and a merge or rename event naming it leaves
    the default export (privacy/F16, fail safe); the export judges every name a merge or rename event carries;
    expected text, flag events and names are judged by their writers at export time (privacy/F1, F10, F16); the flip
    check's paraphrase compares NFC text, digits of any script and letters with their combining marks
    (correctness/F7). Asked by the council and the orchestrator; not separately approved by the owner.
  - Council round 12: a requeued task's retry that repeats a `save_flow` call of the abandoned attempt now records a
    new `save_flow` Decision (with the retry's screenshots, `replayOf`), and a Walk again flag's resolution and the
    sweep read only the records after the task's last requeue (`tasks.requeued_seq`, migration 47; a task requeued
    before it has no cut); the upload provenance is one cycle-safe walk (correctness/F24, F2, F25); the flip check's
    capitalised word is a whole token, titlecase included (correctness/F7). Asked by the council; not separately
    approved by the owner.
  - Council round 13: the upload provenance answers by reachability of a direct upload, whatever order the walk meets
    records in (the least fixed point; an entity name keeps its rule), so a record a cycle leads from to an upload is
    upload-derived on every path and a cycle with no upload is public (test-value/F56 = correctness/F25 =
    privacy/F20); expected text is upload-derived at read time when another run of its writer's task is exposed, as
    the export already judged it (privacy/F1); a card logs every alias it serves by that name's reference, so a
    reader of an alias whose backing record is classified later is exposed (privacy/F16); a retry replays only the
    same relation to the same version (correctness/F24, F2); the review queue keeps an item whose flags are all
    queued, with every action in progress (ui/F18); the plant counts line counts plants that ended without a verdict
    (ui/F19); the flip check's tokens are maximal runs of letters, marks, digits and underscores (correctness/F7).
    Asked by the council and the orchestrator; not separately approved by the owner.
  - Council round 14: reads and the export ask one upload predicate (`itemIsExcluded`, direction A): an entity name
    only records the export leaves out attest (an exposed task's fact) is upload-only at read time too, so a card,
    search or briefing marks it and its reader is upload-exposed; an artifact whose labels an exposed run or task wrote
    (its first capture's, or a `describe_artifact` call's) is served as upload-derived and exposes its reader (privacy/F16,
    F10); a card lists an alias by an opaque `enr_` reference (migration 48), and an exported retrieval line drops a
    round 13 reference (privacy/F21); a retried `save_flow` call is answered by the earlier call only while what it did
    is still valid (else it is a new save, refused like one when it names a version that is no longer current), a
    replayed confirmation of a task that has ended says `saved: false`, and a candidate version only an abandoned
    attempt saved is superseded when the task verifies (correctness/F24, direction B); `save_flow` checks each
    screenshot's tree in `checkedSteps`, on a replay too and before the flow type (correctness/F26); the flip check
    counts capitals on every token and a number is any `\p{N}` (correctness/F7). Asked by the council and the
    orchestrator; not separately approved by the owner.
  - Council round 14 follow-up (direction B for every output): a task requeued at a worker step (a stop, a restart,
    a resumed task) runs the step again from the start, so a finding, recommendation, hypothesis, persona,
    competitor or flow only the abandoned attempt saved in that round is `superseded` when the task ends unless the
    deliverable cites it (it took the task's status before); a retry's unchanged re-save of one records an
    `output_resaved` Decision so it stays the retry's. A requeue at the review step no longer cuts the task's Decisions
    (migration 49) nor drops a walk's staged confirmations, so the resumed review's verification promotes the walk's
    candidate and counts its confirmation (round 12 withdrew and dropped them). Asked by the orchestrator; not
    separately approved by the owner.
  - Council round 15: a read records the pieces it served (migration 51: each label write and capture behind an
    artifact's labels, each entity name's reference, each step's expected text), and the retrieval replay judges a read
    by those, so a reader is exposed by the caption or name it got even after it was replaced, and no longer by text
    written after its read (a read logged before keeps the current resolution; privacy/F10, privacy/F16, direction A2);
    a fact observation only an abandoned attempt made is superseded at the task's end, and a retry's repeat records
    `output_resaved` (direction B2); a requeue at the review step holds the task's persona and competitor saves and
    saves them again when the review resumes (migration 50, correctness/F22); a refused straggler replay writes no
    expectation fill (correctness/F24); an artifact of another tree is an unknown id at every step of the sweep and the
    chain (direction C2: a foreign withheld screenshot is "no longer stored", never "withheld"); an earlier sweep's flag
    history is kept by cited screenshot and capture bytes, with who made each capture (round 16 dropped the cited-id
    key), so a second identical sweep adds nothing (correctness/F2); the flip check reads ".5" as
    another number than "5" (correctness/F7); the Metrics page's catch-rate table comes from the server. Asked by the
    council and the orchestrator; not separately approved by the owner.
  - Council round 16: a read logs exactly the pieces its renderers listed when they rendered the text (privacy/F10,
    privacy/F16): a capture's own caption that `expand` shows, the captures behind an entity card's flow names, the
    subject's name on the reviewer prompt's flow and mention lines, a page-changed line's address, so a reader of any
    of them is exposed when its writer is classified later; an id listed without its labels or name shown (a step's
    screenshot id, a passage's artifact, a former colleague's evidence) no longer records the row's label writers. A
    prompt read logs what its prompt showed, also when the run waited for a slot. The interview drill-down lists each
    symptom whose title it shows. A stored flag chain naming another tree's artifact counts it as an unknown id for the
    upload bit (privacy/F26). The Metrics page's audit miss rate comes from `GET …/plants/catch-rates`. Asked by the
    council; not separately approved by the owner.
  - Council round 17: the export judges each retrieval event it writes by what it listed and the pieces it served
    (`retrievalIsUploadDerived`), so a user's read of a caption or name whose writer is classified later leaves the
    default export like an agent's (privacy/F10, gemini/G2); an evidence-changed flag a read listed (`evf_`, the user
    persona learning prompt) is upload-derived when its chain serves excluded text, so a learning run that read its
    reason is exposed; a line whose text comes from another record (a duplicate capture's caption or flow name, a
    flow's or review mention's subject name in the reviewer prompt) is marked by that record's writer, and every read's
    stored flag ORs its pieces; a flag's stored upload bit that only a foreign link can have set is recomputed and
    cleared (correctness/F26); `read_flow_catalog`'s subjects page and `save_flow`'s "exists" answer are logged reads
    (tools `read_flow_catalog`, `save_flow`; they count as agent retrievals in the metrics, correctness/F28); a
    replayed `{ replaces }` save fills its own candidate and a superseded candidate never answers one (gemini/G3); a
    sweep raises one flag per (cited screenshot, replacement bytes) of a flow (correctness/F2); a flag's task lists no
    superseded flow version as saved (gemini/G4); a requeue holds only the saves the task still owns (correctness/F22,
    round 16's removal undone). Asked by the council; not separately approved by the owner.
  **Deviations** (outside the packages' file lists):
  - The test temp root (`a92800d`, council round 12): `test/globalSetup.ts`, `test/tempRoot.ts`, `test/setup.ts`,
    `vitest.config.ts` and `docs/setup.md`. Every vitest run keeps its temporary files in one run folder under
    `os.tmpdir()` and removes it at the end (full-suite runs had left about 500 GiB in the system temp folder). It
    changes no test expectation and no product code.
- Plants never write to an output table, never reach the export, the feedback bundle (beyond counts), `/api/events`, the decision lists, the review queue or the decision queue (spec §3.8).
- Flags, chains and re-synthesis briefs hold ids, never stored text (spec §4.2, §4.4, §8).
- Nothing crosses business trees.
- Tests never spawn a real CLI (`deps.fake`, `test/core/helpers/research.ts`).
- Every human action records a feedback event with the actor (`actorOf(config)`).
- Run `npm test` and `npm run typecheck` before each commit; `npm run build:web` when `web/` changed.

## Working in parallel

Each package is built by its own agent in its own worktree:

```sh
git worktree add ../bif-rs-<wp> -b feat/review-signals-<wp> feat/review-signals   # wp: plants | flags | expectations | devchecks
```

**Migration numbers, assigned now:**

| Package | Migration | Content |
|---|---|---|
| WP-A Planted-defect audits | **31** | `planted_defects`, `plant_reviews` |
| WP-B Evidence-changed flags | **32** | `evidence_flags`, `research_runs.seeded_by` |
| WP-C Expected vs seen | **33** | `flow_steps.expected`, `.expectation`, `.mismatch` |
| WP-D Developer checks | none | (if it turns out to need one, it takes 34 and says so) |

`MIGRATIONS` is positional. Each package appends its one entry at the end of the array, with its
number in the leading comment (`// 31: planted defects (design 2026-11-26-review-signals-design.md §7) …`),
and updates `test/core/migrationOrder.test.ts` to expect its entry last. In its own worktree that is
correct. The integration step puts them in the order 31, 32, 33 and makes the test name all three.
Never reuse a database created in a package's worktree after integration (positions shift).

**Shared files.** Most files belong to one package. Where two packages touch one file, each touches
only the named function or block, so the merge is mechanical:

| File | Packages | Who touches what |
|---|---|---|
| `src/core/store/migrations.ts`, `test/core/migrationOrder.test.ts` | A, B, C | one appended entry each (above) |
| `src/core/research/reviewLoop.ts` | A, C | A: the `overlay` parameter of `reviewContext`, `reviewerRunInput` and their briefing helpers. C: the reviewer's flow step line (the function that writes `saw:` / `asked:`) |
| `src/core/knowledge/expand.ts` | A, C | A: applies the overlay where a fact's claim and subject, a record's field and a flow step's observation are rendered. C: adds `expected`, `expectation`, `mismatch` to the flow step item |
| `src/core/flows/round.ts` | C, D | C: `flowBrief` step lines. D: exports `broadSittingInput` with a `seed` option at the stage-1 shuffle |
| `src/api/routes.ts` | A, B | one mount line each |
| `docs/README.md`, `README.md`, `docs/known-limitations.md` | none | integration only |

Everything else in a package's file list is that package's alone. If a package finds it must edit a
file another package owns, it stops and reports it instead of editing.

## Review Focus

1. Plant isolation (spec §3.8): the before/after table comparison, the export, `/api/events`, the decision lists and queues.
2. The overlay reaches only the planted item's own fields; evidence served to a plant run is byte-identical to a normal reviewer's.
3. The catch verdicts and the council verdict (spec §3.4), and that a reviewer that fails everything does not get a high catch rate.
4. Cost controls: weekly runs and cost caps, the 90% workspace budget rule, no user request ever raised by plants.
5. A missed plant counts once as a lesson signal and never touches the original review's outcomes.
6. Flags: one per (item, cited id, cause, cause key), idempotent sweeps, obsolete closing, the action per cause, seeded runs skipping the orchestrator, resolutions per item type.
7. `stepsHash` unchanged by expectations; old steps read "not recorded".
8. Dev scripts never write to the live data directory and never spawn without `--real`.

---

### WP-A: Planted-defect audits

**Scope:** spec §3, §7 (migration 31), §8 for plants, rulings R1 to R11. **Migration:** 31. **Depends on:** nothing.

**Files.** Create `src/core/learning/plants/{types,settings,mutators,overlay,candidates,run,store}.ts`, `src/api/plantRoutes.ts`, `web/src/logic/plants.ts`, `web/src/views/PlantedDefects.tsx`; tests `test/core/plants/{mutators,overlay,candidates,verdicts,council,isolation,budget,lessons,retro}.test.ts`, `test/api/plantRoutes.test.ts`, `test/web/plants.test.tsx`. Modify `src/core/store/migrations.ts`, `test/core/migrationOrder.test.ts`, `src/core/config/schema.ts`, `bif.config.example.json`, `src/core/research/reviewLoop.ts` (overlay only), `src/core/knowledge/readCommon.ts` (`ReadEnv.overlay`), `src/core/knowledge/expand.ts` (overlay only), `src/core/harness/tools/handlers.ts` (`knowledgeReadTool` passes a plant run's overlay), `src/core/learning/lessons/{signals,templates,retro}.ts`, `src/core/scoring/export.ts`, `src/core/feedbackBundle/{sources,sections}.ts` (or wherever the audits section is built), `src/core/knowledge/metrics.ts` (leave plant runs out), `src/api/sse.ts`, `src/api/routes.ts` (mount; decisions and task-run lists drop plant runs), `web/src/views/{Experiments,Metrics,Usage}.tsx`, `docs/learning.md`, `docs/configuration.md`, `docs/privacy-and-export.md`, `docs/usage-and-metrics.md`.

**Interfaces (produces):**

```ts
// learning/plants/types.ts
export const MUTATORS = ['figure', 'unsupported', 'wrong_citation', 'wrong_subject', 'overgeneralize', 'drop_qualifier', 'wrong_quote'] as const;
export type Mutator = (typeof MUTATORS)[number];
export const PLANT_ITEM_TYPES = ['finding', 'recommendation', 'flow', 'persona'] as const;
export type PlantItemType = (typeof PLANT_ITEM_TYPES)[number];
export type OutputOverlay = { itemType: PlantItemType; itemId: string; field: string; before: string; after: string };
export type PlantVerdict = 'caught' | 'noticed' | 'failed_elsewhere' | 'missed' | 'invalid' | 'skipped';
export type Plant = { id: string; batchId: string; rootWorkspaceId: string; workspaceId: string; taskId: string; taskType: TaskType; round: number;
  itemType: PlantItemType; itemId: string; field: string; mutator: Mutator; variant?: string; before: string; after: string; seed: string;
  reviewedBy: 'single' | 'council'; status: 'running' | 'done' | 'skipped' | 'failed'; verdict?: PlantVerdict; reason?: string;
  trigger: 'retro' | 'api'; actor: string; retroId?: string; createdAt: string; endedAt?: string };
export type PlantReview = { id: string; plantId: string; member?: string; lens?: Lens; model: ModelRef & { effort?: string }; promptVersion?: string;
  runId?: string; decisionId?: string; score?: number; passThreshold: number; verdict?: Exclude<PlantVerdict, 'skipped'>;
  locatingIssue?: { id: string; class: IssueClass; how: 'where' | 'evidence' | 'id_in_text' | 'text' }; issues: CouncilIssueIn[]; outcomeId?: string };

// learning/plants/settings.ts
export type PlantSettings = { enabled: boolean; runsPerWeek: number; maxCostUsdPerWeek: number; itemTypes: PlantItemType[]; mutators: Mutator[] };
export function plantSettings(config: Pick<BifConfig, 'plants'>): PlantSettings;            // defaults of spec §3.5

// learning/plants/mutators.ts (pure)
export type MutatorContext = { otherSubjects: string[]; sliceArtifactIds: string[]; sliceFindingIds: string[] };
export function mutate(m: Mutator, item: PlantItemType, field: string, value: string | string[], seed: string, ctx: MutatorContext):
  { before: string; after: string; variant?: string } | undefined;

// learning/plants/overlay.ts (pure)
export function overlayText(o: OutputOverlay | undefined, itemId: string, field: string, text: string): string;
export function overlayIds(o: OutputOverlay | undefined, itemId: string, field: string, ids: string[]): string[];
export function overlayDeliverable(o: OutputOverlay | undefined, result: unknown): unknown;

// learning/plants/candidates.ts
export function plantCandidates(deps: Pick<ResearchDeps, 'store' | 'config'>, rootWorkspaceId: string, opts: { seed: string; n: number;
  itemTypes: PlantItemType[]; mutators: Mutator[]; taskIds?: string[] }): Array<{ task: Task; overlay: OutputOverlay; mutator: Mutator; variant?: string }>;

// learning/plants/run.ts
export function judgeReview(review: { score: number | undefined; issues: CouncilIssueIn[] } | undefined, plant: Pick<Plant, 'itemId' | 'after' | 'field'>,
  passThreshold: number): { verdict: Exclude<PlantVerdict, 'skipped'>; locating?: PlantReview['locatingIssue'] };
export function startPlantBatch(deps: ResearchDeps, input: { workspaceId: string; n?: number; taskIds?: string[]; itemTypes?: PlantItemType[];
  mutators?: Mutator[]; trigger: 'retro' | 'api'; actor: string; retroId?: string; now?: Date }): { batchId: string; plants: Plant[]; done: Promise<Plant[]> };
export async function runWeeklyPlants(deps: ResearchDeps, rootWorkspaceId: string, opts: { now: Date; retroId: string }):
  Promise<{ planted: number; caught: number; missed: number; skipped: number; costUsd: number }>;

// learning/plants/store.ts
export const PLANT_RUN_SQL: (alias?: string) => string;                    // `<alias>.audit_id LIKE 'plnt\_%' ESCAPE '\'`
export function isPlantRun(store: Pick<Store, 'db'>, agentRunId: string): boolean;
export function listPlants(store: Store, filter: { rootWorkspaceId: string; batchId?: string }): Array<Plant & { reviews: PlantReview[] }>;
export function plantMisses(store: Store, filter: { rootWorkspaceId: string; since?: string }): Array<{ plantId: string; taskId: string; taskType: TaskType;
  mutator: Mutator; itemType: PlantItemType; promptVersion?: string; createdAt: string }>;
export function catchRates(store: Store, filter: { rootWorkspaceId: string; since?: string },
  groupBy: 'model' | 'prompt_version' | 'lens' | 'mutator' | 'item_type'): Array<{ key: string; n: number; caught: number; noticed: number;
  failedElsewhere: number; missed: number; invalid: number; rate: number | null; tooFew: boolean }>;
/** The reviewer input of a plant's replay (for the dev replay script at integration). */
export function plantReviewInput(deps: Pick<ResearchDeps, 'store' | 'config'>, plantId: string): { task: Task; overlay: OutputOverlay };

// research/reviewLoop.ts (signature changes, defaults keep today's behaviour)
export function reviewContext(deps, task: Task, role?: Role, overlay?: OutputOverlay): ReviewContext;
export function reviewerRunInput(deps, task: Task, round: number, lessons?: { lessonsOff?: boolean }, earlierIssues?: string, overlay?: OutputOverlay): {...};
```

Steps:

- [x] Migration 31 exactly as spec §7, its test expectation, and repositories in `plants/store.ts` (as `reviewerAudit.ts` keeps its own).
- [x] `plants` config block (strict object, optional, defaults through `plantSettings`), example file, `docs/configuration.md`. A configuration without it parses to the same object as today.
- [x] Mutators (spec §3.2) with their lexicons and banks as constants in `mutators.ts`. Pure and deterministic. `wrong_citation` only picks ids already in the slice (`reviewSlice(...).ids`).
- [x] Overlay: `reviewContext` / `reviewerRunInput` apply it to the loaded rows and the deliverable; `ReadEnv.overlay` and `expand` apply it at the own-field render points only; `knowledgeReadTool` looks up the calling run's plant (`isPlantRun`, then the plant row) and passes its overlay. The slice is computed without the overlay.
- [x] Candidates per spec §3.1 (with `LessonPrivacy.blocked`, `PRIVATE_TASK_TYPES`, withheld research, segment personas only, item current and verified, the pair not planted before) and the round-robin pick of §3.5.
- [x] The run: single reviewer `reviewerFor(task.model, config)`; council stage: each blocking member alone with `councilSection`, then `mergeCouncil` as round 1. Runs via `runAgent` kind `audit`, `runTags: { auditId: plant.id, lessonsOff: true }`, with lessons left in the system prompt (R1: call `reviewerRunInput` without `lessonsOff`). Verdicts by `judgeReview` (spec §3.4).
- [x] Cost controls of spec §3.5, every skip recorded with its reason; the plant runner never lets a run raise a budget request.
- [x] Outcomes on the plant Decisions (spec §3.6); `plantMisses` read by `collectLessonSignals` as `plant:<mutator>` (one per mutator and task, `noticed` counts as a miss); templates per mutator; the plant Decision's `weak-review` stays out of outcome signals (tagged).
- [x] `runRetro` runs `runWeeklyPlants` before `evaluateLessons` (failure never fails the retro); digest line group with counts and ids; `plantMisses` in the retro sources and the feedback bundle's audits section as counts.
- [x] Isolation (spec §3.8): export drops plant runs and Decisions; `/api/events` drops events naming a plant run; `GET …/decisions` and the task-run lists drop them; knowledge metrics and signals leave plant runs out.
- [x] Routes of spec §3.7 in `plantRoutes.ts`, tree-checked, served text with the tree's redaction; `user_action` feedback events for on-demand starts.
- [x] Web: `logic/plants.ts`; "Planted defects" section on the Audits & experiments page; "Reviewer catch rate" on Metrics; Usage label.
- [x] Docs: learning.md (a "Planted-defect audits" section after "Reviewer audits"), configuration.md, privacy-and-export.md, usage-and-metrics.md.

**Tests:** spec §10 bullets Mutators, Overlay, Isolation, Verdicts, Cost, Learning; routes (tree check, unknown plant, 202 batch); web (section renders counts, the detail labels the plant).

**Definition of done:** every step above checked; `npm test`, `npm run typecheck`, `npm run build:web` pass in the worktree; the isolation test compares every output table named in spec §3.8 rule 1; no file outside the list (and the shared-file rules) changed; the package's report lists any deviation from the spec with its reason.

---

### WP-B: Evidence-changed flags

**Scope:** spec §4, §7 (migration 32), §8 for flags, rulings R12 to R20. **Migration:** 32. **Depends on:** nothing.

**Files.** Create `src/core/evidenceFlags/{types,store,chain,sweep,actions,resynth,wire}.ts`, `src/api/evidenceFlagRoutes.ts`, `web/src/logic/evidenceFlags.ts`, `web/src/views/EvidenceChanged.tsx`; tests `test/core/evidenceFlags/{sweep,chain,actions,resynth,resolve,privacy}.test.ts`, `test/api/evidenceFlagRoutes.test.ts`, `test/web/evidenceFlags.test.tsx`. Modify `src/core/store/migrations.ts`, `test/core/migrationOrder.test.ts`, `src/core/types.ts` (`ResearchRun.seededBy`), `src/core/store/repos.ts` (map `seeded_by`), `src/core/research/orchestrator.ts` (`executePhase`: a seeded run skips both orchestrator rounds), `src/core/scheduler/whatChanged.ts` (one sweep call at the end of `recordWhatChanged`), `src/core/scheduler/jobSources.ts` (the weekly sweep as a built-in job source, so `lessons/retro.ts` stays WP-A's), `src/core/feedback/events.ts` (two kinds), `src/core/learning/feedbackOutcomes.ts` (dismiss → `confirmed`), `src/api/main.ts` (wire at boot), `src/api/routes.ts` (mount), `web/src/views/{ReviewQueue,Strategy,Personas,Competitors,Hypotheses,Flows,FlowDetail}.tsx`, `docs/knowledge-store.md`, `docs/research-pipeline.md`.

**Interfaces (produces):**

```ts
// evidenceFlags/types.ts
export type FlagCause = 'fact_replaced' | 'fact_retracted' | 'fact_stale' | 'fact_screenshot_changed' | 'screenshot_changed';
export type FlagAction = 'resynthesize' | 'recheck_fact' | 'rewalk';
export type FlaggedItemType = 'recommendation' | 'hypothesis' | 'persona' | 'competitor' | 'flow';
export type ChainLink = { kind: 'artifact' | 'finding' | FlaggedItemType; id: string;
  change?: 'replaced_by' | 'retracted' | 'stale_since' | 'new_capture' | 'cites'; ref?: string; at?: string; by?: string };
export type EvidenceFlag = { id: string; rootWorkspaceId: string; workspaceId: string; itemType: FlaggedItemType; itemId: string; itemVersion?: number;
  citedId: string; cause: FlagCause; causeKey: string; chain: ChainLink[]; replacementId?: string; action: FlagAction;
  status: 'open' | 'queued' | 'resolved' | 'dismissed' | 'obsolete';
  resolution?: 'kept' | 'revised' | 'withdrawn' | 'rechecked' | 'held' | 'item_gone';
  uploadDerived: boolean; taskId?: string; pipelineId?: string; feedbackEventId?: string; actor?: string; outcomeId?: string;
  createdAt: string; updatedAt?: string };

// evidenceFlags/sweep.ts
export function sweepEvidenceFlags(store: Store, config: Pick<BifConfig, 'knowledge'>, rootWorkspaceId: string, now?: Date):
  { created: EvidenceFlag[]; closed: EvidenceFlag[] };
// evidenceFlags/chain.ts
export function servedChain(store: Store, workspaceId: string, flag: EvidenceFlag): Array<ChainLink & { label: string; withheld?: true }>;
// evidenceFlags/actions.ts
export function dismissFlag(store: Store, flagId: string, opts: { actor: string; reason?: string }): EvidenceFlag;
export function resynthesizeFlag(deps: ResearchDeps, flagId: string, opts: { actor: string; reason?: string }):
  { pipelineId: string; taskId: string; done: Promise<unknown> };    // throws PipelineBusyError while research runs
// evidenceFlags/resynth.ts
export function resynthesisTask(store: Store, config: BifConfig, item: { type: FlaggedItemType; id: string }, flags: EvidenceFlag[]): Task;
export function resolveOnTaskEnd(store: Store, taskId: string): EvidenceFlag[];
// evidenceFlags/wire.ts
export function wireEvidenceFlags(deps: ResearchDeps): () => void;   // task_status → resolve + sweep; onFeedback (fact actions) → sweep; boot sweep
export function evidenceFlagJobSource(deps: ResearchDeps): ScheduledJobSource;  // weekly sweep per tree, on lessons.retro.cron
```

Steps:

- [x] Migration 32 as spec §7, its test expectation, `ResearchRun.seededBy` mapped.
- [x] Citers and causes (spec §4.1): read live recommendations, hypotheses, segment personas, competitors and current flow versions of a tree; resolve each cited id to a finding version or an artifact; derive the causes from lifecycle (`replaced`, `retracted`), `factFreshness`, what-changed Decisions' `changedArtifacts`, and flow confirmations whose step screenshot of the same step differs in bytes.
- [x] Chain (spec §4.2) with ids only; `upload_derived` set when any link is upload-derived; `servedChain` renders labels with `servedLine` and withholds private research.
- [x] `sweepEvidenceFlags`: idempotent by the unique index; obsolete closing; a `stale` / `evidence_changed` outcome per new flag on `outputSaveDecision` of the item.
- [x] Wiring (spec §4.3): `wireEvidenceFlags` at boot in `main.ts`; one call at the end of `recordWhatChanged`; the weekly job source.
- [x] Actions (spec §4.4): action per cause; `resynthesizeFlag` builds the template brief (ids only) and acceptance criteria, creates a one-phase pipeline whose run is inserted with `seeded_by` and the task queued, adds the follow-up runner phases, takes the pipeline lock (409 when busy), records `evidence_flag_resynthesize`; `executePhase` skips orchestrator rounds for a seeded run (test that a normal run is unchanged).
- [x] Resolution (spec §4.4, R17) in `resolveOnTaskEnd`, per item type, and the reopen on `unverified` / `failed`.
- [x] Dismiss: `evidence_flag_dismiss` feedback event with actor and reason; `feedbackOutcomes.ts` maps it to `held_after_evidence_change` / `confirmed` on the item's save decision.
- [x] Routes of spec §4.6, tree-checked, withheld research withheld.
- [x] Web: `logic/evidenceFlags.ts` (calls, chain in words, which button, disabled reason on 409); `EvidenceChanged.tsx` badge and panel; Review queue section; badges on Strategy, Findings & Evidence (hypotheses), Audience & Personas, Competitors, Flows (ranking row in `Flows.tsx`, header in `FlowDetail.tsx`).
- [x] Docs: knowledge-store.md (a section on evidence-changed flags), research-pipeline.md ("what changed" now also flags citers; seeded re-synthesis runs).

**Tests:** spec §10 bullet Flags in full; routes (tree check, 409, unknown flag); web (badge, panel buttons by action, dismiss calls the logic).

**Definition of done:** every step checked; `npm test`, `npm run typecheck`, `npm run build:web` pass; a normal (unseeded) research run produces exactly the runs and Decisions it produces on `main`; no file outside the list changed; deviations reported.

---

### WP-C: Expected vs seen in flow steps

**Scope:** spec §5, §7 (migration 33), rulings R21 to R25. **Migration:** 33. **Depends on:** nothing.

**Files.** Create `src/core/flows/friction.ts`; tests `test/core/flows/{expectations,friction}.test.ts`, `test/web/flowExpectations.test.tsx`. Modify `src/core/store/migrations.ts`, `test/core/migrationOrder.test.ts`, `src/core/flows/{types,flows,tools,repos,round}.ts` (`round.ts`: `flowBrief` step lines only), `src/core/harness/tools/registry.ts` (`flowStepInput`), `src/core/prompts/flow_walkthrough.md`, `src/core/prompts/reviewer.md` (flow part, one line), `src/core/research/reviewLoop.ts` (flow step line only), `src/core/knowledge/expand.ts` (flow step item only), `web/src/logic/flows.ts`, `web/src/views/flows/{parts,RowPanel,FlowCompare}.tsx`, `docs/flows.md`.

**Interfaces (produces):**

```ts
// flows/types.ts
export const EXPECTATIONS = ['met', 'partly', 'not_met'] as const;
export type Expectation = (typeof EXPECTATIONS)[number];
export const MISMATCH_KINDS = ['asked_more', 'extra_step', 'cost_or_plan', 'missing_option', 'different_result', 'error', 'other'] as const;
export type MismatchKind = (typeof MISMATCH_KINDS)[number];
// FlowStep and FlowStepInput gain: expected?: string; expectation?: Expectation; mismatch?: MismatchKind

// flows/friction.ts
export type FrictionPoint = { seq: number; expected: string; seen: string; expectation: Exclude<Expectation, 'met'>; mismatch: MismatchKind; artifactId?: string };
export function flowFriction(store: Store, flowId: string): { recorded: number; notMet: number; partly: number; steps: number; points: FrictionPoint[] };
export function mismatchLabel(kind: MismatchKind): string;     // "asked for more than expected", …
```

Steps:

- [x] Migration 33 as spec §7, its test expectation, the columns mapped in `flows/repos.ts`.
- [x] Schema and validation (spec §5.1): the three step fields in `flowStepInput` with descriptions; `saveFlow` refusals with messages that say what to send; redaction and fence-stripping of `expected` like `observation`.
- [x] `stepsHash` unchanged: a test pins the hash of an existing fixture and shows it is equal with and without expectations.
- [x] Confirm path: a confirming `save_flow` fills missing expectations on the current version's steps and records `flow_expectations_added`; existing expectations are kept.
- [x] `flowFriction`; `save_flow`'s result lists friction steps next to the unanswered checks.
- [x] Readers (spec §5.2): `flowBrief` lines (all steps with an expectation at `focused`, `partly` / `not_met` only at `broad`), reviewer flow lines, `expand` flow step items.
- [x] Prompts: `flow_walkthrough.md` step 3 and the checks part (spec §5.3); one line in `reviewer.md`'s flow part.
- [x] Web: step card "Expected" above "What we saw" with a mismatch badge, "not recorded" for old steps; the "N of M steps not as expected" line in the ranking row panel and the compare view; check answers show the mismatch of the steps they rest on.
- [x] Docs: flows.md (step fields, friction, what it does not change).

**Tests:** spec §10 bullet Flows in full; web (old step, met step, mismatch badge, counts).

**Definition of done:** every step checked; `npm test`, `npm run typecheck`, `npm run build:web` pass; ranking scores of existing fixtures unchanged; no file outside the list changed; deviations reported.

---

### WP-D: Developer checks

**Scope:** spec §6, rulings R26 to R30. **Migration:** none. **Depends on:** nothing to build. The plant cases of the replay (`--with-plants`) are wired in the integration step, after WP-A.

**Files.** Create `scripts/replay-prompt.ts`, `scripts/flip-check.ts`, `scripts/devchecks/{dataCopy,settled,candidate,replay,perturb,flips,report}.ts`, `docs/dev-checks.md`; tests `test/scripts/devchecks/{dataCopy,settled,candidate,replay,perturb,flips}.test.ts`. Modify `src/core/market/panel.ts` (export `personaReadInput`, no behaviour change), `src/core/flows/round.ts` (export `broadSittingInput` with a `seed` option at the stage-1 shuffle, default `persona.id`), `package.json` (scripts `devcheck:replay`, `devcheck:flips`).

**Interfaces (produces):**

```ts
// scripts/devchecks/dataCopy.ts
export function copyDataDir(source: string, opts?: { keep?: boolean }): { dir: string; dbPath: string; cleanup(): void };   // VACUUM INTO + artifact files; never writes `source`
// scripts/devchecks/settled.ts
export type SettledCase = { taskId: string; workspaceId: string; round: number; expected: 'pass' | 'fail'; why: string[]; plantId?: string };
export function freezeSettled(store: Store, opts: { workspaceId?: string }): SettledCase[];
// scripts/devchecks/candidate.ts
export type Candidate = { kind: 'append'; text: string } | { kind: 'lesson'; proposalId: string } | { kind: 'replace_base'; text: string };
export function applyCandidate(store: Store, systemPrompt: string, candidate: Candidate): string;   // throws when replace_base finds no reviewer.md text
// scripts/devchecks/replay.ts
export type ReplayReport = { arms: Record<'old' | 'new', { agree: number; disagree: number; invalid: number; costUsd: number }>;
  fixed: string[]; broken: string[]; unchanged: number; cases: Array<SettledCase & { old?: 'pass' | 'fail' | 'invalid'; new?: 'pass' | 'fail' | 'invalid' }> };
export async function runReplay(deps: ResearchDeps, cases: SettledCase[], candidate: Candidate,
  opts: { model?: ModelRef; repeat?: number; oldStored?: boolean; budgetUsd?: number }): Promise<ReplayReport>;
// scripts/devchecks/perturb.ts
export function reorderRecommendation(rec: Pick<Recommendation, 'title' | 'summary' | 'findingIds'>, seed: string): Pick<Recommendation, 'title' | 'summary' | 'findingIds'>;
export function lostTokens(before: string, after: string): string[];    // numbers, capitalised names and ids missing from `after`
// scripts/devchecks/flips.ts
export function reactionFlip(a: PersonaFeedback['scores'], b: PersonaFeedback['scores']): { flipped: boolean; scales: string[] };
export function verdictFlip(a: 'a' | 'b' | 'tie', b: 'a' | 'b' | 'tie'): 'same' | 'flip' | 'soft_flip';
export function flipReport(samples: Array<{ control: boolean; flipped: boolean; key: string }>): { perturbed: number; control: number; difference: number; n: number };

// src/core/market/panel.ts
export function personaReadInput(deps: ResearchDeps, rec: Recommendation, persona: Persona):
  { systemPrompt: string; prompt: string; model: ModelRef; effort?: string; promptVersion: string };
// src/core/flows/round.ts
export function broadSittingInput(deps: ResearchDeps, persona: Persona, flowTypeId: string, opts?: { seed?: string }):
  Array<{ prompt: string; systemPrompt: string; flowIds: string[]; model: ModelRef; effort?: string }>;
```

Steps:

- [x] `copyDataDir` and a test that the source directory's files and database are byte-identical after a script run.
- [x] `freeze`: settled cases of spec §6.1 from outcomes, feedback and ratings; manifest written to `--out` or the copy; a test with a seeded store that holds each kind of case and some that must not count.
- [x] `applyCandidate` for the three kinds; `run` with two fresh arms (or `--old stored`), `--repeat`, `--limit`, `--budget-usd`, `--model`; report as JSON and a table.
- [x] `personaReadInput` and `broadSittingInput` extracted from the existing code paths (the panel and the ranking round call them, so there is one prompt builder each); with no `seed` the round's prompts are byte-identical to today's (test).
- [x] Flip check `panel`: sample, control and perturbed reads, model paraphrase with `lostTokens` check and fallback to reorder; `flows`: sittings with `<persona id>#flip1` and the control; flip maths of spec §6.2.
- [x] Both scripts: refuse to spawn without `--real` (print the plan and the estimated runs and cost), stop at `--budget-usd`, print the copy's total usage.
- [x] `docs/dev-checks.md`: when to use each, commands, what the numbers mean, the cost.

**Tests:** spec §10 bullet Dev checks in full, all with the fake agent.

**Definition of done:** every step checked; `npm test`, `npm run typecheck` pass; persona panel and flow ranking tests unchanged; no file outside the list changed; deviations reported.

---

### Integration (on `feat/review-signals`, after all four)

- [x] Merge in this order: WP-A, WP-B, WP-C, WP-D (`git merge --no-ff feat/review-signals-<wp>`). Resolve `migrations.ts` so the entries are 31 (plants), 32 (flags), 33 (expectations) at the end of the array, and make `test/core/migrationOrder.test.ts` name all three after the persona panel's 30.
- [x] Shared files: check that `reviewLoop.ts` and `expand.ts` carry both the overlay (A) and the expectation fields (C); add a test where a plant on a flow step's `observation` is replayed on a flow whose steps have expectations (the overlay changes only the observation).
- [x] `flows/round.ts`: C's brief lines and D's `broadSittingInput` together; the flip check's flows mode shows expectations in the prompt.
- [x] Wire `--with-plants` in `scripts/devchecks/settled.ts` to WP-A's `listPlants` and `plantReviewInput` (plants with a `caught` or `missed` verdict become should-fail cases replayed with their overlay); test with the fake agent.
- [x] Flows pages: WP-B's flag badge and WP-C's friction line on the same row and header render together (web test).
- [x] Plants and flags meet: a plant never creates a flag (plants write no output rows), and a sweep after a plant batch creates nothing (test).
- [x] `README.md` (pages table: Review queue "and items whose evidence changed"; Audits & experiments "and planted defects"; the Learning paragraph names planted defects; the words table gains "Planted defect" and "Evidence changed"), `docs/README.md` index (dev-checks.md), `docs/known-limitations.md` (expectations are written by the worker and their order is not checked; flags cover direct citers only; a plant run's prompt file holds the plant until retention removes it; "what changed" compares only screenshots findings, confirmations and flow steps cite).
- [x] Smoke mode `plants` in `scripts/smoke.ts`: one finding plant (`figure`) on one verified task with the cheapest Claude model as the reviewer; checks that the plant run is tagged, its prompt holds the `after` text and not the `before` text, no output table changed, the verdict is recorded, and `GET …/decisions` does not list it. Do not run it; the controller does.
- [x] Full `npm test`, `npm run typecheck`, `npm run build:web`. Then the development council (`.claude/skills/council/SKILL.md`) reviews the branch against this plan and the spec before the squash to `main`.

---

### Builder notes (WP-A)

Built on `feat/rs-wp-a`. Migration **31** is the last entry of `MIGRATIONS`; `test/core/migrationOrder.test.ts` expects it last. Owner rulings applied: R1 kept (plant replays carry the reviewer's lessons, stored `lessons_off`), plants on by default with the spec's caps.

**Files outside the WP-A list, and why (smallest sound change each):**

1. `src/core/knowledge/tools.ts`: `KnowledgeReadDeps.overlay`, copied onto `ReadEnv` in `knowledgeRead`. The dispatcher (`knowledgeReadTool`) calls `knowledgeRead`, not `expand`, so the overlay has no other way in. Two lines.
2. `src/core/learning/types.ts`: `OUTCOME_SOURCES` gains `planted_defect` (spec §3.6 names the source; `recordOutcome` takes only listed sources).
3. `web/src/logic/api.ts`: `get` and `post` are now exported. The plan says a new logic module imports the request helpers of `api.ts`, but they were module-private. WP-B likely needs the same edit: the integrator keeps one copy.
4. Tests that pin shared lists: `test/core/market/panelRounds.test.ts` pinned `MIGRATIONS` to 30 entries (now `>= 30`, schema version `MIGRATIONS.length`); `test/api/actorRoutes.test.ts` lists `POST /api/workspaces/:id/plants`; `test/core/feedbackBundle/completeness.test.ts` names the new retro sources (`plantMisses`, `plantsSince`) and `runWeeklyPlants` as not a source.

**Shared files (for the merge):** `src/core/research/reviewLoop.ts`: only `reviewContext` and `reviewerRunInput` gained the `overlay` parameter (applied to the loaded rows and the deliverable; `flowReviewText`, WP-C's function, is untouched: steps are overlaid before it is called). `src/core/knowledge/expand.ts`: the overlay at the fact's subject and claim, its evidence ids, the persona profile field, the recommendation's title / summary / finding ids, and the flow step's `observation` line in `expandFlow` (WP-C adds fields to the same step item, adjacent lines). `src/api/routes.ts`: one mount line plus the plant filters below. `src/core/store/migrations.ts`: one appended entry.

**Readings of the spec where the code disagreed:**

5. The decision queue does list audit Decisions (it labels them `[audit]`), so "tagged, so the decision queue already leaves them out" (§3.8 rule 6) was not true. `GET …/review-queue` (routes.ts) drops plant Decisions; `scoring/decisionQueue.ts` is untouched. `GET …/decisions` drops them too, and `/api/events` hides every bus event naming a plant run (`hide` option and `namesPlantRun` in `sse.ts`).
6. `GET …/agent-runs` (usageRoutes.ts) keeps plant runs, because §3.7 wants the Usage page to list them as "Planted-defect audit": the web labels them from the plant list's run ids, with a line of their runs and cost, and the run's event viewer says its prompt holds a planted defect.
7. `PlantReview` has no `reason` (the table has no column for it); the plant row's `reason` names an unavailable member or a missing review.
8. `plant_reviews.prompt_version` is the base reviewer prompt version for every review (the council section is constant per lens, and `lens` is its own grouping), so catch rates and plant lesson signals line up with the prompt versions lesson rules change. The run's full prompt version is on its agent run.
9. "Similar to the `after` span at the loose threshold": Jaccard of a whole issue text against a short span is almost never 0.25, so an issue also locates by text when it holds every word the plant changed and one of them is distinctive (has a digit, or 5+ letters). `wrong_citation` locates by naming the swapped-in id in the text or `evidence`.
10. Caps: the weekly run cap applies to scheduled (retro) plants; an on-demand batch has its limit of 10 per request, and the cost cap and the 90% budget rule apply to both. With no reviewer cost history, a run is allowed while the week's plant cost is under the cap. The budget rule checks the root, the task's node and its pipeline (`budgetStatus`), and also stops on an exceeded, denied or pending budget.
11. The retro window ends at `now`, exclusive, so `runRetro` stamps its plants 1 ms before `now` to have them in this retro's digest. The retro row's `digest` gains `plantsRun`, `plantsCaught`, `plantsMissed`, `plantsSkipped`.
12. Feedback bundle (`audits` section): `plants` (counts by verdict per mutator and item type) and `plantMisses` (misses and tasks per mutator). The mutator and item type sit under `kind` / `type` because the bundle's redaction keeps label values only under its label keys.
13. Mutator spans: a price or a percentage changes as a whole (`$10` → `$15`, `30%` → `45%`); a count, a year or a month changes alone. `drop_qualifier` keeps one word of context (`up to $20` → `$20`) so `after` is never empty. `wrong_subject` uses field `subject` on a finding and `title` on a recommendation and renames every whole-word mention in the item's text fields (subject and claim; title and summary). A span is widened leftwards until its first word-bounded occurrence is the changed place, so the overlay changes that place.
14. The deliverable overlay replaces every word-bounded occurrence of `before` in its strings (its signature has no field text to anchor to).

**Follow-ups for the integrator / later:**

- `search` and `get_card` are not overlaid (§3.3 scopes the overlay to `expand`). A plant run that searches can read the stored claim of a planted finding. Overlaying search hits would touch `knowledge/search.ts` and the card builders.
- Plants are on by default, so existing retro tests now also run plants (their pickers answer `audit` runs with no script, so those plants end `invalid`). No expectation changed.
- WP-D's `--with-plants` can call `plantReviewInput(deps, plantId)` and `listPlants`; the fixture in `test/core/plants/fixture.ts` builds a tree with verified finding, synthesis and persona tasks.

### Builder notes (WP-B)

Built on `feat/rs-wp-b`. Migration **32** is appended after 30, and `test/core/migrationOrder.test.ts`
expects it last. The integration step puts 31, 32, 33 in order.

**Files changed outside the WP-B list** (each the smallest change the code needed):

1. `src/core/learning/types.ts`: `evidence_flag` added to `OUTCOME_SOURCES` (the spec's source of the
   `evidence_changed` outcome. `recordOutcome` is typed on it and the feedback bundle uses the list as
   known tokens.) WP-A probably adds `planted_defect` next to it: keep both lines.
2. `src/core/userPersona/interactions.ts`: `STANCE_BY_KIND` covers every feedback kind (typed record and
   a test). `evidence_flag_dismiss` is `accept`, `evidence_flag_resynthesize` is `neutral`.
3. `web/src/logic/feedback.ts`: labels of the two kinds (`FEEDBACK_KIND_LABELS` is a typed record).
4. `web/src/logic/api.ts`: `get` and `post` are now exported, so `logic/evidenceFlags.ts` keeps its own
   calls as the plan asks. If WP-A made the same edit the lines are identical.
5. `src/core/research/orchestrator.ts`: besides `executePhase` (a seeded run drains its tasks with no
   orchestrator round), `runPipeline` takes an optional `seed(pipeline)` callback, called under the lock
   before any phase runs. That is how the seeded run and its queued task are inserted without copying
   `continuePipeline`. Without `seed` nothing changes.
6. Test expectations that pinned lists: `test/core/market/panelRounds.test.ts` (it pinned 30 migrations,
   now reads the 30th entry and `MIGRATIONS.length`), `test/core/schedulerJobs.test.ts` (built-in job
   sources gain `evidence-flags`), `test/core/knowledge/trackingFeedback.test.ts` (the two kinds point at
   `test/core/evidenceFlags/actions.test.ts`), `test/api/actorRoutes.test.ts` (the two POST routes),
   `test/web/flows.test.tsx` (the Flows page's exact GET list now includes the node's evidence flags, and
   the test's point, no request per ruling, holds). New helper: `test/core/evidenceFlags/fixtures.ts`.

**Rulings made while building:**

- `fact_replaced` is keyed by the lineage's current version, not the version that replaced the cited one
  directly. A later replacement of the same fact is then a new cause key and flags the item again (R19),
  and the earlier open flag goes `obsolete`.
- An item whose task is still at work (`pending`) gets no flag and its open flags stay open. An
  `obsolete` flag opens again when its reason is back (the unique index allows one row per key).
- `fact_screenshot_changed` skips a fact whose lineage the "what changed" run observed, as
  `recordWhatChangedOutcomes` does.
- Flow re-walks: the `save_flow` record names the confirming call's screenshots in step order but not
  their steps. They are read from `confirmed` records with the same `stepsHash`, from a verified task or
  none, and paired step by step only when there are as many as the version's step screenshots. Other
  re-walks are not read. Follow-up: put each step's seq in the `save_flow` payload.
- A re-check task groups every open re-check flag of the same fact in the tree and runs in the fact's
  node. A rewalk task always needs the browser.
- "Still holds" writes its outcome with source `user_override` (the actor is kept), keyed by the event.
- Resolution: a persona is `kept` or `revised` by comparing its versioned agent files with
  `issueSimilarity` (missing file: `revised`), a competitor by its `save_competitor` records
  (`revision: true`: `revised`, an unchanged save or ownership: `kept`). A verified task that did not
  save the persona, competitor or flow, or a re-check that applied no observation, opens the flag again.
- `GET …/evidence-flags` lists the node's own flags. A flow saved by another node of the tree shows its
  badge there only.
- The weekly sweep runs on `lessons.retro.cron` whether or not the retro itself is on (flags are no
  lessons). The sweep also runs at the end of `recordWhatChanged` and at boot (`wireEvidenceFlags`).

**For the integrator:** `src/api/routes.ts` gets one mount line after the council routes,
`src/api/main.ts` wires `wireEvidenceFlags` after the escalations and unwires it on close,
`src/core/scheduler/jobSources.ts` adds `evidenceFlagJobSource`. Plants and flags meet at integration:
plant runs write no output rows, so a sweep after a plant batch should create nothing.

### Builder notes (WP-C)

Built on `feat/rs-wp-c`. Migration **33** is appended last in `MIGRATIONS` (in this worktree it sits
right after 30); `test/core/migrationOrder.test.ts` expects it last.

Files changed outside the WP-C list, and why:

1. `src/api/flowRoutes.ts` (owned by no package): the ranking row panel's "N of M steps not as
   expected" needs counts the ranking response did not carry. `GET …/flows/rankings/:flowTypeId` now
   serves `friction: { recorded, notMet, partly, steps }` on each row (counts only, no step text), from
   `flowFrictionCounts`. Test added to `test/api/flowRoutes.test.ts`.
2. `web/src/logic/types.ts`: `RankedFlowRow.friction?` (the response shape above) and the re-exports
   `Expectation`, `MismatchKind`. Two small additions in the flow section.
3. `test/core/market/panelRounds.test.ts`: its "migration 30" test pinned `MIGRATIONS` to 30 entries,
   so every new migration broke it. It now checks that entry 30 is the persona panel's and that the
   store opens at `MIGRATIONS.length`. WP-A and WP-B will hit the same test; at integration keep one
   version (this one works for any count).

Not done, left for integration (the file is WP-B's, so per the shared-file rule I did not edit it):

4. `web/src/views/FlowDetail.tsx`, `CheckRow`: the check answers should show the mismatch of the
   steps they rest on. The component is ready and tested: in the "Rests on" cell add
   `<CheckStepMismatches stepRefs={c.stepRefs} steps={f.detail?.steps ?? []} />` (import it from
   `./flows/parts.js`). The flow detail's "2 of 8 steps not as expected" line already shows, because
   `StepStrip` (in `parts.tsx`) prints it above the steps.

Decisions the plan or spec left open:

5. A confirming walk fills missing expectations only when its steps have the same `stepsHash` as the
   confirmed version (steps line up one to one). A `{ confirms }` with other steps fills nothing,
   since step n of the call need not be step n of the record.
6. `flow_expectations_added` is recorded by the `save_flow` tool handler with the worker run's context
   (payload `{ tool: 'harness', event, flowId, steps }`), because core `saveFlow` has no Decision
   recorder. `saveFlow` returns `expectationsAdded` (the filled seqs) on a confirm.
7. Reviewer lines: a flow with no expectation at all gets one line `expectations: not recorded`
   instead of the words on every step (prompt size); within a flow that has some, a step without one
   reads `expected: not recorded`.
8. The persona brief uses the spec's wording `Not as expected: <mismatch>` for both `partly` and
   `not_met`. The reviewer lines and the page say `partly` / `not met` apart.
9. Mismatch words exist twice: `mismatchLabel` in `flows/friction.ts` (prompts and tool results) and
   `MISMATCH_WORDS` in `web/src/logic/flows.ts` (page), as stop reasons already do, because the web
   imports only types from core.
10. `save_flow`'s replay identity (same steps) ignores expectations (R21): re-sending the same steps
    with other expectations in the same task returns the earlier result as a duplicate.
11. `save_flow`'s result has `friction: [{ step, expectation, mismatch, words }]` only when there is
    friction, so results without expectations are as before.

### Builder notes (WP-D)

Built on `feat/rs-wp-d`. No migration. Each note is a decision the plan did not make, or a place where the
build differs from it, with the reason.

**Files outside the WP-D list.**

1. `src/core/learning/lessons/appendix.ts`: `lessonsSection(ruleLines)` split out of `lessonsAppendix` (no
   behaviour change), so `--lesson` builds the lessons section from the same text instead of a copy. No
   other package lists this file.
2. Tests besides `test/scripts/devchecks/*`: `test/core/market/personaReadInput.test.ts` and
   `test/core/flows/broadSittingInput.test.ts` (the "prompts unchanged" tests of the step on
   `personaReadInput` / `broadSittingInput`: each pins a hash of the prompts the panel and the round built
   before the refactor, ids normalized, and shows the exported builder gives the same prompts), and
   `test/scripts/devchecks/helpers.ts` (a byte snapshot of a directory and a CLI io with fake agents).

**Shared files (for the integrator).**

3. `src/core/flows/round.ts` (shared with WP-C, who edits `briefOf` / `flowBrief` step lines): D did not
   touch `briefOf` or `flowBrief`. D's edits: `shuffled` exported (flip sampling and the reorder
   perturbation use it); `sittingPrompt` extracted from `judgeRun` (the one prompt builder of a sitting);
   `judgeSeat` extracted from the `seatFor` closure of `runFlowRanking`; `broadOrder` used by `broadStage`;
   `broadSittingInput` and its type `BroadSitting` added before `runFlowRanking`. The merge with C should be
   mechanical; C's brief lines then show up in `broadSittingInput` prompts through `briefOf`.
4. `src/core/market/panel.ts`: besides `personaReadInput`, `feedbackOfRun` is exported (the flip check reads
   a read's answer back with it) and the parts both builders share are small functions (`panelTemplate`,
   `personaSystemPrompt`, `scopeName`, `readerModel`). The pinned test shows the panel's prompts did not move.

**Interfaces (supersets of the plan's).**

5. `broadSittingInput` returns, per sitting, also `pairs`, `promptVersion`, `promptReads` (the round logs a
   prompt read per run) and `unavailable` (a persona-panel seat that cannot be started). Pairs are every pair
   of the type's rankable flows, not only those without a live verdict (the flip check re-judges stored ones).
6. `ReplayReport` adds per-arm `runs` and `shouldPass` / `shouldFail` tallies (the spec's agreement for
   should-pass and should-fail), `stopped` and `usage`. `runReplay` takes `estimateUsd` (the plan's
   per-run estimate, for the budget before the first run has a cost). `replayPlan` is added (plan mode).
7. The flip reports and the panel / flows runners (`runPanelFlips`, `runFlowFlips`, `panelSamples`,
   `flowSamples`) are in `flips.ts` beside the plan's pure functions. `paraphraseSummary` is in `perturb.ts`.
8. Shared script plumbing lives in `dataCopy.ts` (`openCopyRuntime`, `checkOutputPath`, `CliIo`,
   `parseModel`) and `report.ts` (`UsageMeter`, tables, plan and usage lines), to stay inside the file list.

**Rulings taken.**

9. Panel "three reads": `base`, `control` (same prompt) and `perturbed`, all fresh on the persona's seat. A
   stored reaction may come from a round-2 prompt or another model, so it is not the baseline. Flows: the
   re-runs (own seed as control, `#flip1` as perturbed) are compared with the stored live broad verdicts,
   as the spec says.
10. `--lesson` with no active reviewer rule in the tree: the lessons section is appended at the end of the
    prompt (accepted, it would come before the reviewer task note and the action policy; the string alone
    does not say where those start). With active rules the result is byte-identical to the accepted prompt
    (tested), and a strengthening replaces its rule's line in place. A new rule gets a candidate marker
    derived from the proposal id (`candidateMarker`).
11. Council stages are replayed through their blocking members, each alone with its council section, then
    `mergeCouncil` with the round's `reviewOfCurrentWork`, earlier issues and open disputes, as `councilStep`
    does. The "evidence or nothing" filter (`withKnownIds`) is private to `council/round.ts` and not applied,
    so a replayed council can only be stricter. Non-blocking members are not run. `--model` applies to the
    single reviewer only; members keep their models.
12. Replay runs are `audit` runs tagged `audit_id = rply_<id>`: they never become the task's review on the
    copy and never count in `reviewOfCurrentWork` for the next arm.
13. `--budget-usd`: a run whose CLI reports no cost counts at the expected cost (the mean of priced runs so
    far, else the plan's estimate), so free-looking runs cannot slip past the budget.
14. `lostTokens` treats a capitalised word as a name when it is inside a sentence (or an acronym) somewhere
    in the text; a name that only ever starts a sentence is not checked (else every sentence's first word
    would be). Numbers compare without thousands separators.
15. `copyDataDir` points persona `agent_md_path` rows at the copy (the path is absolute, and a persona run
    writes the file when it is missing): without this a flip check could write the live directory. It
    leaves out `browser-profile` and anything that is not a regular file or folder. A live database with
    no `-shm` (no server running) is copied byte for byte and vacuumed from the copy, because a read-only
    open of the live file would create its `-wal` and `-shm`.
16. The paraphrase model defaults to Claude haiku when configured, else `roles.persona`
    (`--paraphrase-model` overrides). Extra flags: `--keep`, `--config`, `--json` and `--workspace` on both
    scripts, `--seed` on the flip check.

**Integration (`--with-plants`).** The seam: `freezeSettled(store, { workspaceId, withPlants })` appends a
should-fail case per plant with a `caught` or `missed` verdict (`listPlants`), with `plantId` set; in
`scripts/devchecks/replay.ts`, `caseInput` is the one place the reviewer input is built, and passes
`plantReviewInput(deps, c.plantId).overlay` as `reviewerRunInput`'s overlay when `c.plantId` is set
(`replayPlan` and `runReplay` both go through it). The CLI flag goes on `freeze`. Update the last
paragraph of `docs/dev-checks.md` then, and add `dev-checks.md` to the `docs/README.md` index.

**Smoke.** One real replay with `--real`: a scratch data directory seeded with fake runs (one verified task
whose finding was excluded), copied by the script, two Claude haiku reviewer runs through the copy's MCP
endpoint. Both arms failed the task as settled, the candidate was only in the `new` arm's prompt file, and
the runs were tagged `rply_…`. Total $0.0083.

---

### Integration notes

Done on `feat/review-signals`. WP-A, WP-B, WP-C and WP-D were merged in that order with `--no-ff`
from their local branches `feat/rs-wp-a` .. `feat/rs-wp-d` (the plan named them
`feat/review-signals-<wp>`).

**Conflicts and how they were resolved.**

1. `src/core/store/migrations.ts`: each package appended its entry after 30. The array now ends 31
   (plants), 32 (flags), 33 (expectations), each its own template string.
2. `test/core/migrationOrder.test.ts`: names all three after the persona panel's 30
   (`MIGRATIONS.slice(-16)`).
3. `test/core/market/panelRounds.test.ts`: three fixes of the same "pinned 30 migrations" test. Kept
   WP-B's (`MIGRATIONS[29]` is the persona panel's), which works for any count.
4. `web/src/logic/api.ts`: WP-A and WP-B both exported `get` and `post`. One copy kept (WP-A's comment).
5. `src/core/learning/types.ts`: `OUTCOME_SOURCES` keeps `planted_defect` and `evidence_flag`.
6. `src/core/knowledge/expand.ts`: the flow step item has WP-A's overlay on `observation` and WP-C's
   `expected` / `expectation` / `mismatch` lines.
7. This plan: the four builder-notes sections, all under `###`.

`reviewLoop.ts`, `flows/round.ts`, `routes.ts` and the pinned-list tests (actor routes, feedback kinds,
job sources, bundle completeness) merged without conflicts, and each still names both packages' entries.

**Follow-ups of the builder notes, done.**

- WP-C: `CheckRow` in `FlowDetail.tsx` shows `CheckStepMismatches` for the steps a check rests on. A page
  test (`test/web/flows.test.tsx`) shows WP-B's badge and WP-C's friction line on the same ranking row and
  detail header, and the check's step mismatch.
- WP-D: `freeze --with-plants` (`freezeSettled(..., { withPlants })`) adds a should-fail case per `caught`
  or `missed` plant with `plantId`. `caseInput` builds a plant case through `plantReviewInput`'s overlay,
  and a plant case's replay runs carry the plant id as their `audit_id` (not `rply_…`), so `expand` serves
  the planted item as planted through `plantOfRun`, as in the plant run itself. `--old stored` takes the
  plant's verdict (`caught`: fail, `missed`: pass). `fixed` / `broken` name a plant case by its plant id.
  `docs/dev-checks.md` and the docs index updated. Tests: `test/scripts/devchecks/plants.test.ts`.
- WP-A's search / get_card gap: a reviewer has only `expand` and `read_artifact` among the knowledge reads
  (`ROLE_TOOLS`), so a plant run could not call `search`, `get_card`, `read_workspace` or `list_changes`
  (the new test shows they are refused). The overlay is applied there anyway, at the render points of the
  planted item's own text: a fact's claim in search hits, card fact lines and `list_changes`, a record
  hit's title (a recommendation's title), the node card's recommendation lines and a persona's profile on
  a card. Only a run with an overlay is affected. Tests: `test/core/plants/readLeak.test.ts` (with and
  without the overlay, only the planted span differs).
- WP-B's re-walk gap: the `save_flow` Decision payload gains `stepArtifacts: [{ seq, artifactId }]`. It is
  in the Decision's JSON payload, so no migration was needed (flow_steps already keeps each version's step
  artifact). The sweep pairs a confirming re-walk's screenshots with the version's by seq; a record
  without `stepArtifacts` is read as before (step order, same count). Tests:
  `test/core/evidenceFlags/rewalk.test.ts` (a re-walk with screenshots of other steps, which step order
  would have paired wrong), and the old-record test in `sweep.test.ts` is unchanged.
- Cross-package tests (`test/core/plants/signalsMeet.test.ts`): a plant batch on a finding and a
  recommendation creates no flag (wired sweep and by hand) and a real replacement after it still flags
  the citer with no plant id in its chain; a plant on a flow step's observation, on a flow with
  expectations, changes only that observation in the prompt and in `expand`, the expectations read as
  stored, and `flow_steps` is unchanged.
- `flows/round.ts`: a test shows `broadSittingInput` prompts (own seed and `#flip1`) carry the step
  expectations as the round does at stage 1.
- Smoke mode `plants` in `scripts/smoke.ts` (not run). The smoke config gained an `only` option, so the
  mode enables Claude alone and the reviewer of a Claude worker is Claude (`reviewerFor`).
- Docs: README (pages table, the Learning paragraph, two words), `docs/README.md` (dev-checks.md),
  `docs/known-limitations.md` (four entries), `docs/smoke-tests.md`, `docs/knowledge-store.md` (re-walk
  pairing).

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green three
times in a row (294 files, 2962 passed, 6 skipped each run; no flake seen). `src/core` imports nothing
from `src/api` or `web`, no view under `web/src/views` calls `fetch`, and `web/src` imports only types
from core.

**Left for the controller.** The `plants` smoke run (real CLI cost) and the development council review
before the squash to `main`.

### Council round 1 fixes

Each upheld finding of the development council's round 1, with the commit that fixes it (a test that failed
on the code before, then the fix; test findings are the tests themselves).

| Finding | Commit | What changed |
|---|---|---|
| correctness/F1 (blocking) | `9704ed7` | A council plant re-checks the budget rule and the week's cost before each member after the first; when one would not fit, the plant is `skipped` with the reason, so no member run raises a budget approval request. |
| privacy/F1 (blocking) | `6df0ef2` | Migration 34: sticky `flow_steps.expected_upload_derived`. A confirming walk that was upload-exposed marks the steps it fills, and `itemIsUploadDerived` reads that flow as upload-derived (reads of it are upload-exposed; what cites it leaves the default export). |
| privacy/F4 (blocking) | `1142025` | `applyCandidate` takes the case's tree; a lesson proposal of another tree is "not found". `runReplay` applies the candidate to every case first, so a manifest mixing trees is refused before any run (refuse, not skip: nothing crosses trees, §8). |
| correctness/F2 | `7fe5d0e` | `flowRecaptures` compares each re-walk with the newest capture an earlier counted re-walk took, so a "Walk again" that confirms with the flagged capture raises no new flag. |
| correctness/F3 | `8e9acc3` | `reconcileQueuedFlags` resolves queued flags of ended tasks with `resolveOnTaskEnd`, at start-up and in the weekly sweep. |
| correctness/F4 = ui/F3 | `37e21ed` | The flag hook clears the 409 error on `task_status`, so the action button is offered again. |
| correctness/F5 | `d39ec9e` | `reviewContext` collects cited findings and evidence ids from the stored rows and deliverable, then applies the overlay for rendering. |
| correctness/F6 | `ec7a66a` | Plant candidates leave out a finding with `includeInSynthesis: false`. |
| correctness/F7 | `c8ca345` | `lostTokens` counts every capitalised word as a name except a fixed list of common sentence starters. |
| privacy/F2 | `c8ca345` | `paraphraseSummary` starts its run with a prompt read of the recommendation (flagged upload-derived when it is). |
| privacy/F3 | `e9ef132` | The feedback bundle's runs, attempts, task run counts and failure texts leave plant runs out. |
| acceptance/F1 = ui/F2 | `07367cc` | "Re-synthesizing" links to the task (`#/w/<ws>/research/<runId>/<taskId>`; the flag route serves the task's run, the Research page shows that run and marks the row); a resolved flag links to what replaced the item (`task.saved`); the new item says `Re-synthesized from "<old>"`. |
| ui/F1 | `75c1026` | `RowBadges` shows "N of M steps not as expected" on the ranking row; the row panel no longer repeats it. |
| test-value/F1 | `ec7a66a` | Tests: private task type, a task privacy blocks (with an output that is not blocked itself), an output privacy blocks (with its task not blocked). Each fails when its check is removed. |
| test-value/F2 | `ec7a66a` | Test: `wrong_citation` swaps in only ids of the review slice, never another artifact of the tree or of another tree. |
| test-value/F3 | `9704ed7` | Tests: a council plant needs every blocking member to fit the run cap; with no cost history one run is allowed under the cost cap, none at it. |
| test-value/F4 | `7fe5d0e` | Test: same bytes under another artifact id, a non-screenshot and an unverified task's re-walk flag nothing. |
| test-value/F5 | `8af5d3f` | `runWeeklyPlants` itself rejects; the retro still runs the lessons engine and ends as without plants. |
| test-value/F6 | `8af5d3f` | The isolation batch is seeded and followed by a `figure` plant on the finding; the search check always runs. |
| test-value/F7, F8, F9 | `9560e05` | Deleted: the slice compared with itself, the stale `rec.status` (now a flag check), "every mismatch kind has words", the vague-reviewer test. |
| housekeeping | `6828343` | Review queue lists items with an open flag only; `.tag.flag` keeps the tag's size; WP-C steps ticked. |

Withheld research is always an `own_stakeholders` task, so the private task type check catches it before
the task-level privacy check; the task-level test uses a task whose outputs cite an output of an
upload-exposed task instead.

### Council round 2 fixes

Each finding of the development council's round 2, with the commit that fixes it. A fix starts with a test
that failed on the code before; a test finding's tests were checked to fail with the rule removed.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F4 (blocking, reasserted) | `828cd6d` | The flag hook also clears the 409 and reloads on a `run_status` that is not `running`, so a phase without tasks (persona panel, flow ranking) offers the button again. |
| privacy/F3 (blocking, reasserted) | `e67b87e` | The bundle's outcomes section leaves out outcomes of plant runs (their own Decisions), and the lesson signals section leaves out plant signals (plant id as ref); the audits section still counts plants. |
| privacy/F5 (blocking) | `7662a31` | Each panel flip read (base, control, perturbed) starts with `recommendationRead`, the read `paraphraseSummary` logs, now shared in `perturb.ts`. The flow flip sittings already passed the sitting's prompt reads; a test pins that. |
| correctness/F8 | `22d1ad9` | A plant review row stores the version of the assembled member prompt, the one the run records. |
| correctness/F9 | `4cc43f8` | `runFlowFlips` compares only pairs judged in both re-runs; the others are `missing` per group and over all, and the script prints the count. |
| ui/F4 | `161767d` | `actionsOf` gives one re-check button per cited fact, named after the fact when there are several. |
| test-value/F10 | `9701123` | `passingReview`: threshold edge, a non-`submit_review` or scoreless Decision, a run not done, a council round not passed or failed. |
| test-value/F11 | `dab7658` | A manifest of an own-tree case then a foreign-tree case is refused with no run started. |
| test-value/F12 | `5a72fdc` | Upload inheritance through a cited fact, a new capture and the replacing fact. The last failed: a fact link's `ref` was not read, while the chain serves the replacing fact's text. Fixed in `uploadDerived`. |
| test-value/F13 | `fcf93eb` | Another tree's artifact cited by an item raises no flag, even with a capture of it. |
| test-value/F14 | `bf64609` | A re-synthesis takes the item's open re-synthesize flags only; a re-check takes every open re-check flag of the same fact, across items. |
| test-value/F15 | `64db276` | The per-member weekly plant cost re-check; migration 34's column and sticky trigger (`test/core/flows/migration34.test.ts`). |
| test-value/F16 | `bd8d3a7` | A plant run that sent a locating failing review and then crashed is invalid, with no outcome. |
| test-value/F17 | `9a25a61` | The friction fixture has two partly steps and one not_met. |
| test-value/F18 | `1700c21` | `settled.ts`: priority ratings, Decision ratings (own, tagged, another task's), experiment arms. `replay.ts` (`oldStored`): a score at the threshold passes, a failed council round is invalid. |
| minor: RowPanel | `36f7af2` | `RowPanel` is the component; the `RowActions` wrapper is gone. |
| minor: "Still holds" labels | `161767d` | Named with the cited fact's or screenshot's chain label (`stillHoldsLabel`). |
| minor: "what replaced it" | `8e8e77a` | The link opens the page (`replacementHref`), once; only Research reads an id from the path. Docs: `ba5871b`. |

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a
row (295 files, 3010 passed, 6 skipped each run).

### Council round 3 fixes

Each finding of the development council's round 3, with the commit that fixes it. A fix starts with a test
that failed on the code before; a test finding's tests were checked to fail with the rule removed.

| Finding | Commit | What changed |
|---|---|---|
| privacy/F3 (standing, reasserted twice) | `90be001` | The policy section drops plant runs' events (an out-of-slice or role-scope denial named the run) and their counts; a feedback event's before/after carries no plant or plant batch id (`plants_start`'s `plantIds` becomes its length, `batchId` is left out). Every section was checked; a sweeping test (`test/core/plants/bundleSweep.test.ts`) runs a caught, a missed and a denied plant plus `recordPlantsStart` and finds no plant id, batch id, plant run, Decision, review or outcome id and no planted text at either level, with the audits counts present and the local records unchanged. |
| correctness/F4 (standing, reasserted twice) | `8bf8bb4` | An action refused with a 409 is offered again `RETRY_AFTER_MS` (5 s) after the 409 whatever the events say, with the reason still shown: a re-check of a parent's fact runs in the parent, whose events the child's page never hears. |
| correctness/F10 | `9ea8726` | `reopenStalledFlags`: a queued flag whose own seeded pipeline no longer runs while its task has not ended is open again, linking the task. `stopResearch` calls it for the pipelines it stops; `reconcileQueuedFlags` after resolving ended tasks. |
| test-value/F19 | `75f5d5b` | `rateOf` and the Metrics table's rate: a verdict mix (failed elsewhere in n, invalid not, R4) and 9 vs 10 counted plants. |
| test-value/F20 | `fb1b5c6` | Resolution negatives: a re-check that saved nothing, observed another fact, only created a version or left its confirmation pending; a re-walk that confirmed another flow, walked it as new or whose newer version came from another task; a competitor task that did nothing or saved another competitor. |
| test-value/F21 | `d28cbfd` | Plant candidates: `taskIds` narrowing, the most recently reviewed task first, an unused item before one is reused. |
| test-value/F22 | `f2cc6a0` | The served chain withholds a finding of withheld research (and its replacement); a label test per item type; the flags route's `task.saved` after a re-synthesis (superseded dropped) and a re-walk (never the flagged flow). |
| test-value/F23 | `7655853` | `copyDataDir`: symbolic links not followed or copied; a crash-left `-wal` without `-shm` replayed; a persona file outside the data directory copied. |
| test-value/F24 | `1751e48` | Two plants of one mutator on one task are one lesson signal; none outside the window. |
| minor: 409 reload | `94bd402` | Any 409 reloads the flags, so a flag closed elsewhere leaves the list. |
| minor: load error | `9942a05` | `EvidenceChangedSection` says when the flags cannot be loaded instead of hiding. |

**Investigated, not fixed (main).** The live persona panel (`src/core/market/panel.ts`) logs no read of the
recommendation. A probe on `main` (`6569b09`): an upload-derived recommendation's text reaches the default
export when a panel persona run (or the baseline) quotes it in `log_decision` without refs; its
`submit_persona_feedback` Decisions are left out, as their refs name the recommendation.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a
row (296 files, 3033 passed, 6 skipped each run).

### Pre-council-4 fixes

Found after round 3, fixed before round 4. Each fix starts with a test that failed on the code before.

| Finding | Commit | What changed |
|---|---|---|
| privacy: live panel reads (on `main` since the panel, the "investigated, not fixed" item above) | this section's commit | Every persona panel run (each round, each persona and the baseline) starts with `recommendationRead`, and a persona's run also with `personaRead` (its agent.md is the system prompt, compiled from a profile that can rest on an upload). Both now live in `src/core/knowledge/promptReads.ts`; `scripts/devchecks` imports them, and `personaReadInput` returns the panel's reads so the flip check logs the same ones. Tests: `test/core/market/panelUploads.test.ts`. |
| privacy: flow ranking sittings | this section's commit | The sittings already logged the flows they show, but not the persona whose agent.md is the system prompt: a persona resting on an upload let a `log_decision` with no refs reach the default export. Each sitting (and `broadSittingInput`, used by the flow flip check) now also logs `personaRead`. Test in `test/core/flows/round.test.ts`. |
| privacy: stakeholder reads | this section's commit | `runStakeholderReads` logged no read of the recommendation (an upload-derived one leaked through `log_decision` as in the panel), and only `submit_stakeholder_read` was internal, so a `log_decision` quoting the stakeholder's agent.md (internal text) reached the default export. Each read starts with `recommendationRead`, and every Decision of a stakeholder read run is internal (`isStakeholderReadRecord`, the rule combine runs already had). Tests in `test/core/stakeholders/reads.test.ts`. |

Checked for the same gap: escalation, orchestrator, worker and reviewer runs, council members, reviewer
audits, plants, retro, persona and user-persona learning and `replay.ts` all pass prompt reads for what their
prompts carry (not audited item by item), and every Decision of a combine run is internal. Not fixed: a proposed flow type's definition is agent-written and shown to every
sitting of its type, but a flow type has no upload provenance (`itemIsUploadDerived` of a `fty_` id is
false), so a definition written by an upload-exposed run is not flagged. That needs a provenance rule for
catalog items (flow types, checklist questions), a design question for the owner.

### Council round 4 fixes

Each finding of the development council's round 4, with the commit that fixes it. A fix starts with a test that
failed on the code before; a test finding's tests were checked to fail with the rule removed. Where members kept
finding a new path for one rule, every path found was closed and one sweeping test covers the rule.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F3, correctness/F15 = privacy/F6, correctness/F14 (blocking) | `4299506` | Plant ids and planted text stay in the plant tables, the plant runs and the plant detail. The retro digest's plant lines are counts only, and a missed plant's lesson signal names the planted task (so no plant id in the retro prompt, its prompt read, its Decisions or a lesson proposal); `plants_start` records how many plants it started (no plant or batch id; the bundle's id stripping is gone); `GET /api/runs/:id/events` serves no event of a plant run; the policy and bus event histories leave plant runs out (`excludePlantRuns`); OTLP never exports an event naming a plant run (`namesPlantRun` moved to core). Sweep: `test/core/plants/leakSweep.test.ts`. |
| privacy/F7 (blocking) | `c606c94` | Expected text written by a new or replacing flow version carries the walk's upload exposure, like the confirming fill (`expectedProvenance`). Test per path: new, replaces, confirms. |
| correctness/F13 = privacy/F8 (blocking) | `54daca2` | Migration 35, `agent_runs.internal`, set by `tagRun` before the agent starts for stakeholder reads, combine runs and persona learning runs shown statements; every Decision of such a run is internal. Tests export while the run runs (reads, combine) and from a learning run shown statements (whose `log_decision` was never internal). |
| correctness/F11 = privacy/F9 (blocking) | `6b518d3` | `checkOutputPath` compares real paths (nearest existing folder through `realpath.native`, a dangling link followed to what it would create). Tests: an alias of the live directory, of a folder above it, the live directory named by an alias, an alias of this checkout, another case, a dangling link. |
| correctness/F12 (blocking) | `3191b6e` | The pipeline row and its seed are one transaction; a seed that throws leaves no pipeline and `resynthesizeFlag` throws its error. Test: a failed task insert leaves no pipeline, run, event or queued flag, and resume starts no run. |
| correctness/F2 | `9199658` | The re-walk memory is per step seq. Tests: two steps citing one screenshot, one step taken again as it was; an identical second re-walk. |
| correctness/F16 = ui/F6 | `3b9861b` | The flag route serves the task's node; `taskHref` links there; `useEvidenceFlags` also listens to the nodes its queued tasks run in (`useBusEventsOf`). |
| correctness/F17 | `20549c6` | `capBlock` and `runBlock` share `costBlock` (recorded cost plus the estimate of the runs to start); before each council member after the first, that member's estimate counts. Test: the $0.20 / $0.90 probe. |
| ui/F5, ui/F7 | `794b6a2` | The badge shows an action in progress and still opens the panel of the item's other open flags; a flag open again after its action says how the last attempt ended and links to its task. |
| test-value/F25 | `6dde5fc` | `broadSittingInput.test` compares each sitting's prompt reads with the round's and checks the persona read. |
| test-value/F26 | `0c0c8ed` | Stopping research leaves another business tree's stalled flag queued. |
| acceptance/F2 | this section's commit | The Global Constraints exceptions above. |

**Plant-leak paths found and closed.** The retro prompt and its prompt read (plant ids in the digest and in the
plant signals' refs), so the retro's `log_decision` and `submit_retro` (exported, in the bundle's texts, sent live)
and the retro record's evidence ids; lesson proposals' evidence (plant signal refs); the `plants_start` feedback
event (export, feedback route); the run-events route of a plant run (planted text); the policy-events and
bus-events routes (plant run ids); OTLP (plant run ids). Checked and clean: the decision lists, review and decision
queues, outcomes report, task lists, findings' last review, escalations, knowledge metrics and signals, retrieval
events (export), metrics, requests, changes and audit routes. Left as the spec has it: the Usage page lists plant
runs (ids, cost, label; spec §3.5, §3.7), and the plant list route serves plant ids (the plant report).

**Incident.** The first run of the new `checkOutputPath` test put a link to this checkout inside a test folder whose
cleanup (`chmodTree`) followed links: every file of this worktree (not the main checkout; no link leads outside it)
was set to 0644 and every folder to 0755. Restored: `node_modules` modes copied from the main checkout's (same
lockfile; 99 executables), the three tracked executables (`test/fixtures/*-cli.mjs`) set back to 0755. The helper
no longer follows links.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row (298
files, 3060 passed, 6 skipped each run).

### Council round 5 fixes

Each finding of the development council's round 5, with the commit that fixes it. A fix starts with a test that
failed on the code before (each probe was reproduced first); a test finding's tests were checked to fail with the
rule removed, one condition at a time. Where members kept finding new paths to one rule, the fix is a choke point
that every path goes through, and the test enumerates the paths.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F14 = privacy/F14 (blocking) | `5e740a2` | **Choke point `runServing`** (`src/core/harness/servedRuns.ts`): the one serializer of agent runs and attempts. No token; no failure text of a plant run (served `plant: true`) or of withheld research; a report shows such a reason as its class. Used by `GET …/agent-runs`, `GET /api/runs/:id`, the metrics report (`includeExperiments=1` served plant reasons too) and the feedback bundle. Paths checked: the Usage routes, metrics, bundle runs/attempts/failures, escalation run history (worker runs only), council round reasons (fixed strings), lesson signals (classes only). `leakSweep`: a plant run that failed quoting its prompt. |
| correctness/F18 (blocking) | `5b3812f` | **Choke point at the dispatcher**: `runIsReadOnly` (a plant run) allows only `READ_ONLY_RUN_TOOLS` (each listed with what it writes) and passes `readOnly` to read tools; `read_flow_catalog` then looks the company entity up and reads an unseeded tree as `builtinCatalog`. Reviewer tools enumerated: `log_decision`, `submit_review` (own Decision), `expand`, `read_artifact` (reads and denials it logs), `read_flow_catalog` (wrote flow_types, checklists, entities). Test: every table but the plant's own records is unchanged after a plant run that calls every reviewer tool on a node whose catalog and company entity never existed; its catalog reads equal a normal reviewer's of the seeded tree; `READ_ONLY_RUN_TOOLS` must list every reviewer tool. |
| correctness/F17 (blocking, reasserted) | `bfa9c67` | `oneBatchAtATime`: a plant batch waits for every batch of its tree started before it (in process, per database and tree; retro and on-demand alike); runs within a batch were already sequential, so each run's cost is recorded before the next check. Test: two batches at once with $0.60 estimates under a $1.00 cap run one plant; another tree's batch does not wait. |
| correctness/F11 = privacy/F9, privacy/F11 (blocking) | `79b827a` | **Choke point `writeOutputFile`** (`scripts/devchecks/dataCopy.ts`): the only way the scripts write a file (cases manifest, both reports). Refuses a destination or folder whose real path is in the live data directory or the checkout, an existing destination that is not a regular file, has another name (nlink > 1) or is a live file under another name (dev, ino); writes a new file (exclusive create) in the folder and renames it over the name. `copyDataDir` resolves the temporary folder's real path and refuses one inside either before `mkdtemp`. The checkout is an option, so tests use a stand-in: the alias test no longer links to this worktree. Tests in temporary folders only. |
| correctness/F19 | `da0c431` | `UsageMeter`: under a budget, a run of unknown cost (no priced run, no estimate above $0) is refused; $0 refuses every run. |
| privacy/F8 (blocking, reasserted) | `916a5d0` | **Choke point in `runAgent`**: runners pass `promptSources` (the personas whose text the prompt holds, the statements it shows) and `runAgent` tags the run internal before it starts when `promptHoldsInternal` (any stakeholder persona, any statement). Runners: learning, stakeholder reads (the panel's stakeholder seats), combine; the panel's segment seats, flow sittings and flip checks use segment personas only. Old rows: the export treats a stakeholder learning run (or one shown statements) as internal by the same rule. Tests: a reaction-only learning run (mid-run export too) and runs reset to `internal = 0`. |
| privacy/F10 | `f8a39ff` | `flagEventUploadDerived`: a feedback event on flags is upload-derived when one of its flags is; the export (and so the bundle) leaves it out as `cites_upload`. The probe did not leak on this branch only because the re-synthesis task's brief named the new capture; the test removes that. |
| correctness/F2 | `a8ff67d` | A re-walk record from before `stepArtifacts` with one ref per step pairs by step order (two steps sharing one screenshot). |
| correctness/F7 | `3413769` | `lostTokens`: a verb starter that is its sentence's subject ("Make integrates…") is a name; names a paraphrase adds are refused. Comparing all capitalised tokens as multisets was rejected: paraphrases change sentence openings ("Cut" -> "Bring"), so nearly every one would fall back to reordering. |
| correctness/F20 | `31c195f` | A plant is `queued` until its own run starts; `recoverPlants` at boot ends `queued`/`running` plants `failed`, verdict `invalid`; `plantedBefore` and the week's retro count skip failed plants. |
| correctness/F21 | `43a95ba` | `checkedSteps` is the one check of a save's steps, run before the replay short-circuit; a replay fills missing expectations (`fillExpectationsOnReplay`) with its harness Decision. |
| test-value/F27 | `518d99c` | Council verdict: an advisory locating issue under a majority is failed elsewhere; upheld by two, caught. |
| test-value/F28 | `00b47dd` | `namesSpan`: some -> all with a vague "all" issue; every changed word required, not one. |
| test-value/F29 | `4bf1048` | Expand overlay at a finding's subject header, a persona value and evidence ids, a recommendation summary and finding ids. |
| test-value/F30 | `1f4df09` | `budgetBlock`: token share, the node's own workspace budget, the pipeline budget, pending and denied requests (and a denial of an older cap). |
| ui/F8 | `868ab54` | `flagsShownAt`: a node is served the flags of every flow its ranking shows (`flowIdsShownAt`), saved by another node of its tree; never another tree's. |
| ui/F9 | `9da848f` | Unranked rows of a proposed type show the friction count (`UnrankedNotes`). |
| ui/F10 | `7bd67dc` | The review queue lists items resolved in the last 7 days with how they ended (`recentlyResolved`); spec §4.5. |
| acceptance/F3 | `b359fcd` | Spec §7: migrations 34 (with its trigger) and 35; §10 Learning: counts only. |
| test-value (minor) | `a8212be` | The flag of a flow version that is no longer current closes `obsolete`, `item_gone`. |
| docs | this section's commit | Spec §3.5 (one batch at a time, queued plants), §3.7 (`runServing`), §3.8 rule 1 (read-only plant runs); the Global Constraints exceptions above. |

**Behaviour changes on existing tests.** The plant route's 202 shows plants `queued` (was `running`);
`lostTokens('Acme costs $10…', 'Globex costs $10…')` now also names `Globex`; the "sentence starter" test
pairs a verb with an object. No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row
(301 files, 3093 passed, 6 skipped each run).

### Council round 6 fixes

Each finding of the development council's round 6, with the commit that fixes it. A fix starts with a test that
failed on the code before (each probe was reproduced first); a test finding's tests were checked to fail with the
rule removed. Where a rule had more than one path, the fix is a choke point every path goes through.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F22 (blocking) | `6a743e1` | **Choke point `keepBeforeResave` / `restoreResaves`** (`src/core/research/resaves.ts`, migration 36). `save_persona` and `save_competitor` update the row in place, so the first time a task saves over another task's persona or competitor the row and every file the save writes (agent.md, latest and versioned) are kept; when the task's outputs take their final status (`applyTaskStatus`, `retireExperimentOutputs`) an item it did not verify gets them back byte for byte. Covers failed, unverified, saved in round 1 and dropped later (superseded) and experiment arms, for any task, not only a seeded re-synthesis. Recommendations and hypotheses save new rows in a new task and flows candidate versions: tests pin that a failed re-save leaves those rows identical. |
| privacy/F10 (blocking, reasserted) | `d1b8c67` | **Choke point `flagServesUpload`**: a flag served upload-derived text when its stored bit says so or any id or ref of its chain is excluded by the export (`exportExclusion().has`: upload-derived, an output of an exposed run or task, or a record citing one). The sweep stores it; the export (and so the bundle) checks events with it; `LessonPrivacy.blocked` answers a flag id with it, and user persona learning lists an event's flag ids among its refs, so such a reason shows as id and stance only. Tests: default export, both bundle levels (and the still-holds outcome's evidence), the learning prompt and a learning run that quotes every reason it was shown. |
| privacy/F15 (blocking) | `0669b53` | **Choke point `runOverStoredText`** (`src/core/research/deps.ts`): offline, so the Claude adapter gets `--tools ''` and no browser. Used by the paraphrase, the panel flip persona reads, the flow flip sittings, the replay's reviewer arms and the plant reviews. The paraphrase runs on `offlineModel` (none: not run, the sample is reordered) and reads the redacted summary in an evidence fence (embedded fences stripped). Tests: each runner's requests; the real CLI path's Claude args. |
| privacy/F15 correction | this commit | `0669b53` made the plant reviews, the replay arms and the flip persona reads and flow sittings offline too, so every Codex plant review was refused (invalid) and the runs no longer matched production (R2). **Choke point `reviewRunAccess`** (`src/core/research/reviewAccess.ts`): the one web-access decision of a review run, used by the reviewer (`reviewStep`), each council member and the plant and replay runs, so those start with production's adapter, model, effort, tools and offline status (no review is offline today). Flip reads and sittings start as the panel and the flow ranking do. Only the paraphrase stays on `runOverStoredText` (offline, evidence fence, reorder fallback). Tests (`test/scripts/devchecks/offlineRuns.test.ts`): plant (single reviewer and each council member) and replay requests equal production's for a task reviewed online and for one whose review is made offline; a Codex member's plant run reaches the Codex adapter, not offline; flip reads and sittings equal production's; the paraphrase is offline. |
| correctness/F2 | `33af96d` | `isNewCapture`: a re-walk's capture counts only when both sides are screenshots with other bytes; a text artifact is never a step's latest capture. The what-changed step names screenshots only already (`scheduler/diff.ts`). |
| correctness/F7 | `e608be8` | `names()` is one rule for the original and the paraphrase: every capitalised word is a name except a function word starting a sentence, or a common verb starting one that is not its subject (the next word past an adverb is a third-person verb or a modal). Make <-> Zapier with can, integrates, will, should, could, has, already integrates is refused. |
| correctness/F19 | `ff2aeee` | `UsageMeter` prices each run by its kind (role and model): the mean of that kind's priced runs, else its estimate (`historyEstimate` from the data); a kind with neither does not start under a budget. The flip check asks per paraphrase (on the model it will run), read and sitting; the replay per reviewer arm. |
| correctness/F20 | `4fd51bc` | A plant is `running` only from its run's `onStart` (after the worker slot); skipped plants go from queued to skipped. Test with a full worker pool. |
| correctness/F21 | `dc26f81` | A replay's fill and its `flow_expectations_added` Decision are one transaction; the replay returns the friction computed now (`frictionOf`, shared with a new save). |
| test-value/F31 | `91a5262` | **`plantState`**, the one count rule (queued or running: running; else the verdict; else failed), used by `plantCounts` and the bundle's audits section (which counted a queued plant as failed). Tests: counts, the bundle, the retro planting again in place of a plant that failed before its run, `recoverPlants` ending unfinished reviews only. |
| test-value/F32 | `150d028` | `checkOutputPath` and `writeOutputFile` refuse a path by its name as well as its real path, so a name in the live directory whose folder links outside is refused (it was written). Tests in temporary folders; `flip-check --json` writes outside and is refused inside before anything runs. |
| test-value/F33 | `63f6b5a` | `flagIdsOfEvent` parsing; `flagEventUploadDerived` for still holds, and for a re-synthesis clicked on a public flag whose queued sibling flag is upload-derived. |
| test-value/F34 | `90fd884` | Budget $1, estimate $0.10, runs costing $0.45: the third is refused. |
| ui/F11 | `f796c42` | `resolvedLately`, the one 7-day window of the queue's list and the badges (resolved text, "what replaced it", "Re-synthesized from"). The resolved-badge fixtures are dated relative to now. |
| ui/F12 | `67a762e` | Plant list columns Task (type, id, round) and Variant. |
| docs | this section's commit | Spec §4.4 and §7 (migration 36), §6 (budget per kind, offline runs), §8 (`flagServesUpload`, offline runs). |

**Behaviour changes on existing tests.** The migration order test names migration 36. `UsageMeter.stopReason` says
`about $0.25 for a run` (was `a run`). The resolved-badge web fixtures carry an `updatedAt` within the last
seven days (they were dated 2026-11-24 and would have aged out). No other existing expectation changed.

**Checked, left as designed.** A confirming flow re-walk applies at save (flow records design, plan decision):
it stamps `lastConfirmedAt`, `confirmCount` and `isPrimary` and fills missing expectations on the verified version
before its task ends, and nothing of that is undone when the task fails. It never replaces the version (that is a
candidate until verified). Reviewer audits (`learning/reviewerAudit.ts`, on main) are reviewer reruns over stored
text too and still run online; they are not a dev check or plant run, so they were left out of `runOverStoredText`.

**Flaky test seen.** `test/web/you.test.tsx` > "Edit then Accept posts the edited text…" failed once in a full run
(run 2 of 4) and passed in 5 runs alone, 3 runs of `test/web` with `test/core/flows` and 2 more full runs; it is on
main (user persona) and untouched here. Not fixed: the failure output was not kept and no run reproduced it.
`test/core/flows/endToEnd.test.ts` passed in every run.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row (306
files, 3135 passed, 6 skipped each run).

### Council round 7 fixes

Each finding of the development council's round 7, with the commit that fixes it. Each probe was reproduced as a
failing test first; a test finding's tests were checked to fail with the rule removed. Where a rule had more than
one path, the fix is a choke point every path goes through.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F22 (blocking, reasserted) + test-value/F35 | `dc95100` | **Choke point `requeueTask`** (`research/outputs.ts`): the one way a task goes back to `queued` (stop, restart, a resumed task in `drainTasks`); it puts back what the task re-saved (`restoreResaves(…, {all})`) before flags reopen. **Snapshots are the last verified state**: a task saving over another task's unfinished re-save takes that task's snapshot (row and files), takes the files that task writes after it, and a pending save of an ended task kept in a snapshot takes the status that task ended with. Tests: stop then a failed retry (the verified persona and agent.md), a restart requeue, A/B both failing in both orders, A-B-A, B verifying, a created-then-resaved persona, competitors. Orchestrator ruling added to the exceptions list. |
| privacy/F10 (blocking, reasserted) | `d6ece1a` | **In the export's exclusion** (`uploadExposure` → `exposedCaptures`): an artifact is an output of an exposed task when a capture by an exposed run or task created its row or wrote a label the row serves, so `flagServesUpload`, the export, the bundle and `LessonPrivacy` all treat it so (§12: an exposed task's output is treated like an upload-derived artifact). Tests: the flag is upload-derived; its reason is out of the default export and both bundle levels; a later exposed capture whose labels the row does not serve leaves it public. |
| privacy/F15 (blocking, reasserted) | `37428ea` | **`fencedRecommendation`** (`market/panelRounds.ts`): redacted title and summary in an evidence fence, labelled untrusted in `persona_panel.md`; used by the panel, `personaReadInput` (so the flip check's reads, paraphrase included) and the stakeholder reads. Test: an injected sentence is inside the fence and a password is gone in the production read and every flip read. |
| privacy/F16 | `ef1d8ff` | `wrong_subject` takes names only from public tree entities (not upload-only, not blocked) and usable competitors whose row, task and entity pass, plus the subjects of the task's review slice. Audit: every other mutator takes text from the field or a fixed bank. |
| correctness/F2 (reasserted) | `036cf03` | `flowRecaptures` keeps one latest checked capture per step across the scheduler's captures and the flow's re-walks, ordered by the Decision that recorded them. Tests: both orders. |
| correctness/F7 (reasserted) | `e6ee0c2` | `lostTokens` compares capitalised words as multisets, leaving out a function word starting a sentence; a common verb starting one is excused only when the word stands in both texts as often in any case. The paraphrase prompt asks to keep capitalised words. |
| correctness/F19 (reasserted) | `c74436d` | `historyEstimate` is `meanRunCostUsd` over the kind's runs (`usageTotals`: computed cost, else CLI-reported). |
| privacy/F17 | `79879b4` | **`flagEventForExport`**: a flag action leaves the app (export and bundle) with its feedback fields, `beforeJson {flagId, status}` and the id fields of `afterJson`. The bundle's `with_texts` level carried the chain too. |
| test-value/F36 | `6f5fcdb` | Two models of one role: the meter and `historyEstimate` price each by its own runs (fail with a role-only key). |
| test-value/F37 | `27a91a4` | A password in the summary is not in the paraphrase run's prompt (fails when the summary is read unredacted). |
| test-value/F38 | `dc95100` | The "restores nothing" test is deleted. |
| correctness advice (round sections) | `79068e7` | **`councilRoundSections`**: the round note and earlier issues, one builder for `councilStep`, the replay and each council member's plant review in the plant's round. |
| correctness advice (budget at start) | `1e71b3c` | `RunOptions.mayStart`, asked once a run has its worker slot and before it is recorded (`RunRefusedError`); a plant review passes its cap check, so a plant whose budget was spent while it waited ends skipped with no run and no review row. |
| acceptance follow-up | `523b299` | `docs/dev-checks.md`: the paraphrase is offline, reads the redacted summary in a fence, picks a provider that can run offline or falls back to reordering. |
| acceptance question | `8354825` | `servedPlantDetail`: before, after, reason and each issue's description, `where` and `evidence` through `servedLine`. |
| flaky test | `109b15c` | `runLeftovers` "a timeout kill": idle timeout 2 s (was 400 ms, armed at spawn, raced the fake CLI's boot under load). Not reproduced. |
| docs | this section's commit | The exceptions list (F22 ruling, the panel prompt). |

**Behaviour changes on existing tests.** `persona_panel.md` has a new prompt version (`6b2497b0`, was `d6358177`)
and the panel run hashes in `personaReadInput.test.ts` moved; `panelSeats.test.ts` renders the fenced
recommendation. `lostTokens` now refuses a paraphrase that swaps a sentence's opening verb ("Drop" -> "Remove",
"Cut" -> "Bring") or capitalises a plain word ("Pricing:"); those expectations list the words, and the flip
fixtures keep "Cut". No other existing expectation changed.

**Checked, left as designed.** A council plant's verdict still merges its members as round 1 (§3.4 rule 3); only
the prompt sections follow production's round. `endToEnd.test.ts` (flows) passed in every run here; no cause found.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row (306
files, 3167 passed, 6 skipped each run).

### Council round 8 fixes

Each finding of the development council's round 8, with the commit that fixes it. Each probe was reproduced as a
failing test first; a test finding's tests were checked to fail with the rule removed (each competitor-row check,
the slice filter, `mayStart`, the drain requeue and the label write, one at a time). Where a rule had more than one
path, the fix is a choke point every path goes through.

**Orchestrator ruling (correctness/F7, final approach).** Stop excusing anything. A paraphrase is accepted only if
every capitalised token of the summary (case-sensitive, counted as a multiset, sentence openers included, no starter,
verb or function-word exemption) appears at least as many times in the paraphrase, plus every number and id;
anything else falls back to reordering (the spec allows the fallback: correctness over paraphrase yield). The
paraphrase prompt tells the model to keep sentence openers and every capitalised word unchanged, so yield stays
reasonable. `VERB_STARTERS` and similar lists are removed.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F22 (blocking, reasserted) | `a7bb986` | **`keepBeforeResave` replaces, never ignores**: a save over an item the task does not own drops what the task kept and takes the owner's snapshot (a live task that keeps one) or the row as it is now (verified, ended, or a creator's pending save); the module comment has the state table. So a restore returns the newest verified state at the time of the task's first overwrite of that state (A saves, B saves, B verifies, A saves, A fails: B's item). A kept row that is the task's own earlier save takes the item's status now (never `pending` after its task ended). Tests: every interleaving of two tasks (A saves once or twice, B once, each verifies or fails) against an oracle that knows nothing of snapshots, for personas (row, agent.md, versioned file) and competitors, 128 orderings; a created item saved A-B-A. |
| correctness/F22 follow-up + test-value/F43 | `e9098f3` | **Resolution from the final row**: a competitor is `revised` only when the task's verified save differs from the values before its first change (`previous` of its first revision), else `kept`; a row it does not own stays open unless its last save was an unchanged re-save; a persona needs the task's verified save. Tests: a revision dropped in round 2 leaves the flag open; a change and a change back is `kept`. F43: `drainTasks` puts back what a task it requeues re-saved before the task runs again (fails when the requeue bypasses `requeueTask`). |
| privacy/F10 (blocking, reasserted) + test-value/F39 | `afe2934` | **Choke point `ArtifactStore.writeLabels`** (migration 37, `artifact_label_writes`: run, task, field, value hash, never text): the one writer of an existing row's served labels (the private replace, the empty-description fill, `setDescription` for `describe_artifact`); the row insert records its labels too. Grep: no other writer of `artifacts` labels (`backfill.ts` and the migrations set upload bits only). `exposedArtifacts` (was `exposedCaptures`) reads label writes and, for rows before migration 37, capture rows. Tests: `describe_artifact` by an exposed run (the flag's reason is out of the export and both bundle levels) and by a public run; F39: a later exposed capture filling an empty description, one whose description the row does not take, the created-only case, the private-label replace. |
| privacy/F15 (blocking, reasserted) | `53c610a` | **Choke point `fencedRecommendation(store, workspaceId, label, text)`**: the one renderer of recommendation text into any persona prompt (redacted, fenced). The first read, `roundPart`'s two texts (current and the stored text read before, so the baseline too), stakeholder reads and the flip reads (`personaReadInput`) use it. Test: a tree password in the first and the changed text never reaches a round 1 or round 2 prompt of any persona or the baseline. |
| privacy/F16 (blocking, reasserted) + test-value/F40 | `2c2d122` | **The export's exclusion is the one test of public for a name**: `entityIsUploadOnly` takes which records do not attest (default upload-derived), and `ExportExclusion` counts an entity attested only by records it excludes (upload-derived, exposed outputs, or citing one) as an exposed output; `treeSubjects` asks `LessonPrivacy.blocked` only. Tests: the probe (blocked; public once a public fact names it). F40: a name only the review slice has, public and upload-derived; each competitor-row check (not usable, blocked, a withheld task, an entity that is not public). The tests read the name pool through `nextSubject`'s alphabetical pick. |
| privacy/F18 (blocking, new) | `34400d5` | `paraphraseSummary` returns `{ fallback }` with classes only (lost an id, lost a number, lost a capitalised word, added a capitalised word, no text, no offline model); stdout and the JSON print nothing else. Audit: the replay report and the cases manifest hold ids, verdicts, counts and the budget stop line; the flows report's `unavailable` named the persona's slug and the seat's provider text and is now `seat unavailable`. Tests: `flip-check --real --json` with a paraphrase that loses and adds tokens; a flows group whose seat cannot start. |
| correctness/F7 (major, reasserted) + test-value/F42 | `a78f650` | The ruling above. Kept (as strict): round 5's refusal of a capitalised word the paraphrase brings in. Lost tokens are ordered by their word-bounded position. Tests: Make/Zapier with every verb both ways, a compound subject, 'Make can export reports. We can make backups.' -> 'You can make exports...', 'Next charges 5 pounds.' -> 'It charges...', function words and verbs opening a sentence, a faithful paraphrase that keeps every capitalised word, repeated names, the prompt's wording. |
| correctness/F2 (major, reasserted) | `08d0b46` | `flowRecaptures` orders a re-walk's capture by its task's last review (when it became checked) and a scheduler capture by its Decision; bytes (sha256) that raised a flag at a step never raise a second flag or `evidence_changed` outcome. Tests: the probe (one flag, still open, nothing created or closed after the re-walk verifies); the same bytes again later under another id. |
| test-value/F41 | `61e41d2` | A council member that waited for its worker slot while the budget passed 90% is refused at its slot: the plant ends skipped naming it and only member a's plant run exists. Fails when the member's run gets no `mayStart`. |
| ui/F13 | `47386b5` | `resolvedText` and `replacedItem` word a resolution by its action: "Walked again: still the same flow", "Walked again: revised", "Walked again from …". |
| acceptance/F4 | `578c581` | Spec §3.2 `wrong_subject` row: public names only, by the export's exclusion. |
| test-value questions | `a7bb986`, `41f70b0` | `copySnapshots` at restore time was unreachable after F22 (the owner takes the snapshot, files included, at its save) and is removed. The review queue names an item whose own link is withheld "an item you can't see here" (`itemName`), open and resolved rows. |
| docs | this section's commit | Spec §7 (migration 37, the newest-verified rule), §8 (label writes, entity names, dev-check reports); the exceptions list. |

**Behaviour changes on existing tests.** The migration order test names migration 37. `resolve.test.ts`: the
competitor revision fixture saves the row as the task would (the resolution reads the row). `storeWiring.test.ts`:
a fact the upload-exposed run saved no longer attests "Project Falcon" for the export; a fact of a run that read no
upload does. `roundPart` takes the store (its unit test opens one). `lostTokens` expectations follow the ruling
(a function word or verb opening a sentence counts, the case counts); the flip fixtures' paraphrases keep their
sentence openers; fallback reasons read as classes (`lost a number`, `no offline model`). No other existing
expectation changed.

**Checked, left as designed.** An entity whose only references are not usable yet (an unverified competitor) is
still not upload-only for the export, as before; `wrong_subject` takes a competitor row only when it is usable. A
re-walk back to the version's own bytes (A, then B, then A again) still raises a flag for the second A: those bytes
never raised one at the step.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row (308
files, 3313 passed, 6 skipped each run).

### Council round 9 fixes

Each finding of the development council's round 9, with the commit that fixes it. Each probe was reproduced as a
failing test first; a test finding's tests were checked to fail with the rule removed (directness and comparison in
`competitorResolution`, one at a time; the member run's `mayStart` for F41; the re-walk ordering and the byte dedupe
of F2, one at a time). Where a rule had more than one path, the fix is a choke point every path goes through.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F22 (blocking) | `e41fa3d` | **Choke point `store/stagedFiles.ts`** (`writeFileOnCommit`, `removeFileOnCommit`, on `Store.afterCommit`): a file a row describes is staged next to it inside the transaction (a failed write still rolls it back) and renamed into place only once the transaction commits; a rollback removes the staged file. `writeAgentMd` and `restoreResaves` write only through it. `resumeInterrupted` ends with `reconcileAgentMds` (the active agent.md is what the row compiles, the row's versioned file exists, a later versioned file is removed). `agentMdOf` compiles from the row (`compilePersonaMd`), never the file. Tests: an injected COMMIT failure (row, active and versioned files and snapshots as before, no staged file left), a crash after the save committed (the requeue at boot), a crash after a restore committed (boot rewrites the file; the panel reads the verified text before that). |
| privacy/F10 (blocking, reasserted) + test-value/F44 | `c1d441f` | **Sticky upload bit `keepServedUploadBit`**: every served chain (`servedChains`, the flags route) and every action on a flag (`dismissFlag`, `resynthesizeFlag`, before the event is recorded) sets the flag's bit once its chain serves excluded text; it is never cleared. `exposedArtifacts` stays a current-label rule, so the artifact is public again for unrelated exports. Tests: the probe (served, then acted on after the replace; and acted on while the caption stood) on the default export and both bundle levels; a flag that served only public text is exported. F44: P saves, E fills the description, P replaces it through `describe_artifact`: the artifact is public again. |
| privacy/F16 (blocking, reasserted) | `b4f8810` | **`EntityReference.writers`**: a capture reference carries its run and task, and an edge whose source is an artifact gives one reference per capture that named the edge's entity; `entityUploadStatus` judges the writers with the record under the export's exclusion. Audit: facts, competitors, personas, hypotheses, flows and review mentions are outputs of their task (the exclusion judges the row); edges from a fact, competitor or hypothesis follow their source row; an entity a run created with no reference is upload-only (fail safe). Tests: the probe with and without the `has_flow` edge; a public capture naming it makes it public. |
| correctness/F2 (major, reasserted) | `d62b02b` | `flowRecaptures` orders a verified re-walk by `verifiedOrder` (the last Decision recorded by the time every run of its task ended, so a reviewer still running after `submit_review` counts), and a capture whose bytes a flag at that step was raised for (any status, any earlier sweep) keeps that flag's key. Tests: the probe (one flag, one `evidence_changed` outcome, nothing created or closed after verification); a dismissed flag's bytes read again in another order. |
| correctness/F7 = acceptance/F5 (major) | `6a33e1e` | `paraphraseChanges` takes ids, numbers and capitalised words through one multiset difference of whole tokens (`missing`), compared exactly. Tests: a repeated number changed once, a duplicate id dropped, an id replaced by a longer id (both ends), a number inside a longer number, the same tokens in another order. |
| correctness advice (plant revalidation) | `fd27227` | Migration 38 (`planted_defects.field_sha256`). `plantedOutputChanged` (the same item, owner task and field value) is asked before the plant and in every run's `mayStart`; a change ends it `skipped` with no run. `plantableFields` reads each output's fields through `outputFields`, which the check reuses. Tests: a verified re-save by another task, a changed field, a deleted item, an unchanged plant. |
| test-value/F45 | `90c82b0` | A verified save that changes only directness, and only comparison, resolves `revised`. |
| test-value/F46 | `ab2e44a` | The two `toBeDefined` assertions are gone; the second test checks each flag's flow and cited screenshot. |
| test-value question (resynth status checks) | `d560622` | Unreachable, removed: `itemResolution` runs for a verified task only, and `applyTaskStatus` ends with `restoreResaves`, which gives every persona or competitor the task owns that did not end verified the row of another task (a flagged item exists before its task, so its first save keeps another task's row). |
| ui/F14 | `d1d29ad` | `stillHoldsLabel(f, open)` adds the cause when another open flag cites the same fact or screenshot, and "1 of 2" when that one has the same cause too. |
| ui follow-up (stale date) | none | Not reachable: `freshness().since` is `lastConfirmedAt ?? firstSeenAt ?? createdAt`, and `createdAt` is a required string of every finding, so a `stale_since` link always has its date. |
| acceptance/F6 | `a2c8b34` | One doc comment for `NewCapture` (with its fields) and for `FlowFlipGroup` (back on the type, naming `unavailable`); `flowRecaptures`' comment follows the F2 fix. |
| test-value follow-up (F41 timers) | `09fbdb7` | The test wraps the supervisor's worker semaphore and awaits the moment a run queues after member b's script was picked; no timers. |
| docs | this section's commit | Spec §7 (the agent.md rule, migration 38), §8 (references by writer, the sticky flag bit); the exceptions list. |

**Behaviour changes on existing tests.** The migration order test names migration 38. `round.test.ts` (flows): the
persona whose agent.md cannot be built now has a profile field that is not text (the old fixture, an agent.md path
under a regular file, no longer fails: the system prompt is compiled from the row and the file is not read). The
review-queue test of two flags on one fact pins the new "Still holds" labels. No other existing expectation changed.

**Checked, left as designed.** A file write that fails after its commit (the rename) is thrown to the caller after
the row is durable; boot puts the file right. Store-level `afterCommit` callbacks of a nested transaction run when
the outermost one commits.

**Flaky tests seen.** One full run (of seven) failed `test/desktop/server.test.ts` > "fails the port when none comes
in time" (a 300 ms port timeout, on main, untouched here); another failed two `flip-check (the script)` tests and
`tools.test.ts` > "save_artifact file_path" while other test suites ran on the same machine. Each passed alone (5 runs
of the desktop test, 3 of the others) and in the five full runs after; the failure output was not kept. Not fixed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green five times in a row
(309 files, 3336 passed, 6 skipped each run).

### Council round 10 fixes

Each finding of the development council's round 10, with the commit that fixes it. Each probe was reproduced as a
failing test first; each new test was checked to fail with its rule removed (the slot gate of a single reviewer and of
a council member, one at a time; `endedAs`; the versioned-file write of `reconcileAgentMds` and the staged writes of
`restoreResaves`; the fill clearing and the replay's record; the attested-name filter, the merge's exclusion and the
rename's re-key, one at a time; the `audit_id` filter of migration 41's backfill; `keepServedUploadBit` in
`resynthesizeFlag`). Where a rule had more than one path, the fix is a choke point every path goes through.

| Finding | Commit | What changed |
|---|---|---|
| correctness/F23 = privacy/F19 (blocking) + test-value/F49 | `16a4af8` | **Choke point `plantStillEligible(deps, plant)`**: the selection's predicates (`taskBlock`: private type, blocked, a valid passing review; `outputBlock`: current output, verified, not excluded by the user, not blocked by the export's exclusion, current version, segment persona) run again on the store as it is, then the owner and the planted field. Asked before the plant and in every run's `mayStart`; `plantedOutputChanged` is gone. Tests: a cited artifact reclassified upload-derived and an exposed confirming walk filling a flow expectation, at the first gate; the cited artifact at the worker slot, single reviewer and council member b; a task no longer verified; a finding the user excluded. |
| correctness/F22 (blocking, reasserted) + test-value/F50, F51 | `0ac7a28` | `restoreResaves` takes `endedAs` per save: `applyTaskStatus` passes `isCurrentOutput` (the rule of `currentOutputIds`, now shared), so a save of the owner another task keeps ends with the owner's outcome only when the final deliverable kept it, else `superseded`. The exhaustive ordering test gains `A>` (A starts a later round, so a save before it is dropped) on a verified item and on an item A or B creates: 768 more orderings, 16 of them failed before. F50: boot writes a missing versioned agent.md from the row; a COMMIT failure during a restore leaves the row and files of the unverified save, and the next restore puts both back. F51: the crash-after-save test is removed (the requeue writes the snapshot's bytes back whatever the reconcile does). |
| correctness/F24 (blocking) | `c6e629c` | Migration 39 (`flow_task_confirms`). A walk that confirms a version another task verified writes its expectation fills at once (its friction and its reviewer read them) and records them; its confirmation (`confirmCount`, `lastConfirmedAt`, `isPrimary`, the other variants' primary flags) waits. **Choke point `settleFlowConfirms`** (from `applyFlowStatus`, `retireExperimentOutputs`, `requeueTask`): verified applies the confirmations, anything else clears the fills. A replayed `save_flow` fills the same way. A version the walk owns, or one nobody verified, follows the walk's task and is confirmed at once. Tests: failed, unverified, requeued and experiment walks leave the version and the other variant's flag as before; verified applies them; a replay's fill goes on failure. |
| privacy/F16 (blocking, reasserted) | `af0b26b` | Migration 40 (`entity_reference_names`): a merge records, for each reference it moves, the name key it attested (`keepAttestedNames`; a swap records the survivor's own too); `entityUploadStatus` counts a reference toward a name only when it was written with it; a rename carries the previous name's references to the new one. `mergeEntities` and `renameEntity` judge names, aliases and `uploadRefs` by the export's exclusion (`exportExcluded`). `artifactIdsIn` moves to a leaf module (`evidence/artifactIds.ts`) so the knowledge store imports the export without a cycle. Tests: the probe (an exposed-only survivor merged with a public loser: `wrong_subject` and the default export's `entity_merge` event), a name public at the merge whose own reference is exposed later, a rename after a swap. |
| privacy/F15 (blocking, reasserted) | `c643d06` | **Choke point: the redaction itself** (`redactSecrets`, under `redactServed` and every other redactor): a secret matches with any run of the characters a fence strip removes between its characters (`store/fenceChars.ts`, the one source for `stripFences` too), so no strip after it can rebuild one. See the disagreement below. Tests: eight splits through `redactServed`, `stripFences` and `fenceEvidence`; a split password in a round 1 and a round 2 persona prompt; in a flow step's action, observation and expected text. |
| correctness/F2 (major, reasserted) + test-value/F48 | `d0625ae` | Migration 41 (`tasks.verified_seq`, set by a trigger on the status transition to verified: the rowid of the last Decision then). `verifiedOrder` reads it; a task with none counts from its last review. Tasks verified before the migration are dated by their own runs (`audit_id IS NULL`). Tests: the probe (a plant run of an earlier re-walk back to the version's own bytes ends after a scheduler capture: nothing created or closed); F48 (that re-walk recorded before the capture and verified after it raises a flag, which only the verification order gives); the backfill. |
| correctness/F7 (major, reasserted) + test-value/F52 | `6bfbc7b` | Whole tokens never start or end next to a letter, digit or underscore of any script; words are `\p{L}`-based, capitalised by `\p{Lu}`; a number keeps its sign (`+`, `-`, `−`), and a word with a digit is a token of its own; an id takes its underscore suffix. Tests: Élan -> du, -5 -> +5 and -5 -> 5, 12 -> x12 and x12 -> x13, fnd_Abc123 -> fnd_Abc123_suffix both ways; F52: 1,200 vs 1200 both ways. |
| acceptance/F7 (advice) | `44f73db` | Not taken, see below; a test pins a rescoring of every area as `revised`, and spec §4.4 says how each item's near-repeat is judged. |
| test-value/F47 | `2c4d1da` | Re-synthesize pressed while an exposed run's caption stood, then a public run replaced it: the press's reason is out of the default export and both bundle levels. Fails without `keepServedUploadBit` in `resynthesizeFlag`. |
| ui/F15, ui/F16 | `3fcce77` | The section always has its heading ("Evidence changed", and "Nothing is flagged now." when only resolved items are listed; `sectionHeading` in `logic/evidenceFlags.ts`). The panel renders next to the badge's span, not inside it. |
| acceptance/F8, acceptance/F9 + docs | `a8e5ae6` | Spec §7 intro: migrations 34 to 41; §3.8 rule 6: the review queue leaves plant Decisions out by `plantRunIds` (a tagged audit Decision stays ratable with an `[audit]` label); §7 migrations 39 to 41 and `plantStillEligible`; §5.1, §4.4, §8. |
| test load | `a989e8c` | The ordering tests keep their database in memory (`researchSetup({ memoryDb })`): the 897 on-disk stores pushed the I/O-heavy dev-check script tests past 5 s in 2 of 4 full runs. |
| docs | this section's commit | This section. |

**Disagreements.**
- privacy/F15: the fix is not a `safeServed` wrapper at each call site. The class is wider than the fence-and-redact
  callers: text redacted on save and fenced later by another module (stakeholder statements, persona adjustments, the
  retrieval log, ingest before chunking, `servedLine` before `fenceEvidence`) meets a strip too, and a wrapper leaves
  every such path to be found. The one function all of them pass through is `redactSecrets`; matching a secret across
  interleaved fence characters there closes the class, and redacts the original as before (the plain match is the
  pattern with no gap). Strip-first would also drop part of a secret that itself holds `<<<`.
- acceptance/F7: a competitor's `comparison` is four 1-5 scores (`CompetitorComparison`), not text. Word similarity
  (`issueSimilarity`, Jaccard of word sets) of `pricing 3 onboarding 3 ux 3 features 3` and the same with every 3 a 4
  is 4/6 = 0.67, at or above `REPEAT_SIMILARITY` (0.6), so a rescoring of every area would resolve `kept`. The exact
  comparison stays; the test shows the similarity it would have used.

**Behaviour changes on existing tests.** The migration order test names migrations 39 to 41. `flows.test.ts`: a
confirming walk of another task's verified version counts once that walk verifies (the confirm-count, primary and
ranking tests end the walk verified first). `evidenceFlags.test.tsx`: the review queue section with only resolved items
shows the "Evidence changed" heading. No other existing expectation changed.

**Checked, left as designed.** A provisional fill by an upload-exposed walk leaves the step's upload bit set after the
fill is cleared (the bit is sticky, migration 34; fail safe). A failed walk's fill is cleared even if another walk
confirmed meanwhile with the same expectations (that walk filled nothing, the step had one). `redactRange` and
`stripSecretTail` still match plain secrets: they serve chunk text, which ingest stores fence-stripped. A user's rename
keeps attesting the new name with the references of the old one.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row after
the last commit (309 files, 4135 passed, 6 skipped each run). Two earlier full runs failed only dev-check script tests
on their 5 s timeout (`flip-check (the script)`, `replay-prompt (the script)`, `copyDataDir`, `--with-plants`), each
passing alone; the test-load commit followed.

### Council round 11 fixes

**Orchestrator direction (structural, the class of rounds 8 to 11).** Several findings had one root cause: upload
provenance decided once at write time (a stored bit) while a run or task can be classified upload-exposed later (an
upload of bytes identical to what it read, a prompt read judged later). The rule for this branch's new data: store
who wrote served text (the run and task per piece: a flow step's expected text, an artifact's labels, what a flag's
chain served, the references attesting each entity name, merged aliases), and decide upload status at read or export
time from those writers through the export's one exclusion rule (`uploadExposure`, `LessonPrivacy`). A stored bit
stays only as a sticky "true" shortcut, never as a reason to treat something as public. One sweeping test covers the
class: each surface written while public, its writer classified later (through a tool read and through a prompt
read), then the default export, both bundle levels, the reviewer prompt and the plants' check treat it as
upload-derived.

Each probe was reproduced as a failing test first. Each test that binds an existing rule was checked to fail with the
rule removed: the verification tick in the sweep's sort (F2); the still-current guard of `settleFlowConfirms` and the
verified check of `provisionalOwner`, one at a time (F54); the exclusion of `renameEntity` (F53); the old merged-row
rule, alias membership (F16). The sweeping test fails on 6 of its 10 cases against the round 10 code (the flow, flag
and alias surfaces; caption and name were judged by writer since rounds 8 and 9).

| Finding | Commit | What changed |
|---|---|---|
| privacy/F1 (orchestrator) | `7705cff` | Migration 44 (`flow_steps.expected_run_id`, `expected_task_id`; older rows name the version's task). Every write of expected text names its writer; `itemIsUploadDerived` judges the writing run now (expand, reviewer prompts, briefs), and `uploadExposure` adds a flow whose expected text an exposed run or task wrote (`exposedFlowExpectations`), so `LessonPrivacy` and the plant gate follow. `runIsUploadExposed` takes the path being resolved (the writer may have read the flow). Tests: a confirming walk's fill and a new version, public when written, the writer's read classified later; another run of the writing task classified later; the backfill. |
| privacy/F10 (reasserted, orchestrator) | `2911f7c` | Migration 45 (`evidence_flag_served_writers`). `keepServedUploadBit` records, per flag, the writers of the labels its chain serves when served or acted on (`artifactLabelWriters`; the task of a finding, flow or item); `flagServesUpload(store, flag, excluded)` judges them with the export's exclusion. `exposedArtifacts` reads the same `artifactLabelWriters`. Tests: acted on while the caption stood, replaced, writer classified later; served then replaced then acted on; a chain that never served the caption keeps its reason. |
| privacy/F16 (reasserted, orchestrator) + test-value/F53 | `c0c8f93` | Migration 46 (`entity_alias_attestations`). `nameUploadStatus` judges any name of an entity (its name, an alias, a merged row's name) by the references written with it; a rename keeps those of the previous name, a merge moves them. The export judges every name a merge or rename event carries (`entityEventCause`); `entityNames` marks an alias nothing public attests. Tests: the probe (loser public at the merge, its only source classified later: the alias and the event leave the export); a rename's alias; a card's alias; F53: a name only an exposed task attests, renamed then merged, never reaches the survivor's aliases. |
| class test (orchestrator) | `5d670fe` | `test/core/knowledge/writersClassifiedLater.test.ts`: five surfaces by two classifications. |
| correctness/F23 = privacy/F19 (blocking) | `e520328` | `plantStillEligible` asks `overlayBlock`: a `wrong_subject` replacement name must still be a public subject of the tree or the slice, a `wrong_citation` id must still be in the slice (one `mutatorContext`, the selection's too). `runReplay` and `replayPlan` gate each plant case before both arms; an ineligible case is `skipped` with its class of reason, runs nothing, counts nowhere, and the script prints it. Tests: the probe (the replacement name's only source classified after the pick: skipped, no run); a citation outside the slice; a replay with one ineligible plant case. |
| correctness/F24 (blocking, reasserted) + test-value/F54 | `488f19c` | (a) A replayed `save_flow` that confirmed stages the confirmation again when the walk is still at work and has none waiting (a requeue cleared it). (b) Migration 43 (`flow_task_fills`; `filled_seqs` moves there, off the steps): provisional fills are per walk, the walk's `save_flow` result reads them (`flowSteps(store, flowId, taskId)`), a verified walk's rows fill the steps that still have none (first verified wins), a walk that does not verify takes only its own rows. F54: a replaced version never becomes primary when the walk verifies; a version nobody verified is taken over and confirmed at once. Tests: both probes, two verified walks, the backfill. |
| correctness/F2 (major) | `ed1bd04` | Migration 42 (`tasks.verified_tick`, max + 1 in the transition's statement, unique index; older rows ticked by `verified_seq`, then row). The sweep sorts by (`verified_seq`, `verified_tick`). Tests: the probe (W1 saved first back to the version's bytes, W2 saved new bytes, W2 verified first: both flags); ticks unique and new on a second verification. |
| correctness/F7 (major) | `185918a` | `paraphraseChanges` NFC-normalises both texts; numbers use `\p{Nd}`; words take `\p{M}` after each letter; token boundaries count marks. Tests: Arabic-Indic digits changed, decomposed accents changed, composed vs decomposed of one word. |
| acceptance/F2 (reasserted) | this section's commit | The exceptions list names rounds 10 and 11. |
| acceptance/F10 | `936b4c9` | `docs/flows.md`: when a re-walk's confirmation counts, how a provisional fill waits per walk, expected text judged by its writer. |
| test-value/F55 | `dbbee28` | The acceptance/F7 test is deleted. |
| ui/F17 (minor) | `00d33c7` | The evidence panel's button row wraps (`row wrap`). |
| docs | `19e04e5` | Spec §5.1, §6.1, §7 (migrations 42 to 46; 34 and 39 as they are now), §8 (the rule of the round). |
| gap: a finding citing an exposed caption (orchestrator) | this row's commit | `citesExposedOutput` follows a finding's evidence as a citation edge, so `ExportExclusion.has` (and through it `LessonPrivacy.blocked`, `taskCitesExposedOutput`, `flagServesUpload`, the entity attestations and the export's own lines) excludes a finding that cites an artifact whose served labels an exposed run wrote, judged by writer at check time, like a finding citing an upload by its stored flag. Every "is this public" consumer goes through that one predicate: plant candidates, `plantStillEligible` (start gate, worker slot, replay), `treeSubjects`/`sliceSubjects` (`wrong_subject`), lessons evidence and notes, the retro digest, persona and user-persona learning, the feedback bundle, the flag chain and sweep. `wrong_citation` draws only from the review slice the reviewer already reads, so it brings in nothing new. Tests: plant candidates and the start gate, each with the writer exposed when it wrote and classified exposed later; the sweeping test checks the finding too. |

**Disagreements.** None on the findings. Two calls of mine:
- correctness/F2: `verified_seq` is not made strictly increasing itself. It is the rowid of the last Decision at the
  transition, which places a verification among scheduler captures (their Decisions' rowids); a max + 1 in the same
  number space would collide with the next Decision's rowid. The strictly increasing, unique value is
  `verified_tick`, and the sweep orders by the pair.
- privacy/F16: an alias with no recorded attestation (a merge before migration 40, a rename before 46) is judged
  upload-only, fail safe like an orphan entity. On existing data this marks such aliases `[upload]` on cards and
  takes old merge and rename events naming them out of the default export (listed in the exceptions). The other
  choice, keeping them public, is the "stored marker as a reason to be public" the direction rules out.

**Checked, left as designed.** A reader shown an exposed task's output is not exposed by it (the §12 bound), so the
reviewer prompt check covers the flow surface, whose writer run is judged at read time; captions and names are judged
at export time. (A finding citing an artifact whose caption an exposed run wrote is now blocked itself, see the gap row
above.)

**Behaviour changes on existing tests.** The migration order test names migrations 42 to 46. `rewalk.test.ts`: the
migration 41 backfill test stops before migration 41 by finding it, not by position. `expectations.test.ts`: the
round 10 tests read a provisional fill as the walk's (`flowSteps(store, id, walkId)`), and the upload tests of a
confirming walk verify the walk before the fill is the version's. `candidates.test.ts` (the gap row): the clean finding
of "leaves out every output of a task that privacy blocks" moves to the child workspace, since in the root its page
deduped to the artifact the exposed run created and so it is excluded now (the export already left out its task's
judgments). No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, `npx vitest run` green twice in a row
(310 files, 4170 passed, 6 skipped each run). After the gap row: 310 files, 4174 passed, 6 skipped.

### Council round 12 fixes

Each probe was reproduced as a failing test first, and each test was checked to fail with its fix removed (for
F24 and F2, each of the three pieces one at a time: the resolution, the sweep's filter and the recorded retry; the
experiment-arm rule separately).

| Finding | Commit | What changed |
|---|---|---|
| test temp hygiene | `a92800d` | Every vitest run keeps its temporary files in `<os.tmpdir()>/bif-test-<pid>-<time>/` (`test/globalSetup.ts`), with `TMPDIR`, `TMP` and `TEMP` pointed at it before the workers start. Each test file works in an `f-*` folder of its own (`test/setup.ts`), measured into a ledger and removed after the file; the teardown logs the run's usage and removes the run folder. `test/tempRoot.ts` refuses to remove anything that is not a run folder or a file folder of it, and never follows a link. Every test, fixture and script makes its folders under `os.tmpdir()` (the fixed `/tmp/...` paths in tests are strings that are never written). `docs/setup.md` says how. Tests: `test/tempRoot.test.ts` (setup and teardown, the ledger, the refusals, links to outside left alone). |
| correctness/F25 (blocking, crash) | `a84479e` | **One walk (`knowledge/provenanceWalk.ts`)** threaded through `itemIsUploadDerived`, `runIsUploadExposed`, the entity name rule, `entityReferences` and merge suggestions: each node computed once per walk, a node reached again while in progress counts as not derived yet. Before, `entityReferences` and `runIsUploadExposed` started fresh traversals, so a card read followed by `save_flow` with an expectation for that competitor recursed until the stack ran out. Tests: `provenanceCycles.test.ts` (the probe through every entry point, an upload on the cycle still reaching every record, a two-run cycle). |
| correctness/F24 (blocking) + correctness/F2 (major) | `e88d505` | Migration 47 (`tasks.requeued_seq`, a trigger on the return to `queued`). **Choke point `flows/savesInEffect.ts`**: a task's `save_flow` records are in effect only after its last requeue, and never an experiment arm's. A Walk again flag resolves `kept` only from such a confirmation; the sweep reads only such records' screenshots. A duplicate whose latest record is abandoned is recorded again with the retry's screenshots (`replayOf`), once per attempt (`findReplays`). Tests: `requeuedWalks.test.ts` (both probes, a retry that confirms again, the retry's own screenshots flagged, an experiment arm, one record per attempt). |
| correctness/F23 (blocking) | `db484ae` | `runReplay` gives each run of a plant case `mayStart` with the plant gate (`plantCaseBlock`), asked when the run has its worker slot. A refused run skips the whole case for both arms: the verdicts counted for it are taken back and the row keeps the class-only reason; the old arm's cost stays in the usage. Test: the task is classified upload-exposed while the old arm runs; only that run starts. |
| correctness/F7 (reasserted) | `85df2b2` | A capitalised word is a whole token (no letter, mark, digit or underscore on either side, underscores inside it), capitalised when it or a part after an underscore opens with `\p{Lu}` or `\p{Lt}`; a word with a digit keeps its underscores as a number token. Tests: `ǅura` lost and `ǈubljana` added, `ACME` vs `ACME_foo` both ways, `x_ACME` vs `x_ACMF`, `v2_ACME` vs `v2`. |
| docs | this section's commit | Spec §7 (migration 47), §8 (the replay's per-run gate, the cycle-safe walk); this section. |

**Disagreements.** None. Calls of mine:
- F25: a node in progress counts as not derived, as the finding allows. On a cycle with no upload outside it that is
  the least fixed point (nothing derived). An upload anywhere on the cycle still reaches every record resting on it
  from every entry point (tested), because each top-level question walks from its own start.
- F24 and F2 share one rule. "In effect" is the requeue cut, not a stored copy of each settled confirmation: a requeue
  is what abandons an attempt (it clears the staged confirmations), and the retry's replay is now recorded, so the
  records after the cut are exactly the confirmations the verification settles. A task requeued before migration 47
  has no cut, as before.
- F23: a case refused mid-way is taken out of the tallies, but its old arm's run cost stays in `costUsd` and `runs`
  (it was spent).

**Behaviour changes on existing tests.** The migration order test names migration 47. No other existing expectation
changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, one `npx vitest run` green with the temp
root active (313 files, 4193 passed, 6 skipped, 57 s). The teardown logged `313 test file folder(s) held 2455.5 MiB
in all (largest 64.9 MiB); 0.0 MiB left at the end; removed.`, the run folder was gone afterwards, and no new `bif-*`
entry appeared in the system temp folder.

### Council round 13 fixes

Each probe was reproduced as a failing test first: against the round 12 walk the probe's `[B, U]` order, the shared
walk asked in every order, the merge suggestion through the cycle and the random graphs fail (the `[U, B]` order, F57
and the suggestion's walk binding pass there); the privacy/F1,
privacy/F16, F24 and F2 probes, `_ACME`, the two-action badge and queue row, the view badges and the failed count each
failed before their fix. Tests that bind an existing rule were checked to fail with it removed: the shared walk of
`suggestionUploadStatus` (stack overflow without it), the confirmation guard of a replay copy (a straggler run of an
ended task).

| Finding | Commit | What changed |
|---|---|---|
| test-value/F56 = correctness/F25 = privacy/F20 (blocking), F57 | `4e1a14e` | `provenanceWalk.ts` answers with the least fixed point: a top-level question is evaluated in passes, a cycle back reads the previous pass's value (`false` in the first), a `true` is settled at once, and a pass whose cycle-back reads all match its values is exact and settles every value. For items and runs that is plain reachability of a direct upload; the entity name rule is unchanged. Tests (`provenanceOrder.test.ts`): the probe in both read orders from every entry point (A, B derived, Zorblax upload-only, run C exposed, its finding excluded), one shared walk asked in every order, a merge suggestion through the cycle, F57 (a pure cycle is public), 72 random graphs (24 shapes by 3 read orders) against a brute-force reachability oracle, each flow asked alone, all in one shared walk in random order, and every writer run. |
| privacy/F1 (blocking) | `d54c566` | One predicate, `expectationWriterExposed(writer, {run, task})`: read time (`flowExpectationsUploadDerived`, so the reviewer prompt, `expand` and briefs) passes `runIsUploadExposed` and the new `taskIsUploadExposed` through the walk; the export (`exposedFlowExpectations`) its exposed sets. `tasksOfRun` is the export's run-to-task rule, read backwards by `taskIsUploadExposed`. Test: another run of the writer's task classified later makes the flow upload-derived in the reviewer prompt and `expand`. |
| privacy/F16 (blocking) | `a495086` | `EntityNameView.ref` for every served name: a merged row's id, or `entityNameRef` (`<entity id>#<name key>`, kind `entity_name`) for an alias on the entity; the card lists it in its header results and on the alias line whatever its status. `entityUploadStatus` resolves such an id to the name's own `nameUploadStatus`, so `itemIsUploadDerived` and the export's exclusion judge the served name. Test: a card served an alias backed by a capture, public at the read; the capture's artifact classified later exposes the reader and its task. |
| correctness/F24 (blocking) | `effd423` | `sameRelation`: a replay matches the relation and its target too (`confirms` X: a confirmation of X; `replaces` X: a version replacing X; no relation: a new flow, or an implicit confirmation only while its version is current). A copy of an abandoned record keeps a confirmation only when `confirmationInPlace` (a staged confirmation of this walk, or its own current version). Tests: the probe (v2 confirmed once, no v1 copy, v1's flag not kept), a straggler run of an ended task copies nothing, an explicit relation to the same version is still a replay recorded once. |
| correctness/F2 (major) | `5f1cf05` | Same fix: the retry's own save records its screenshots against v2. Tests: new bytes flag v2 (and nothing on v1); the control with v2's bytes flags nothing. |
| correctness/F7 (major), test-value/F58 | `bee71d1` | Capitalised words are maximal runs of `[\p{L}\p{M}\p{N}_]` (NFC), capitalised when a part between underscores opens with `\p{Lu}` or `\p{Lt}`; ids and numbers as before. Tests: `_ACME` lost and added; F58 `v2_acme` -> `v2` lost (it passed already, it binds the number rule). |
| acceptance/F2 (reasserted) | `1e17b8b` | The exceptions name round 12 (the retry's recorded replay, the `requeued_seq` cut) and round 13; the test temp root (`a92800d`) is listed as a deviation. |
| acceptance/F11 | `622efb4` | `docs/knowledge-store.md`: the re-walk records the sweep reads (after the last requeue, never an arm's, the retry's replay with its own screenshots, a retry confirming another version compared with that version). `docs/dev-checks.md`: ineligible plant cases skipped with a class of reason, asked before both arms and at each run's worker slot. |
| ui/F18 + ui follow-up | `ef8fc55` | `badgeOf` returns every queued action, one per task; the badge and the review-queue row render one `InProgress` each; `flaggedItems` lists an item with any queued or open flag. Tests: `badgeOf`, the queue row with two actions, the badge on Personas, Competitors, Hypotheses and the FlowDetail header. |
| test-value/F59 | `8cf7ce8` | The test is deleted. |
| ui/F19 (minor) | `0ee9f30` | `plantCounts` counts every `plantState`, `failed` included; the counts line adds "M failed". |
| test-value minors | `9ec435e` | A cycle through a merge suggestion binds its shared walk. `flowSavesInEffect`'s experiment-arm return is removed: its one reader resolves flags queued on the task a flag action creates, never an arm (the arm rule stays in `saveInEffect`, which the sweep asks and its test binds). |
| docs | this section's commit | Spec §4.5 (the queue keeps queued items), §8 (the walk's least fixed point, the one expectation predicate, name references); this section. |

**Disagreements.**
- Item 1, the design. The direction asked for plain reachability by an iterative search. The edges are not all "or":
  an entity name is upload-only when no public usable reference attests it (`nameUploadStatus`: one public usable
  reference makes it public), so plain reachability would mark every entity with any upload-derived reference
  upload-only and every reader of it exposed. That changes the round 3 to 11 entity rule, which tests pin (for
  example `entityUpload.test.ts`: "a public alias stays public", and the probe's own survivor, public with an
  upload-derived alias). So the walk computes the least fixed point of the same functions, which is reachability
  wherever the edges are "or" (items, runs, tasks: what the random-graph oracle checks) and keeps the entity rule.
  It is order-independent (the fixed point is unique), caches `true` at once and `false` only after an exact pass,
  the caching the direction allows. It stays recursive (each pass is a depth-first walk with a visited map): the
  graph is built by the existing resolvers, and rewriting each as an explicit edge list would be a second copy of
  the provenance rules.
- Item 3: the name reference is a new id form (`<entity id>#<name key>`) in `retrieval_events.result_ids`, not the
  attesting references. Logging the attesting records would expose a reader when any one of them is classified, while
  the name is upload-only only when none public is left, and would miss a reference written after the read.
- Item 4: a replay with no relation whose record was an implicit confirmation now matches only while that version is
  current. Before, it matched after the version was replaced too and returned the old confirmation.

**Behaviour changes on existing tests.** `entityUpload.test.ts` and `candidates.test.ts` pin `entityNames(...).aliases`:
each alias now carries its `ref` (the shape, not the status). `test/web/evidenceFlags.test.tsx`: `badgeOf` returns
`queued` as a list, and "an item whose only flag is queued is not listed" is replaced by the ui/F18 test (it stays
listed). `test/web/plants.test.tsx`: the view's counts carry `failed`. No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, targeted tests green after each item, then
one `npx vitest run` with the temp root (314 files, 4212 passed, 6 skipped, 47 s). The teardown logged `314 test file
folder(s) held 2472.3 MiB in all (largest 64.9 MiB); 0.0 MiB left at the end; removed.` and the run folder was gone.

### Council round 14 fixes

Each probe was reproduced as a failing test first; every new test below failed before its fix, except the ones named
as binding tests (they pin a rule that already held). Three orchestrator directions, for the three classes members
kept finding new paths of:

- **A. One upload predicate for reads and exports.** `knowledge/provenance.ts` holds the export's exclusion as one
  walk-based predicate, `itemIsExcluded` = `itemIsUploadDerived`, an upload-exposed run or task, or
  `itemIsExposedOutput` (an output of an exposed task, an artifact whose labels an exposed writer wrote, or a record
  citing one along its citation edges). An entity name is judged by it by default (`nameUploadStatus`). The read path
  asks `servedIsUploadDerived` (upload-derived, or an artifact the export leaves out), in cards, `expand`,
  `read_artifact`, search, `list_changes`, `servedTextState` and the retrieval replay of `runIsUploadExposed`, so a
  reader shown such text is exposed when its writer is classified later. Being shown any other output of an exposed
  task still exposes no one (the bound). `ExportExclusion` answers from the same functions in one walk per export.
- **B. One "decisions in effect" rule for a task.** `research/decisionsInEffect.ts` (was `flows/savesInEffect.ts`):
  only a task's Decisions after its last requeue count, through `taskDecisionsInEffect`, wherever they decide an
  outcome: a Walk again flag's confirmation, a competitor's resolution, the sweep's re-walk captures (`saveInEffect`)
  and the promotion of a verified task's candidate versions.
- **C. Tree validation where artifacts enter a flow or a flag.** `checkedSteps`, the one check of a save's steps that
  the save and the replay both run, refuses a screenshot of another tree; the sweep (`isNewCapture`, the scheduler's
  captures) and the chain treat an artifact of another tree as unknown.

| Finding | Commit | What changed |
|---|---|---|
| privacy/F16 (= correctness privacy/F16) + privacy/F10 (blocking), direction A | `0349f15` | As direction A. Removed: `uploadExposure`, `exposedArtifacts`, `exposedFlowExpectations`, `entityNameIsExposed`, `citesExposedOutput`, `expectationWriterExposed`, `expectationWriters`, `tasksOfRun`. Tests: `writerExposure.test.ts`, a sweep over every read path (read_artifact outline and text, `expand` of an artifact, an entity and a flow, search, `get_card`, a briefing, the reviewer prompt): X served while its writer is public, then a separate artifact the writer read is classified: (a) a fresh read marks X, (b) the earlier reader is exposed, (c) its ref-less Decision quoting X is not in the default export (it is with `includeUploads`), (d) nor is X. The two flow cases bind round 13's rule; the other seven failed before. |
| correctness/F24 (reasserted, blocking) + test-value/F60 | `524ae35` | `sameRelation` answers a replay only when its relation is valid now: `confirms` X while X is current, `replaces` X while X is still current, no relation: a new flow or an implicit confirmation while its version is current, never a replacement. Anything else is a new save with `saveFlow`'s checks. A replayed confirmation that cannot be put in place (the task ended) answers `saved: false, reason: 'task_ended'`. A candidate only an abandoned attempt saved is superseded at verification (direction B). Tests (`requeuedWalks.test.ts`): both probes (the no-relation retry confirms v2 and the abandoned candidate never becomes current; `confirms: v1` after v2 is refused naming v2, nothing staged or recorded), F60 (binding), a valid `replaces` retry (recorded again, its candidate promoted), an invalid one (refused), a take-over confirmation copied. |
| correctness/F22 (major), direction B | `d26569a` | `competitorResolution` reads `taskDecisionsInEffect(task, 'save_competitor')`. Tests (`resolve.test.ts`): the probe (an abandoned unchanged re-save, a retry that saved nothing: open) and the retry re-saving it too (kept). |
| correctness/F26 (blocking), direction C | `2680b66` | As direction C. Tests (`requeuedWalks.test.ts`): a replay with another tree's screenshot is refused and records nothing; a re-walk record naming one flags nothing; the scheduler naming one as the new capture flags nothing; a chain naming one serves no label of it. |
| privacy/F21 (blocking) | `914a7e5` | `entityNameRef` returns an opaque `enr_` id (migration 48, `entity_name_refs`, one per entity and name) that resolves to the same name's attestations. A round 13 reference (`<entity id>#<name key>`) is still judged and is dropped from an exported retrieval line. Test (`candidates.test.ts`): an alias equal to a site password configured later is redacted on the card, logged by an `enr_` id, absent from the export, and the reference still judges the name when its source is classified. |
| correctness/F2 (major) | `8b9a30f` | A flow step follows the scheduler's chain: a scheduler capture counts when the capture it was compared with is one the step reached (the version's own or a later one, by bytes). Tests (`rewalk.test.ts`): A -> B flagged, Still holds, B -> C flagged while the flow stays current; a re-walk to B then the scheduler's B -> C; a change from a capture the step never reached raises nothing. |
| correctness/F7 (major) | `db2f951` | `capitals` counts every token (no id pre-strip) and a number is any `\p{N}`. Tests: `brand_ACMECORP` added and lost; `½ -> ¾` and `x² -> x³` lost. |
| acceptance/F12 | `c3acefb` | `docs/flows.md` and the provenance module comment state the current rule (the writer's run or task exposed makes the flow upload-derived at read and export time). |
| ui/F20 | `6313663` | A review-queue row shows the chain in words of each queued flag too, with no button. Test: a queued-only row lists every line of `chainInWords` and has no button. |
| test-value follow-ups | `524ae35`, `0349f15` | `confirmationInPlace` takes the current version (its not-current guard could not be reached after `sameRelation`); its arms are tested (staged, not staged after the task ended, a taken-over version). `sameRelation`'s `replaces` arm is tested both ways. `exposedFlowExpectations` is removed (the read rule covers it). `taskIsUploadExposed`'s second arm (runs that logged a read for the task) is removed: a run logs its reads with its own task. |
| docs | this section's commit | Spec §7 (migration 48, the decisions-in-effect rule), §8 (one predicate, opaque name references); `docs/knowledge-store.md` (the scheduler chain, the replay rule); this section and the exceptions. |
| follow-up: abandoned outputs (direction B for every output) | `259d05c` | **Which is true, from the code:** a task resumes at its persisted step (`runTaskWithReview`, `step` is kept by `requeueTask`). At `work` or `revise` the retry is a new run with the same prompt (`workPrompt` lists no outputs; `revisePrompt` lists the current outputs, where the abandoned round's saves are not current yet since `submittedRound` is still the previous round), so it saves again or cites. At `review` the review resumes over what the worker saved and no worker runs (pinned by `orchestrator.test.ts`, "It resumed at review"), so round 12's cut at that requeue was wrong: a verified walk's candidate was withdrawn. So: a requeue at a worker step is recorded with its round (migration 49, `task_requeues`; the trigger skips the review step, like the loop's own `step ?? (result ? 'review' : 'work')`), and `isCurrentOutput` counts a save of the final submitted round only when no such requeue of that round came after the task's last record of it (`abandonedSave`); a citation keeps it as before. An unchanged re-save writes no judgment (a finding, recommendation, hypothesis or competitor duplicate), so `noteResave` records `output_resaved` when the last record is abandoned. `applyFlowStatus`'s own abandoned-candidate rule is removed (`applyTaskStatus` supersedes the candidate first). `requeueTask` drops staged confirmations only when the trigger recorded the requeue; re-saves over another task's persona or competitor are put back at every requeue (a stopped task may never run again). Tests (`requeuedOutputs.test.ts`): the probe for a worker and a synthesizer (finding, competitor, hypothesis, recommendation superseded), the retry's unchanged re-saves (verified; fail without `noteResave`), a cited abandoned finding, a review-step requeue (binding), a revise-step requeue (the retry's prompt lists round 1's outputs and not the abandoned revision's), requeues in two rounds, migration 49's copy of 47 and its trigger; `requeuedWalks.test.ts`: a review-step requeue promotes the walk's replacement and counts its confirmation (both failed before). |
| follow-up: the scheduler chain for every citer (correctness/F2, item 3) | this row's commit | `captureChain` (`evidenceFlags/sweep.ts`) is the one rule of every cited-screenshot cause: a citation keeps its latest checked capture, a scheduler capture counts when the capture it was compared with is one the citation reached (by bytes), bytes that raised a flag never raise a second one. A flow step runs it over the scheduler's and its re-walks' captures (`flowRecaptures`, as `8b9a30f`); a competitor, persona or hypothesis citing a screenshot (`screenshot_changed`) and a fact's evidence (`fact_screenshot_changed`, the run that observed the fact still moves the chain and raises nothing) run it over the scheduler's. `raisedBefore` (earlier flags by their first link and bytes) is shared. A scheduler capture is no longer checked for kinds (`scheduler/diff.ts` names screenshots only; a re-walk's still is). Tests (`rewalk.test.ts`): for a competitor and for a fact, A -> B flagged, Still holds, B -> C flagged (both failed before), and a change from a capture never reached raises nothing. |

**Disagreements and calls.**
- Direction A, the bound. "Same predicate" is applied to what a read serves, not to every id: an artifact's labels and
  an entity's names are text this branch judges by who wrote it, so serving one the export leaves out exposes the
  reader; a finding or recommendation of an exposed task does not (the KS-6 bound, which `endToEnd.test.ts` pins:
  "shown the exposed task's finding in a briefing: not exposed"). Putting label exposure inside `itemIsUploadDerived`
  instead was tried: it made every record citing such an artifact upload-derived too, readers of those exposed, and the
  exposed task's own judgments counted as `cites_upload` instead of `exposed_task`. Flows keep round 13's rule (their
  expected text is in `itemIsUploadDerived`).
- Direction B, the other callers. The persona resolution and the recommendation and hypothesis resolutions read the
  final rows, not Decisions (a requeue puts re-saved personas back, `restoreResaves`); a plant takes only verified tasks,
  whose last review always comes after their last requeue (`passingReview`). None reads a task's Decisions, so none
  changed. Follow-up, outside this round: outputs an abandoned attempt saved (a new finding, a new recommendation) stay
  in the task's round and take its final status; only flow candidates are withdrawn here. Done in the follow-up row
  above (`abandonedSave`); the final rows those resolutions read now carry it.
- Item 1, a straggler. A replay of a confirmation whose task has ended cannot be staged; processing it fresh would stage
  a confirmation on an ended task that nothing settles. It answers `saved: false, reason: 'task_ended'` instead.
- Item 2, the reference. An opaque id needs a stored mapping (migration 48); a hash of the name key in the id would
  let anyone with the export test guesses of a password offline.
- Item 3. Only flow steps keep a latest checked capture; a competitor or fact citing A still reads the scheduler's A ->
  B only. Follow-up if wanted. Done in the follow-up row above (`captureChain`).

**Behaviour changes on existing tests.** `migrationOrder.test.ts` names migration 48. `perturb.test.ts`: an added id
whose part opens with a capital (`fnd_Abc123_suffix`) is also an added capitalised token. `storeWiring.test.ts`: a name
only an exposed task's fact attests is upload-only at read time too. `entityUpload.test.ts` and `candidates.test.ts`:
the alias reference is an `enr_` id. `requeuedWalks.test.ts`: the straggler's replay says `saved: false`.
`labelWrites.test.ts`, `trackingMetrics.test.ts` and `candidates.test.ts` ask `itemIsExposedOutput`,
`runIsUploadExposed` and `taskIsUploadExposed` instead of the removed `uploadExposure`. No other existing expectation
changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, targeted tests green after each item, then one
`npx vitest run` with the temp root (315 files, 4240 passed, 6 skipped, 44 s; 28 new tests). The teardown logged `315
test file folder(s) held 2523.2 MiB in all (largest 65.5 MiB); 0.0 MiB left at the end; removed.`

**Follow-ups (the two rows above).** Behaviour changes on existing tests: `migrationOrder.test.ts` names migration 49;
no other existing expectation changed. Verification: `npm run typecheck` clean, `npm run build:web` passes, targeted
tests green after each, then one `npx vitest run` with the temp root (316 files, 4255 passed, 6 skipped, 48 s; 15 new
tests). The teardown logged `316 test file folder(s) held 2542.7 MiB in all (largest 65.9 MiB); 0.0 MiB left at the
end; removed.`

### Council round 15 fixes

Each probe was reproduced as a failing test first; every new test below failed before its fix, except the ones named
as binding tests (checked to fail with the rule they bind removed). Three orchestrator directions:

- **A2. Reads record what they served.** `recordRetrieval` keeps with each read the pieces of text it served, each an
  opaque reference to text that never changes (migration 51, `retrieval_pieces`, append-only like the log): the label
  writes (`alw_` ids, older rows given one) and captures behind each served artifact's labels (`artifactLabelSources`,
  the rule `artifactLabelWriters` now reads), the `enr_` reference of each served entity name (display names and a
  merged row's name; a card's aliases were already listed), and each served step's expected text. The replay
  (`readIsUploadDerived`, asked by `runIsUploadExposed`, so the export) judges an artifact a read listed by its own bytes
  and the writers of the labels it served, an entity by the name it served, a flow version by its screenshots and the
  expected text it served. A read with no pieces (logged before) keeps the current resolution. One choke point: every
  read tool and prompt read goes through `recordRetrieval`, so none had to change.
- **B2. Fact observations follow decisions in effect.** `abandonedSave` reads the observation's
  `confirm_finding` / `retract_finding` record (`SAVE_KEYS`), so `applyObservations` supersedes a confirmation or
  retraction only an abandoned attempt made (whatever the deliverable cites) and `liveObservations` leaves it out of
  the reviewer's context; `observeFact`'s duplicate path records `noteResave`, so a retry's repeat is its own. A
  re-check flag resolves only from an applied observation, so the resolution (`recheckResolution`) needed no change.
- **C2. Tree check before any lookup.** `inTreeArtifact(store, treeRootId, id)` (`evidenceFlags/store.ts`) is asked
  first wherever the sweep or the chain looks an artifact up: the scheduler record's `from`, a citation's start, a new
  capture (`isNewCapture`), an earlier flag's capture, an old re-walk record's refs, the chain's label and withheld
  status, the chain's writers. `knownCapture` is removed (unreachable: `captureChain` returns in-tree captures only).

| Finding | Commit | What changed |
|---|---|---|
| privacy/F10 = correctness privacy/F16, privacy/F16 (direction A2) | `cfdc5ef` | As direction A2. Tests (`writerExposure.test.ts`): a caption replaced after the read, then its writer classified: the earlier reader is exposed and its quote is not in the default export (a reader of the new caption only is not exposed); an entity renamed with a public record attesting the new name, then the old name's only writer classified: the earlier reader is exposed (and a card now marks the old name, an alias, as upload); an old-format read keeps the current resolution (binding). |
| correctness/F26 = privacy/F26 (direction C2) | `29962da` | As direction C2. Tests (`chain.test.ts`): the scheduler compared a foreign withheld screenshot with the cited bytes: zero flags, as with an unknown id; a chain naming it says "no longer stored", exactly as for an unknown id, never "withheld". |
| correctness/F27 + acceptance/F13 (direction B2) | `8a765b3` | As direction B2. Tests (`requeuedOutputs.test.ts`): the probe (an abandoned retraction, a retry that verifies with no observation: the fact stays current, the observation is superseded, the re-check flag stays open); the retry's duplicate confirmation is applied once and resolves the flag `rechecked` (fails without `noteResave`); a review-step requeue keeps the worker's retraction (binding). |
| correctness/F24 (blocking, reasserted) | `d907453` | `replayCanConfirm` (was `confirmationInPlace`: staged, or stageable now because the walk's task has not ended, or the walk's own version) is asked before anything is written; a refused replay returns `task_ended` and writes no fill, no `flow_expectations_added`, no task round. Test: the straggler call carries an expectation for a version with none. |
| correctness/F2 (major) + test-value/F64 | `c1a65bf` | `raisedBefore` keys earlier flags by (cited id, screenshot), and keeps the capture's maker from its cause key (the scheduler record's schedule and `nextRunId`, or a re-walk's run). Tests (`sweep.test.ts`): the probe (two facts share a screenshot, the scheduler's run confirmed one: the first sweep flags the other, a second identical sweep adds nothing); a run's observation applied after the first sweep closes its flag as a fresh sweep would (fails without the kept run id). F64: the round 9 regression test verifies the walk again after the scheduler's capture, so the second sweep reads the timeline in another order; it fails without `earlier.get(sha) ?? n`. |
| correctness/F22 (major) | `29950ec` | Migration 50 (`resave_holds`). `requeueTask` reads the task's saves over other tasks' items (`savesToHold`) before `restoreResaves`; at the review step it holds them with the row as put back (`holdForResumedReview`), at a worker step it drops them. `runTaskWithReview` resumes a review with `reapplyHeldSaves`: `keepBeforeResave`, then the task's row and file bytes, unless the item changed since the requeue (then the newer save stands). The end of a task drops its holds. Tests (`resaveRestore.test.ts`): the probe (requeued at review, resumed, verified: the resumed reviewer read threat 5, the competitor keeps it, the flag resolves `revised`); resumed and not verified: the verified competitor comes back; stopped for good: the shared row is the verified competitor while the task waits, another task re-saves and verifies it, and a late resume never brings the held save back; a persona: the resumed review reads the save's agent.md, its verification keeps row and files. |
| correctness/F7 (major) | `f310db7` | `NUMBER` takes an optional decimal separator after the sign (".5", "-.5", ",5"). Tests: `.5` and `5` both ways, `,5`, `-.5`; `-½` and `−½` keep their sign (binding: they held already). |
| test-value/F61, F62 + noteResave follow-up | `1a02d85` | F61: a retry re-saves a finding and a competitor adding only evidence: both verified (fails without either `noteResave`). F62: an abandoned attempt's persona and stakeholder are superseded, the retry's verified (fails without `save_persona`, `save_stakeholder` in `SAVE_KEYS`). Follow-up: a never-requeued task's re-save with no save record of its own records no `output_resaved` (fails without the guard). |
| test-value/F63 | `6f2d1a1` | A competitor's scheduler chain A -> foreign X -> C raises nothing (fails without `isNewCapture`'s tree check; the round 14 re-walk and scheduler tests now bind it too); a chain naming a foreign artifact keeps none of its label writers (binds `chainWriters`' `known`). `knownCapture` removed in `29962da`. |
| test-value/F65 | `9da8249` | A public run R of task T writes a caption, another run of T reads an upload: the caption is upload-derived, its earlier reader exposed, the caption out of the export (fails without `writerIsExposed`'s task arm). |
| test-value/F66 | `54e29cb` | The repeated assertion on the stale export is removed. The `-½` follow-up is in `f310db7`. |
| ui/F21, ui/F22, ui follow-ups | `2de2fc7` | An open plant's detail is read again every `PLANT_POLL_MS` until it ends (test with fake timers: the verdict shows, and no read after the end; fails without the poll). `fieldLabel`'s doc comment is on `fieldLabel`. The Planted defects intro: what a plant says is shown only there. The catch-rate table is the server's: the 3-way grouping (model, prompt version, lens, per mutator) is served (`catchRateTable`, `GET /api/workspaces/:id/plants/catch-rates?since=&until=`, the server's `rateOf`), and the client renders it. |
| acceptance/F14, F15 | `d9ac0bc` | Spec §7's intro says 34 to 51; §5.1: a review-step requeue keeps the walk's fill and confirmation, a refused straggler writes nothing; §7 migrations 50 and 51 and the observation rule; §8 the served pieces and the tree rule. |
| docs | this section's commit | This section and the exceptions. |

**Disagreements and calls.**
- A2, the pieces' home. `retrieval_events` is append-only by trigger, so the pieces are a row of their own
  (`retrieval_pieces`) written in the same transaction, not a column filled after the insert. They are not in the
  exported retrieval line (its shape is unchanged).
- A2, the other direction. Judging a read by what it served also means text written after the read no longer exposes
  the reader (before: a caption written later by an exposed run exposed every earlier reader of the artifact). That is
  the rule "a run shown upload-derived text" (§12) read exactly; it is listed in the exceptions.
- A2, flows. A step's expected text is written once and never replaced, so a flow read could not lose provenance
  before; the pieces only stop a later fill from exposing a reader that never saw it.
- A2, plants. A plant run's reads now write `retrieval_pieces` too; `readOnly.test.ts` lists it with
  `retrieval_events` as a plant's own records. A read serving an entity makes its `enr_` reference if the name has none
  yet (`entity_name_refs`, a mapping with no text), as a card serving an alias already did since round 13.
- B2, the resolution. `recheckResolution` reads applied observations, and an abandoned one is never applied now, so
  an extra in-effect filter there could not be reached; it was left out.
- C2, `flagServesUpload`. It still asks the export's exclusion of every id of a stored chain, foreign ones included.
  A chain made after C2 holds no foreign id; for an older one this errs toward marking the flag upload-derived.
- F22, the sound option. Not restoring at a review-step requeue would leave a stopped task's `pending` save in the
  shared row for good (hidden from lists and sweeps), which round 14 ruled out. So the requeue restores, holds the
  save, and the resumed review saves it again; it is dropped when another task saved over the item meanwhile.

**Behaviour changes on existing tests.** `migrationOrder.test.ts` names migrations 50 and 51. `readOnly.test.ts` lists
`retrieval_pieces` among a plant's own records. `rewalk.test.ts`: the round 9 regression test is rewritten (F64).
`plants.test.tsx`: the catch-rate table tests call the server's `catchRateTableOf` (a rate carries its counts, so they
match by `toMatchObject`), and the Metrics page test serves the table. `candidates.test.ts`: one stale assertion
removed (F66). No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, targeted tests green after each item, then one
`npx vitest run` with the temp root (316 files, 4280 passed, 6 skipped, 50 s; 25 new tests). The teardown logged `316
test file folder(s) held 2605.4 MiB in all (largest 67.2 MiB); 0.0 MiB left at the end; removed.`

### Council round 16 fixes

Each probe was reproduced as a failing test first; every new test below failed before its fix, except the ones named
as binding tests (checked to fail with the rule or check they bind removed).

| Finding | Commit | What changed |
|---|---|---|
| privacy/F10 (blocking, reasserted) | `37a274b` | The rule: every piece of text a read renders is recorded at render time by the code that renders it. A page item, card line, search hit, change and briefing line carries `pieces` (`artifactLabelPieces`, `capturePiece`, `entityNamePiece`, `expectedPiece`), `assemblePage` collects the served items' pieces, and `RetrievalEntry.pieces` (required) is logged as given; `servedPieces` (pieces resolved from result ids at log time) is removed. Audit fixes: `expand` lists each capture it shows, an entity card's flow names list their captures, the reviewer prompt's flow and mention lines list their subject's name, a page-changed line lists its address's label records, the interview drill-down lists each symptom it shows. Tests: the duplicate-capture probe (`writerExposure.test.ts`); an audit (`servedPiecesAudit.test.ts`) over `expand` of an artifact, fact, entity and flow, `read_artifact`, `get_card`, `read_workspace`, search, `list_changes`, the synthesis, orchestrator and worker briefings, the reviewer prompt and a flow sitting: every caption and name (`ZQ…` markers) in a read's output has a logged piece standing for a record that holds it, and every marker is served by some read (fails on the old code at the duplicate capture's title). |
| privacy/F16 (blocking) | `18b2d32` (fix in `37a274b`) | Every prompt builder (briefings, reviewer prompt, panel, flow sittings, retro) builds its `PromptRead` with the pieces it rendered, and `recordPromptReads` logs them at start without resolving anything. Test: a synthesis briefing renders a name only the writer attests, the run waits on a held supervisor, the entity is renamed and a public record attests the new name, the run starts, the writer is classified: the reader is exposed (failed before `37a274b`). |
| privacy/F26 (blocking, reasserted) | `36d85b6` | `flagServesUpload` asks `inTreeArtifact` before the exclusion for every link id and ref, stored or new. Test (`evidenceFlagRoutes.test.ts`): a stored flag naming a foreign upload and one naming an unknown id are served alike by the GET, both `uploadDerived: false`, both stored bits false. |
| test-value/F67 | `5c5382b` | The confirm half of B2: an abandoned confirmation, a retry verified with none: not shown to the reviewer, superseded, confirm count and last confirmation unchanged, the re-check flag open (binding: fails without `confirm_finding` in `SAVE_KEYS`). |
| test-value/F68 | `6bac2de` | The per-citation key is dropped (decided from the code): see below. |
| test-value/F69 | `a87a858` | A citation's screenshot is resolved in the tree once (`resolve`, `shotOf`), and `captureChain` / `newCapture` take the resolved artifact (no second lookup of the start). Binding tests (`chain.test.ts`): a competitor, a fact and a flow step citing a foreign screenshot raise nothing, the step's confirming re-walk being what only the start check stops; an earlier flag whose capture is foreign is no history (the in-tree capture with its bytes raises its flag, as after an unknown id); an old re-walk record's foreign ref reads as unknown. |
| test-value/F70 | `d8ad65b` | Tests (`resaveRestore.test.ts`): requeued at review, the task ends failed: its holds are gone and a late resume reads the verified competitor (binds the end's `dropHeldSaves`); a held file missing at the requeue is missing again when the review resumes (binds reapply's file removal); the old "stopped for good" test never ended the task and is renamed to what it pins (binds reapply's base check). Removed: the worker-step `dropHeldSaves` and `savesToHold`'s owner check (see below). |
| acceptance/F16 | `aaf6636`, `cc20c17` | Spec §3.7 and `docs/learning.md` list `GET …/plants/catch-rates`; README's "Evidence changed" names hypotheses. Spec migrations 50 and 51 and §8 state the round's rules. |
| ui/F23 + ui follow-up | `0019ea7` | The catch-rate table says "Loading the catch rates…" until a response comes; the response carries the reviewer-audit miss rate of the same window (`windowAuditMissRate`), and the page shows it (the client's `auditMissRate`, `inDateWindow`, `useAuditMissRate` and `plantsApi.audits` are removed). Tests: the route's windowed rate (an invalid audit, one outside the window and one of another tree left out); the page's loading line, then "No planted defects"; the served rate shown and the audits never requested. |
| docs | this section's commit | This section and the exceptions. |

**Disagreements and calls.**
- F10, the other direction. Logging exactly what was rendered also means an id listed without its labels or name shown
  (a flow step's screenshot id, a search passage's artifact, the reviewer's former-colleague evidence) no longer
  records the row's label writers, as round 15's `servedPieces` did. That is the rule as stated; the read's stored
  `upload_derived` flag is still computed at read time by `servedIsUploadDerived`, so a label exposed then still marks
  the read. Listed in the exceptions.
- F10, the row's labels. A renderer that shows any of a row's labels lists all the records behind the row's labels
  (`artifactLabelSources`), not one per field: it over-records (a field it did not show), never under-records.
- F16. The fix is the same change as F10 (a prompt read carries its builder's pieces), so its commit adds the probe and
  the rule's statement in `promptReads.ts`; the panel, persona learning and the retro render no label, name or expected
  text (their reads carry `pieces: []`); the flow sittings carry the expected texts they show.
- F68, dropped. The only citations that share a screenshot but differ in cited id are two facts of one item citing it
  (`fact_screenshot_changed`). Their chains run over the same timeline, the scheduler's records only, append-only in
  rowid order (no Decision is deleted and no node changes tree), from the same screenshot, so both reach each set of
  bytes at the same record and an earlier flag keeps the same capture (key, schedule, `nextRunId` from
  `captureMaker`). Only a flow step's timeline (re-walks) can change order, and a step's cited id is its screenshot.
  Round 15's probe failed for the missing `nextRunId`, which stays; with the cited id dropped every flag test passes.
- F69, the scheduler record's `from` keeps its own check: it is another id (the screenshot the scheduler compared
  with), and round 15's C2 probe binds it.
- F70, removed. The worker-step `dropHeldSaves` cannot run on a hold: holds last only until the review resumes
  (`reapplyHeldSaves` deletes them) or the task ends, and a task is requeued only when running, reviewing or waiting
  for the user, which only `runTaskWithReview` makes it, after it saved them again. `savesToHold`'s owner check is not
  observable: the requeue does not put back an item another task saved over since, so its held row and files equal
  the hold's base and saving them again writes the same row and bytes (every test passes without it).

**Behaviour changes on existing tests.** Synthetic reads built in tests pass `pieces` (`RetrievalEntry.pieces` is
required): `pieces: []` in 19 test files; `entityUpload.test.ts` passes the card's name piece and
`provenanceOrder.test.ts` the pieces a read of its ids renders (a name, a flow's expected texts), as the renderers do.
`plantRoutes.test.ts`: the catch-rates response has `auditMissRate`. `plants.test.tsx`: the Metrics page test serves
the miss rate with the table, and the client `auditMissRate` assertion is gone with the function. `resaveRestore.test.ts`:
the "stopped for good" test is renamed. No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, targeted tests green after each item, then one
`npx vitest run` with the temp root (317 files, 4293 passed, 6 skipped, 50 s; 13 new tests). The teardown logged `317
test file folder(s) held 2614.3 MiB in all (largest 67.2 MiB); 0.0 MiB left at the end; removed.`

### Council round 17 fixes

Each probe was reproduced as a failing test first; every new test below failed before its fix, except the ones named
as binding tests (checked to fail with the rule they bind removed).

| Finding | Commit | What changed |
|---|---|---|
| acceptance/F17 = gemini/G1 (flaky test) | `01896f7` | The round 16 foreign-vs-unknown test compared two whole served flags with their own `new Date()`; they share one `createdAt` now. Reproduced by crossing a millisecond between the inserts. Sweep: no other test compares separately stamped rows whole (the other row-vs-row comparisons are one row before and after a restore). |
| correctness/F22 (regression of `d8ad65b`) | `aa7df91` | `savesToHold` holds only what the task still owns again. `stopResearch` requeues several tasks in one transaction and a restore's file writes land at the commit, so a task requeued after the owner's restore held the restored verified row with the owner's unverified agent.md bytes, and its resumed review saved the pair. Test (`resaveRestore.test.ts`): A and B re-save one persona and reach review, `stopResearch` requeues both (each listing order); A resumes and verifies: row and agent.md stay the verified persona's; B resumes and verifies: both are B's. The worker-step `dropHeldSaves` stays removed (not on this path). |
| privacy/F10 + gemini/G2 (a) | `fc05ab1` | `retrievalIsUploadDerived` judges one logged read by its flag, result ids and pieces (`readIsUploadDerived`, shared row parsing with the replay); `knowledgeLines` asks it of every event. Tests (`writerExposure.test.ts`): a user's search of a caption, its writer classified later; a user's card of an old name after a rename and a late classification (a read of the new name stays). |
| privacy/F10 (b) | `893ab27` | `itemIsUploadDerived` resolves an `evf_` id through `flagServesUpload` with the export's exclusion in the same walk. Test (`flagUploads.test.ts`): a learning run quotes a public flag's reason; the replacing fact's task then reads an upload: the run is exposed and the quote leaves the default export. |
| privacy/F10 (c) | `f861623` | `piecesUploadDerived`: the card's flow line ORs its captures' pieces, an expanded capture is marked `upload: true` by its own writer, the reviewer prompt's flow and mention lines OR their subject's name, and `recordRetrieval` ORs the listed pieces into every read's flag. Tests: expand and `get_card` over a duplicate capture by an exposed writer (marked, logged upload-derived; the saver's capture unmarked), the reviewer's outputs read of a flow whose subject only the exposed task attests, the log's net. |
| correctness/F26 (reasserted) | `4afac4f` | `flagServesUpload` judges the chain's in-tree ids and kept writers first; a stored true counts unless only a foreign link can have set it (`stickyBitFromForeignOnly`: an excluded foreign id, no artifact of the chain gone); `keepServedUploadBit` writes the recomputed bit. Tests (`evidenceFlagRoutes.test.ts`): a legacy flag stored true by a foreign upload is served and stored false like the unknown-id control; a stored true beside a foreign link and a gone id stays (binding). |
| correctness/F28 | `0ecd8e5` | `read_flow_catalog`'s subjects page logs a read (subjects as entity results, each name's piece; an upload-only name marked). Sweep found one more: `save_flow`'s "exists" answer lists other tasks' variant names, now a logged read of those flows. Tests: a catalog reader of a name only the writer's competitor row attests, exposed once the writer is; a walker answered "exists", exposed when a listed flow's screenshot is classified. |
| gemini/G3 | `2261dcf` | `fillExpectationsOnReplay` fills the task's own non-superseded candidate; `sameRelation`'s replaces arm needs the candidate not superseded. Tests (`expectations.test.ts`): the replay fills the candidate and records `flow_expectations_added`; a superseded candidate is not the answer (a new candidate is saved); another task's replay fills nothing (binding). |
| correctness/F2 | `779bd93` | `flowRecaptures` lists a capture once per (cited screenshot, replacement bytes): each step keeps its timeline, the first step to reach the bytes keeps its capture. Test (`rewalk.test.ts`): B/A then C/B before the first sweep: flags B and C, two outcomes; a second sweep changes nothing. |
| gemini/G4 | `155282b` | `savedBy` leaves superseded flow versions out, as for recommendations and hypotheses. Test: the listed newer version, superseded, is no longer listed. |
| test-value/F71 | `ac321f2` | A second audit gives each marker one item of its read: search by a renamed-away name, a fact hit's entity label, `read_artifact`'s meta item of an untitled page, a card's relation line, the orchestrator briefing's causal-edge line and re-check heading, the reviewer's review-mention line. Each fails with its renderer's pieces removed. |
| acceptance/F18 | `4862c91` | Round 15's exception says the sweep history is kept by cited screenshot and capture bytes. |
| docs | this section's commit | This section and the exceptions. |

**Disagreements and calls.**
- F22. Round 16 called the owner check unobservable; it is observable with two tasks requeued in one transaction
  (the probe above). Only the owner check comes back: the worker-step `dropHeldSaves` round 16 removed is not on this
  path and stays out.
- F10 (a). The export keeps its old check of the result ids now (`uploadDerived` of each id) beside the replay's, so
  an event is left out when either says so: a read of an entity whose current name became upload-only is left out
  even when it served a public name. That errs toward leaving out.
- F10 (b). Other ids a prompt read lists (a run id in a lesson's text refs) stay within the export's bound: being
  shown an exposed run's output exposes no one. A flag is different because its reason quotes the chain shown.
- F10 (c). The renderers whose text is the row's own labels (`artifactLabelPieces`) or the name of the entity they
  flag were checked and need nothing: the row's flag and the label pieces have the same writers, and an entity's flag
  is the same name's status. The net in `recordRetrieval` makes the logged flag right for any renderer.
- F26. A stored true is kept when an artifact of the chain is gone (an upload pruned since may have set it), also
  beside a foreign link: it errs toward marking the flag.
- F28. A checklist page of the catalog and `propose_*` answers serve catalog text only, which is neither in the export
  nor in the provenance model, so they are not logged. `save_flow`'s friction carries enums only.

**Behaviour changes on existing tests.** `evidenceFlagRoutes.test.ts`: the round 16 foreign-vs-unknown test pins one
`createdAt`; the re-walk `task.saved` test also supersedes the newer version. `servedPiecesAudit.test.ts`: `audit` and
`markersIn` take the marker list. No other existing expectation changed.

**Verification.** `npm run typecheck` clean, `npm run build:web` passes, targeted tests green after each item, then
`npx vitest run` twice with the temp root, both green: 317 files, 4311 passed, 6 skipped (52 s and 53 s; 18 new
tests). Each teardown logged `317 test file folder(s) held 2636.7 MiB in all (largest 67.2 MiB); 0.0 MiB left at the
end; removed.`

