# Evidence and the knowledge store

Every finding rests on stored evidence, and every fact has a history. The knowledge store holds the
evidence text, the facts and their versions, the entities they are about, and the tools agents use
to read it all.

Code: `src/core/evidence/`, `src/core/knowledge/`. Settings:
[configuration.md](configuration.md#knowledge). Design:
[superpowers/specs/2026-11-13-knowledge-store-design.md](superpowers/specs/2026-11-13-knowledge-store-design.md).

## Evidence rule

Every finding cites at least one stored artifact of its business: screenshots per flow step,
archived pages, documents or uploads.

- A confirmation or retraction cites an artifact its own task saved (see [Living facts](#living-facts)).
- A quote in `evidence_refs` must occur in the artifact's text.
- Screenshots need a description (see [Evidence text](#evidence-text)).
- Recommendations cite only usable findings (the current, verified or included version; a replaced,
  retracted or excluded fact is refused).

So the web app can trace recommendation → findings → artifacts.

## Living facts

A finding is a fact with a stable identity across runs (a lineage of versions). A later run
*confirms* it, *replaces* it with a new version (price $10 → $12) or *retracts* it, instead of saving
a duplicate. Nothing is deleted.

`save_finding` checks the store first:

- an identical current claim about the same entity (see [Entities and relations](#entities-and-relations))
  is confirmed automatically (citing an artifact saved in the task);
- similar current facts of the business tree about that entity are returned without saving, until
  the agent says `relation: "new"`, `{confirms}` or `{replaces}`.

`confirm_finding` / `retract_finding` do the same explicitly. A confirmation or retraction must cite
an artifact the task itself saved with `save_artifact` (every save is recorded, even of bytes already
stored).

These observations apply only when the task is verified. An unverified replacement stays an
"unverified update" until you include it. A new version keeps the entity of the one it replaces.

Quotes in `evidence_refs` are checked against the artifact's text, extracted on the spot if it was
still waiting in the extraction queue. Only the current version of a fact feeds synthesis. The review
queue lists a fact's live version, so a new version is rated again. The reviewer sees the prior
claim, the facts a task confirms or retracts, and the verified quotes.

## Entities and relations

Every finding, competitor, persona, symptom and symptom hypothesis is filed under a named *entity*
of its business tree (company, competitor, product, persona, topic, cause, …), matched by name or
alias. Separate trees never share one. Entity kinds: `company`, `competitor`, `product`, `feature`,
`flow`, `persona`, `segment`, `pain_point`, `symptom`, `cause`, `topic`.

- A finding without an explicit `entity` is filed under the competitor / persona / company entity its
  subject names, else a unit's company name, else a topic.
- `save_artifact` can name an `entity` too (an artifact with a `flow` then links the entity to that
  flow).
- An entity is only created when a record is saved under it, never by a duplicate check or a
  confirmation.
- A near-duplicate name is saved anyway and shows up as a *merge suggestion*. Merging or renaming an
  entity is your action (feedback events `entity_merge` / `entity_rename`) and keeps old names
  resolvable as aliases.
- Typed edges (`competes_with`, `offers`, `has_flow`, `causes`, …) each name the record that asserts
  them and count only while that record is usable.
- An entity name that only uploads mention is treated like upload text (the same export and exposure
  rules), and keeps that status as an alias after a merge.

## Evidence text

Every save of an artifact (and every upload) is recorded as a capture (who, which run and task, URL,
flow step), even when the bytes are identical to an earlier save.

Text is extracted in-process from HTML, PDF, docx, pptx, xlsx, csv, markdown, JSON and text. Small
files are extracted at once, larger ones on a background queue that resumes after a restart. Identity
passwords are redacted, and the text is split into searchable passages. A document with the same
text as an earlier one of the business tree points at it instead of being indexed twice.

Screenshots and images saved by agents need a `description` (at least `knowledge.captions.minChars`,
default 20 characters). Images without one (for example uploads) can be described later with
`describe_artifact`.

## Scans and images: two-pass OCR

1. A PDF page with a usable text layer is settled by rules, with no model call.
2. Pages without one, and images, are read in the background by a small model (Haiku, through your
   Claude CLI, with no tools and no access to anything but the file).

The transcription is appended as passages marked `(ocr)`, so it is searchable and quotable like other
evidence text and keeps the upload flag of its artifact. Each model call is logged with its tokens
and cost (`ocr_runs`, shown in the knowledge metrics).

This sends those files to the model provider. Set `knowledge.ocr.enabled: false` (or `images: "none"`) to keep them local. It runs only when the `claude` provider is enabled.

## Knowledge read tools

| Tool | Returns |
|---|---|
| `search` | facts, document passages, artifacts, entity names, records; full-text ranking, labelled hits with ids, no bodies |
| `get_card` | a card computed from reviewed records for an entity or a node |
| `expand` | one id in detail |
| `read_artifact` | outline, extracted text, image, or the raw text file, paged |
| `list_changes` | new, replaced, retracted and newly stale facts, changed cited pages |
| `read_workspace` | a node's card and counts |

### Scope

A query sees its node, the node's sub-units and what it inherits from its parents; the rest of the
business only with `scope: "tree"`; other businesses never (their ids answer exactly like unknown
ids). A read by id returns the named item from any part of the business, labelled with its source.
What it lists around the item (card facts, relations, neighbours) follows the same node scope unless
`scope: "tree"` is passed.

Nothing inside a business is confidential from another part of it. Node scope is a relevance
default. A node-scoped `search` says how many more matches exist elsewhere in the business (counts
only). Around a symptom or cause entity the `causes` / `addresses` relations of the whole business are
listed, each labelled with the part it comes from.

### Budgets and paging

Every response fits a token budget per role (`knowledge.budgets`, capped by `hardMaxTokens`) and
continues with a `cursor` that never skips anything.

- A text page that ends mid-passage says `cut: true` and the next page continues from that character.
- A list item that does not fit the rest of a page starts the next page. Only one too big for a whole
  page is shortened (`cut: true`, dropped list entries counted in `omitted_entries`) and carries
  `full`: the exact call that returns it whole (its own `expand`, its passage, that line of `get_card`
  / `read_workspace`, or the same request at it with a larger `max_tokens`, which may go up to the
  hard maximum).
- A value larger than the hard maximum is served cut with `too_large` and its size.
- A fact's quotes are items of their own; a node card lists one line per profile key; `expand` of a
  node id returns its card.

`read_artifact` uses the `expand` budget and `list_changes` the `search` budget.

### Who may read what

Evidence text is redacted and served inside `<<<EVIDENCE … >>>` fences as untrusted data. Reviewers
(and escalation agents) can only `expand` / `read_artifact` the ids of their task's review slice: the
task's outputs, what they cite and their evidence. An id only the submitted deliverable cites joins the
slice when it is a fact, interview symptom, hypothesis, recommendation, competitor, a persona that is not a
stakeholder's record, or an artifact the task saved itself, and when everything `expand` serves for it, in
node and in tree scope (header, items, the results and labels it lists, an artifact's text), passes the
default export's exclusion: nothing upload-derived, nothing written by an upload-exposed run or task, and
nothing held back. Evidence withheld from the task (another task's private page copy) is neither offered
nor openable. Entity cards, flows, review mentions, uploads and other tasks' artifacts are never opened by a
citation, and a chunk only with its artifact. The reviewer prompt names the cited ids it cannot open.
Synthesizer and interviewer see usable facts only.

Every read, and the store text a prompt carries (logged before the run starts), is recorded in
`retrieval_events`. A run shown upload-derived text counts as upload-exposed (see
[privacy-and-export.md](privacy-and-export.md)).

## Knowledge in prompts and recurring runs

Prompts do not list every finding. Each role gets a fixed-size briefing built from cards
(orchestrator 1 500 tokens, worker 1 500, synthesizer 4 000; `knowledge.budgets`). It leaves items
out by naming their ids, then by counts, and is logged as a read before the run starts.

The orchestrator sees the node card, an entity index, changes since the last run of the schedule and
the facts due for re-check (stale, or reaching their TTL before the schedule's next run). It may give
each task `recheck_fact_ids`, which the worker's prompt shows with their claims. Recurring runs
therefore confirm, replace or retract facts instead of saving them again. At company level the
orchestrator also sees the causal edges that cross parts of the business, from the same rule the
cards use.

Uploads appear in prompts as metadata only (id, type, size, date).

The scheduled "What changed" comes from the run's applied fact changes (new, replaced old → new,
retracted, confirmed count) plus the screenshot comparison, with text matching only for facts saved
as `new` (see [research-pipeline.md](research-pipeline.md#scheduler-and-what-changed)).

## Evidence-changed flags

A recommendation, a symptom hypothesis, a segment persona, a competitor or a current flow version is
flagged "evidence changed" when something it cites changed after it was made, whoever made the change
(a scheduled run, a manual run or you):

| Cause | When | Action offered |
|---|---|---|
| `fact_replaced` | a cited fact version was replaced by a newer one | Re-synthesize |
| `fact_retracted` | a cited fact was retracted | Re-synthesize |
| `fact_stale` | a cited fact is current but past its freshness window | Re-check the fact |
| `fact_screenshot_changed` | a screenshot a cited fact rests on was captured again by "what changed" and looks different | Re-check the fact |
| `screenshot_changed` | a screenshot the item cites itself was captured again with other bytes, or a re-walk that confirmed a flow took a screenshot of the same step with other bytes | Re-synthesize (a flow: Walk again) |

A flow's re-walk is read from the `save_flow` records that confirmed the version with the same steps,
from a task that ended verified. Only the records the task made after its last requeue at a worker step
count: such a requeue runs the step again from the start, so what an earlier attempt recorded is abandoned
(a requeue during the review resumes the review over what the walk saved, and abandons nothing). An
experiment arm's records never count (its confirmations are cleared when it ends). When the retry sends
the abandoned attempt's call again (the same relation to the same version, with the same steps), that
call is recorded again with the retry's own screenshots, so those are the ones compared. A retry is
answered by the earlier call only while what that call did is still valid: the version it confirmed is
still current, or the version it replaced is. Otherwise it is a new save, refused like any other when it
names a version that is no longer current. A retry that confirms another version (the first one was
replaced meanwhile) is a new save of that version, and its screenshots are compared with that version's
steps. A new version only the abandoned attempt saved is withdrawn when the task verifies, never made
current. A Walk again flag resolves as kept only from such a
record too. Each record names every step screenshot with its step number (`stepArtifacts`), so a
screenshot is compared with the re-walk's screenshot of the same step. A record saved before step numbers
were kept is read in step order, and only when it has as many screenshots as the version. Each step keeps
its latest checked capture, from both sources: "what changed" compares a page with the schedule's
previous capture, so after A -> B was flagged (and you said it still holds), a later B -> C is flagged
again. Every other citer of a screenshot follows the same chain from "what changed": a competitor,
persona or hypothesis citing it, and a fact citing it (for the recommendation that cites the fact).

Only direct citers are flagged, through at most one finding: a persona's panel reaction to a flagged
recommendation is not flagged on its own. Stakeholder personas are not flagged. Flow rankings show the
flag of each flow, and your rulings between flows keep their own "still holds?".

**How flags are made.** One idempotent sweep per business tree derives the flags from the current
state and records each (item, cited id, cause, cause key) once. The cause key is the lineage's current
version, the retracting observation, the TTL lapse's outcome, or the "what changed" Decision with the
new capture, so a later change of the same fact flags the item again. The sweep runs when a task ends,
after "what changed", after you retract a fact or apply an update, at start-up, and once a week per tree
on the retro's cron (`lessons.retro.cron`). It closes an open flag whose reason is gone (the item was
superseded or excluded, or a stale fact was confirmed again) as `obsolete`, and opens it again when the
reason is back. An item whose task is still at work is left alone. At start-up and weekly, a flag still
queued on a task that ended while BIF was not running is resolved first, as it would have been when
the task ended. Each new flag writes the outcome `evidence_changed` (label `stale`, source
`evidence_flag`) on the item's save decision. `stale` is no lesson label: the item was right when it
was made.

**The chain.** A flag stores ids and change kinds only, never text: the screenshot captured again, the
fact that cites it, the item. Pages render each link with the served text of its id, so redaction,
upload rules and withheld private research apply as everywhere.

**Actions.** "Still holds" closes the flag. It is a feedback event `evidence_flag_dismiss` with your
reason, and writes the outcome `held_after_evidence_change` (label `confirmed`) on the item. Re-synthesize, Re-check the fact
and Walk again queue one task (see
[research-pipeline.md](research-pipeline.md#re-synthesis-of-a-flagged-item)) and record
`evidence_flag_resynthesize`. They are refused while research runs on that part of the business. A
re-synthesis or a walk takes all of the item's open flags with that action. A re-check takes one fact,
with every open re-check flag of that fact, so an item citing several such facts shows one button per
fact, named after it. A stale fact takes two steps: the re-check, then, if it replaced or retracted the
fact, a new flag with Re-synthesize.

**Where.** The Review queue lists flagged items above the ratings. Strategy, Findings & Evidence
(hypotheses), Audience & Personas, Competitors and Flows (the ranking row and the flow header) show an
"Evidence changed" badge that opens the same panel, "Re-synthesizing" with a link to that task on the
Research page while it runs, and how it ended with a link to the page that shows what replaced the item.
An item that replaced a superseded one says "Re-synthesized from" the old one. Flag rows are not exported. The two feedback
events follow the export's upload rules.

| Route (under `/api/workspaces/:id`) | Does |
|---|---|
| `GET …/evidence-flags?status=&itemType=&itemId=` | the node's flags with their chains, each link with a served label |
| `POST …/evidence-flags/:flagId/dismiss {reason?}` | still holds |
| `POST …/evidence-flags/:flagId/resynthesize {reason?}` | queues the action's task: 202 with the pipeline and the task, 409 while research runs |

## Knowledge tracking

When a run saves something citing ids it was shown by a read, those ids are marked used
(`retrieval_uses`). Hit rate = reads with a used result.

Living facts write decision outcomes once each: `confirmed`, `changed`, `retracted`, `stale`,
`user-rejected`, and `duplicate-saved` (when you merge away a fact the agent saved as `new` after the
duplicate check showed it a match, or retract it as a duplicate of another fact). The scheduled "what
changed" records them once, through one path.

Blocked knowledge reads (outside a reviewer's slice, or another business's ids) are policy events.
The export adds retrieval events and fact observations, under the upload rules.

| Route | Serves |
|---|---|
| `GET /api/workspaces/:id/knowledge/metrics` | store size, freshness, hit and zero-result rates, retrieved / used tokens per role, task type, prompt version and model, share of input tokens that was retrieved knowledge |
| `GET /api/workspaces/:id/knowledge/signals` | learning signals per role |

## Knowledge view

The **Knowledge** tab searches the store as you ("this part of the business" / "whole business"),
lists entities and opens their cards, a fact's history and evidence (shown as plain text, never
rendered), merge suggestions, stale facts, conflicts and unverified updates, and recent changes.
Upload-derived items are marked with why the export leaves them out.

These are your actions (feedback events, actor `user.id`): retracting a fact (optionally as a
duplicate of another fact of the same business), applying an unverified update, changing where a
fact applies, merging or renaming entities and rejecting a suggestion.

### Storage report and pruning

The storage report shows, per part and age, the stored files no record references. Nothing is
removed automatically. Pruning is your explicit action on files you pick, at least
`knowledge.retention.pruneMinAgeDays` (default 90) days old.

- It is refused as a whole if any file is still cited (by any fact version, observation, record, the
  latest capture of a flow step, an upload list).
- It removes only the file: the description and extracted text stay, and capturing the same bytes
  again restores it.
